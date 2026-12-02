<script setup lang="ts">
import type {
  DreamFailedItem,
  DreamMode,
  DreamOutcome,
  DreamState,
  OrganizeModelSummary,
  StandardPendingSummary,
} from '@kioku/contracts'
import { computed } from 'vue'

import { useNow } from '../composables/useNow'
import { t } from '../i18n'
import { icons } from '../icons'
import { dreamModeLabels, dreamOutcomeLabels, reasoningEffortLabels } from '../labels'
import {
  formatCatchupBadge,
  formatPendingStandardBreakdown,
  type OrganizeScheduleItem,
} from '../organizeTriggers'
import { entryRoute, modelUsageRoute, settingsRoute } from '../routes'
import { formatRelative, formatScheduledTime, formatScheduleInterval, formatTime } from '../time'

const props = withDefaults(
  defineProps<{
    state: DreamState | null
    organizeModel: OrganizeModelSummary | null
    hasChatModel: boolean
    meLoaded: boolean
    tidyPendingCount: number
    standardPending?: StandardPendingSummary | null
    queuedCount?: number
    scheduleItems: readonly OrganizeScheduleItem[]
    progressPercent: number
    latestFailedItems: readonly DreamFailedItem[]
    latestRetryableShortIds: readonly string[]
    retryFailedBusy: boolean
    retryFailedDisabled: boolean
  }>(),
  { standardPending: null, queuedCount: 0 },
)

const failedDetailsOpen = defineModel<boolean>('failedDetailsOpen', { default: false })

const emit = defineEmits<{
  close: []
  retryFailed: []
}>()

const now = useNow(60_000)

const progress = computed(() => props.state?.progress ?? null)
const activeRunningMode = computed<DreamMode>(
  () => progress.value?.mode ?? props.state?.activeTask?.mode ?? 'standard',
)
const recentRuns = computed(() => props.state?.recentRuns ?? [])
const effectiveQueuedCount = computed(() => props.queuedCount || props.state?.queued?.length || 0)
const standardSchedule = computed(
  () => props.scheduleItems.find((item) => item.mode === 'standard') ?? null,
)
const standardCatchupBadge = computed(() =>
  formatCatchupBadge(
    standardSchedule.value?.catchupActive,
    standardSchedule.value?.catchupPausedReason,
  ),
)
const hasActiveOrganizeModel = computed(() =>
  props.organizeModel
    ? props.organizeModel.configured && props.organizeModel.providerEnabled
    : props.hasChatModel,
)
const modelPrimaryName = computed(
  () => props.organizeModel?.label || props.organizeModel?.model || '',
)
const modelPrimaryIsCode = computed(() =>
  Boolean(
    props.organizeModel?.configured && !props.organizeModel?.label && props.organizeModel?.model,
  ),
)
const modelShowSecondaryCode = computed(() =>
  Boolean(
    props.organizeModel?.label &&
    props.organizeModel?.model &&
    props.organizeModel.label !== props.organizeModel.model,
  ),
)

function runOutcomeTone(outcome: DreamOutcome): string {
  if (outcome === 'ok') return 'is-ok'
  if (outcome === 'partial') return 'is-warn'
  if (outcome === 'failed') return 'is-err'
  return 'is-neutral'
}

function onRetryClick() {
  emit('close')
  emit('retryFailed')
}
</script>

