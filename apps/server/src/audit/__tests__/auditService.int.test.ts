import { AuditLogListResponse } from '@kioku/contracts'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { withTx, type Database } from '../../db/client'
import { auditLogs } from '../../db/schema'
import { createLogger } from '../../http/logger'
import { cleanupExpired } from '../../jobs/cleanup'
import {
  consoleHeaders,
  createOwnerSession,
  createTestApp,
  issueTestApiKey,
  openTestDatabase,
  resetDatabase,
  testDatabaseUrl,
} from '../../testing/db'
import { AUDIT_LOG_RETENTION_DAYS, AuditService } from '../service'

const describeDb = testDatabaseUrl ? describe : describe.skip

describeDb('audit service, console endpoint, and 90-day cleanup', () => {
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

  it('recordInTx works in both withTx and raw db.transaction and drops rows/stdout on rollback', async () => {
    const lines: string[] = []
    const logger = createLogger({ level: 'info', write: (line) => lines.push(line) })
    const audit = new AuditService(database.db, logger)

    // 1. withTx 提交成功
    const emit1 = await withTx(database.db, async (tx) =>
      audit.recordInTx(tx, {
        category: 'credential',
        action: 'credential.create',
        outcome: 'ok',
        actorType: 'console',
        targetType: 'credential',
        targetId: 'cred-with-tx',
        clientIp: '127.0.0.1',
        meta: { fieldCount: 1, fieldNames: ['value'], allowedRealms: ['work'] },
      }),
    )
    emit1()

    // 2. 裸 db.transaction 提交成功（不依赖 withTx 上下文）
    const emit2 = await database.db.transaction(async (tx) =>
      audit.recordInTx(tx, {
        category: 'key',
        action: 'key.create',
        outcome: 'ok',
        actorType: 'console',
        targetType: 'api_key',
        targetId: 'kioku_abc123',
        meta: { name: 'Raw Tx Key', canWrite: true, canResolveCredentials: false },
      }),
    )
    emit2()

    // 3. 事务回滚：不落 PG、不调用 emitStdout
    await expect(
      database.db.transaction(async (tx) => {
        await audit.recordInTx(tx, {
          category: 'key',
          action: 'key.revoke',
          outcome: 'ok',
          actorType: 'console',
          targetType: 'api_key',
          targetId: 'kioku_rolledback',
        })
        throw new Error('FORCE_ROLLBACK')
      }),
    ).rejects.toThrow('FORCE_ROLLBACK')

    const rows = await database.db.select().from(auditLogs)
    expect(rows.map((r) => r.targetId).sort()).toEqual(['cred-with-tx', 'kioku_abc123'])
    expect(lines).toHaveLength(2)
    expect(lines.join('\n')).not.toContain('kioku_rolledback')
  })

  it('recordFailOpen enforces denied rate limit and fails open when DB insert errors', async () => {
    const lines: string[] = []
    const logger = createLogger({ level: 'info', write: (line) => lines.push(line) })
    const audit = new AuditService(database.db, logger)

    for (let i = 0; i < 13; i++) {
      await audit.recordFailOpen(
        {
          category: 'credential',
          action: 'credential.resolve',
          outcome: 'denied',
          actorType: 'key',
          actorKeyPrefix: 'kioku_spam01',
          targetType: 'credential',
          targetId: 'prod-db',
          meta: { reason: 'realm_forbidden' },
        },
        { rateLimitKey: 'key-1:credential.resolve' },
      )
    }

    const rows = await database.db.select().from(auditLogs)
    expect(rows).toHaveLength(10)
    expect(lines).toHaveLength(13)
    const suppressed = lines
      .map((l) => JSON.parse(l) as { meta?: { pgSuppressed?: boolean } })
      .filter((e) => e.meta?.pgSuppressed === true)
    expect(suppressed).toHaveLength(3)

    // 模拟 DB 插入失败：fail-open 不抛错且 stdout 照常输出
    const brokenDb = {
      insert: () => ({
        values: () => Promise.reject(new Error('DB_WRITE_UNAVAILABLE')),
      }),
    } as unknown as Database['db']
    const brokenAudit = new AuditService(brokenDb, logger)
    await expect(
      brokenAudit.recordFailOpen({
        category: 'credential',
        action: 'credential.reveal',
        outcome: 'ok',
        actorType: 'console',
        targetType: 'credential',
        targetId: 'prod-db',
      }),
    ).resolves.toBeUndefined()
    expect(lines.some((l) => l.includes('audit_write_failed'))).toBe(true)
    expect(lines.some((l) => l.includes('credential.reveal'))).toBe(true)
  })

  it('GET /v1/console/audit-logs enforces console auth, supports filters and cursor pagination', async () => {
    const audit = new AuditService(database.db)
    const app = createTestApp(database, { audit })
    const { cookie } = await createOwnerSession(database)
    const apiKey = await issueTestApiKey(database, { canResolveCredentials: true })

    // 匿名与 Bearer API Key 一律 401
    expect((await app.request('http://127.0.0.1/v1/console/audit-logs')).status).toBe(401)
    expect(
      (
        await app.request('http://127.0.0.1/v1/console/audit-logs', {
          headers: { authorization: `Bearer ${apiKey.key}` },
        })
      ).status,
    ).toBe(401)

    // 写入多条不同分类/结果/时间戳事件（含同一事务同时间戳测试游标稳定性）
    await database.db.transaction(async (tx) => {
      await audit.recordInTx(tx, [
        {
          category: 'credential',
          action: 'credential.resolve',
          outcome: 'ok',
          actorType: 'key',
          actorKeyPrefix: apiKey.prefix,
          actorName: 'CLI',
          actorRuntime: 'claudecode',
          targetType: 'credential',
          targetId: 'prod-db',
          clientIp: '127.0.0.1',
          meta: { fields: ['password'], purpose: 'migrate' },
        },
        {
          category: 'credential',
          action: 'credential.resolve',
          outcome: 'denied',
          actorType: 'key',
          actorKeyPrefix: apiKey.prefix,
          targetType: 'credential',
          targetId: 'prod-db',
          meta: { reason: 'realm_forbidden' },
        },
        {
          category: 'auth',
          action: 'auth.login',
          outcome: 'ok',
          actorType: 'console',
          targetType: 'session',
          targetId: '00000000-0000-0000-0000-000000000001',
        },
        {
          category: 'key',
          action: 'key.rotate',
          outcome: 'ok',
          actorType: 'console',
          targetType: 'api_key',
          targetId: 'kioku_new001',
        },
        {
          category: 'data',
          action: 'transfer.export',
          outcome: 'ok',
          actorType: 'console',
          targetType: 'transfer',
          targetId: 'export',
        },
        {
          category: 'config',
          action: 'settings.models_update',
          outcome: 'ok',
          actorType: 'console',
          targetType: 'settings',
          targetId: 'models',
        },
      ])
    })

    // 逗号多值 category 筛选（对应前端「认证与密钥」与「数据与配置」）
    const authKeyRes = await app.request(
      'http://127.0.0.1/v1/console/audit-logs?category=auth,key&limit=',
      { headers: consoleHeaders(cookie) },
    )
    expect(authKeyRes.status).toBe(200)
    expect(authKeyRes.headers.get('cache-control')).toBe('no-store')
    const authKeyBody = AuditLogListResponse.parse(await authKeyRes.json())
    expect(authKeyBody.retentionDays).toBe(AUDIT_LOG_RETENTION_DAYS)
    expect(authKeyBody.items.map((i) => i.action).sort()).toEqual(['auth.login', 'key.rotate'])

    // nonOkOnly=true 仅返回拒绝/异常
    const nonOkRes = await app.request('http://127.0.0.1/v1/console/audit-logs?nonOkOnly=true', {
      headers: consoleHeaders(cookie),
    })
    const nonOkBody = AuditLogListResponse.parse(await nonOkRes.json())
    expect(nonOkBody.items).toHaveLength(1)
    expect(nonOkBody.items[0]).toMatchObject({ action: 'credential.resolve', outcome: 'denied' })

    // 单凭据筛选（targetType=credential&targetId=prod-db）
    const credRes = await app.request(
      'http://127.0.0.1/v1/console/audit-logs?targetType=credential&targetId=prod-db',
      { headers: consoleHeaders(cookie) },
    )
    const credBody = AuditLogListResponse.parse(await credRes.json())
    expect(credBody.items).toHaveLength(2)

    // 逗号多值 action 筛选与 actorType 筛选（支撑凭据全局记录按动作分组与按操作主体过滤）
    const multiActionRes = await app.request(
      'http://127.0.0.1/v1/console/audit-logs?action=credential.resolve,settings.models_update',
      { headers: consoleHeaders(cookie) },
    )
    expect(multiActionRes.status).toBe(200)
    const multiActionBody = AuditLogListResponse.parse(await multiActionRes.json())
    expect(multiActionBody.items).toHaveLength(3)

    const consoleOnlyRes = await app.request(
      'http://127.0.0.1/v1/console/audit-logs?category=auth,key,data,config&actorType=console',
      { headers: consoleHeaders(cookie) },
    )
    expect(consoleOnlyRes.status).toBe(200)
    const consoleOnlyBody = AuditLogListResponse.parse(await consoleOnlyRes.json())
    expect(consoleOnlyBody.items.map((i) => i.action).sort()).toEqual([
      'auth.login',
      'key.rotate',
      'settings.models_update',
      'transfer.export',
    ])
    expect(consoleOnlyBody.items.every((i) => i.category !== 'credential')).toBe(true)

    const credConsoleRes = await app.request(
      'http://127.0.0.1/v1/console/audit-logs?category=credential&actorType=console',
      { headers: consoleHeaders(cookie) },
    )
    expect(credConsoleRes.status).toBe(200)
    expect(AuditLogListResponse.parse(await credConsoleRes.json()).items).toHaveLength(0)

    // 空逗号 action 与重复 action 归一化；actorType=key + actorKeyPrefix 组合查询；非法格式返回 400
    const emptyCsvRes = await app.request('http://127.0.0.1/v1/console/audit-logs?action=,,,', {
      headers: consoleHeaders(cookie),
    })
    expect(emptyCsvRes.status).toBe(200)
    expect(AuditLogListResponse.parse(await emptyCsvRes.json()).items).toHaveLength(6)

    const keyPrefixRes = await app.request(
      `http://127.0.0.1/v1/console/audit-logs?actorType=key&actorKeyPrefix=${encodeURIComponent(apiKey.prefix)}&action=credential.resolve,credential.resolve`,
      { headers: consoleHeaders(cookie) },
    )
    expect(keyPrefixRes.status).toBe(200)
    expect(AuditLogListResponse.parse(await keyPrefixRes.json()).items).toHaveLength(2)

    const badActionRes = await app.request(
      'http://127.0.0.1/v1/console/audit-logs?action=not_a_valid_action',
      { headers: consoleHeaders(cookie) },
    )
    expect(badActionRes.status).toBe(400)

    const badActorTypeRes = await app.request(
      'http://127.0.0.1/v1/console/audit-logs?actorType=invalid',
      { headers: consoleHeaders(cookie) },
    )
    expect(badActorTypeRes.status).toBe(400)

    // 同时间戳游标分页：逐页每页 2 条遍历全部 6 条，严禁重复或漏行
    const collectedIds: number[] = []
    let cursor: string | null = null
    for (let page = 0; page < 5; page++) {
      const qs = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : '?limit=2'
      const res = await app.request(`http://127.0.0.1/v1/console/audit-logs${qs}`, {
        headers: consoleHeaders(cookie),
      })
      expect(res.status).toBe(200)
      const body = AuditLogListResponse.parse(await res.json())
      collectedIds.push(...body.items.map((i) => i.id))
      cursor = body.nextCursor
      if (!cursor) break
    }
    expect(collectedIds).toHaveLength(6)
    expect(new Set(collectedIds).size).toBe(6)

    // 非法游标与超安全整数范围游标均返回 400（不触发 PG 22003 500）
    const badCursorRes = await app.request(
      'http://127.0.0.1/v1/console/audit-logs?cursor=not-a-valid-cursor',
      { headers: consoleHeaders(cookie) },
    )
    expect(badCursorRes.status).toBe(400)

    const overflowCursor = Buffer.from(
      JSON.stringify(['1797000000000000', '9999999999999999999']),
    ).toString('base64url')
    const overflowCursorRes = await app.request(
      `http://127.0.0.1/v1/console/audit-logs?cursor=${overflowCursor}`,
      { headers: consoleHeaders(cookie) },
    )
    expect(overflowCursorRes.status).toBe(400)
  })

  it('cleanupExpired purges audit_logs older than 90 days and preserves recent rows', async () => {
    const [oldRow] = await database.db
      .insert(auditLogs)
      .values({
        category: 'auth',
        action: 'auth.login',
        outcome: 'ok',
        actorType: 'console',
        createdAt: sql`now() - interval '91 days'`,
      })
      .returning({ id: auditLogs.id })

    const [recentRow] = await database.db
      .insert(auditLogs)
      .values({
        category: 'auth',
        action: 'auth.login',
        outcome: 'ok',
        actorType: 'console',
        createdAt: sql`now() - interval '89 days'`,
      })
      .returning({ id: auditLogs.id })

    const counts = await cleanupExpired(database.db)
    expect(counts.auditLogs).toBe(1)

    const remaining = await database.db
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(eq(auditLogs.id, recentRow!.id))
    expect(remaining).toHaveLength(1)

    const gone = await database.db
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(eq(auditLogs.id, oldRow!.id))
    expect(gone).toHaveLength(0)
  })
})
