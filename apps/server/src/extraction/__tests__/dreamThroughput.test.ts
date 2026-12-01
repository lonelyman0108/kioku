import { describe, expect, it } from 'vitest'

import { ModelClientError } from '../../models/client'
import {
  buildStandardDreamMessages,
  computeStandardSuggestionLimit,
  DEFAULT_STANDARD_MAX_CALLS,
  executeStandardBatchWithSplit,
  isSplittableBatchError,
  MAX_BATCH_WEIGHT,
  MAX_STANDARD_SUBCALLS_PER_RUN,
  packWeightedSameRealmBatch,
  resolveStandardRunPlan,
  STANDARD_DRAIN_MAX_CALLS,
  STANDARD_DRAIN_MAX_SUBCALLS,
  STANDARD_DRAIN_SOFT_WALL_MS,
} from '../dreamBatch'
import { checkDreamEnqueueConflict, resolveDreamTargetCount } from '../dreamCatchup'
import {
  buildSeedFtsText,
  interleaveSeedHitsRoundRobin,
  resolveMaxNeighborsPerCall,
} from '../dreamNeighbors'
import {
  applyRecordedDreamRuns,
  DEFAULT_DREAM_STATE,
  evaluateStandardCatchup,
  parseStoredDreamState,
  RECENT_RUNS_LIMIT,
  shouldAdvanceModeScheduleClock,
  type StoredDreamState,
} from '../dreamSchedule'

function makeBatchRow(
  id: string,
  kind: 'entry' | 'episode',
  overrides: {
    realms?: string[]
    title?: string
    content?: string
    summary?: string | null
    disclosure?: string | null
  } = {},
) {
  return {
    id,
    kind,
    title: overrides.title ?? `标题 ${id}`,
    summary: overrides.summary ?? null,
    content: overrides.content ?? '常规正文内容。',
    disclosure: overrides.disclosure ?? null,
    realms: overrides.realms ?? ['personal'],
  }
}

