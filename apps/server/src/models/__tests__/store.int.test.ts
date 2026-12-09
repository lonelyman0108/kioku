import {
  MeResponse,
  ModelsSettingsResponse,
  TestModelResponse,
  TriggerDreamResponse,
} from '@kioku/contracts'
import { count } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import { encryptSecret } from '../../crypto/envelope'
import { keyIdOf } from '../../crypto/keyring'
import type { Database } from '../../db/client'
import { EMBEDDING_DIMENSIONS, entryEmbeddings, settings, turnBuffer } from '../../db/schema'
import { embedEntryIds } from '../../embedding/worker'
import { bufferTurn } from '../../extraction/buffer'
import { EntryService } from '../../memory/service'
import {
  consoleHeaders,
  createOwnerSession,
  createTestApp,
  entryInput,
  issueTestApiKey,
  openTestDatabase,
  resetDatabase,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { startFakeOpenAi, type FakeOpenAiServer } from '../../testing/fakeOpenAi'
import {
  CHAT_LLM_SETTING_KEY,
  fromSealedBuffer,
  loadResolvedChatSlots,
  loadResolvedModelForSlot,
  MODEL_BINDINGS_SETTING_KEY,
  MODEL_PROVIDERS_SETTING_KEY,
  modelSettingAad,
} from '../store'

describe.skipIf(!testDatabaseUrl)('模型库与三槽位 PostgreSQL 集成测试', () => {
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

  it('遗留配置只读兼容不写库，保存模型库后保留历史 AAD、清理遗留键并校验同源测连', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const { cookie } = await createOwnerSession(database)

    const legacyChatSealed = fromSealedBuffer(
      encryptSecret(masterKey.current, 'sk-legacy-secret', modelSettingAad(CHAT_LLM_SETTING_KEY)),
      keyIdOf(masterKey.current),
    )
    await database.db.insert(settings).values({
      key: CHAT_LLM_SETTING_KEY,
      value: {
        baseUrl: fakeAi.baseUrl,
        model: 'legacy-gpt',
        enabled: true,
        apiKey: legacyChatSealed,
        reasoningEffort: 'medium',
        taskReasoningEffort: { fast: 'off', organize: 'high' },
      },
    })

    // 1. GET 只读合成，绝不写库
    const getRes = await app.request('/v1/console/settings/models', { headers: { cookie } })
    expect(getRes.status).toBe(200)
    const before = ModelsSettingsResponse.parse(await getRes.json())
    expect(before.providers).toHaveLength(1)
    expect(before.providers[0]?.id).toBe('p_chat')
    expect(before.providers[0]?.hasApiKey).toBe(true)
    expect(before.bindings.organize.reasoningEffort).toBe('high')
    expect(before.bindings.fast).toEqual({
      mode: 'inherit',
      modelRef: null,
      reasoningEffort: 'off',
    })

    const rawBefore = await database.db.select({ key: settings.key }).from(settings)
    expect(rawBefore.map((r) => r.key)).toEqual([CHAT_LLM_SETTING_KEY])

    // 2. PUT 仅更新模型库（apiKey 省略表示保留旧密文及历史 AAD，清理空别名）
    const putRes = await app.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        providers: [
          {
            id: 'p_chat',
            name: '主网关',
            baseUrl: fakeAi.baseUrl,
            enabled: true,
            models: [
              { id: 'm_chat', kind: 'chat_llm', model: 'legacy-gpt', label: '   ' },
              { id: 'm_fast', kind: 'chat_llm', model: 'fast-gpt', label: '轻量模型' },
              { id: 'm_emb', kind: 'embedding', model: 'embed-small' },
            ],
          },
        ],
      }),
    })
    expect(putRes.status).toBe(200)
    const after = ModelsSettingsResponse.parse(await putRes.json())
    expect(after.providers[0]?.hasApiKey).toBe(true)
    expect(after.providers[0]?.models[0]?.label).toBeUndefined()
    expect(after.providers[0]?.models[1]?.label).toBe('轻量模型')

    const rawAfter = await database.db.select({ key: settings.key }).from(settings)
    expect(rawAfter.map((r) => r.key).sort()).toEqual([
      MODEL_BINDINGS_SETTING_KEY,
      MODEL_PROVIDERS_SETTING_KEY,
    ])

    // 3. 保留的历史密文可正常解开并支持同源测连，异源地址必须返回 400
    const slots = await loadResolvedChatSlots(database.db, masterKey)
    expect(slots.organize?.apiKey).toBe('sk-legacy-secret')

    const sameOriginTest = await app.request('/v1/console/settings/models/test', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        kind: 'chat_llm',
        baseUrl: `${fakeAi.baseUrl}/extra`,
        model: 'legacy-gpt',
        useSavedKey: true,
        providerId: 'p_chat',
      }),
    })
    expect(sameOriginTest.status).toBe(200)
    expect(TestModelResponse.parse(await sameOriginTest.json()).ok).toBe(true)

    const reqCountBeforeBad = fakeAi.requests.length
    const crossOriginTest = await app.request('/v1/console/settings/models/test', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        kind: 'chat_llm',
        baseUrl: 'https://other-host.example.com/v1',
        model: 'legacy-gpt',
        useSavedKey: true,
        providerId: 'p_chat',
      }),
    })
    expect(crossOriginTest.status).toBe(400)
    expect(((await crossOriginTest.json()) as { error: string }).error).toContain('不同源')
    expect(fakeAi.requests.length).toBe(reqCountBeforeBad)
  })

  it('双槽位分流、引用删除保护、嵌入有效变更判定与 dream/buffer/auth 按槽位生效', async () => {
    const masterKey = testMasterKey()
    let backfillCalls = 0
    let dreamCalls = 0
    const jobs = {
      enqueueEmbed: () => {},
      enqueueBackfill: async () => {
        backfillCalls++
        return true
      },
      enqueueExtraction: async () => {},
      enqueueDream: async () => {
        dreamCalls++
        return {
          started: true,
          status: 'started' as const,
          position: 0,
          jobId: 'job-1',
          runId: 'job-1',
        }
      },
    }
    const app = createTestApp(database, { masterKey, jobs })
    const { cookie } = await createOwnerSession(database)
    const credSvc = new CredentialService(database.db, masterKey)
    const entrySvc = new EntryService(database.db, masterKey, credSvc, null)
    const created = await entrySvc.create(
      { kind: 'console', accountId: 'acc', sessionId: 'sess' },
      entryInput({ title: '测试记忆', content: '用于校验向量保留与重建' }),
    )

    // 1. 配置双渠道：p_main（嵌入+深度整理，停用）与 p_fast（快速任务，启用）
    const initRes = await app.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        providers: [
          {
            id: 'p_main',
            name: '主渠道',
            baseUrl: fakeAi.baseUrl,
            apiKey: 'sk-main',
            enabled: true,
            models: [
              { id: 'm_emb', kind: 'embedding', model: 'emb-a' },
              { id: 'm_org', kind: 'chat_llm', model: 'org-model' },
            ],
          },
          {
            id: 'p_fast',
            name: '快速渠道',
            baseUrl: fakeAi.baseUrl,
            apiKey: 'sk-fast',
            enabled: true,
            models: [{ id: 'm_fast', kind: 'chat_llm', model: 'fast-model' }],
          },
        ],
        bindings: {
          embedding: { modelRef: { providerId: 'p_main', modelId: 'm_emb' } },
          fast: {
            mode: 'custom',
            modelRef: { providerId: 'p_fast', modelId: 'm_fast' },
            reasoningEffort: 'off',
          },
          organize: {
            modelRef: { providerId: 'p_main', modelId: 'm_org' },
            reasoningEffort: 'high',
          },
        },
      }),
    })
    expect(initRes.status).toBe(200)
    expect(backfillCalls).toBe(1)

    // 首次启用对话槽位自动开启增量整理
    const initBody = ModelsSettingsResponse.parse(await initRes.json())
    expect(initBody.dream.enabled).toBe(true)

    // 写入向量后，仅改渠道名与密钥不应清空向量或重触发补齐
    await embedEntryIds(database.db, masterKey, [created.entry.id])
    const [embBefore] = await database.db.select({ n: count() }).from(entryEmbeddings)
    expect(embBefore?.n).toBe(1)

    const renameRes = await app.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        providers: [
          {
            id: 'p_main',
            name: '主渠道改名',
            baseUrl: fakeAi.baseUrl,
            apiKey: 'sk-main-rotated',
            enabled: true,
            models: [
              { id: 'm_emb', kind: 'embedding', model: 'emb-a' },
              { id: 'm_org', kind: 'chat_llm', model: 'org-model' },
            ],
          },
          {
            id: 'p_fast',
            name: '快速渠道',
            baseUrl: fakeAi.baseUrl,
            enabled: true,
            models: [{ id: 'm_fast', kind: 'chat_llm', model: 'fast-model' }],
          },
        ],
      }),
    })
    expect(renameRes.status).toBe(200)
    const [embAfterRename] = await database.db.select({ n: count() }).from(entryEmbeddings)
    expect(embAfterRename?.n).toBe(1)
    expect(backfillCalls).toBe(1)

    // 1.5 同名嵌入模型切换上游 baseUrl：金丝雀余弦 >= 0.99 时保留现有向量；不同向量空间则全清旧向量并触发重新补齐
    const altBaseUrl = `${fakeAi.baseUrl.replace('127.0.0.1', 'localhost')}`
    const switchSameSpaceRes = await app.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        providers: [
          {
            id: 'p_main',
            name: '主渠道换同源地址',
            baseUrl: altBaseUrl,
            enabled: true,
            models: [
              { id: 'm_emb', kind: 'embedding', model: 'emb-a' },
              { id: 'm_org', kind: 'chat_llm', model: 'org-model' },
            ],
          },
          {
            id: 'p_fast',
            name: '快速渠道',
            baseUrl: fakeAi.baseUrl,
            enabled: true,
            models: [{ id: 'm_fast', kind: 'chat_llm', model: 'fast-model' }],
          },
        ],
      }),
    })
    expect(switchSameSpaceRes.status).toBe(200)
    const [embAfterSameSpace] = await database.db.select({ n: count() }).from(entryEmbeddings)
    expect(embAfterSameSpace?.n).toBe(1)
    expect(backfillCalls).toBe(1)

    const diffSpaceAi = await startFakeOpenAi({
      embed: () => {
        const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
        vec[EMBEDDING_DIMENSIONS - 1] = 1
        return vec
      },
    })
    try {
      const switchDiffSpaceRes = await app.request('/v1/console/settings/models', {
        method: 'PUT',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          providers: [
            {
              id: 'p_main',
              name: '主渠道换异空间地址',
              baseUrl: diffSpaceAi.baseUrl,
              enabled: true,
              models: [
                { id: 'm_emb', kind: 'embedding', model: 'emb-a' },
                { id: 'm_org', kind: 'chat_llm', model: 'org-model' },
              ],
            },
            {
              id: 'p_fast',
              name: '快速渠道',
              baseUrl: fakeAi.baseUrl,
              enabled: true,
              models: [{ id: 'm_fast', kind: 'chat_llm', model: 'fast-model' }],
            },
          ],
        }),
      })
      expect(switchDiffSpaceRes.status).toBe(200)
      const [embAfterUrlSwitch] = await database.db.select({ n: count() }).from(entryEmbeddings)
      expect(embAfterUrlSwitch?.n).toBe(0)
      expect(backfillCalls).toBe(2)

      // 补建一条向量以验证停用渠道清理逻辑
      await embedEntryIds(database.db, masterKey, [created.entry.id])
      const [embAfterRebuild] = await database.db.select({ n: count() }).from(entryEmbeddings)
      expect(embAfterRebuild?.n).toBe(1)
    } finally {
      await diffSpaceAi.close()
    }

    // 2. 删除仍被槽位引用的渠道必须返回 400 且不破坏库中配置
    const blockedDelete = await app.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        providers: [
          {
            id: 'p_fast',
            name: '快速渠道',
            baseUrl: fakeAi.baseUrl,
            enabled: true,
            models: [{ id: 'm_fast', kind: 'chat_llm', model: 'fast-model' }],
          },
        ],
      }),
    })
    expect(blockedDelete.status).toBe(400)
    expect(((await blockedDelete.json()) as { error: string }).error).toMatch(
      /嵌入与向量索引.*深度整理/,
    )

    // 3. 停用 p_main（仅保留 fast 槽位启用）：
    //    - 嵌入变为不可用 -> 清旧向量，不触发新补齐
    //    - auth/me 的 hasChatModel 与整理入口（organize）对齐为 false
    //    - bufferTurn（检查 fast 槽位）仍允许入桶
    //    - POST /console/dream/run（检查 organize 槽位）拒绝
    const disableMain = await app.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        providers: [
          {
            id: 'p_main',
            name: '主渠道换地址',
            baseUrl: altBaseUrl,
            enabled: false,
            models: [
              { id: 'm_emb', kind: 'embedding', model: 'emb-a' },
              { id: 'm_org', kind: 'chat_llm', model: 'org-model' },
            ],
          },
          {
            id: 'p_fast',
            name: '快速渠道',
            baseUrl: fakeAi.baseUrl,
            enabled: true,
            models: [{ id: 'm_fast', kind: 'chat_llm', model: 'fast-model' }],
          },
        ],
      }),
    })
    expect(disableMain.status).toBe(200)
    const [embAfterDisable] = await database.db.select({ n: count() }).from(entryEmbeddings)
    expect(embAfterDisable?.n).toBe(0)
    expect(backfillCalls).toBe(2)

    const meRes = await app.request('/v1/auth/me', { headers: { cookie } })
    expect(meRes.status).toBe(200)
    const me = MeResponse.parse(await meRes.json())
    expect(me.hasEmbeddingModel).toBe(false)
    expect(me.hasChatModel).toBe(false)

    expect(await loadResolvedModelForSlot(database.db, masterKey, 'embedding')).toBeNull()
    const chatSlots = await loadResolvedChatSlots(database.db, masterKey)
    expect(chatSlots.organize).toBeNull()
    expect(chatSlots.fast?.model).toBe('fast-model')
    expect(chatSlots.fast?.apiKey).toBe('sk-fast')
    expect(chatSlots.fast?.reasoningEffort).toBe('off')

    const dreamRes = await app.request('/v1/console/dream/run', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({ mode: 'standard' }),
    })
    expect(dreamRes.status).toBe(200)
    expect(TriggerDreamResponse.parse(await dreamRes.json()).started).toBe(false)
    expect(dreamCalls).toBe(0)

    const apiKey = await issueTestApiKey(database, { canWrite: true })
    const buffered = await bufferTurn(
      { db: database.db, cookieSecure: false, masterKey, jobs },
      {
        kind: 'key',
        keyId: apiKey.id,
        prefix: apiKey.prefix,
        name: 'Test',
        runtimeFamily: 'claudecode',
        envs: [],
        allowedRealms: null,
        focusRealms: null,
        canWrite: true,
        canResolveCredentials: false,
      },
      {
        event: 'turn.end',
        sessionId: 'sess-1',
        user: '记录一条偏好',
        reply: '好的',
      },
    )
    expect(buffered).toBe(true)
    const [bufCount] = await database.db.select({ n: count() }).from(turnBuffer)
    expect(bufCount?.n).toBe(1)
  })
})
