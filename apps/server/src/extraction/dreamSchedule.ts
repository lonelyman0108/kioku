import {
  DEFAULT_CROSS_MEMORY_INTERVAL_HOURS,
  DEFAULT_DREAM_INTERVAL_HOURS,
  DEFAULT_TIDY_INTERVAL_HOURS,
  DREAM_INTERVAL_HOURS_MAX,
  DreamRunParams,
  normalizeDreamRunParams,
  type DreamCatchupPausedReason,
  type DreamFailedItem,
  type DreamModeScheduleState,
  type DreamOutcome,
  type DreamProgress,
  type DreamRunSummary,
  type DreamState,
  type OrganizeModelSummary,
  type QueuedDreamTask,
  type ReasoningEffort,
  type StandardPendingSummary,
} from '@kioku/contracts'

// 与后台任务队列的 DREAM_CRON = '41 * * * *' 保持一致：每小时第 41 分巡检到期模式
export const DREAM_CRON_MINUTE = 41

const HOUR_MS = 3_600_000
const CRON_OFFSET_MS = DREAM_CRON_MINUTE * 60_000

export const RECENT_RUNS_LIMIT = 20
export const STANDARD_CATCHUP_THRESHOLD = 16
export const STANDARD_CATCHUP_COOLDOWN_MS = 30 * 60_000
export const STANDARD_CATCHUP_MAX_PER_24H = 6
export const STANDARD_CATCHUP_WINDOW_MS = 24 * HOUR_MS
export const STANDARD_CATCHUP_TIMESTAMPS_MAX = 20

export interface DreamScheduleInput {
  enabled: boolean
  intervalHours: number
  lastRunAt: string | null
}

export interface DreamScheduleMapInput {
  standard: DreamScheduleInput
  crossMemory: DreamScheduleInput
  tidy: DreamScheduleInput
}

export interface StoredModeSchedule {
  enabled: boolean
  intervalHours: number
  lastRunAt: string | null
}

export interface StoredDreamState {
  enabled: boolean
  intervalHours: number
  configuredByUser?: boolean | undefined
  schedules: {
    standard: StoredModeSchedule
    crossMemory: StoredModeSchedule
    tidy: StoredModeSchedule
  }
  standardCatchupTimestamps: string[]
  catchupPausedByFailure: boolean
  lastRunAt: string | null
  lastOutcome: DreamOutcome | null
  lastError: string | null
  recentRuns: DreamRunSummary[]
}

export const DEFAULT_DREAM_STATE: StoredDreamState = {
  enabled: false,
  intervalHours: DEFAULT_DREAM_INTERVAL_HOURS,
  schedules: {
    standard: {
      enabled: false,
      intervalHours: DEFAULT_DREAM_INTERVAL_HOURS,
      lastRunAt: null,
    },
    crossMemory: {
      enabled: false,
      intervalHours: DEFAULT_CROSS_MEMORY_INTERVAL_HOURS,
      lastRunAt: null,
    },
    tidy: {
      enabled: false,
      intervalHours: DEFAULT_TIDY_INTERVAL_HOURS,
      lastRunAt: null,
    },
  },
  standardCatchupTimestamps: [],
  catchupPausedByFailure: false,
  lastRunAt: null,
  lastOutcome: null,
  lastError: null,
  recentRuns: [],
}

export interface RecordDreamRunsOptions {
  preserveLastOutcome?: boolean | undefined
  isCatchup?: boolean | undefined
  fatalAbort?: boolean | undefined
  softWallReached?: boolean | undefined
  succeededCount?: number | undefined
}

export interface StandardCatchupDecision {
  shouldEnqueue: boolean
  catchupActive: boolean
  pausedReason: DreamCatchupPausedReason | null
  recentCatchups24h: number
}

export interface StandardCatchupOverlay {
  catchupActive: boolean
  catchupPausedReason: DreamCatchupPausedReason | null
}

