import { BootResponse, ErrorResponse, WhoAmIResponse, type RuntimeFamily } from '@kioku/contracts'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'

import { createApp } from '../../app'
import { generateApiKey } from '../../auth/keys'
import type { Db } from '../../db/client'
import { accounts, apiKeys, dreamSuggestions, entries, settings } from '../../db/schema'
import type { KeyPrincipal } from '../../http/env'
import { BootQuery } from '../recall'
import { buildPendingDreamCountCondition } from '../whoami'

const dialect = new PgDialect({ casing: 'snake_case' })

function makePrincipal(overrides: Partial<KeyPrincipal> = {}): KeyPrincipal {
  return {
    kind: 'key',
    keyId: overrides.keyId ?? '00000000-0000-4000-8000-000000000099',
    name: overrides.name ?? 'Hob Assistant',
    prefix: overrides.prefix ?? 'kk_hob001',
    runtimeFamily: overrides.runtimeFamily ?? 'hob',
    envs: overrides.envs ?? ['mac'],
    allowedRealms: overrides.allowedRealms !== undefined ? overrides.allowedRealms : null,
    focusRealms: overrides.focusRealms !== undefined ? overrides.focusRealms : null,
    canWrite: overrides.canWrite ?? true,
    canResolveCredentials: overrides.canResolveCredentials ?? false,
    canRevealCredentials: overrides.canRevealCredentials ?? false,
  }
}

interface MockPinnedEntryRow {
  shortId: string
  title: string
  summary: string | null
  kind: 'entry'
  content: string
  disclosure: string | null
  isPinned: boolean
  bootMode: 'full' | 'index' | 'none'
  envs: string[]
  realms: string[]
  projects: string[]
  runtimes: string[]
  lastChangeSummary: string | null
  version: number
  createdAt: Date
  updatedAt: Date
}

interface MockEpisodeRow {
  shortId: string
  title: string
  content: string
  createdAt: Date
}

function createBootWhoamiMockDb(options: {
  keyRow: {
    id: string
    name: string
    prefix: string
    secretHash: string
    runtimeFamily: RuntimeFamily
    envs: string[]
    allowedRealms: string[] | null
    focusRealms: string[] | null
    canWrite: boolean
    canResolveCredentials: boolean
  }
  pinnedRows?: MockPinnedEntryRow[]
  episodeRows?: MockEpisodeRow[]
  pendingDreamCount?: number
  onEpisodeLimit?: (limit: number) => void
  onDreamCondition?: (condition: unknown) => void
}): Db {
  const db = {
    select: (projection?: Record<string, unknown>) => ({
      from: (table: unknown) => {
        if (table === accounts) {
          return {
            limit: async () => [{ displayName: 'Owner' }],
          }
        }
        if (table === settings) {
          return {
            where: () => ({
              limit: async () => [{ value: 'en' }],
            }),
          }
        }
        if (table === apiKeys) {
          return {
            where: () => ({
              limit: async () => [{ key: options.keyRow, staleLastUsed: false }],
            }),
          }
        }
        if (table === dreamSuggestions) {
          return {
            where: async (cond: unknown) => {
              options.onDreamCondition?.(cond)
              return [{ count: options.pendingDreamCount ?? 0 }]
            },
          }
        }
        if (table === entries) {
          const isPinnedQuery = Boolean(projection && 'bootMode' in projection)
          return {
            where: () => ({
              orderBy: () => {
                if (isPinnedQuery) {
                  return Promise.resolve(options.pinnedRows ?? [])
                }
                return {
                  limit: async (limit: number) => {
                    options.onEpisodeLimit?.(limit)
                    return (options.episodeRows ?? []).slice(0, limit)
                  },
                }
              },
            }),
          }
        }
        throw new Error('unexpected table in mock db')
      },
    }),
  }
  return db as unknown as Db
}

