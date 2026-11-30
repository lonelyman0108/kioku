<script lang="ts">
import {
  DEFAULT_CROSS_MEMORY_INTERVAL_HOURS,
  DEFAULT_DREAM_INTERVAL_HOURS,
  DEFAULT_TIDY_INTERVAL_HOURS,
  DREAM_INTERVAL_HOURS_MAX,
  DREAM_INTERVAL_HOURS_MIN,
  type DreamMode,
  type ModelsSettingsResponse,
} from '@kioku/contracts'

export interface DreamScheduleDraft {
  enabled: boolean
  intervalHours: number
}

export interface ScheduleValidationRow {
  label: string
  draft: {
    enabled: boolean
    intervalHours: number | null | undefined
  }
}

export function isValidScheduleInterval(hours: unknown): hours is number {
  return (
    typeof hours === 'number' &&
    Number.isFinite(hours) &&
    hours >= DREAM_INTERVAL_HOURS_MIN &&
    hours <= DREAM_INTERVAL_HOURS_MAX
  )
}

export function validateDreamSchedules(rows: readonly ScheduleValidationRow[]): string | null {
  const bad = rows.find(
    ({ draft }) => draft.enabled && !isValidScheduleInterval(draft.intervalHours),
  )
  return bad
    ? `${bad.label}间隔须在 ${DREAM_INTERVAL_HOURS_MIN} 到 ${DREAM_INTERVAL_HOURS_MAX} 小时之间`
    : null
}
</script>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { useNow } from '../composables/useNow'
import { icons } from '../icons'
import { dreamOutcomeLabels } from '../labels'
import { modelUsageRoute, settingsRoute } from '../routes'
import {
  estimateNextDreamRunAt,
  formatRelative,
  formatScheduledTime,
  formatScheduleInterval,
  formatTime,
} from '../time'
import ModelLibrarySettings from './ModelLibrarySettings.vue'
import ModelRoutingSettings, { resolveModelTarget } from './ModelRoutingSettings.vue'
import SettingsPaneShell, { useModelsSettingsSync } from './SettingsPaneShell.vue'
import NoteLine from './ui/NoteLine.vue'
import type { SaveBarChange } from './ui/SaveBar.vue'
import SectionHeading from './ui/SectionHeading.vue'

type ModelSection = 'models' | 'routing' | 'schedule'
type ScheduleKey = 'standard' | 'crossMemory' | 'tidy'

const SCHEDULE_DEFS = [
  {
    key: 'standard',
    mode: 'standard',
    label: '增量整理',
    desc: '整理近期新增或改动的记忆与会话摘要',
    icon: icons.sparkles,
    fallback: DEFAULT_DREAM_INTERVAL_HOURS,
  },
  {
    key: 'crossMemory',
    mode: 'cross_memory',
    label: '查重与关联',
    desc: '全库扫描重复合并、补全双链与常驻巡检',
    icon: icons.links,
    fallback: DEFAULT_CROSS_MEMORY_INTERVAL_HOURS,
  },
  {
    key: 'tidy',
    mode: 'tidy',
    label: '规范整理',
    desc: '批量规范标题、补全概要并归档旧日志',
    icon: icons.tidy,
    fallback: DEFAULT_TIDY_INTERVAL_HOURS,
  },
] as const

const OUTCOME_CLASSES = {
  ok: 'text-success',
  partial: 'text-warning',
  failed: 'text-error',
  skipped: '',
  cancelled: '',
} as const

const props = withDefaults(defineProps<{ section?: ModelSection }>(), { section: 'models' })
const dirtyModel = defineModel<boolean>('dirty', { default: false })
const isSchedule = computed(() => props.section === 'schedule')
const now = useNow(60_000)

const dreamDraft = reactive<Record<ScheduleKey, DreamScheduleDraft>>({
  standard: { enabled: true, intervalHours: DEFAULT_DREAM_INTERVAL_HOURS },
  crossMemory: { enabled: false, intervalHours: DEFAULT_CROSS_MEMORY_INTERVAL_HOURS },
  tidy: { enabled: false, intervalHours: DEFAULT_TIDY_INTERVAL_HOURS },
})

