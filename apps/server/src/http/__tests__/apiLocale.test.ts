import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ErrorResponse, LORE_BACKUP_FORMAT, SUPPORTED_LOCALES, type Locale } from '@kioku/contracts'
import { afterEach, describe, expect, it } from 'vitest'

import { assertEntryWriteAllowed } from '../../access/scope'
import { createApp, createSetupApp } from '../../app'
import { SetupGate } from '../../auth/setupCode'
import { loadConfig } from '../../config'
import { openCredentialPayload, prepareCredentialWrite } from '../../credential/service'
import { parseMasterKey } from '../../crypto/envelope'
import { decryptionKey } from '../../crypto/keyring'
import { readDataFile } from '../../dataDir'
import type { Db } from '../../db/client'
import { databaseFailureLabel, databaseProblemLabel, provisionProblemLabel } from '../../db/labels'
import { invalidCursorMessage } from '../../db/paging'
import { enApiMessages } from '../../i18n/messages/en/api'
import { zhCNApiMessages } from '../../i18n/messages/zh-CN/api'
import { zhTWApiMessages } from '../../i18n/messages/zh-TW/api'
import { resolveStaticActorMeta, runtimeDisplayName } from '../../memory/actorMeta'
import { localizedMemoryError } from '../../memory/errors'
import {
  parseMaintenanceContentEvent,
  rebaseContentWithMaintenanceOps,
} from '../../memory/suggestionHelpers'
import { embedTexts, ModelClientError, testModelConnection } from '../../models/client'
import {
  emptyModelBindings,
  openApiKey,
  sealApiKey,
  validateCatalogReferences,
} from '../../models/store'
import { StartupError, startupText } from '../../service'
import { SetupBusyError } from '../../setupErrors'
import { decryptExportCredentials, encryptExportCredentials } from '../../transfer/crypto'
import { loreExportUrl } from '../../transfer/loreFetch'
import { parseLoreToEntries } from '../../transfer/loreParse'
import type { KeyPrincipal, SetupHost } from '../env'

function extractPlaceholders(template: string): string[] {
  return [...template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]!).sort()
}

const API_CATALOGS: Record<Locale, Record<string, string>> = {
  'zh-CN': zhCNApiMessages,
  'zh-TW': zhTWApiMessages,
  en: enApiMessages,
}

async function startStubServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  }
}

describe('API 三语词典完整度与占位符校验', () => {
  it('zh-CN / zh-TW / en 的 api 词典键完全一致、非空且占位符对齐', () => {
    const baseKeys = Object.keys(zhCNApiMessages).sort()
    expect(baseKeys.length).toBeGreaterThan(150)

    for (const locale of SUPPORTED_LOCALES) {
      const catalog = API_CATALOGS[locale]
      expect(Object.keys(catalog).sort(), `api keys for ${locale}`).toEqual(baseKeys)
      for (const key of baseKeys) {
        const text = catalog[key]!
        expect(text.trim().length, `${locale}.${key} non-empty`).toBeGreaterThan(0)
        expect(extractPlaceholders(text), `api placeholders for ${locale}.${key}`).toEqual(
          extractPlaceholders(API_CATALOGS['zh-CN'][key]!),
        )
      }
    }
  })
})

