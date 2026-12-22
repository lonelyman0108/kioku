import { SingleCrossCheckResponse } from '@kioku/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Db } from '../../db/client'
import { dreamSuggestions, entries, entryLinks } from '../../db/schema'
import { ModelClientError } from '../../models/client'

const {
  mockLoadResolvedModel,
  mockLoadResolvedChatSlots,
  mockRecordDreamRun,
  mockLoadDreamFailedCooldown,
  mockUpdateDreamFailedCooldown,
  mockLoadTidyCheckedVersions,
  mockMergeTidyCheckedVersions,
  mockChatComplete,
  mockDatabaseNow,
  mockWithTx,
} = vi.hoisted(() => ({
  mockLoadResolvedModel: vi.fn(),
  mockLoadResolvedChatSlots: vi.fn(),
  mockRecordDreamRun: vi.fn(),
  mockLoadDreamFailedCooldown: vi.fn(),
  mockUpdateDreamFailedCooldown: vi.fn(),
  mockLoadTidyCheckedVersions: vi.fn(),
  mockMergeTidyCheckedVersions: vi.fn(),
  mockChatComplete: vi.fn(),
  mockDatabaseNow: vi.fn(),
  mockWithTx: vi.fn(),
}))

vi.mock('../../models/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../models/store')>()
  return {
    ...actual,
    loadResolvedModelForSlot: mockLoadResolvedModel,
    loadResolvedChatSlots: async (...args: unknown[]) => {
      if (
        mockLoadResolvedChatSlots.getMockImplementation() ||
        mockLoadResolvedChatSlots.mock.calls.length > 0
      ) {
        return mockLoadResolvedChatSlots(...args)
      }
      const conn = await mockLoadResolvedModel()
      return { fast: conn, organize: conn }
    },
    recordDreamRun: mockRecordDreamRun,
    loadDreamFailedCooldown: mockLoadDreamFailedCooldown,
    updateDreamFailedCooldown: mockUpdateDreamFailedCooldown,
    loadTidyCheckedVersions: mockLoadTidyCheckedVersions,
    mergeTidyCheckedVersions: mockMergeTidyCheckedVersions,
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
    withTx: mockWithTx,
  }
})

import {
  applyDreamFailedCooldownUpdate,
  DREAM_FAILED_COOLDOWN_MS,
  parseDreamFailedCooldown,
} from '../../models/store'
import { buildUniqueSlugIndex } from '../../memory/hygieneSweep'
import { runSingleCrossCheck } from '../crossMemory'
import { BatchResilienceGuard, runDream, tryBuildDeterministicTidyProposal } from '../dream'

type EntryRow = typeof entries.$inferSelect