describe('GET /v1/boot 预算与摘要上限参数校验及透传', () => {
  it('BootQuery 接受合法边界值并拒绝越界、小数或空串', () => {
    expect(BootQuery.parse({})).toEqual({})
    expect(BootQuery.parse({ budget: '1000', episodeLimit: '0' })).toEqual({
      budget: 1000,
      episodeLimit: 0,
    })
    expect(BootQuery.parse({ budget: '20000', episodeLimit: '10' })).toEqual({
      budget: 20000,
      episodeLimit: 10,
    })

    expect(BootQuery.parse({ budget: 1000, episodeLimit: 0 })).toEqual({
      budget: 1000,
      episodeLimit: 0,
    })

    for (const invalid of [
      { budget: '999' },
      { budget: '20001' },
      { budget: '1500.5' },
      { budget: '1000.0' },
      { budget: '1e3' },
      { budget: '0x3e8' },
      { budget: '-0' },
      { budget: 'abc' },
      { budget: '' },
      { budget: null },
      { budget: false },
      { budget: true },
      { episodeLimit: '-1' },
      { episodeLimit: '-0' },
      { episodeLimit: '11' },
      { episodeLimit: '2.5' },
      { episodeLimit: '1e0' },
      { episodeLimit: '0x1' },
      { episodeLimit: '1.0' },
      { episodeLimit: 'abc' },
      { episodeLimit: '' },
      { episodeLimit: '   ' },
      { episodeLimit: null },
      { episodeLimit: false },
      { episodeLimit: true },
    ]) {
      expect(BootQuery.safeParse(invalid).success, JSON.stringify(invalid)).toBe(false)
    }
  })

  it('GET /v1/openapi.json 中 /v1/boot 的 budget 与 episodeLimit 均为干净的 integer 契约', async () => {
    const app = createApp({ db: {} as Db, cookieSecure: false, masterKey: null, jobs: null })
    const res = await app.request('/v1/openapi.json')
    expect(res.status).toBe(200)
    const doc = (await res.json()) as {
      paths?: Record<
        string,
        {
          get?: {
            parameters?: {
              name: string
              in: string
              schema?: { type?: unknown; minimum?: number; maximum?: number }
            }[]
          }
        }
      >
    }
    const params = doc.paths?.['/v1/boot']?.get?.parameters ?? []
    const budgetParam = params.find((p) => p.name === 'budget' && p.in === 'query')
    const episodeLimitParam = params.find((p) => p.name === 'episodeLimit' && p.in === 'query')

    expect(budgetParam?.schema).toMatchObject({ type: 'integer', minimum: 1000, maximum: 20000 })
    expect(episodeLimitParam?.schema).toMatchObject({ type: 'integer', minimum: 0, maximum: 10 })
    expect(JSON.stringify(budgetParam?.schema)).not.toContain('null')
    expect(JSON.stringify(episodeLimitParam?.schema)).not.toContain('null')
  })

  it('GET /v1/boot 按 budget 与 episodeLimit 裁剪展开并保持缺省 7000 / 3 行为', async () => {
    const generated = generateApiKey()
    const now = new Date('2026-10-12T00:00:00.000Z')
    const pinnedRows: MockPinnedEntryRow[] = [
      {
        shortId: 'm-234aaa',
        title: '项目规则甲',
        summary: '第一条项目级常驻规则。',
        kind: 'entry',
        content: '规'.repeat(650),
        disclosure: null,
        isPinned: true,
        bootMode: 'full',
        envs: [],
        realms: [],
        projects: ['hob'],
        runtimes: [],
        lastChangeSummary: null,
        version: 1,
        createdAt: new Date('2026-10-01T00:00:00.000Z'),
        updatedAt: now,
      },
      {
        shortId: 'm-234bbb',
        title: '项目规则乙',
        summary: '第二条项目级常驻规则。',
        kind: 'entry',
        content: '约'.repeat(650),
        disclosure: null,
        isPinned: true,
        bootMode: 'full',
        envs: [],
        realms: [],
        projects: ['hob'],
        runtimes: [],
        lastChangeSummary: null,
        version: 1,
        createdAt: new Date('2026-10-02T00:00:00.000Z'),
        updatedAt: now,
      },
    ]
    const episodeRows: MockEpisodeRow[] = Array.from({ length: 6 }, (_, idx) => ({
      shortId: `m-234ep${idx + 2}`,
      title: `会话 ${idx + 1}`,
      content: `摘要内容 ${idx + 1}`,
      createdAt: now,
    }))
    const recordedEpisodeLimits: number[] = []

    const db = createBootWhoamiMockDb({
      keyRow: {
        id: '00000000-0000-4000-8000-000000000099',
        name: 'Hob Key',
        prefix: generated.prefix,
        secretHash: generated.secretHash,
        runtimeFamily: 'hob',
        envs: ['mac'],
        allowedRealms: null,
        focusRealms: null,
        canWrite: true,
        canResolveCredentials: false,
      },
      pinnedRows,
      episodeRows,
      onEpisodeLimit: (limit) => recordedEpisodeLimits.push(limit),
    })

    const app = createApp({ db, cookieSecure: false, masterKey: null, jobs: null })
    const headers = { authorization: `Bearer ${generated.plaintext}` }

    // 1. 缺省保持 7,000 预算与 3 条摘要
    const defaultRes = await app.request('/v1/boot?project=hob', { headers })
    expect(defaultRes.status).toBe(200)
    const defaultBody = BootResponse.parse(await defaultRes.json())
    expect(defaultBody.entries.map((e) => e.shortId)).toEqual(['m-234aaa', 'm-234bbb'])
    expect(defaultBody.episodes).toHaveLength(3)
    expect(recordedEpisodeLimits).toEqual([3])

    // 2. 指定 budget=1000 与 episodeLimit=0：第二条因预算降级，且完全跳过摘要查询
    const tightRes = await app.request('/v1/boot?project=hob&budget=1000&episodeLimit=0', {
      headers,
    })
    expect(tightRes.status).toBe(200)
    const tightBody = BootResponse.parse(await tightRes.json())
    expect(tightBody.entries.map((e) => e.shortId)).toEqual(['m-234aaa'])
    expect(tightBody.omitted).toEqual(['m-234bbb'])
    expect(tightBody.omittedItems?.[0]?.reason).toBe('budget')
    expect(tightBody.episodes).toEqual([])
    expect(recordedEpisodeLimits).toEqual([3])

    // 3. 指定 episodeLimit=5 透传查询上限
    const moreEpRes = await app.request('/v1/boot?project=hob&episodeLimit=5', { headers })
    expect(moreEpRes.status).toBe(200)
    const moreEpBody = BootResponse.parse(await moreEpRes.json())
    expect(moreEpBody.episodes).toHaveLength(5)
    expect(recordedEpisodeLimits).toEqual([3, 5])

    // 4. 非法参数统一返回 400
    for (const qs of [
      'budget=999',
      'budget=20001',
      'budget=1e3',
      'budget=0x3e8',
      'budget=1000.0',
      'episodeLimit=-1',
      'episodeLimit=-0',
      'episodeLimit=11',
      'episodeLimit=',
    ]) {
      const badRes = await app.request(`/v1/boot?${qs}`, { headers })
      expect(badRes.status, qs).toBe(400)
      expect(ErrorResponse.parse(await badRes.json()).error.length).toBeGreaterThan(0)
    }
  })
})

