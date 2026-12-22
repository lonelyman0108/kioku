import type { DreamScope, DreamSuggestionKind } from '@kioku/contracts'

import type { ChatTaskKind } from '../models/client'

export const CROSS_MEMORY_STAGE_ORDER = [
  'cluster',
  'habit',
  'reconcile',
  'episode',
  'links',
  'boot_trim',
] as const

export type CrossMemoryStageKind = (typeof CROSS_MEMORY_STAGE_ORDER)[number]

const RECONCILE_SEEDS_MAX = 4
const RECONCILE_FULL_CORPUS_WINDOW_MS = 30 * 24 * 60 * 60 * 1000

export const TASK_ALLOWED_KINDS: Record<
  Exclude<CrossMemoryStageKind, 'reconcile'>,
  ReadonlySet<DreamSuggestionKind>
> = {
  cluster: new Set(['merge_duplicates', 'link_entries', 'update', 'mark_stale']),
  habit: new Set(['update', 'distill_episode']),
  episode: new Set(['update', 'distill_episode']),
  links: new Set(['link_entries']),
  boot_trim: new Set(['adjust_boot_mode']),
}

export const TASK_KIND_BY_MICRO_TASK: Record<
  Exclude<CrossMemoryStageKind, 'reconcile'>,
  ChatTaskKind
> = {
  cluster: 'organize',
  habit: 'organize',
  episode: 'organize',
  links: 'fast',
  boot_trim: 'fast',
}

export function selectTopTwoClusterRows<T extends { id: string }>(
  rows: readonly T[],
  edges: readonly { a: string; b: string; score: number }[],
): T[] {
  if (rows.length <= 2) return [...rows]
  const indexById = new Map(rows.map((r, idx) => [r.id, idx]))
  let bestPair: [number, number] | null = null
  let bestScore = -Infinity
  for (const edge of edges) {
    const idxA = indexById.get(edge.a)
    const idxB = indexById.get(edge.b)
    if (idxA === undefined || idxB === undefined || idxA === idxB) continue
    if (edge.score > bestScore) {
      bestScore = edge.score
      bestPair = idxA < idxB ? [idxA, idxB] : [idxB, idxA]
    }
  }
  if (bestPair) {
    return [rows[bestPair[0]]!, rows[bestPair[1]]!]
  }
  return rows.slice(0, 2)
}

// 选取关联事实对账的基准种子：单条模式锚定当前记忆；增量/多选优先未复核且按语义时间倒序；全库限近 30 天内并封顶
export function selectReconcileSeeds<
  T extends {
    id: string
    shortId: string
    version: number
    dreamCheckedVersion: number
    verifiedAt: Date | null
    createdAt: Date
    updatedAt: Date
  },
>(
  seedFormal: readonly T[],
  options: {
    scope: DreamScope
    isSingleTarget: boolean
    now: Date
    maxSeeds?: number | undefined
  },
): T[] {
  if (!seedFormal.length) return []
  if (options.isSingleTarget) return [seedFormal[0]!]
  const maxSeeds = options.maxSeeds ?? RECONCILE_SEEDS_MAX
  const semanticMs = (r: T) => (r.verifiedAt ?? r.createdAt).getTime()
  if (options.scope === 'full_corpus') {
    const cutoffMs = options.now.getTime() - RECONCILE_FULL_CORPUS_WINDOW_MS
    return seedFormal
      .filter((r) => semanticMs(r) >= cutoffMs)
      .sort((a, b) => semanticMs(b) - semanticMs(a))
      .slice(0, maxSeeds)
  }
  return [...seedFormal]
    .sort((a, b) => {
      const aUnchecked = a.version > a.dreamCheckedVersion ? 1 : 0
      const bUnchecked = b.version > b.dreamCheckedVersion ? 1 : 0
      if (bUnchecked !== aUnchecked) return bUnchecked - aUnchecked
      return semanticMs(b) - semanticMs(a)
    })
    .slice(0, maxSeeds)
}

export interface ScheduledTaskLike {
  readonly kind: CrossMemoryStageKind
}

export interface CrossMemoryStageStats {
  queued: number
  floorCalls: number
  executedTasks: number
  executedCalls: number
  skippedByCoverage: number
  skippedByBudget: number
  skippedByAbort: number
}

export interface CrossMemoryScheduleSummary {
  dynamicFloor: boolean
  maxCalls: number
  callsUsed: number
  executedTasks: number
  skippedByCoverage: number
  skippedByBudget: number
  skippedByAbort: number
  stages: Record<CrossMemoryStageKind, CrossMemoryStageStats>
}

// 各阶段单次任务的最小可执行调用额度：reconcile 为两阶段（locate + 至少 1 次 patch），其余阶段为 1 次
export function minCallsForCrossMemoryStage(stage: CrossMemoryStageKind): number {
  return stage === 'reconcile' ? 2 : 1
}