function makeEntryRow(overrides: Partial<EntryRow> & Pick<EntryRow, 'id' | 'shortId'>): EntryRow {
  const now = new Date('2026-11-27T00:00:00.000Z')
  return {
    kind: 'entry',
    title: '测试记忆',
    summary: '简短概要',
    content: '这是用于验证单条查重容错逻辑的正文内容。',
    disclosure: null,
    isPinned: false,
    bootMode: 'none',
    envs: [],
    realms: ['work'],
    projects: ['kioku'],
    runtimes: [],
    topics: ['architecture', 'testing'],
    searchTags: '',
    validTo: null,
    verifiedAt: null,
    lastChangeSummary: null,
    version: 2,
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

function makeFakeCrossCheckDb(target: EntryRow, neighbor: EntryRow): Db {
  let entryQueryIndex = 0
  const select = () => ({
    from: (table: unknown) => {
      if (table === entries) {
        const idx = entryQueryIndex++
        if (idx === 0) {
          return {
            where: () => ({
              limit: () => Promise.resolve([target]),
            }),
          }
        }
        return {
          where: () => ({
            orderBy: () => Promise.resolve([target, neighbor]),
          }),
        }
      }
      if (table === entryLinks) {
        return {
          where: () => Promise.resolve([]),
        }
      }
      if (table === dreamSuggestions) {
        const result = Promise.resolve([])
        return Object.assign(result, {
          where: () =>
            Object.assign(Promise.resolve([]), {
              orderBy: () => ({
                limit: () => Promise.resolve([]),
              }),
            }),
        })
      }
      return Promise.resolve([])
    },
  })

  return {
    select,
    execute: () => Promise.resolve([{ entry_a: target.id, entry_b: neighbor.id, sim: 0.9 }]),
  } as unknown as Db
}

describe('整理容错落库与单条查重部分失败告警', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockLoadResolvedChatSlots.mockReset()
    mockLoadDreamFailedCooldown.mockResolvedValue({})
    mockUpdateDreamFailedCooldown.mockResolvedValue(undefined)
    mockLoadTidyCheckedVersions.mockResolvedValue({})
    mockMergeTidyCheckedVersions.mockResolvedValue(undefined)
    mockRecordDreamRun.mockResolvedValue(undefined)
  })

  it('loadResolvedModelForSlot 抛错时 runDream 仍通过 recordDreamRun 落库失败状态', async () => {
    mockLoadResolvedModel.mockRejectedValueOnce(new Error('无法解密已保存的对话模型密钥'))
    mockRecordDreamRun.mockResolvedValueOnce(undefined)

    const result = await runDream({} as Db, null, {
      runId: 'dream-load-err',
      trigger: 'manual',
      mode: 'tidy',
    })

    expect(result).toEqual({
      mode: 'tidy',
      outcome: 'failed',
      considered: 0,
      suggested: 0,
      error: '无法解密已保存的对话模型密钥',
      failedItems: [],
      retriedCount: 0,
      abortedReason: null,
    })
    expect(mockRecordDreamRun).toHaveBeenCalledTimes(1)
    expect(mockRecordDreamRun).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: 'dream-load-err',
        trigger: 'manual',
        mode: 'tidy',
        outcome: 'failed',
        error: '无法解密已保存的对话模型密钥',
      }),
    )
  })

  it('runSingleCrossCheck 在部分子任务截断失败时返回去重 warnings，全部成功时不附带 warnings', async () => {
    const target = makeEntryRow({
      id: '11111111-1111-4111-8111-111111111111',
      shortId: 'm-234aaa',
      title: '前端构建规范',
    })
    const neighbor = makeEntryRow({
      id: '22222222-2222-4222-8222-222222222222',
      shortId: 'm-234bbb',
      title: '前端构建与发布说明',
    })

    mockDatabaseNow.mockResolvedValue(new Date('2026-11-27T01:00:00.000Z'))
    mockLoadResolvedModel.mockResolvedValue({
      baseUrl: 'http://127.0.0.1:18999/v1',
      model: 'test-chat',
      apiKey: null,
    })

    // 簇审阅失败（写入 2 条同因失败明细），双链巡检成功，整体为 partial 且 warnings 去重
    mockChatComplete
      .mockRejectedValueOnce(
        new ModelClientError('对话模型输出达到长度上限被截断', {
          category: 'length_limit',
          retryable: false,
        }),
      )
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 100,
        completionTokens: 20,
      })

    const partialRes = await runSingleCrossCheck(
      makeFakeCrossCheckDb(target, neighbor),
      null,
      target.shortId,
    )
    const parsedPartial = SingleCrossCheckResponse.parse(partialRes)
    expect(parsedPartial.consideredNeighbors).toBe(1)
    expect(parsedPartial.warnings).toEqual(['对话模型输出达到长度上限被截断'])

    mockChatComplete
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 100,
        completionTokens: 20,
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 80,
        completionTokens: 15,
      })

    const okRes = await runSingleCrossCheck(
      makeFakeCrossCheckDb(target, neighbor),
      null,
      target.shortId,
    )
    const parsedOk = SingleCrossCheckResponse.parse(okRes)
    expect(parsedOk.warnings).toBeUndefined()
  })

  it('BatchResilienceGuard 支持连续截断/超时熔断与上游 503/server 过载降并发退避', async () => {
    // 1. 连续 3 次 length_limit / timeout 触发本轮中止，但不是致命账号故障（不取消无关队列任务）
    const guard = new BatchResilienceGuard(10)
    guard.recordFailure(
      new ModelClientError('截断 1', {
        category: 'length_limit',
        retryable: false,
        outputChars: 0,
      }),
    )
    guard.recordFailure(new ModelClientError('超时 2', { category: 'timeout', retryable: true }))
    expect(guard.isAborted).toBe(false)

    // 中间成功一次即清零连续计数
    guard.recordSuccess()
    guard.recordFailure(new ModelClientError('超时 1', { category: 'timeout', retryable: true }))
    guard.recordFailure(
      new ModelClientError('截断 2', {
        category: 'length_limit',
        retryable: false,
        outputChars: 0,
      }),
    )
    expect(guard.isAborted).toBe(false)
    guard.recordFailure(new ModelClientError('超时 3', { category: 'timeout', retryable: true }))
    expect(guard.isAborted).toBe(true)
    expect(guard.abortedReason).toContain('连续 3 次')
    expect(guard.isQueueFatalAbort(0)).toBe(false)

    // 2. server (503) 与 rate_limit (429) 同样触发降并发退让与共享冷却
    const overloadGuard = new BatchResilienceGuard(20)
    expect(overloadGuard.isThrottled).toBe(false)
    const start = Date.now()
    overloadGuard.recordFailure(
      new ModelClientError('HTTP 503 overloaded', {
        category: 'server',
        status: 503,
        retryAfterMs: 30,
        retryable: true,
      }),
    )
    expect(overloadGuard.isThrottled).toBe(true)
    expect(overloadGuard.isAborted).toBe(false)
    await overloadGuard.waitIfCooling()
    expect(Date.now() - start).toBeGreaterThanOrEqual(20)
  })

  it('dream_failed_cooldown 过滤过期项、版本变更自动失效、成功自动清理且封顶 500 条', () => {
    const baseNow = Date.parse('2026-11-29T10:00:00.000Z')
    const parsed = parseDreamFailedCooldown(
      {
        expired: { version: 1, retryAfter: '2026-11-29T09:59:59.000Z' },
        active: { version: 2, retryAfter: '2026-11-29T16:00:00.000Z' },
        corrupt: { version: 0, retryAfter: '2026-11-29T16:00:00.000Z' },
      },
      baseNow,
    )
    expect(Object.keys(parsed)).toEqual(['active'])
    expect(parsed.active?.version).toBe(2)
    // 过期后再次解析会自动过滤
    expect(parseDreamFailedCooldown(parsed, Date.parse('2026-11-29T16:00:01.000Z'))).toEqual({})

    // 新增失败项 + 清理成功项
    const updated = applyDreamFailedCooldownUpdate(parsed, {
      failed: [{ id: 'bad-1', version: 4 }],
      clearedIds: ['active'],
      nowMs: baseNow,
    })
    expect(updated.changed).toBe(true)
    expect(updated.next.active).toBeUndefined()
    expect(updated.next['bad-1']).toEqual({
      version: 4,
      retryAfter: new Date(baseNow + DREAM_FAILED_COOLDOWN_MS).toISOString(),
    })

    // 超出 500 条上限时按最早到期顺序淘汰旧项
    const many: Record<string, { version: number; retryAfter: string }> = {}
    for (let i = 0; i < 505; i++) {
      many[`e-${i}`] = {
        version: 1,
        retryAfter: new Date(baseNow + (i + 1) * 60_000).toISOString(),
      }
    }
    const trimmed = applyDreamFailedCooldownUpdate(many, { nowMs: baseNow })
    expect(Object.keys(trimmed.next)).toHaveLength(500)
    expect(trimmed.next['e-0']).toBeUndefined()
    expect(trimmed.next['e-4']).toBeUndefined()
    expect(trimmed.next['e-5']).toBeDefined()
    expect(trimmed.next['e-504']).toBeDefined()
  })

  it('tryBuildDeterministicTidyProposal 仅对纯确定性卫生问题生成零模型建议，缺概要/触发场景或含其他问题时交由模型', () => {
    const targetEntry = makeEntryRow({
      id: '33333333-3333-4333-8333-333333333333',
      shortId: 'm-234tgt',
      title: '数据库备份手册',
      topics: ['postgres-backup'],
      realms: [],
    })
    const slugIndex = buildUniqueSlugIndex([targetEntry])

    // 1. 仅命中重复首行标题 + 旧关键词行 + 可唯一解析的旧路径，且概要与触发场景完备 -> 命中确定性快路径
    const deterministicRow = makeEntryRow({
      id: '44444444-4444-4444-8444-444444444444',
      shortId: 'm-234det',
      title: '服务端部署规范',
      summary: '说明服务端构建、端口与备份关联。',
      disclosure: '排查部署或维护服务端配置时查阅',
      content: [
        '# 服务端部署规范',
        '',
        '请先阅读 [[postgres-backup]] 并保留 {{cred:deploy-key}}。',
        'Glossary keywords: deploy, ops',
      ].join('\n'),
      bootMode: 'none',
    })
    const proposal = tryBuildDeterministicTidyProposal(deterministicRow, slugIndex)
    expect(proposal).not.toBeNull()
    expect(proposal?.kind).toBe('tidy')
    expect(proposal?.proposedContent).toContain('[[m-234tgt]]')
    expect(proposal?.proposedContent).not.toContain('[[m-234tgt|')
    expect(proposal?.proposedContent).toContain('{{cred:deploy-key}}')
    expect(proposal?.proposedContent).not.toContain('# 服务端部署规范')
    expect(proposal?.proposedContent).not.toContain('Glossary keywords:')

    // 2. 缺 summary 或 none/index 缺 disclosure -> 返回 null 交由模型补全
    expect(
      tryBuildDeterministicTidyProposal({ ...deterministicRow, summary: null }, slugIndex),
    ).toBeNull()
    expect(
      tryBuildDeterministicTidyProposal({ ...deterministicRow, disclosure: null }, slugIndex),
    ).toBeNull()
    // bootMode=full 不强制要求 disclosure -> 允许走零模型快路径
    expect(
      tryBuildDeterministicTidyProposal(
        { ...deterministicRow, bootMode: 'full', isPinned: true, disclosure: null },
        slugIndex,
      ),
    ).not.toBeNull()

    // 3. 仍含脏标题、超标主题、更新日志或未解析旧路径 -> 返回 null 交由模型处理
    expect(
      tryBuildDeterministicTidyProposal(
        { ...deterministicRow, title: '服务端部署规范（2026-10-01 记录）' },
        slugIndex,
      ),
    ).toBeNull()
    expect(
      tryBuildDeterministicTidyProposal(
        {
          ...deterministicRow,
          topics: ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9'],
        },
        slugIndex,
      ),
    ).toBeNull()
    expect(
      tryBuildDeterministicTidyProposal(
        {
          ...deterministicRow,
          content: `${deterministicRow.content}\n## 更新日志\n- 2026-10-01 调整端口`,
        },
        slugIndex,
      ),
    ).toBeNull()
    expect(
      tryBuildDeterministicTidyProposal(
        { ...deterministicRow, content: '# 服务端部署规范\n\n参考 [[unknown-slug]]。' },
        slugIndex,
      ),
    ).toBeNull()
    // 4. 确定性快路径若检测到明文密钥特征，仍填充脱敏后的 secretWarnings（不放行批量快速采纳）
    const fakeToken = `kioku_${'TestDummySecretValue987654'}`
    const secretProposal = tryBuildDeterministicTidyProposal(
      {
        ...deterministicRow,
        content: `# 服务端部署规范\n\n临时记录密钥：${fakeToken}。`,
      },
      slugIndex,
    )
    expect(secretProposal).not.toBeNull()
    expect(secretProposal?.secretWarnings?.length).toBeGreaterThan(0)
    expect(secretProposal?.secretWarnings?.[0]?.location).toBeTruthy()
    expect(JSON.stringify(secretProposal?.secretWarnings)).not.toContain(fakeToken)
  })

  it('runDream 在 tidy 确定性快路径零模型入库、repair_json 下沉 fast 槽位、且 standard 0 字截断不拆批并写冷却', async () => {
    const orgConn = {
      baseUrl: 'http://127.0.0.1:18999/v1',
      model: 'org-model',
      apiKey: null,
      enabled: true,
      reasoningEffort: 'high' as const,
    }
    const fastConn = {
      baseUrl: 'http://127.0.0.1:18999/v1',
      model: 'fast-model',
      apiKey: null,
      enabled: true,
      reasoningEffort: 'off' as const,
    }
    mockLoadResolvedChatSlots.mockImplementation(async () => ({
      organize: orgConn,
      fast: fastConn,
    }))

    // 1. tidy 模式：确定性候选直接落 pending 建议且不提前推进水位，全程 0 次 LLM 调用
    const detEntry = makeEntryRow({
      id: '55555555-5555-4555-8555-555555555555',
      shortId: 'm-234d01',
      title: '缓存目录规范',
      summary: '规定本地缓存存放位置。',
      disclosure: '调整本地缓存目录时查阅',
      content: '# 缓存目录规范\n\n缓存统一放在 /var/cache/kioku。',
      version: 2,
    })
    const insertedProposals: unknown[] = []
    mockWithTx.mockImplementation(async (_db: unknown, fn: (tx: unknown, now: Date) => unknown) => {
      const tx = {
        select: () => ({
          from: (table: unknown) => {
            if (table === entries) {
              return {
                where: () => ({
                  orderBy: () => ({
                    for: async () => [
                      {
                        id: detEntry.id,
                        shortId: detEntry.shortId,
                        kind: detEntry.kind,
                        version: detEntry.version,
                        dreamCheckedVersion: detEntry.dreamCheckedVersion,
                        deletedAt: null,
                        validTo: null,
                      },
                    ],
                  }),
                }),
              }
            }
            return {
              where: () => ({
                limit: async () => [],
                orderBy: () => ({
                  for: async () => [],
                }),
              }),
            }
          },
        }),
        update: () => ({
          set: () => ({
            where: async () => [],
          }),
        }),
        insert: () => ({
          values: (val: unknown) => {
            insertedProposals.push(val)
            return {
              onConflictDoNothing: () => ({
                returning: async () => [{ id: 'sug-det-1' }],
              }),
            }
          },
        }),
      }
      return fn(tx, new Date('2026-11-29T10:00:00.000Z'))
    })

    let tidyEntryQuery = 0
    const tidyDb = {
      select: () => ({
        from: (table: unknown) => {
          if (table === entries) {
            tidyEntryQuery++
            return {
              where: () => ({
                orderBy: async () => (tidyEntryQuery === 1 ? [detEntry] : []),
              }),
            }
          }
          if (table === dreamSuggestions) {
            return {
              where: async () => [],
            }
          }
          return { where: async () => [] }
        },
      }),
      execute: async () => [],
    } as unknown as Db

    const tidyRes = await runDream(tidyDb, null, {
      runId: 'tidy-det-fastpath',
      trigger: 'manual',
      mode: 'tidy',
    })
    expect(tidyRes.outcome).toBe('ok')
    expect(tidyRes.considered).toBe(1)
    expect(tidyRes.suggested).toBe(1)
    expect(mockChatComplete).not.toHaveBeenCalled()
    expect(insertedProposals).toHaveLength(1)
    expect(mockMergeTidyCheckedVersions).not.toHaveBeenCalled()

    // 2. standard 模式：repair_json 走 fast 槽位，且 outputChars=0 截断不二分并落冷却表
    vi.clearAllMocks()
    mockLoadResolvedChatSlots.mockImplementation(async () => ({
      organize: orgConn,
      fast: fastConn,
    }))
    mockLoadDreamFailedCooldown.mockResolvedValue({})
    mockUpdateDreamFailedCooldown.mockResolvedValue(undefined)
    mockRecordDreamRun.mockResolvedValue(undefined)

    const e1 = makeEntryRow({
      id: '66666666-6666-4666-8666-666666666661',
      shortId: 'm-234s01',
      title: '增量词条甲',
      version: 3,
    })
    const e2 = makeEntryRow({
      id: '66666666-6666-4666-8666-666666666662',
      shortId: 'm-234s02',
      title: '增量词条乙',
      version: 4,
    })

    const makeStandardDb = (batchRows: EntryRow[]) => {
      let entriesSelectCount = 0
      const execute = async () => []
      const fakeDb = {
        select: () => ({
          from: (table: unknown) => {
            if (table === entries) {
              entriesSelectCount++
              if (entriesSelectCount === 1) {
                return { where: async () => [{ total: batchRows.length }] }
              }
              if (entriesSelectCount === 2) {
                return {
                  where: () => ({
                    orderBy: () => ({
                      limit: async () => (batchRows.length ? [batchRows[0]] : []),
                    }),
                  }),
                }
              }
              if (entriesSelectCount === 3) {
                return {
                  where: () => ({
                    orderBy: () => ({
                      limit: async () => batchRows.slice(1),
                    }),
                  }),
                }
              }
              return {
                where: () => ({
                  orderBy: () => ({
                    limit: async () => [],
                    for: async () => batchRows,
                  }),
                }),
              }
            }
            if (table === entryLinks) {
              return {
                where: () => {
                  const res = Promise.resolve([])
                  return Object.assign(res, { limit: () => Promise.resolve([]) })
                },
              }
            }
            if (table === dreamSuggestions) {
              return { where: async () => [] }
            }
            return { where: async () => [] }
          },
        }),
        execute,
        update: () => ({ set: () => ({ where: async () => [] }) }),
      } as unknown as Db
      mockWithTx.mockImplementation(async (_db: unknown, fn: (tx: unknown, now: Date) => unknown) =>
        fn(fakeDb, new Date('2026-11-29T10:00:00.000Z')),
      )
      return fakeDb
    }

    // 2a. 主调用坏 JSON -> repair_json 走 fastConn 且 taskKind='fast'
    mockChatComplete
      .mockResolvedValueOnce({ content: '{not-json', promptTokens: 50, completionTokens: 10 })
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 50,
        completionTokens: 10,
      })

    const repairRes = await runDream(makeStandardDb([e1]), null, {
      runId: 'std-repair-fast',
      trigger: 'manual',
      mode: 'standard',
    })
    expect(repairRes.outcome).toBe('ok')
    expect(mockChatComplete).toHaveBeenCalledTimes(2)
    expect(mockChatComplete.mock.calls[0]?.[0]).toBe(orgConn)
    expect(mockChatComplete.mock.calls[0]?.[2]).toMatchObject({ taskKind: 'organize' })
    expect(mockChatComplete.mock.calls[1]?.[0]).toBe(fastConn)
    expect(mockChatComplete.mock.calls[1]?.[2]).toMatchObject({
      taskKind: 'fast',
      callContext: expect.objectContaining({ subStage: 'repair_json' }),
    })

    // 2b. 2 条批次遇 outputChars=0 截断：high 自动降档 medium 重试 1 次（绝不拆批），仍截断则 2 条均写入冷却表
    vi.clearAllMocks()
    mockLoadResolvedChatSlots.mockImplementation(async () => ({
      organize: orgConn,
      fast: fastConn,
    }))
    mockLoadDreamFailedCooldown.mockResolvedValue({})
    mockUpdateDreamFailedCooldown.mockResolvedValue(undefined)
    mockRecordDreamRun.mockResolvedValue(undefined)

    mockChatComplete.mockRejectedValue(
      new ModelClientError('对话模型思考耗尽输出上限且未产出正文', {
        category: 'length_limit',
        retryable: false,
        outputChars: 0,
      }),
    )

    const zeroCutRes = await runDream(makeStandardDb([e1, e2]), null, {
      runId: 'std-zero-cut',
      trigger: 'manual',
      mode: 'standard',
    })
    expect(zeroCutRes.outcome).toBe('failed')
    expect(mockChatComplete).toHaveBeenCalledTimes(2)
    expect(mockChatComplete.mock.calls[0]?.[2]).toMatchObject({ maxTokens: 24_576 })
    expect(mockChatComplete.mock.calls[0]?.[2]?.reasoningEffort).toBeUndefined()
    expect(mockChatComplete.mock.calls[1]?.[2]).toMatchObject({
      maxTokens: 24_576,
      reasoningEffort: 'medium',
    })
    expect(zeroCutRes.failedItems.map((i) => i.shortId)).toEqual([e1.shortId, e2.shortId])
    expect(mockUpdateDreamFailedCooldown).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        failed: [
          { id: e1.id, version: e1.version },
          { id: e2.id, version: e2.version },
        ],
      }),
    )

    // 2b-ii. xhigh 遇 length_limit 自动降档恢复（xhigh -> high -> medium）且不触发拆批，medium 遇截断仅调用 1 次
    vi.clearAllMocks()
    const xhighConn = { ...orgConn, reasoningEffort: 'xhigh' as const }
    mockLoadResolvedChatSlots.mockImplementation(async () => ({
      organize: xhighConn,
      fast: fastConn,
    }))
    mockLoadDreamFailedCooldown.mockResolvedValue({})
    mockUpdateDreamFailedCooldown.mockResolvedValue(undefined)
    mockRecordDreamRun.mockResolvedValue(undefined)
    mockChatComplete
      .mockRejectedValueOnce(
        new ModelClientError('思考耗尽', {
          category: 'length_limit',
          retryable: false,
          outputChars: 0,
        }),
      )
      .mockResolvedValueOnce({
        content: JSON.stringify({ suggestions: [] }),
        promptTokens: 100,
        completionTokens: 40,
      })

    const recoveredStepDown = await runDream(makeStandardDb([e1, e2]), null, {
      runId: 'std-xhigh-stepdown-ok',
      trigger: 'manual',
      mode: 'standard',
    })
    expect(recoveredStepDown.outcome).toBe('ok')
    expect(recoveredStepDown.retriedCount).toBe(1)
    expect(mockChatComplete).toHaveBeenCalledTimes(2)
    expect(mockChatComplete.mock.calls[1]?.[2]).toMatchObject({
      reasoningEffort: 'high',
      maxTokens: 24_576,
    })

    vi.clearAllMocks()
    const mediumConn = { ...orgConn, reasoningEffort: 'medium' as const }
    mockLoadResolvedChatSlots.mockImplementation(async () => ({
      organize: mediumConn,
      fast: fastConn,
    }))
    mockLoadDreamFailedCooldown.mockResolvedValue({})
    mockUpdateDreamFailedCooldown.mockResolvedValue(undefined)
    mockRecordDreamRun.mockResolvedValue(undefined)
    mockChatComplete.mockRejectedValue(
      new ModelClientError('思考耗尽', {
        category: 'length_limit',
        retryable: false,
        outputChars: 0,
      }),
    )

    const mediumZeroRes = await runDream(makeStandardDb([e1, e2]), null, {
      runId: 'std-medium-zero-cut',
      trigger: 'manual',
      mode: 'standard',
    })
    expect(mediumZeroRes.outcome).toBe('failed')
    expect(mockChatComplete).toHaveBeenCalledTimes(1)
    expect(mockChatComplete.mock.calls[0]?.[2]).toMatchObject({ maxTokens: 16_384 })

    // 2c. 队列超时信号（TimeoutError）中止时记录超时失败而非手动取消
    vi.clearAllMocks()
    mockLoadResolvedChatSlots.mockImplementation(async () => ({
      organize: orgConn,
      fast: fastConn,
    }))
    mockLoadDreamFailedCooldown.mockResolvedValue({})
    mockRecordDreamRun.mockResolvedValue(undefined)
    const timeoutController = new AbortController()
    const timeoutErr = new Error('The operation was aborted due to timeout')
    timeoutErr.name = 'TimeoutError'
    timeoutController.abort(timeoutErr)

    const timeoutRes = await runDream(makeStandardDb([e1]), null, {
      runId: 'std-timeout-abort',
      trigger: 'scheduled',
      mode: 'standard',
      signal: timeoutController.signal,
    })
    expect(timeoutRes.outcome).toBe('failed')
    expect(timeoutRes.abortedReason).toContain('超时')

    // 2d. 瞬时网络/限流/服务端 5xx/流中断错误不写入 6 小时失败冷却表
    vi.clearAllMocks()
    mockLoadResolvedChatSlots.mockImplementation(async () => ({
      organize: orgConn,
      fast: fastConn,
    }))
    mockLoadDreamFailedCooldown.mockResolvedValue({})
    mockUpdateDreamFailedCooldown.mockResolvedValue(undefined)
    mockRecordDreamRun.mockResolvedValue(undefined)
    mockChatComplete.mockRejectedValue(
      new ModelClientError('上游服务过载', {
        category: 'server',
        status: 503,
        retryable: true,
      }),
    )

    const transientRes = await runDream(makeStandardDb([e1]), null, {
      runId: 'std-transient-503',
      trigger: 'manual',
      mode: 'standard',
      retryBaseMs: 1,
      cooldownFallbackMs: 1,
    })
    expect(transientRes.outcome).toBe('failed')
    expect(mockUpdateDreamFailedCooldown).not.toHaveBeenCalled()
  })
})
