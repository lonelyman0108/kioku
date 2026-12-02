<script setup lang="ts">
import type { DreamState, StandardPendingSummary } from '@kioku/contracts'
import type { DropdownMenuItem } from '@nuxt/ui'
import { computed } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'
import { dreamModeLabels, dreamOutcomeLabels } from '../labels'
import {
  formatCatchupBadge,
  STANDARD_CATCHUP_MENU_THRESHOLD,
  type OrganizeScheduleItem,
} from '../organizeTriggers'
import { modelUsageRoute, settingsRoute } from '../routes'
import { formatRelative, formatScheduleInterval, formatTime } from '../time'
import EmptyState from './ui/EmptyState.vue'

const props = withDefaults(
  defineProps<{
    state: DreamState | null
    hasChatModel: boolean
    meLoaded: boolean
    standardPending?: StandardPendingSummary | null
    tidyPendingCount?: number
    scheduleItems: readonly OrganizeScheduleItem[]
    standardBusy: boolean
    standardLabel: string
    standardDisabled: boolean
    standardMenuItems?: DropdownMenuItem[][]
    standardMenuDisabled?: boolean
    crossMemoryDisabled: boolean
  }>(),
  {
    standardPending: null,
    tidyPendingCount: 0,
    standardMenuItems: () => [],
    standardMenuDisabled: false,
  },
)

const emit = defineEmits<{
  openSweep: []
  runCrossMemory: []
  runStandard: []
}>()

const standardPendingTotal = computed(() => props.standardPending?.total ?? 0)
const hasBacklog = computed(() => standardPendingTotal.value > 0 || props.tidyPendingCount > 0)
const showStandardMenu = computed(
  () =>
    standardPendingTotal.value > STANDARD_CATCHUP_MENU_THRESHOLD &&
    (props.standardMenuItems[0]?.length ?? 0) > 0,
)
const standardSchedule = computed(
  () => props.scheduleItems.find((item) => item.mode === 'standard') ?? null,
)
const catchupBadge = computed(() =>
  formatCatchupBadge(
    standardSchedule.value?.catchupActive,
    standardSchedule.value?.catchupPausedReason,
  ),
)
const uncheckedEpisodesRoute = {
  name: 'memories' as const,
  query: { tab: 'episodes', episodeState: 'unchecked' },
}
</script>