<template>
  <div
    class="k-popover status-popover flex max-h-[min(70vh,520px)] w-[min(24.75rem,calc(100vw-2rem))] flex-col overflow-hidden"
  >
    <div class="k-popover-head shrink-0">
      <span
        class="inline-flex min-w-0 items-center gap-1.5 text-[13px] font-semibold text-highlighted"
      >
        <UIcon :name="icons.activity" class="k-icon-14 k-icon-muted" aria-hidden="true" />
        <span>{{ t('organize.popover.title') }}</span>
      </span>
      <span class="k-tag tabular-nums" :class="state?.running ? 'is-info' : 'is-neutral'">
        <template v-if="state?.running">
          {{
            progress && progress.total > 0
              ? t('organize.popover.runningPercent', { percent: progressPercent })
              : t('organize.popover.running')
          }}
        </template>
        <template v-else>{{ t('organize.status.idle') }}</template>
      </span>
    </div>

    <div class="k-popover-body min-h-0 flex-1 overflow-y-auto">
      <section
        class="model-card flex flex-col gap-1.5"
        :aria-label="t('organize.popover.currentModel')"
      >
        <div class="flex items-center justify-between gap-2">
          <span class="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold text-muted">
            <UIcon :name="icons.models" class="k-icon-13 k-icon-muted" aria-hidden="true" />
            <span>{{ t('organize.popover.currentModel') }}</span>
          </span>
          <RouterLink
            :to="settingsRoute('routing')"
            class="model-link shrink-0 text-xs text-primary"
            @click="emit('close')"
          >
            {{ t('organize.actions.goToRouting') }}
          </RouterLink>
        </div>

        <template v-if="organizeModel?.configured">
          <div class="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
            <code
              v-if="modelPrimaryIsCode"
              class="font-mono text-[13px] font-semibold break-all text-highlighted"
            >
              {{ organizeModel.model }}
            </code>
            <strong v-else class="text-[13px] font-semibold break-words text-highlighted">
              {{ modelPrimaryName }}
            </strong>
            <code v-if="modelShowSecondaryCode" class="font-mono text-xs break-all text-muted">
              {{ organizeModel.model }}
            </code>
          </div>
          <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
            <span v-if="organizeModel.providerName" class="k-truncate">
              {{ t('organize.popover.provider', { name: organizeModel.providerName }) }}
            </span>
            <span v-if="!organizeModel.providerEnabled" class="k-tag is-err compact-tag">
              {{ t('organize.popover.providerDisabled') }}
            </span>
            <span class="k-tag is-neutral compact-tag">
              {{
                t('organize.popover.reasoningEffort', {
                  effort: reasoningEffortLabels[organizeModel.reasoningEffort],
                })
              }}
            </span>
          </div>
        </template>
        <p
          v-else-if="organizeModel === null && (state === null || !meLoaded)"
          class="m-0 text-xs text-dimmed"
        >
          {{ t('organize.popover.loadingModel') }}
        </p>
        <p v-else class="m-0 text-xs text-dimmed">{{ t('organize.popover.noChatModel') }}</p>
      </section>

      <section class="flex flex-col gap-1.5" :aria-label="t('organize.popover.scheduleAndPending')">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-semibold text-muted">{{
            t('organize.popover.scheduleAndPending')
          }}</span>
          <span v-if="effectiveQueuedCount > 0" class="k-tag is-info compact-tag tabular-nums">
            {{ t('organize.popover.queuedTasksCount', { count: effectiveQueuedCount }) }}
          </span>
        </div>

        <div class="backlog-strip flex flex-col gap-1">
          <div class="flex flex-wrap items-center gap-1.5 tabular-nums">
            <span
              v-if="standardPending"
              class="k-tag compact-tag"
              :class="standardPending.total > 0 ? 'is-warn' : 'is-neutral'"
            >
              {{ t('organize.popover.pendingStandardCount', { count: standardPending.total }) }}
            </span>
            <span
              class="k-tag compact-tag"
              :class="tidyPendingCount > 0 ? 'is-warn' : 'is-neutral'"
            >
              {{ t('organize.popover.pendingTidyCount', { count: tidyPendingCount }) }}
            </span>
            <span
              v-if="standardCatchupBadge"
              class="k-tag compact-tag"
              :class="standardCatchupBadge.tone"
            >
              {{ standardCatchupBadge.label }}
            </span>
          </div>
          <p v-if="standardPending" class="m-0 text-xs text-muted tabular-nums">
            {{ formatPendingStandardBreakdown(standardPending.entries, standardPending.episodes)
            }}{{
              standardPending.cooldown > 0
                ? t('organize.popover.pendingCooldownSuffix', { count: standardPending.cooldown })
                : ''
            }}
          </p>
        </div>

        <ul
          class="popover-schedules popover-list tabular-nums"
          :aria-label="t('organize.popover.schedulesAriaLabel')"
        >
          <li v-for="sched in scheduleItems" :key="sched.mode" class="popover-list-item">
            <div class="flex items-center justify-between gap-2">
              <span class="inline-flex min-w-0 items-center gap-1.5 font-semibold text-highlighted">
                <UIcon :name="sched.icon" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                <span>{{ sched.label }}</span>
              </span>
              <span
                class="shrink-0"
                :class="sched.enabled ? 'font-semibold text-success' : 'text-dimmed'"
              >
                {{
                  sched.enabled
                    ? formatScheduleInterval(sched.intervalHours)
                    : t('organize.status.disabled')
                }}
              </span>
            </div>
            <div class="flex items-center justify-between gap-2 text-muted">
              <span
                v-if="state?.running && activeRunningMode === sched.mode"
                class="min-w-0 font-medium text-info"
              >
                {{
                  progress && progress.total > 0
                    ? t('organize.popover.thisRunRunningPercent', { percent: progressPercent })
                    : t('organize.popover.thisRunRunning')
                }}
              </span>
              <span
                v-else-if="sched.lastRunAt"
                class="min-w-0"
                :title="formatTime(sched.lastRunAt)"
              >
                {{
                  t('organize.popover.lastRunAt', { time: formatRelative(sched.lastRunAt, now) })
                }}
              </span>
              <span v-else class="min-w-0">{{ t('organize.popover.lastRunNever') }}</span>

              <span v-if="!sched.enabled" class="shrink-0">{{
                t('organize.popover.scheduleOff')
              }}</span>
              <span v-else-if="!hasActiveOrganizeModel" class="shrink-0 text-warning">
                {{ t('organize.popover.awaitingChatModel') }}
              </span>
              <span
                v-else-if="sched.nextRunAt"
                class="shrink-0"
                :title="formatTime(sched.nextRunAt)"
              >
                {{
                  t('organize.popover.nextRunAt', {
                    time: formatScheduledTime(sched.nextRunAt, now),
                  })
                }}
              </span>
              <span v-else class="shrink-0">—</span>
            </div>
          </li>
        </ul>
      </section>

      <p
        v-if="!state?.running && state?.lastError"
        class="k-guard popover-error"
        :class="
          state.lastOutcome === 'partial' || state.lastOutcome === 'cancelled'
            ? 'is-warn'
            : 'is-err'
        "
      >
        <UIcon
          :name="
            state.lastOutcome === 'partial' || state.lastOutcome === 'cancelled'
              ? icons.warning
              : icons.error
          "
          class="k-icon-14 mt-0.5"
          aria-hidden="true"
        />
        <span>
          {{
            state.lastOutcome === 'partial' || state.lastOutcome === 'cancelled'
              ? state.lastError
              : t('organize.popover.errorPrefix', { error: state.lastError })
          }}
        </span>
      </p>

      <div
        v-if="!state?.running && latestFailedItems.length > 0"
        class="popover-failures flex flex-col gap-2 pt-2"
      >
        <div class="flex items-center justify-between gap-2 text-xs text-muted tabular-nums">
          <span>{{
            t('organize.popover.failedDetailsCount', { count: latestFailedItems.length })
          }}</span>
          <UButton
            size="xs"
            color="neutral"
            variant="link"
            :icon="failedDetailsOpen ? icons.chevronDown : icons.chevronRight"
            class="p-0 pointer-coarse:min-h-9 pointer-coarse:px-1.5"
            :aria-expanded="failedDetailsOpen"
            @click="failedDetailsOpen = !failedDetailsOpen"
          >
            {{ failedDetailsOpen ? t('organize.actions.collapse') : t('organize.actions.expand') }}
          </UButton>
        </div>

        <ul v-if="failedDetailsOpen" class="failures-list flex flex-col gap-1.5">
          <li v-for="item in latestFailedItems" :key="item.shortId" class="failure-row">
            <div class="flex min-w-0 items-baseline gap-1.5">
              <RouterLink
                :to="entryRoute(item.shortId)"
                class="k-truncate failure-title text-xs font-medium text-primary"
                :title="
                  item.title
                    ? t('organize.common.titleWithId', { title: item.title, shortId: item.shortId })
                    : item.shortId
                "
                @click="emit('close')"
              >
                {{ item.title || item.shortId }}
              </RouterLink>
            </div>
            <p class="m-0 text-xs leading-snug break-words text-muted">{{ item.reason }}</p>
          </li>
        </ul>

        <UButton
          v-if="hasActiveOrganizeModel && latestRetryableShortIds.length > 0"
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.refresh"
          :loading="retryFailedBusy"
          :disabled="retryFailedDisabled"
          block
          @click="onRetryClick"
        >
          {{ t('organize.popover.retryFailedOnly', { count: latestRetryableShortIds.length }) }}
        </UButton>
      </div>

      <section class="flex flex-col gap-1.5" :aria-label="t('organize.popover.recentRuns')">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-semibold text-muted">{{
            t('organize.popover.recentRuns')
          }}</span>
          <span v-if="recentRuns.length > 0" class="text-xs text-dimmed tabular-nums">
            {{ t('organize.popover.recentRunsCount', { count: recentRuns.length }) }}
          </span>
        </div>

        <ul v-if="recentRuns.length > 0" class="popover-list tabular-nums">
          <li v-for="run in recentRuns" :key="run.id" class="popover-list-item">
            <div class="flex items-center justify-between gap-2">
              <span class="inline-flex min-w-0 items-center gap-1.5">
                <span class="font-semibold text-highlighted">
                  {{ dreamModeLabels[run.mode ?? 'standard'] }}
                </span>
                <span class="k-tag is-neutral compact-tag">
                  {{
                    run.trigger === 'scheduled'
                      ? t('organize.trigger.scheduled')
                      : t('organize.trigger.manual')
                  }}
                </span>
              </span>
              <span class="k-tag compact-tag" :class="runOutcomeTone(run.outcome)">
                {{ dreamOutcomeLabels[run.outcome] }}
              </span>
            </div>
            <div class="flex items-center justify-between gap-2 text-muted">
              <span class="min-w-0">
                {{
                  run.failedItems?.length
                    ? t('organize.popover.runSummaryWithFailed', {
                        considered: run.considered,
                        suggested: run.suggested,
                        failed: run.failedItems.length,
                      })
                    : t('organize.popover.runSummary', {
                        considered: run.considered,
                        suggested: run.suggested,
                      })
                }}
              </span>
              <span class="inline-flex shrink-0 items-center gap-2">
                <time
                  class="text-dimmed"
                  :datetime="run.createdAt"
                  :title="formatTime(run.createdAt)"
                >
                  {{ formatRelative(run.createdAt, now) }}
                </time>
                <RouterLink
                  v-if="run.id && run.id !== run.createdAt"
                  :to="modelUsageRoute({ dreamRunId: run.id })"
                  class="model-link text-xs text-primary"
                  @click="emit('close')"
                >
                  {{ t('organize.popover.viewRunUsage') }}
                </RouterLink>
              </span>
            </div>
          </li>
        </ul>
        <p v-else class="m-0 text-xs text-dimmed">{{ t('organize.status.neverRun') }}</p>
      </section>
    </div>

    <div class="k-popover-foot status-popover-foot shrink-0">
      <RouterLink
        :to="settingsRoute('schedule')"
        class="popover-foot-link text-primary"
        @click="emit('close')"
      >
        <UIcon :name="icons.clock" class="k-icon-13" aria-hidden="true" />
        <span>{{ t('organize.popover.scheduleLink') }}</span>
      </RouterLink>
      <RouterLink
        :to="modelUsageRoute()"
        class="popover-foot-link text-primary"
        @click="emit('close')"
      >
        <UIcon :name="icons.barChart" class="k-icon-13" aria-hidden="true" />
        <span>{{ t('organize.popover.usageLink') }}</span>
      </RouterLink>
    </div>
  </div>
