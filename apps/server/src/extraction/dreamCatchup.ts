import {
  dreamTaskSignature,
  normalizeDreamRunParams,
  type DreamMode,
  type DreamRunParams,
  type DreamScope,
  type DreamTrigger,
  type Locale,
  type QueuedDreamTask,
  type StandardPendingSummary,
} from '@kioku/contracts'
import { sql } from 'drizzle-orm'

import { momentSql, textArraySql } from '../access/scope'
import { databaseNow, type Db } from '../db/client'
import { loadDreamFailedCooldown, loadStoredDreamState } from '../models/store'
import {
  evaluateStandardCatchup,
  isModeScheduleDue,
  resolveLastStandardFinishedAt,
  STANDARD_CATCHUP_COOLDOWN_MS,
  STANDARD_CATCHUP_MAX_PER_24H,
  STANDARD_CATCHUP_THRESHOLD,
  STANDARD_CATCHUP_TIMESTAMPS_MAX,
  STANDARD_CATCHUP_WINDOW_MS,
  type StandardCatchupDecision,
  type StandardCatchupOverlay,
  type StoredDreamState,
} from './dreamSchedule'

export {
  evaluateStandardCatchup,
  STANDARD_CATCHUP_COOLDOWN_MS,
  STANDARD_CATCHUP_MAX_PER_24H,
  STANDARD_CATCHUP_THRESHOLD,
  STANDARD_CATCHUP_TIMESTAMPS_MAX,
  STANDARD_CATCHUP_WINDOW_MS,
  type StandardCatchupDecision,
  type StandardCatchupOverlay,
}

export interface ScheduledDreamPlan {
  mode: DreamMode
  isCatchup?: boolean | undefined
  scope?: DreamScope | undefined
  limit?: number | undefined
  pinnedFirst?: boolean | undefined
}

export function scheduledOptionsForMode(
  mode: DreamMode,
  options?: { isCatchup?: boolean | undefined },
): ScheduledDreamPlan {
  if (mode === 'cross_memory') return { mode: 'cross_memory', scope: 'full_corpus' }
  if (mode === 'tidy') return { mode: 'tidy', limit: 20, pinnedFirst: true }
  return {
    mode: 'standard',
    ...(options?.isCatchup ? { isCatchup: true } : {}),
  }
}

export function resolveDreamTargetCount(
  mode: DreamMode,
  params: DreamRunParams | undefined,
  explicit?: number,
): number | undefined {
  if (typeof explicit === 'number' && Number.isInteger(explicit) && explicit >= 0) {
    return explicit
  }
  if (params?.targetShortIds?.length) return params.targetShortIds.length
  if ((mode === 'tidy' || mode === 'standard') && !params?.all && params?.limit !== undefined) {
    return params.limit
  }
  return undefined
}

export interface DreamJobData {
  trigger: DreamTrigger
  mode?: DreamMode | undefined
  isCatchup?: boolean | undefined
  scope?: DreamScope | undefined
  limit?: number | undefined
  all?: boolean | undefined
  pinnedFirst?: boolean | undefined
  targetShortIds?: string[] | undefined
  forceRegenerate?: boolean | undefined
  targetCount?: number | undefined
  locale?: Locale | undefined
}

export interface TrackedDreamTask {
  id: string
  mode: DreamMode
  trigger: DreamTrigger
  isCatchup?: boolean | undefined
  params?: DreamRunParams | undefined
  targetCount?: number | undefined
  enqueuedAt: string
  signature: string
}

export function toQueuedDreamTask(task: TrackedDreamTask): QueuedDreamTask {
  return {
    id: task.id,
    mode: task.mode,
    trigger: task.trigger,
    ...(task.params ? { params: task.params } : {}),
    ...(task.targetCount !== undefined ? { targetCount: task.targetCount } : {}),
    enqueuedAt: task.enqueuedAt,
  }
}

export function trackedTaskFromJobData(
  id: string,
  data: DreamJobData | null | undefined,
  enqueuedAt: string,
): TrackedDreamTask {
  const mode: DreamMode =
    data?.mode === 'tidy' || data?.mode === 'cross_memory' ? data.mode : 'standard'
  const trigger: DreamTrigger = data?.trigger === 'scheduled' ? 'scheduled' : 'manual'
  const params = normalizeDreamRunParams(
    trigger === 'scheduled' && data ? { ...data, forceRegenerate: undefined } : data,
  )
  const targetCount = resolveDreamTargetCount(mode, params, data?.targetCount)
  return {
    id,
    mode,
    trigger,
    ...(data?.isCatchup ? { isCatchup: true } : {}),
    ...(params ? { params } : {}),
    ...(targetCount !== undefined ? { targetCount } : {}),
    enqueuedAt,
    signature: dreamTaskSignature({ mode, ...params }),
  }
}

export interface DreamQueueCheckItem {
  mode: DreamMode
  params?: DreamRunParams | undefined
  signature: string
}

