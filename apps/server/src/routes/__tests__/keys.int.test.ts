import {
  ApiKeyListResponse,
  ApiKeyView,
  IssuedApiKeyResponse,
  WhoAmIResponse,
} from '@kioku/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { Database } from '../../db/client'
import { apiKeys, auditLogs, dreamSuggestions, entries } from '../../db/schema'
import {
  consoleHeaders,
  createOwnerSession,
  createTestApp,
  issueTestApiKey,
  openTestDatabase,
  resetDatabase,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'

describe.skipIf(!testDatabaseUrl)('访问密钥管理、轮换与 whoami 兼容输出', () => {
  let database: Database

  beforeAll(async () => {
    database = await openTestDatabase()
  })

  beforeEach(async () => {
    await resetDatabase(database)
  })

  afterAll(async () => {
    await database.close()
  })

  it('支持签发、更新场域与场景配置、轮换（旧密钥即刻吊销、新密钥继承配置）、吊销与 whoami', async () => {
    const app = createTestApp(database, { masterKey: testMasterKey() })
    const { cookie } = await createOwnerSession(database)

    // 签发密钥
    const createRes = await app.request('/v1/console/keys', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        name: 'Office Mac',
        runtimeFamily: 'claudecode',
        envs: ['mac', 'office'],
        allowedRealms: ['work'],
        focusRealms: ['work'],
        canWrite: true,
        canResolveCredentials: true,
      }),
    })
    expect(createRes.status).toBe(201)
    expect(createRes.headers.get('cache-control')).toContain('no-store')
    const issued = IssuedApiKeyResponse.parse(await createRes.json())
    expect(issued.key).toMatch(/^kioku_/)
    expect(issued.item.envs).toEqual(['mac', 'office'])
    expect(issued.item.allowedRealms).toEqual(['work'])
    expect(issued.item.focusRealms).toEqual(['work'])

    // GET /v1/whoami 返回访问密钥场域与场景配置及 primaryCircle 兼容垫片
    const whoamiRes = await app.request('/v1/whoami', {
      headers: { authorization: `Bearer ${issued.key}` },
    })
    expect(whoamiRes.status).toBe(200)
    const whoami = WhoAmIResponse.parse(await whoamiRes.json())
    expect(whoami.key.name).toBe('Office Mac')
    expect(whoami.key.runtimeFamily).toBe('claudecode')
    expect(whoami.key.envs).toEqual(['mac', 'office'])
    expect(whoami.key.allowedRealms).toEqual(['work'])
    expect(whoami.key.focusRealms).toEqual(['work'])
    expect(whoami.key.canResolveCredentials).toBe(true)
    expect(whoami.primaryCircle?.slug).toBe('default')

    // PATCH 更新名称与权限
    const patchRes = await app.request(`/v1/console/keys/${issued.item.id}`, {
      method: 'PATCH',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        name: 'Office Mac Renamed',
        canWrite: false,
      }),
    })
    expect(patchRes.status).toBe(200)
    const updated = ApiKeyView.parse(await patchRes.json())
    expect(updated.name).toBe('Office Mac Renamed')
    expect(updated.canWrite).toBe(false)

    // POST rotate：吊销旧密钥并继承原场域与场景配置签发新密钥
    const rotateRes = await app.request(`/v1/console/keys/${issued.item.id}/rotate`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({}),
    })
    expect(rotateRes.status).toBe(200)
    expect(rotateRes.headers.get('cache-control')).toContain('no-store')
    const rotated = IssuedApiKeyResponse.parse(await rotateRes.json())
    expect(rotated.key).not.toBe(issued.key)
    expect(rotated.item.id).not.toBe(issued.item.id)
    expect(rotated.item.name).toBe('Office Mac Renamed')
    expect(rotated.item.envs).toEqual(['mac', 'office'])
    expect(rotated.item.allowedRealms).toEqual(['work'])
    expect(rotated.item.focusRealms).toEqual(['work'])
    expect(rotated.item.canWrite).toBe(false)

    // 旧密钥即刻返回 401
    const oldWhoami = await app.request('/v1/whoami', {
      headers: { authorization: `Bearer ${issued.key}` },
    })
    expect(oldWhoami.status).toBe(401)

    // 新密钥立即可用
    const newWhoami = await app.request('/v1/whoami', {
      headers: { authorization: `Bearer ${rotated.key}` },
    })
    expect(newWhoami.status).toBe(200)

    // 列表只包含未吊销的新密钥
    const list = ApiKeyListResponse.parse(
      await (await app.request('/v1/console/keys', { headers: { cookie } })).json(),
    )
    expect(list.items.map((k) => k.id)).toEqual([rotated.item.id])

    // DELETE 吊销新密钥
    const delRes = await app.request(`/v1/console/keys/${rotated.item.id}`, {
      method: 'DELETE',
      headers: consoleHeaders(cookie),
    })
    expect(delRes.status).toBe(204)

    const afterDel = await app.request('/v1/whoami', {
      headers: { authorization: `Bearer ${rotated.key}` },
    })
    expect(afterDel.status).toBe(401)
  })

  it('GET /v1/whoami 按 allowedRealms 边界精确统计 pendingDreamCount，不泄漏无权场域建议', async () => {
    const app = createTestApp(database, { masterKey: testMasterKey() })
    await createOwnerSession(database)

    const [universalEntry] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-234any',
        kind: 'entry',
        title: '通用词条',
        content: '通用正文',
        realms: [],
      })
      .returning()
    const [workEntry] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-234wrk',
        kind: 'entry',
        title: '工作词条',
        content: '工作正文',
        realms: ['work'],
      })
      .returning()
    const [personalEntry] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-234prs',
        kind: 'entry',
        title: '个人词条',
        content: '个人正文',
        realms: ['personal'],
      })
      .returning()
    const [deletedWorkEntry] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-234deg',
        kind: 'entry',
        title: '已删工作词条',
        content: '已删正文',
        realms: ['work'],
        deletedAt: new Date(),
      })
      .returning()
    const [expiredWorkEntry] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-234exp',
        kind: 'entry',
        title: '过期工作词条',
        content: '过期正文',
        realms: ['work'],
        validTo: new Date(Date.now() - 60_000),
      })
      .returning()

    await database.db.insert(dreamSuggestions).values([
      {
        kind: 'tidy',
        entryIds: [universalEntry!.id],
        entryVersions: [1],
        reason: '通用整理',
        fingerprint: 'fp-universal-pending',
        status: 'pending',
      },
      {
        kind: 'tidy',
        entryIds: [workEntry!.id],
        entryVersions: [1],
        reason: '工作整理',
        fingerprint: 'fp-work-pending',
        status: 'pending',
      },
      {
        kind: 'tidy',
        entryIds: [workEntry!.id],
        entryVersions: [1],
        proposedRealms: ['work'],
        reason: '工作场域子集建议',
        fingerprint: 'fp-work-valid-proposed',
        status: 'pending',
      },
      {
        kind: 'tidy',
        entryIds: [workEntry!.id],
        entryVersions: [1],
        proposedRealms: ['work', 'personal'],
        reason: '跨场域建议不得计入单场域密钥',
        fingerprint: 'fp-work-cross-proposed',
        status: 'pending',
      },
      {
        kind: 'tidy',
        entryIds: [universalEntry!.id],
        entryVersions: [1],
        proposedRealms: ['personal'],
        reason: '通用词条归入无权场域的建议不得计入受限密钥',
        fingerprint: 'fp-universal-personal-proposed',
        status: 'pending',
      },
      {
        kind: 'tidy',
        entryIds: [personalEntry!.id],
        entryVersions: [1],
        reason: '个人整理',
        fingerprint: 'fp-personal-pending',
        status: 'pending',
      },
      {
        kind: 'merge_duplicates',
        entryIds: [workEntry!.id, personalEntry!.id],
        entryVersions: [1, 1],
        reason: '跨场域合并',
        fingerprint: 'fp-mixed-pending',
        status: 'pending',
      },
      {
        kind: 'tidy',
        entryIds: [deletedWorkEntry!.id],
        entryVersions: [1],
        reason: '关联已删词条',
        fingerprint: 'fp-deleted-pending',
        status: 'pending',
      },
      {
        kind: 'tidy',
        entryIds: [expiredWorkEntry!.id],
        entryVersions: [1],
        reason: '关联已过期词条',
        fingerprint: 'fp-expired-pending',
        status: 'pending',
      },
      {
        kind: 'tidy',
        entryIds: ['00000000-0000-4000-8000-000000000999'],
        entryVersions: [1],
        reason: '关联孤儿词条',
        fingerprint: 'fp-orphan-pending',
        status: 'pending',
      },
      {
        kind: 'tidy',
        entryIds: [workEntry!.id],
        entryVersions: [1],
        reason: '已应用建议不计数',
        fingerprint: 'fp-work-applied',
        status: 'applied',
      },
    ])

    const allKey = await issueTestApiKey(database, {
      runtimeFamily: 'hob',
      allowedRealms: null,
    })
    const workKey = await issueTestApiKey(database, {
      runtimeFamily: 'hob',
      allowedRealms: ['work'],
    })
    const universalKey = await issueTestApiKey(database, {
      runtimeFamily: 'hob',
      allowedRealms: [],
    })

    const allWhoami = WhoAmIResponse.parse(
      await (
        await app.request('/v1/whoami', { headers: { authorization: `Bearer ${allKey.key}` } })
      ).json(),
    )
    expect(allWhoami.pendingDreamCount).toBe(7)

    const workWhoami = WhoAmIResponse.parse(
      await (
        await app.request('/v1/whoami', { headers: { authorization: `Bearer ${workKey.key}` } })
      ).json(),
    )
    expect(workWhoami.pendingDreamCount).toBe(3)

    const universalWhoami = WhoAmIResponse.parse(
      await (
        await app.request('/v1/whoami', {
          headers: { authorization: `Bearer ${universalKey.key}` },
        })
      ).json(),
    )
    expect(universalWhoami.pendingDreamCount).toBe(1)
  })

  it('支持签发、更新、轮换 omp 运行时访问密钥并在 whoami 返回 omp 标识', async () => {
    const app = createTestApp(database, { masterKey: testMasterKey() })
    const { cookie } = await createOwnerSession(database)

    const createRes = await app.request('/v1/console/keys', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        name: 'MacBook Oh My Pi',
        runtimeFamily: 'omp',
        envs: ['mac'],
        allowedRealms: null,
        canWrite: true,
        canResolveCredentials: false,
      }),
    })
    expect(createRes.status).toBe(201)
    const issued = IssuedApiKeyResponse.parse(await createRes.json())
    expect(issued.item.runtimeFamily).toBe('omp')

    const whoamiRes = await app.request('/v1/whoami', {
      headers: { authorization: `Bearer ${issued.key}` },
    })
    expect(whoamiRes.status).toBe(200)
    const whoami = WhoAmIResponse.parse(await whoamiRes.json())
    expect(whoami.key.runtimeFamily).toBe('omp')
    expect(whoami.client).toEqual({
      slug: 'omp',
      name: 'MacBook Oh My Pi',
      runtimeFamily: 'omp',
    })

    const rotateRes = await app.request(`/v1/console/keys/${issued.item.id}/rotate`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({}),
    })
    expect(rotateRes.status).toBe(200)
    const rotated = IssuedApiKeyResponse.parse(await rotateRes.json())
    expect(rotated.item.runtimeFamily).toBe('omp')
  })

  it('canRevealCredentials 三层拦截、PATCH 关闭解析时级联清空并记审计、轮换继承与 DB CHECK 约束', async () => {
    const app = createTestApp(database, { masterKey: testMasterKey() })
    const { cookie } = await createOwnerSession(database)

    // 1. 契约层拦截：创建时 resolve=false + reveal=true 返回 400
    const badCreate = await app.request('/v1/console/keys', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        name: 'Bad Key',
        canResolveCredentials: false,
        canRevealCredentials: true,
      }),
    })
    expect(badCreate.status).toBe(400)

    // 2. 合法创建：resolve=true + reveal=true
    const createRes = await app.request('/v1/console/keys', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        name: 'Primary Mac',
        runtimeFamily: 'claudecode',
        allowedRealms: ['work'],
        canWrite: true,
        canResolveCredentials: true,
        canRevealCredentials: true,
      }),
    })
    expect(createRes.status).toBe(201)
    const issued = IssuedApiKeyResponse.parse(await createRes.json())
    expect(issued.item.canResolveCredentials).toBe(true)
    expect(issued.item.canRevealCredentials).toBe(true)

    // whoami 暴露 canRevealCredentials
    const whoamiRes = await app.request('/v1/whoami', {
      headers: { authorization: `Bearer ${issued.key}` },
    })
    expect(WhoAmIResponse.parse(await whoamiRes.json()).key.canRevealCredentials).toBe(true)

    // 3. 轮换继承 canRevealCredentials=true
    const rotateRes = await app.request(`/v1/console/keys/${issued.item.id}/rotate`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({}),
    })
    expect(rotateRes.status).toBe(200)
    const rotated = IssuedApiKeyResponse.parse(await rotateRes.json())
    expect(rotated.item.canResolveCredentials).toBe(true)
    expect(rotated.item.canRevealCredentials).toBe(true)

    // 4. PATCH 仅关闭 canResolveCredentials 时自动级联清空 canRevealCredentials 并同步写入审计
    const cascadeRes = await app.request(`/v1/console/keys/${rotated.item.id}`, {
      method: 'PATCH',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({ canResolveCredentials: false }),
    })
    expect(cascadeRes.status).toBe(200)
    const cascaded = ApiKeyView.parse(await cascadeRes.json())
    expect(cascaded.canResolveCredentials).toBe(false)
    expect(cascaded.canRevealCredentials).toBe(false)

    const [updateAudit] = await database.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'key.update'))
    expect(updateAudit?.meta).toMatchObject({
      changedFields: ['canResolveCredentials', 'canRevealCredentials'],
      prevCanResolveCredentials: true,
      nextCanResolveCredentials: false,
      prevCanRevealCredentials: true,
      nextCanRevealCredentials: false,
    })

    // 5. 当前 resolve=false 时，单独 PATCH { canRevealCredentials: true } 必须返回 400
    const badPatch = await app.request(`/v1/console/keys/${rotated.item.id}`, {
      method: 'PATCH',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({ canRevealCredentials: true }),
    })
    expect(badPatch.status).toBe(400)

    // 6. 数据库 CHECK 约束兜底拦截直接非法写入
    await expect(
      database.db.insert(apiKeys).values({
        name: 'Raw Illegal',
        prefix: 'kioku_rawchk',
        secretHash: 'hash',
        canResolveCredentials: false,
        canRevealCredentials: true,
      }),
    ).rejects.toThrow()

    // 7. GET /v1/console/keys 默认排除已吊销密钥，includeRevoked=true 包含已吊销密钥以支撑日志来源筛选
    const activeOnlyRes = await app.request('/v1/console/keys', {
      headers: consoleHeaders(cookie),
    })
    expect(activeOnlyRes.status).toBe(200)
    const activeList = (await activeOnlyRes.json()) as {
      items: { id: string; revokedAt: string | null }[]
    }
    expect(activeList.items.every((item) => item.revokedAt === null)).toBe(true)
    expect(activeList.items.some((item) => item.id === issued.item.id)).toBe(false)

    const withRevokedRes = await app.request('/v1/console/keys?includeRevoked=true', {
      headers: consoleHeaders(cookie),
    })
    expect(withRevokedRes.status).toBe(200)
    const allList = (await withRevokedRes.json()) as {
      items: { id: string; revokedAt: string | null }[]
    }
    expect(
      allList.items.some((item) => item.id === issued.item.id && item.revokedAt !== null),
    ).toBe(true)
    expect(
      allList.items.some((item) => item.id === rotated.item.id && item.revokedAt === null),
    ).toBe(true)
  })
})