</template>

<style scoped>
.status-popover {
  width: min(24.75rem, calc(100vw - 2rem));
  background: var(--ui-bg-bright);
}
.model-card {
  padding: 9px 10px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
.compact-tag {
  min-height: 18px;
  line-height: 1.35;
}
.popover-list {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--ui-border);
  font-size: 12px;
}
.popover-list-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 6px 0;
  border-bottom: 1px solid var(--ui-border);
}
.popover-list-item:last-child {
  padding-bottom: 0;
  border-bottom: 0;
}
.popover-error {
  align-items: flex-start;
  flex-wrap: nowrap;
  gap: 6px;
  padding: 6px 8px;
  overflow-wrap: anywhere;
}
.popover-failures {
  border-top: 1px solid var(--ui-border);
}
.failures-list {
  max-height: 160px;
  overflow-y: auto;
  padding: 6px 8px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
.failures-list > * {
  flex-shrink: 0;
}
.failure-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--ui-border);
}
.failure-row:last-child {
  padding-bottom: 0;
  border-bottom: 0;
}
.status-popover-foot {
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.popover-foot-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
@media (pointer: coarse) {
  .failure-title {
    display: block;
    min-height: 36px;
    padding-block: 9px;
  }
  .popover-foot-link,
  .model-link {
    min-height: 36px;
    padding-block: 6px;
  }
}
</style>
