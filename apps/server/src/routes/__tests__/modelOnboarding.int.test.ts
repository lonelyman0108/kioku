import { MeResponse, ModelsSettingsResponse } from '@kioku/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { resetLoginLimitsForTest } from '../../auth/rateLimit'
import { SetupGate } from '../../auth/setupCode'
import { prepareMasterKey } from '../../crypto/rotation'
import type { Database } from '../../db/client'
import { auditLogs, settings } from '../../db/schema'
import type { SetupHost } from '../../http/env'
import {
  CHAT_LLM_SETTING_KEY,
  loadModelOnboardingState,
  MODEL_ONBOARDING_KEY,
} from '../../models/store'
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
import { exportTransferBundle } from '../../transfer/service'

const SETUP_CODE = 'ONBOARD-SETUP-CODE-0001'

function createFakeSetupHost(code: string): SetupHost {
  const gate = new SetupGate(code)
  gate.open()
  return {
    gate,
    masterKey: true,
    migrationsFolder: '',
    database: () => ({ state: 'ready', source: 'env', url: testDatabaseUrl!, check: null }),
    activate: async () => 'switched' as const,
    exclusive: async (fn) => fn(),
  }
}

function extractSessionCookie(res: Response): string {
  const pair = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0]!)
    .find((c) => c.startsWith('kioku_session='))
  if (!pair) throw new Error('missing kioku_session cookie')
  return pair
}

async function runSetup(
  app: ReturnType<typeof createTestApp>,
  overrides: Partial<{ username: string; displayName: string; password: string }> = {},
) {
  const res = await app.request('/v1/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      setupCode: SETUP_CODE,
      username: overrides.username ?? 'owner',
      displayName: overrides.displayName ?? 'Owner',
      password: overrides.password ?? 'correct horse battery',
    }),
  })
  expect(res.status).toBe(201)
  const me = MeResponse.parse(await res.json())
  const cookie = extractSessionCookie(res)
  return { me, cookie }
}

