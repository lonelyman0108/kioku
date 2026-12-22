import { SingleCrossCheckResponse } from '@kioku/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Db } from '../../db/client'
import { dreamSuggestions, entries, entryEmbeddings, entryLinks } from '../../db/schema'

const { mockLoadResolvedModel, mockLoadResolvedChatSlots, mockChatComplete, mockDatabaseNow } =
  vi.hoisted(() => ({
    mockLoadResolvedModel: vi.fn(),
    mockLoadResolvedChatSlots: vi.fn(),
    mockChatComplete: vi.fn(),
    mockDatabaseNow: vi.fn(),
  }))

vi.mock('../../models/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../models/store')>()
  return {
    ...actual,
    loadResolvedModelForSlot: mockLoadResolvedModel,
    loadResolvedChatSlots: (...args: unknown[]) => mockLoadResolvedChatSlots(...args),
  }
})

vi.mock('../../models/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../models/client')>()
  return {
    ...actual,
    chatComplete: mockChatComplete,
  }
})

vi.mock('../../db/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../db/client')>()
  return {
    ...actual,
    databaseNow: mockDatabaseNow,
  }
})

import {
  canReconcileTarget,
  reconcileActionDiscriminator,
  runCrossMemoryFunnel,
  runSingleCrossCheck,
  selectReconcileSeeds,
} from '../crossMemory'
import { packStandardDreamPromptItems, suggestionFingerprint, toPromptItem } from '../dream'
import {
  buildDreamMessages,
  buildReconcileLocateMessages,
  buildReconcilePatchMessages,
  evaluateDreamResponse,
  parseReconcileLocateResponse,
  parseReconcilePatchResponse,
  type ReconcileCandidateItem,
  type ReconcileSourceItem,
} from '../dreamPrompt'

type EntryRow = typeof entries.$inferSelect
type SuggestionInsertRow = typeof dreamSuggestions.$inferInsert

function makeEntryRow(overrides: Partial<EntryRow> & Pick<EntryRow, 'id' | 'shortId'>): EntryRow {
  const now = new Date('2026-11-27T00:00:00.000Z')
  return {
    kind: 'entry',
    title: '测试记忆',
    summary: '简短概要',
    content: '常规记忆正文内容。',
    disclosure: null,
    isPinned: false,
    bootMode: 'none',
    envs: [],
    realms: ['work'],
    projects: ['kioku'],
    runtimes: [],
    topics: ['network'],
    searchTags: '',
    validTo: null,
    verifiedAt: null,
    lastChangeSummary: null,
    version: 1,
    dreamCheckedVersion: 0,
    recallInjectedCount: 0,
    recallUsedCount: 0,
    lastRecalledAt: null,
    deviceKey: null,
    projectSlug: null,
    sessionId: null,
    episodeTurnHashes: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    fts: null,
    ...overrides,
  }
}

interface FakeFunnelDbOptions {
  allEntries: EntryRow[]
  links?: { sourceEntryId: string; targetShortId: string }[]
  vectorPairs?: { entry_a: string; entry_b: string; sim: number }[]
  reconcileVectorPairs?: { entry_a: string; entry_b: string; sim: number }[]
  embeddingRows?: { entryId: string; model: string; embedding: number[] }[]
  ftsResultIds?: string[]
  existingSuggestions?: {
    id?: string
    status?: 'pending' | 'applied' | 'rejected'
    fingerprint: string
    kind: string
    entryIds: string[]
    entryVersions: number[]
  }[]
  singleTarget?: EntryRow
}

function sqlChunksToText(query: unknown): string {
  if (typeof query === 'string') return query
  if (!query || typeof query !== 'object') return ''
  const rec = query as { value?: unknown; queryChunks?: unknown[] }
  if (Array.isArray(rec.value)) return rec.value.map(String).join('')
  if (Array.isArray(rec.queryChunks)) return rec.queryChunks.map(sqlChunksToText).join('')
  return ''
}

