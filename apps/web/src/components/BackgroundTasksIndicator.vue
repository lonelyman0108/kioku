<script setup lang="ts">
import type {
  DreamOutcome,
  DreamRunSummary,
  DreamState,
  EmbeddingBackfillState,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import { dreamModeLabels, dreamOutcomeLabels } from '../labels'
import { entryRoute, modelUsageRoute, settingsRoute } from '../routes'
import {
  collectNewDreamRuns,
  computeOverallProgress,
  filterVisibleHistory,
  findLatestInboxFailureRun,
  formatDreamTaskScope,
  isActiveTaskIssue,
  isAfterWatermark,
  isCascadeAbortedRun,
  isPlainCancelReason,
  latestFailedTimestamp,
  mergeTaskHistory,
  parseDismissedIssueKeys,
  serializeDismissedIssueKeys,
  splitTaskHistory,
  type TaskHistoryItem,
} from '../taskCenter'
import { formatRelative, formatTime } from '../time'
import {
  readStoredString,
  subscribeStoredString,
  UI_STORAGE_KEYS,
  writeStoredString,
} from '../uiState'
import ConsequenceModal from './ConsequenceModal.vue'
import ReadFailureNote from './ui/ReadFailureNote.vue'

const RING_SIZE = 18
const RING_STROKE = 2
const RING_CIRCUMFERENCE = Math.PI * (RING_SIZE - RING_STROKE)
const PARTIAL_FAILED_COLLAPSE_THRESHOLD = 5
const PARTIAL_FAILED_PREVIEW_COUNT = 3

const props = defineProps<{
  dreamState: DreamState | null
  embeddingBackfill: EmbeddingBackfillState | null
}>()

const route = useRoute()
const router = useRouter()
const toast = useToast()
const queryClient = useQueryClient()

const open = ref(false)
const historyExpanded = ref(false)
const expandedFailedKeys = ref<Record<string, boolean>>({})
const cancellingDream = ref(false)
const cancellingBackfill = ref(false)
const startingBackfill = ref(false)
const removingQueueId = ref<string | null>(null)
const clearingQueue = ref(false)
const clearQueueConfirmOpen = ref(false)
const clearQueueError = ref<string | null>(null)
const retryingKey = ref<string | null>(null)

const clearedBefore = ref<string | null>(readStoredString(UI_STORAGE_KEYS.tasksClearedBefore))
const ackErrorAt = ref<string | null>(readStoredString(UI_STORAGE_KEYS.tasksAckErrorAt))
const dismissedIssueKeys = ref<Set<string>>(
  parseDismissedIssueKeys(readStoredString(UI_STORAGE_KEYS.tasksDismissedIssueIds)),
)

const stops = [
  subscribeStoredString(UI_STORAGE_KEYS.tasksClearedBefore, (v) => (clearedBefore.value = v)),
  subscribeStoredString(UI_STORAGE_KEYS.tasksAckErrorAt, (v) => (ackErrorAt.value = v)),
  subscribeStoredString(
    UI_STORAGE_KEYS.tasksDismissedIssueIds,
    (v) => (dismissedIssueKeys.value = parseDismissedIssueKeys(v)),
  ),
]
onBeforeUnmount(() => stops.forEach((stop) => stop()))

// 仅在抽屉打开时按需读取模型与向量覆盖率，复用于模型设置页缓存
const modelsSettingsQuery = useQuery({
  queryKey: ['models-settings'] as const,
  queryFn: () => api.modelsSettings(),
  enabled: open,
  staleTime: 30_000,
})

const embeddingCoverage = computed(() => modelsSettingsQuery.data.value?.embeddingCoverage ?? null)
const missingEmbeddings = computed(() =>
  embeddingCoverage.value?.model
    ? Math.max(0, embeddingCoverage.value.total - embeddingCoverage.value.embedded)
    : 0,
)
const canCloseDrawer = computed(() => !clearQueueConfirmOpen.value && !clearingQueue.value)

const dreamRunning = computed(() => Boolean(props.dreamState?.running))
const dreamProgress = computed(() => props.dreamState?.progress ?? null)
const activeDreamTask = computed(() => props.dreamState?.activeTask ?? null)
const queuedDreamTasks = computed(() => props.dreamState?.queued ?? [])
const queuedCount = computed(() => queuedDreamTasks.value.length)
const backfillRunning = computed(() => Boolean(props.embeddingBackfill?.running))
const activeCount = computed(() => (dreamRunning.value ? 1 : 0) + (backfillRunning.value ? 1 : 0))
const hasBusyTasks = computed(() => activeCount.value > 0 || queuedCount.value > 0)
const ringCount = computed(() => (activeCount.value > 0 ? activeCount.value : queuedCount.value))

const allHistory = computed(() => mergeTaskHistory(props.dreamState, props.embeddingBackfill))
const splitHistory = computed(() => splitTaskHistory(allHistory.value, dismissedIssueKeys.value))
const pinnedIssues = computed(() => splitHistory.value.issues)
const archivedHistory = computed(() =>
  filterVisibleHistory(splitHistory.value.recent, clearedBefore.value),
)

const unreadIssues = computed(() =>
  pinnedIssues.value.filter((item) => isAfterWatermark(item.finishedAt, ackErrorAt.value)),
)
const unreadFailedCount = computed(() => unreadIssues.value.length)
const unreadOnlyPartial = computed(
  () =>
    unreadIssues.value.length > 0 && unreadIssues.value.every((item) => item.outcome === 'partial'),
)
const unreadBadgeText = computed(() =>
  unreadFailedCount.value > 9 ? '9+' : String(unreadFailedCount.value),
)

const overallProgress = computed(() =>
  computeOverallProgress(props.dreamState, props.embeddingBackfill),
)
const ringDashArray = computed(() => {
  const ratio = overallProgress.value === null ? 0.28 : overallProgress.value / 100
  return `${(ratio * RING_CIRCUMFERENCE).toFixed(2)} ${RING_CIRCUMFERENCE.toFixed(2)}`
})

type TaskKey =
  Extract<WebMessageKey, `organize.tasks.${string}`> extends `organize.tasks.${infer K}` ? K : never
const tt = (k: TaskKey, params?: Record<string, string | number>) =>
  t(`organize.tasks.${k}`, params)

const activeDreamMode = computed(
  () => dreamProgress.value?.mode ?? activeDreamTask.value?.mode ?? 'standard',
)
const dreamModeLabel = computed(() => dreamModeLabels[activeDreamMode.value])
const activeDreamTriggerLabel = computed(() =>
  tt(activeDreamTask.value?.trigger === 'scheduled' ? 'triggerScheduled' : 'triggerManual'),
)
const dreamStageText = computed(() => {
  if (dreamProgress.value?.stage) return tt('stageInProgress', { stage: dreamProgress.value.stage })
  if (dreamProgress.value && dreamProgress.value.total > 0) {
    return tt('modeInProgress', { mode: dreamModeLabel.value })
  }
  return tt('preparing')
})
const dreamPercent = computed(() => {
  const p = dreamProgress.value
  return p && p.total > 0 ? Math.min(100, Math.round((p.processed / p.total) * 100)) : null
})

const dreamQueueSummaryText = computed(() => {
  if (dreamRunning.value && queuedCount.value > 0) {
    return tt('queueSummaryRunningAndQueued', { queued: queuedCount.value })
  }
  if (dreamRunning.value) return tt('queueSummaryRunning')
  if (queuedCount.value > 0) return tt('queueSummaryQueued', { queued: queuedCount.value })
  return t('organize.status.idle')
})

const backfillPercent = computed(() => {
  const b = props.embeddingBackfill
  return b && b.total > 0 ? Math.min(100, Math.round((b.processed / b.total) * 100)) : null
})
const scaleStyle = (p: number) => ({ transform: `scaleX(${Math.max(0, Math.min(100, p)) / 100})` })

const triggerTooltip = computed(() => {
  const parts: string[] = []
  if (activeCount.value > 0) {
    parts.push(
      overallProgress.value !== null
        ? tt('tooltipRunningPercent', { count: activeCount.value, percent: overallProgress.value })
        : tt('tooltipRunning', { count: activeCount.value }),
    )
  }
  if (queuedCount.value > 0) parts.push(tt('queueSummaryQueued', { queued: queuedCount.value }))
  if (unreadFailedCount.value > 0) {
    parts.push(
      unreadOnlyPartial.value && unreadFailedCount.value === 1
        ? tt('tooltipPartialFailure')
        : tt('tooltipUnreadIssues', { count: unreadFailedCount.value }),
    )
  }
  return parts.length === 0
    ? tt('tooltipIdle')
    : tt('tooltipSummary', { summary: parts.join(' · ') })
})

function advanceWatermark(target: typeof ackErrorAt, storageKey: string, candidate: string | null) {
  if (!candidate) return
  if (target.value && !isAfterWatermark(candidate, target.value)) return
  target.value = candidate
  writeStoredString(storageKey, candidate)
}

function acknowledgeErrors() {
  const latestFail = latestFailedTimestamp(pinnedIssues.value, dismissedIssueKeys.value)
  advanceWatermark(ackErrorAt, UI_STORAGE_KEYS.tasksAckErrorAt, latestFail)
}

watch(open, (visible) => {
  if (visible) {
    acknowledgeErrors()
    void queryClient.invalidateQueries({ queryKey: ['inbox'] })
    void queryClient.invalidateQueries({ queryKey: ['models-settings'] })
  } else {
    clearQueueConfirmOpen.value = false
    clearQueueError.value = null
  }
})

watch(pinnedIssues, () => open.value && acknowledgeErrors())

function persistDismissedKey(key: string) {
  if (dismissedIssueKeys.value.has(key)) return
  const next = new Set(dismissedIssueKeys.value)
  next.add(key)
  dismissedIssueKeys.value = next
  writeStoredString(UI_STORAGE_KEYS.tasksDismissedIssueIds, serializeDismissedIssueKeys(next))
}

function dismissIssue(item: TaskHistoryItem) {
  persistDismissedKey(item.key)
  const latestFailure = findLatestInboxFailureRun(props.dreamState)
  if (item.source === 'dream' && latestFailure && item.id === latestFailure.id) {
    const prevDismissed = readStoredString(UI_STORAGE_KEYS.inboxFailureDismissedAt)
    if (!prevDismissed || isAfterWatermark(item.finishedAt, prevDismissed)) {
      writeStoredString(UI_STORAGE_KEYS.inboxFailureDismissedAt, item.finishedAt)
    }
  }
}

function visibleFailedItems(item: TaskHistoryItem) {
  const list = item.failedItems ?? []
  if (list.length <= PARTIAL_FAILED_COLLAPSE_THRESHOLD || expandedFailedKeys.value[item.key]) {
    return list
  }
  return list.slice(0, PARTIAL_FAILED_PREVIEW_COUNT)
}

function hiddenFailedCount(item: TaskHistoryItem): number {
  const total = item.failedItems?.length ?? 0
  if (total <= PARTIAL_FAILED_COLLAPSE_THRESHOLD || expandedFailedKeys.value[item.key]) return 0
  return total - PARTIAL_FAILED_PREVIEW_COUNT
}

function toggleFailedItemsExpand(key: string) {
  expandedFailedKeys.value = { ...expandedFailedKeys.value, [key]: !expandedFailedKeys.value[key] }
}

function clearHistory() {
  advanceWatermark(
    clearedBefore,
    UI_STORAGE_KEYS.tasksClearedBefore,
    archivedHistory.value[0]?.finishedAt ?? null,
  )
}

const OUTCOME_TONES: Record<DreamOutcome, string> = {
  ok: 'is-ok',
  failed: 'is-err',
  partial: 'is-warn',
  skipped: 'is-neutral',
  cancelled: 'is-neutral',
}
const outcomeTone = (outcome: DreamOutcome) => OUTCOME_TONES[outcome]
const outcomeTagText = (item: TaskHistoryItem) => dreamOutcomeLabels[item.outcome]

const isBackfillBusy = (item: TaskHistoryItem) =>
  item.source === 'backfill' && (backfillRunning.value || startingBackfill.value)
const isRetryButtonDisabled = (item: TaskHistoryItem) =>
  Boolean(retryingKey.value && retryingKey.value !== item.key) || isBackfillBusy(item)
const isRerunButtonDisabled = (item: TaskHistoryItem) =>
  Boolean(retryingKey.value) || isBackfillBusy(item)

function retryButtonLabel(item: TaskHistoryItem): string {
  if (item.source === 'backfill' && backfillRunning.value) return tt('backfillRunningBtn')
  if (item.source === 'dream' && item.outcome === 'partial' && item.failedItems?.length) {
    return t('organize.actions.retryFailedCount', { count: item.failedItems.length })
  }
  return tt('retryNow')
}

function makeOrganizeToastActions() {
  if (route.name === 'organize') return undefined
  return [
    {
      label: tt('goToOrganize'),
      icon: icons.listChecks,
      color: 'neutral' as const,
      variant: 'outline' as const,
      onClick: () => void router.push({ name: 'organize' }),
    },
  ]
}

function taskUsageRoute(item: TaskHistoryItem) {
  if (item.id && item.id !== item.finishedAt) {
    return item.source === 'backfill'
      ? modelUsageRoute({ jobId: item.id })
      : modelUsageRoute({ dreamRunId: item.id })
  }
  return modelUsageRoute({
    tab: 'logs',
    kind: item.source === 'backfill' ? 'embedding' : 'chat_llm',
  })
}

const TOAST_COLORS: Record<DreamOutcome, 'error' | 'warning' | 'success' | 'neutral'> = {
  ok: 'success',
  partial: 'warning',
  failed: 'error',
  skipped: 'neutral',
  cancelled: 'neutral',
}

function notifyError(err: unknown, fallback: TaskKey) {
  toast.add({ title: err instanceof ApiError ? err.message : tt(fallback), color: 'error' })
}

function notifyDreamRunCompletion(run: DreamRunSummary) {
  const mode = run.mode ? dreamModeLabels[run.mode] : tt('memoryOrganize')
  const actions = makeOrganizeToastActions()
  let title = tt('toastDreamSkipped', { mode })
  let description: string | undefined
  let showActions = false
  if (run.outcome === 'cancelled') {
    title =
      run.suggested > 0
        ? tt('toastDreamCancelledWithSuggested', { mode, count: run.suggested })
        : tt('toastDreamCancelled', { mode })
    if (run.abortedReason && !isPlainCancelReason(run.abortedReason))
      description = run.abortedReason
    showActions = run.suggested > 0
  } else if (run.outcome === 'failed') {
    title = run.error
      ? tt('toastDreamFailedWithError', { mode, error: run.error })
      : tt('toastDreamFailed', { mode })
    showActions = true
  } else if (run.outcome === 'partial') {
    title =
      run.suggested > 0
        ? tt('toastDreamPartialWithSuggested', { mode, count: run.suggested })
        : tt('toastDreamPartial', { mode })
    description = run.error?.trim() || run.failedItems?.[0]?.reason?.trim()
    showActions = true
  } else if (run.outcome === 'ok') {
    title =
      run.suggested > 0
        ? tt('toastDreamDoneWithSuggested', { mode, count: run.suggested })
        : tt('toastDreamDoneEmpty', { mode })
    showActions = run.suggested > 0
  }
  toast.add({
    title,
    ...(description ? { description } : {}),
    color: TOAST_COLORS[run.outcome],
    orientation: 'horizontal',
    ...(showActions && actions ? { actions } : {}),
  })
}

// 按 recentRuns 增量推送每条新完成记录，结合时间水位防止游标掉出保留窗或批量积压时轰炸提示
const initializedDream = ref(false)
const lastSeenDreamRunId = ref<string | null>(null)
const lastSeenDreamRunAt = ref<string | null>(null)
watch(
  () => props.dreamState?.recentRuns,
  (runs) => {
    if (!props.dreamState) return
    const list = runs ?? []
    if (!initializedDream.value) {
      initializedDream.value = true
      lastSeenDreamRunId.value = list[0]?.id ?? null
      lastSeenDreamRunAt.value = list[0]?.createdAt ?? new Date().toISOString()
      return
    }
    const newRuns = collectNewDreamRuns(list, lastSeenDreamRunId.value, lastSeenDreamRunAt.value)
    if (!newRuns.length) return
    lastSeenDreamRunId.value = list[0]!.id
    lastSeenDreamRunAt.value = list[0]!.createdAt
    let cascadeAbortedCount = 0
    const directRuns: DreamRunSummary[] = []
    for (const run of newRuns) {
      if (isCascadeAbortedRun(run)) cascadeAbortedCount++
      else directRuns.push(run)
    }
    if (directRuns.length > 3) {
      const suggestedTotal = directRuns.reduce((sum, run) => sum + run.suggested, 0)
      const failedCount = directRuns.filter((run) => run.outcome === 'failed').length
      const partialCount = directRuns.filter((run) => run.outcome === 'partial').length
      const actions = makeOrganizeToastActions()
      const descBits: string[] = []
      if (suggestedTotal > 0) descBits.push(tt('toastBatchSuggested', { count: suggestedTotal }))
      if (failedCount > 0) descBits.push(tt('toastBatchFailed', { count: failedCount }))
      if (partialCount > 0) descBits.push(tt('toastBatchPartial', { count: partialCount }))
      toast.add({
        title: tt('toastBatchDone', { count: directRuns.length }),
        ...(descBits.length ? { description: descBits.join(' · ') } : {}),
        color: failedCount > 0 ? 'error' : partialCount > 0 ? 'warning' : 'success',
        orientation: 'horizontal',
        ...(actions ? { actions } : {}),
      })
    } else {
      for (const run of directRuns) notifyDreamRunCompletion(run)
    }
    if (cascadeAbortedCount > 0) {
      toast.add({
        title: tt('toastCascadeAborted', { count: cascadeAbortedCount }),
        color: 'error',
        orientation: 'horizontal',
      })
    }
  },
  { immediate: true },
)

const initializedBackfill = ref(false)
const lastSeenBackfillRunId = ref<string | null>(null)
function currentBackfillRunKey(state: EmbeddingBackfillState | null): string | null {
  return state?.recentRuns?.[0]?.id ?? state?.lastFinishedAt ?? null
}
watch(
  () => [props.embeddingBackfill?.running, currentBackfillRunKey(props.embeddingBackfill)] as const,
  ([running, runKey]) => {
    const bf = props.embeddingBackfill
    if (!bf) return
    if (!initializedBackfill.value) {
      initializedBackfill.value = true
      lastSeenBackfillRunId.value = runKey
      return
    }
    if (!running && runKey && runKey !== lastSeenBackfillRunId.value) {
      lastSeenBackfillRunId.value = runKey
      void queryClient.invalidateQueries({ queryKey: ['models-settings'] })
      if (bf.lastOutcome === 'cancelled') {
        toast.add({
          title:
            bf.lastUpdatedCount > 0
              ? tt('toastBackfillCancelledWithCount', { count: bf.lastUpdatedCount })
              : tt('toastBackfillCancelled'),
          color: 'neutral',
        })
      } else if (bf.lastOutcome === 'failed') {
        toast.add({
          title: bf.lastError
            ? tt('toastBackfillFailedWithError', { error: bf.lastError })
            : tt('toastBackfillFailed'),
          color: 'error',
        })
      } else if (bf.lastOutcome === 'ok') {
        toast.add({
          title:
            bf.lastUpdatedCount > 0
              ? tt('toastBackfillDoneWithCount', { count: bf.lastUpdatedCount })
              : tt('toastBackfillUpToDate'),
          color: 'success',
        })
      }
    }
  },
  { immediate: true },
)

async function cancelDream() {
  if (cancellingDream.value) return
  cancellingDream.value = true
  try {
    const res = await api.cancelDream()
    if (!res.cancelled) toast.add({ title: tt('toastNoCancelDream'), color: 'neutral' })
    void queryClient.invalidateQueries({ queryKey: ['inbox'] })
  } catch (err) {
    notifyError(err, 'toastCancelDreamFailed')
  } finally {
    cancellingDream.value = false
  }
}

async function removeQueuedTask(jobId: string, modeLabel: string) {
  if (removingQueueId.value || clearingQueue.value) return
  removingQueueId.value = jobId
  try {
    const res = await api.removeQueuedDream(jobId)
    toast.add({
      title: res.removed
        ? tt('toastQueueRemoved', { mode: modeLabel })
        : tt('toastQueueAlreadyStarted'),
      color: 'neutral',
    })
    await queryClient.invalidateQueries({ queryKey: ['inbox'] })
  } catch (err) {
    notifyError(err, 'toastQueueRemoveFailed')
  } finally {
    removingQueueId.value = null
  }
}

function requestClearQueue() {
  if (clearingQueue.value || queuedCount.value < 2) return
  clearQueueError.value = null
  clearQueueConfirmOpen.value = true
}

async function confirmClearQueue() {
  if (clearingQueue.value) return
  clearingQueue.value = true
  clearQueueError.value = null
  try {
    const res = await api.clearDreamQueue()
    clearQueueConfirmOpen.value = false
    toast.add({
      title:
        res.removed > 0 ? tt('toastQueueCleared', { count: res.removed }) : tt('toastQueueEmpty'),
      color: 'neutral',
    })
    await queryClient.invalidateQueries({ queryKey: ['inbox'] })
  } catch (err) {
    clearQueueError.value = err instanceof ApiError ? err.message : tt('toastQueueClearFailed')
  } finally {
    clearingQueue.value = false
  }
}

async function startBackfill() {
  if (startingBackfill.value || backfillRunning.value) return false
  startingBackfill.value = true
  try {
    const res = await api.backfillEmbeddings()
    toast.add({
      title:
        res.queued > 0
          ? tt('toastBackfillStarted', { count: res.queued })
          : tt('toastBackfillUpToDate'),
      color: res.queued > 0 ? 'success' : 'neutral',
    })
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['inbox'] }),
      queryClient.invalidateQueries({ queryKey: ['models-settings'] }),
    ])
    return res.queued > 0
  } catch (err) {
    notifyError(err, 'toastBackfillStartFailed')
    return false
  } finally {
    startingBackfill.value = false
  }
}

