import type {
  DreamModeScheduleState,
  DreamState,
  OrganizeModelSummary,
  ReasoningEffort,
} from '@kioku/contracts'

// 与后台任务队列的 DREAM_CRON = '41 * * * *' 保持一致：每小时第 41 分巡检到期模式
export const DREAM_CRON_MINUTE = 41

const HOUR_MS = 3_600_000
const CRON_OFFSET_MS = DREAM_CRON_MINUTE * 60_000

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

function enrichModeSchedule(schedule: DreamScheduleInput, now: Date): DreamModeScheduleState {
  return {
    enabled: schedule.enabled,
    intervalHours: schedule.intervalHours,
    lastRunAt: schedule.lastRunAt,
    nextRunAt: computeNextDreamRunAt(schedule, now),
  }
}

export function enrichDreamSchedules(
  schedules: DreamScheduleMapInput,
  now: Date,
): NonNullable<DreamState['schedules']> {
  return {
    standard: enrichModeSchedule(schedules.standard, now),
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
