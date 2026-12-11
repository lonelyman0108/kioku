import { randomBytes } from 'node:crypto'

import { CredentialMeta, ImportApplyResponse, KiokuExportBundle } from '@kioku/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { checkMasterKey } from '../../crypto/rotation'
import type { Database } from '../../db/client'
import { credentials } from '../../db/schema'
import { createLogger } from '../../http/logger'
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
import { backfillCredentialIndex } from '../backfill'

describe.skipIf(!testDatabaseUrl)('凭据明文派生索引（uris / username）与启动期非致命回填', () => {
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

  it('创建、仅修改 fieldMeta 公开/机密标记、CLI upsert 与备份导入均正确同步派生索引', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const { cookie } = await createOwnerSession(database)

    // 1. 控制台创建 login 模板凭据：url/username 自动派生，password 绝不派生
    const createLoginRes = await app.request('/v1/console/credentials', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        slug: 'github-login',
        label: 'GitHub',
        kind: 'login',
        fields: {
          url: 'https://github.com/login\nhttps://gist.github.com',
          username: 'octocat',
          password: 'top-secret-password',
        },
        allowedRealms: ['work'],
      }),
    })
    expect(createLoginRes.status).toBe(201)
    const createdLogin = CredentialMeta.parse(await createLoginRes.json())
    expect(createdLogin.uris).toEqual(['https://github.com/login', 'https://gist.github.com'])
    expect(createdLogin.username).toBe('octocat')

    // 2. 控制台仅修改 fieldMeta 把 username 切为机密，再切回明文，必须触发解密重算且不修改值
    const hideUsernameRes = await app.request(`/v1/console/credentials/${createdLogin.id}`, {
      method: 'PATCH',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        fieldMeta: [
          { name: 'url', secret: false },
          { name: 'username', secret: true },
          { name: 'password', secret: true },
        ],
      }),
    })
    expect(hideUsernameRes.status).toBe(200)
    const hiddenLogin = CredentialMeta.parse(await hideUsernameRes.json())
    expect(hiddenLogin.uris).toEqual(['https://github.com/login', 'https://gist.github.com'])
    expect(hiddenLogin.username).toBeNull()

    const showUsernameRes = await app.request(`/v1/console/credentials/${createdLogin.id}`, {
      method: 'PATCH',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        fieldMeta: [
          { name: 'url', secret: false },
          { name: 'username', secret: false },
          { name: 'password', secret: true },
        ],
      }),
    })
    expect(showUsernameRes.status).toBe(200)
    const shownLogin = CredentialMeta.parse(await showUsernameRes.json())
    expect(shownLogin.username).toBe('octocat')

    // 3. database 模板：url 为机密连接串绝不进 uris，host/username 正常进索引
    const createDbRes = await app.request('/v1/console/credentials', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        slug: 'prod-pg',
        label: 'Prod DB',
        kind: 'database',
        fields: {
          url: 'postgres://dbadmin:very-secret-pwd@db.example.com:5432/app',
          host: 'db.example.com',
          username: 'dbadmin',
        },
        allowedRealms: ['work'],
      }),
    })
    expect(createDbRes.status).toBe(201)
    const createdDb = CredentialMeta.parse(await createDbRes.json())
    expect(createdDb.uris).toEqual(['db.example.com'])
    expect(createdDb.username).toBe('dbadmin')

    // 4. CLI PUT /v1/credentials/:slug 写入路径同步派生索引
    const { key } = await issueTestApiKey(database, {
      allowedRealms: ['work'],
      canWrite: true,
      canResolveCredentials: true,
    })
    const cliPutRes = await app.request('/v1/credentials/api-service', {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        label: 'Internal API',
        kind: 'api',
        fields: {
          endpoint: 'https://api.example.com/v1',
          token: 'sk-live-secret',
        },
      }),
    })
    expect(cliPutRes.status).toBe(201)
    const cliCreated = CredentialMeta.parse(await cliPutRes.json())
    expect(cliCreated.uris).toEqual(['https://api.example.com/v1'])
    expect(cliCreated.username).toBeNull()

    // 5. 备份导出后清空库并重新导入，transfer 写入路径同步重建 uris 与 username
    const exportRes = await app.request('/v1/console/export', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        format: 'json',
        includeCredentials: true,
        passphrase: 'backup-passphrase-123',
      }),
    })
    expect(exportRes.status).toBe(200)
    const bundle = KiokuExportBundle.parse(await exportRes.json())

    await resetDatabase(database)
    const { cookie: cookie2 } = await createOwnerSession(database)
    const importRes = await app.request('/v1/console/import/apply', {
      method: 'POST',
      headers: consoleHeaders(cookie2, true),
      body: JSON.stringify({
        source: {
          kind: 'kioku',
          bundle,
          includeCredentials: true,
          passphrase: 'backup-passphrase-123',
        },
        conflictStrategy: 'skip',
      }),
    })
    expect(importRes.status).toBe(200)
    const imported = ImportApplyResponse.parse(await importRes.json())
    expect(imported.createdCredentials).toBe(3)

    const [reimportedLogin] = await database.db
      .select({ uris: credentials.uris, username: credentials.username })
      .from(credentials)
      .where(eq(credentials.slug, 'github-login'))
    expect(reimportedLogin).toEqual({
      uris: ['https://github.com/login', 'https://gist.github.com'],
      username: 'octocat',
    })

    const [reimportedDb] = await database.db
      .select({ uris: credentials.uris, username: credentials.username })
      .from(credentials)
      .where(eq(credentials.slug, 'prod-pg'))
    expect(reimportedDb).toEqual({
      uris: ['db.example.com'],
      username: 'dbadmin',
    })
  })

  it('backfillCredentialIndex 幂等补齐历史 uris IS NULL 行、不改 updated_at、单行坏载荷跳过不阻断，且 checkMasterKey 严格只读', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const { cookie } = await createOwnerSession(database)

    const loginRes = await app.request('/v1/console/credentials', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        slug: 'legacy-login',
        label: 'Legacy Login',
        kind: 'login',
        fields: {
          url: 'https://portal.example.com',
          username: 'legacy-user',
          password: 'legacy-password',
        },
        allowedRealms: ['work'],
      }),
    })
    const loginMeta = CredentialMeta.parse(await loginRes.json())

    const plainSecretRes = await app.request('/v1/console/credentials', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        slug: 'legacy-secret',
        label: 'Legacy Secret',
        kind: 'secret',
        value: 'raw-token',
        allowedRealms: ['work'],
      }),
    })
    const secretMeta = CredentialMeta.parse(await plainSecretRes.json())

    const brokenRes = await app.request('/v1/console/credentials', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        slug: 'broken-row',
        label: 'Broken Row',
        kind: 'login',
        fields: { url: 'https://broken.example.com', username: 'u', password: 'p' },
        allowedRealms: ['work'],
      }),
    })
    const brokenMeta = CredentialMeta.parse(await brokenRes.json())

    // 模拟迁移刚跑完的存量数据：uris/username 为 NULL
    const fixedTime = new Date('2026-01-15T08:00:00.000Z')
    await database.db
      .update(credentials)
      .set({ uris: null, username: null, updatedAt: fixedTime })
      .where(eq(credentials.id, loginMeta.id))
    await database.db
      .update(credentials)
      .set({ uris: null, username: null, updatedAt: fixedTime })
      .where(eq(credentials.id, secretMeta.id))

    // checkMasterKey（供 kioku-ctl status 只读检查）不得写入 uris
    await expect(checkMasterKey(database.db, masterKey)).resolves.toBeUndefined()
    const [stillNull] = await database.db
      .select({ uris: credentials.uris })
      .from(credentials)
      .where(eq(credentials.id, loginMeta.id))
    expect(stillNull?.uris).toBeNull()

    // 破坏 broken-row 密文并置 uris = NULL，模拟单行坏载荷
    await database.db
      .update(credentials)
      .set({ uris: null, username: null, ciphertext: randomBytes(32) })
      .where(eq(credentials.id, brokenMeta.id))

    const logs: string[] = []
    const logger = createLogger({ level: 'warn', write: (line) => logs.push(line) })

    // 首次回填：正常 2 行落库，坏行记 warn 跳过、不抛异常
    const first = await backfillCredentialIndex(database.db, masterKey, { logger })
    expect(first).toEqual({ updated: 2, skipped: 1 })
    expect(logs.some((line) => line.includes('credential_index_backfill_row_failed'))).toBe(true)

    const [backfilledLogin] = await database.db
      .select({
        uris: credentials.uris,
        username: credentials.username,
        updatedAt: credentials.updatedAt,
      })
      .from(credentials)
      .where(eq(credentials.id, loginMeta.id))
    expect(backfilledLogin).toEqual({
      uris: ['https://portal.example.com'],
      username: 'legacy-user',
      updatedAt: fixedTime,
    })

    // 无 URI 的纯机密行应回填为空数组 []，避免下次启动重复扫描
    const [backfilledSecret] = await database.db
      .select({
        uris: credentials.uris,
        username: credentials.username,
        updatedAt: credentials.updatedAt,
      })
      .from(credentials)
      .where(eq(credentials.id, secretMeta.id))
    expect(backfilledSecret).toEqual({
      uris: [],
      username: null,
      updatedAt: fixedTime,
    })

    // 清理坏行后二次回填应完全幂等，updated = 0
    await database.db.delete(credentials).where(eq(credentials.id, brokenMeta.id))
    const second = await backfillCredentialIndex(database.db, masterKey, { logger })
    expect(second).toEqual({ updated: 0, skipped: 0 })
  })
})