// 队列包容去重：完全同签名直接拦截；已有 standard(all=true) 运行或排队时拒绝再入队普通 standard，反之允许升级排队 1 个 all=true
export function checkDreamEnqueueConflict(
  existing: readonly DreamQueueCheckItem[],
  candidate: DreamQueueCheckItem,
): 'duplicate' | 'covered_by_all' | null {
  if (existing.some((item) => item.signature === candidate.signature)) {
    return 'duplicate'
  }
  if (
    candidate.mode === 'standard' &&
    !candidate.params?.all &&
    !candidate.params?.targetShortIds?.length &&
    existing.some(
      (item) =>
        item.mode === 'standard' &&
        item.params?.all === true &&
        !item.params?.targetShortIds?.length,
    )
  ) {
    return 'covered_by_all'
  }
  return null
}

// 统计当前有效未整理增量项（区分正式记忆与会话摘要，并拆分处于失败冷却中的条数）
export async function countStandardPending(db: Db, at?: Date): Promise<StandardPendingSummary> {
  const effectiveNow = at ?? (await databaseNow(db))
  const cooldown = await loadDreamFailedCooldown(db, effectiveNow.getTime())
  const cooldownItems = Object.entries(cooldown)
  const nowRef = momentSql(effectiveNow)

  if (!cooldownItems.length) {
    const [row] = await db.execute<{
      entries_ready: number
      episodes_ready: number
    }>(sql`
      select
        count(*) filter (where kind = 'entry')::int as entries_ready,
        count(*) filter (where kind = 'episode')::int as episodes_ready
      from entries
      where deleted_at is null
        and (valid_to is null or valid_to > ${nowRef})
        and version > dream_checked_version
    `)
    const entriesReady = Number(row?.entries_ready ?? 0)
    const episodesReady = Number(row?.episodes_ready ?? 0)
    return {
      total: entriesReady + episodesReady,
      entries: entriesReady,
      episodes: episodesReady,
      cooldown: 0,
    }
  }

  const idArray = textArraySql(cooldownItems.map(([id]) => id))
  const verArray = sql`array[${sql.join(
    cooldownItems.map(([, item]) => sql`${item.version}::int`),
    sql`, `,
  )}]`
  const [row] = await db.execute<{
    entries_ready: number
    episodes_ready: number
    cooldown_count: number
  }>(sql`
    with cd(entry_id, ver) as (
      select * from unnest(${idArray}, ${verArray})
    )
    select
      count(*) filter (where e.kind = 'entry' and cd.entry_id is null)::int as entries_ready,
      count(*) filter (where e.kind = 'episode' and cd.entry_id is null)::int as episodes_ready,
      count(*) filter (where cd.entry_id is not null)::int as cooldown_count
    from entries e
    left join cd
      on cd.entry_id = e.id::text and cd.ver = e.version
    where e.deleted_at is null
      and (e.valid_to is null or e.valid_to > ${nowRef})
      and e.version > e.dream_checked_version
  `)
  const entriesReady = Number(row?.entries_ready ?? 0)
  const episodesReady = Number(row?.episodes_ready ?? 0)
  const cooldownCount = Number(row?.cooldown_count ?? 0)
  return {
    total: entriesReady + episodesReady,
    entries: entriesReady,
    episodes: episodesReady,
    cooldown: cooldownCount,
  }
}

export function buildStandardCatchupOverlay(
  stored: StoredDreamState,
  pending: StandardPendingSummary,
  now: Date,
  organizeEnabled: boolean,
): StandardCatchupOverlay {
  const decision = evaluateStandardCatchup({
    schedule: stored.schedules.standard,
    standardCatchupTimestamps: stored.standardCatchupTimestamps,
    catchupPausedByFailure: stored.catchupPausedByFailure,
    lastStandardFinishedAt: resolveLastStandardFinishedAt(stored),
    pending,
    now,
    organizeEnabled,
  })
  return {
    catchupActive: decision.catchupActive,
    catchupPausedReason: decision.pausedReason,
  }
}

// 统一计算本轮每小时 :41 巡检应入队的定时任务：先收集到期常规计划，再在增量未到期但积压超阈时按三道熔断闸决定是否自动追赶
export async function planScheduledDreamRuns(
  db: Db,
  explicitNow?: Date,
): Promise<ScheduledDreamPlan[]> {
  const { stored, now: dbNow } = await loadStoredDreamState(db)
  const now = explicitNow ?? dbNow

  const dueModes: DreamMode[] = []
  if (isModeScheduleDue(stored.schedules.standard, now)) dueModes.push('standard')
  if (isModeScheduleDue(stored.schedules.crossMemory, now)) dueModes.push('cross_memory')
  if (isModeScheduleDue(stored.schedules.tidy, now)) dueModes.push('tidy')

  const plans = dueModes.map((mode) => scheduledOptionsForMode(mode))
  if (!dueModes.includes('standard') && stored.schedules.standard.enabled) {
    const pending = await countStandardPending(db, now)
    const decision = evaluateStandardCatchup({
      schedule: stored.schedules.standard,
      standardCatchupTimestamps: stored.standardCatchupTimestamps,
      catchupPausedByFailure: stored.catchupPausedByFailure,
      lastStandardFinishedAt: resolveLastStandardFinishedAt(stored),
      pending,
      now,
      organizeEnabled: true,
    })
    if (decision.shouldEnqueue) {
      plans.unshift(scheduledOptionsForMode('standard', { isCatchup: true }))
    }
  }
  return plans
}