export interface DreamRuntimeViewMeta {
  activeJobId?: string | null | undefined
  activeTask?: QueuedDreamTask | null | undefined
  queued?: QueuedDreamTask[] | undefined
  queueLimit?: number | undefined
}

export interface OrganizeSlotSummaryInput {
  provider: {
    name: string
    enabled: boolean
  }
  model: {
    model: string
    label?: string | undefined
  }
  enabled: boolean
  reasoningEffort?: ReasoningEffort | undefined
}

export function isModeScheduleDue(schedule: DreamScheduleInput, now: Date): boolean {
  if (!schedule.enabled) return false
  if (!schedule.lastRunAt) return true
  const last = Date.parse(schedule.lastRunAt)
  if (Number.isNaN(last)) return true
  return now.getTime() - last >= schedule.intervalHours * HOUR_MS
}

// 计算 >= targetMs 的最近一个每小时 :41:00.000Z 巡检时刻
function nextCronTickAtOrAfter(targetMs: number): number {
  const hourStart = Math.floor(targetMs / HOUR_MS) * HOUR_MS
  const candidate = hourStart + CRON_OFFSET_MS
  return candidate >= targetMs ? candidate : candidate + HOUR_MS
}

// 依据真实巡检节拍与间隔口径推算下一次计划执行时间，仅在开启定时且间隔合法时返回 ISO 字符串
export function computeNextDreamRunAt(schedule: DreamScheduleInput, now: Date): string | null {
  if (!schedule.enabled) return null
  if (!Number.isFinite(schedule.intervalHours) || schedule.intervalHours < 1) return null
  const nowMs = now.getTime()
  if (!Number.isFinite(nowMs)) return null

  let targetMs = nowMs
  if (schedule.lastRunAt) {
    const lastMs = Date.parse(schedule.lastRunAt)
    if (Number.isFinite(lastMs)) {
      const dueMs = lastMs + schedule.intervalHours * HOUR_MS
      targetMs = Math.max(nowMs, dueMs)
    }
  }
  return new Date(nextCronTickAtOrAfter(targetMs)).toISOString()
}

function enrichModeSchedule(
  schedule: DreamScheduleInput,
  now: Date,
  catchup?: StandardCatchupOverlay,
): DreamModeScheduleState {
  return {
    enabled: schedule.enabled,
    intervalHours: schedule.intervalHours,
    lastRunAt: schedule.lastRunAt,
    nextRunAt: computeNextDreamRunAt(schedule, now),
    ...(catchup
      ? {
          catchupActive: catchup.catchupActive,
          catchupPausedReason: catchup.catchupPausedReason,
        }
      : {}),
  }
}

export function enrichDreamSchedules(
  schedules: DreamScheduleMapInput,
  now: Date,
  standardCatchup?: StandardCatchupOverlay,
): NonNullable<DreamState['schedules']> {
  return {
    standard: enrichModeSchedule(schedules.standard, now, standardCatchup),
    crossMemory: enrichModeSchedule(schedules.crossMemory, now),
    tidy: enrichModeSchedule(schedules.tidy, now),
  }
}

export function summarizeOrganizeModel(
  resolved: OrganizeSlotSummaryInput | null,
): OrganizeModelSummary {
  if (!resolved) {
    return {
      configured: false,
      providerName: null,
      providerEnabled: false,
      model: null,
      label: null,
      reasoningEffort: 'default',
    }
  }
  const providerName = resolved.provider.name.trim() || null
  const label = resolved.model.label?.trim() || null
  return {
    configured: true,
    providerName,
    providerEnabled: resolved.enabled,
    model: resolved.model.model,
    label,
    reasoningEffort: resolved.reasoningEffort ?? 'default',
  }
}

function parseFailedItems(raw: unknown): DreamFailedItem[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: DreamFailedItem[] = []
  for (const item of raw) {
    if (out.length >= 50) break
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (
      typeof rec.shortId === 'string' &&
      typeof rec.title === 'string' &&
      typeof rec.kind === 'string' &&
      typeof rec.reason === 'string'
    ) {
      out.push({
        shortId: rec.shortId,
        title: rec.title,
        kind: rec.kind,
        reason: rec.reason,
      })
    }
  }
  return out
}