// 为普通全库巡检计算各非空阶段的最小保底调用额度：按原优先级分配，总保底严格不超过 maxCalls，空阶段零占位
export function computeInitialStageFloors(
  queuedCounts: Readonly<Record<CrossMemoryStageKind, number>>,
  maxCalls: number,
  dynamicFloor: boolean,
): Record<CrossMemoryStageKind, number> {
  const floors: Record<CrossMemoryStageKind, number> = {
    cluster: 0,
    habit: 0,
    reconcile: 0,
    episode: 0,
    links: 0,
    boot_trim: 0,
  }
  if (!dynamicFloor || maxCalls <= 0) return floors

  let allocated = 0
  for (const stage of CROSS_MEMORY_STAGE_ORDER) {
    if ((queuedCounts[stage] ?? 0) <= 0) continue
    const needed = minCallsForCrossMemoryStage(stage)
    if (allocated + needed <= maxCalls) {
      floors[stage] = needed
      allocated += needed
    }
  }
  return floors
}

function zeroCounts(): Record<CrossMemoryStageKind, number> {
  return {
    cluster: 0,
    habit: 0,
    reconcile: 0,
    episode: 0,
    links: 0,
    boot_trim: 0,
  }
}

// 跨记忆四阶段漏斗的动态保底预算调度器：
// - 普通全库巡检启用动态保底：为各非空阶段预留最小可执行额度（reconcile=2，其余=1，总和 <= maxCalls），
//   剩余自由额度按原优先级分配；reconcile 的第二次 patch 仅消耗自由额度，绝不挤占其他非空阶段保底；
//   某阶段提前用完或因覆盖去重全部跳过时，剩余保底即时回流至自由额度，供更高优先级待执行任务复用。
// - 定向查重（targetShortIds）、强制重整（appliedOnly）或增量范围关闭动态保底，严格退化为原线性优先级顺序。
export class CrossMemoryBudgetScheduler<T extends ScheduledTaskLike> {
  readonly dynamicFloor: boolean
  readonly maxCalls: number

  private readonly queues: Record<CrossMemoryStageKind, T[]> = {
    cluster: [],
    habit: [],
    reconcile: [],
    episode: [],
    links: [],
    boot_trim: [],
  }
  private readonly queuedCounts = zeroCounts()
  private readonly floorGranted: Record<CrossMemoryStageKind, number>
  private readonly floorRemaining: Record<CrossMemoryStageKind, number>
  private readonly executedTasks = zeroCounts()
  private readonly executedCalls = zeroCounts()
  private readonly skippedByCoverage = zeroCounts()
  private readonly skippedByAbort = zeroCounts()
  private _callsUsed = 0
  private _completedTasks = 0

  constructor(tasks: readonly T[], options: { maxCalls: number; dynamicFloor: boolean }) {
    this.maxCalls = Math.max(0, Math.floor(options.maxCalls))
    this.dynamicFloor = options.dynamicFloor
    for (const task of tasks) {
      this.queues[task.kind].push(task)
      this.queuedCounts[task.kind]++
    }
    this.floorGranted = computeInitialStageFloors(
      this.queuedCounts,
      this.maxCalls,
      this.dynamicFloor,
    )
    this.floorRemaining = { ...this.floorGranted }
  }

  get callsUsed(): number {
    return this._callsUsed
  }

  get completedTasks(): number {
    return this._completedTasks
  }

  get remainingCalls(): number {
    return Math.max(0, this.maxCalls - this._callsUsed)
  }

  // 计算除当前阶段外，其余仍有待执行任务的阶段合计预留保底额度
  reservedCallsForOtherStages(stage: CrossMemoryStageKind): number {
    if (!this.dynamicFloor) return 0
    let reserved = 0
    for (const other of CROSS_MEMORY_STAGE_ORDER) {
      if (other === stage) continue
      if (this.queues[other].length > 0 && this.floorRemaining[other] > 0) {
        reserved += this.floorRemaining[other]
      }
    }
    return reserved
  }

  // 当前阶段可用的调用额度（本阶段未消耗保底 + 当前全局自由额度）
  availableCallsFor(stage: CrossMemoryStageKind): number {
    return Math.max(0, this.remainingCalls - this.reservedCallsForOtherStages(stage))
  }

  // 校验当前阶段能否再发起 1 次 LLM 调用（例如 reconcile 的第 1/2 次 patch）
  canConsumeCall(stage: CrossMemoryStageKind): boolean {
    return this.availableCallsFor(stage) >= 1
  }

  // 按原优先级顺序选取下一个满足最小可执行额度的待执行任务；全部耗尽或剩余预算不足时返回 null
  pickNextTask(): T | null {
    for (const stage of CROSS_MEMORY_STAGE_ORDER) {
      const queue = this.queues[stage]
      if (!queue.length) continue
      if (this.availableCallsFor(stage) >= minCallsForCrossMemoryStage(stage)) {
        return queue.shift() ?? null
      }
    }
    return null
  }

  // 登记 1 次实际 LLM 调用消耗，优先核销该阶段自身预留保底额度
  consumeCall(stage: CrossMemoryStageKind): void {
    this._callsUsed++
    this.executedCalls[stage]++
    if (this.floorRemaining[stage] > 0) {
      this.floorRemaining[stage]--
    }
  }

