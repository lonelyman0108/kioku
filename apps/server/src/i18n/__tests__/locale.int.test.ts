import {
  ErrorResponse,
  IssuedApiKeyResponse,
  LocaleSettingsResponse,
  MeResponse,
  SetupStatusResponse,
  WhoAmIResponse,
} from '@kioku/contracts'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { resetLoginLimitsForTest } from '../../auth/rateLimit'
import { SetupGate } from '../../auth/setupCode'
import type { Database } from '../../db/client'
import type { SetupHost } from '../../http/env'
import {
  consoleHeaders,
  createTestApp,
  openTestDatabase,
  resetDatabase,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'

function extractCookies(res: Response): string[] {
  return res.headers.getSetCookie().map((c) => c.split(';')[0]!)
}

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

describe.skipIf(!testDatabaseUrl)('实例语言持久化与接口联动', () => {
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

  it('初始化写入 locale，/setup/status、/auth/me、/whoami 与 /console/settings/locale 全链路一致', async () => {
    const setupCode = 'TEST-LOCALE-SETUP-01'
    const app = createTestApp(database, {
      masterKey: testMasterKey(),
      setup: createFakeSetupHost(setupCode),
    })

    const statusBefore = SetupStatusResponse.parse(
      await (await app.request('/v1/setup/status')).json(),
    )
    expect(statusBefore.needsSetup).toBe(true)
    expect(statusBefore.locale).toBe('zh-CN')

    const setupRes = await app.request('/v1/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        setupCode,
        username: 'owner',
        displayName: 'Owner',
        password: 'correct horse battery',
        locale: 'zh-TW',
      }),
    })
    expect(setupRes.status).toBe(201)
    const setupMe = MeResponse.parse(await setupRes.json())
    expect(setupMe.locale).toBe('zh-TW')
    const cookie = extractCookies(setupRes).find((c) => c.startsWith('kioku_session='))!
    expect(cookie).toBeTruthy()

    const statusAfter = SetupStatusResponse.parse(
      await (await app.request('/v1/setup/status')).json(),
    )
    expect(statusAfter.locale).toBe('zh-TW')

    const meRes = await app.request('/v1/auth/me', { headers: { cookie } })
    expect(MeResponse.parse(await meRes.json()).locale).toBe('zh-TW')

    const getLocaleRes = await app.request('/v1/console/settings/locale', { headers: { cookie } })
    expect(getLocaleRes.status).toBe(200)
    expect(LocaleSettingsResponse.parse(await getLocaleRes.json())).toEqual({ locale: 'zh-TW' })

    // 签发密钥并校验 /v1/whoami 返回实例语言（启用凭据权限以验证 MCP 凭据写入语言引导）
    const keyRes = await app.request('/v1/console/keys', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        name: 'Mac CLI',
        runtimeFamily: 'codex',
        canResolveCredentials: true,
        canRevealCredentials: true,
      }),
    })
    expect(keyRes.status).toBe(201)
    const issued = IssuedApiKeyResponse.parse(await keyRes.json())
    const whoamiBefore = WhoAmIResponse.parse(
      await (
        await app.request('/v1/whoami', {
          headers: { authorization: `Bearer ${issued.key}` },
        })
      ).json(),
    )
    expect(whoamiBefore.locale).toBe('zh-TW')

    // 客户端带 Accept-Language: en，但服务默认语言为 zh-TW：MCP 工具说明与 session.start 引导须以英文表述并指向繁體中文
    const mcpBeforeRes = await app.request('/v1/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${issued.key}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'accept-language': 'en',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })
    expect(mcpBeforeRes.status).toBe(200)
    const mcpBeforeBody = (await mcpBeforeRes.json()) as {
      result: { tools: Array<{ name: string; description?: string }> }
    }
    const saveBefore = mcpBeforeBody.result.tools.find((t) => t.name === 'kioku_save_credential')
    const createBefore = mcpBeforeBody.result.tools.find((t) => t.name === 'kioku_create')
    expect(saveBefore?.description).toContain('Write label and description in Traditional Chinese')
    expect(createBefore?.description).toContain('in Traditional Chinese')

    const startBeforeRes = await app.request('/v1/lifecycle/event', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${issued.key}`,
        'content-type': 'application/json',
        'accept-language': 'en',
      },
      body: JSON.stringify({ event: 'session.start', sessionId: 'locale-test-1' }),
    })
    expect(startBeforeRes.status).toBe(200)
    const startBeforeBody = (await startBeforeRes.json()) as {
      hostOutput?: { value?: { hookSpecificOutput?: { additionalContext?: string } } }
    }
    expect(startBeforeBody.hostOutput?.value?.hookSpecificOutput?.additionalContext).toContain(
      'write memories and credentials in Traditional Chinese',
    )

    // 更新实例默认语言为 en
    const putLocaleRes = await app.request('/v1/console/settings/locale', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({ locale: 'en' }),
    })
    expect(putLocaleRes.status).toBe(200)
    expect(LocaleSettingsResponse.parse(await putLocaleRes.json())).toEqual({ locale: 'en' })

    // 切换服务默认语言为 en 后，即使客户端发 zh-CN，MCP 写入引导仍立即对齐为英文
    const mcpAfterRes = await app.request('/v1/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${issued.key}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'accept-language': 'zh-CN',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    })
    expect(mcpAfterRes.status).toBe(200)
    const mcpAfterBody = (await mcpAfterRes.json()) as {
      result: { tools: Array<{ name: string; description?: string }> }
    }
    const saveAfter = mcpAfterBody.result.tools.find((t) => t.name === 'kioku_save_credential')
    expect(saveAfter?.description).toContain('名称与用途说明统一使用英文')

    const meAfter = MeResponse.parse(
      await (await app.request('/v1/auth/me', { headers: { cookie } })).json(),
    )
    expect(meAfter.locale).toBe('en')

    const whoamiAfter = WhoAmIResponse.parse(
      await (
        await app.request('/v1/whoami', {
          headers: { authorization: `Bearer ${issued.key}` },
        })
      ).json(),
    )
    expect(whoamiAfter.locale).toBe('en')

    // 无 Accept-Language 时自动采用实例默认语言 en
    const notFoundEn = await app.request('/v1/no-such-route')
    expect(notFoundEn.status).toBe(404)
    expect(ErrorResponse.parse(await notFoundEn.json()).error).toBe('Endpoint not found')
  })
})
