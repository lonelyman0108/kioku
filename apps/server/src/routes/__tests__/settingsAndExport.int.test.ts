import {
  ModelsSettingsResponse,
  RebuildEmbeddingsResponse,
  TestModelResponse,
} from '@kioku/contracts'
import { count, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import {
  deviceGrants,
  EMBEDDING_DIMENSIONS,
  entries,
  entryEmbeddings,
  sessions,
  settings,
} from '../../db/schema'
import { embedEntryIds } from '../../embedding/worker'
import { planScheduledDreamRuns } from '../../extraction/dreamCatchup'
import { cleanupExpired } from '../../jobs/cleanup'
import { EntryService } from '../../memory/service'
import { recordDreamRun } from '../../models/store'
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
import { startFakeOpenAi, type FakeOpenAiServer } from '../../testing/fakeOpenAi'

describe.skipIf(!testDatabaseUrl)('模型设置、向量回填、数据导出与过期清理', () => {
  let database: Database
  let fakeAi: FakeOpenAiServer

  beforeAll(async () => {
    database = await openTestDatabase()
    fakeAi = await startFakeOpenAi()
  })

  beforeEach(async () => {
    await resetDatabase(database)
  })

  afterAll(async () => {
    await fakeAi.close()
    await database.close()
  })

  it('保存与测试模型配置、切换嵌入模型时清空旧向量并触发回填、导出永不泄露原始凭据', async () => {
    const masterKey = testMasterKey()
    let backfillCalls = 0
    const app = createTestApp(database, {
      masterKey,
      jobs: {
        enqueueEmbed: () => {},
        enqueueBackfill: async () => {
          backfillCalls++
          return true
        },
        enqueueExtraction: async () => {},
        enqueueDream: async () => ({
          started: true,
          status: 'started',
          position: 0,
          jobId: 'run-1',
          runId: 'run-1',
        }),
      },
    })
    const { cookie } = await createOwnerSession(database)
    const credSvc = new CredentialService(database.db, masterKey)
    const entrySvc = new EntryService(database.db, masterKey, credSvc, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    // 写入一条记忆与一条敏感凭据
    const created = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '架构备忘',
        content: '使用 {{cred:aws-key}} 访问对象存储。',
        isPinned: true,
        topics: ['storage'],
      }),
    )
    await credSvc.create({
      slug: 'aws-key',
      label: 'AWS Key',
      value: 'AKIA_SUPER_SECRET_NEVER_EXPORT',
      allowedRealms: ['work'],
    })

    // 1. PUT 保存嵌入与对话模型（验证 API Key 加密落库、返回仅 hasApiKey=true）
    const put1 = await app.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        providers: [
          {
            id: 'p_embed',
            name: '嵌入渠道',
            baseUrl: fakeAi.baseUrl,
            apiKey: 'sk-embed-secret',
            enabled: true,
            models: [{ id: 'm_embed', kind: 'embedding', model: 'embed-model-a' }],
          },
          {
            id: 'p_chat',
            name: '对话渠道',
            baseUrl: fakeAi.baseUrl,
            apiKey: 'sk-chat-secret',
            enabled: true,
            models: [{ id: 'm_chat', kind: 'chat_llm', model: 'chat-model-a' }],
          },
        ],
        bindings: {
          embedding: { modelRef: { providerId: 'p_embed', modelId: 'm_embed' } },
          fast: { mode: 'inherit', modelRef: null, reasoningEffort: 'off' },
          organize: {
            modelRef: { providerId: 'p_chat', modelId: 'm_chat' },
            reasoningEffort: 'xhigh',
          },
        },
        dream: {
          enabled: true,
          intervalHours: 12,
          crossMemory: { enabled: true, intervalHours: 168 },
          tidy: { enabled: true, intervalHours: 72 },
        },
      }),
    })
    expect(put1.status).toBe(200)
    const body1 = ModelsSettingsResponse.parse(await put1.json())
    expect(body1.providers.find((p) => p.id === 'p_embed')?.hasApiKey).toBe(true)
    expect(body1.providers.find((p) => p.id === 'p_chat')?.hasApiKey).toBe(true)
    expect(body1.bindings.fast.reasoningEffort).toBe('off')
    expect(body1.bindings.organize.reasoningEffort).toBe('xhigh')
    expect(body1.dream).toEqual({
      enabled: true,
      intervalHours: 12,
      crossMemory: { enabled: true, intervalHours: 168 },
      tidy: { enabled: true, intervalHours: 72 },
    })
    expect(backfillCalls).toBe(1)

    // 验证三种整理模式各自按独立周期与独立 lastRunAt 判定是否到期
    const t0 = new Date('2026-05-01T00:00:00.000Z')
    expect((await planScheduledDreamRuns(database.db, t0)).map((p) => p.mode)).toEqual([
      'standard',
      'cross_memory',
      'tidy',
    ])
    await recordDreamRun(database.db, {
      id: 'sched-std',
      trigger: 'scheduled',
      mode: 'standard',
      createdAt: t0.toISOString(),
      considered: 1,
      suggested: 0,
      outcome: 'ok',
      error: null,
    })
    await recordDreamRun(database.db, {
      id: 'sched-cross',
      trigger: 'scheduled',
      mode: 'cross_memory',
      createdAt: t0.toISOString(),
      considered: 2,
      suggested: 0,
      outcome: 'ok',
      error: null,
    })
    await recordDreamRun(database.db, {
      id: 'sched-tidy',
      trigger: 'scheduled',
      mode: 'tidy',
      createdAt: t0.toISOString(),
      considered: 1,
      suggested: 0,
      outcome: 'ok',
      error: null,
    })
    // 13 小时后仅 standard (12h) 到期
    expect(
      (await planScheduledDreamRuns(database.db, new Date(t0.getTime() + 13 * 3_600_000))).map(
        (p) => p.mode,
      ),
    ).toEqual(['standard'])
    // 73 小时后 standard 与 tidy (72h) 到期，cross_memory (168h) 未到期
    expect(
      (await planScheduledDreamRuns(database.db, new Date(t0.getTime() + 73 * 3_600_000))).map(
        (p) => p.mode,
      ),
    ).toEqual(['standard', 'tidy'])
    // 169 小时后三者均到期
    expect(
      (await planScheduledDreamRuns(database.db, new Date(t0.getTime() + 169 * 3_600_000))).map(
        (p) => p.mode,
      ),
    ).toEqual(['standard', 'cross_memory', 'tidy'])

    // 计算当前模型向量并验证覆盖度
    await embedEntryIds(database.db, masterKey, [created.entry.id])
    const getAfterEmbed = ModelsSettingsResponse.parse(
      await (await app.request('/v1/console/settings/models', { headers: { cookie } })).json(),
    )
    expect(getAfterEmbed.embeddingCoverage).toEqual({
      total: 1,
      embedded: 1,
      model: 'embed-model-a',
    })

    // 2. 测试模型连通性（复用已保存的加密 API Key 须指定渠道标识）
    const missingProviderTest = await app.request('/v1/console/settings/models/test', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        kind: 'embedding',
        baseUrl: fakeAi.baseUrl,
        model: 'embed-model-a',
        useSavedKey: true,
      }),
    })
    expect(missingProviderTest.status).toBe(400)

    const testEmbed = await app.request('/v1/console/settings/models/test', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        kind: 'embedding',
        baseUrl: fakeAi.baseUrl,
        model: 'embed-model-a',
        useSavedKey: true,
        providerId: 'p_embed',
      }),
    })
    expect(testEmbed.status).toBe(200)
    const testEmbedBody = TestModelResponse.parse(await testEmbed.json())
    expect(testEmbedBody.ok).toBe(true)
    expect(testEmbedBody.dimensions).toBe(1024)

    const testChat = await app.request('/v1/console/settings/models/test', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        kind: 'chat_llm',
        baseUrl: fakeAi.baseUrl,
        model: 'chat-model-a',
        useSavedKey: true,
        providerId: 'p_chat',
        reasoningEffort: 'high',
      }),
    })
    expect(testChat.status).toBe(200)
    expect(TestModelResponse.parse(await testChat.json()).ok).toBe(true)
    const lastChatReq = fakeAi.requests.filter((r) => r.path.endsWith('/chat/completions')).at(-1)
    expect((lastChatReq?.body as Record<string, unknown>)?.reasoning_effort).toBe('high')

    // 重置思考等级为跟随默认
    const clearOverride = await app.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        bindings: {
          fast: { mode: 'inherit', modelRef: null, reasoningEffort: 'default' },
          organize: {
            modelRef: { providerId: 'p_chat', modelId: 'm_chat' },
            reasoningEffort: 'default',
          },
        },
      }),
    })
    expect(clearOverride.status).toBe(200)
    const clearedBody = ModelsSettingsResponse.parse(await clearOverride.json())
    expect(clearedBody.bindings.fast.reasoningEffort).toBe('default')
    expect(clearedBody.bindings.organize.reasoningEffort).toBe('default')

    // 3. 切换嵌入模型名：必须清空旧向量并再次触发回填
    const put2 = await app.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        providers: [
          {
            id: 'p_embed',
            name: '嵌入渠道',
            baseUrl: fakeAi.baseUrl,
            enabled: true,
            models: [{ id: 'm_embed', kind: 'embedding', model: 'embed-model-b' }],
          },
          {
            id: 'p_chat',
            name: '对话渠道',
            baseUrl: fakeAi.baseUrl,
            enabled: true,
            models: [{ id: 'm_chat', kind: 'chat_llm', model: 'chat-model-a' }],
          },
        ],
      }),
    })
    expect(put2.status).toBe(200)
    const [embCount] = await database.db.select({ n: count() }).from(entryEmbeddings)
    expect(embCount?.n).toBe(0)
    expect(backfillCalls).toBe(2)

    // 手动触发向量回填
    const backfillRes = await app.request('/v1/console/settings/embedding/backfill', {
      method: 'POST',
      headers: consoleHeaders(cookie),
    })
    expect(backfillRes.status).toBe(200)
    expect(RebuildEmbeddingsResponse.parse(await backfillRes.json()).queued).toBe(1)

    // 4. 导出 JSON 与 Markdown：包含记忆与占位符，绝对不包含真实凭据明文
    const jsonExport = await app.request('/v1/console/export', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({ format: 'json', includeCredentials: false }),
    })
    expect(jsonExport.status).toBe(200)
    const jsonText = await jsonExport.text()
    expect(jsonText).toContain(created.entry.shortId)
    expect(jsonText).toContain('{{cred:aws-key}}')
    expect(jsonText).not.toContain('AKIA_SUPER_SECRET_NEVER_EXPORT')

    const mdExport = await app.request('/v1/console/export', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({ format: 'markdown', includeCredentials: false }),
    })
    expect(mdExport.status).toBe(200)
    const mdText = await mdExport.text()
    expect(mdText).toContain('架构备忘')
    expect(mdText).not.toContain('AKIA_SUPER_SECRET_NEVER_EXPORT')
  })

  it('cleanupExpired 清理过期会话、过期设备授权与超期回收站词条，保留有效记录', async () => {
    const { accountId } = await createOwnerSession(database)
    const past = new Date(Date.now() - 35 * 86_400_000)

    await database.db.insert(sessions).values({
      accountId,
      tokenHash: 'expired-session-hash',
      expiresAt: new Date(Date.now() - 60_000),
    })
    await database.db.insert(deviceGrants).values({
      deviceHash: 'expired-device-hash',
      userHash: 'expired-user-hash',
      runtimeFamily: 'claudecode',
      clientKey: 'ip:127.0.0.1',
      expiresAt: new Date(Date.now() - 60_000),
    })
    await database.db.insert(entries).values({
      shortId: 'm-abc222',
      kind: 'entry',
      title: '超期软删',
      content: '应被清理',
      deletedAt: past,
    })
    await database.db.insert(entries).values({
      shortId: 'm-def222',
      kind: 'entry',
      title: '正常词条',
      content: '应保留',
    })

    const cleaned = await cleanupExpired(database.db)
    expect(cleaned.sessions).toBe(1)
    expect(cleaned.deviceGrants).toBe(1)
    expect(cleaned.entries).toBe(1)

    const remaining = await database.db
      .select({ shortId: entries.shortId })
      .from(entries)
      .where(sql`true`)
    expect(remaining.map((r) => r.shortId)).toEqual(['m-def222'])
  })

  it('首次启用对话模型时联动默认开启增量整理，且尊重用户后续显式关闭', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const { cookie } = await createOwnerSession(database)

    // 1. 仅保存启用深度整理对话模型（未携带 dream）：应自动开启 standard 增量整理（24h）
    const enableRes = await app.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        providers: [
          {
            id: 'p_chat',
            name: '对话渠道',
            baseUrl: fakeAi.baseUrl,
            apiKey: 'sk-first',
            enabled: true,
            models: [{ id: 'm_chat', kind: 'chat_llm', model: 'chat-model-first' }],
          },
        ],
        bindings: {
          organize: {
            modelRef: { providerId: 'p_chat', modelId: 'm_chat' },
            reasoningEffort: 'default',
          },
        },
      }),
    })
    expect(enableRes.status).toBe(200)
    const afterFirstEnable = ModelsSettingsResponse.parse(await enableRes.json())
    expect(afterFirstEnable.dream.enabled).toBe(true)
    expect(afterFirstEnable.dream.intervalHours).toBe(24)

    // 2. 用户显式关闭增量整理
    const disableDreamRes = await app.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        dream: { enabled: false, intervalHours: 24 },
      }),
    })
    expect(disableDreamRes.status).toBe(200)
    expect(ModelsSettingsResponse.parse(await disableDreamRes.json()).dream.enabled).toBe(false)

    // 3. 之后停用再重新启用对话渠道（不带 dream）：不得违背用户显式关闭设置
    await app.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        providers: [
          {
            id: 'p_chat',
            name: '对话渠道',
            baseUrl: fakeAi.baseUrl,
            enabled: false,
            models: [{ id: 'm_chat', kind: 'chat_llm', model: 'chat-model-first' }],
          },
        ],
      }),
    })
    const reEnableRes = await app.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        providers: [
          {
            id: 'p_chat',
            name: '对话渠道',
            baseUrl: fakeAi.baseUrl,
            enabled: true,
            models: [{ id: 'm_chat', kind: 'chat_llm', model: 'chat-model-first' }],
          },
        ],
      }),
    })
    expect(reEnableRes.status).toBe(200)
    expect(ModelsSettingsResponse.parse(await reEnableRes.json()).dream.enabled).toBe(false)

    // 4. 模拟升级前老库：已有无 configuredByUser 的 dream_state 行且之前已配置过 chat_llm（处于关闭态）
    await resetDatabase(database)
    const { cookie: legacyCookie } = await createOwnerSession(database)
    await database.db.insert(settings).values([
      {
        key: 'chat_llm',
        value: {
          baseUrl: fakeAi.baseUrl,
          model: 'legacy-chat',
          enabled: false,
          apiKey: null,
        },
      },
      {
        key: 'dream_state',
        value: {
          enabled: false,
          intervalHours: 24,
          lastRunAt: null,
          lastOutcome: null,
          lastError: null,
          recentRuns: [],
        },
      },
    ])
    const legacyReEnable = await app.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(legacyCookie, true),
      body: JSON.stringify({
        providers: [
          {
            id: 'p_chat',
            name: '对话渠道',
            baseUrl: fakeAi.baseUrl,
            enabled: true,
            models: [{ id: 'm_chat', kind: 'chat_llm', model: 'legacy-chat' }],
          },
        ],
      }),
    })
    expect(legacyReEnable.status).toBe(200)
    expect(ModelsSettingsResponse.parse(await legacyReEnable.json()).dream.enabled).toBe(false)
  })

  it('同模型切换 baseUrl 时按金丝雀余弦决定是否保留向量（同空间保留、异空间或旧端点不可达安全清库）', async () => {
    const masterKey = testMasterKey()
    let backfillCalls = 0
    const app = createTestApp(database, {
      masterKey,
      jobs: {
        enqueueEmbed: () => {},
        enqueueBackfill: async () => {
          backfillCalls++
          return true
        },
        enqueueExtraction: async () => {},
        enqueueDream: async () => ({
          started: true,
          status: 'started',
          position: 0,
          jobId: 'run-canary',
          runId: 'run-canary',
        }),
      },
    })
    const { cookie } = await createOwnerSession(database)
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    const created = await entrySvc.create(
      consoleScope,
      entryInput({ title: '端点切换保留向量验证', content: '同模型切换端点时应保留向量。' }),
    )

    const sameSpaceMirror = await startFakeOpenAi()
    const diffSpaceMirror = await startFakeOpenAi({
      embed: () => {
        const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
        vec[EMBEDDING_DIMENSIONS - 1] = 1
        return vec
      },
    })

    try {
      // 1. 初始保存 fakeAi 并生成 1 条向量
      const initRes = await app.request('/v1/console/settings/models', {
        method: 'PUT',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          providers: [
            {
              id: 'p_embed',
              name: '嵌入渠道',
              baseUrl: fakeAi.baseUrl,
              apiKey: 'sk-embed',
              enabled: true,
              models: [{ id: 'm_embed', kind: 'embedding', model: 'shared-embed-model' }],
            },
          ],
          bindings: {
            embedding: { modelRef: { providerId: 'p_embed', modelId: 'm_embed' } },
          },
        }),
      })
      expect(initRes.status).toBe(200)
      expect(backfillCalls).toBe(1)

      await embedEntryIds(database.db, masterKey, [created.entry.id])
      expect((await database.db.select({ n: count() }).from(entryEmbeddings))[0]?.n).toBe(1)

      // 2. 切换至同向量空间新端点：金丝雀余弦 >= 0.99，跳过清库并保留全部现有向量
      const sameRes = await app.request('/v1/console/settings/models', {
        method: 'PUT',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          providers: [
            {
              id: 'p_embed',
              name: '嵌入渠道',
              baseUrl: sameSpaceMirror.baseUrl,
              enabled: true,
              models: [{ id: 'm_embed', kind: 'embedding', model: 'shared-embed-model' }],
            },
          ],
        }),
      })
      expect(sameRes.status).toBe(200)
      expect((await database.db.select({ n: count() }).from(entryEmbeddings))[0]?.n).toBe(1)
      expect(backfillCalls).toBe(1)

      // 3. 切换至不同向量空间端点：金丝雀余弦 < 0.99，清库并触发回填
      const diffRes = await app.request('/v1/console/settings/models', {
        method: 'PUT',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          providers: [
            {
              id: 'p_embed',
              name: '嵌入渠道',
              baseUrl: diffSpaceMirror.baseUrl,
              enabled: true,
              models: [{ id: 'm_embed', kind: 'embedding', model: 'shared-embed-model' }],
            },
          ],
        }),
      })
      expect(diffRes.status).toBe(200)
      expect((await database.db.select({ n: count() }).from(entryEmbeddings))[0]?.n).toBe(0)
      expect(backfillCalls).toBe(2)

      // 4. 重新嵌入后关闭当前端点，再切回 fakeAi：旧端点不可达时安全清库并触发回填
      await embedEntryIds(database.db, masterKey, [created.entry.id])
      expect((await database.db.select({ n: count() }).from(entryEmbeddings))[0]?.n).toBe(1)
      await diffSpaceMirror.close()

      const deadOldRes = await app.request('/v1/console/settings/models', {
        method: 'PUT',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          providers: [
            {
              id: 'p_embed',
              name: '嵌入渠道',
              baseUrl: fakeAi.baseUrl,
              enabled: true,
              models: [{ id: 'm_embed', kind: 'embedding', model: 'shared-embed-model' }],
            },
          ],
        }),
      })
      expect(deadOldRes.status).toBe(200)
      expect((await database.db.select({ n: count() }).from(entryEmbeddings))[0]?.n).toBe(0)
      expect(backfillCalls).toBe(3)
    } finally {
      await sameSpaceMirror.close().catch(() => undefined)
      await diffSpaceMirror.close().catch(() => undefined)
    }
  })
})