function parseDreamRunParams(raw: unknown): DreamRunParams | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const parsed = DreamRunParams.safeParse(raw)
  if (!parsed.success) return undefined
  return normalizeDreamRunParams(parsed.data)
}

function parseDreamRunSummary(raw: unknown): DreamRunSummary | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (
    typeof r.id !== 'string' ||
    (r.trigger !== 'scheduled' && r.trigger !== 'manual') ||
    (r.outcome !== 'ok' &&
      r.outcome !== 'partial' &&
      r.outcome !== 'skipped' &&
      r.outcome !== 'cancelled' &&
      r.outcome !== 'failed') ||
    typeof r.considered !== 'number' ||
    typeof r.suggested !== 'number' ||
    typeof r.createdAt !== 'string'
  ) {
    return null
  }
  const failedItems = parseFailedItems(r.failedItems)
  const mode =
    r.mode === 'standard' || r.mode === 'tidy' || r.mode === 'cross_memory' ? r.mode : undefined
  const retriedCount =
    typeof r.retriedCount === 'number' && Number.isInteger(r.retriedCount) && r.retriedCount >= 0
      ? r.retriedCount
      : undefined
  const abortedReason =
    typeof r.abortedReason === 'string'
      ? r.abortedReason
      : r.abortedReason === null
        ? null
        : undefined
  const params = parseDreamRunParams(r.params)
  const retriedByRunId =
    typeof r.retriedByRunId === 'string' && r.retriedByRunId.trim()
      ? r.retriedByRunId.trim()
      : undefined
  return {
    id: r.id,
    trigger: r.trigger,
    ...(mode !== undefined ? { mode } : {}),
    outcome: r.outcome,
    considered: r.considered,
    suggested: r.suggested,
    error: typeof r.error === 'string' ? r.error : null,
    ...(failedItems !== undefined ? { failedItems } : {}),
    ...(retriedCount !== undefined ? { retriedCount } : {}),
    ...(abortedReason !== undefined ? { abortedReason } : {}),
    ...(params !== undefined ? { params } : {}),
    ...(retriedByRunId !== undefined ? { retriedByRunId } : {}),
    createdAt: r.createdAt,
  }
}

function parseIntervalHours(raw: unknown, fallback: number): number {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1
    ? Math.min(DREAM_INTERVAL_HOURS_MAX, raw)
    : fallback
}

function parseModeSchedule(raw: unknown, fallback: StoredModeSchedule): StoredModeSchedule {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...fallback }
  const rec = raw as Record<string, unknown>
  return {
    enabled: typeof rec.enabled === 'boolean' ? rec.enabled : fallback.enabled,
    intervalHours: parseIntervalHours(rec.intervalHours, fallback.intervalHours),
    lastRunAt:
      typeof rec.lastRunAt === 'string'
        ? rec.lastRunAt
        : rec.lastRunAt === null
          ? null
          : fallback.lastRunAt,
  }
}

export function parseCatchupTimestamps(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const valid: { ms: number; iso: string }[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const ms = Date.parse(item)
    if (!Number.isFinite(ms)) continue
    valid.push({ ms, iso: new Date(ms).toISOString() })
  }
  valid.sort((a, b) => a.ms - b.ms)
  return valid.slice(-STANDARD_CATCHUP_TIMESTAMPS_MAX).map((v) => v.iso)
}

export function pruneCatchupTimestamps(
  timestamps: readonly string[],
  referenceNowMs: number,
): string[] {
  const cutoffMs = referenceNowMs - STANDARD_CATCHUP_WINDOW_MS
  const kept: { ms: number; iso: string }[] = []
  for (const ts of timestamps) {
    const ms = Date.parse(ts)
    if (!Number.isFinite(ms) || ms <= cutoffMs) continue
    kept.push({ ms, iso: new Date(ms).toISOString() })
  }
  kept.sort((a, b) => a.ms - b.ms)
  return kept.slice(-STANDARD_CATCHUP_TIMESTAMPS_MAX).map((v) => v.iso)
}