describe('HTTP 中间件与路由三语错误响应', () => {
  const app = createApp({
    db: {} as Db,
    cookieSecure: true,
    masterKey: null,
    jobs: null,
  })

  it('认证、CSRF、JSON 解析与 404 错误按 Accept-Language 返回三语提示', async () => {
    // 控制台会话缺失（401）
    for (const [header, expected] of [
      ['zh-CN', '未登录'],
      ['zh-TW', '尚未登入'],
      ['en-US,en;q=0.9', 'Unauthorized'],
    ] as const) {
      const res = await app.request('/v1/console/memories', {
        headers: { 'accept-language': header },
      })
      expect(res.status).toBe(401)
      expect(ErrorResponse.parse(await res.json()).error).toBe(expected)
    }

    // Bearer 访问密钥缺失（401）
    for (const [header, expected] of [
      ['zh-CN', '缺少访问密钥'],
      ['zh-TW', '缺少存取金鑰'],
      ['en', 'Missing access key'],
    ] as const) {
      const res = await app.request('/v1/whoami', {
        headers: { 'accept-language': header },
      })
      expect(res.status).toBe(401)
      expect(ErrorResponse.parse(await res.json()).error).toBe(expected)
    }

    // 跨站 CSRF 拦截（403）
    for (const [header, expected] of [
      ['zh-CN', '跨站请求已拒绝'],
      ['zh-TW', '已拒絕跨站請求'],
      ['en', 'Cross-site request blocked'],
    ] as const) {
      const res = await app.request('/v1/auth/logout', {
        method: 'POST',
        headers: {
          cookie: 'kioku_session=dummy',
          origin: 'https://evil.example.com',
          'accept-language': header,
        },
      })
      expect(res.status).toBe(403)
      expect(ErrorResponse.parse(await res.json()).error).toBe(expected)
    }

    // 非法 JSON 请求体（400）
    for (const [header, expected] of [
      ['zh-CN', '请求格式错误'],
      ['zh-TW', '請求格式錯誤'],
      ['en', 'Invalid request format'],
    ] as const) {
      const res = await app.request('/v1/auth/login', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'accept-language': header,
        },
        body: '{invalid-json',
      })
      expect(res.status).toBe(400)
      expect(ErrorResponse.parse(await res.json()).error).toBe(expected)
    }
  })

  it('setup 路由按 Accept-Language 本地化初始化码错误、忙碌锁与已配置冲突', async () => {
    let busy = false
    let dbState: 'missing' | 'ready' = 'missing'
    const gate = new SetupGate('valid-setup-code-123456')
    gate.open()
    const host: SetupHost = {
      gate,
      migrationsFolder: '.',
      masterKey: false,
      database: () => ({ state: dbState, source: null, url: null, check: null }),
      exclusive: async (fn, locale) => {
        if (busy) throw new SetupBusyError(locale)
        return fn()
      },
      activate: async () => 'switched',
    }
    const setupApp = createSetupApp({ host, trustedProxies: 0 })
    const connection = {
      host: '127.0.0.1',
      port: 5432,
      database: 'kioku',
      username: 'kioku',
      password: 'secret',
      ssl: 'disable' as const,
    }

    // 初始化码错误 -> 403
    for (const [header, expected] of [
      ['zh-CN', '初始化码不正确'],
      ['zh-TW', '初始化碼不正確'],
      ['en', 'Invalid setup code'],
    ] as const) {
      const res = await setupApp.request('/v1/setup/database/check', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'accept-language': header,
        },
        body: JSON.stringify({ setupCode: 'wrong-code', connection }),
      })
      expect(res.status).toBe(403)
      expect(ErrorResponse.parse(await res.json()).error).toBe(expected)
    }

    // 互斥锁冲突 -> 409
    busy = true
    for (const [header, expected] of [
      ['zh-CN', '正在接入数据库，稍后刷新页面'],
      ['zh-TW', '正在連接資料庫，請稍後重新整理頁面'],
      ['en', 'Database connection is in progress; refresh the page shortly'],
    ] as const) {
      const res = await setupApp.request('/v1/setup/database', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'accept-language': header,
        },
        body: JSON.stringify({ setupCode: 'valid-setup-code-123456', connection }),
      })
      expect(res.status).toBe(409)
      expect(ErrorResponse.parse(await res.json()).error).toBe(expected)
    }

    // 数据库已配置 -> 409
    busy = false
    dbState = 'ready'
    const conflictEn = await setupApp.request('/v1/setup/database/check', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'accept-language': 'en',
      },
      body: JSON.stringify({ setupCode: 'valid-setup-code-123456', connection }),
    })
    expect(conflictEn.status).toBe(409)
    expect(ErrorResponse.parse(await conflictEn.json()).error).toBe('Setup is already complete')
  })
})