async function cancelBackfill() {
  if (cancellingBackfill.value) return
  cancellingBackfill.value = true
  try {
    const res = await api.cancelEmbeddingBackfill()
    if (!res.cancelled) toast.add({ title: tt('toastNoCancelBackfill'), color: 'neutral' })
    void queryClient.invalidateQueries({ queryKey: ['inbox'] })
    void queryClient.invalidateQueries({ queryKey: ['models-settings'] })
  } catch (err) {
    notifyError(err, 'toastCancelBackfillFailed')
  } finally {
    cancellingBackfill.value = false
  }
}

async function retryHistoryItem(item: TaskHistoryItem, scope?: 'failed_only' | 'full') {
  if (retryingKey.value) return
  retryingKey.value = item.key
  try {
    if (item.source === 'backfill') {
      const started = await startBackfill()
      if (started && isActiveTaskIssue(item, dismissedIssueKeys.value))
        persistDismissedKey(item.key)
      return
    }
    const targetScope =
      scope ?? (item.outcome === 'partial' && item.failedItems?.length ? 'failed_only' : 'full')
    const res = await api.retryDreamRun(item.id, { scope: targetScope })
    if (res.started) {
      if (res.status === 'queued') {
        toast.add({
          title: tt('toastQueuedAtPosition', { position: res.position ?? 1 }),
          description: item.title,
          color: 'success',
        })
      } else {
        toast.add({
          title:
            targetScope === 'failed_only' && item.failedItems?.length
              ? tt('toastRetryFailedStarted', { count: item.failedItems.length })
              : tt('toastRerunStarted', { title: item.title }),
          color: 'success',
        })
      }
    } else {
      toast.add({ title: res.reason ?? tt('toastRerunUnavailable'), color: 'neutral' })
    }
    await queryClient.invalidateQueries({ queryKey: ['inbox'] })
  } catch (err) {
    notifyError(err, 'toastRetryFailed')
  } finally {
    retryingKey.value = null
  }
}
</script>