export function parseStoredDreamState(raw: unknown): StoredDreamState {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_DREAM_STATE,
      schedules: {
        standard: { ...DEFAULT_DREAM_STATE.schedules.standard },
        crossMemory: { ...DEFAULT_DREAM_STATE.schedules.crossMemory },
        tidy: { ...DEFAULT_DREAM_STATE.schedules.tidy },
      },
      standardCatchupTimestamps: [],
      catchupPausedByFailure: false,
      recentRuns: [],
    }
  }
  const r = raw as Record<string, unknown>
  const enabled = typeof r.enabled === 'boolean' ? r.enabled : false
  const interval = parseIntervalHours(r.intervalHours, DEFAULT_DREAM_INTERVAL_HOURS)
  const lastRunAt = typeof r.lastRunAt === 'string' ? r.lastRunAt : null
  const recentRuns = Array.isArray(r.recentRuns)
    ? r.recentRuns
        .map(parseDreamRunSummary)
        .filter((x): x is DreamRunSummary => x !== null)
        .slice(0, RECENT_RUNS_LIMIT)
    : []
  const rawSchedules =
    r.schedules && typeof r.schedules === 'object' && !Array.isArray(r.schedules)
      ? (r.schedules as Record<string, unknown>)
      : null
  const standardSchedule = parseModeSchedule(rawSchedules?.standard, {
    enabled,
    intervalHours: interval,
    lastRunAt,
  })
  // 顶层 enabled/intervalHours 与 standard 定时保持严格一致，确保旧客户端读法兼容
  standardSchedule.enabled = enabled
  standardSchedule.intervalHours = interval
  const crossMemorySchedule = parseModeSchedule(rawSchedules?.crossMemory, {
    ...DEFAULT_DREAM_STATE.schedules.crossMemory,
  })
  const tidySchedule = parseModeSchedule(rawSchedules?.tidy, {
    ...DEFAULT_DREAM_STATE.schedules.tidy,
  })
  const configuredByUser = typeof r.configuredByUser === 'boolean' ? r.configuredByUser : undefined
  return {
    enabled,
    intervalHours: interval,
    ...(configuredByUser !== undefined ? { configuredByUser } : {}),
    schedules: {
      standard: standardSchedule,
      crossMemory: crossMemorySchedule,
      tidy: tidySchedule,
    },
    standardCatchupTimestamps: parseCatchupTimestamps(r.standardCatchupTimestamps),
    catchupPausedByFailure: r.catchupPausedByFailure === true,
    lastRunAt,
    lastOutcome:
      r.lastOutcome === 'ok' ||
      r.lastOutcome === 'partial' ||
      r.lastOutcome === 'skipped' ||
      r.lastOutcome === 'cancelled' ||
      r.lastOutcome === 'failed'
        ? r.lastOutcome
        : null,
    lastError: typeof r.lastError === 'string' ? r.lastError : null,
    recentRuns,
  }
}

// 仅非定向运行且有效完成时推进该模式定时周期时钟，防止失败、零进展或单条重试误推后定时计划
export function shouldAdvanceModeScheduleClock(summary: DreamRunSummary): boolean {
  if (summary.params?.targetShortIds?.length) return false
  if (summary.outcome === 'ok' || summary.outcome === 'skipped') return true
  if (summary.outcome === 'partial') {
    const failedCount = summary.failedItems?.length ?? 0
    return summary.considered > 0 && failedCount < summary.considered
  }
  return false
}