function makeFakeFunnelDb(options: FakeFunnelDbOptions): {
  db: Db
  insertedSuggestions: SuggestionInsertRow[]
} {
  const insertedSuggestions: SuggestionInsertRow[] = []
  const storedPending: (typeof dreamSuggestions.$inferSelect)[] = []
  let nextInsertSeq = 1
  const linkRows = options.links ?? []
  const existingRows = (options.existingSuggestions ?? []).map((row, idx) => ({
    id: row.id ?? `90000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
    status: row.status ?? ('pending' as const),
    fingerprint: row.fingerprint,
    kind: row.kind,
    entryIds: row.entryIds,
    entryVersions: row.entryVersions,
  }))
  const vectorRows = options.vectorPairs ?? []
  const reconcileVectorRows = options.reconcileVectorPairs ?? vectorRows
  const ftsResultIds = options.ftsResultIds ?? []

  for (const row of existingRows) {
    if (row.status === 'pending') {
      storedPending.push({
        id: row.id,
        kind: row.kind as typeof dreamSuggestions.$inferSelect.kind,
        entryIds: row.entryIds,
        entryVersions: row.entryVersions,
        keepId: null,
        proposedTitle: null,
        proposedSummary: null,
        proposedContent: '待确认历史建议内容',
        proposedDisclosure: null,
        proposedChangeSummary: null,
        archivedNotes: null,
        proposedTopics: null,
        proposedEnvs: null,
        proposedRealms: null,
        proposedProjects: null,
        proposedRuntimes: null,
        proposedLinks: null,
        proposedBootMode: null,
        proposedPatch: null,
        secretWarnings: null,
        priority: 0,
        reason: '已有待确认建议',
        fingerprint: row.fingerprint,
        status: 'pending',
        createdAt: new Date('2026-11-27T01:30:00.000Z'),
        decidedAt: null,
      })
    }
  }

  let singleTargetLoaded = false

  const select = (projection?: Record<string, unknown>) => ({
    from: (table: unknown) => {
      if (table === entries) {
        if (options.singleTarget && !singleTargetLoaded && !projection) {
          singleTargetLoaded = true
          return {
            where: () => ({
              limit: () => Promise.resolve([options.singleTarget!]),
            }),
          }
        }
        if (projection && 'version' in projection && 'deletedAt' in projection) {
          return {
            where: () => ({
              orderBy: () => ({
                for: () =>
                  Promise.resolve(
                    options.allEntries.map((e) => ({
                      id: e.id,
                      shortId: e.shortId,
                      kind: e.kind,
                      version: e.version,
                      dreamCheckedVersion: e.dreamCheckedVersion,
                      deletedAt: e.deletedAt,
                      validTo: e.validTo,
                    })),
                  ),
              }),
            }),
          }
        }
        if (projection && 'deletedAt' in projection && !('content' in projection)) {
          return {
            where: () =>
              Promise.resolve(
                options.allEntries.map((e) => ({
                  shortId: e.shortId,
                  title: e.title,
                  deletedAt: e.deletedAt,
                })),
              ),
          }
        }
        return {
          where: () => {
            const listPromise = Promise.resolve(options.allEntries)
            return Object.assign(listPromise, {
              orderBy: () => Promise.resolve(options.allEntries),
            })
          },
        }
      }
      if (table === entryLinks) {
        return {
          where: () => Promise.resolve(linkRows),
          innerJoin: () => ({
            where: () => Promise.resolve([]),
          }),
        }
      }
      if (table === entryEmbeddings) {
        return {
          where: () => Promise.resolve(options.embeddingRows ?? []),
        }
      }
      if (table === dreamSuggestions) {
        if (projection && 'fingerprint' in projection && 'kind' in projection) {
          return Object.assign(Promise.resolve(existingRows), {
            where: () => Promise.resolve(existingRows),
          })
        }
        if (projection && 'fingerprint' in projection && 'entryVersions' in projection) {
          const empty = Promise.resolve([])
          return {
            where: () =>
              Object.assign(empty, {
                orderBy: () => ({
                  for: () => Promise.resolve([]),
                }),
              }),
          }
        }
        if (projection && 'id' in projection && !('kind' in projection)) {
          return {
            where: () => ({
              limit: () => Promise.resolve([]),
              orderBy: () => ({
                for: () => Promise.resolve([]),
              }),
            }),
          }
        }
        return {
          where: () => ({
            for: () => ({
              limit: () => Promise.resolve([]),
            }),
            orderBy: () => ({
              for: () => Promise.resolve([]),
              limit: () => Promise.resolve(storedPending),
            }),
          }),
        }
      }
      return Promise.resolve([])
    },
  })

  const update = () => ({
    set: () => ({
      where: () => Promise.resolve([]),
    }),
  })

  const insert = (table: unknown) => ({
    values: (val: SuggestionInsertRow) => ({
      onConflictDoNothing: () => ({
        returning: () => {
          if (table === dreamSuggestions) {
            insertedSuggestions.push(val)
            const id = `00000000-0000-4000-8000-${String(nextInsertSeq++).padStart(12, '0')}`
            const now = new Date('2026-11-27T02:00:00.000Z')
            storedPending.push({
              id,
              kind: val.kind,
              entryIds: val.entryIds,
              entryVersions: val.entryVersions,
              keepId: val.keepId ?? null,
              proposedTitle: val.proposedTitle ?? null,
              proposedSummary: val.proposedSummary ?? null,
              proposedContent: val.proposedContent ?? null,
              proposedDisclosure: val.proposedDisclosure ?? null,
              proposedChangeSummary: val.proposedChangeSummary ?? null,
              archivedNotes: val.archivedNotes ?? null,
              proposedTopics: val.proposedTopics ?? null,
              proposedEnvs: val.proposedEnvs ?? null,
              proposedRealms: val.proposedRealms ?? null,
              proposedProjects: val.proposedProjects ?? null,
              proposedRuntimes: val.proposedRuntimes ?? null,
              proposedLinks: val.proposedLinks ?? null,
              proposedBootMode: val.proposedBootMode ?? null,
              proposedPatch: val.proposedPatch ?? null,
              secretWarnings: val.secretWarnings ?? null,
              priority: val.priority ?? 0,
              reason: val.reason,
              fingerprint: val.fingerprint,
              status: val.status ?? 'pending',
              createdAt: now,
              decidedAt: null,
            })
            return Promise.resolve([{ id }])
          }
          return Promise.resolve([])
        },
      }),
    }),
  })

  const execute = (query: unknown) => {
    const text = sqlChunksToText(query).toLowerCase()
    if (text.includes('micros')) {
      return Promise.resolve([
        { micros: String(BigInt(Date.parse('2026-11-27T02:00:00.000Z')) * 1000n) },
      ])
    }
    if (text.includes('row_number() over')) {
      return Promise.resolve(reconcileVectorRows)
    }
    if (text.includes('entry_embeddings')) {
      return Promise.resolve(vectorRows.filter((r) => r.sim >= 0.7))
    }
    if (text.includes('tsvector_to_array')) {
      return Promise.resolve([{ terms: ftsResultIds.length ? ['代理', '端口'] : [] }])
    }
    if (text.includes('ts_rank_cd')) {
      return Promise.resolve(
        ftsResultIds.map((id, idx) => ({ id, rank: Math.max(0.1, 1 - idx * 0.1) })),
      )
    }
    return Promise.resolve([])
  }

  const dbObj = {
    select,
    insert,
    update,
    execute,
    transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(dbObj),
  }

  return {
    db: dbObj as unknown as Db,
    insertedSuggestions,
  }
}

describe('提示词语义时间对齐与 standard 更新防线', () => {
  it('formatItem 优先输出 verifiedAt 核实日期，缺省时回退 updatedAt 更新日期', () => {
    const verifiedRow = makeEntryRow({
      id: '10000000-0000-4000-8000-000000000001',
      shortId: 'm-234ver',
      title: '已核实记忆',
      verifiedAt: new Date('2026-09-15T10:00:00.000Z'),
      updatedAt: new Date('2026-11-20T10:00:00.000Z'),
    })
    const fallbackRow = makeEntryRow({
      id: '10000000-0000-4000-8000-000000000002',
      shortId: 'm-234upd',
      title: '未核实记忆',
      verifiedAt: null,
      updatedAt: new Date('2026-11-20T10:00:00.000Z'),
    })

    const itemA = toPromptItem(verifiedRow, 1_500, ['m-234upd'])
    const itemB = toPromptItem(fallbackRow)
    expect(itemA.verifiedAt).toBe('2026-09-15T10:00:00.000Z')
    expect(itemA.outboundShortIds).toEqual(['m-234upd'])
    expect(itemB.verifiedAt).toBeNull()
    expect(itemB.outboundShortIds).toBeUndefined()

    const msgs = buildDreamMessages([itemA], [itemB])
    expect(msgs[0]?.content).toContain('必须填 source_short_id')
    expect(msgs[1]?.content).toContain('[m-234ver] (entry, 9字) 已核实记忆 | 核实于 2026-09-15')
    expect(msgs[1]?.content).toContain('已有出链：m-234upd')
    expect(msgs[1]?.content).toContain('[m-234upd] (entry, 9字) 未核实记忆 | 更新于 2026-11-20')
  })

  it('packStandardDreamPromptItems 透传既有出链以提前过滤重复 link_entries', () => {
    const rowA = makeEntryRow({
      id: '10000000-0000-4000-8000-000000000011',
      shortId: 'm-234aa1',
      title: '服务架构',
    })
    const rowB = makeEntryRow({
      id: '10000000-0000-4000-8000-000000000012',
      shortId: 'm-234bb2',
      title: '部署手册',
    })
    const rowC = makeEntryRow({
      id: '10000000-0000-4000-8000-000000000013',
      shortId: 'm-234cc3',
      title: '排错清单',
    })

    const packed = packStandardDreamPromptItems([rowA], [rowB, rowC], {
      outboundByEntryId: new Map([[rowA.id, [rowB.shortId]]]),
    })
    const catalog = new Map(
      [...packed.promptChanged, ...packed.promptNeighbors].map((item) => [item.shortId, item]),
    )

    const evaluated = evaluateDreamResponse(
      JSON.stringify({
        suggestions: [
          {
            kind: 'link_entries',
            target_short_ids: [rowA.shortId],
            links: [
              { target_short_id: rowB.shortId, relation: '已存在应过滤' },
              { target_short_id: rowC.shortId, relation: '排错对照' },
            ],
            reason: '补充上下游关联',
          },
        ],
      }),
      catalog,
    )
    expect(evaluated.status).toBe('ok')
    if (evaluated.status === 'ok') {
      expect(evaluated.proposals).toHaveLength(1)
      expect(evaluated.proposals[0]?.proposedLinks?.map((l) => l.targetShortId)).toEqual([
        rowC.shortId,
      ])
    }
  })

  it('evaluateDreamResponse 拦截丢失双链的 update 与无合法场域来源的跨邻居 update', () => {
    const workChanged = toPromptItem(
      makeEntryRow({
        id: '10000000-0000-4000-8000-000000000021',
        shortId: 'm-234wk1',
        realms: ['work'],
        content: '公司代理端口已改为 7891。',
      }),
    )
    const globalNeighbor = toPromptItem(
      makeEntryRow({
        id: '10000000-0000-4000-8000-000000000022',
        shortId: 'm-234gb2',
        realms: [],
        content: '通用网络手册，参考 [[m-234ref]] 与 {{cred:net-token}}，端口 7890。',
      }),
    )
    const workNeighbor = toPromptItem(
      makeEntryRow({
        id: '10000000-0000-4000-8000-000000000023',
        shortId: 'm-234wk3',
        realms: ['work'],
        content: '公司调试说明，参考 [[m-234ref]]，端口 7890。',
      }),
    )

    const catalog = new Map([
      [workChanged.shortId, workChanged],
      [globalNeighbor.shortId, globalNeighbor],
      [workNeighbor.shortId, workNeighbor],
    ])
    const changedShortIds = new Set([workChanged.shortId])

    const res = evaluateDreamResponse(
      JSON.stringify({
        suggestions: [
          // 未填 source_short_id 且仅 work 变更条无法流入全局邻居 -> 拦截防渗漏
          {
            kind: 'update',
            target_short_ids: [globalNeighbor.shortId],
            content: '通用网络手册，参考 [[m-234ref]] 与 {{cred:net-token}}，端口 7891。',
            reason: '同步端口变更',
          },
          // 伪造不存在的 source_short_id 企图绕过场域检查 -> 拦截
          {
            kind: 'update',
            target_short_ids: [globalNeighbor.shortId],
            source_short_id: 'm-999zzz',
            content: '通用网络手册，参考 [[m-234ref]] 与 {{cred:net-token}}，端口 7891。',
            reason: '同步端口变更',
          },
          // 丢失原有双链 [[m-234ref]] -> 拦截
          {
            kind: 'update',
            target_short_ids: [workNeighbor.shortId],
            source_short_id: workChanged.shortId,
            content: '公司调试说明，端口 7891。',
            reason: '同步端口但误删双链',
          },
          // 同场域且完整保留双链 -> 放行
          {
            kind: 'update',
            target_short_ids: [workNeighbor.shortId],
            content: '公司调试说明，参考 [[m-234ref]]，端口 7891。',
            reason: '同场域邻居同步新端口',
          },
        ],
      }),
      catalog,
      { changedShortIds },
    )

    expect(res.status).toBe('ok')
    if (res.status === 'ok') {
      expect(res.proposals).toHaveLength(1)
      expect(res.proposals[0]?.entryIds).toEqual([workNeighbor.id])
      expect(res.proposals[0]?.proposedContent).toContain('[[m-234ref]]')
    }

    // 混合场域批次 fail-closed 检验：含 work + global 变更条时，省略 source_short_id 禁止修改全局邻居或全局自身，伪造/自指 source_short_id 一律丢弃
    const globalChanged = toPromptItem(
      makeEntryRow({
        id: '10000000-0000-4000-8000-000000000024',
        shortId: 'm-234gb4',
        realms: [],
        content: '全局部署规范，端口 7890。',
      }),
    )
    const mixedCatalog = new Map([
      [workChanged.shortId, workChanged],
      [globalChanged.shortId, globalChanged],
      [globalNeighbor.shortId, globalNeighbor],
      [workNeighbor.shortId, workNeighbor],
    ])
    const mixedChanged = new Set([workChanged.shortId, globalChanged.shortId])

    const mixedRes = evaluateDreamResponse(
      JSON.stringify({
        suggestions: [
          // 混合批次省略 source_short_id 更新全局邻居 -> fail-closed 丢弃（不可因同批存在 globalChanged 放行）
          {
            kind: 'update',
            target_short_ids: [globalNeighbor.shortId],
            content: '通用网络手册，参考 [[m-234ref]] 与 {{cred:net-token}}，端口 7891。',
            reason: '混合批次缺 source_short_id',
          },
          // 混合批次省略 source_short_id 更新批次内全局自身 -> catalog 混入 work 条，fail-closed 丢弃
          {
            kind: 'update',
            target_short_ids: [globalChanged.shortId],
            content: '全局部署规范，端口 7891。',
            reason: '可能隐式混入窄场域事实',
          },
          // 显式传自指 source_short_id -> 丢弃
          {
            kind: 'update',
            target_short_ids: [workNeighbor.shortId],
            source_short_id: workNeighbor.shortId,
            content: '公司调试说明，参考 [[m-234ref]]，端口 7891。',
            reason: '自指 source_short_id 非法',
          },
          // 显式传不在 catalog 的 source_short_id -> 丢弃（即使原本目标为 work 邻居也不放行）
          {
            kind: 'update',
            target_short_ids: [workNeighbor.shortId],
            source_short_id: 'm-999zzz',
            content: '公司调试说明，参考 [[m-234ref]]，端口 7891。',
            reason: '伪造 source_short_id 非法',
          },
          // 混合批次更新 work 邻居且全部变更条（work、[]）均可流入 work -> 放行
          {
            kind: 'update',
            target_short_ids: [workNeighbor.shortId],
            content: '公司调试说明，参考 [[m-234ref]]，端口 7891。',
            reason: '全部变更条场域均可流入 work',
          },
          // 显式指定合法全局 source_short_id 更新全局邻居 -> 放行
          {
            kind: 'update',
            target_short_ids: [globalNeighbor.shortId],
            source_short_id: globalChanged.shortId,
            content: '通用网络手册，参考 [[m-234ref]] 与 {{cred:net-token}}，端口 7891。',
            reason: '显式全局来源合法流入全局邻居',
          },
        ],
      }),
      mixedCatalog,
      { changedShortIds: mixedChanged },
    )
    expect(mixedRes.status).toBe('ok')
    if (mixedRes.status === 'ok') {
      expect(mixedRes.proposals.map((p) => p.entryIds[0])).toEqual([
        workNeighbor.id,
        globalNeighbor.id,
      ])
      expect(mixedRes.proposals[1]?.actionDiscriminator).toBe(
        `from:${globalChanged.shortId}:v${globalChanged.version}`,
      )
    }
  })
})

describe('跨记忆两阶段事实对账提示词、解析器与筛选规则', () => {
  it('定位与补丁提示词及解析器按约定格式输出并严格净化与去重', () => {
    const source: ReconcileSourceItem = {
      shortId: 'm-234src',
      title: '本地代理迁移结论',
      summary: '本地代理端口由 7890 切换至 7891。',
      content: '自本周起代理服务监听 127.0.0.1:7891，旧端口 7890 已停用。',
      lastChangeSummary: '将代理端口更新为 7891',
      envs: ['mac'],
      realms: ['work'],
      projects: ['kioku'],
      runtimes: [],
      topics: ['network'],
      verifiedAt: '2026-11-26T00:00:00.000Z',
      updatedAt: '2026-11-27T00:00:00.000Z',
    }
    const structuredCand: ReconcileCandidateItem = {
      shortId: 'm-234c01',
      title: '开发联调手册',
      summary: '联调环境变量与端口约定。',
      content: '## 网络代理\n- 代理地址 127.0.0.1:7890\n\n## 构建命令\n- pnpm test',
      envs: ['mac'],
      realms: ['work'],
      projects: ['kioku'],
      runtimes: [],
      topics: ['dev'],
      verifiedAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-11-25T00:00:00.000Z',
      relationHint: '反向引用邻居',
    }
    const plainCand: ReconcileCandidateItem = {
      shortId: 'm-234c02',
      title: '简短备忘',
      summary: null,
      content: '纯文本无二级小节的备忘内容，提到旧端口 7890。',
      envs: [],
      realms: ['work'],
      projects: ['kioku'],
      runtimes: [],
      topics: [],
      verifiedAt: null,
      updatedAt: '2026-10-10T00:00:00.000Z',
    }

    const locateMsgs = buildReconcileLocateMessages(source, [structuredCand, plainCand])
    expect(locateMsgs[1]?.content).toContain('核实于 2026-11-26')
    expect(locateMsgs[1]?.content).toContain('最近变更说明：将代理端口更新为 7891')
    expect(locateMsgs[1]?.content).toContain('- ## 网络代理')
    expect(locateMsgs[1]?.content).toContain('正文摘录（无二级小节）')

    const parsedLocate = parseReconcileLocateResponse(
      JSON.stringify({
        conflicts: [
          {
            target_short_id: 'm-234c01',
            section_heading: '## 网络代理',
            conflict_reason: '端口 7890 已被 m-234src 切换为 7891',
          },
          {
            target_short_id: 'm-234c01',
            section_heading: '构建命令',
            conflict_reason: '重复目标应去重',
          },
          {
            target_short_id: 'm-999bad',
            section_heading: null,
            conflict_reason: '不在允许列表应丢弃',
          },
          {
            target_short_id: 'm-234c02',
            section_heading: null,
            conflict_reason: '无小节文档端口过时',
          },
        ],
      }),
      new Set(['m-234c01', 'm-234c02']),
    )
    expect(parsedLocate).toEqual({
      status: 'ok',
      conflicts: [
        {
          targetShortId: 'm-234c01',
          sectionHeading: '网络代理',
          conflictReason: '端口 7890 已被 m-234src 切换为 7891',
        },
        {
          targetShortId: 'm-234c02',
          sectionHeading: null,
          conflictReason: '无小节文档端口过时',
        },
      ],
    })
    expect(parseReconcileLocateResponse('not json', new Set(['m-234c01']))).toMatchObject({
      status: 'invalid',
    })
    expect(parseReconcileLocateResponse('{"suggestions":[]}', new Set(['m-234c01']))).toEqual({
      status: 'ok',
      conflicts: [],
    })

    const patchMsgs = buildReconcilePatchMessages(
      source,
      structuredCand,
      '网络代理',
      '## 网络代理\n- 代理地址 127.0.0.1:7890',
      '端口 7890 已被 7891 替代',
    )
    expect(patchMsgs[1]?.content).toContain('小节「## 网络代理」原文')
    expect(patchMsgs[1]?.content).toContain('端口 7890 已被 7891 替代')

    expect(parseReconcilePatchResponse('{"needed":false}')).toEqual({ status: 'not_needed' })
    expect(
      parseReconcilePatchResponse(
        JSON.stringify({ needed: true, old_text: '- 相同行', new_text: '- 相同行' }),
      ),
    ).toEqual({ status: 'not_needed' })
    expect(parseReconcilePatchResponse('{"needed":true,"old_text":"只有旧片段"}')).toMatchObject({
      status: 'invalid',
    })

    const validPatch = parseReconcilePatchResponse(
      JSON.stringify({
        needed: true,
        old_text: '- 代理地址 127.0.0.1:7890',
        new_text: '- 代理地址 127.0.0.1:7891',
        proposed_summary: '联调代理已改为 7891。\u0000',
        change_summary: '依据 m-234src 更新联调代理端口为 7891',
        reason: 'm-234src 已将本地代理切换至 7891',
      }),
    )
    expect(validPatch).toEqual({
      status: 'patch',
      patch: {
        oldText: '- 代理地址 127.0.0.1:7890',
        newText: '- 代理地址 127.0.0.1:7891',
        proposedSummary: '联调代理已改为 7891。',
        changeSummary: '依据 m-234src 更新联调代理端口为 7891',
        reason: 'm-234src 已将本地代理切换至 7891',
      },
    })
  })

  it('canReconcileTarget 严守场域流向与互斥场景边界，selectReconcileSeeds 限制种子数量与窗口', () => {
    const workMac = makeEntryRow({
      id: '20000000-0000-4000-8000-000000000001',
      shortId: 'm-234a01',
      realms: ['work'],
      envs: ['mac'],
      projects: ['kioku'],
    })
    const globalMac = makeEntryRow({
      id: '20000000-0000-4000-8000-000000000002',
      shortId: 'm-234a02',
      realms: [],
      envs: ['mac'],
      projects: ['kioku'],
    })
    const workLinux = makeEntryRow({
      id: '20000000-0000-4000-8000-000000000003',
      shortId: 'm-234a03',
      realms: ['work'],
      envs: ['linux'],
      projects: ['kioku'],
    })
    const workOtherProj = makeEntryRow({
      id: '20000000-0000-4000-8000-000000000004',
      shortId: 'm-234a04',
      realms: ['work'],
      envs: ['mac'],
      projects: ['other-repo'],
    })

    expect(canReconcileTarget(workMac, workMac)).toBe(false)
    expect(canReconcileTarget(workMac, globalMac)).toBe(false)
    expect(canReconcileTarget(globalMac, workMac)).toBe(true)
    expect(canReconcileTarget(workMac, workLinux)).toBe(false)
    expect(canReconcileTarget(workMac, workOtherProj)).toBe(false)

    const now = new Date('2026-11-27T00:00:00.000Z')
    const seeds = Array.from({ length: 6 }, (_, idx) =>
      makeEntryRow({
        id: `30000000-0000-4000-8000-00000000000${idx + 1}`,
        shortId: `m-234s0${idx + 1}`,
        version: idx === 5 ? 2 : 1,
        dreamCheckedVersion: idx === 5 ? 1 : 1,
        verifiedAt: new Date(now.getTime() - idx * 10 * 24 * 60 * 60 * 1000),
        updatedAt: new Date(now.getTime() - idx * 10 * 24 * 60 * 60 * 1000),
      }),
    )

    // 单条模式直接锚定目标
    expect(
      selectReconcileSeeds([seeds[4]!], { scope: 'incremental', isSingleTarget: true, now }).map(
        (r) => r.shortId,
      ),
    ).toEqual(['m-234s05'])

    // 增量模式优先未复核条目且最多 4 条
    const incSeeds = selectReconcileSeeds(seeds, {
      scope: 'incremental',
      isSingleTarget: false,
      now,
    })
    expect(incSeeds).toHaveLength(4)
    expect(incSeeds[0]?.shortId).toBe('m-234s06')

    // 全库模式按 verifiedAt ?? createdAt 判定近 30 天窗口，不被纯整理刷新 updatedAt 误拉入
    const oldMaintained = makeEntryRow({
      id: '30000000-0000-4000-8000-000000000009',
      shortId: 'm-234old',
      verifiedAt: null,
      createdAt: new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000),
      updatedAt: now,
    })
    const fullSeeds = selectReconcileSeeds([...seeds, oldMaintained], {
      scope: 'full_corpus',
      isSingleTarget: false,
      now,
    })
    expect(fullSeeds.map((r) => r.shortId)).toEqual([
      'm-234s01',
      'm-234s02',
      'm-234s03',
      'm-234s04',
    ])
  })
})

describe('跨记忆关联对账两阶段执行与抽屉可见性', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockDatabaseNow.mockResolvedValue(new Date('2026-11-27T01:00:00.000Z'))
    mockLoadResolvedModel.mockResolvedValue({
      baseUrl: 'http://127.0.0.1:18999/v1',
      model: 'test-chat',
      apiKey: null,
    })
    mockLoadResolvedChatSlots.mockImplementation(async () => {
      const conn = await mockLoadResolvedModel()
      return { fast: conn, organize: conn }
    })
  })

  it('单条查重通过反向入链召回旧记忆 B，仅局部修补命中二级小节并在抽屉返回 B 的建议', async () => {
    const entryA = makeEntryRow({
      id: '40000000-0000-4000-8000-000000000001',
      shortId: 'm-234aaa',
      title: '代理服务新端口',
      summary: '代理监听端口已切换至 7891。',
      content: '代理服务现监听 127.0.0.1:7891，旧端口 7890 已下线。',
      version: 3,
      verifiedAt: new Date('2026-11-27T00:00:00.000Z'),
      lastChangeSummary: '代理端口由 7890 改为 7891',
    })
    const entryB = makeEntryRow({
      id: '40000000-0000-4000-8000-000000000002',
      shortId: 'm-234bbb',
      title: '日常联调手册',
      summary: '使用 7890 代理联调。',
      content: [
        '## 历史对照',
        '- 旧配置记录：7890',
        '',
        '## 当前联调配置',
        '- 本地代理：127.0.0.1:7890，详见 [[m-234aaa]]',
        '- 认证凭据：{{cred:proxy-auth}}',
      ].join('\n'),
      version: 1,
      verifiedAt: new Date('2026-10-01T00:00:00.000Z'),
    })

    const { db, insertedSuggestions } = makeFakeFunnelDb({
      allEntries: [entryA, entryB],
      links: [{ sourceEntryId: entryB.id, targetShortId: entryA.shortId }],
      singleTarget: entryA,
    })

    // 顺序：1) reconcile 定位；2) reconcile 单小节补丁；3) links 巡检
    mockChatComplete
      .mockResolvedValueOnce({
        content: JSON.stringify({
          conflicts: [
            {
              target_short_id: entryB.shortId,
              section_heading: '当前联调配置',
              conflict_reason: '本地代理端口 7890 已被 m-234aaa 更新为 7891',
            },
          ],
        }),
        promptTokens: 120,
        completionTokens: 40,
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({
          needed: true,
          old_text: '- 本地代理：127.0.0.1:7890，详见 [[m-234aaa]]',
          new_text: '- 本地代理：127.0.0.1:7891，详见 [[m-234aaa]]',
          proposed_summary: '使用 7891 代理联调。',
          change_summary: '同步 m-234aaa 的新代理端口 7891',
          reason: '依据 m-234aaa 修订过时代理端口',
        }),
        promptTokens: 150,
        completionTokens: 60,
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 100,
        completionTokens: 10,
      })

    const res = await runSingleCrossCheck(db, null, entryA.shortId)
    const parsed = SingleCrossCheckResponse.parse(res)

    expect(parsed.consideredNeighbors).toBe(1)
    expect(parsed.createdCount).toBe(1)
    expect(parsed.suggestions).toHaveLength(1)
    expect(parsed.suggestions[0]?.kind).toBe('update')
    expect(parsed.suggestions[0]?.entryIds).toEqual([entryB.id])
    expect(parsed.suggestions[0]?.proposedSummary).toBe('使用 7891 代理联调。')
    expect(parsed.suggestions[0]?.proposedContent).toContain('## 历史对照\n- 旧配置记录：7890')
    expect(parsed.suggestions[0]?.proposedContent).toContain(
      '## 当前联调配置\n- 本地代理：127.0.0.1:7891，详见 [[m-234aaa]]',
    )
    expect(parsed.suggestions[0]?.proposedContent).toContain('{{cred:proxy-auth}}')

    expect(insertedSuggestions).toHaveLength(1)
    const expectedFp = suggestionFingerprint(
      'update',
      [entryB.id],
      [entryB.version],
      reconcileActionDiscriminator(entryA.shortId, entryA.version),
    )
    expect(insertedSuggestions[0]?.fingerprint).toBe(expectedFp)
  })

  it('同指纹已存在时跳过候选 B 避免重复消耗调用', async () => {
    const entryA = makeEntryRow({
      id: '50000000-0000-4000-8000-000000000001',
      shortId: 'm-234aa5',
      projects: [],
      version: 2,
    })
    const entryB = makeEntryRow({
      id: '50000000-0000-4000-8000-000000000002',
      shortId: 'm-234bb5',
      projects: [],
      version: 1,
    })

    const existingFp = suggestionFingerprint(
      'update',
      [entryB.id],
      [entryB.version],
      reconcileActionDiscriminator(entryA.shortId, entryA.version),
    )
    const { db } = makeFakeFunnelDb({
      allEntries: [entryA, entryB],
      links: [{ sourceEntryId: entryA.id, targetShortId: entryB.shortId }],
      existingSuggestions: [
        {
          fingerprint: existingFp,
          kind: 'update',
          entryIds: [entryB.id],
          entryVersions: [entryB.version],
        },
      ],
    })

    const out = await runCrossMemoryFunnel(
      db,
      {
        baseUrl: 'http://127.0.0.1:18999/v1',
        model: 'test-chat',
        apiKey: null,
        reasoningEffort: 'off',
      },
      { scope: 'incremental', targetShortIds: [entryA.shortId], maxCalls: 6 },
    )
    expect(out.result.outcome).toBe('skipped')
    expect(out.consideredNeighbors).toBe(1)
    expect(out.matchedPendingIds).toHaveLength(1)
    expect(mockChatComplete).not.toHaveBeenCalled()
  })

  it('补丁丢失双链/凭据或命中小节超过 4000 字时安全拦截不入库', async () => {
    const entryA = makeEntryRow({
      id: '60000000-0000-4000-8000-000000000001',
      shortId: 'm-234aa6',
      projects: [],
      version: 2,
    })
    const entryDropLink = makeEntryRow({
      id: '60000000-0000-4000-8000-000000000002',
      shortId: 'm-234bb6',
      projects: [],
      content: '## 代理\n- 端口 7890 参考 [[m-234aa6]] {{cred:proxy-key}}',
      version: 1,
    })
    const entryOversized = makeEntryRow({
      id: '60000000-0000-4000-8000-000000000003',
      shortId: 'm-234cc6',
      projects: [],
      content: `## 超长小节\n${'长段说明文字。'.repeat(700)}`,
      version: 1,
    })

    const { db, insertedSuggestions } = makeFakeFunnelDb({
      allEntries: [entryA, entryDropLink, entryOversized],
      links: [
        { sourceEntryId: entryA.id, targetShortId: entryDropLink.shortId },
        { sourceEntryId: entryA.id, targetShortId: entryOversized.shortId },
      ],
    })

    mockChatComplete
      .mockResolvedValueOnce({
        content: JSON.stringify({
          conflicts: [
            {
              target_short_id: entryDropLink.shortId,
              section_heading: '代理',
              conflict_reason: '端口需更新',
            },
            {
              target_short_id: entryOversized.shortId,
              section_heading: '超长小节',
              conflict_reason: '小节内容过时',
            },
          ],
        }),
        promptTokens: 100,
        completionTokens: 40,
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({
          needed: true,
          old_text: '- 端口 7890 参考 [[m-234aa6]] {{cred:proxy-key}}',
          new_text: '- 端口 7891',
          change_summary: '误删了双链与凭据占位符',
          reason: '更新端口',
        }),
        promptTokens: 100,
        completionTokens: 40,
      })

    const out = await runCrossMemoryFunnel(
      db,
      {
        baseUrl: 'http://127.0.0.1:18999/v1',
        model: 'test-chat',
        apiKey: null,
        reasoningEffort: 'off',
      },
      { scope: 'incremental', targetShortIds: [entryA.shortId], maxCalls: 6 },
    )

    // 仅调用 2 次：1 次定位 + 1 次 entryDropLink 补丁；entryOversized 超 4000 字直接跳过未发补丁请求
    expect(mockChatComplete).toHaveBeenCalledTimes(2)
    expect(insertedSuggestions).toHaveLength(0)
    expect(out.result.suggested).toBe(0)
    expect(out.result.outcome).toBe('ok')
  })

  it('0.65-0.70 向量近邻仅进入 reconcile 而不进入 Task B links，且严格遵守 maxCalls 配额', async () => {
    const entryA = makeEntryRow({
      id: '70000000-0000-4000-8000-000000000001',
      shortId: 'm-234aa7',
      projects: [],
      version: 2,
    })
    const entryB = makeEntryRow({
      id: '70000000-0000-4000-8000-000000000002',
      shortId: 'm-234bb7',
      projects: [],
      content: '旧值 7890，需更新。',
      version: 1,
    })
    const entryC = makeEntryRow({
      id: '70000000-0000-4000-8000-000000000003',
      shortId: 'm-234cc7',
      projects: [],
      content: '另一条旧值 7890。',
      version: 1,
    })

    const { db, insertedSuggestions } = makeFakeFunnelDb({
      allEntries: [entryA, entryB, entryC],
      vectorPairs: [
        { entry_a: entryA.id, entry_b: entryB.id, sim: 0.67 },
        { entry_a: entryA.id, entry_b: entryC.id, sim: 0.66 },
      ],
    })

    mockChatComplete
      .mockResolvedValueOnce({
        content: JSON.stringify({
          conflicts: [
            {
              target_short_id: entryB.shortId,
              section_heading: null,
              conflict_reason: 'B 端口过时',
            },
            {
              target_short_id: entryC.shortId,
              section_heading: null,
              conflict_reason: 'C 端口过时',
            },
          ],
        }),
        promptTokens: 100,
        completionTokens: 40,
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({
          needed: true,
          old_text: '旧值 7890',
          new_text: '新值 7891',
          change_summary: '更新 B 端口',
          reason: '依据 m-234aa7 修订',
        }),
        promptTokens: 100,
        completionTokens: 40,
      })

    const out = await runCrossMemoryFunnel(
      db,
      {
        baseUrl: 'http://127.0.0.1:18999/v1',
        model: 'test-chat',
        apiKey: null,
        reasoningEffort: 'off',
      },
      { scope: 'incremental', targetShortIds: [entryA.shortId], maxCalls: 2 },
    )

    // maxCalls=2：仅执行 1 次定位 + 1 次补丁（B），C 受额度保护跳过；0.67/0.66 未进入 links
    expect(mockChatComplete).toHaveBeenCalledTimes(2)
    expect(insertedSuggestions).toHaveLength(1)
    expect(insertedSuggestions[0]?.entryIds).toEqual([entryB.id])
    expect(insertedSuggestions[0]?.proposedContent).toBe('新值 7891，需更新。')
    expect(insertedSuggestions[0]?.proposedPatch).toEqual({
      sectionHeading: '',
      oldText: '旧值 7890',
      newText: '新值 7891',
    })
    expect(out.consideredNeighbors).toBe(2)
  })

  it('仅余 1 次调用额度时跳过两阶段 reconcile 让位于单次 links，且超长被 cluster 截断的旧记忆仍可进入 reconcile', async () => {
    const conn = {
      baseUrl: 'http://127.0.0.1:18999/v1',
      model: 'test-chat',
      apiKey: null,
      reasoningEffort: 'off' as const,
    }

    // 1. maxCalls=1：reconcile 需要至少 2 次调用被跳过，额度留给只需 1 次调用的 links
    const entryA = makeEntryRow({
      id: '80000000-0000-4000-8000-000000000001',
      shortId: 'm-234aa8',
      projects: ['kioku'],
      version: 2,
    })
    const entryB = makeEntryRow({
      id: '80000000-0000-4000-8000-000000000002',
      shortId: 'm-234bb8',
      projects: ['kioku'],
      version: 1,
    })
    const { db: budgetDb } = makeFakeFunnelDb({
      allEntries: [entryA, entryB],
      vectorPairs: [{ entry_a: entryA.id, entry_b: entryB.id, sim: 0.76 }],
    })
    mockChatComplete.mockResolvedValueOnce({
      content: JSON.stringify({ suggestions: [] }),
      promptTokens: 80,
      completionTokens: 10,
    })

    const budgetOut = await runCrossMemoryFunnel(budgetDb, conn, {
      scope: 'incremental',
      targetShortIds: [entryA.shortId],
      maxCalls: 1,
    })
    expect(mockChatComplete).toHaveBeenCalledTimes(1)
    const calledSys = String(mockChatComplete.mock.calls[0]?.[1]?.[0]?.content ?? '')
    expect(calledSys).toContain('双链关联审阅助手')
    expect(budgetOut.result.outcome).toBe('ok')

    // 2. 超长旧记忆（> 8000 字）虽与 A 高相似（0.90）进簇但被 cluster 截断，不得被排除出 reconcile
    vi.clearAllMocks()
    mockDatabaseNow.mockResolvedValue(new Date('2026-11-27T01:00:00.000Z'))
    const longTarget = makeEntryRow({
      id: '80000000-0000-4000-8000-000000000003',
      shortId: 'm-234lg8',
      projects: ['kioku'],
      content: `## 拓扑说明\n${'大段历史拓扑与端口规划说明文字。'.repeat(550)}\n\n## 代理配置\n- 端口 7890`,
      version: 1,
    })
    expect(longTarget.content.length).toBeGreaterThan(8_000)

    const { db: longDb, insertedSuggestions: longInserted } = makeFakeFunnelDb({
      allEntries: [entryA, longTarget],
      vectorPairs: [{ entry_a: entryA.id, entry_b: longTarget.id, sim: 0.9 }],
    })
    // 调用顺序：1) cluster 审阅（空） 2) reconcile 定位 3) reconcile 单小节补丁 4) links（同项目）
    mockChatComplete
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 100,
        completionTokens: 10,
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({
          conflicts: [
            {
              target_short_id: longTarget.shortId,
              section_heading: '代理配置',
              conflict_reason: '端口 7890 已变更为 7891',
            },
          ],
        }),
        promptTokens: 100,
        completionTokens: 30,
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({
          needed: true,
          old_text: '- 端口 7890',
          new_text: '- 端口 7891',
          change_summary: '更新超长记忆的代理端口小节',
          reason: '依据 m-234aa8 同步端口变更',
        }),
        promptTokens: 100,
        completionTokens: 30,
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 80,
        completionTokens: 10,
      })

    const longOut = await runCrossMemoryFunnel(longDb, conn, {
      scope: 'incremental',
      targetShortIds: [entryA.shortId],
      maxCalls: 6,
    })
    expect(longOut.result.outcome).toBe('ok')
    expect(longInserted).toHaveLength(1)
    expect(longInserted[0]?.entryIds).toEqual([longTarget.id])
    expect(longInserted[0]?.proposedContent).toContain('## 代理配置\n- 端口 7891')
  })

  it('独立分区向量召回防大簇饿死、向量全被过滤时正常触发 FTS 兜底、且复查保留簇级待确认建议', async () => {
    const conn = {
      baseUrl: 'http://127.0.0.1:18999/v1',
      model: 'test-chat',
      apiKey: null,
      reasoningEffort: 'off' as const,
    }

    // 1. 向量阶段仅返回不合法的窄->宽目标被过滤（vecAddedCount === 0）时，必须触发 FTS 兜底召回合格候选
    const workSeed = makeEntryRow({
      id: '81000000-0000-4000-8000-000000000001',
      shortId: 'm-234ws1',
      realms: ['work'],
      projects: [],
      version: 2,
    })
    const globalBlocked = makeEntryRow({
      id: '81000000-0000-4000-8000-000000000002',
      shortId: 'm-234gb1',
      realms: [],
      projects: [],
      version: 1,
    })
    const workFtsTarget = makeEntryRow({
      id: '81000000-0000-4000-8000-000000000003',
      shortId: 'm-234wf1',
      realms: ['work'],
      projects: [],
      content: '旧代理端口 7890。',
      version: 1,
    })
    const { db: ftsDb, insertedSuggestions: ftsInserted } = makeFakeFunnelDb({
      allEntries: [workSeed, globalBlocked, workFtsTarget],
      vectorPairs: [{ entry_a: workSeed.id, entry_b: globalBlocked.id, sim: 0.72 }],
      reconcileVectorPairs: [{ entry_a: workSeed.id, entry_b: globalBlocked.id, sim: 0.72 }],
      ftsResultIds: [workFtsTarget.id],
    })
    mockChatComplete
      .mockResolvedValueOnce({
        content: JSON.stringify({
          conflicts: [
            {
              target_short_id: workFtsTarget.shortId,
              section_heading: null,
              conflict_reason: '端口需更新',
            },
          ],
        }),
        promptTokens: 80,
        completionTokens: 30,
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({
          needed: true,
          old_text: '旧代理端口 7890',
          new_text: '新代理端口 7891',
          change_summary: '更新代理端口',
          reason: '依据 m-234ws1 修订',
        }),
        promptTokens: 80,
        completionTokens: 30,
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 60,
        completionTokens: 10,
      })

    const ftsOut = await runCrossMemoryFunnel(ftsDb, conn, {
      scope: 'incremental',
      targetShortIds: [workSeed.shortId],
      maxCalls: 6,
    })
    expect(ftsOut.result.outcome).toBe('ok')
    expect(ftsInserted).toHaveLength(1)
    expect(ftsInserted[0]?.entryIds).toEqual([workFtsTarget.id])

    // 2. 簇内已有 from:<anchor> 待确认建议时，二次单条查重通过 matchedPendingIds 保持抽屉可见
    vi.clearAllMocks()
    mockDatabaseNow.mockResolvedValue(new Date('2026-11-27T01:00:00.000Z'))
    mockLoadResolvedModel.mockResolvedValue({
      baseUrl: 'http://127.0.0.1:18999/v1',
      model: 'test-chat',
      apiKey: null,
    })
    const anchor = makeEntryRow({
      id: '82000000-0000-4000-8000-000000000001',
      shortId: 'm-234an2',
      projects: [],
      version: 2,
    })
    const peer = makeEntryRow({
      id: '82000000-0000-4000-8000-000000000002',
      shortId: 'm-234pr2',
      projects: [],
      version: 1,
    })
    const clusterMergeFp = suggestionFingerprint(
      'merge_duplicates',
      [anchor.id, peer.id],
      [anchor.version, peer.version],
    )
    const peerFromFp = suggestionFingerprint(
      'update',
      [peer.id],
      [peer.version],
      `from:${anchor.shortId}`,
    )
    const peerUpdateId = '91000000-0000-4000-8000-000000000001'
    const { db: clusterDb } = makeFakeFunnelDb({
      allEntries: [anchor, peer],
      vectorPairs: [{ entry_a: anchor.id, entry_b: peer.id, sim: 0.9 }],
      existingSuggestions: [
        {
          id: '91000000-0000-4000-8000-000000000002',
          status: 'rejected',
          fingerprint: clusterMergeFp,
          kind: 'merge_duplicates',
          entryIds: [anchor.id, peer.id],
          entryVersions: [anchor.version, peer.version],
        },
        {
          id: peerUpdateId,
          status: 'pending',
          fingerprint: peerFromFp,
          kind: 'update',
          entryIds: [peer.id],
          entryVersions: [peer.version],
        },
      ],
      singleTarget: anchor,
    })
    mockChatComplete.mockResolvedValueOnce({
      content: JSON.stringify({ conflicts: [] }),
      promptTokens: 80,
      completionTokens: 10,
    })

    const reopenRes = await runSingleCrossCheck(clusterDb, null, anchor.shortId)
    const parsedReopen = SingleCrossCheckResponse.parse(reopenRes)
    expect(parsedReopen.suggestions.some((s) => s.id === peerUpdateId)).toBe(true)

    // 3. 新版带版本区分符 from:<anchor>:v<ver> 待确认建议同样通过 matchedPendingIds 命中抽屉
    const peerVersionedId = '91000000-0000-4000-8000-000000000003'
    const peerVersionedFp = suggestionFingerprint(
      'update',
      [peer.id],
      [peer.version],
      `from:${anchor.shortId}:v${anchor.version}`,
    )
    const { db: versionedClusterDb } = makeFakeFunnelDb({
      allEntries: [anchor, peer],
      vectorPairs: [{ entry_a: anchor.id, entry_b: peer.id, sim: 0.9 }],
      existingSuggestions: [
        {
          id: '91000000-0000-4000-8000-000000000002',
          status: 'rejected',
          fingerprint: clusterMergeFp,
          kind: 'merge_duplicates',
          entryIds: [anchor.id, peer.id],
          entryVersions: [anchor.version, peer.version],
        },
        {
          id: peerVersionedId,
          status: 'pending',
          fingerprint: peerVersionedFp,
          kind: 'update',
          entryIds: [peer.id],
          entryVersions: [peer.version],
        },
      ],
      singleTarget: anchor,
    })
    mockChatComplete.mockResolvedValueOnce({
      content: JSON.stringify({ conflicts: [] }),
      promptTokens: 80,
      completionTokens: 10,
    })
    const reopenVersionedRes = await runSingleCrossCheck(versionedClusterDb, null, anchor.shortId)
    expect(
      SingleCrossCheckResponse.parse(reopenVersionedRes).suggestions.some(
        (s) => s.id === peerVersionedId,
      ),
    ).toBe(true)
  })

  it('runCrossMemoryFunnel 按任务复杂度分流 organize/fast 槽位并将全部 repair_json 下沉至 fast', async () => {
    const organizeConn = {
      baseUrl: 'http://127.0.0.1:18999/v1',
      model: 'model-organize',
      apiKey: null,
      reasoningEffort: 'medium' as const,
    }
    const fastConn = {
      baseUrl: 'http://127.0.0.1:18998/v1',
      model: 'model-fast',
      apiKey: null,
      reasoningEffort: 'low' as const,
    }

    const entryA = makeEntryRow({
      id: '83000000-0000-4000-8000-000000000001',
      shortId: 'm-234fa1',
      title: '代理架构与端口规范',
      bootMode: 'full',
      isPinned: true,
      projects: [],
      version: 2,
      dreamCheckedVersion: 0,
      content: `## 代理\n- 现行端口 7891\n${'核心常驻规范正文说明。'.repeat(130)}`,
    })
    const entryB = makeEntryRow({
      id: '83000000-0000-4000-8000-000000000002',
      shortId: 'm-234fb2',
      title: '代理规范副本',
      projects: [],
      version: 1,
      dreamCheckedVersion: 1,
      content: '重复代理端口说明。',
    })
    const entryC = makeEntryRow({
      id: '83000000-0000-4000-8000-000000000003',
      shortId: 'm-234fc3',
      title: '联调代理说明',
      projects: [],
      version: 1,
      dreamCheckedVersion: 1,
      content: '## 代理配置\n- 端口 7890',
    })
    const ep1 = makeEntryRow({
      id: '83000000-0000-4000-8000-000000000004',
      shortId: 'm-234ep4',
      kind: 'episode',
      title: '代理端口排错摘要',
      projects: [],
      version: 1,
      dreamCheckedVersion: 0,
      content: '排查后确认端口为 7891。',
    })
    const habitEp1 = makeEntryRow({
      id: '83000000-0000-4000-8000-000000000005',
      shortId: 'm-234hb5',
      kind: 'episode',
      title: '协作习惯摘要一',
      disclosure: '偏好：提交前统一运行检查脚本',
      projects: ['repo-a'],
      projectSlug: 'repo-a',
      deviceKey: 'mac-work',
      version: 1,
      dreamCheckedVersion: 1,
      createdAt: new Date('2026-11-25T10:00:00.000Z'),
      content: '用户在会话中强调提交前运行检查脚本。',
    })
    const habitEp2 = makeEntryRow({
      id: '83000000-0000-4000-8000-000000000006',
      shortId: 'm-234hb6',
      kind: 'episode',
      title: '协作习惯摘要二',
      disclosure: '偏好：代码提交前务必跑完本地检查',
      projects: ['repo-b'],
      projectSlug: 'repo-b',
      deviceKey: 'mac-work',
      version: 1,
      dreamCheckedVersion: 1,
      createdAt: new Date('2026-11-26T10:00:00.000Z'),
      content: '用户在另一项目会话中再次要求先跑检查。',
    })

    const { db, insertedSuggestions } = makeFakeFunnelDb({
      allEntries: [entryA, entryB, entryC, ep1, habitEp1, habitEp2],
      vectorPairs: [
        { entry_a: entryA.id, entry_b: entryB.id, sim: 0.9 },
        { entry_a: entryA.id, entry_b: entryC.id, sim: 0.76 },
      ],
      reconcileVectorPairs: [{ entry_a: entryA.id, entry_b: entryC.id, sim: 0.76 }],
      embeddingRows: [
        { entryId: habitEp1.id, model: 'test-embed', embedding: [1, 0, 0] },
        { entryId: habitEp2.id, model: 'test-embed', embedding: [1, 0, 0] },
      ],
    })

    // 依次覆盖：cluster(+repair)、habit(+repair)、reconcile_locate(+repair)、reconcile_patch(+repair)、episode(+repair)、links(+repair)、boot_trim(+repair)
    mockChatComplete
      .mockResolvedValueOnce({ content: '{broken', promptTokens: 50, completionTokens: 10 })
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 50,
        completionTokens: 10,
      })
      .mockResolvedValueOnce({ content: '{broken', promptTokens: 50, completionTokens: 10 })
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 50,
        completionTokens: 10,
      })
      .mockResolvedValueOnce({ content: '{broken', promptTokens: 50, completionTokens: 10 })
      .mockResolvedValueOnce({
        content: JSON.stringify({
          conflicts: [
            {
              target_short_id: entryC.shortId,
              section_heading: '代理配置',
              conflict_reason: '端口 7890 已被 7891 替代',
            },
          ],
        }),
        promptTokens: 50,
        completionTokens: 20,
      })
      .mockResolvedValueOnce({ content: '{broken', promptTokens: 50, completionTokens: 10 })
      .mockResolvedValueOnce({
        content: JSON.stringify({
          needed: true,
          old_text: '- 端口 7890',
          new_text: '- 端口 7891',
          change_summary: '更新联调代理端口',
          reason: '依据 m-234fa1 修订',
        }),
        promptTokens: 50,
        completionTokens: 20,
      })
      .mockResolvedValueOnce({ content: '{broken', promptTokens: 50, completionTokens: 10 })
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 50,
        completionTokens: 10,
      })
      .mockResolvedValueOnce({ content: '{broken', promptTokens: 50, completionTokens: 10 })
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 50,
        completionTokens: 10,
      })
      .mockResolvedValueOnce({ content: '{broken', promptTokens: 50, completionTokens: 10 })
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 50,
        completionTokens: 10,
      })

    const out = await runCrossMemoryFunnel(db, organizeConn, {
      fastConn,
      scope: 'incremental',
      maxCalls: 12,
    })

    expect(out.result.outcome).toBe('ok')
    expect(insertedSuggestions).toHaveLength(1)
    expect(mockChatComplete).toHaveBeenCalledTimes(14)

    const observed = mockChatComplete.mock.calls.map(([calledConn, , opts]) => ({
      model: (calledConn as { model: string }).model,
      taskKind: (opts as { taskKind?: string }).taskKind,
      subStage: (opts as { callContext?: { subStage?: string } }).callContext?.subStage,
    }))

    expect(observed).toEqual([
      { model: 'model-organize', taskKind: 'organize', subStage: 'cluster' },
      { model: 'model-fast', taskKind: 'fast', subStage: 'repair_json' },
      { model: 'model-organize', taskKind: 'organize', subStage: 'habit' },
      { model: 'model-fast', taskKind: 'fast', subStage: 'repair_json' },
      { model: 'model-fast', taskKind: 'fast', subStage: 'reconcile_locate' },
      { model: 'model-fast', taskKind: 'fast', subStage: 'repair_json' },
      { model: 'model-organize', taskKind: 'organize', subStage: 'reconcile_patch' },
      { model: 'model-fast', taskKind: 'fast', subStage: 'repair_json' },
      { model: 'model-organize', taskKind: 'organize', subStage: 'episode' },
      { model: 'model-fast', taskKind: 'fast', subStage: 'repair_json' },
      { model: 'model-fast', taskKind: 'fast', subStage: 'links' },
      { model: 'model-fast', taskKind: 'fast', subStage: 'repair_json' },
      { model: 'model-fast', taskKind: 'fast', subStage: 'boot_trim' },
      { model: 'model-fast', taskKind: 'fast', subStage: 'repair_json' },
    ])

    // 未传 fastConn 时向后兼容回退主连接 conn，但轻量阶段仍携带 taskKind: 'fast'
    vi.clearAllMocks()
    mockDatabaseNow.mockResolvedValue(new Date('2026-11-27T01:00:00.000Z'))
    const { db: fallbackDb } = makeFakeFunnelDb({
      allEntries: [entryA, entryC],
      vectorPairs: [{ entry_a: entryA.id, entry_b: entryC.id, sim: 0.76 }],
      reconcileVectorPairs: [{ entry_a: entryA.id, entry_b: entryC.id, sim: 0.76 }],
    })
    mockChatComplete
      .mockResolvedValueOnce({
        content: JSON.stringify({ conflicts: [] }),
        promptTokens: 50,
        completionTokens: 10,
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 50,
        completionTokens: 10,
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 50,
        completionTokens: 10,
      })

    await runCrossMemoryFunnel(fallbackDb, organizeConn, {
      scope: 'incremental',
      maxCalls: 6,
    })
    expect(
      mockChatComplete.mock.calls.map(([calledConn, , opts]) => ({
        model: (calledConn as { model: string }).model,
        taskKind: (opts as { taskKind?: string }).taskKind,
        subStage: (opts as { callContext?: { subStage?: string } }).callContext?.subStage,
      })),
    ).toEqual([
      { model: 'model-organize', taskKind: 'fast', subStage: 'reconcile_locate' },
      { model: 'model-organize', taskKind: 'fast', subStage: 'links' },
      { model: 'model-organize', taskKind: 'fast', subStage: 'boot_trim' },
    ])
  })

  it('runSingleCrossCheck 通过 loadResolvedChatSlots 透传 fast 槽位并在缺失 organize 槽位时报错', async () => {
    const organizeConn = {
      baseUrl: 'http://127.0.0.1:18999/v1',
      model: 'model-organize',
      apiKey: null,
    }
    const fastConn = {
      baseUrl: 'http://127.0.0.1:18998/v1',
      model: 'model-fast',
      apiKey: null,
    }

    const entryA = makeEntryRow({
      id: '84000000-0000-4000-8000-000000000001',
      shortId: 'm-234sa1',
      version: 2,
    })
    const entryB = makeEntryRow({
      id: '84000000-0000-4000-8000-000000000002',
      shortId: 'm-234sb2',
      version: 1,
      content: '## 代理配置\n- 端口 7890',
    })

    // 仅配 fast 槽位、未启用 organize 时必须拒绝
    mockLoadResolvedChatSlots.mockResolvedValueOnce({ fast: fastConn, organize: null })
    const { db: missingOrgDb } = makeFakeFunnelDb({
      allEntries: [entryA, entryB],
      singleTarget: entryA,
    })
    await expect(runSingleCrossCheck(missingOrgDb, null, entryA.shortId)).rejects.toThrow(
      '尚未配置或启用对话模型',
    )

    // 同时配置 organize + fast 时，reconcile_locate 与 links 命中 fastConn，reconcile_patch 命中 organizeConn
    mockLoadResolvedChatSlots.mockResolvedValueOnce({ fast: fastConn, organize: organizeConn })
    const { db } = makeFakeFunnelDb({
      allEntries: [entryA, entryB],
      vectorPairs: [{ entry_a: entryA.id, entry_b: entryB.id, sim: 0.76 }],
      singleTarget: entryA,
    })
    mockChatComplete
      .mockResolvedValueOnce({
        content: JSON.stringify({
          conflicts: [
            {
              target_short_id: entryB.shortId,
              section_heading: '代理配置',
              conflict_reason: '端口需更新',
            },
          ],
        }),
        promptTokens: 80,
        completionTokens: 20,
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({ needed: false }),
        promptTokens: 80,
        completionTokens: 10,
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 60,
        completionTokens: 10,
      })

    await runSingleCrossCheck(db, null, entryA.shortId)

    const observed = mockChatComplete.mock.calls.map(([calledConn, , opts]) => ({
      model: (calledConn as { model: string }).model,
      taskKind: (opts as { taskKind?: string }).taskKind,
      subStage: (opts as { callContext?: { subStage?: string } }).callContext?.subStage,
    }))
    expect(observed).toEqual([
      { model: 'model-fast', taskKind: 'fast', subStage: 'reconcile_locate' },
      { model: 'model-organize', taskKind: 'organize', subStage: 'reconcile_patch' },
      { model: 'model-fast', taskKind: 'fast', subStage: 'links' },
    ])
  })

  it('runCrossMemoryFunnel 遭遇队列超时中止信号时返回 failed/partial 而非 cancelled', async () => {
    const organizeConn = {
      baseUrl: 'http://127.0.0.1:18999/v1',
      model: 'model-organize',
      apiKey: null,
    }
    const entryA = makeEntryRow({
      id: '85000000-0000-4000-8000-000000000001',
      shortId: 'm-234tm1',
      version: 2,
      content: '## 代理配置\n- 端口 7891',
    })
    const entryB = makeEntryRow({
      id: '85000000-0000-4000-8000-000000000002',
      shortId: 'm-234tm2',
      version: 2,
      content: '## 代理配置\n- 端口 7890',
    })

    // 1. 尚无成功子任务即触发超时中止 -> outcome=failed
    const { db: dbFail } = makeFakeFunnelDb({
      allEntries: [entryA, entryB],
      vectorPairs: [{ entry_a: entryA.id, entry_b: entryB.id, sim: 0.9 }],
    })
    const failController = new AbortController()
    failController.abort(new DOMException('整理任务执行超时', 'TimeoutError'))
    const failOut = await runCrossMemoryFunnel(dbFail, organizeConn, {
      scope: 'incremental',
      maxCalls: 6,
      signal: failController.signal,
    })
    expect(failOut.result.outcome).toBe('failed')
    expect(failOut.result.error).toContain('超时')
    expect(failOut.result.abortedReason).toContain('超时')

    // 2. 首个子任务成功后触发超时中止 -> outcome=partial（同样不记为 cancelled）
    vi.clearAllMocks()
    mockDatabaseNow.mockResolvedValue(new Date('2026-11-27T01:00:00.000Z'))
    const { db: dbPartial } = makeFakeFunnelDb({
      allEntries: [entryA, entryB],
      vectorPairs: [{ entry_a: entryA.id, entry_b: entryB.id, sim: 0.9 }],
    })
    const partialController = new AbortController()
    mockChatComplete
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 50,
        completionTokens: 10,
      })
      .mockImplementationOnce(async () => {
        partialController.abort(new DOMException('整理任务执行超时', 'TimeoutError'))
        throw new Error('aborted')
      })

    const partialOut = await runCrossMemoryFunnel(dbPartial, organizeConn, {
      scope: 'incremental',
      maxCalls: 6,
      signal: partialController.signal,
    })
    expect(partialOut.result.outcome).toBe('partial')
    expect(partialOut.result.error).toContain('超时')
    expect(partialOut.result.abortedReason).toContain('超时')
  })

  it('runCrossMemoryFunnel 普通全库巡检启用动态保底防饿死，定向与强制重整保持原线性顺序', async () => {
    const organizeConn = {
      baseUrl: 'http://127.0.0.1:18999/v1',
      model: 'model-organize',
      apiKey: null,
    }
    const fastConn = {
      baseUrl: 'http://127.0.0.1:18999/v1',
      model: 'model-fast',
      apiKey: null,
    }

    // 构造 4 组高相似查重簇 + 1 条带 2 个冲突目标的 reconcile + links + 超长全文常驻 boot_trim
    const clusterRows: ReturnType<typeof makeEntryRow>[] = []
    const vectorPairs: { entry_a: string; entry_b: string; sim: number }[] = []
    const shortIds = [
      'm-234ca2',
      'm-234cb2',
      'm-234ca3',
      'm-234cb3',
      'm-234ca4',
      'm-234cb4',
      'm-234ca5',
      'm-234cb5',
    ]
    for (let g = 0; g < 4; g++) {
      const a = makeEntryRow({
        id: `86000000-0000-4000-8000-0000000000${g * 2 + 1}a`,
        shortId: shortIds[g * 2]!,
        projects: [`proj-${g}`],
        content: `重复规范 A${g}`,
        verifiedAt: new Date('2026-10-01T00:00:00.000Z'),
        createdAt: new Date('2026-10-01T00:00:00.000Z'),
      })
      const b = makeEntryRow({
        id: `86000000-0000-4000-8000-0000000000${g * 2 + 2}b`,
        shortId: shortIds[g * 2 + 1]!,
        projects: [`proj-${g}`],
        content: `重复规范 B${g}`,
        verifiedAt: new Date('2026-10-01T00:00:00.000Z'),
        createdAt: new Date('2026-10-01T00:00:00.000Z'),
      })
      clusterRows.push(a, b)
      vectorPairs.push({ entry_a: a.id, entry_b: b.id, sim: 0.92 - g * 0.01 })
    }

    const recSeed = makeEntryRow({
      id: '86000000-0000-4000-8000-000000000091',
      shortId: 'm-234rs9',
      projects: ['proj-rec'],
      content: '最新网关端口已改为 8899。',
      verifiedAt: new Date('2026-11-26T00:00:00.000Z'),
      createdAt: new Date('2026-11-26T00:00:00.000Z'),
    })
    const recTarget1 = makeEntryRow({
      id: '86000000-0000-4000-8000-000000000092',
      shortId: 'm-234rt2',
      projects: ['proj-rec'],
      content: '旧网关端口 8800。',
      verifiedAt: new Date('2026-10-10T00:00:00.000Z'),
      createdAt: new Date('2026-10-10T00:00:00.000Z'),
    })
    const recTarget2 = makeEntryRow({
      id: '86000000-0000-4000-8000-000000000093',
      shortId: 'm-234rt3',
      projects: ['proj-rec'],
      content: '备用旧网关端口 8801。',
      verifiedAt: new Date('2026-10-11T00:00:00.000Z'),
      createdAt: new Date('2026-10-11T00:00:00.000Z'),
    })
    const oversizedPinned = makeEntryRow({
      id: '86000000-0000-4000-8000-000000000094',
      shortId: 'm-234bp9',
      projects: ['proj-boot'],
      isPinned: true,
      bootMode: 'full',
      content: '超长常驻参考手册内容。'.repeat(260),
      verifiedAt: new Date('2026-10-02T00:00:00.000Z'),
      createdAt: new Date('2026-10-02T00:00:00.000Z'),
    })

    // recSeed 与 recTarget1/recTarget2 中等相似（0.74/0.72）：同时产生 reconcile 与 links 候选
    vectorPairs.push(
      { entry_a: recSeed.id, entry_b: recTarget1.id, sim: 0.74 },
      { entry_a: recSeed.id, entry_b: recTarget2.id, sim: 0.72 },
    )

    const { db, insertedSuggestions } = makeFakeFunnelDb({
      allEntries: [...clusterRows, recSeed, recTarget1, recTarget2, oversizedPinned],
      vectorPairs,
    })

    const observedStages: string[] = []
    mockChatComplete.mockImplementation(async (_conn, _msgs, opts) => {
      const subStage = String(opts?.callContext?.subStage ?? '')
      observedStages.push(subStage)
      if (subStage === 'reconcile_locate') {
        return {
          content: JSON.stringify({
            conflicts: [
              {
                target_short_id: recTarget1.shortId,
                section_heading: null,
                conflict_reason: '端口 8800 已过期',
              },
              {
                target_short_id: recTarget2.shortId,
                section_heading: null,
                conflict_reason: '端口 8801 已过期',
              },
            ],
          }),
          promptTokens: 80,
          completionTokens: 30,
        }
      }
      if (subStage === 'reconcile_patch') {
        return {
          content: JSON.stringify({
            needed: true,
            old_text: '旧网关端口 8800。',
            new_text: '现行网关端口 8899。',
            change_summary: '更新端口至 8899',
            reason: `依据 ${recSeed.shortId} 更新`,
          }),
          promptTokens: 80,
          completionTokens: 30,
        }
      }
      return {
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 60,
        completionTokens: 10,
      }
    })

    const progressTicks: Array<{ processed: number; total: number }> = []
    // maxCalls=5：四非空阶段保底和为 cluster(1)+reconcile(2)+links(1)+boot_trim(1)=5，自由额度 0
    const fullOut = await runCrossMemoryFunnel(db, organizeConn, {
      fastConn,
      scope: 'full_corpus',
      maxCalls: 5,
      onProgress: (p) => progressTicks.push({ processed: p.processed, total: p.total }),
    })

    expect(fullOut.result.outcome).toBe('ok')
    // 4 个非空阶段全部执行，reconcile 第二次 patch 受保底隔离未抢占 links/boot_trim
    expect(observedStages).toEqual([
      'cluster',
      'reconcile_locate',
      'reconcile_patch',
      'links',
      'boot_trim',
    ])
    expect(insertedSuggestions).toHaveLength(1)
    expect(fullOut.scheduleSummary?.dynamicFloor).toBe(true)
    expect(fullOut.scheduleSummary?.callsUsed).toBe(5)
    expect(fullOut.scheduleSummary?.executedTasks).toBe(4)
    expect(fullOut.scheduleSummary?.stages.cluster.executedTasks).toBe(1)
    expect(fullOut.scheduleSummary?.stages.cluster.skippedByBudget).toBe(3)
    expect(fullOut.scheduleSummary?.stages.reconcile.executedCalls).toBe(2)
    expect(fullOut.scheduleSummary?.stages.links.executedTasks).toBe(1)
    expect(fullOut.scheduleSummary?.stages.boot_trim.executedTasks).toBe(1)
    expect(progressTicks.every((t) => t.processed <= t.total)).toBe(true)
    expect(progressTicks.at(-1)).toEqual({ processed: 4, total: 4 })

    // 对照：定向 + forceRegenerate（appliedOnly）关闭动态保底，严格按原线性优先级执行
    vi.clearAllMocks()
    mockDatabaseNow.mockResolvedValue(new Date('2026-11-27T01:00:00.000Z'))
    const { db: targetedDb } = makeFakeFunnelDb({
      allEntries: [...clusterRows, recSeed, recTarget1, recTarget2, oversizedPinned],
      vectorPairs,
    })
    const targetedStages: string[] = []
    mockChatComplete.mockImplementation(async (_conn, _msgs, opts) => {
      targetedStages.push(String(opts?.callContext?.subStage ?? ''))
      return {
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 50,
        completionTokens: 10,
      }
    })
    const targetedOut = await runCrossMemoryFunnel(targetedDb, organizeConn, {
      fastConn,
      scope: 'full_corpus',
      targetShortIds: [
        clusterRows[0]!.shortId,
        clusterRows[2]!.shortId,
        clusterRows[4]!.shortId,
        oversizedPinned.shortId,
      ],
      forceRegenerate: true,
      maxCalls: 3,
    })
    expect(targetedOut.scheduleSummary?.dynamicFloor).toBe(false)
    expect(targetedStages).toEqual(['cluster', 'cluster', 'cluster'])
    expect(targetedOut.scheduleSummary?.stages.boot_trim.executedTasks).toBe(0)
  })

  it('runCrossMemoryFunnel 查重簇提交补链覆盖全部 links 时即时释放保底给 reconcile 第二次补丁并收敛进度', async () => {
    const organizeConn = {
      baseUrl: 'http://127.0.0.1:18999/v1',
      model: 'model-organize',
      apiKey: null,
    }
    const fastConn = {
      baseUrl: 'http://127.0.0.1:18999/v1',
      model: 'model-fast',
      apiKey: null,
    }

    // 1 对高相似簇（同时因同项目生成双向 links 任务）+ 1 条命中 2 冲突的 reconcile（不设同项目避免额外 links）
    const cA = makeEntryRow({
      id: '87000000-0000-4000-8000-000000000001',
      shortId: 'm-234ka2',
      projects: ['proj-k'],
      content: '重复条目甲。',
      verifiedAt: new Date('2026-10-01T00:00:00.000Z'),
      createdAt: new Date('2026-10-01T00:00:00.000Z'),
    })
    const cB = makeEntryRow({
      id: '87000000-0000-4000-8000-000000000002',
      shortId: 'm-234kb2',
      projects: ['proj-k'],
      content: '重复条目乙。',
      verifiedAt: new Date('2026-10-01T00:00:00.000Z'),
      createdAt: new Date('2026-10-01T00:00:00.000Z'),
    })
    const rSeed = makeEntryRow({
      id: '87000000-0000-4000-8000-000000000003',
      shortId: 'm-234rs7',
      projects: [],
      content: '最新端口已改为 9900。',
      verifiedAt: new Date('2026-11-26T00:00:00.000Z'),
      createdAt: new Date('2026-11-26T00:00:00.000Z'),
    })
    const rT1 = makeEntryRow({
      id: '87000000-0000-4000-8000-000000000004',
      shortId: 'm-234rt7',
      projects: [],
      content: '旧端口 9800。',
      verifiedAt: new Date('2026-10-10T00:00:00.000Z'),
      createdAt: new Date('2026-10-10T00:00:00.000Z'),
    })
    const rT2 = makeEntryRow({
      id: '87000000-0000-4000-8000-000000000005',
      shortId: 'm-234rt8',
      projects: [],
      content: '备用旧端口 9801。',
      verifiedAt: new Date('2026-10-11T00:00:00.000Z'),
      createdAt: new Date('2026-10-11T00:00:00.000Z'),
    })

    // cA<->cB (0.91 -> cluster + 同项目生成 cA->cB & cB->cA 两条 links); rSeed->rT1/rT2 (0.67/0.66 -> 仅 reconcile，不进 links)
    const vectorPairs = [
      { entry_a: cA.id, entry_b: cB.id, sim: 0.91 },
      { entry_a: rSeed.id, entry_b: rT1.id, sim: 0.67 },
      { entry_a: rSeed.id, entry_b: rT2.id, sim: 0.66 },
    ]
    const { db, insertedSuggestions } = makeFakeFunnelDb({
      allEntries: [cA, cB, rSeed, rT1, rT2],
      vectorPairs,
    })

    const stages: string[] = []
    let patchIdx = 0
    mockChatComplete.mockImplementation(async (_conn, _msgs, opts) => {
      const subStage = String(opts?.callContext?.subStage ?? '')
      stages.push(subStage)
      if (subStage === 'cluster') {
        // 查重簇返回双向补链，一次性覆盖 cA->cB 与 cB->cA 两条待审 links 任务
        return {
          content: JSON.stringify({
            suggestions: [
              {
                kind: 'link_entries',
                target_short_ids: [cA.shortId],
                links: [{ target_short_id: cB.shortId, relation: '互补' }],
                reason: '互补关联',
              },
              {
                kind: 'link_entries',
                target_short_ids: [cB.shortId],
                links: [{ target_short_id: cA.shortId, relation: '互补' }],
                reason: '互补关联',
              },
            ],
          }),
          promptTokens: 60,
          completionTokens: 40,
        }
      }
      if (subStage === 'reconcile_locate') {
        return {
          content: JSON.stringify({
            conflicts: [
              {
                target_short_id: rT1.shortId,
                section_heading: null,
                conflict_reason: '旧端口 9800 过期',
              },
              {
                target_short_id: rT2.shortId,
                section_heading: null,
                conflict_reason: '备用端口 9801 过期',
              },
            ],
          }),
          promptTokens: 60,
          completionTokens: 40,
        }
      }
      patchIdx++
      return {
        content: JSON.stringify({
          needed: true,
          old_text: patchIdx === 1 ? '旧端口 9800。' : '备用旧端口 9801。',
          new_text: patchIdx === 1 ? '现行端口 9900。' : '备用现行端口 9900。',
          change_summary: '更新端口',
          reason: `依据 ${rSeed.shortId} 更新`,
        }),
        promptTokens: 60,
        completionTokens: 40,
      }
    })

    // maxCalls=4：初始保底 cluster(1)+reconcile(2)+links(1)=4（自由=0）；
    // cluster 覆盖全部 2 条 links 后释放保底，reconcile 必须跑满 2 次 patch（共 4/4 调用、4 条建议）
    const ticks: Array<{ processed: number; total: number }> = []
    const out = await runCrossMemoryFunnel(db, organizeConn, {
      fastConn,
      scope: 'full_corpus',
      maxCalls: 4,
      onProgress: (p) => ticks.push({ processed: p.processed, total: p.total }),
    })

    expect(out.result.outcome).toBe('ok')
    expect(stages).toEqual(['cluster', 'reconcile_locate', 'reconcile_patch', 'reconcile_patch'])
    expect(insertedSuggestions).toHaveLength(4)
    expect(out.scheduleSummary?.callsUsed).toBe(4)
    expect(out.scheduleSummary?.stages.links.skippedByCoverage).toBe(2)
    expect(out.scheduleSummary?.stages.links.executedTasks).toBe(0)
    expect(ticks.at(-1)).toEqual({ processed: 2, total: 2 })
    for (let i = 1; i < ticks.length; i++) {
      expect(ticks[i]!.total).toBeLessThanOrEqual(ticks[i - 1]!.total)
    }

    // 末尾覆盖跳过收敛：仅 1 个 cluster 覆盖全部 2 条 links（无 reconcile），结束进度必须收敛至 1/1 而非 1/3
    vi.clearAllMocks()
    mockDatabaseNow.mockResolvedValue(new Date('2026-11-27T01:00:00.000Z'))
    const { db: tailDb } = makeFakeFunnelDb({
      allEntries: [cA, cB],
      vectorPairs: [{ entry_a: cA.id, entry_b: cB.id, sim: 0.91 }],
    })
    mockChatComplete.mockResolvedValueOnce({
      content: JSON.stringify({
        suggestions: [
          {
            kind: 'link_entries',
            target_short_ids: [cA.shortId],
            links: [{ target_short_id: cB.shortId, relation: '互补' }],
            reason: '互补关联',
          },
          {
            kind: 'link_entries',
            target_short_ids: [cB.shortId],
            links: [{ target_short_id: cA.shortId, relation: '互补' }],
            reason: '互补关联',
          },
        ],
      }),
      promptTokens: 60,
      completionTokens: 40,
    })
    const tailTicks: Array<{ processed: number; total: number }> = []
    const tailOut = await runCrossMemoryFunnel(tailDb, organizeConn, {
      fastConn,
      scope: 'full_corpus',
      maxCalls: 4,
      onProgress: (p) => tailTicks.push({ processed: p.processed, total: p.total }),
    })
    expect(tailOut.result.outcome).toBe('ok')
    expect(tailOut.scheduleSummary?.stages.links.skippedByCoverage).toBe(2)
    expect(tailTicks.at(-1)).toEqual({ processed: 1, total: 1 })
  })
})