function readSaved(
  data: ModelsSettingsResponse,
  def: (typeof SCHEDULE_DEFS)[number],
): DreamScheduleDraft {
  if (def.key === 'standard')
    return { enabled: data.dream.enabled, intervalHours: data.dream.intervalHours }
  const cfg = data.dream[def.key]
  return { enabled: cfg?.enabled ?? false, intervalHours: cfg?.intervalHours ?? def.fallback }
}

const { settingsQuery, inboxQuery, saving, toast, queryClient, bindDirty, commit, discard } =
  useModelsSettingsSync({
    dirtyModel,
    enabled: isSchedule,
    withInbox: true,
    sync(data) {
      for (const def of SCHEDULE_DEFS) dreamDraft[def.key] = readSaved(data, def)
    },
  })

const formatHoursHuman = formatScheduleInterval

function formatNextRunHint(
  nextRunAt: string | null,
  lastRunAt: string | null,
  intervalHours: number,
): { iso: string; text: string } | null {
  const iso = nextRunAt ?? estimateNextDreamRunAt(lastRunAt, intervalHours, now.value)
  if (!iso) return null
  const text = formatScheduledTime(iso, now.value)
  return text ? { iso, text } : null
}

const chatEnabled = computed(() => {
  const data = settingsQuery.data.value
  if (!data) return false
  return Boolean(
    resolveModelTarget(data.providers, data.bindings.organize.modelRef, 'chat_llm')?.provider
      .enabled,
  )
})

const scheduleRows = computed(() => {
  const saved = settingsQuery.data.value
  const state = inboxQuery?.data.value?.dreamState ?? null
  return SCHEDULE_DEFS.map((def) => {
    const draft = dreamDraft[def.key]
    const savedDraft = saved ? readSaved(saved, def) : null
    const latestRun =
      (state?.recentRuns ?? []).find((r) => (r.mode ?? 'standard') === def.mode) ?? null
    const scheduleState = state?.schedules?.[def.key] ?? null
    const scheduledAt =
      def.key === 'standard'
        ? (scheduleState?.lastRunAt ?? state?.lastRunAt ?? null)
        : (scheduleState?.lastRunAt ?? null)
    const lastAt = scheduledAt ?? latestRun?.createdAt ?? null
    const matchesSaved =
      savedDraft !== null &&
      draft.enabled === savedDraft.enabled &&
      draft.intervalHours === savedDraft.intervalHours
    const serverNextRunAt = matchesSaved ? (scheduleState?.nextRunAt ?? null) : null
    const nextRun =
      draft.enabled && chatEnabled.value && state !== null
        ? formatNextRunHint(serverNextRunAt, scheduledAt, draft.intervalHours)
        : null
    const runSummary = latestRun
      ? `（${dreamOutcomeLabels[latestRun.outcome]}${latestRun.suggested > 0 ? `，新增 ${latestRun.suggested} 条建议` : ''}）`
      : ''
    const latestRunLogRoute =
      latestRun?.id && latestRun.id !== latestRun.createdAt
        ? modelUsageRoute({ dreamRunId: latestRun.id })
        : null
    return { ...def, def, draft, latestRun, latestRunLogRoute, runSummary, lastAt, nextRun }
  })
})

const enabledScheduleCount = computed(
  () => scheduleRows.value.filter((row) => row.draft.enabled).length,
)

const scheduleStatusPill = computed(() => ({
  text: `已启用 ${enabledScheduleCount.value} / 3 项定时`,
  ok: chatEnabled.value && enabledScheduleCount.value > 0,
}))