describe('整理引擎权重装批、动态建议上限、近邻交错、追赶熔断与队列包容去重', () => {
  it('packWeightedSameRealmBatch 按权重槽（entry=2, episode=1, 上限 16）、同场域防线、字符预算与配额装批', () => {
    // 纯 episode 最多装满 16 条
    const eps = Array.from({ length: 20 }, (_, i) => makeBatchRow(`ep-${i}`, 'episode'))
    const epBatch = packWeightedSameRealmBatch(eps[0]!, eps.slice(1))
    expect(epBatch).toHaveLength(16)

    // 纯 entry 最多装满 8 条（8 * 2 = 16）
    const formalRows = Array.from({ length: 12 }, (_, i) => makeBatchRow(`en-${i}`, 'entry'))
    const entryBatch = packWeightedSameRealmBatch(formalRows[0]!, formalRows.slice(1))
    expect(entryBatch).toHaveLength(8)

    // 混合批严格控总权重 <= 16，并由 JS sameRealms 二次拦截异场域项
    const mixed = [
      makeBatchRow('en-1', 'entry', { realms: ['work'] }), // w=2
      makeBatchRow('other-realm', 'episode', { realms: ['personal'] }), // 异场域跳过
      makeBatchRow('en-2', 'entry', { realms: ['Work'] }), // 大小写归一化一致 w=4
      ...Array.from({ length: 15 }, (_, i) =>
        makeBatchRow(`ep-m-${i}`, 'episode', { realms: ['work'] }),
      ),
    ]
    const mixedBatch = packWeightedSameRealmBatch(mixed[0]!, mixed.slice(1))
    expect(mixedBatch.some((r) => r.id === 'other-realm')).toBe(false)
    expect(mixedBatch.some((r) => r.id === 'en-2')).toBe(true)
    const totalWeight = mixedBatch.reduce((sum, r) => sum + (r.kind === 'episode' ? 1 : 2), 0)
    expect(totalWeight).toBe(MAX_BATCH_WEIGHT)
    expect(mixedBatch).toHaveLength(14) // 2 entries (4) + 12 episodes (12)

    // 剩余配额 remainingLimit 精确截断
    const limitedBatch = packWeightedSameRealmBatch(eps[0]!, eps.slice(1), 5)
    expect(limitedBatch).toHaveLength(5)

    // 字符预算 12,000 上限生效
    const largeEps = Array.from({ length: 16 }, (_, i) =>
      makeBatchRow(`lg-${i}`, 'episode', { content: '长摘要说明正文内容。'.repeat(150) }),
    )
    const charCapped = packWeightedSameRealmBatch(largeEps[0]!, largeEps.slice(1))
    expect(charCapped.length).toBeGreaterThan(1)
    expect(charCapped.length).toBeLessThan(16)
  })

  it('动态建议上限按 5..8 缩放并同步修正三语提示词（无留待后续批次误导、强要求 source_short_id 与单次偏好克制）', () => {
    expect(computeStandardSuggestionLimit(1)).toBe(5)
    expect(computeStandardSuggestionLimit(8)).toBe(5)
    expect(computeStandardSuggestionLimit(10)).toBe(5)
    expect(computeStandardSuggestionLimit(12)).toBe(6)
    expect(computeStandardSuggestionLimit(14)).toBe(7)
    expect(computeStandardSuggestionLimit(16)).toBe(8)
    expect(computeStandardSuggestionLimit(24)).toBe(8)

    const sampleItem = {
      id: 'id-1',
      shortId: 'm-234aa1',
      kind: 'episode' as const,
      title: '测试摘要',
      summary: null,
      content: '正文',
      disclosure: null,
      envs: [],
      realms: [],
      projects: [],
      runtimes: [],
      topics: [],
      version: 1,
      verifiedAt: null,
      updatedAt: '2026-12-01T00:00:00.000Z',
      truncated: false,
    }

    for (const locale of ['zh-CN', 'zh-TW', 'en'] as const) {
      const smallMsgs = buildStandardDreamMessages([sampleItem], [], locale)
      const sysSmall = smallMsgs[0]!.content
      expect(sysSmall).not.toContain('留待后续批次')
      expect(sysSmall).not.toContain('留待後續批次')
      expect(sysSmall).not.toContain('leave minor adjustments for later runs')
      expect(sysSmall).toContain('source_short_id')
      expect(sysSmall).toContain('directives')

      const sixteen = Array.from({ length: 16 }, (_, i) => ({
        ...sampleItem,
        id: `id-${i}`,
        shortId: `m-234a${String(i).padStart(2, '0')}`,
      }))
      const bigMsgs = buildStandardDreamMessages(sixteen, [], locale)
      const sysBig = bigMsgs[0]!.content
      if (locale === 'en') {
        expect(sysBig).toContain('at most 8')
        expect(sysBig).not.toContain('at most 5')
      } else {
        expect(sysBig).toContain(
          '最多輸出 8 條'.replace(/輸出|條/g, (m) =>
            locale === 'zh-CN' ? (m === '輸出' ? '输出' : '条') : m,
          ),
        )
        expect(sysBig).not.toContain(locale === 'zh-CN' ? '最多输出 5 条' : '最多輸出 5 條')
      }
    }
  })

  it('大思考批（>4 条）0 字输出截断允许降半拆批一次，小批（<=4 条）不拆且禁止二次无限拆批', async () => {
    const zeroErr = new ModelClientError('thinking exhausted', {
      category: 'length_limit',
      retryable: false,
      outputChars: 0,
    })
    expect(isSplittableBatchError(zeroErr, 4, true)).toBe(false)
    expect(isSplittableBatchError(zeroErr, 5, true)).toBe(true)
    expect(isSplittableBatchError(zeroErr, 12, false)).toBe(false)

    // 12 条大思考批遇到 0 字截断：降半为 6 + 6 后两半均成功
    const bigItems = Array.from({ length: 12 }, (_, i) => `m-234b${String(i).padStart(2, '0')}`)
    const seenSubBatches: string[][] = []
    let splits = 0
    const succeeded: string[] = []
    const failed: string[][] = []
    const noopGuard = {
      isAborted: false,
      waitIfCooling: async () => {},
      recordFailure: () => {},
      recordSuccess: () => {},
    }

    await executeStandardBatchWithSplit(
      bigItems,
      async (sub) => {
        seenSubBatches.push([...sub])
        if (sub.length > 6) throw zeroErr
        succeeded.push(...sub)
      },
      {
        guard: noopGuard,
        onSplit: () => {
          splits++
        },
        onFailure: (sub) => failed.push([...sub]),
      },
    )
    expect(splits).toBe(1)
    expect(seenSubBatches.map((b) => b.length)).toEqual([12, 6, 6])
    expect(succeeded).toHaveLength(12)
    expect(failed).toEqual([])

    // 若拆半后的 6 条子批仍 0 字截断：绝不再拆，避免无限拆分浪费调用
    const repeatCalls: number[] = []
    const repeatFailed: number[] = []
    let repeatSplits = 0
    await executeStandardBatchWithSplit(
      bigItems,
      async (sub) => {
        repeatCalls.push(sub.length)
        throw zeroErr
      },
      {
        guard: noopGuard,
        onSplit: () => {
          repeatSplits++
        },
        onFailure: (sub) => repeatFailed.push(sub.length),
      },
    )
    expect(repeatSplits).toBe(1)
    expect(repeatCalls).toEqual([12, 6, 6])
    expect(repeatFailed).toEqual([6, 6])
  })

  it('resolveStandardRunPlan 与邻居上限按单批、指定 limit 与 all=true 精确计算', () => {
    expect(resolveMaxNeighborsPerCall(8)).toBe(15)
    expect(resolveMaxNeighborsPerCall(9)).toBe(20)
    expect(resolveMaxNeighborsPerCall(16)).toBe(20)

    expect(resolveStandardRunPlan({}, 120)).toEqual({
      maxCalls: DEFAULT_STANDARD_MAX_CALLS,
      maxSubcalls: MAX_STANDARD_SUBCALLS_PER_RUN,
      itemLimit: undefined,
      softWallMs: undefined,
      plannedTotal: 96,
    })
    expect(resolveStandardRunPlan({ limit: 50 }, 120)).toMatchObject({
      maxCalls: 15,
      itemLimit: 50,
      plannedTotal: 50,
    })
    expect(resolveStandardRunPlan({ limit: 500 }, 120)).toMatchObject({
      maxCalls: STANDARD_DRAIN_MAX_CALLS,
      itemLimit: 500,
      plannedTotal: 120,
    })
    expect(resolveStandardRunPlan({ all: true }, 113)).toEqual({
      maxCalls: STANDARD_DRAIN_MAX_CALLS,
      maxSubcalls: STANDARD_DRAIN_MAX_SUBCALLS,
      itemLimit: undefined,
      softWallMs: STANDARD_DRAIN_SOFT_WALL_MS,
      plannedTotal: 113,
    })

    // 100–120 条定向 targetShortIds 放宽至最高 30 轮调用且匹配子调用预算，避免 20 批截断
    const targets100 = Array.from({ length: 100 }, (_, i) => `m-234a${String(i).padStart(2, '2')}`)
    expect(resolveStandardRunPlan({ targetShortIds: targets100 }, 100)).toEqual({
      maxCalls: 25,
      maxSubcalls: STANDARD_DRAIN_MAX_SUBCALLS,
      itemLimit: undefined,
      softWallMs: undefined,
      plannedTotal: 100,
    })
    const targets120 = Array.from({ length: 120 }, (_, i) => `m-234b${String(i).padStart(2, '2')}`)
    expect(resolveStandardRunPlan({ targetShortIds: targets120 }, 120)).toEqual({
      maxCalls: STANDARD_DRAIN_MAX_CALLS,
      maxSubcalls: STANDARD_DRAIN_MAX_SUBCALLS,
      itemLimit: undefined,
      softWallMs: undefined,
      plannedTotal: 120,
    })
  })

  it('interleaveSeedHitsRoundRobin 保证每个种子获得 Top-1 邻居且 buildSeedFtsText 对摘要剔除 projects', () => {
    const hitsBySeed = new Map([
      [
        'seed-big',
        [
          { neighborId: 'n-1', score: 0.96, highSim: true },
          { neighborId: 'n-2', score: 0.95, highSim: true },
          { neighborId: 'n-3', score: 0.94, highSim: true },
          { neighborId: 'n-4', score: 0.93, highSim: true },
        ],
      ],
      ['seed-ep1', [{ neighborId: 'n-ep1', score: 0.66, highSim: false }]],
      ['seed-ep2', [{ neighborId: 'n-ep2', score: 0.75, highSim: true }]],
    ])

    const picked = interleaveSeedHitsRoundRobin(['seed-big', 'seed-ep1', 'seed-ep2'], hitsBySeed, {
      limit: 4,
      seen: new Set(),
    })
    // 第一轮三颗种子全部占到 Top-1（高分优先：n-1, n-ep2, n-ep1），第二轮才补 seed-big 的 n-2
    expect(picked.map((h) => h.neighborId)).toEqual(['n-1', 'n-ep2', 'n-ep1', 'n-2'])

    const epText = buildSeedFtsText({
      kind: 'episode',
      title: '端口排查记录',
      summary: null,
      disclosure: '偏好：提交前运行检查\n事实：测试库监听 55432',
      topics: [],
    })
    expect(epText).toContain('端口排查记录')
    expect(epText).toContain('提交前运行检查')
    expect(epText).toContain('55432')
  })

  it('recordDreamRuns 定时钟表保护、独立 24h 追赶计数、30 分钟冷却、失败熔断与软墙不误熔断', () => {
    const base: StoredDreamState = {
      ...DEFAULT_DREAM_STATE,
      enabled: true,
      intervalHours: 24,
      schedules: {
        standard: { enabled: true, intervalHours: 24, lastRunAt: null },
        crossMemory: { enabled: true, intervalHours: 168, lastRunAt: null },
        tidy: { enabled: true, intervalHours: 72, lastRunAt: null },
      },
      standardCatchupTimestamps: [],
      catchupPausedByFailure: false,
      recentRuns: [],
    }

    // 1. 失败运行绝不推进 schedules.standard.lastRunAt，且反序列化后保留 null（不误回退顶层 lastRunAt）
    expect(
      shouldAdvanceModeScheduleClock({
        id: 'r-fail',
        trigger: 'manual',
        mode: 'standard',
        outcome: 'failed',
        considered: 4,
        suggested: 0,
        error: 'timeout',
        createdAt: '2026-12-01T01:00:00.000Z',
      }),
    ).toBe(false)

    const afterFail = applyRecordedDreamRuns(base, [
      {
        id: 'r-fail',
        trigger: 'manual',
        mode: 'standard',
        outcome: 'failed',
        considered: 4,
        suggested: 0,
        error: 'timeout',
        createdAt: '2026-12-01T01:00:00.000Z',
      },
    ])
    expect(afterFail.schedules.standard.lastRunAt).toBeNull()
    expect(afterFail.catchupPausedByFailure).toBe(true)
    const reparsedAfterFail = parseStoredDreamState(afterFail)
    expect(reparsedAfterFail.schedules.standard.lastRunAt).toBeNull()
    expect(reparsedAfterFail.catchupPausedByFailure).toBe(true)

    // 2. targetShortIds 定向重试成功：清除失败熔断，但绝不推进定时周期时钟
    const afterTargetRetry = applyRecordedDreamRuns(afterFail, [
      {
        id: 'r-retry',
        trigger: 'manual',
        mode: 'standard',
        outcome: 'ok',
        considered: 1,
        suggested: 0,
        error: null,
        params: { targetShortIds: ['m-234aa1'] },
        createdAt: '2026-12-01T02:00:00.000Z',
      },
    ])
    expect(afterTargetRetry.schedules.standard.lastRunAt).toBeNull()
    expect(afterTargetRetry.catchupPausedByFailure).toBe(false)

    // 3. all=true 撞 45 分钟软墙（outcome=partial, softWallReached=true）：推进时钟且不置失败熔断
    const afterSoftWall = applyRecordedDreamRuns(
      afterTargetRetry,
      [
        {
          id: 'r-softwall',
          trigger: 'manual',
          mode: 'standard',
          outcome: 'partial',
          considered: 20,
          suggested: 3,
          error: null,
          abortedReason: '已达单次整理时间上限',
          params: { all: true },
          createdAt: '2026-12-01T03:00:00.000Z',
        },
      ],
      { softWallReached: true, succeededCount: 20 },
    )
    expect(afterSoftWall.schedules.standard.lastRunAt).toBe('2026-12-01T03:00:00.000Z')
    expect(afterSoftWall.catchupPausedByFailure).toBe(false)

    // 4. 连续 6 次追赶 + 25 次 tidy 冲刷 recentRuns(20) 后，独立 standardCatchupTimestamps 仍精确触发 limit_24h
    let state = afterSoftWall
    for (let i = 0; i < 6; i++) {
      const ts = new Date(Date.parse('2026-12-01T04:00:00.000Z') + i * 3_600_000).toISOString()
      state = applyRecordedDreamRuns(
        state,
        [
          {
            id: `catchup-${i}`,
            trigger: 'scheduled',
            mode: 'standard',
            outcome: 'ok',
            considered: 16,
            suggested: 1,
            error: null,
            createdAt: ts,
          },
        ],
        { isCatchup: true },
      )
    }
    for (let i = 0; i < RECENT_RUNS_LIMIT + 5; i++) {
      state = applyRecordedDreamRuns(state, [
        {
          id: `tidy-flush-${i}`,
          trigger: 'manual',
          mode: 'tidy',
          outcome: 'ok',
          considered: 2,
          suggested: 0,
          error: null,
          createdAt: new Date(Date.parse('2026-12-01T10:00:00.000Z') + i * 60_000).toISOString(),
        },
      ])
    }
    expect(state.recentRuns.every((r) => r.mode === 'tidy')).toBe(true)
    expect(state.standardCatchupTimestamps).toHaveLength(6)

    const limitDecision = evaluateStandardCatchup({
      schedule: state.schedules.standard,
      standardCatchupTimestamps: state.standardCatchupTimestamps,
      catchupPausedByFailure: state.catchupPausedByFailure,
      lastStandardFinishedAt: state.schedules.standard.lastRunAt,
      pending: { total: 24, entries: 4, episodes: 20, cooldown: 0 },
      now: new Date('2026-12-01T12:00:00.000Z'),
      organizeEnabled: true,
    })
    expect(limitDecision).toMatchObject({
      shouldEnqueue: false,
      catchupActive: false,
      pausedReason: 'limit_24h',
      recentCatchups24h: 6,
    })

    // 5. 30 分钟冷却期、全部在冷却（cooldown）与恢复后可入队校验
    const coolingDecision = evaluateStandardCatchup({
      schedule: base.schedules.standard,
      standardCatchupTimestamps: ['2026-12-01T10:00:00.000Z'],
      catchupPausedByFailure: false,
      lastStandardFinishedAt: '2026-12-01T10:20:00.000Z',
      pending: { total: 20, entries: 2, episodes: 18, cooldown: 0 },
      now: new Date('2026-12-01T10:41:00.000Z'),
      organizeEnabled: true,
    })
    expect(coolingDecision).toMatchObject({
      shouldEnqueue: false,
      catchupActive: true,
      pausedReason: null,
    })

    const readyDecision = evaluateStandardCatchup({
      schedule: base.schedules.standard,
      standardCatchupTimestamps: ['2026-12-01T10:00:00.000Z'],
      catchupPausedByFailure: false,
      lastStandardFinishedAt: '2026-12-01T10:10:00.000Z',
      pending: { total: 16, entries: 0, episodes: 16, cooldown: 0 },
      now: new Date('2026-12-01T10:41:00.000Z'),
      organizeEnabled: true,
    })
    expect(readyDecision).toMatchObject({
      shouldEnqueue: true,
      catchupActive: true,
      pausedReason: null,
    })

    const cooldownOnlyDecision = evaluateStandardCatchup({
      schedule: base.schedules.standard,
      standardCatchupTimestamps: [],
      catchupPausedByFailure: false,
      lastStandardFinishedAt: null,
      pending: { total: 0, entries: 0, episodes: 0, cooldown: 12 },
      now: new Date('2026-12-01T10:41:00.000Z'),
      organizeEnabled: true,
    })
    expect(cooldownOnlyDecision).toMatchObject({
      shouldEnqueue: false,
      catchupActive: false,
      pausedReason: 'cooldown',
    })
  })

  it('queue 包容去重与 resolveDreamTargetCount 正确覆盖 standard(all=true) 与 standard(limit)', () => {
    const stdNormal = {
      mode: 'standard' as const,
      params: undefined,
      signature: 'standard|scope=|limit=|all=0|pin=0|ids=',
    }
    const stdAll = {
      mode: 'standard' as const,
      params: { all: true },
      signature: 'standard|scope=|limit=|all=1|pin=0|ids=',
    }
    const stdLimit = {
      mode: 'standard' as const,
      params: { limit: 50 },
      signature: 'standard|scope=|limit=50|all=0|pin=0|ids=',
    }
    const stdTarget = {
      mode: 'standard' as const,
      params: { targetShortIds: ['m-234aa1'] },
      signature: 'standard|scope=|limit=|all=0|pin=0|ids=m-234aa1',
    }

    // 已有 all=true 时拒绝普通 standard 与 limit standard，但允许定向 targetShortIds 重试
    expect(checkDreamEnqueueConflict([stdAll], stdNormal)).toBe('covered_by_all')
    expect(checkDreamEnqueueConflict([stdAll], stdLimit)).toBe('covered_by_all')
    expect(checkDreamEnqueueConflict([stdAll], stdAll)).toBe('duplicate')
    expect(checkDreamEnqueueConflict([stdAll], stdTarget)).toBeNull()

    // 普通 standard 运行中允许排队 1 个 all=true 升级追平，再排第 2 个 all=true 拒绝
    expect(checkDreamEnqueueConflict([stdNormal], stdAll)).toBeNull()
    expect(checkDreamEnqueueConflict([stdNormal, stdAll], stdAll)).toBe('duplicate')

    // resolveDreamTargetCount 支持 standard 的 limit
    expect(resolveDreamTargetCount('standard', { limit: 80 })).toBe(80)
    expect(resolveDreamTargetCount('standard', { all: true, limit: 80 })).toBeUndefined()
    expect(resolveDreamTargetCount('standard', { targetShortIds: ['m-234aa1', 'm-234aa2'] })).toBe(
      2,
    )
  })
})