describe('服务端业务模块三语错误与文案', () => {
  const tempDirs: string[] = []
  const servers: (() => Promise<void>)[] = []

  afterEach(async () => {
    for (const close of servers.splice(0)) await close()
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('权限、凭据、配置、加密与数据库标签支持三语输出', () => {
    const readOnlyKey: KeyPrincipal = {
      kind: 'key',
      keyId: 'k1',
      name: 'ro',
      prefix: 'kk_test',
      runtimeFamily: 'generic',
      envs: [],
      allowedRealms: ['work'],
      focusRealms: [],
      canWrite: false,
      canResolveCredentials: false,
      canRevealCredentials: false,
    }
    expect(() => assertEntryWriteAllowed(readOnlyKey, ['work'], 'zh-CN')).toThrow(
      '该访问密钥没有写入权限',
    )
    expect(() => assertEntryWriteAllowed(readOnlyKey, ['work'], 'zh-TW')).toThrow(
      '此存取金鑰沒有寫入權限',
    )
    expect(() => assertEntryWriteAllowed(readOnlyKey, ['work'], 'en')).toThrow(
      'This access key does not have write permission',
    )

    const scopedKey: KeyPrincipal = { ...readOnlyKey, canWrite: true }
    expect(() => assertEntryWriteAllowed(scopedKey, ['personal'], 'en')).toThrow(
      'Realm "personal" is outside the allowed scope of this access key',
    )
    expect(() => assertEntryWriteAllowed(scopedKey, [], 'zh-TW')).toThrow(
      '限定場域的存取金鑰不可寫入或修改為無場域全域記憶',
    )

    // 托管凭据准备与解密错误
    expect(() => prepareCredentialWrite({}, 'en')).toThrow(
      'Provide at least one credential field value',
    )
    expect(() => prepareCredentialWrite({}, 'zh-TW')).toThrow('請至少填寫一個憑證欄位值')
    expect(() =>
      openCredentialPayload(
        null,
        {
          id: 'cred-1',
          primaryField: 'value',
          ciphertext: Buffer.from('a'),
          wrappedKey: Buffer.from('d'),
          keyId: 'k1',
        },
        'zh-TW',
      ),
    ).toThrow('尚未設定 KIOKU_MASTER_KEY，無法讀取憑證值')

    // 加密与密钥环
    expect(() => parseMasterKey('not-32-bytes', 'en')).toThrow(
      'KIOKU_MASTER_KEY must be a base64-encoded 32-byte key',
    )
    const key = randomBytes(32)
    expect(() => decryptionKey(key, 'other-id', 'en')).toThrow('encrypted with another master key')
    expect(() => decryptionKey(key, 'other-id', 'zh-TW')).toThrow('以其他主金鑰')

    // 配置与数据文件
    expect(() => loadConfig({ KIOKU_TRUSTED_PROXIES: '999' }, 'en')).toThrow(
      'KIOKU_TRUSTED_PROXIES must be an integer between 0 and 10',
    )
    expect(loadConfig({}, 'en').recallMinScore).toBeUndefined()
    expect(loadConfig({ KIOKU_RECALL_MIN_SCORE: '' }, 'en').recallMinScore).toBeUndefined()
    expect(loadConfig({ KIOKU_RECALL_MIN_SCORE: '   ' }, 'en').recallMinScore).toBeUndefined()
    expect(loadConfig({ KIOKU_RECALL_MIN_SCORE: '0' }, 'en').recallMinScore).toBe(0)
    expect(loadConfig({ KIOKU_RECALL_MIN_SCORE: '1' }, 'en').recallMinScore).toBe(1)
    expect(loadConfig({ KIOKU_RECALL_MIN_SCORE: ' 0.32 ' }, 'en').recallMinScore).toBe(0.32)
    for (const bad of ['-0.1', '1.01', 'abc', 'NaN', 'Infinity', '0x1', '1e0']) {
      expect(() => loadConfig({ KIOKU_RECALL_MIN_SCORE: bad }, 'en')).toThrow(
        'KIOKU_RECALL_MIN_SCORE must be a finite number between 0 and 1',
      )
      expect(() => loadConfig({ KIOKU_RECALL_MIN_SCORE: bad }, 'zh-CN')).toThrow(
        'KIOKU_RECALL_MIN_SCORE 应为 0 到 1 之间的有限小数',
      )
      expect(() => loadConfig({ KIOKU_RECALL_MIN_SCORE: bad }, 'zh-TW')).toThrow(
        'KIOKU_RECALL_MIN_SCORE 應為 0 到 1 之間的有限小數',
      )
    }
    const dir = mkdtempSync(join(tmpdir(), 'kioku-datadir-'))
    tempDirs.push(dir)
    writeFileSync(join(dir, 'kioku.json'), '{bad json')
    expect(() => readDataFile(dir, 'en')).toThrow('is not valid JSON')
    expect(() => readDataFile(dir, 'zh-TW')).toThrow('不是合法的 JSON')

    // 数据库标签、游标与启动错误
    expect(databaseFailureLabel('timeout', 'en')).toBe('Connection timed out')
    expect(
      databaseProblemLabel({ code: 'extension_missing', extension: 'vector' }, null, 'en'),
    ).toBe('Extension is missing on server: vector')
    expect(provisionProblemLabel('not_superuser', 'zh-TW')).toBe('該帳號不是超級使用者')
    expect(invalidCursorMessage('en')).toBe(
      'Invalid pagination cursor; please restart from the first page',
    )
    expect(startupText(new StartupError('migrate', new Error('boom')), 'en')).toBe(
      'Database migration failed; see server logs for details',
    )

    // 操作者显示名与 MemoryError
    expect(runtimeDisplayName('mcp', 'en')).toBe('MCP Client')
    expect(runtimeDisplayName('hob', 'en')).toBe('Hob')
    expect(runtimeDisplayName('hob', 'zh-CN')).toBe('Hob')
    expect(runtimeDisplayName('omp', 'en')).toBe('Oh My Pi')
    expect(runtimeDisplayName('omp', 'zh-CN')).toBe('Oh My Pi')
    expect(resolveStaticActorMeta('console', 'zh-TW')?.label).toBe('本人 · 控制台')
    expect(resolveStaticActorMeta('dream', 'zh-TW')?.label).toBe('背景整理')
    expect(resolveStaticActorMeta('console', 'en')?.label).toBe('Owner · Console')
    expect(resolveStaticActorMeta('import:kioku', 'en')?.label).toBe('Data Import')
    const memErr = localizedMemoryError(404, 'en', 'memory.notFound')
    expect(memErr.status).toBe(404)
    expect(memErr.message).toBe('Memory not found')
    expect(localizedMemoryError(404, 'zh-CN', 'memory.notFoundOrHidden').message).toBe(
      '未找到该记忆',
    )
    expect(localizedMemoryError(404, 'zh-TW', 'memory.notFoundOrHidden').message).toBe(
      '找不到該記憶',
    )
    expect(localizedMemoryError(404, 'en', 'memory.notFoundOrHidden').message).toBe(
      'Memory not found',
    )

    // 跨语言纯维护事件（反链重定向与相关记忆追加）可安全识别与重放
    for (const summary of [
      '合并重定向：[[m-222222]] → [[m-333333]]',
      '合併重新導向：[[m-222222]] → [[m-333333]]',
      'Merge redirect: [[m-222222]] → [[m-333333]]',
    ]) {
      const parsed = parseMaintenanceContentEvent('See [[m-222222]]', 'See [[m-333333]]', {
        eventType: 'update',
        actor: 'dream',
        changeSummary: summary,
        diffMeta: { changedFields: ['content'], contentCharsBefore: 16, contentCharsAfter: 16 },
      })
      expect(parsed.kind).toBe('redirect')
    }
    const appendedEn = parseMaintenanceContentEvent(
      'Main body',
      'Main body\n\n## Related memories\n- [[m-444444|Ref]]: linked',
      {
        eventType: 'update',
        actor: 'dream',
        changeSummary: 'Added wiki links: [[m-444444]]',
        diffMeta: { changedFields: ['content'], contentCharsBefore: 9, contentCharsAfter: 59 },
      },
    )
    expect(appendedEn.kind).toBe('append_links')
    if (appendedEn.kind === 'append_links') {
      expect(rebaseContentWithMaintenanceOps('Rewritten body', [appendedEn], 'en')).toContain(
        '## Related memories\n- [[m-444444|Ref]]: linked',
      )
      expect(rebaseContentWithMaintenanceOps('Rewritten body', [appendedEn], 'zh-TW')).toContain(
        '## 相關記憶\n- [[m-444444|Ref]]: linked',
      )
    }
  })

  it('模型目录校验、加密读写与连通性测试支持三语提示且保留 ModelClientError 分类', async () => {
    const missingBindings = {
      ...emptyModelBindings(),
      embedding: { modelRef: { providerId: 'missing-p', modelId: 'm1' } },
    }
    expect(() => validateCatalogReferences([], missingBindings, 'zh-CN')).toThrow(
      '引用的渠道或模型不存在或已被删除',
    )
    expect(() => validateCatalogReferences([], missingBindings, 'zh-TW')).toThrow(
      '參照的通道或模型不存在或已被刪除',
    )
    expect(() => validateCatalogReferences([], missingBindings, 'en')).toThrow(
      'reference a missing or deleted provider/model',
    )

    expect(() => sealApiKey(null, 'sk-1', 'aad', 'en')).toThrow(
      'KIOKU_MASTER_KEY is not configured; cannot encrypt and save model API keys',
    )
    expect(() =>
      openApiKey(null, { ciphertext: 'a', wrappedKey: 'd', keyId: 'k1' }, 'aad', 'zh-TW'),
    ).toThrow('缺少 KIOKU_MASTER_KEY，無法解密模型 API Key')

    // 401 鉴权失败：保留 ModelClientError 分类，仅本地化提示语
    const authStub = await startStubServer((_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'invalid key' } }))
    })
    servers.push(authStub.close)

    for (const [locale, expected] of [
      ['zh-CN', '嵌入接口失败'],
      ['zh-TW', '嵌入介面失敗'],
      ['en', 'Embedding request failed'],
    ] as const) {
      const result = await testModelConnection(
        'embedding',
        {
          baseUrl: authStub.url,
          apiKey: 'sk-test',
          model: 'text-embedding-3-small',
        },
        locale,
      )
      expect(result.ok).toBe(false)
      expect(result.error).toContain(expected)
    }

    // 思考参数不被支持时返回本地化提示
    const reasoningStub = await startStubServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk) => chunks.push(chunk as Buffer))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
        if ('reasoning_effort' in body) {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'Unsupported parameter: reasoning_effort' } }))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
          }),
        )
      })
    })
    servers.push(reasoningStub.close)

    const enReasoning = await testModelConnection(
      'chat_llm',
      {
        baseUrl: reasoningStub.url,
        apiKey: 'sk-test',
        model: 'gpt-test',
        reasoningEffort: 'medium',
      },
      'en',
    )
    expect(enReasoning.ok).toBe(false)
    expect(enReasoning.error).toContain('does not support the selected reasoning effort')

    let caught: unknown
    try {
      await embedTexts(
        { baseUrl: authStub.url, apiKey: 'sk-test', model: 'text-embedding-3-small' },
        ['hello'],
        { maxRetries: 0, locale: 'en' },
      )
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(ModelClientError)
    const modelErr = caught as ModelClientError
    expect(modelErr.category).toBe('auth')
    expect(modelErr.status).toBe(401)
    expect(modelErr.retryable).toBe(false)
    expect(modelErr.message).toContain('Embedding request failed')
  })

  it('数据迁移（Lore 校验与凭据口令解密）支持三语错误提示', async () => {
    expect(() => loreExportUrl('ftp://example.com', 'zh-CN')).toThrow(
      'Lore 地址只支持 http 与 https',
    )
    expect(() => loreExportUrl('ftp://example.com', 'zh-TW')).toThrow(
      'Lore 位址僅支援 http 與 https',
    )
    expect(() => loreExportUrl('ftp://example.com', 'en')).toThrow(
      'Lore URL only supports http and https',
    )

    expect(() => parseLoreToEntries(null, 'en')).toThrow('Not a Lore export file')
    expect(() => parseLoreToEntries({}, 'zh-TW')).toThrow('不是 Lore 的匯出檔案')
    expect(() =>
      parseLoreToEntries(
        { format: LORE_BACKUP_FORMAT, created_at: '2026-01-01T00:00:00.000Z' },
        'en',
      ),
    ).toThrow('missing tables')
    expect(() =>
      parseLoreToEntries(
        { format: LORE_BACKUP_FORMAT, created_at: '2026-01-01T00:00:00.000Z' },
        'zh-TW',
      ),
    ).toThrow('缺少 tables')

    const encrypted = await encryptExportCredentials(
      [{ slug: 'gh', label: 'GitHub', value: 'token', allowedRealms: [] }],
      'correct-passphrase',
    )
    await expect(decryptExportCredentials(encrypted, 'wrong-passphrase', 'en')).rejects.toThrow(
      'Incorrect passphrase or corrupted encrypted credential payload',
    )
    await expect(decryptExportCredentials(encrypted, 'wrong-passphrase', 'zh-TW')).rejects.toThrow(
      '口令不正確，或憑證密文已損毀',
    )
  })
})