export function resolveLastStandardFinishedAt(stored: StoredDreamState): string | null {
  let latestMs = Number.NEGATIVE_INFINITY
  const consider = (iso: string | null | undefined) => {
    if (!iso) return
    const ms = Date.parse(iso)
    if (Number.isFinite(ms) && ms > latestMs) latestMs = ms
  }
  consider(stored.schedules.standard.lastRunAt)
  for (const ts of stored.standardCatchupTimestamps) consider(ts)
  for (const run of stored.recentRuns) {
    if ((run.mode ?? 'standard') === 'standard' && run.outcome !== 'cancelled') {
      consider(run.createdAt)
    }
  }
  return Number.isFinite(latestMs) ? new Date(latestMs).toISOString() : null
}

function updateStandardCatchupState(
  current: { standardCatchupTimestamps: readonly string[]; catchupPausedByFailure: boolean },
  summary: DreamRunSummary,
  options: RecordDreamRunsOptions,
): { standardCatchupTimestamps: string[]; catchupPausedByFailure: boolean } {
  const parsedCreated = Date.parse(summary.createdAt)
  const refMs = Number.isFinite(parsedCreated) ? parsedCreated : Date.now()
  let nextTimestamps = pruneCatchupTimestamps(current.standardCatchupTimestamps, refMs)
  if (options.isCatchup && summary.outcome !== 'cancelled') {
    nextTimestamps = pruneCatchupTimestamps(
      [...nextTimestamps, new Date(refMs).toISOString()],
      refMs,
    )
  }

  let nextPaused = current.catchupPausedByFailure
  if (summary.outcome !== 'cancelled') {
    const failedCount = summary.failedItems?.length ?? 0
    const succeeded = options.succeededCount ?? Math.max(0, summary.considered - failedCount)
    const zeroProgressFailure = summary.outcome === 'partial' && succeeded === 0 && failedCount > 0
    const hitFailure =
      summary.outcome === 'failed' ||
      Boolean(options.fatalAbort) ||
      (!options.softWallReached && zeroProgressFailure)
    if (hitFailure) {
      nextPaused = true
    } else if (
      summary.outcome === 'ok' ||
      summary.outcome === 'skipped' ||
      (summary.outcome === 'partial' && succeeded > 0 && failedCount === 0)
    ) {
      nextPaused = false
    }
  }

  return {
    standardCatchupTimestamps: nextTimestamps,
    catchupPausedByFailure: nextPaused,
  }
}

export function applyRecordedDreamRuns(
  current: StoredDreamState,
  summaries: readonly DreamRunSummary[],
  options: RecordDreamRunsOptions = {},
): StoredDreamState {
  const nextSchedules = {
    standard: { ...current.schedules.standard },
    crossMemory: { ...current.schedules.crossMemory },
    tidy: { ...current.schedules.tidy },
  }
  let lastRunAt = current.lastRunAt
  let lastOutcome = current.lastOutcome
  let lastError = current.lastError
  let standardCatchupTimestamps = [...current.standardCatchupTimestamps]
  let catchupPausedByFailure = current.catchupPausedByFailure
  const prepended: DreamRunSummary[] = []

  for (const summary of summaries) {
    const runMode = summary.mode ?? 'standard'
    if (shouldAdvanceModeScheduleClock(summary)) {
      if (runMode === 'cross_memory') {
        nextSchedules.crossMemory.lastRunAt = summary.createdAt
      } else if (runMode === 'tidy') {
        nextSchedules.tidy.lastRunAt = summary.createdAt
      } else {
        nextSchedules.standard.lastRunAt = summary.createdAt
      }
    }
    if (runMode === 'standard') {
      const nextCatchup = updateStandardCatchupState(
        { standardCatchupTimestamps, catchupPausedByFailure },
        summary,
        options,
      )
      standardCatchupTimestamps = nextCatchup.standardCatchupTimestamps
      catchupPausedByFailure = nextCatchup.catchupPausedByFailure
    }
    if (!options.preserveLastOutcome) {
      lastRunAt = summary.createdAt
      lastOutcome = summary.outcome
      lastError = summary.error
    } else if (lastRunAt === null) {
      lastRunAt = summary.createdAt
    }
    prepended.unshift(summary)
  }

  return {
    ...current,
    schedules: nextSchedules,
    standardCatchupTimestamps,
    catchupPausedByFailure,
    lastRunAt,
    lastOutcome,
    lastError,
    recentRuns: [...prepended, ...current.recentRuns].slice(0, RECENT_RUNS_LIMIT),
  }
}