<template>
  <USlideover
    :open="open"
    side="right"
    :title="tt('drawerTitle')"
    :dismissible="canCloseDrawer"
    :close="canCloseDrawer"
    :ui="{ content: 'max-w-[26.5rem] sm:max-w-[26.5rem]', body: 'p-0 sm:p-0' }"
    @update:open="(v) => (v || canCloseDrawer) && (open = v)"
  >
    <button
      type="button"
      class="task-trigger tabular-nums"
      :class="{
        'is-running': hasBusyTasks,
        'is-error': !hasBusyTasks && unreadFailedCount > 0 && !unreadOnlyPartial,
        'is-warning': !hasBusyTasks && unreadFailedCount > 0 && unreadOnlyPartial,
        'has-badge': unreadFailedCount > 0,
      }"
      :title="triggerTooltip"
      :aria-label="triggerTooltip"
      :aria-expanded="open"
    >
      <span v-if="hasBusyTasks" class="ring-box" aria-hidden="true">
        <svg
          class="ring-svg"
          :class="{ 'is-indeterminate': overallProgress === null }"
          :width="RING_SIZE"
          :height="RING_SIZE"
          :viewBox="`0 0 ${RING_SIZE} ${RING_SIZE}`"
        >
          <circle
            class="ring-track"
            :cx="RING_SIZE / 2"
            :cy="RING_SIZE / 2"
            :r="(RING_SIZE - RING_STROKE) / 2"
            fill="none"
            :stroke-width="RING_STROKE"
          />
          <circle
            class="ring-arc"
            :cx="RING_SIZE / 2"
            :cy="RING_SIZE / 2"
            :r="(RING_SIZE - RING_STROKE) / 2"
            fill="none"
            :stroke-width="RING_STROKE"
            :stroke-dasharray="ringDashArray"
          />
        </svg>
        <span class="ring-count">{{ ringCount }}</span>
      </span>
      <UIcon
        v-else
        :name="
          unreadFailedCount > 0
            ? unreadOnlyPartial
              ? icons.warning
              : icons.error
            : icons.tasksIdle
        "
        class="k-icon-15 idle-icon"
        :class="{
          'is-error': unreadFailedCount > 0 && !unreadOnlyPartial,
          'is-warning': unreadFailedCount > 0 && unreadOnlyPartial,
        }"
        aria-hidden="true"
      />
      <span v-if="unreadFailedCount > 0" class="corner-badge" aria-hidden="true">
        {{ unreadBadgeText }}
      </span>
    </button>

    <template #body>
      <div class="drawer-shell tabular-nums">
        <!-- 异常任务置顶区块，无未处理异常时整块隐藏 -->
        <section
          v-if="pinnedIssues.length > 0"
          class="k-drawer-section"
          :aria-label="tt('issuesSectionAria')"
        >
          <div class="section-head">
            <h3 class="section-title is-error">
              {{ tt('issuesHeading', { count: pinnedIssues.length }) }}
            </h3>
          </div>

          <div class="issue-list">
            <article
              v-for="item in pinnedIssues"
              :key="item.key"
              class="issue-item"
              :class="{ 'is-partial': item.outcome === 'partial' }"
            >
              <div class="issue-top flex min-w-0 items-center justify-between gap-2">
                <span class="flex min-w-0 flex-1 items-center gap-1.5">
                  <span
                    class="k-truncate text-[13px] font-semibold text-highlighted"
                    :title="item.title"
                  >
                    {{ item.title }}
                  </span>
                  <span class="k-tag shrink-0" :class="outcomeTone(item.outcome)">
                    {{ outcomeTagText(item) }}
                  </span>
                </span>
                <time
                  class="item-time"
                  :datetime="item.finishedAt"
                  :title="formatTime(item.finishedAt)"
                >
                  {{ formatRelative(item.finishedAt) }}
                </time>
              </div>

              <p class="issue-reason" :class="{ 'is-error': item.outcome === 'failed' }">
                {{ item.errorDetail || item.summary }}
              </p>

              <div v-if="item.outcome === 'partial' && item.failedItems?.length" class="issue-ids">
                <div v-for="fi in visibleFailedItems(item)" :key="fi.shortId" class="issue-id-line">
                  <RouterLink
                    :to="entryRoute(fi.shortId)"
                    class="issue-id-link"
                    :title="
                      fi.title
                        ? t('organize.common.titleWithId', { title: fi.title, shortId: fi.shortId })
                        : fi.shortId
                    "
                    @click="open = false"
                  >
                    {{ fi.shortId }}
                  </RouterLink>
                  <span class="issue-id-reason">{{ fi.reason }}</span>
                </div>

                <UButton
                  v-if="item.failedItems.length > PARTIAL_FAILED_COLLAPSE_THRESHOLD"
                  size="xs"
                  color="neutral"
                  variant="link"
                  class="self-start p-0"
                  @click="toggleFailedItemsExpand(item.key)"
                >
                  {{
                    hiddenFailedCount(item) > 0
                      ? tt('expandRemainingFailed', { count: hiddenFailedCount(item) })
                      : tt('collapseDetails')
                  }}
                </UButton>
              </div>

              <div class="issue-actions">
                <UButton
                  size="xs"
                  color="primary"
                  variant="outline"
                  :icon="icons.refresh"
                  :loading="retryingKey === item.key"
                  :disabled="isRetryButtonDisabled(item)"
                  @click="retryHistoryItem(item)"
                >
                  {{ retryButtonLabel(item) }}
                </UButton>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :icon="icons.barChart"
                  :to="taskUsageRoute(item)"
                  @click="open = false"
                >
                  {{ t('organize.popover.usageLink') }}
                </UButton>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :icon="icons.cancel"
                  :disabled="retryingKey === item.key"
                  @click="dismissIssue(item)"
                >
                  {{ tt('dismiss') }}
                </UButton>
              </div>
            </article>
          </div>
        </section>

        <!-- 记忆整理顺序队列区块 -->
        <section class="k-drawer-section" :aria-label="tt('memoryOrganize')">
          <div class="section-head">
            <h3 class="section-title">{{ tt('memoryOrganize') }}</h3>
            <div class="section-meta-right">
              <span class="section-hint">{{ dreamQueueSummaryText }}</span>
              <UButton
                v-if="queuedCount >= 2"
                size="xs"
                color="neutral"
                variant="ghost"
                :icon="icons.eraser"
                :loading="clearingQueue"
                @click="requestClearQueue"
              >
                {{ clearingQueue ? tt('clearingQueue') : tt('clearQueue') }}
              </UButton>
            </div>
          </div>

          <p v-if="!dreamRunning && queuedCount === 0" class="section-empty-line">
            {{ tt('noOrganizeTasks') }}
          </p>

          <div v-else class="tl-list">
            <div v-if="dreamRunning" class="tl-row">
              <div class="tl-axis" aria-hidden="true">
                <span class="tl-dot is-active" />
                <span class="tl-line" />
              </div>
              <div class="tl-body is-active">
                <div class="tl-top">
                  <span class="tl-title">{{ dreamModeLabel }}</span>
                  <span v-if="dreamProgress && dreamProgress.total > 0" class="tl-stat">
                    {{ dreamProgress.processed }}/{{ dreamProgress.total }} · {{ dreamPercent }}%
                  </span>
                  <span v-else class="tl-stat">{{ tt('preparing') }}</span>
                </div>

                <p class="tl-sub">
                  {{ activeDreamTriggerLabel }} · {{ dreamStageText
                  }}{{
                    dreamProgress && dreamProgress.suggested > 0
                      ? tt('suggestedSuffix', { count: dreamProgress.suggested })
                      : ''
                  }}
                </p>

                <div
                  class="progress-track"
                  role="progressbar"
                  :aria-label="tt('dreamProgressAria')"
                  aria-valuemin="0"
                  aria-valuemax="100"
                  :aria-valuenow="dreamPercent ?? undefined"
                >
                  <div
                    v-if="dreamPercent !== null"
                    class="progress-fill"
                    :style="scaleStyle(dreamPercent)"
                  />
                  <div v-else class="progress-indeterminate" />
                </div>

                <div class="tl-actions">
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    :icon="icons.listChecks"
                    :to="{ name: 'organize' }"
                    @click="open = false"
                  >
                    {{ tt('goToOrganize') }}
                  </UButton>
                  <UButton
                    size="xs"
                    color="error"
                    variant="ghost"
                    :icon="icons.stop"
                    :loading="cancellingDream"
                    @click="cancelDream"
                  >
                    {{ cancellingDream ? tt('cancelling') : t('common.cancel') }}
                  </UButton>
                </div>
              </div>
            </div>

            <div v-for="(q, idx) in queuedDreamTasks" :key="q.id" class="tl-row">
              <div class="tl-axis" aria-hidden="true">
                <span class="tl-dot" />
                <span class="tl-line" />
              </div>
              <div class="tl-body is-queued">
                <div class="tl-queued-info">
                  <div class="tl-queued-title">
                    <span class="tl-seq">#{{ idx + 1 }}</span>
                    <span>{{ dreamModeLabels[q.mode] }}</span>
                  </div>
                  <p class="tl-sub k-truncate">
                    {{ tt(q.trigger === 'scheduled' ? 'triggerScheduled' : 'triggerManual') }}
                    · {{ formatDreamTaskScope(q.mode, q.params, q.targetCount) }}
                  </p>
                </div>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :icon="icons.cancel"
                  :loading="removingQueueId === q.id"
                  :disabled="clearingQueue"
                  class="shrink-0"
                  @click="removeQueuedTask(q.id, dreamModeLabels[q.mode])"
                >
                  {{ tt('remove') }}
                </UButton>
              </div>
            </div>
          </div>
        </section>

        <!-- 向量索引状态与补齐区块 -->
        <section class="k-drawer-section" :aria-label="tt('vectorSection')">
          <div class="section-head">
            <h3 class="section-title">{{ tt('vectorSection') }}</h3>
          </div>

          <div v-if="backfillRunning" class="tl-body is-active">
            <div class="tl-top">
              <span class="tl-title">{{ tt('backfillActiveTitle') }}</span>
              <span v-if="embeddingBackfill && embeddingBackfill.total > 0" class="tl-stat">
                {{ embeddingBackfill.processed }}/{{ embeddingBackfill.total }} ·
                {{ backfillPercent }}%
              </span>
              <span v-else class="tl-stat">{{ tt('preparing') }}</span>
            </div>

            <p class="tl-sub">{{ embeddingBackfill?.model || tt('backfillActiveFallback') }}</p>

            <div
              class="progress-track"
              role="progressbar"
              :aria-label="tt('backfillProgressAria')"
              aria-valuemin="0"
              aria-valuemax="100"
              :aria-valuenow="backfillPercent ?? undefined"
            >
              <div
                v-if="backfillPercent !== null"
                class="progress-fill"
                :style="scaleStyle(backfillPercent)"
              />
              <div v-else class="progress-indeterminate" />
            </div>

            <div class="tl-actions">
              <UButton
                size="xs"
                color="error"
                variant="ghost"
                :icon="icons.stop"
                :loading="cancellingBackfill"
                @click="cancelBackfill"
              >
                {{ cancellingBackfill ? tt('cancelling') : t('common.cancel') }}
              </UButton>
            </div>
          </div>

          <template v-else>
            <ReadFailureNote
              v-if="modelsSettingsQuery.isError.value"
              :query="modelsSettingsQuery"
              size="xs"
            />

            <div
              v-if="modelsSettingsQuery.isPending.value && !modelsSettingsQuery.data.value"
              class="vec-skeleton"
              role="status"
              :aria-label="tt('loadingVectorAria')"
            >
              <USkeleton class="h-9 w-full" />
            </div>

            <div
              v-else-if="embeddingCoverage?.model && missingEmbeddings > 0"
              class="vec-inline-row"
            >
              <span class="vec-summary">
                <strong class="vec-ratio"
                  >{{ embeddingCoverage.embedded }}/{{ embeddingCoverage.total }}</strong
                >
                <span class="vec-missing">{{
                  tt('missingEmbeddings', { count: missingEmbeddings })
                }}</span>
              </span>
              <UButton
                size="xs"
                color="neutral"
                variant="outline"
                :icon="icons.database"
                :loading="startingBackfill"
                @click="startBackfill"
              >
                {{ tt('backfillAction') }}
              </UButton>
            </div>

            <p v-else-if="embeddingCoverage?.model" class="section-empty-line">
              <span class="vec-ratio"
                >{{ embeddingCoverage.embedded }}/{{ embeddingCoverage.total }}</span
              >
              {{ tt('allIndexedSuffix') }}
            </p>

            <div v-else-if="modelsSettingsQuery.data.value" class="vec-unconfigured">
              <span class="section-empty-line">{{ tt('noEmbeddingModel') }}</span>
              <RouterLink
                :to="settingsRoute('routing')"
                class="text-primary text-xs vec-settings-link"
                @click="open = false"
              >
                {{ tt('routingLink') }}
              </RouterLink>
            </div>
          </template>
        </section>

        <!-- 近期记录（默认收起） -->
        <section class="k-drawer-section" :aria-label="tt('historySectionAria')">
          <button
            type="button"
            class="history-fold-btn k-touch-36"
            :aria-expanded="historyExpanded"
            @click="historyExpanded = !historyExpanded"
          >
            <span class="history-fold-lead">
              <UIcon
                :name="historyExpanded ? icons.chevronDown : icons.chevronRight"
                class="k-icon-13"
                aria-hidden="true"
              />
              <span>{{ tt('historyHeading', { count: archivedHistory.length }) }}</span>
            </span>
            <span class="history-fold-hint">{{
              historyExpanded ? t('organize.actions.collapse') : t('organize.actions.expand')
            }}</span>
          </button>

          <div v-if="historyExpanded" class="archived-wrap">
            <div v-if="archivedHistory.length > 0" class="archived-toolbar">
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                :icon="icons.eraser"
                @click="clearHistory"
              >
                {{ tt('clearHistory') }}
              </UButton>
            </div>

            <ul v-if="archivedHistory.length > 0" class="archived-list">
              <li v-for="item in archivedHistory" :key="item.key" class="archived-item">
                <div class="archived-main">
                  <div class="archived-top flex min-w-0 items-center justify-between gap-2">
                    <span class="flex min-w-0 flex-1 items-center gap-1.5">
                      <span class="k-truncate font-medium text-highlighted" :title="item.title">
                        {{ item.title }}
                      </span>
                      <span v-if="item.trigger === 'scheduled'" class="k-tag is-neutral shrink-0">
                        {{ t('organize.trigger.scheduled') }}
                      </span>
                      <span class="k-tag shrink-0" :class="outcomeTone(item.outcome)">
                        {{ outcomeTagText(item) }}
                      </span>
                      <span v-if="item.retriedByRunId" class="k-tag is-neutral shrink-0">
                        {{ tt('retriedTag') }}
                      </span>
                    </span>
                    <time
                      class="item-time"
                      :datetime="item.finishedAt"
                      :title="formatTime(item.finishedAt)"
                    >
                      {{ formatRelative(item.finishedAt) }}
                    </time>
                  </div>
                  <p class="archived-summary">{{ item.summary }}</p>
                  <p
                    v-if="item.errorDetail && item.errorDetail !== item.summary"
                    class="archived-error"
                    :class="item.outcome === 'partial' ? 'is-warning' : 'is-error'"
                  >
                    {{ item.errorDetail }}
                  </p>
                </div>

                <div class="archived-actions shrink-0">
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    :icon="icons.barChart"
                    :to="taskUsageRoute(item)"
                    @click="open = false"
                  >
                    {{ t('organize.popover.usageLink') }}
                  </UButton>
                  <UButton
                    v-if="item.outcome === 'cancelled' && !item.retriedByRunId"
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    :icon="icons.refresh"
                    :loading="retryingKey === item.key"
                    :disabled="isRerunButtonDisabled(item)"
                    @click="retryHistoryItem(item, 'full')"
                  >
                    {{ tt('rerun') }}
                  </UButton>
                </div>
              </li>
            </ul>

            <p v-else class="section-empty-line">{{ tt('noHistory') }}</p>
          </div>
        </section>
      </div>
    </template>
  </USlideover>

  <ConsequenceModal
    :open="clearQueueConfirmOpen"
    :title="tt('clearQueueModalTitle')"
    :consequences="[
      tt('clearQueueConsequence1', { count: queuedCount }),
      tt('clearQueueConsequence2'),
    ]"
    :action="tt('clearQueue')"
    :action-icon="icons.eraser"
    :busy="clearingQueue"
    :error="clearQueueError"
    @confirm="confirmClearQueue"
    @close="((clearQueueConfirmOpen = false), (clearQueueError = null))"
  />
