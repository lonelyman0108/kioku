import { CredentialMeta } from '@kioku/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { REVEAL_RATE_MAX_CALLS } from '../../credential/revealRateLimit'
import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { auditLogs, credentials, turnBuffer } from '../../db/schema'
import { bufferTurn } from '../../extraction/buffer'
import { createLogger } from '../../http/logger'
import {
  consoleHeaders,
  createOwnerSession,
  createTestApp,
  issueTestApiKey,
  makeTestKeyPrincipal,
  openTestDatabase,
  resetDatabase,
  saveTestModelEndpoint,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'

async function mcpRpc(
  app: ReturnType<typeof createTestApp>,
  apiKey: string,
  method: string,
  params: Record<string, unknown> = {},
) {
  const res = await app.request('/v1/mcp', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

describe.skipIf(!testDatabaseUrl)(
  'MCP 凭据存取闭环（list 检索排序 / save 冲突乐观锁 / reveal 审计限频 / turn_buffer 回洗）',
  () => {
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

    it('kioku_save_credential、kioku_list_credentials 与 409 冲突/不可见隔离/乐观锁完整闭环', async () => {
      const masterKey = testMasterKey()
      const app = createTestApp(database, { masterKey })
      const { cookie } = await createOwnerSession(database)

      // 在 personal 场域先种一条不可见凭据（同一主机与用户名 + 显式 slug），验证对 work 密钥绝对零泄露
      const seedPersonal = await app.request('/v1/console/credentials', {
        method: 'POST',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          slug: 'personal-nas',
          label: 'Personal NAS',
          kind: 'login',
          fields: {
            url: 'https://panel.example.com:5001',
            username: 'admin',
            password: 'personal-secret-password',
          },
          allowedRealms: ['personal'],
        }),
      })
      expect(seedPersonal.status).toBe(201)

      const workKey = await issueTestApiKey(database, {
        name: 'Work Primary',
        allowedRealms: ['work'],
        canWrite: true,
        canResolveCredentials: true,
        canRevealCredentials: false,
      })

      // 1. 重复顶层字段报 400
      const dupField = await mcpRpc(app, workKey.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          label: 'Bad Extra',
          url: 'https://panel.example.com:5001',
          secret: 'work-pass-123456',
          fields: { url: 'https://dup.example.com' },
        },
      })
      expect((dupField.body.result as { isError?: boolean }).isError).toBe(true)
      expect(
        (dupField.body.result as { structuredContent?: { status?: number } }).structuredContent
          ?.status,
      ).toBe(400)

      // 1b. 带嵌入式口令的 DSN 当作 url 传入直接报 400 url_contains_credentials，绝不落明文索引
      const dsnUrlRes = await mcpRpc(app, workKey.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          label: 'Bad DSN URL',
          url: 'postgres://app:NeverLeakDsnPass@db.example.com:5432/prod',
          secret: 'NeverLeakDsnPass',
        },
      })
      expect((dsnUrlRes.body.result as { isError?: boolean }).isError).toBe(true)
      expect(
        (dsnUrlRes.body.result as { structuredContent?: { status?: number; code?: string } })
          .structuredContent,
      ).toMatchObject({ status: 400, code: 'url_contains_credentials' })

      // 2. 尝试撞不可见 slug -> 返回无详情 409，更新不可见 slug -> 返回 404，绝不泄露不可见摘要或枚举存在性
      const hiddenSlug = await mcpRpc(app, workKey.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          slug: 'personal-nas',
          label: 'Probe',
          secret: 'probe-test-val',
        },
      })
      const hiddenSlugRes = hiddenSlug.body.result as {
        isError?: boolean
        structuredContent?: { status?: number; details?: unknown }
      }
      expect(hiddenSlugRes.isError).toBe(true)
      expect(hiddenSlugRes.structuredContent?.status).toBe(409)
      expect(hiddenSlugRes.structuredContent?.details).toBeUndefined()

      const hiddenUpdate = await mcpRpc(app, workKey.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          slug: 'personal-nas',
          label: 'Probe Update',
          secret: 'probe-test-val',
          expected_updated_at: '2026-12-01T00:00:00.000Z',
        },
      })
      expect(
        (hiddenUpdate.body.result as { structuredContent?: { status?: number } }).structuredContent
          ?.status,
      ).toBe(404)

      // 3. 新建同 host+username 在 work 场域：因 personal 条目对 work 不可见，绝不误撞或泄露，直接成功并自动生成 slug
      const savedLogin = await mcpRpc(app, workKey.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          label: 'Work Panel',
          url: 'https://panel.example.com:5001/login',
          username: 'admin',
          secret: 'work-panel-secret-999',
          tags: ['ops'],
        },
      })
      const savedRes = savedLogin.body.result as {
        isError?: boolean
        structuredContent?: { created: boolean; credential: CredentialMeta }
      }
      expect(savedRes.isError).toBeUndefined()
      expect(savedRes.structuredContent?.created).toBe(true)
      const cred = CredentialMeta.parse(savedRes.structuredContent?.credential)
      expect(cred.slug).toBe('work-panel')
      expect(cred.kind).toBe('login')
      expect(cred.primaryField).toBe('password')
      expect(cred.uris).toEqual(['https://panel.example.com:5001/login'])
      expect(cred.username).toBe('admin')
      expect(cred.allowedRealms).toEqual(['work'])

      // 4. 再次新建同可见 (host, username) -> 返回 409 + structuredContent.details.existing 非密摘要
      const hostConflict = await mcpRpc(app, workKey.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          label: 'Duplicate Work Panel',
          url: 'https://panel.example.com:5001',
          username: 'ADMIN',
          secret: 'another-secret-value',
        },
      })
      const conflictRes = hostConflict.body.result as {
        isError?: boolean
        content?: { text: string }[]
        structuredContent?: {
          status?: number
          code?: string
          details?: { existing?: { slug?: string; updatedAt?: string; username?: string } }
        }
      }
      expect(conflictRes.isError).toBe(true)
      expect(conflictRes.structuredContent?.status).toBe(409)
      expect(conflictRes.structuredContent?.code).toBe('credential_conflict')
      expect(conflictRes.structuredContent?.details?.existing?.slug).toBe('work-panel')
      expect(conflictRes.structuredContent?.details?.existing?.updatedAt).toBe(cred.updatedAt)
      // 409 文本载荷本身也必须含非密摘要与 updatedAt，保障仅消费 text 的宿主也能完成更新
      expect(conflictRes.content?.[0]?.text).toContain('work-panel')
      expect(conflictRes.content?.[0]?.text).toContain(cred.updatedAt)
      expect(JSON.stringify(conflictRes)).not.toContain('work-panel-secret-999')

      // 5. 自动派生 slug 撞名（同 label、无 username 冲突）在事务外自动加随机后缀成功落库
      const autoRetry = await mcpRpc(app, workKey.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          label: 'Work Panel',
          secret: 'token-only-secret-1234',
        },
      })
      const autoRetryRes = autoRetry.body.result as {
        structuredContent?: { created: boolean; credential: CredentialMeta }
      }
      expect(autoRetryRes.structuredContent?.created).toBe(true)
      expect(autoRetryRes.structuredContent?.credential.slug).toMatch(/^work-panel-[a-z0-9]{4}$/)
      expect(autoRetryRes.structuredContent?.credential.kind).toBe('secret')

      // 6. 乐观锁更新：错时间戳报 409，正确 updatedAt 成功更新并写入 credential.upsert 审计
      const staleUpdate = await mcpRpc(app, workKey.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          slug: 'work-panel',
          label: 'Work Panel Updated',
          url: 'https://panel.example.com:5001/login',
          username: 'admin',
          secret: 'work-panel-secret-next',
          expected_updated_at: '2020-01-01T00:00:00.000Z',
        },
      })
      expect(
        (staleUpdate.body.result as { structuredContent?: { status?: number } }).structuredContent
          ?.status,
      ).toBe(409)

      // 6b. 仅传 secret（不传 url/username）更新 login 凭据：保留 kind=login、primaryField=password 与原有 url/username，且 resolve #password 拿到新密码
      const okUpdate = await mcpRpc(app, workKey.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          slug: 'work-panel',
          label: 'Work Panel Updated',
          secret: 'work-panel-secret-next',
          expected_updated_at: cred.updatedAt,
        },
      })
      const okUpdateRes = okUpdate.body.result as {
        isError?: boolean
        structuredContent?: { created: boolean; credential: CredentialMeta }
      }
      expect(okUpdateRes.isError).toBeUndefined()
      expect(okUpdateRes.structuredContent?.created).toBe(false)
      const updatedCred = CredentialMeta.parse(okUpdateRes.structuredContent?.credential)
      expect(updatedCred.label).toBe('Work Panel Updated')
      expect(updatedCred.kind).toBe('login')
      expect(updatedCred.primaryField).toBe('password')
      expect(updatedCred.uris).toEqual(['https://panel.example.com:5001/login'])
      expect(updatedCred.username).toBe('admin')
      expect(updatedCred.fieldMeta.map((f) => f.name)).not.toContain('value')

      const resolveUpdated = await app.request('/v1/credentials/resolve', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${workKey.key}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          refs: [{ identifier: 'work-panel', field: 'password' }],
        }),
      })
      expect(resolveUpdated.status).toBe(200)
      const resolvedJson = (await resolveUpdated.json()) as {
        values: Array<{ field: string; value: string }>
      }
      expect(resolvedJson.values[0]?.value).toBe('work-panel-secret-next')

      // 7. kioku_list_credentials 按 url 检索仅返回匹配条目且含 uris/username/updatedAt、绝不含明文
      const listedByUrl = await mcpRpc(app, workKey.key, 'tools/call', {
        name: 'kioku_list_credentials',
        arguments: { url: 'panel.example.com:5001' },
      })
      const listRes = listedByUrl.body.result as {
        content: { text: string }[]
        structuredContent: { items: CredentialMeta[]; total: number; truncated: boolean }
      }
      expect(listRes.structuredContent.total).toBe(1)
      expect(listRes.structuredContent.items[0]?.slug).toBe('work-panel')
      expect(listRes.content[0]?.text).toContain('https://panel.example.com:5001/login')
      expect(listRes.content[0]?.text).toContain('admin')
      expect(listRes.content[0]?.text).toContain(updatedCred.updatedAt)
      expect(JSON.stringify(listRes)).not.toContain('work-panel-secret')
      expect(JSON.stringify(listRes)).not.toContain('personal-nas')

      // 8. 审计日志记录了 create 与 update 的 credential.upsert（含 source='mcp_save'）
      const upsertAudits = await database.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, 'credential.upsert'))
      expect(upsertAudits).toHaveLength(3)
      expect(
        upsertAudits.every((row) => (row.meta as { source?: string })?.source === 'mcp_save'),
      ).toBe(true)
    })

    it('kioku_reveal_credential 权限门控、无 structuredContent、复用 resolveForKey 更新 last_used_at、记审计与 20 次限频', async () => {
      const masterKey = testMasterKey()
      const logLines: string[] = []
      const logger = createLogger({ level: 'info', write: (line) => logLines.push(line) })
      const app = createTestApp(database, { masterKey, logger })
      const { cookie } = await createOwnerSession(database)

      await app.request('/v1/console/credentials', {
        method: 'POST',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          slug: 'portal-admin',
          label: 'Portal Admin',
          kind: 'login',
          fields: {
            url: 'https://portal.example.com',
            username: 'root-admin',
            password: 'UltraSecretRevealPassword#1',
            recovery: 'RECOVERY-CODE-8899',
          },
          allowedRealms: ['work'],
        }),
      })

      // 1. 未开启 canRevealCredentials 的密钥：不注册工具，直接调用记 403 denied
      const noRevealKey = await issueTestApiKey(database, {
        allowedRealms: ['work'],
        canWrite: true,
        canResolveCredentials: true,
        canRevealCredentials: false,
      })
      const deniedCall = await mcpRpc(app, noRevealKey.key, 'tools/call', {
        name: 'kioku_reveal_credential',
        arguments: { slug: 'portal-admin', purpose: 'unauthorized probe' },
      })
      expect((deniedCall.body.result as { isError?: boolean }).isError).toBe(true)
      expect(
        logLines.some(
          (line) =>
            line.includes('"action":"access.denied"') &&
            line.includes('"mcpTool":"kioku_reveal_credential"') &&
            line.includes('"status":403'),
        ),
      ).toBe(true)

      // 2. 开启 canRevealCredentials 的主力密钥
      const revealKey = await issueTestApiKey(database, {
        name: 'Trusted Primary',
        allowedRealms: ['work'],
        canWrite: true,
        canResolveCredentials: true,
        canRevealCredentials: true,
      })
      const listToolsRes = await mcpRpc(app, revealKey.key, 'tools/list')
      const revealDef = (
        listToolsRes.body.result as {
          tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }>
        }
      ).tools.find((tool) => tool.name === 'kioku_reveal_credential')
      expect(revealDef).toBeDefined()
      expect(revealDef?.annotations?.readOnlyHint).not.toBe(true)

      // 3. 缺省 fields 读取主字段（password），明文只在 text、绝不进 structuredContent、且更新 last_used_at
      const revealed = await mcpRpc(app, revealKey.key, 'tools/call', {
        name: 'kioku_reveal_credential',
        arguments: { slug: 'portal-admin', purpose: 'Login to portal to inspect status' },
      })
      const revealResult = revealed.body.result as {
        isError?: boolean
        content: { text: string }[]
        structuredContent?: unknown
      }
      expect(revealResult.isError).toBeUndefined()
      expect(revealResult.structuredContent).toBeUndefined()
      expect(revealResult.content[0]?.text).toContain('UltraSecretRevealPassword#1')
      expect(revealResult.content[0]?.text).toContain('`password`')

      const [credRow] = await database.db
        .select({ lastUsedAt: credentials.lastUsedAt })
        .from(credentials)
        .where(eq(credentials.slug, 'portal-admin'))
      expect(credRow?.lastUsedAt).not.toBeNull()

      // 审计日志同时记录了前序无权直读拒绝（no_reveal_permission）与本次成功直读（含 purpose / source / fields）
      const revealAudits = await database.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, 'credential.reveal'))
      const deniedRevealAudit = revealAudits.find((row) => row.outcome === 'denied')
      expect(deniedRevealAudit?.meta).toMatchObject({
        scope: 'mcp',
        source: 'mcp_reveal',
        reason: 'no_reveal_permission',
      })
      const okRevealAudit = revealAudits.find((row) => row.outcome === 'ok')
      expect(okRevealAudit?.targetId).toBe('portal-admin')
      expect(okRevealAudit?.meta).toMatchObject({
        scope: 'mcp',
        source: 'mcp_reveal',
        fields: ['password'],
        purpose: 'Login to portal to inspect status',
      })

      // 4. 请求不存在的字段严格返回 404，绝不回退主值
      const missingField = await mcpRpc(app, revealKey.key, 'tools/call', {
        name: 'kioku_reveal_credential',
        arguments: {
          slug: 'portal-admin',
          fields: ['nonexistent'],
          purpose: 'Check missing field',
        },
      })
      expect(
        (missingField.body.result as { structuredContent?: { status?: number } }).structuredContent
          ?.status,
      ).toBe(404)
      expect(JSON.stringify(missingField)).not.toContain('UltraSecretRevealPassword#1')

      // 5. 超过 20 次限频返回 429 rate_limited（前两次已消耗 2 次）
      for (let i = 0; i < REVEAL_RATE_MAX_CALLS - 2; i++) {
        const ok = await mcpRpc(app, revealKey.key, 'tools/call', {
          name: 'kioku_reveal_credential',
          arguments: { slug: 'portal-admin', fields: ['recovery'], purpose: `batch-${i}` },
        })
        expect((ok.body.result as { isError?: boolean }).isError).toBeUndefined()
      }
      const rateLimited = await mcpRpc(app, revealKey.key, 'tools/call', {
        name: 'kioku_reveal_credential',
        arguments: { slug: 'portal-admin', purpose: 'over-limit' },
      })
      expect(
        (rateLimited.body.result as { structuredContent?: { status?: number; code?: string } })
          .structuredContent,
      ).toMatchObject({ status: 429, code: 'rate_limited' })
    })

    it('turn_buffer 入库前跨密钥全局 LRU 回洗已知明文，同时 turnHash 基于原文计算保持去重', async () => {
      const masterKey = testMasterKey()
      const app = createTestApp(database, { masterKey })
      await saveTestModelEndpoint(database.db, masterKey, 'chat_llm', {
        baseUrl: 'http://127.0.0.1:9/v1',
        model: 'fake-fast',
        apiKey: 'sk-fake',
        enabled: true,
      })

      // 密钥 A 通过 MCP 保存凭据（登记到进程全局 LRU）
      const mcpKey = await issueTestApiKey(database, {
        name: 'MCP Key',
        allowedRealms: ['work'],
        canWrite: true,
        canResolveCredentials: true,
      })
      const saved = await mcpRpc(app, mcpKey.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          label: 'Redis Prod',
          url: 'https://redis.example.com',
          username: 'default',
          secret: 'RedisSuperSecret#2026',
        },
      })
      expect((saved.body.result as { isError?: boolean }).isError).toBeUndefined()

      // 密钥 B（与 MCP 密钥不同！）上报 turn.end 含原文密码 -> 入库已脱敏，URL/用户名不被误洗
      const hookKey = await issueTestApiKey(database, {
        name: 'Hook Key',
        allowedRealms: ['work'],
        canWrite: true,
        canResolveCredentials: false,
      })
      const hookPrincipal = makeTestKeyPrincipal({
        keyId: hookKey.id,
        name: 'Hook Key',
        prefix: hookKey.prefix,
        allowedRealms: ['work'],
        canWrite: true,
      })
      const deps = { db: database.db, cookieSecure: false, masterKey, jobs: null }

      const firstBuffered = await bufferTurn(deps, hookPrincipal, {
        event: 'turn.end',
        sessionId: 'sess-scrub-1',
        user: '帮我保存 https://redis.example.com 密码 RedisSuperSecret#2026',
        reply: '已保存 https://redis.example.com 的凭据，原密码 RedisSuperSecret#2026 已入库。',
      })
      expect(firstBuffered).toBe(true)

      const rows = await database.db.select().from(turnBuffer)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.userText).toContain('https://redis.example.com')
      expect(rows[0]?.userText).toContain('[REDACTED_CREDENTIAL]')
      expect(rows[0]?.userText).not.toContain('RedisSuperSecret#2026')
      expect(rows[0]?.replyText).not.toContain('RedisSuperSecret#2026')

      // 相同原文再次上报必须命中原 turnHash 去重，不重复入库
      const dupBuffered = await bufferTurn(deps, hookPrincipal, {
        event: 'turn.end',
        sessionId: 'sess-scrub-1',
        user: '帮我保存 https://redis.example.com 密码 RedisSuperSecret#2026',
        reply: '已保存 https://redis.example.com 的凭据，原密码 RedisSuperSecret#2026 已入库。',
      })
      expect(dupBuffered).toBe(false)
      expect(await database.db.select().from(turnBuffer)).toHaveLength(1)
    })

    it('database 与 ssh 模板更新保护主字段不被裸口令覆盖，支持省略 secret 仅改 fields，且对明文字段校验一致', async () => {
      const masterKey = testMasterKey()
      const app = createTestApp(database, { masterKey })
      const service = new CredentialService(database.db, masterKey)

      const originalDsn = 'postgresql://app:OldDbPass123@db.example.com:5432/app'
      const dbCred = await service.create({
        slug: 'staging-db',
        label: 'Staging DB',
        kind: 'database',
        primaryField: 'url',
        fields: {
          url: originalDsn,
          host: 'db.example.com',
          port: '5432',
          database: 'app',
          username: 'app',
          password: 'OldDbPass123',
        },
        allowedRealms: ['work'],
      })

      const pemBegin = ['-----BEGIN', 'OPENSSH PRIVATE KEY-----'].join(' ')
      const pemEnd = ['-----END', 'OPENSSH PRIVATE KEY-----'].join(' ')
      const originalKey = `${pemBegin}\nAAAAFakeKeyBodyLine1234567890\n${pemEnd}\n`
      const sshCred = await service.create({
        slug: 'deploy-ssh',
        label: 'Deploy SSH',
        kind: 'ssh',
        primaryField: 'private_key',
        fields: {
          host: 'bastion.example.com',
          port: '22',
          username: 'deploy',
          private_key: originalKey,
          passphrase: 'OldPassphrase123',
        },
        allowedRealms: ['work'],
      })

      const key = await issueTestApiKey(database, {
        name: 'Primary MCP',
        allowedRealms: ['work'],
        canWrite: true,
        canResolveCredentials: true,
      })

      // 1. 新建省略 secret 必须报 400 secret_required
      const missingSecretCreate = await mcpRpc(app, key.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          label: 'Missing Secret',
          url: 'https://demo.example.com',
        },
      })
      expect(
        (
          missingSecretCreate.body.result as {
            isError?: boolean
            structuredContent?: { status?: number; code?: string }
          }
        ).structuredContent,
      ).toMatchObject({ status: 400, code: 'secret_required' })

      // 2. database 模板只传裸口令到 secret 必须报 400 primary_field_mismatch，且绝不覆盖 DSN
      const badDbUpdate = await mcpRpc(app, key.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          slug: 'staging-db',
          label: 'Staging DB',
          secret: 'NewDbPass456',
          expected_updated_at: dbCred.updatedAt,
        },
      })
      expect(
        (
          badDbUpdate.body.result as {
            isError?: boolean
            structuredContent?: { status?: number; code?: string }
          }
        ).structuredContent,
      ).toMatchObject({ status: 400, code: 'primary_field_mismatch' })

      // 3. database 模板省略 secret 仅传 fields.password，保留加密 DSN 且成功更新 password
      const goodDbUpdate = await mcpRpc(app, key.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          slug: 'staging-db',
          label: 'Staging DB',
          fields: { password: 'NewDbPass456' },
          expected_updated_at: dbCred.updatedAt,
        },
      })
      expect((goodDbUpdate.body.result as { isError?: boolean }).isError).toBeUndefined()
      const dbRevealed = await service.reveal(dbCred.id, { scope: 'all' })
      expect(dbRevealed.fields?.url).toBe(originalDsn)
      expect(dbRevealed.fields?.password).toBe('NewDbPass456')

      // 4. ssh 模板只传裸 passphrase 到 secret 报 400 primary_field_mismatch；省略 secret 传 fields.passphrase 成功且保留私钥
      const badSshUpdate = await mcpRpc(app, key.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          slug: 'deploy-ssh',
          label: 'Deploy SSH',
          secret: 'NewPassphrase456',
          expected_updated_at: sshCred.updatedAt,
        },
      })
      expect(
        (
          badSshUpdate.body.result as {
            isError?: boolean
            structuredContent?: { status?: number; code?: string }
          }
        ).structuredContent,
      ).toMatchObject({ status: 400, code: 'primary_field_mismatch' })

      const goodSshUpdate = await mcpRpc(app, key.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          slug: 'deploy-ssh',
          label: 'Deploy SSH',
          fields: { passphrase: 'NewPassphrase456' },
          expected_updated_at: sshCred.updatedAt,
        },
      })
      expect((goodSshUpdate.body.result as { isError?: boolean }).isError).toBeUndefined()
      const sshRevealed = await service.reveal(sshCred.id, { scope: 'all' })
      expect(sshRevealed.fields?.private_key).toBe(originalKey)
      expect(sshRevealed.fields?.passphrase).toBe('NewPassphrase456')

      // 5. 新建时 fields 中的 host/port/database 默认标为明文，更新时明文 fields.url 拒绝带口令 DSN
      const createdWithMeta = await mcpRpc(app, key.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          slug: 'reports-pg',
          label: 'Reports PG',
          url: 'https://reports.example.com',
          username: 'reporter',
          secret: 'ReportPass123!',
          fields: { host: 'reports-db.example.com', port: '5432', database: 'reports' },
        },
      })
      const createdMeta = (
        createdWithMeta.body.result as {
          structuredContent: {
            credential: {
              updatedAt: string
              uris: string[]
              fieldMeta: Array<{ name: string; secret?: boolean }>
            }
          }
        }
      ).structuredContent.credential
      expect(createdMeta.fieldMeta).toEqual(
        expect.arrayContaining([
          { name: 'host', secret: false },
          { name: 'port', secret: false },
          { name: 'database', secret: false },
          { name: 'password', secret: true },
        ]),
      )
      expect(createdMeta.uris).toContain('reports-db.example.com')

      const badUrlFieldUpdate = await mcpRpc(app, key.key, 'tools/call', {
        name: 'kioku_save_credential',
        arguments: {
          slug: 'reports-pg',
          label: 'Reports PG',
          fields: { url: 'jdbc:mysql://db.example.com:3306/app?user=u&password=Leak' },
          expected_updated_at: createdMeta.updatedAt,
        },
      })
      expect(
        (
          badUrlFieldUpdate.body.result as {
            structuredContent?: { status?: number; code?: string }
          }
        ).structuredContent,
      ).toMatchObject({ status: 400, code: 'url_contains_credentials' })

      // 6. 无凭据解析权限的 generic 密钥越权调 reveal 时，前置审计记为 no_resolve_permission
      const genericKey = await issueTestApiKey(database, {
        name: 'Generic Only',
        allowedRealms: [],
        canWrite: false,
        canResolveCredentials: false,
        canRevealCredentials: false,
      })
      await mcpRpc(app, genericKey.key, 'tools/call', {
        name: 'kioku_reveal_credential',
        arguments: { slug: 'staging-db', purpose: 'Unauthorized probe' },
      })
      const genericAudits = await database.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, 'credential.reveal'))
      expect(
        genericAudits.some(
          (row) =>
            row.actorId === genericKey.id &&
            row.outcome === 'denied' &&
            (row.meta as { reason?: string } | null)?.reason === 'no_resolve_permission',
        ),
      ).toBe(true)
    })
  },
)