export function evaluateStandardCatchup(input: {
  schedule: DreamScheduleInput
  standardCatchupTimestamps: readonly string[]
  catchupPausedByFailure: boolean
  lastStandardFinishedAt: string | null
  pending: StandardPendingSummary
  now: Date
  organizeEnabled?: boolean | undefined
}): StandardCatchupDecision {
  const nowMs = input.now.getTime()
  const cutoffMs = nowMs - STANDARD_CATCHUP_WINDOW_MS
  const recentCatchups24h = input.standardCatchupTimestamps.filter((ts) => {
    const ms = Date.parse(ts)
    return Number.isFinite(ms) && ms > cutoffMs && ms <= nowMs + 60_000
  }).length

  if (!input.schedule.enabled) {
    return { shouldEnqueue: false, catchupActive: false, pausedReason: null, recentCatchups24h }
  }
  if (input.pending.total === 0) {
    return {
      shouldEnqueue: false,
      catchupActive: false,
      pausedReason: input.pending.cooldown > 0 ? 'cooldown' : null,
      recentCatchups24h,
    }
  }
  if (input.pending.total < STANDARD_CATCHUP_THRESHOLD) {
    return { shouldEnqueue: false, catchupActive: false, pausedReason: null, recentCatchups24h }
  }
  if (input.catchupPausedByFailure) {
    return { shouldEnqueue: false, catchupActive: false, pausedReason: 'failed', recentCatchups24h }
  }
  if (recentCatchups24h >= STANDARD_CATCHUP_MAX_PER_24H) {
    return {
      shouldEnqueue: false,
      catchupActive: false,
      pausedReason: 'limit_24h',
      recentCatchups24h,
    }
  }
  if (input.organizeEnabled === false) {
    return { shouldEnqueue: false, catchupActive: false, pausedReason: null, recentCatchups24h }
  }

  const lastFinishedMs = input.lastStandardFinishedAt
    ? Date.parse(input.lastStandardFinishedAt)
    : Number.NaN
  const cooldownElapsed =
    !Number.isFinite(lastFinishedMs) || nowMs - lastFinishedMs >= STANDARD_CATCHUP_COOLDOWN_MS

  return {
    shouldEnqueue: cooldownElapsed,
    catchupActive: true,
    pausedReason: null,
    recentCatchups24h,
  }
}

export function buildDreamStateView(
  stored: StoredDreamState,
  now: Date,
  options: {
    running?: boolean | undefined
    progress?: DreamProgress | null | undefined
    runtime?: DreamRuntimeViewMeta | undefined
    standardCatchup?: StandardCatchupOverlay | undefined
  } = {},
): DreamState {
  const running = options.running ?? false
  const progress = options.progress ?? null
  const runtime = options.runtime
  return {
    enabled: stored.enabled,
    intervalHours: stored.intervalHours,
    schedules: enrichDreamSchedules(stored.schedules, now, options.standardCatchup),
    lastRunAt: stored.lastRunAt,
    lastOutcome: stored.lastOutcome,
    lastError: stored.lastError,
    recentRuns: stored.recentRuns,
    running,
    progress: running ? progress : null,
    ...(runtime?.activeJobId !== undefined ? { activeJobId: runtime.activeJobId } : {}),
    ...(runtime?.activeTask !== undefined ? { activeTask: runtime.activeTask } : {}),
    ...(runtime?.queued !== undefined ? { queued: runtime.queued } : {}),
    ...(runtime?.queueLimit !== undefined ? { queueLimit: runtime.queueLimit } : {}),
  }
}
