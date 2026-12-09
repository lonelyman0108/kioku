import { eq, sql, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { Database, Db } from '../../db/client'
import { apiKeys } from '../../db/schema'
import { issueTestApiKey, openTestDatabase, resetDatabase, testDatabaseUrl } from '../../testing/db'
import { generateApiKey } from '../keys'
import { authenticateApiKey } from '../middleware'

describe('authenticateApiKey last_used_at stale guard 单测', () => {
  it('UPDATE 语句的 WHERE 条件携带 last_used_at 过期守卫，防止并发突发重复抢行锁', async () => {
    const generated = generateApiKey()
    let capturedWhere: SQL | undefined
    const fakeRow = {
      key: {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Test Key',
        runtimeFamily: 'generic' as const,
        prefix: generated.prefix,
        secretHash: generated.secretHash,
        envs: [],
        allowedRealms: null,
        focusRealms: null,
        canWrite: true,
        canResolveCredentials: false,
        createdAt: new Date(),
        lastUsedAt: null,
        revokedAt: null,
      },
      staleLastUsed: true,
    }

    const fakeDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [fakeRow],
          }),
        }),
      }),
      update: () => ({
        set: () => ({
          where: (cond: SQL) => {
            capturedWhere = cond
            return Promise.resolve([])
          },
        }),
      }),
    } as unknown as Db

    const principal = await authenticateApiKey(fakeDb, generated.plaintext)
    expect(principal?.keyId).toBe(fakeRow.key.id)
    expect(capturedWhere).toBeDefined()

    const compiled = new PgDialect({ casing: 'snake_case' }).sqlToQuery(capturedWhere!)
    expect(compiled.sql).toContain('"api_keys"."id" = $1')
    expect(compiled.sql).toContain('"api_keys"."last_used_at" is null')
    expect(compiled.sql).toContain('"api_keys"."last_used_at" < now() - make_interval(secs =>')
  })
})

describe.skipIf(!testDatabaseUrl)('authenticateApiKey last_used_at 并发防重与更新集成测试', () => {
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

  it('首次鉴权写入 last_used_at，5 分钟内复用不重复写库，且并发抢先刷新后 UPDATE 守卫不覆盖较新时间', async () => {
    const issued = await issueTestApiKey(database, { name: 'Burst Key' })

    // 1) 首次鉴权（last_used_at IS NULL）应写入时间戳
    const p1 = await authenticateApiKey(database.db, issued.key)
    expect(p1?.keyId).toBe(issued.id)
    const [afterFirst] = await database.db
      .select({ lastUsedAt: apiKeys.lastUsedAt })
      .from(apiKeys)
      .where(eq(apiKeys.id, issued.id))
    expect(afterFirst?.lastUsedAt).not.toBeNull()

    // 2) 紧接着再次鉴权（未满 5 分钟）不应改写 last_used_at
    await authenticateApiKey(database.db, issued.key)
    const [afterSecond] = await database.db
      .select({ lastUsedAt: apiKeys.lastUsedAt })
      .from(apiKeys)
      .where(eq(apiKeys.id, issued.id))
    expect(afterSecond?.lastUsedAt?.getTime()).toBe(afterFirst?.lastUsedAt?.getTime())

    // 3) 模拟 10 分钟静默后：SELECT 阶段读到 staleLastUsed=true，但在本请求 UPDATE 前另一并发请求已刷新为较新时间
    await database.db
      .update(apiKeys)
      .set({ lastUsedAt: sql`now() - interval '10 minutes'` })
      .where(eq(apiKeys.id, issued.id))

    const futureMarker = new Date(Date.now() + 10 * 60_000)
    const racingDb = new Proxy(database.db, {
      get(target, prop, receiver) {
        if (prop === 'update') {
          return (...args: Parameters<Db['update']>) => {
            const builder = target.update(...args)
            return new Proxy(builder, {
              get(bTarget, bProp, bReceiver) {
                if (bProp === 'set') {
                  return (...setArgs: Parameters<typeof builder.set>) => {
                    const setBuilder = bTarget.set(...setArgs)
                    return new Proxy(setBuilder, {
                      get(sTarget, sProp, sReceiver) {
                        if (sProp === 'where') {
                          return async (...whereArgs: Parameters<typeof setBuilder.where>) => {
                            // 抢先在真实 UPDATE 前写入一个较新的 last_used_at
                            await target
                              .update(apiKeys)
                              .set({ lastUsedAt: futureMarker })
                              .where(eq(apiKeys.id, issued.id))
                            return sTarget.where(...whereArgs)
                          }
                        }
                        return Reflect.get(sTarget, sProp, sReceiver)
                      },
                    })
                  }
                }
                return Reflect.get(bTarget, bProp, bReceiver)
              },
            })
          }
        }
        return Reflect.get(target, prop, receiver)
      },
    })

    const pRace = await authenticateApiKey(racingDb, issued.key)
    expect(pRace?.keyId).toBe(issued.id)
    const [afterRace] = await database.db
      .select({ lastUsedAt: apiKeys.lastUsedAt })
      .from(apiKeys)
      .where(eq(apiKeys.id, issued.id))
    // 若无 UPDATE 侧 stale guard，此处会被 now() 覆盖回退；有守卫后保留较新的 futureMarker
    expect(afterRace?.lastUsedAt?.getTime()).toBe(futureMarker.getTime())

    // 4) 10 分钟静默后 10 路并发突发鉴权全部成功且正常更新时间戳
    await database.db
      .update(apiKeys)
      .set({ lastUsedAt: sql`now() - interval '10 minutes'` })
      .where(eq(apiKeys.id, issued.id))
    const burst = await Promise.all(
      Array.from({ length: 10 }, () => authenticateApiKey(database.db, issued.key)),
    )
    expect(burst.every((p) => p?.keyId === issued.id)).toBe(true)
    const [afterBurst] = await database.db
      .select({ lastUsedAt: apiKeys.lastUsedAt })
      .from(apiKeys)
      .where(eq(apiKeys.id, issued.id))
    expect(afterBurst?.lastUsedAt).not.toBeNull()
    expect(Date.now() - afterBurst!.lastUsedAt!.getTime()).toBeLessThan(60_000)
  })
})
