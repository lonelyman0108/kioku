<script setup lang="ts">
import type {
  DreamFailedItem,
  DreamMode,
  DreamOutcome,
  DreamState,
  OrganizeModelSummary,
} from '@kioku/contracts'
import { computed } from 'vue'

import { useNow } from '../composables/useNow'
import { icons } from '../icons'
import { dreamModeLabels, dreamOutcomeLabels, reasoningEffortLabels } from '../labels'
import { entryRoute, modelUsageRoute, settingsRoute } from '../routes'
import { formatRelative, formatScheduledTime, formatScheduleInterval, formatTime } from '../time'
import type { OrganizeScheduleItem } from './OrganizeIndexRail.vue'

const props = defineProps<{
  state: DreamState | null
  organizeModel: OrganizeModelSummary | null
  hasChatModel: boolean
  meLoaded: boolean
  tidyPendingCount: number
  scheduleItems: readonly OrganizeScheduleItem[]
  progressPercent: number
  latestFailedItems: readonly DreamFailedItem[]
  latestRetryableShortIds: readonly string[]
  retryFailedBusy: boolean
  retryFailedDisabled: boolean
}>()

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
const recentRuns = computed(() => (props.state?.recentRuns ?? []).slice(0, 3))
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

function runOutcomeLabel(outcome: DreamOutcome): string {
  if (outcome === 'partial') return '部分失败'
  return dreamOutcomeLabels[outcome]
}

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
  <div class="k-popover status-popover w-[min(24.75rem,calc(100vw-2rem))]">
    <div class="k-popover-head">
      <span
        class="inline-flex min-w-0 items-center gap-1.5 text-[13px] font-semibold text-highlighted"
      >
        <UIcon :name="icons.activity" class="k-icon-14 k-icon-muted" aria-hidden="true" />
        <span>运行详情</span>
      </span>
      <span class="k-tag tabular-nums" :class="state?.running ? 'is-info' : 'is-neutral'">
        <template v-if="state?.running">
          整理中<template v-if="progress && progress.total > 0"> {{ progressPercent }}%</template>
        </template>
        <template v-else>空闲</template>
      </span>
    </div>

    <div class="k-popover-body">
      <section class="model-card flex flex-col gap-1.5" aria-label="当前整理对话模型">
        <div class="flex items-center justify-between gap-2">
          <span class="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold text-muted">
            <UIcon :name="icons.models" class="k-icon-13 k-icon-muted" aria-hidden="true" />
            <span>当前整理对话模型</span>
          </span>
          <RouterLink
            :to="settingsRoute('routing')"
            class="model-link shrink-0 text-xs text-primary"
            @click="emit('close')"
          >
            {{ organizeModel?.configured ? '功能选用' : '前往选用' }}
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
              渠道：{{ organizeModel.providerName }}
            </span>
            <span v-if="!organizeModel.providerEnabled" class="k-tag is-err compact-tag">
              所属渠道已停用
            </span>
            <span class="k-tag is-neutral compact-tag">
              思考等级：{{ reasoningEffortLabels[organizeModel.reasoningEffort] }}
            </span>
          </div>
        </template>
        <p
          v-else-if="organizeModel === null && (state === null || !meLoaded)"
          class="m-0 text-xs text-dimmed"
        >
          正在读取模型配置…
        </p>
        <p v-else class="m-0 text-xs text-dimmed">未配置对话模型</p>
      </section>

      <section class="flex flex-col gap-1.5" aria-label="定时排期与待规范">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-semibold text-muted">定时排期与待规范</span>
          <span
            class="k-tag compact-tag tabular-nums"
            :class="tidyPendingCount > 0 ? 'is-warn' : 'is-neutral'"
          >
            待规范 {{ tidyPendingCount }} 条
          </span>
        </div>

        <ul class="popover-schedules popover-list tabular-nums" aria-label="定时整理日程">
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
                {{ sched.enabled ? formatScheduleInterval(sched.intervalHours) : '已关闭' }}
              </span>
            </div>
            <div class="flex items-center justify-between gap-2 text-muted">
              <span
                v-if="state?.running && activeRunningMode === sched.mode"
                class="min-w-0 font-medium text-info"
              >
                本次：进行中<template v-if="progress && progress.total > 0">
                  · {{ progressPercent }}%</template
                >
              </span>
              <span
                v-else-if="sched.lastRunAt"
                class="min-w-0"
                :title="formatTime(sched.lastRunAt)"
              >
                上次：{{ formatRelative(sched.lastRunAt, now) }}
              </span>
              <span v-else class="min-w-0">上次：尚未执行</span>

              <span v-if="!sched.enabled" class="shrink-0">未开启定时</span>
              <span v-else-if="!hasActiveOrganizeModel" class="shrink-0 text-warning">
                待启用对话模型
              </span>
              <span
                v-else-if="sched.nextRunAt"
                class="shrink-0"
                :title="formatTime(sched.nextRunAt)"
              >
                下次：{{ formatScheduledTime(sched.nextRunAt, now) }}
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
              : `错误：${state.lastError}`
          }}
        </span>
      </p>

      <div
        v-if="!state?.running && latestFailedItems.length > 0"
        class="popover-failures flex flex-col gap-2 pt-2"
      >
        <div class="flex items-center justify-between gap-2 text-xs text-muted tabular-nums">
          <span>失败明细（{{ latestFailedItems.length }} 条）</span>
          <UButton
            size="xs"
            color="neutral"
            variant="link"
            :icon="failedDetailsOpen ? icons.chevronDown : icons.chevronRight"
            class="p-0 pointer-coarse:min-h-9 pointer-coarse:px-1.5"
            :aria-expanded="failedDetailsOpen"
            @click="failedDetailsOpen = !failedDetailsOpen"
          >
            {{ failedDetailsOpen ? '收起' : '展开' }}
          </UButton>
        </div>

        <ul v-if="failedDetailsOpen" class="failures-list flex flex-col gap-1.5">
          <li v-for="item in latestFailedItems" :key="item.shortId" class="failure-row">
            <div class="flex min-w-0 items-baseline gap-1.5">
              <RouterLink
                :to="entryRoute(item.shortId)"
                class="k-truncate failure-title text-xs font-medium text-primary"
                :title="item.title ? `${item.title}（${item.shortId}）` : item.shortId"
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
          仅重试失败项（{{ latestRetryableShortIds.length }} 条）
        </UButton>
      </div>

      <section class="flex flex-col gap-1.5" aria-label="近期运行记录">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-semibold text-muted">近期运行记录</span>
          <span v-if="recentRuns.length > 0" class="text-xs text-dimmed tabular-nums">
            近 {{ recentRuns.length }} 条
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
                  {{ run.trigger === 'scheduled' ? '定时' : '手动' }}
                </span>
              </span>
              <span class="k-tag compact-tag" :class="runOutcomeTone(run.outcome)">
                {{ runOutcomeLabel(run.outcome) }}
              </span>
            </div>
            <div class="flex items-center justify-between gap-2 text-muted">
              <span class="min-w-0">
                评估 {{ run.considered }} · 建议 {{ run.suggested
                }}<template v-if="run.failedItems?.length">
                  · 失败 {{ run.failedItems.length }}</template
                >
              </span>
              <time
                class="shrink-0 text-dimmed"
                :datetime="run.createdAt"
                :title="formatTime(run.createdAt)"
              >
                {{ formatRelative(run.createdAt, now) }}
              </time>
            </div>
          </li>
        </ul>
        <p v-else class="m-0 text-xs text-dimmed">尚未执行过自动或手动整理</p>
      </section>
    </div>

    <div class="k-popover-foot status-popover-foot">
      <RouterLink
        :to="settingsRoute('schedule')"
        class="popover-foot-link text-primary"
        @click="emit('close')"
      >
        <UIcon :name="icons.clock" class="k-icon-13" aria-hidden="true" />
        <span>定时计划</span>
      </RouterLink>
      <RouterLink
        :to="modelUsageRoute()"
        class="popover-foot-link text-primary"
        @click="emit('close')"
      >
        <UIcon :name="icons.barChart" class="k-icon-13" aria-hidden="true" />
        <span>调用与用量</span>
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