const scheduleDirtyChanges = computed<SaveBarChange[]>(() => {
  const saved = settingsQuery.data.value
  if (!saved) return []
  const fmt = (d: DreamScheduleDraft) =>
    d.enabled ? formatScheduleInterval(d.intervalHours) : '已关闭'
  return scheduleRows.value.flatMap((row) => {
    const base = readSaved(saved, row.def)
    const changed =
      row.draft.enabled !== base.enabled ||
      (row.draft.enabled && row.draft.intervalHours !== base.intervalHours)
    return changed ? [{ label: row.label, before: fmt(base), after: fmt(row.draft) }] : []
  })
})
bindDirty(scheduleDirtyChanges)

const scheduleValidationProblem = computed(() => validateDreamSchedules(scheduleRows.value))

const toPayload = (d: DreamScheduleDraft, fallbackHours: number) => ({
  enabled: d.enabled,
  intervalHours:
    d.enabled && isValidScheduleInterval(d.intervalHours)
      ? Math.round(Number(d.intervalHours))
      : fallbackHours,
})

async function saveSchedule() {
  if (saving.value || !scheduleDirtyChanges.value.length || scheduleValidationProblem.value) return
  const saved = settingsQuery.data.value
  const baseStandard = saved
    ? readSaved(saved, SCHEDULE_DEFS[0]).intervalHours
    : DEFAULT_DREAM_INTERVAL_HOURS
  const baseCrossMemory = saved
    ? readSaved(saved, SCHEDULE_DEFS[1]).intervalHours
    : DEFAULT_CROSS_MEMORY_INTERVAL_HOURS
  const baseTidy = saved
    ? readSaved(saved, SCHEDULE_DEFS[2]).intervalHours
    : DEFAULT_TIDY_INTERVAL_HOURS
  await commit(
    {
      dream: {
        ...toPayload(dreamDraft.standard, baseStandard),
        crossMemory: toPayload(dreamDraft.crossMemory, baseCrossMemory),
        tidy: toPayload(dreamDraft.tidy, baseTidy),
      },
    },
    '定时计划已保存',
  )
}

const triggeringMode = ref<DreamMode | null>(null)
async function triggerDreamNow(mode: DreamMode, label: string) {
  if (triggeringMode.value) return
  triggeringMode.value = mode
  try {
    const res = await api.runDream({ mode })
    const title =
      res.status === 'queued'
        ? `已将${label}加入后台队列${res.position ? `（第 ${res.position} 位）` : ''}`
        : res.started
          ? `已开始${label}`
          : (res.reason ?? `${label}未启动`)
    toast.add({ title, color: res.status === 'queued' || res.started ? 'success' : 'neutral' })
    void queryClient.invalidateQueries({ queryKey: ['inbox'] })
  } catch (err) {
    toast.add({ title: err instanceof ApiError ? err.message : `发起${label}失败`, color: 'error' })
  } finally {
    triggeringMode.value = null
  }
}
</script>