<template>
  <div class="empty-workbench">
    <div class="empty-workbench-inner">
      <EmptyState
        :icon="hasBacklog ? icons.sparkles : icons.checkCircle"
        :tone="hasBacklog ? 'neutral' : 'success'"
        title-tag="h1"
        :title="t('organize.inbox.emptyTitle')"
        :description="
          t(hasBacklog ? 'organize.inbox.emptyBacklogDesc' : 'organize.inbox.emptyWorkbenchDesc')
        "
      >
        <template #actions>
          <UButton
            size="sm"
            color="neutral"
            variant="outline"
            :icon="icons.shieldCheck"
            @click="emit('openSweep')"
          >
            {{ t('organize.actions.hygieneCheck') }}
          </UButton>
          <UButton
            v-if="hasChatModel"
            size="sm"
            color="neutral"
            variant="outline"
            :icon="icons.links"
            :disabled="crossMemoryDisabled"
            @click="emit('runCrossMemory')"
          >
            {{ dreamModeLabels.cross_memory }}
          </UButton>
          <UDropdownMenu
            v-if="hasChatModel && showStandardMenu"
            :items="standardMenuItems"
            :content="{ align: 'end', sideOffset: 6 }"
            :ui="{ content: 'min-w-52' }"
          >
            <UButton
              size="sm"
              :icon="icons.sparkles"
              :trailing-icon="icons.chevronDown"
              :loading="standardBusy && standardMenuDisabled"
              :disabled="standardMenuDisabled"
            >
              {{ standardLabel }}
            </UButton>
          </UDropdownMenu>
          <UButton
            v-else-if="hasChatModel"
            size="sm"
            :icon="icons.sparkles"
            :loading="standardBusy"
            :disabled="standardDisabled"
            @click="emit('runStandard')"
          >
            {{ standardLabel }}
          </UButton>
          <UButton
            v-if="meLoaded && !hasChatModel"
            size="sm"
            :icon="icons.sliders"
            :to="settingsRoute('routing')"
          >
            {{ t('organize.actions.goToRouting') }}
          </UButton>
        </template>
      </EmptyState>

      <div v-if="standardPending || tidyPendingCount > 0" class="k-card ledger-summary-card">
        <div class="summary-card-head is-split">
          <span class="summary-card-title">
            <UIcon :name="icons.layers" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span>{{ t('organize.inbox.backlogCardTitle') }}</span>
          </span>
          <RouterLink :to="uncheckedEpisodesRoute" class="summary-head-link text-primary">
            <UIcon :name="icons.messageSquare" class="k-icon-13" aria-hidden="true" />
            <span>{{ t('organize.inbox.viewUncheckedEpisodes') }}</span>
          </RouterLink>
        </div>

        <ul class="summary-list tabular-nums">
          <li v-if="standardPending" class="summary-row-stack">
            <div class="summary-row">
              <span class="summary-row-lead">
                <UIcon :name="icons.sparkles" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                <span>{{ t('organize.inbox.backlogStandardLabel') }}</span>
                <span v-if="catchupBadge" class="k-tag" :class="catchupBadge.tone">
                  {{ catchupBadge.label }}
                </span>
              </span>
              <span class="k-tag" :class="standardPending.total > 0 ? 'is-warn' : 'is-neutral'">
                {{ t('organize.inbox.backlogCountUnit', { count: standardPending.total }) }}
              </span>
            </div>
            <p class="summary-sub">
              {{
                t('organize.popover.pendingStandardBreakdown', {
                  entries: standardPending.entries,
                  episodes: standardPending.episodes,
                })
              }}{{
                standardPending.cooldown > 0
                  ? t('organize.popover.pendingCooldownSuffix', {
                      count: standardPending.cooldown,
                    })
                  : ''
              }}
            </p>
          </li>

          <li class="summary-row">
            <span class="summary-row-lead">
              <UIcon :name="icons.tidy" class="k-icon-13 k-icon-muted" aria-hidden="true" />
              <span>{{ t('organize.inbox.backlogTidyLabel') }}</span>
            </span>
            <span class="k-tag" :class="tidyPendingCount > 0 ? 'is-warn' : 'is-neutral'">
              {{ t('organize.inbox.backlogCountUnit', { count: tidyPendingCount }) }}
            </span>
          </li>
        </ul>
      </div>

      <div v-if="state" class="ledger-summary-grid">
        <div class="k-card ledger-summary-card">
          <div class="summary-card-head">
            <UIcon :name="icons.calendarClock" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span>{{ t('organize.inbox.scheduleCardTitle') }}</span>
          </div>
          <ul class="summary-list tabular-nums">
            <li v-for="sched in scheduleItems" :key="sched.mode" class="summary-row">
              <span class="summary-row-lead">
                <UIcon :name="sched.icon" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                <span>{{ sched.label }}</span>
              </span>
              <span class="summary-row-val" :class="{ 'is-enabled': sched.enabled }">
                {{
                  sched.enabled
                    ? formatScheduleInterval(sched.intervalHours)
                    : t('organize.status.disabled')
                }}
              </span>
            </li>
          </ul>
        </div>

        <div class="k-card ledger-summary-card">
          <div class="summary-card-head is-split">
            <span class="summary-card-title">
              <UIcon :name="icons.history" class="k-icon-14 k-icon-muted" aria-hidden="true" />
              <span>{{ t('organize.inbox.recentRunsCardTitle') }}</span>
            </span>
            <RouterLink :to="modelUsageRoute()" class="summary-head-link text-primary">
              <UIcon :name="icons.barChart" class="k-icon-13 k-icon-muted" aria-hidden="true" />
              <span>{{ t('organize.inbox.viewUsageLink') }}</span>
            </RouterLink>
          </div>
          <ul v-if="state.recentRuns.length" class="summary-list tabular-nums">
            <li v-for="run in state.recentRuns.slice(0, 4)" :key="run.id" class="summary-row">
              <span class="summary-row-lead">
                <span>{{ dreamModeLabels[run.mode ?? 'standard'] }}</span>
                <span class="k-tag is-neutral">{{ dreamOutcomeLabels[run.outcome] }}</span>
              </span>
              <span class="summary-row-right">
                <span class="summary-row-val" :title="formatTime(run.createdAt)">
                  {{
                    t('organize.popover.runSummary', {
                      considered: run.considered,
                      suggested: run.suggested,
                    })
                  }}
                  · {{ formatRelative(run.createdAt) }}
                </span>
                <RouterLink
                  v-if="run.id && run.id !== run.createdAt"
                  :to="modelUsageRoute({ dreamRunId: run.id })"
                  class="summary-run-link text-primary"
                >
                  {{ t('organize.popover.viewRunUsage') }}
                </RouterLink>
              </span>
            </li>
          </ul>
          <p v-else class="summary-empty">{{ t('organize.inbox.neverRunPeriod') }}</p>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.empty-workbench {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  padding: 28px;
  background: var(--ui-bg);
}
.empty-workbench-inner {
  display: flex;
  flex-direction: column;
  gap: 20px;
  width: 100%;
  max-width: 740px;
  margin: auto;
}
.ledger-summary-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 12px;
}
.ledger-summary-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-color: var(--ui-border-accented);
  background: var(--ui-bg-bright);
}
.summary-card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--ui-border);
  font-size: 13px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.summary-card-head.is-split {
  justify-content: space-between;
}
.summary-card-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.summary-head-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 400;
}
.summary-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;
}
.summary-row-stack {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.summary-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 8px;
}
.summary-row-lead {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  color: var(--ui-text-toned);
}
.summary-row-right {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}
.summary-row-val {
  color: var(--ui-text-muted);
  text-align: right;
}
.summary-row-val.is-enabled {
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.summary-run-link {
  font-size: 12px;
  white-space: nowrap;
}
.summary-sub {
  margin: 0;
  padding-left: 19px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.summary-empty {
  font-size: 12px;
  color: var(--ui-text-muted);
}
</style>