describe('GET /v1/whoami 返回 pendingDreamCount 与场域安全边界 SQL', () => {
  it('buildPendingDreamCountCondition 在不限场域与受限场域下生成严格符合安全边界的条件', () => {
    const unrestricted = dialect.sqlToQuery(
      buildPendingDreamCountCondition(makePrincipal({ allowedRealms: null })),
    )
    expect(unrestricted.sql).toContain('"dream_suggestions"."status" = $1')
    expect(unrestricted.sql).toContain('cardinality("dream_suggestions"."entry_ids") > 0')
    expect(unrestricted.sql).toContain('unnest("dream_suggestions"."entry_ids") as eid(entry_id)')
    expect(unrestricted.sql).toContain('from "entries"')
    expect(unrestricted.sql).toContain('"entries"."deleted_at" is null')
    expect(unrestricted.sql).toContain('"entries"."valid_to" is null')
    expect(unrestricted.sql).not.toContain('"dream_suggestions"."proposed_realms"')
    expect(unrestricted.params).toEqual(['pending'])

    const workOnly = dialect.sqlToQuery(
      buildPendingDreamCountCondition(makePrincipal({ allowedRealms: ['work'] })),
    )
    expect(workOnly.sql).toContain('"dream_suggestions"."status" = $1')
    expect(workOnly.sql).toContain('cardinality("dream_suggestions"."entry_ids") > 0')
    expect(workOnly.sql).toContain('unnest("dream_suggestions"."entry_ids") as eid(entry_id)')
    expect(workOnly.sql).toContain('from "entries"')
    expect(workOnly.sql).toContain('"entries"."deleted_at" is null')
    expect(workOnly.sql).toContain('"entries"."valid_to" is null')
    expect(workOnly.sql).toContain('"entries"."realms" &&')
    expect(workOnly.sql).toContain('"dream_suggestions"."proposed_realms" <@')
    expect(workOnly.sql).not.toContain('"dream_suggestions"."proposed_realms" &&')
    expect(workOnly.params).toEqual(['pending', 'work', 'work'])

    const universalOnly = dialect.sqlToQuery(
      buildPendingDreamCountCondition(makePrincipal({ allowedRealms: [] })),
    )
    expect(universalOnly.sql).toContain('cardinality("entries"."realms") = 0')
    expect(universalOnly.sql).toContain(
      'coalesce(cardinality("dream_suggestions"."proposed_realms"), 0) = 0',
    )
    expect(universalOnly.params).toEqual(['pending'])
  })

  it('GET /v1/whoami 为 hob 密钥返回 runtimeFamily 与 pendingDreamCount', async () => {
    const generated = generateApiKey()
    let capturedSql = ''
    const db = createBootWhoamiMockDb({
      keyRow: {
        id: '00000000-0000-4000-8000-000000000099',
        name: 'Hob Work',
        prefix: generated.prefix,
        secretHash: generated.secretHash,
        runtimeFamily: 'hob',
        envs: ['mac'],
        allowedRealms: ['work'],
        focusRealms: ['work'],
        canWrite: true,
        canResolveCredentials: false,
      },
      pendingDreamCount: 4,
      onDreamCondition: (cond) => {
        capturedSql = dialect.sqlToQuery(cond as Parameters<typeof dialect.sqlToQuery>[0]).sql
      },
    })

    const app = createApp({ db, cookieSecure: false, masterKey: null, jobs: null })
    const res = await app.request('/v1/whoami', {
      headers: { authorization: `Bearer ${generated.plaintext}` },
    })
    expect(res.status).toBe(200)
    const body = WhoAmIResponse.parse(await res.json())
    expect(body.key.runtimeFamily).toBe('hob')
    expect(body.client.runtimeFamily).toBe('hob')
    expect(body.pendingDreamCount).toBe(4)
    expect(capturedSql).toContain('unnest("dream_suggestions"."entry_ids")')
    expect(capturedSql).toContain('"entries"."deleted_at" is null')
  })
})
