import {
  dreamTaskSignature,
  type DreamCatchupPausedReason,
  type DreamMode,
  type DreamRunParams,
  type DreamState,
  type StandardPendingSummary,
  type TriggerDreamRequest,
} from '@kioku/contracts'
import type { DropdownMenuItem } from '@nuxt/ui'

import { t } from './i18n'
import { icons } from './icons'
import { dreamModeLabels } from './labels'

export const STANDARD_CATCHUP_MENU_THRESHOLD = 48

export const STANDARD_SIGNATURE = dreamTaskSignature({ mode: 'standard' })
export const STANDARD_ALL_SIGNATURE = dreamTaskSignature({ mode: 'standard', all: true })
export const CROSS_MEMORY_SIGNATURE = dreamTaskSignature({
  mode: 'cross_memory',
  scope: 'full_corpus',
})
export const TIDY_FULL_SIGNATURE = dreamTaskSignature({
  mode: 'tidy',
  pinnedFirst: true,
  all: true,
})

export interface OrganizeScheduleItem {
  mode: DreamMode
  label: string
  icon: string
  enabled: boolean
  intervalHours: number
  lastRunAt: string | null
  nextRunAt: string | null
  catchupActive?: boolean
  catchupPausedReason?: DreamCatchupPausedReason | null
}

export interface ActiveDreamTaskEntry {
  mode: DreamMode
  params?: DreamRunParams | undefined
  signature: string
}

export interface CatchupBadgeInfo {
  label: string
  tone: 'is-info' | 'is-warn'
}

export function collectActiveDreamTaskEntries(state: DreamState | null): ActiveDreamTaskEntry[] {
  if (!state) return []
  const items: ActiveDreamTaskEntry[] = []
  if (state.running) {
    if (state.activeTask) {
      items.push({
        mode: state.activeTask.mode,
        params: state.activeTask.params,
        signature: dreamTaskSignature({ mode: state.activeTask.mode, ...state.activeTask.params }),
      })
    } else if (state.progress) {
      items.push({
        mode: state.progress.mode,
        signature: dreamTaskSignature({ mode: state.progress.mode }),
      })
    }
  }
  for (const q of state.queued ?? []) {
    items.push({
      mode: q.mode,
      params: q.params,
      signature: dreamTaskSignature({ mode: q.mode, ...q.params }),
    })
  }
  return items
}

// 镜像后端包容去重：同签名直接拦截；已有 standard(all=true) 运行或排队时禁用普通增量整理，普通批运行中允许再排队 1 个 all=true 追平
export function hasDreamRequestConflict(
  state: DreamState | null,
  req: Partial<TriggerDreamRequest>,
): boolean {
  const entries = collectActiveDreamTaskEntries(state)
  if (!entries.length) return false
  const sig = dreamTaskSignature(req)
  if (entries.some((item) => item.signature === sig)) return true
  const mode: DreamMode = req.mode === 'tidy' || req.mode === 'cross_memory' ? req.mode : 'standard'
  if (mode === 'standard' && !req.all && !req.targetShortIds?.length) {
    return entries.some(
      (item) =>
        item.mode === 'standard' &&
        item.params?.all === true &&
        !item.params?.targetShortIds?.length,
    )
  }
  return false
}

export interface StandardTriggerStatus {
  running: boolean
  runningAll: boolean
  queued: boolean
  queuedAll: boolean
}

export function resolveStandardTriggerStatus(state: DreamState | null): StandardTriggerStatus {
  if (!state) {
    return { running: false, runningAll: false, queued: false, queuedAll: false }
  }
  const activeTask = state.activeTask
  const runningUntargeted = Boolean(
    state.running &&
    (activeTask
      ? activeTask.mode === 'standard' && !activeTask.params?.targetShortIds?.length
      : state.progress?.mode === 'standard'),
  )
  const runningAll = Boolean(runningUntargeted && activeTask?.params?.all === true)
  const queuedUntargeted = (state.queued ?? []).filter(
    (q) => q.mode === 'standard' && !q.params?.targetShortIds?.length,
  )
  return {
    running: runningUntargeted,
    runningAll,
    queued: queuedUntargeted.length > 0,
    queuedAll: queuedUntargeted.some((q) => q.params?.all === true),
  }
}

