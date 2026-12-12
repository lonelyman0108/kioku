import {
  API_GENERATION,
  resolveUpdateChannel,
  SystemInfoResponse,
  UpdateCheckPreferenceResponse,
  UpdateCheckResult,
} from '@kioku/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { CredentialService } from '../../credential/service'
import { keyIdOf, keyringOf } from '../../crypto/keyring'
import type { Database } from '../../db/client'
import { entries } from '../../db/schema'
import { createLogger } from '../../http/logger'
import { saveInstanceLocale } from '../../i18n'
import { EntryService } from '../../memory/service'
import { createUpdateChecker, loadUpdateCheckPreference } from '../../system/updateCheck'
import {
  consoleHeaders,
  createOwnerSession,
  createTestApp,
  entryInput,
  openTestDatabase,
  resetDatabase,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { BUILD } from '../../version'

describe.skipIf(!testDatabaseUrl)('GET /v1/console/system 系统信息端点', () => {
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

  it('未登录返回 401，登录后返回脱敏的构建、运行环境、扩展、主密钥指纹与准确数据规模', async () => {
    const masterKey = testMasterKey()
    const logger = createLogger({ level: 'warn' })
    const app = createTestApp(database, { masterKey, logger })

    const unauth = await app.request('/v1/console/system')
    expect(unauth.status).toBe(401)

    const { cookie } = await createOwnerSession(database)
    await saveInstanceLocale(database.db, 'zh-TW')

    const entrySvc = new EntryService(database.db, masterKey, null)
    const credSvc = new CredentialService(database.db, masterKey)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    // 2 条活跃正式记忆 + 1 条已软删记忆（不计入）
    await entrySvc.create(consoleScope, entryInput({ title: '活跃记忆 A', content: '正文 A' }))
    await entrySvc.create(consoleScope, entryInput({ title: '活跃记忆 B', content: '正文 B' }))
    const deleted = await entrySvc.create(
      consoleScope,
      entryInput({ title: '已删除记忆', content: '正文 C' }),
    )
    await entrySvc.remove(consoleScope, deleted.entry.shortId)

    // 1 条活跃会话摘要 + 1 条已过期会话摘要（不计入）
    await entrySvc.writeEpisode({
      deviceKey: 'dev-1',
      projectSlug: 'kioku',
      title: '活跃会话摘要',
      content: '今天推进了系统信息页设计。',
      realms: [],
    })
    const expiredEp = await entrySvc.writeEpisode({
      deviceKey: 'dev-1',
      projectSlug: 'kioku',
      title: '已过期会话摘要',
      content: '已过期的旧摘要。',
      realms: [],
    })
    await database.db
      .update(entries)
      .set({ validTo: new Date(Date.now() - 60_000) })
      .where(eq(entries.shortId, expiredEp.shortId))

    // 1 条托管凭据
    await credSvc.create({
      slug: 'sys-info-cred',
      label: '测试凭据',
      value: 'top-secret-never-leak-value',
    })

    const res = await app.request('/v1/console/system', {
      headers: consoleHeaders(cookie),
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')

    const rawText = await res.text()
    // 绝不泄露数据库连接串、凭据密文或明文值
    expect(rawText).not.toContain('postgres://')
    expect(rawText).not.toContain('postgresql://')
    expect(rawText).not.toContain('top-secret-never-leak-value')
    expect(rawText).not.toContain(keyringOf(masterKey).current.toString('hex'))

    const parsed = SystemInfoResponse.parse(JSON.parse(rawText))
    expect(parsed.build).toEqual({
      version: BUILD.version,
      commit: BUILD.commit,
      builtAt: BUILD.builtAt,
      api: API_GENERATION,
    })
    expect(parsed.runtime.nodeVersion).toBe(process.version)
    expect(parsed.runtime.uptimeSeconds).toBeGreaterThanOrEqual(0)
    expect(parsed.runtime.logLevel).toBe('warn')
    expect(parsed.runtime.locale).toBe('zh-TW')

    expect(parsed.database.version).toMatch(/^\d+/)
    expect(parsed.database.sizeBytes).toBeGreaterThan(0)
    expect(parsed.database.extensions.map((e) => e.name)).toEqual(['vector', 'zhparser'])
    expect(parsed.database.extensions.every((e) => e.installed)).toBe(true)

    expect(parsed.masterKey).toEqual({
      configured: true,
      keyId: keyIdOf(keyringOf(masterKey).current),
    })
    expect(parsed.counts).toEqual({
      entries: 2,
      episodes: 1,
      credentials: 1,
    })
  })

  it('未配置主密钥时返回 configured=false 与 keyId=null', async () => {
    const app = createTestApp(database, { masterKey: null })
    const { cookie } = await createOwnerSession(database)

    const res = await app.request('/v1/console/system', {
      headers: consoleHeaders(cookie),
    })
    expect(res.status).toBe(200)
    const parsed = SystemInfoResponse.parse(await res.json())
    expect(parsed.masterKey).toEqual({
      configured: false,
      keyId: null,
    })
    expect(parsed.counts).toEqual({
      entries: 0,
      episodes: 0,
      credentials: 0,
    })
    expect(parsed.updateCheck).toEqual({
      channel: resolveUpdateChannel(BUILD.version),
      autoCheckEnabled: true,
      lastResult: null,
      stale: true,
    })
  })

  it('版本更新检查与自动检测开关持久化：支持手动触发、更新缓存与关闭自动检测', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          tag_name: 'v9.9.9',
          html_url: 'https://github.com/lonelyman0108/kioku/releases/tag/v9.9.9',
          published_at: '2026-12-12T08:00:00Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    const updateChecker = createUpdateChecker({
      currentVersion: 'v1.3.0',
      currentCommit: 'a03fa76e13ee1c64e826f2a6d78cf416d2bc7513',
      fetchFn: fetchMock,
    })
    const app = createTestApp(database, { masterKey: null, updateChecker })

    // 未登录拒绝访问
    const unauthCheck = await app.request('/v1/console/system/check-update', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ force: true }),
    })
    expect(unauthCheck.status).toBe(401)
    const unauthPref = await app.request('/v1/console/settings/update-check', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    })
    expect(unauthPref.status).toBe(401)

    const { cookie } = await createOwnerSession(database)

    // GET /v1/console/system 不会主动发起外部请求
    const before = SystemInfoResponse.parse(
      await (await app.request('/v1/console/system', { headers: consoleHeaders(cookie) })).json(),
    )
    expect(before.updateCheck).toEqual({
      channel: 'stable',
      autoCheckEnabled: true,
      lastResult: null,
      stale: true,
    })
    expect(fetchMock).not.toHaveBeenCalled()

    // 触发检查后写入缓存，后续 GET /v1/console/system 直接返回非 stale 结果
    const checkRes = await app.request('/v1/console/system/check-update', {
      method: 'POST',
      headers: { ...consoleHeaders(cookie), 'content-type': 'application/json' },
      body: JSON.stringify({ force: false }),
    })
    expect(checkRes.status).toBe(200)
    expect(checkRes.headers.get('cache-control')).toBe('no-store')
    const checkBody = UpdateCheckResult.parse(await checkRes.json())
    expect(checkBody.channel).toBe('stable')
    expect(checkBody.status).toBe('update_available')
    expect(checkBody.latestVersion).toBe('v9.9.9')

    // 关闭自动检测并确认持久化
    const prefRes = await app.request('/v1/console/settings/update-check', {
      method: 'PUT',
      headers: { ...consoleHeaders(cookie), 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    })
    expect(prefRes.status).toBe(200)
    expect(prefRes.headers.get('cache-control')).toBe('no-store')
    expect(UpdateCheckPreferenceResponse.parse(await prefRes.json())).toEqual({
      autoCheckEnabled: false,
    })

    const after = SystemInfoResponse.parse(
      await (await app.request('/v1/console/system', { headers: consoleHeaders(cookie) })).json(),
    )
    expect(after.updateCheck.autoCheckEnabled).toBe(false)
    expect(after.updateCheck.stale).toBe(false)
    expect(after.updateCheck.lastResult?.latestVersion).toBe('v9.9.9')

    // 未写入库前按 KIOKU_CHECK_UPDATES 环境变量回退，入库后以库内值为准
    await resetDatabase(database)
    expect(await loadUpdateCheckPreference(database.db, { KIOKU_CHECK_UPDATES: 'false' })).toBe(
      false,
    )
    expect(await loadUpdateCheckPreference(database.db, {})).toBe(true)
  })
})