describe.skipIf(!testDatabaseUrl)('初始化模型配置引导状态机与跳过接口集成测试', () => {
  let database: Database

  beforeAll(async () => {
    database = await openTestDatabase()
  })

  beforeEach(async () => {
    await resetDatabase(database)
    resetLoginLimitsForTest()
  })

  afterAll(async () => {
    await database.close()
  })

  it('首次 setup 写入 pending 并在 setup/me/patch/login 保持一致，不影响导出与主密钥检查', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, {
      masterKey,
      setup: createFakeSetupHost(SETUP_CODE),
    })

    const { me: setupMe, cookie } = await runSetup(app)
    expect(setupMe.modelOnboardingPending).toBe(true)
    expect(setupMe.hasEmbeddingModel).toBe(false)
    expect(setupMe.hasChatModel).toBe(false)
    expect(await loadModelOnboardingState(database.db)).toEqual({ status: 'pending' })

    const meRes = await app.request('/v1/auth/me', { headers: { cookie } })
    expect(meRes.status).toBe(200)
    expect(MeResponse.parse(await meRes.json()).modelOnboardingPending).toBe(true)

    const patchRes = await app.request('/v1/auth/me', {
      method: 'PATCH',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({ displayName: 'Renamed Owner' }),
    })
    expect(patchRes.status).toBe(200)
    expect(MeResponse.parse(await patchRes.json()).modelOnboardingPending).toBe(true)

    const loginRes = await app.request('/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: 'correct horse battery' }),
    })
    expect(loginRes.status).toBe(200)
    expect(MeResponse.parse(await loginRes.json()).modelOnboardingPending).toBe(true)

    // 确认 model_onboarding 不干扰主密钥启动校验，也不会混入迁移导出包
    await expect(prepareMasterKey(database.db, null)).resolves.toEqual({
      rewrappedCredentials: 0,
      rewrappedSettings: 0,
    })
    const exported = await exportTransferBundle(database.db, masterKey, {
      format: 'json',
      includeCredentials: false,
    })
    expect(exported.body).not.toContain(MODEL_ONBOARDING_KEY)
  })

  it('无 model_onboarding 键的存量老库默认返回 false，调用跳过也不写新键', async () => {
    const app = createTestApp(database, { masterKey: testMasterKey() })
    const { cookie } = await createOwnerSession(database)

    const meRes = await app.request('/v1/auth/me', { headers: { cookie } })
    expect(meRes.status).toBe(200)
    expect(MeResponse.parse(await meRes.json()).modelOnboardingPending).toBe(false)

    const loginRes = await app.request('/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: 'correct horse battery' }),
    })
    expect(loginRes.status).toBe(200)
    expect(MeResponse.parse(await loginRes.json()).modelOnboardingPending).toBe(false)

    const skipRes = await app.request('/v1/console/settings/models/onboarding/skip', {
      method: 'POST',
      headers: consoleHeaders(cookie),
    })
    expect(skipRes.status).toBe(204)

    const rows = await database.db
      .select()
      .from(settings)
      .where(eq(settings.key, MODEL_ONBOARDING_KEY))
    expect(rows).toHaveLength(0)
  })

  it('库中已有历史模型配置时，setup 返回 false 且不写入 pending', async () => {
    await database.db.insert(settings).values({
      key: CHAT_LLM_SETTING_KEY,
      value: {
        baseUrl: 'https://api.example.com/v1',
        model: 'gpt-4o-mini',
        enabled: true,
      },
    })

    const app = createTestApp(database, {
      masterKey: testMasterKey(),
      setup: createFakeSetupHost(SETUP_CODE),
    })
    const { me } = await runSetup(app)
    expect(me.modelOnboardingPending).toBe(false)
    expect(me.hasChatModel).toBe(true)
    expect(await loadModelOnboardingState(database.db)).toBeNull()
  })

  it('仅配对话、仅配嵌入、双配或仅新建渠道均自动收敛为 completed，后续清空渠道不回退 pending', async () => {
    const masterKey = testMasterKey()

    // 1) 仅配置对话模型
    {
      const app = createTestApp(database, {
        masterKey,
        setup: createFakeSetupHost(SETUP_CODE),
      })
      const { cookie } = await runSetup(app)

      // 仅更新 dream 计划不收敛 model_onboarding
      const dreamOnly = await app.request('/v1/console/settings/models', {
        method: 'PUT',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({ dream: { enabled: false } }),
      })
      expect(dreamOnly.status).toBe(200)
      const meAfterDreamOnly = MeResponse.parse(
        await (await app.request('/v1/auth/me', { headers: { cookie } })).json(),
      )
      expect(meAfterDreamOnly.modelOnboardingPending).toBe(true)

      const putChat = await app.request('/v1/console/settings/models', {
        method: 'PUT',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          providers: [
            {
              id: 'p_chat',
              name: 'Chat Gateway',
              baseUrl: 'https://api.example.com/v1',
              enabled: true,
              models: [{ id: 'm_chat', kind: 'chat_llm', model: 'gpt-4o-mini' }],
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
      expect(putChat.status).toBe(200)
      expect(await loadModelOnboardingState(database.db)).toEqual({ status: 'completed' })

      const meAfter = MeResponse.parse(
        await (await app.request('/v1/auth/me', { headers: { cookie } })).json(),
      )
      expect(meAfter.modelOnboardingPending).toBe(false)
      expect(meAfter.hasChatModel).toBe(true)
      expect(meAfter.hasEmbeddingModel).toBe(false)

      // 清空全部渠道与绑定后绝不回退 pending
      const clearRes = await app.request('/v1/console/settings/models', {
        method: 'PUT',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          providers: [],
          bindings: {
            embedding: { modelRef: null },
            fast: { mode: 'inherit', modelRef: null, reasoningEffort: 'default' },
            organize: { modelRef: null, reasoningEffort: 'default' },
          },
        }),
      })
      expect(clearRes.status).toBe(200)
      expect(await loadModelOnboardingState(database.db)).toEqual({ status: 'completed' })
      const meCleared = MeResponse.parse(
        await (await app.request('/v1/auth/me', { headers: { cookie } })).json(),
      )
      expect(meCleared.modelOnboardingPending).toBe(false)
      expect(meCleared.hasChatModel).toBe(false)
    }

    // 2) 仅配置嵌入模型
    await resetDatabase(database)
    {
      const app = createTestApp(database, {
        masterKey,
        setup: createFakeSetupHost(SETUP_CODE),
      })
      const { cookie } = await runSetup(app)
      const putEmb = await app.request('/v1/console/settings/models', {
        method: 'PUT',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          providers: [
            {
              id: 'p_emb',
              name: 'Embed Gateway',
              baseUrl: 'https://embed.example.com/v1',
              enabled: true,
              models: [{ id: 'm_emb', kind: 'embedding', model: 'bge-m3' }],
            },
          ],
          bindings: {
            embedding: { modelRef: { providerId: 'p_emb', modelId: 'm_emb' } },
          },
        }),
      })
      expect(putEmb.status).toBe(200)
      expect(await loadModelOnboardingState(database.db)).toEqual({ status: 'completed' })
      const meAfter = MeResponse.parse(
        await (await app.request('/v1/auth/me', { headers: { cookie } })).json(),
      )
      expect(meAfter.modelOnboardingPending).toBe(false)
      expect(meAfter.hasEmbeddingModel).toBe(true)
      expect(meAfter.hasChatModel).toBe(false)
    }

    // 3) 同时配置对话与嵌入模型，自动开启定时增量整理且收敛 completed
    await resetDatabase(database)
    {
      const app = createTestApp(database, {
        masterKey,
        setup: createFakeSetupHost(SETUP_CODE),
      })
      const { cookie } = await runSetup(app)
      const putBoth = await app.request('/v1/console/settings/models', {
        method: 'PUT',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          providers: [
            {
              id: 'p_all',
              name: 'Unified Gateway',
              baseUrl: 'https://api.example.com/v1',
              enabled: true,
              models: [
                { id: 'm_chat', kind: 'chat_llm', model: 'gpt-4o-mini' },
                { id: 'm_emb', kind: 'embedding', model: 'text-embedding-3-small' },
              ],
            },
          ],
          bindings: {
            embedding: { modelRef: { providerId: 'p_all', modelId: 'm_emb' } },
            organize: {
              modelRef: { providerId: 'p_all', modelId: 'm_chat' },
              reasoningEffort: 'default',
            },
          },
        }),
      })
      expect(putBoth.status).toBe(200)
      const settingsBody = ModelsSettingsResponse.parse(await putBoth.json())
      expect(settingsBody.dream.enabled).toBe(true)
      expect(await loadModelOnboardingState(database.db)).toEqual({ status: 'completed' })
      const meAfter = MeResponse.parse(
        await (await app.request('/v1/auth/me', { headers: { cookie } })).json(),
      )
      expect(meAfter.modelOnboardingPending).toBe(false)
      expect(meAfter.hasEmbeddingModel).toBe(true)
      expect(meAfter.hasChatModel).toBe(true)
    }

    // 4) 仅创建渠道未绑定功能槽位也收敛，防回到引导页全量覆盖
    await resetDatabase(database)
    {
      const app = createTestApp(database, {
        masterKey,
        setup: createFakeSetupHost(SETUP_CODE),
      })
      const { cookie } = await runSetup(app)
      const putProviderOnly = await app.request('/v1/console/settings/models', {
        method: 'PUT',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          providers: [
            {
              id: 'p_unmapped',
              name: 'Manual Provider',
              baseUrl: 'https://manual.example.com/v1',
              enabled: true,
              models: [{ id: 'm_chat', kind: 'chat_llm', model: 'gpt-4o-mini' }],
            },
          ],
        }),
      })
      expect(putProviderOnly.status).toBe(200)
      expect(await loadModelOnboardingState(database.db)).toEqual({ status: 'completed' })
      const meUnmapped = MeResponse.parse(
        await (await app.request('/v1/auth/me', { headers: { cookie } })).json(),
      )
      expect(meUnmapped.modelOnboardingPending).toBe(false)
    }
  })

  it('跳过端点遵循控制台鉴权与 CSRF、幂等且不覆盖 completed、不写审计表', async () => {
    const app = createTestApp(database, {
      masterKey: testMasterKey(),
      setup: createFakeSetupHost(SETUP_CODE),
    })
    const { cookie } = await runSetup(app)
    const apiKey = await issueTestApiKey(database)

    // 未登录返 401
    const unauthRes = await app.request('/v1/console/settings/models/onboarding/skip', {
      method: 'POST',
    })
    expect(unauthRes.status).toBe(401)

    // 仅带 Bearer API Key 返 401
    const keyRes = await app.request('/v1/console/settings/models/onboarding/skip', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey.key}` },
    })
    expect(keyRes.status).toBe(401)

    // 带会话 Cookie 但缺同源头触发 CSRF 返 403
    const csrfRes = await app.request('/v1/console/settings/models/onboarding/skip', {
      method: 'POST',
      headers: { cookie },
    })
    expect(csrfRes.status).toBe(403)
    const meAfterCsrf = MeResponse.parse(
      await (await app.request('/v1/auth/me', { headers: { cookie } })).json(),
    )
    expect(meAfterCsrf.modelOnboardingPending).toBe(true)

    // 正常跳过返 204 并置为 skipped
    const skip1 = await app.request('/v1/console/settings/models/onboarding/skip', {
      method: 'POST',
      headers: consoleHeaders(cookie),
    })
    expect(skip1.status).toBe(204)
    expect(await loadModelOnboardingState(database.db)).toEqual({ status: 'skipped' })
    const meAfterSkip = MeResponse.parse(
      await (await app.request('/v1/auth/me', { headers: { cookie } })).json(),
    )
    expect(meAfterSkip.modelOnboardingPending).toBe(false)

    // 重复跳过幂等返 204
    const skip2 = await app.request('/v1/console/settings/models/onboarding/skip', {
      method: 'POST',
      headers: consoleHeaders(cookie),
    })
    expect(skip2.status).toBe(204)
    expect(await loadModelOnboardingState(database.db)).toEqual({ status: 'skipped' })

    // 跳过动作不写 audit_logs 表
    const auditRows = await database.db.select().from(auditLogs)
    expect(auditRows).toHaveLength(0)

    // 已 completed 状态调跳过绝不覆写回 skipped
    await resetDatabase(database)
    const app2 = createTestApp(database, {
      masterKey: testMasterKey(),
      setup: createFakeSetupHost(SETUP_CODE),
    })
    const { cookie: cookie2 } = await runSetup(app2)
    const saveRes = await app2.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie2, true),
      body: JSON.stringify({
        providers: [
          {
            id: 'p_done',
            name: 'Done Provider',
            baseUrl: 'https://api.example.com/v1',
            enabled: true,
            models: [{ id: 'm_chat', kind: 'chat_llm', model: 'gpt-4o-mini' }],
          },
        ],
      }),
    })
    expect(saveRes.status).toBe(200)
    expect(await loadModelOnboardingState(database.db)).toEqual({ status: 'completed' })

    const skipAfterComplete = await app2.request('/v1/console/settings/models/onboarding/skip', {
      method: 'POST',
      headers: consoleHeaders(cookie2),
    })
    expect(skipAfterComplete.status).toBe(204)
    expect(await loadModelOnboardingState(database.db)).toEqual({ status: 'completed' })
  })

  it('未配置主密钥时保存带密钥渠道返回 400 且保持 pending，免密钥本地渠道可保存并收敛', async () => {
    const app = createTestApp(database, {
      masterKey: null,
      setup: createFakeSetupHost(SETUP_CODE),
    })
    const { me: setupMe, cookie } = await runSetup(app)
    expect(setupMe.hasMasterKey).toBe(false)
    expect(setupMe.modelOnboardingPending).toBe(true)

    const rejected = await app.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        providers: [
          {
            id: 'p_cloud',
            name: 'Cloud Provider',
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'sk-requires-master-key',
            enabled: true,
            models: [{ id: 'm_chat', kind: 'chat_llm', model: 'gpt-4o-mini' }],
          },
        ],
        bindings: {
          organize: {
            modelRef: { providerId: 'p_cloud', modelId: 'm_chat' },
            reasoningEffort: 'default',
          },
        },
      }),
    })
    expect(rejected.status).toBe(400)
    expect(await loadModelOnboardingState(database.db)).toEqual({ status: 'pending' })
    const meStillPending = MeResponse.parse(
      await (await app.request('/v1/auth/me', { headers: { cookie } })).json(),
    )
    expect(meStillPending.modelOnboardingPending).toBe(true)
    expect(meStillPending.hasChatModel).toBe(false)

    // 本地免密钥端点在无主密钥时仍可保存并收敛为 completed
    const localSaved = await app.request('/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        providers: [
          {
            id: 'p_local',
            name: 'Ollama',
            baseUrl: 'http://127.0.0.1:11434/v1',
            enabled: true,
            models: [{ id: 'm_chat', kind: 'chat_llm', model: 'qwen2.5' }],
          },
        ],
        bindings: {
          organize: {
            modelRef: { providerId: 'p_local', modelId: 'm_chat' },
            reasoningEffort: 'default',
          },
        },
      }),
    })
    expect(localSaved.status).toBe(200)
    expect(await loadModelOnboardingState(database.db)).toEqual({ status: 'completed' })
    const meDone = MeResponse.parse(
      await (await app.request('/v1/auth/me', { headers: { cookie } })).json(),
    )
    expect(meDone.modelOnboardingPending).toBe(false)
    expect(meDone.hasChatModel).toBe(true)
  })

  it('并发执行跳过与保存模型配置无死锁，最终收敛为非 pending 且模型配置有效落库', async () => {
    const app = createTestApp(database, {
      masterKey: testMasterKey(),
      setup: createFakeSetupHost(SETUP_CODE),
    })
    const { cookie } = await runSetup(app)

    const [skipRes, putRes] = await Promise.all([
      app.request('/v1/console/settings/models/onboarding/skip', {
        method: 'POST',
        headers: consoleHeaders(cookie),
      }),
      app.request('/v1/console/settings/models', {
        method: 'PUT',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          providers: [
            {
              id: 'p_race',
              name: 'Concurrent Provider',
              baseUrl: 'https://api.example.com/v1',
              apiKey: 'sk-race-test',
              enabled: true,
              models: [{ id: 'm_chat', kind: 'chat_llm', model: 'gpt-4o-mini' }],
            },
          ],
          bindings: {
            organize: {
              modelRef: { providerId: 'p_race', modelId: 'm_chat' },
              reasoningEffort: 'default',
            },
          },
        }),
      }),
    ])

    expect(skipRes.status).toBe(204)
    expect(putRes.status).toBe(200)

    const state = await loadModelOnboardingState(database.db)
    expect(state?.status === 'completed' || state?.status === 'skipped').toBe(true)

    const meAfter = MeResponse.parse(
      await (await app.request('/v1/auth/me', { headers: { cookie } })).json(),
    )
    expect(meAfter.modelOnboardingPending).toBe(false)
    expect(meAfter.hasChatModel).toBe(true)

    const settingsAfter = ModelsSettingsResponse.parse(
      await (await app.request('/v1/console/settings/models', { headers: { cookie } })).json(),
    )
    expect(settingsAfter.providers).toHaveLength(1)
    expect(settingsAfter.providers[0]?.id).toBe('p_race')
    expect(settingsAfter.providers[0]?.hasApiKey).toBe(true)
  })
})