<template>
  <ModelLibrarySettings v-if="section === 'models'" v-model:dirty="dirtyModel" />
  <ModelRoutingSettings v-else-if="section === 'routing'" v-model:dirty="dirtyModel" />
  <SettingsPaneShell
    v-else
    title="定时计划"
    has-save-bar
    show-usage-link
    :status-pill="scheduleStatusPill"
    :query="settingsQuery"
    :dirty-changes="scheduleDirtyChanges"
    :saving="saving"
    :problem="scheduleValidationProblem"
    skeleton-class="h-24 w-full"
    @save="saveSchedule"
    @discard="discard"
  >
    <template #actions>
      <UButton
        size="sm"
        color="neutral"
        variant="outline"
        :icon="icons.listChecks"
        :to="{ name: 'organize' }"
        label="前往整理"
        class="shrink-0 whitespace-nowrap"
      />
    </template>

    <NoteLine v-if="!chatEnabled" tone="warning" flush>
      尚未启用深度整理对话模型，定时整理开启后不会实际执行。
      <template #actions>
        <UButton
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.sliders"
          :to="settingsRoute('routing')"
          label="前往功能选用"
        />
      </template>
    </NoteLine>

    <section class="k-section">
      <SectionHeading title="自动整理周期" :icon="icons.clock" :level="2" />
      <p class="section-lead">三种整理各自独立计时，生成的建议进入整理页待确认。</p>

      <div class="schedule-list flex flex-col">
        <div
          v-for="row in scheduleRows"
          :key="row.key"
          class="schedule-row border-b border-default px-0.5 py-3.5"
        >
          <USwitch v-model="row.draft.enabled" :aria-label="`启用定时${row.label}`" />
          <div class="flex min-w-0 flex-col gap-0.5">
            <div class="inline-flex items-center gap-1.5">
              <UIcon
                :name="row.icon"
                class="k-icon-14"
                :class="row.draft.enabled ? 'text-toned' : 'text-dimmed'"
                aria-hidden="true"
              />
              <span
                class="text-sm font-semibold"
                :class="row.draft.enabled ? 'text-highlighted' : 'text-muted'"
                >{{ row.label }}</span
              >
            </div>
            <p class="m-0 text-xs text-muted">{{ row.desc }}</p>
            <p
              class="mt-0.5 mb-0 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-dimmed max-md:gap-x-2.5"
            >
              <template v-if="row.lastAt">
                <span>
                  上次：<time :datetime="row.lastAt" :title="formatTime(row.lastAt)">{{
                    formatRelative(row.lastAt, now)
                  }}</time>
                </span>
                <span v-if="row.latestRun" :class="OUTCOME_CLASSES[row.latestRun.outcome]">{{
                  row.runSummary
                }}</span>
              </template>
              <span v-else>上次：尚未运行</span>
              <template v-if="row.nextRun">
                <span class="status-sep" aria-hidden="true">·</span>
                <span>
                  预计下次：<time
                    :datetime="row.nextRun.iso"
                    :title="formatTime(row.nextRun.iso)"
                    >{{ row.nextRun.text }}</time
                  >
                </span>
              </template>
              <template v-if="row.latestRunLogRoute">
                <span class="status-sep" aria-hidden="true">·</span>
                <RouterLink
                  :to="row.latestRunLogRoute"
                  class="inline-flex items-center gap-1 text-xs text-primary"
                >
                  <UIcon :name="icons.barChart" class="k-icon-12" aria-hidden="true" />
                  <span>查看调用与用量</span>
                </RouterLink>
              </template>
            </p>
          </div>
          <div
            class="schedule-controls flex flex-wrap items-center justify-end gap-x-3.5 gap-y-2.5"
          >
            <div class="inline-flex items-center gap-1.5 tabular-nums">
              <span class="text-xs whitespace-nowrap text-muted">每</span>
              <UInputNumber
                v-model="row.draft.intervalHours"
                :min="DREAM_INTERVAL_HOURS_MIN"
                :max="DREAM_INTERVAL_HOURS_MAX"
                :disabled="!row.draft.enabled"
                :aria-label="`${row.label}间隔小时`"
                size="sm"
                class="w-28 pointer-coarse:w-32"
              />
              <span class="text-xs whitespace-nowrap text-muted">小时</span>
              <span class="min-w-14 text-xs whitespace-nowrap text-dimmed">{{
                formatHoursHuman(row.draft.intervalHours)
              }}</span>
            </div>
            <UButton
              type="button"
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.refresh"
              :loading="triggeringMode === row.mode"
              :disabled="!chatEnabled || Boolean(triggeringMode)"
              label="立即运行"
              class="shrink-0 whitespace-nowrap"
              @click="triggerDreamNow(row.mode, row.label)"
            />
          </div>
        </div>
      </div>
    </section>
  </SettingsPaneShell>
</template>

<style scoped>
.schedule-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 14px;
}
@container settings-canvas (max-width: 720px) {
  .schedule-row {
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
  }
  .schedule-controls {
    grid-column: 2;
    justify-content: flex-start;
  }
}
</style>
