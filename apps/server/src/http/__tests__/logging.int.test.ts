import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { type Database } from '../../db/client'
import {
  consoleHeaders,
  createOwnerSession,
  createTestApp,
  issueTestApiKey,
  openTestDatabase,
  resetDatabase,
  testDatabaseUrl,
} from '../../testing/db'
import { createLogger } from '../logger'

const describeDb = testDatabaseUrl ? describe : describe.skip

describeDb('structured stdout logging integration', () => {
  let database: Database

  beforeAll(async () => {
    database = await openTestDatabase()
  })

  afterAll(async () => {
    await database.close()
  })

  beforeEach(async () => {
    await resetDatabase(database)
  })

  function captureApp(level: 'debug' | 'info' = 'info', trustedProxies = 0) {
    const lines: string[] = []
    const logger = createLogger({ level, write: (line) => lines.push(line) })
    const app = createTestApp(database, { logger, trustedProxies })
    const events = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>)
    return { app, lines, events }
  }

  it('penetrates MCP HTTP 200 stealth errors for both read-only and realm-forbidden keys', async () => {
    const { app, events } = captureApp('info')
    const readOnlyKey = await issueTestApiKey(database, {
      name: 'RO Agent',
      canWrite: false,
      allowedRealms: ['work'],
    })
    const scopedKey = await issueTestApiKey(database, {
      name: 'Work Agent',
      canWrite: true,
      allowedRealms: ['work'],
    })

    const mcpHeaders = (key: string) => ({
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    })

    // 1. 只读密钥调用未注册的写工具：MCP 返回 HTTP 200 JSON-RPC error，日志升格为 warn + access.denied
    const roRes = await app.request('http://127.0.0.1/v1/mcp', {
      method: 'POST',
      headers: mcpHeaders(readOnlyKey.key),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'kioku_create', arguments: { content: 'try write' } },
      }),
    })
    expect(roRes.status).toBe(200)

    // 2. 限域写密钥跨场域写入：runTool 捕获 MemoryError(403) 返回 HTTP 200 isError: true
    const forbiddenRes = await app.request('http://127.0.0.1/v1/mcp', {
      method: 'POST',
      headers: mcpHeaders(scopedKey.key),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'kioku_create',
          arguments: { content: 'secret note', realms: ['personal'] },
        },
      }),
    })
    expect(forbiddenRes.status).toBe(200)

    // 3. 合法密钥参数校验失败：映射 400 + warn，但不误报 access.denied
    const badArgsRes = await app.request('http://127.0.0.1/v1/mcp', {
      method: 'POST',
      headers: mcpHeaders(scopedKey.key),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'kioku_search', arguments: { query: 'test', limit: 999 } },
      }),
    })
    expect(badArgsRes.status).toBe(200)

    // 4. JSON-RPC 批处理：合法工具 + 只读密钥夹带未注册写工具，不能因首个成功工具跳过越权检查
    const batchRes = await app.request('http://127.0.0.1/v1/mcp', {
      method: 'POST',
      headers: mcpHeaders(readOnlyKey.key),
      body: JSON.stringify([
        {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'kioku_boot', arguments: {} },
        },
        {
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'kioku_create', arguments: { content: 'smuggled write' } },
        },
      ]),
    })
    expect(batchRes.status).toBe(200)

    const parsed = events()
    const accessEvents = parsed.filter((e) => e.kind === 'access' && e.path === '/v1/mcp')
    expect(accessEvents).toHaveLength(4)
    expect(accessEvents[0]).toMatchObject({
      level: 'warn',
      status: 200,
      mcpTool: 'kioku_create',
      mcpIsError: true,
      mcpErrorStatus: 403,
      actor: `key:${readOnlyKey.prefix}`,
    })
    expect(accessEvents[1]).toMatchObject({
      level: 'warn',
      status: 200,
      mcpTool: 'kioku_create',
      mcpIsError: true,
      mcpErrorStatus: 403,
      actor: `key:${scopedKey.prefix}`,
    })
    expect(accessEvents[2]).toMatchObject({
      level: 'warn',
      status: 200,
      mcpTool: 'kioku_search',
      mcpIsError: true,
      mcpErrorStatus: 400,
    })
    expect(accessEvents[3]).toMatchObject({
      level: 'warn',
      status: 200,
      mcpTool: 'kioku_create',
      mcpIsError: true,
      mcpErrorStatus: 403,
      actor: `key:${readOnlyKey.prefix}`,
    })

    const deniedAudits = parsed.filter((e) => e.kind === 'audit' && e.action === 'access.denied')
    expect(deniedAudits).toHaveLength(3)
    expect(deniedAudits[0]).toMatchObject({ actorKeyPrefix: readOnlyKey.prefix, outcome: 'denied' })
    expect(deniedAudits[1]).toMatchObject({ actorKeyPrefix: scopedKey.prefix, outcome: 'denied' })
    expect(deniedAudits[2]).toMatchObject({ actorKeyPrefix: readOnlyKey.prefix, outcome: 'denied' })
  })

  it('penetrates >64KB batch and chunked MCP requests without bypassing access.denied', async () => {
    const { app, events } = captureApp('info')
    const readOnlyKey = await issueTestApiKey(database, {
      name: 'RO Large Batch Agent',
      canWrite: false,
      allowedRealms: ['work'],
    })
    const mcpHeaders = {
      authorization: `Bearer ${readOnlyKey.key}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    }
    const largeBatchPayload = JSON.stringify([
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'kioku_boot', arguments: {} },
      },
      {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'kioku_create', arguments: { content: 'p'.repeat(70 * 1024) } },
      },
    ])

    // 显式 Content-Length > 64KB 的批处理请求，仍须穿透只读密钥夹带的未注册写工具报错
    const sizedRes = await app.request('http://127.0.0.1/v1/mcp', {
      method: 'POST',
      headers: {
        ...mcpHeaders,
        'content-length': String(Buffer.byteLength(largeBatchPayload, 'utf8')),
      },
      body: largeBatchPayload,
    })
    expect(sizedRes.status).toBe(200)

    // 无 Content-Length 的 chunked 流式传输（>64KB）有界停止嗅探后同样必须穿透 mcpIsError 与 access.denied
    const encoded = new TextEncoder().encode(largeBatchPayload)
    const chunkedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunkSize = 8 * 1024
        for (let offset = 0; offset < encoded.byteLength; offset += chunkSize) {
          controller.enqueue(encoded.subarray(offset, offset + chunkSize))
        }
        controller.close()
      },
    })
    const chunkedReq = new Request('http://127.0.0.1/v1/mcp', {
      method: 'POST',
      headers: mcpHeaders,
      body: chunkedStream,
      duplex: 'half',
    } as RequestInit)
    expect(chunkedReq.headers.get('content-length')).toBeNull()
    const chunkedRes = await app.request(chunkedReq)
    expect(chunkedRes.status).toBe(200)

    // 大小写混合 Content-Type: Application/JSON 不得绕过 tools/call 统计与 access.denied 穿透
    const mixedCaseRes = await app.request('http://127.0.0.1/v1/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${readOnlyKey.key}`,
        'content-type': 'Application/JSON',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: { name: 'kioku_create', arguments: { content: 'mixed case bypass attempt' } },
      }),
    })
    expect(mixedCaseRes.status).toBe(200)

    const parsed = events()
    const accessEvents = parsed.filter((e) => e.kind === 'access' && e.path === '/v1/mcp')
    expect(accessEvents).toHaveLength(3)
    for (const ev of accessEvents) {
      expect(ev).toMatchObject({
        level: 'warn',
        status: 200,
        mcpTool: 'kioku_create',
        mcpIsError: true,
        mcpErrorStatus: 403,
        actor: `key:${readOnlyKey.prefix}`,
      })
    }

    const deniedAudits = parsed.filter((e) => e.kind === 'audit' && e.action === 'access.denied')
    expect(deniedAudits).toHaveLength(3)
    for (const auditEvent of deniedAudits) {
      expect(auditEvent).toMatchObject({
        actorKeyPrefix: readOnlyKey.prefix,
        outcome: 'denied',
        meta: { protocol: 'mcp', mcpTool: 'kioku_create', status: 403 },
      })
    }
  })

  it('logs credential resolve/reveal, auth, device chain, export, and never leaks canary secrets', async () => {
    const canaries = {
      loginPassword: 'CANARY_LOGIN_PASS_9981',
      pastedInUsername: 'CANARY_PASTED_IN_USERNAME_6621',
      credValue: 'CANARY_CRED_SECRET_4412',
      purposeSecret: 'sk-proj-CANARYPURPOSESECRET9988',
      exportPassphrase: 'CANARY_EXPORT_PASSPHRASE_7741',
      modelApiKey: 'sk-CANARYMODELAPIKEY77889900',
      entryContent: 'CANARY_PRIVATE_ENTRY_BODY_5519',
      malformedToken: 'CANARY_MALFORMED_BEARER_TOKEN_3310',
    }

    const { app, lines, events } = captureApp('info', 1)
    const { cookie } = await createOwnerSession(database, {
      username: 'owner',
      password: canaries.loginPassword,
    })

    // 0. 未登录常规探测 GET /v1/auth/me 不应产生 auth.session_rejected 审计噪声
    const probeMe = await app.request('http://127.0.0.1/v1/auth/me')
    expect(probeMe.status).toBe(401)

    // 1. 未知用户名误贴密码登录 401、已知用户名错误密码 401 与成功登录
    const unknownUserLogin = await app.request('http://127.0.0.1/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
      body: JSON.stringify({ username: canaries.pastedInUsername, password: 'x' }),
    })
    expect(unknownUserLogin.status).toBe(401)

    const badLogin = await app.request('http://127.0.0.1/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
      body: JSON.stringify({ username: 'owner', password: `${canaries.loginPassword}_wrong` }),
    })
    expect(badLogin.status).toBe(401)

    const okLogin = await app.request('http://127.0.0.1/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
      body: JSON.stringify({ username: 'owner', password: canaries.loginPassword }),
    })
    expect(okLogin.status).toBe(200)

    // 2. 畸形 Bearer 与无效标准格式 Bearer 401
    await app.request('http://127.0.0.1/v1/whoami', {
      headers: { authorization: `Bearer ${canaries.malformedToken}` },
    })
    const revokedKey = await issueTestApiKey(database, { name: 'Revoked' })
    await app.request(`http://127.0.0.1/v1/console/keys/${revokedKey.id}`, {
      method: 'DELETE',
      headers: consoleHeaders(cookie),
    })
    await app.request('http://127.0.0.1/v1/whoami', {
      headers: { authorization: `Bearer ${revokedKey.key}` },
    })

    // 3. 新建、查看与解析凭据（包含带机密的 --purpose）
    const createCredRes = await app.request('http://127.0.0.1/v1/console/credentials', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        slug: 'deploy-token',
        label: 'Deploy Token',
        value: canaries.credValue,
        allowedRealms: ['work'],
      }),
    })
    expect(createCredRes.status).toBe(201)
    const createdCred = (await createCredRes.json()) as { id: string }

    const revealRes = await app.request(
      `http://127.0.0.1/v1/console/credentials/${createdCred.id}/reveal`,
      {
        method: 'POST',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({ scope: 'all' }),
      },
    )
    expect(revealRes.status).toBe(200)

    const resolveKey = await issueTestApiKey(database, {
      name: 'Deploy CLI',
      allowedRealms: ['work'],
      canResolveCredentials: true,
    })
    const resolveRes = await app.request('http://127.0.0.1/v1/credentials/resolve', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${resolveKey.key}`,
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.20',
      },
      body: JSON.stringify({
        refs: [{ identifier: 'deploy-token' }],
        purpose: `gh release with ${canaries.purposeSecret}`,
      }),
    })
    expect(resolveRes.status).toBe(200)

    // 4. 无凭据权限密钥 403（不应重复产生 access.denied）
    const noCredKey = await issueTestApiKey(database, {
      name: 'No Cred',
      allowedRealms: ['work'],
      canResolveCredentials: false,
    })
    const deniedResolveRes = await app.request('http://127.0.0.1/v1/credentials/resolve', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${noCredKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ refs: [{ identifier: 'deploy-token' }] }),
    })
    expect(deniedResolveRes.status).toBe(403)

    // 4b. 跨场域凭据越权解析：对外维持防枚举 404，审计准确标为 denied + realm_forbidden
    const otherRealmKey = await issueTestApiKey(database, {
      name: 'Personal CLI',
      allowedRealms: ['personal'],
      canResolveCredentials: true,
    })
    const crossRealmResolve = await app.request('http://127.0.0.1/v1/credentials/resolve', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${otherRealmKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ refs: [{ identifier: 'deploy-token' }] }),
    })
    expect(crossRealmResolve.status).toBe(404)

    // 5. 设备授权全链路（IP-A 发起 -> IP-B 审批 -> IP-C 取走）
    const authzRes = await app.request('http://127.0.0.1/v1/device/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.1' },
      body: JSON.stringify({ runtimeFamily: 'claudecode', clientName: 'Laptop' }),
    })
    expect(authzRes.status).toBe(201)
    const grant = (await authzRes.json()) as { deviceCode: string; userCode: string }

    const approveRes = await app.request('http://127.0.0.1/v1/device/grants/approve', {
      method: 'POST',
      headers: { ...consoleHeaders(cookie, true), 'x-forwarded-for': '198.51.100.2' },
      body: JSON.stringify({
        userCode: grant.userCode,
        items: [{ runtimeFamily: 'claudecode', keyName: 'Laptop Key' }],
        envs: [],
        allowedRealms: ['work'],
        canWrite: true,
        canResolveCredentials: false,
      }),
    })
    expect(approveRes.status).toBe(200)

    const tokenRes = await app.request('http://127.0.0.1/v1/device/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.3' },
      body: JSON.stringify({ deviceCode: grant.deviceCode }),
    })
    expect(tokenRes.status).toBe(200)
    const tokenPayload = (await tokenRes.json()) as { key: string }

    // 6. 模型设置、导出与永久删除记忆
    const modelRes = await app.request('http://127.0.0.1/v1/console/settings/models', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        providers: [
          {
            id: 'p_main',
            name: 'Main',
            baseUrl: 'https://llm.example.com/v1',
            apiKey: canaries.modelApiKey,
            enabled: true,
            models: [{ id: 'm_chat', kind: 'chat_llm', model: 'gpt-4o-mini' }],
          },
        ],
        bindings: {
          organize: { modelRef: { providerId: 'p_main', modelId: 'm_chat' } },
        },
      }),
    })
    expect(modelRes.status).toBe(200)

    const entryRes = await app.request('http://127.0.0.1/v1/console/entries', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({ title: 'Secret Note', content: canaries.entryContent }),
    })
    expect(entryRes.status).toBe(201)
    const createdEntry = (await entryRes.json()) as { entry: { shortId: string } }

    const exportRes = await app.request('http://127.0.0.1/v1/console/export', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        format: 'json',
        includeCredentials: true,
        passphrase: canaries.exportPassphrase,
      }),
    })
    expect(exportRes.status).toBe(200)

    const permDelRes = await app.request(
      `http://127.0.0.1/v1/console/entries/${createdEntry.entry.shortId}?permanent=true`,
      { method: 'DELETE', headers: consoleHeaders(cookie) },
    )
    expect(permDelRes.status).toBe(204)

    // 验证所有关键 audit 事件均已输出
    const parsed = events()
    const audits = parsed.filter((e) => e.kind === 'audit')
    const resolveOk = audits.find((e) => e.action === 'credential.resolve' && e.outcome === 'ok')
    expect(resolveOk).toMatchObject({
      actorKeyPrefix: resolveKey.prefix,
      ip: '203.0.113.20',
      meta: {
        refs: ['deploy-token'],
        batchRefCount: 1,
        purpose: 'gh release with [REDACTED_KEY]',
      },
    })

    // 403 resolve 不应额外触发 access.denied
    const resolveDeniedReqId = audits.find(
      (e) => e.action === 'credential.resolve' && e.outcome === 'denied',
    )?.reqId
    expect(resolveDeniedReqId).toBeTruthy()
    expect(
      audits.filter((e) => e.action === 'access.denied' && e.reqId === resolveDeniedReqId),
    ).toHaveLength(0)

    // 畸形 key 401 prefix 为 null，已吊销标准 key 401 仅暴露 12 位 prefix
    const keyRejects = audits.filter((e) => e.action === 'auth.key_rejected')
    expect(keyRejects.map((e) => e.actorKeyPrefix)).toEqual([null, revokedKey.prefix])

    // 设备授权三跳 IP 完整串联
    const claimAudit = audits.find((e) => e.action === 'device.claim')
    expect(claimAudit).toMatchObject({
      ip: '198.51.100.3',
      meta: {
        requestIp: '198.51.100.1',
        claimIp: '198.51.100.3',
        ipMismatch: true,
      },
    })

    expect(audits.filter((e) => e.action === 'auth.session_rejected')).toHaveLength(0)
    expect(
      audits.some(
        (e) =>
          e.action === 'credential.resolve' &&
          e.outcome === 'denied' &&
          e.targetId === 'deploy-token' &&
          (e.meta as { reason?: string })?.reason === 'realm_forbidden',
      ),
    ).toBe(true)
    expect(
      audits.some((e) => e.action === 'credential.reveal' && e.targetId === 'deploy-token'),
    ).toBe(true)
    expect(audits.some((e) => e.action === 'transfer.export')).toBe(true)
    expect(audits.some((e) => e.action === 'entry.delete_permanent')).toBe(true)
    expect(audits.some((e) => e.action === 'settings.models_update')).toBe(true)

    // 金丝雀全链路零泄露断言
    const allOutput = lines.join('\n')
    const allCanaries = [
      ...Object.values(canaries),
      resolveKey.key,
      revokedKey.key,
      noCredKey.key,
      tokenPayload.key,
      grant.deviceCode,
      grant.userCode,
      cookie.split('=')[1]!,
    ]
    for (const secret of allCanaries) {
      expect(allOutput, `leaked canary: ${secret.slice(0, 12)}`).not.toContain(secret)
    }
  })
})