export function buildOrganizeScheduleItems(state: DreamState | null): OrganizeScheduleItem[] {
  const sc = state?.schedules
  return [
    {
      mode: 'standard',
      label: dreamModeLabels.standard,
      icon: icons.sparkles,
      enabled: sc?.standard.enabled ?? state?.enabled ?? false,
      intervalHours: sc?.standard.intervalHours ?? state?.intervalHours ?? 24,
      lastRunAt: sc?.standard.lastRunAt ?? state?.lastRunAt ?? null,
      nextRunAt: sc?.standard.nextRunAt ?? null,
      ...(sc?.standard.catchupActive !== undefined
        ? { catchupActive: sc.standard.catchupActive }
        : {}),
      ...(sc?.standard.catchupPausedReason !== undefined
        ? { catchupPausedReason: sc.standard.catchupPausedReason }
        : {}),
    },
    {
      mode: 'cross_memory',
      label: dreamModeLabels.cross_memory,
      icon: icons.links,
      enabled: sc?.crossMemory.enabled ?? false,
      intervalHours: sc?.crossMemory.intervalHours ?? 168,
      lastRunAt: sc?.crossMemory.lastRunAt ?? null,
      nextRunAt: sc?.crossMemory.nextRunAt ?? null,
    },
    {
      mode: 'tidy',
      label: dreamModeLabels.tidy,
      icon: icons.tidy,
      enabled: sc?.tidy.enabled ?? false,
      intervalHours: sc?.tidy.intervalHours ?? 72,
      lastRunAt: sc?.tidy.lastRunAt ?? null,
      nextRunAt: sc?.tidy.nextRunAt ?? null,
    },
  ]
}

export function formatCatchupBadge(
  catchupActive?: boolean,
  catchupPausedReason?: DreamCatchupPausedReason | null,
): CatchupBadgeInfo | null {
  if (catchupActive) {
    return { label: t('organize.popover.catchupActive'), tone: 'is-info' }
  }
  if (catchupPausedReason === 'failed') {
    return { label: t('organize.popover.catchupPausedFailed'), tone: 'is-warn' }
  }
  if (catchupPausedReason === 'limit_24h') {
    return { label: t('organize.popover.catchupPausedLimit'), tone: 'is-warn' }
  }
  if (catchupPausedReason === 'cooldown') {
    return { label: t('organize.popover.catchupPausedCooldown'), tone: 'is-warn' }
  }
  return null
}

export function buildStandardMenuItems(options: {
  pending: StandardPendingSummary | null
  isDisabled: (req: Partial<TriggerDreamRequest>) => boolean
  onRunBatch: () => void
  onConfirmAll: () => void
}): DropdownMenuItem[][] {
  const total = options.pending?.total ?? 0
  if (total <= STANDARD_CATCHUP_MENU_THRESHOLD) return [[]]
  return [
    [
      {
        label: t('organize.inbox.standardBatchOption', { count: STANDARD_CATCHUP_MENU_THRESHOLD }),
        icon: icons.sparkles,
        disabled: options.isDisabled({ mode: 'standard' }),
        onSelect: options.onRunBatch,
      },
      {
        label: t('organize.inbox.standardAllOption', { count: total }),
        icon: icons.listChecks,
        disabled: options.isDisabled({ mode: 'standard', all: true }),
        onSelect: options.onConfirmAll,
      },
    ],
  ]
}

export function buildTidyMenuItems(options: {
  count: number
  isDisabled: (req: Partial<TriggerDreamRequest>) => boolean
  onRunBatch: (limit: number) => void
  onConfirmAll: () => void
}): DropdownMenuItem[][] {
  const { count } = options
  const list: DropdownMenuItem[] = []
  for (const limit of [10, 20] as const) {
    if (count > limit) {
      const req: Partial<TriggerDreamRequest> = { mode: 'tidy', pinnedFirst: true, limit }
      list.push({
        label: t('organize.inbox.tidyBatchOption', { count: limit }),
        icon: icons.tidy,
        disabled: options.isDisabled(req),
        onSelect: () => options.onRunBatch(limit),
      })
    }
  }
  if (count > 10) {
    const reqAll: Partial<TriggerDreamRequest> = { mode: 'tidy', pinnedFirst: true, all: true }
    list.push({
      label: t('organize.inbox.tidyAllOption', { count }),
      icon: icons.listChecks,
      disabled: options.isDisabled(reqAll),
      onSelect: options.onConfirmAll,
    })
  }
  return [list]
}
