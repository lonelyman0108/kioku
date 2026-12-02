import { EntryDetailResponse, EntryListResponse, EntryView } from '@kioku/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { dreamSuggestions, EMBEDDING_DIMENSIONS, entries, entryEmbeddings } from '../../db/schema'
import { EntryService } from '../../memory/service'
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

describe.skipIf(!testDatabaseUrl)('近期摘要状态筛选、过期口径统一与控制台标记已整理', () => {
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

  it('按 episodeState 准确筛选待整理与已整理摘要，并保证计数恒等式与分面过期口径一致', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const { cookie } = await createOwnerSession(database)
    const credSvc = new CredentialService(database.db, masterKey)
    const entrySvc = new EntryService(database.db, masterKey, credSvc, null)

    // 1. 两条有效未整理摘要、一条有效已整理摘要
    const uncheckedA = await entrySvc.writeEpisode({
      title: '排障摘要 Alpha',
      content: '排查网关超时与重试退避策略。',
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      envs: ['mac'],
      realms: ['work'],
      projects: ['kioku'],
      ttlDays: 7,
    })
    const uncheckedB = await entrySvc.writeEpisode({
      title: '排障摘要 Beta',
      content: '记录本地缓存失效排查结论。',
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      envs: ['mac'],
      realms: ['work'],
      projects: ['kioku'],
      ttlDays: 7,
    })
    const checkedEp = await entrySvc.writeEpisode({
      title: '已整理摘要 Gamma',
      content: '旧会话记录已完成整理。',
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      envs: ['mac'],
      realms: ['work'],
      projects: ['kioku'],
      ttlDays: 7,
    })
    await database.db
      .update(entries)
      .set({ dreamCheckedVersion: checkedEp.version })
      .where(eq(entries.id, checkedEp.id))

    // 2. 一条已过期摘要（独占冷门项目与多维分面）
    const expiredEp = await entrySvc.writeEpisode({
      title: '已过期摘要 Delta',
      content: '超过有效期的临时会话摘要。',
      deviceKey: 'dev-old',
      projectSlug: 'expired-only-proj',
      envs: ['freebsd'],
      realms: ['legacy-realm'],
      projects: ['expired-only-proj'],
      ttlDays: 1,
    })
    await database.db
      .update(entries)
      .set({
        validTo: new Date(Date.now() - 3600_000),
        runtimes: ['legacy-rt'],
        topics: ['expired-topic'],
      })
      .where(eq(entries.id, expiredEp.id))

    // 3. 一条已过期的正式记忆（正式记忆过期后仍须保留可见，不得被隐藏）
    const expiredFormalRes = await app.request('/v1/console/entries', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        title: '历史里程碑记录',
        content: '正式记忆即便超过 validTo 也仍须留在列表与分面中。',
        envs: ['linux'],
        realms: ['ops'],
        projects: ['expired-formal-proj'],
        topics: ['milestone'],
      }),
    })
    expect(expiredFormalRes.status).toBe(201)
    const expiredFormal = EntryDetailResponse.parse(await expiredFormalRes.json()).entry
    await database.db
      .update(entries)
      .set({ validTo: new Date(Date.now() - 3600_000) })
      .where(eq(entries.id, expiredFormal.id))

    // 全部摘要视图：排除过期摘要，且 episodesUnchecked + episodesChecked === episodes
    const episodesAll = EntryListResponse.parse(
      await (
        await app.request('/v1/console/entries?tab=episodes', {
          headers: { cookie },
        })
      ).json(),
    )
    expect(episodesAll.counts.episodes).toBe(3)
    expect(episodesAll.counts.episodesUnchecked).toBe(2)
    expect(episodesAll.counts.episodesChecked).toBe(1)
    expect(
      (episodesAll.counts.episodesUnchecked ?? 0) + (episodesAll.counts.episodesChecked ?? 0),
    ).toBe(episodesAll.counts.episodes)
    expect(episodesAll.items.map((item) => item.shortId).sort()).toEqual(
      [uncheckedA.shortId, uncheckedB.shortId, checkedEp.shortId].sort(),
    )
    const checkedRow = episodesAll.items.find((item) => item.shortId === checkedEp.shortId)
    const uncheckedRow = episodesAll.items.find((item) => item.shortId === uncheckedA.shortId)
    expect(checkedRow?.dreamChecked).toBe(true)
    expect(uncheckedRow?.dreamChecked).toBe(false)

    // 分面口径统一：过期摘要独占的项目与分面完全排除，正式记忆与摘要项目计数分口径统计不串数
    expect(episodesAll.facets.projects).not.toContain('expired-only-proj')
    expect(episodesAll.facets.projectCounts?.['expired-only-proj']).toBeUndefined()
    expect(episodesAll.facets.episodeProjectCounts?.['expired-only-proj']).toBeUndefined()
    expect(episodesAll.facets.envs).not.toContain('freebsd')
    expect(episodesAll.facets.realms).not.toContain('legacy-realm')
    expect(episodesAll.facets.runtimes).not.toContain('legacy-rt')
    expect(episodesAll.facets.topics).not.toContain('expired-topic')

    expect(episodesAll.facets.projects).toContain('expired-formal-proj')
    expect(episodesAll.facets.projectCounts?.['expired-formal-proj']).toBe(1)
    expect(episodesAll.facets.projectCounts?.kioku).toBeUndefined()
    expect(episodesAll.facets.projects).toContain('kioku')
    expect(episodesAll.facets.episodeProjectCounts?.kioku).toBe(3)
    expect(episodesAll.facets.episodeProjectCounts?.['expired-formal-proj']).toBeUndefined()
    expect(episodesAll.facets.viewProjectCounts).toEqual({ kioku: 3 })

    // 待整理子叶筛选 + 分页游标
    const page1 = EntryListResponse.parse(
      await (
        await app.request('/v1/console/entries?tab=episodes&episodeState=unchecked&limit=1', {
          headers: { cookie },
        })
      ).json(),
    )
    expect(page1.items).toHaveLength(1)
    expect(page1.items[0]?.dreamChecked).toBe(false)
    expect(page1.nextCursor).toBeTruthy()
    expect(page1.facets.viewProjectCounts).toEqual({ kioku: 2 })

    const page2 = EntryListResponse.parse(
      await (
        await app.request(
          `/v1/console/entries?tab=episodes&episodeState=unchecked&limit=1&cursor=${encodeURIComponent(page1.nextCursor!)}`,
          { headers: { cookie } },
        )
      ).json(),
    )
    expect(page2.items).toHaveLength(1)
    expect(page2.items[0]?.dreamChecked).toBe(false)
    expect([page1.items[0]!.shortId, page2.items[0]!.shortId].sort()).toEqual(
      [uncheckedA.shortId, uncheckedB.shortId].sort(),
    )

    // 关键词 + episodeState 组合筛选
    const filteredUnchecked = EntryListResponse.parse(
      await (
        await app.request(
          `/v1/console/entries?tab=episodes&episodeState=unchecked&q=${encodeURIComponent('网关超时')}`,
          { headers: { cookie } },
        )
      ).json(),
    )
    expect(filteredUnchecked.items.map((item) => item.shortId)).toEqual([uncheckedA.shortId])

    // 已整理子叶筛选
    const checkedOnly = EntryListResponse.parse(
      await (
        await app.request('/v1/console/entries?tab=episodes&episodeState=checked', {
          headers: { cookie },
        })
      ).json(),
    )
    expect(checkedOnly.items.map((item) => item.shortId)).toEqual([checkedEp.shortId])
    expect(checkedOnly.items[0]?.dreamChecked).toBe(true)
    expect(checkedOnly.facets.viewProjectCounts).toEqual({ kioku: 1 })

    // 非 episodes 分栏忽略 episodeState，且过期正式记忆仍可见；viewProjectCounts 严格仅含正式记忆项目
    const allTabIgnored = EntryListResponse.parse(
      await (
        await app.request('/v1/console/entries?tab=all&episodeState=checked', {
          headers: { cookie },
        })
      ).json(),
    )
    expect(allTabIgnored.counts.all).toBe(1)
    expect(allTabIgnored.items.map((item) => item.shortId)).toEqual([expiredFormal.shortId])
    expect(allTabIgnored.facets.viewProjectCounts).toEqual({ 'expired-formal-proj': 1 })

    // 直链读取已过期摘要仍允许返回详情（用于展示过期横幅）
    const expiredDetailRes = await app.request(`/v1/console/entries/${expiredEp.shortId}`, {
      headers: { cookie },
    })
    expect(expiredDetailRes.status).toBe(200)
    const expiredDetail = EntryDetailResponse.parse(await expiredDetailRes.json())
    expect(expiredDetail.entry.shortId).toBe(expiredEp.shortId)
    expect(expiredDetail.entry.dreamChecked).toBe(false)
  })

  it('控制台专用 mark-checked 幂等推进 dreamCheckedVersion，不动版本/信号向量/待确认建议并拦截非摘要与非控制台调用', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const { cookie } = await createOwnerSession(database)
    const credSvc = new CredentialService(database.db, masterKey)
    const entrySvc = new EntryService(database.db, masterKey, credSvc, null)

    const ep = await entrySvc.writeEpisode({
      title: '待标记会话摘要',
      content: '包含一条待确认偏好信号与信号向量。',
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      envs: ['mac'],
      realms: ['work'],
      projects: ['kioku'],
      ttlDays: 14,
    })

    // 写入一条模拟信号向量与一条 pending 建议，验证 mark-checked 不会误删或改动
    const unitVector = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => (i === 0 ? 1 : 0))
    await database.db.insert(entryEmbeddings).values({
      entryId: ep.id,
      model: 'test-embed-model',
      contentHash: 'signal-hash-sample',
      embedding: unitVector,
    })
    const [pendingSug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'distill_episode',
        entryIds: [ep.id],
        entryVersions: [ep.version],
        proposedTitle: '提炼规范',
        proposedContent: '从会话摘要提炼的正文',
        reason: '测试待确认建议保留',
        fingerprint: 'fp-mark-checked-keep-pending',
      })
      .returning()

    const beforeRow = (
      await database.db.select().from(entries).where(eq(entries.id, ep.id)).limit(1)
    )[0]!
    expect(beforeRow.dreamCheckedVersion).toBe(0)

    // 1. 正常调用 mark-checked
    const markRes = await app.request(`/v1/console/entries/${ep.shortId}/mark-checked`, {
      method: 'POST',
      headers: consoleHeaders(cookie, false),
    })
    expect(markRes.status).toBe(200)
    const markedView = EntryView.parse(await markRes.json())
    expect(markedView.dreamChecked).toBe(true)
    expect(markedView.version).toBe(ep.version)
    expect(markedView.updatedAt).toBe(beforeRow.updatedAt.toISOString())

    // 验证信号向量、pending 建议与行版本完全保留
    const afterEmbeds = await database.db
      .select()
      .from(entryEmbeddings)
      .where(eq(entryEmbeddings.entryId, ep.id))
    expect(afterEmbeds).toHaveLength(1)
    expect(afterEmbeds[0]?.contentHash).toBe('signal-hash-sample')

    const afterSug = (
      await database.db
        .select()
        .from(dreamSuggestions)
        .where(eq(dreamSuggestions.id, pendingSug!.id))
        .limit(1)
    )[0]!
    expect(afterSug.status).toBe('pending')

    // 验证列表计数立即迁移到已整理
    const countsAfter = EntryListResponse.parse(
      await (
        await app.request('/v1/console/entries?tab=episodes', {
          headers: { cookie },
        })
      ).json(),
    ).counts
    expect(countsAfter.episodes).toBe(1)
    expect(countsAfter.episodesUnchecked).toBe(0)
    expect(countsAfter.episodesChecked).toBe(1)

    // 2. 再次调用幂等返回 200
    const repeatRes = await app.request(`/v1/console/entries/${ep.shortId}/mark-checked`, {
      method: 'POST',
      headers: consoleHeaders(cookie, false),
    })
    expect(repeatRes.status).toBe(200)
    const repeatView = EntryView.parse(await repeatRes.json())
    expect(repeatView.dreamChecked).toBe(true)
    expect(repeatView.version).toBe(ep.version)

    // 3. 对正式记忆调用返回 400
    const formalRes = await app.request('/v1/console/entries', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({ title: '正式记忆', content: '非摘要不可调用 mark-checked' }),
    })
    const formal = EntryDetailResponse.parse(await formalRes.json()).entry
    const badKindRes = await app.request(`/v1/console/entries/${formal.shortId}/mark-checked`, {
      method: 'POST',
      headers: consoleHeaders(cookie, false),
    })
    expect(badKindRes.status).toBe(400)

    // 4. 软删除后的摘要与不存在的短 ID 返回 404
    const delRes = await app.request(`/v1/console/entries/${ep.shortId}`, {
      method: 'DELETE',
      headers: consoleHeaders(cookie, false),
    })
    expect(delRes.status).toBe(204)

    const deletedMarkRes = await app.request(`/v1/console/entries/${ep.shortId}/mark-checked`, {
      method: 'POST',
      headers: consoleHeaders(cookie, false),
    })
    expect(deletedMarkRes.status).toBe(404)

    const missingMarkRes = await app.request('/v1/console/entries/m-222222/mark-checked', {
      method: 'POST',
      headers: consoleHeaders(cookie, false),
    })
    expect(missingMarkRes.status).toBe(404)

    // 5. 未登录与 API Key 均不可访问 mark-checked，服务层对非控制台 scope 强制 403
    const unauthRes = await app.request(`/v1/console/entries/${formal.shortId}/mark-checked`, {
      method: 'POST',
      headers: { 'sec-fetch-site': 'same-origin' },
    })
    expect(unauthRes.status).toBe(401)

    const issuedKey = await issueTestApiKey(database, { name: 'mcp-agent', canWrite: true })
    const bearerRes = await app.request(`/v1/console/entries/${formal.shortId}/mark-checked`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${issuedKey.key}`,
        'sec-fetch-site': 'same-origin',
      },
    })
    expect(bearerRes.status).toBe(401)

    await expect(
      entrySvc.markEpisodeDreamChecked(
        {
          kind: 'key',
          keyId: issuedKey.id,
          name: 'mcp-agent',
          prefix: issuedKey.prefix,
          runtimeFamily: 'claudecode',
          envs: [],
          allowedRealms: null,
          focusRealms: null,
          canWrite: true,
          canResolveCredentials: false,
        },
        formal.shortId,
      ),
    ).rejects.toMatchObject({ status: 403 })
  })
})