</template>

<style scoped>
.task-trigger {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--ui-border-accented);
  background: transparent;
  color: var(--ui-text-muted);
  cursor: pointer;
}
.task-trigger:hover {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
}
.task-trigger:focus-visible {
  outline: 2px solid var(--ui-rule);
  outline-offset: -2px;
}
.task-trigger.is-running {
  border-color: var(--ui-rule);
  background: var(--ui-bg-bright);
  color: var(--ui-text-highlighted);
}
.task-trigger.is-error {
  border-color: var(--ui-error);
}
.task-trigger.is-warning {
  border-color: var(--ui-warning);
}
.task-trigger.has-badge {
  margin-right: 3px;
}
@media (max-width: 639.98px) {
  .task-trigger {
    width: 30px;
    height: 30px;
  }
}
@media (pointer: coarse) {
  .task-trigger {
    width: 36px;
    height: 36px;
  }
}

.idle-icon {
  color: currentColor;
}
.idle-icon.is-error {
  color: var(--ui-error);
}
.idle-icon.is-warning {
  color: var(--ui-warning);
}
.ring-box {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  flex: none;
}
.ring-svg {
  display: block;
  transform: rotate(-90deg);
}
.ring-svg.is-indeterminate {
  animation: kioku-ring-spin 1.1s linear infinite;
}
.ring-track {
  stroke: var(--ui-border-accented);
}
.ring-arc {
  stroke: var(--ui-text-highlighted);
  transition: stroke-dasharray 220ms ease;
}
.ring-count {
  position: absolute;
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  color: var(--ui-text-highlighted);
}
.corner-badge {
  position: absolute;
  top: -5px;
  right: -5px;
  min-width: 16px;
  height: 16px;
  padding: 0 3px;
  background: var(--ui-error);
  color: var(--ui-text-inverted);
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
  text-align: center;
}
.drawer-shell {
  display: flex;
  flex-direction: column;
  min-height: 100%;
}
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.section-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.section-title.is-error {
  color: var(--ui-error);
}
.section-meta-right {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.section-hint {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.section-empty-line {
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}

/* 异常任务卡片 */
.issue-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.issue-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--ui-border);
  border-left: 2px solid var(--ui-error);
  background: var(--ui-bg-bright);
}
.issue-item.is-partial {
  border-left-color: var(--ui-warning);
}
.issue-reason {
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
  overflow-wrap: anywhere;
}
.issue-reason.is-error {
  color: var(--ui-error);
}
.issue-ids {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border: 1px solid color-mix(in srgb, var(--ui-warning) 35%, var(--ui-border));
  background: color-mix(in srgb, var(--ui-warning) 7%, var(--ui-bg-bright));
  font-size: 12px;
}
.issue-id-line {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.issue-id-link {
  flex: none;
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.issue-id-link:hover {
  color: var(--ui-error);
}
.issue-id-reason {
  min-width: 0;
  color: var(--ui-text-toned);
  overflow-wrap: anywhere;
}
.issue-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding-top: 2px;
}

.item-time {
  flex: none;
  font-size: 12px;
  color: var(--ui-text-dimmed);
  white-space: nowrap;
}

/* 记忆整理 1px 竖线时间轴 */
.tl-list {
  display: flex;
  flex-direction: column;
}
.tl-row {
  position: relative;
  display: flex;
  gap: 11px;
  padding-bottom: 10px;
}
.tl-row:last-child {
  padding-bottom: 0;
}
.tl-axis {
  position: relative;
  width: 12px;
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
}
.tl-dot {
  width: 9px;
  height: 9px;
  margin-top: 6px;
  border: 1.5px solid var(--ui-rule);
  background: var(--ui-bg);
  z-index: 1;
  flex: none;
}
.tl-dot.is-active {
  background: var(--ui-rule);
}
.tl-line {
  position: absolute;
  top: 15px;
  bottom: -6px;
  left: 50%;
  width: 1px;
  background: var(--ui-border-accented);
  transform: translateX(-0.5px);
}
.tl-row:last-child .tl-line {
  display: none;
}
.tl-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 10px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-bright);
}
.tl-body.is-active {
  border-color: var(--ui-border-accented);
}
.tl-body.is-queued {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
}
.tl-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.tl-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.tl-stat {
  font-size: 12px;
  color: var(--ui-text-toned);
  white-space: nowrap;
}
.tl-sub {
  font-size: 12px;
  line-height: 1.45;
  color: var(--ui-text-muted);
  overflow-wrap: anywhere;
}
.tl-queued-info {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tl-queued-title {
  display: flex;
  align-items: baseline;
  gap: 5px;
  font-size: 13px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.tl-seq {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.tl-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  padding-top: 2px;
}

.progress-track {
  position: relative;
  height: 4px;
  overflow: hidden;
  border: 1px solid var(--ui-rule);
  background: var(--ui-bg);
}
.progress-fill {
  width: 100%;
  height: 100%;
  background: var(--ui-rule);
  transform-origin: left center;
  transition: transform 180ms ease;
}
.progress-indeterminate {
  position: absolute;
  inset: 0 auto 0 0;
  width: 35%;
  background: var(--ui-rule);
  animation: kioku-indeterminate 1.4s ease-in-out infinite;
}
/* 向量索引极简单行栏 */
.vec-inline-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 11px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-bright);
  font-size: 13px;
}
.vec-summary {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
}
.vec-ratio {
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.vec-missing {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.vec-unconfigured {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

/* 近期记录折叠区 */
.history-fold-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-toned);
  cursor: pointer;
}
.history-fold-btn:hover {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
}
@media (pointer: coarse) {
  .issue-id-line {
    align-items: center;
  }
  .issue-id-link,
  .vec-settings-link {
    display: inline-flex;
    align-items: center;
    min-height: 36px;
    padding-inline: 2px;
  }
}
.history-fold-lead {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.history-fold-hint {
  color: var(--ui-text-muted);
}
.archived-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.archived-toolbar {
  display: flex;
  justify-content: flex-end;
}
.archived-list {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--ui-border);
}
.archived-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 2px;
  border-bottom: 1px solid var(--ui-border);
  font-size: 12px;
}
.archived-item:last-child {
  border-bottom: 0;
}
.archived-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1;
}
.archived-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
}
.archived-summary {
  line-height: 1.5;
  color: var(--ui-text-muted);
  overflow-wrap: anywhere;
}
.archived-error {
  padding-left: 8px;
  border-left: 2px solid var(--ui-error);
  line-height: 1.45;
  color: var(--ui-error);
  overflow-wrap: anywhere;
}
.archived-error.is-warning {
  border-left-color: var(--ui-warning);
  color: var(--ui-warning);
}

@keyframes kioku-ring-spin {
  from {
    transform: rotate(-90deg);
  }
  to {
    transform: rotate(270deg);
  }
}
@keyframes kioku-indeterminate {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(300%);
  }
}
@media (prefers-reduced-motion: reduce) {
  .ring-svg.is-indeterminate,
  .progress-indeterminate {
    animation: none;
  }
}
</style>