  // 单个任务结束（成功、解析失败或运行出错）：核销该阶段已获得的保底机会，未用完的保底自动回流为自由额度
  finishTask(stage: CrossMemoryStageKind): void {
    this.executedTasks[stage]++
    this._completedTasks++
    this.floorRemaining[stage] = 0
  }

  // 已取出任务在运行前被覆盖去重跳过（零 LLM 调用）：若该阶段还有后续任务则保留其保底，否则释放回自由额度
  markTaskSkippedByCoverage(stage: CrossMemoryStageKind): void {
    this.skippedByCoverage[stage]++
    if (this.queues[stage].length === 0) {
      this.floorRemaining[stage] = 0
    }
  }

  // 在前置阶段写回覆盖集合后主动清理队列中已被完全覆盖的任务；若整阶段清空则即时释放保底额度
  pruneStageByCoverage(stage: CrossMemoryStageKind, shouldSkip: (task: T) => boolean): number {
    const queue = this.queues[stage]
    if (!queue.length) return 0
    let removed = 0
    const kept: T[] = []
    for (const task of queue) {
      if (shouldSkip(task)) {
        removed++
      } else {
        kept.push(task)
      }
    }
    if (removed > 0) {
      this.queues[stage] = kept
      this.skippedByCoverage[stage] += removed
      if (kept.length === 0) {
        this.floorRemaining[stage] = 0
      }
    }
    return removed
  }

  // 已取出但尚未调用模型的任务因取消或上游熔断中止
  recordAbortedTask(stage: CrossMemoryStageKind): void {
    this.skippedByAbort[stage]++
    if (this.queues[stage].length === 0) {
      this.floorRemaining[stage] = 0
    }
  }

  // 估算当前剩余预算还能启动的任务上界（按单次最小消耗 1 次调用且 reconcile 仅在余量 >= 2 时可启动，保证进度 total 单调不反弹）
  estimateRemainingTasks(extraReservedCalls = 0): number {
    const budget = Math.max(0, this.remainingCalls - Math.max(0, extraReservedCalls))
    if (budget <= 0) return 0
    let singleCallTasks = 0
    let reconcileTasks = 0
    for (const stage of CROSS_MEMORY_STAGE_ORDER) {
      const count = this.queues[stage].length
      if (stage === 'reconcile') reconcileTasks += count
      else singleCallTasks += count
    }
    if (singleCallTasks === 0) {
      return budget >= 2 ? Math.min(reconcileTasks, budget - 1) : 0
    }
    return Math.min(singleCallTasks + reconcileTasks, budget)
  }

  // 汇总本次运行的实际执行数与各阶段跳过数（预算不足 vs 取消/熔断）
  summarize(aborted: boolean): CrossMemoryScheduleSummary {
    const stages = {} as Record<CrossMemoryStageKind, CrossMemoryStageStats>
    let totalExecutedTasks = 0
    let totalSkippedByCoverage = 0
    let totalSkippedByBudget = 0
    let totalSkippedByAbort = 0

    for (const stage of CROSS_MEMORY_STAGE_ORDER) {
      const remaining = this.queues[stage].length
      const skippedBudget = aborted ? 0 : remaining
      const skippedAbort = this.skippedByAbort[stage] + (aborted ? remaining : 0)
      stages[stage] = {
        queued: this.queuedCounts[stage],
        floorCalls: this.floorGranted[stage],
        executedTasks: this.executedTasks[stage],
        executedCalls: this.executedCalls[stage],
        skippedByCoverage: this.skippedByCoverage[stage],
        skippedByBudget: skippedBudget,
        skippedByAbort: skippedAbort,
      }
      totalExecutedTasks += this.executedTasks[stage]
      totalSkippedByCoverage += this.skippedByCoverage[stage]
      totalSkippedByBudget += skippedBudget
      totalSkippedByAbort += skippedAbort
    }

    return {
      dynamicFloor: this.dynamicFloor,
      maxCalls: this.maxCalls,
      callsUsed: this._callsUsed,
      executedTasks: totalExecutedTasks,
      skippedByCoverage: totalSkippedByCoverage,
      skippedByBudget: totalSkippedByBudget,
      skippedByAbort: totalSkippedByAbort,
      stages,
    }
  }
}

export function formatCrossMemoryScheduleLog(
  summary: CrossMemoryScheduleSummary,
): Record<string, unknown> {
  const activeStages: Record<string, CrossMemoryStageStats> = {}
  for (const stage of CROSS_MEMORY_STAGE_ORDER) {
    const stat = summary.stages[stage]
    if (stat.queued > 0) activeStages[stage] = stat
  }
  return {
    dynamicFloor: summary.dynamicFloor,
    callsUsed: summary.callsUsed,
    maxCalls: summary.maxCalls,
    executedTasks: summary.executedTasks,
    skippedByCoverage: summary.skippedByCoverage,
    skippedByBudget: summary.skippedByBudget,
    skippedByAbort: summary.skippedByAbort,
    stages: activeStages,
  }
}
