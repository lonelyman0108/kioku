<script setup lang="ts">
import {
  DEFAULT_CROSS_MEMORY_INTERVAL_HOURS,
  DEFAULT_DREAM_INTERVAL_HOURS,
  DEFAULT_TIDY_INTERVAL_HOURS,
  DREAM_INTERVAL_HOURS_MAX,
  DREAM_INTERVAL_HOURS_MIN,
  type DreamMode,
  type DreamRunSummary,
  type ModelsSettingsResponse,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { useNow } from '../composables/useNow'
import { icons } from '../icons'
import { dreamOutcomeLabels } from '../labels'
import { ME_KEY } from '../query'
import { modelUsageRoute, settingsRoute } from '../routes'
import { formatRelative, formatTime } from '../time'
import ModelLibrarySettings from './ModelLibrarySettings.vue'
import ModelRoutingSettings from './ModelRoutingSettings.vue'
import NoteLine from './ui/NoteLine.vue'
import ReadFailureNote from './ui/ReadFailureNote.vue'
import SaveBar, { type SaveBarChange } from './ui/SaveBar.vue'
import SectionHeading from './ui/SectionHeading.vue'

type ModelSection = 'models' | 'routing' | 'schedule'

interface DreamScheduleDraft {
  enabled: boolean
  intervalHours: number
}

const props = withDefaults(defineProps<{ section?: ModelSection }>(), { section: 'models' })
const dirtyModel = defineModel<boolean>('dirty', { default: false })
const toast = useToast()
const queryClient = useQueryClient()
const now = useNow(60_000)

const settingsQuery = useQuery({
  queryKey: ['models-settings'] as const,
  queryFn: () => api.modelsSettings(),
  enabled: computed(() => props.section === 'schedule'),
})

const inboxQuery = useQuery({
  queryKey: ['inbox'] as const,
  queryFn: () => api.inbox(),
  staleTime: 30_000,
  enabled: computed(() => props.section === 'schedule'),
})
const dreamState = computed(() => inboxQuery.data.value?.dreamState ?? null)

const dreamDraft = reactive<{
  standard: DreamScheduleDraft
  crossMemory: DreamScheduleDraft
  tidy: DreamScheduleDraft
}>({
  standard: { enabled: true, intervalHours: DEFAULT_DREAM_INTERVAL_HOURS },
  crossMemory: { enabled: false, intervalHours: DEFAULT_CROSS_MEMORY_INTERVAL_HOURS },
  tidy: { enabled: false, intervalHours: DEFAULT_TIDY_INTERVAL_HOURS },
})

function syncDreamFromSaved(data: ModelsSettingsResponse) {
  dreamDraft.standard = {
    enabled: data.dream.enabled,
    intervalHours: data.dream.intervalHours,
  }
  dreamDraft.crossMemory = {
    enabled: data.dream.crossMemory?.enabled ?? false,
    intervalHours: data.dream.crossMemory?.intervalHours ?? DEFAULT_CROSS_MEMORY_INTERVAL_HOURS,
  }
  dreamDraft.tidy = {
    enabled: data.dream.tidy?.enabled ?? false,
    intervalHours: data.dream.tidy?.intervalHours ?? DEFAULT_TIDY_INTERVAL_HOURS,
  }
}

watch(
  () => settingsQuery.data.value,
  (data) => {
    if (props.section === 'schedule' && data && !dirtyModel.value) {
      syncDreamFromSaved(data)
    }
  },
  { immediate: true },
)

watch(
  () => props.section,
  (next) => {
    if (next === 'schedule' && settingsQuery.data.value) {
      syncDreamFromSaved(settingsQuery.data.value)
    }
  },
)

function formatHoursHuman(hours: number): string {
  if (!Number.isFinite(hours) || hours < 1) return ''
  if (hours === 24) return '每天'
  if (hours === 12) return '每半天'
  if (hours === 168) return '每周'
  if (hours % 168 === 0) return `每 ${hours / 168} 周`
  if (hours > 24 && hours % 24 === 0) return `每 ${hours / 24} 天`
  return `每 ${hours} 小时`
}

function formatNextRunHint(lastRunAt: string | null, intervalHours: number): string | null {
  if (!lastRunAt || !Number.isFinite(intervalHours) || intervalHours < 1) return null
  const lastMs = Date.parse(lastRunAt)
  if (!Number.isFinite(lastMs)) return null
  const nextMs = lastMs + intervalHours * 3_600_000
  const diffMs = nextMs - now.value.getTime()
  if (diffMs <= 60_000) return '即将执行'
  const diffMinutes = Math.round(diffMs / 60_000)
  if (diffMinutes < 60) return `约 ${diffMinutes} 分钟后`
  const diffHours = Math.round(diffMinutes / 60)
  if (diffHours < 24) return `约 ${diffHours} 小时后`
  const diffDays = Math.round(diffHours / 24)
  return `约 ${diffDays} 天后`
}

function latestRunForMode(mode: DreamMode): DreamRunSummary | null {
  const runs = dreamState.value?.recentRuns ?? []
  return runs.find((r) => (r.mode ?? 'standard') === mode) ?? null
}

const chatEnabled = computed(() => Boolean(settingsQuery.data.value?.chatLlm?.enabled))

const scheduleRows = computed(() => {
  const schedules = dreamState.value?.schedules
  const defs = [
    {
      key: 'standard' as const,
      mode: 'standard' as DreamMode,
      label: '增量整理',
      desc: '整理近期新增或改动的记忆与会话摘要',
      icon: icons.sparkles,
      draft: dreamDraft.standard,
      lastRunAt: schedules?.standard.lastRunAt ?? dreamState.value?.lastRunAt ?? null,
    },
    {
      key: 'crossMemory' as const,
      mode: 'cross_memory' as DreamMode,
      label: '查重与关联',
      desc: '全库扫描重复合并、补全双链与常驻巡检',
      icon: icons.links,
      draft: dreamDraft.crossMemory,
      lastRunAt: schedules?.crossMemory.lastRunAt ?? null,
    },
    {
      key: 'tidy' as const,
      mode: 'tidy' as DreamMode,
      label: '规范整理',
      desc: '批量规范标题、补概要并归档旧日志',
      icon: icons.tidy,
      draft: dreamDraft.tidy,
      lastRunAt: schedules?.tidy.lastRunAt ?? null,
    },
  ] as const

  return defs.map((item) => {
    const latestRun = latestRunForMode(item.mode)
    const lastAt = item.lastRunAt ?? latestRun?.createdAt ?? null
    const nextHint =
      item.draft.enabled && chatEnabled.value
        ? formatNextRunHint(lastAt, item.draft.intervalHours)
        : null
    return {
      ...item,
      latestRun,
      lastAt,
      nextHint,
    }
  })
})

const enabledScheduleCount = computed(
  () => scheduleRows.value.filter((row) => row.draft.enabled).length,
)

const scheduleDirtyChanges = computed<SaveBarChange[]>(() => {
  const saved = settingsQuery.data.value
  if (!saved) return []
  const list: SaveBarChange[] = []
  const savedMap = {
    standard: { enabled: saved.dream.enabled, intervalHours: saved.dream.intervalHours },
    crossMemory: {
      enabled: saved.dream.crossMemory?.enabled ?? false,
      intervalHours: saved.dream.crossMemory?.intervalHours ?? DEFAULT_CROSS_MEMORY_INTERVAL_HOURS,
    },
    tidy: {
      enabled: saved.dream.tidy?.enabled ?? false,
      intervalHours: saved.dream.tidy?.intervalHours ?? DEFAULT_TIDY_INTERVAL_HOURS,
    },
  }
  for (const row of scheduleRows.value) {
    const base = savedMap[row.key]
    if (row.draft.enabled !== base.enabled || row.draft.intervalHours !== base.intervalHours) {
      list.push({
        label: row.label,
        before: base.enabled ? `每 ${base.intervalHours} 小时` : '已关闭',
        after: row.draft.enabled ? `每 ${row.draft.intervalHours} 小时` : '已关闭',
      })
    }
  }
  return list
})

const scheduleDirtyCount = computed(() => scheduleDirtyChanges.value.length)

watch(
  () => (props.section === 'schedule' ? scheduleDirtyCount.value > 0 : null),
  (changed) => {
    if (changed !== null) dirtyModel.value = changed
  },
  { immediate: true },
)

const scheduleValidationProblem = computed(() => {
  for (const row of scheduleRows.value) {
    if (
      !Number.isFinite(row.draft.intervalHours) ||
      row.draft.intervalHours < DREAM_INTERVAL_HOURS_MIN ||
      row.draft.intervalHours > DREAM_INTERVAL_HOURS_MAX
    ) {
      return `${row.label}间隔须在 ${DREAM_INTERVAL_HOURS_MIN} 到 ${DREAM_INTERVAL_HOURS_MAX} 小时之间`
    }
  }
  return null
})

const saving = ref(false)
async function saveSchedule() {
  if (saving.value || !scheduleDirtyCount.value || scheduleValidationProblem.value) return
  saving.value = true
  try {
    const saved = await api.saveModelsSettings({
      dream: {
        enabled: dreamDraft.standard.enabled,
        intervalHours: Math.round(Number(dreamDraft.standard.intervalHours)),
        crossMemory: {
          enabled: dreamDraft.crossMemory.enabled,
          intervalHours: Math.round(Number(dreamDraft.crossMemory.intervalHours)),
        },
        tidy: {
          enabled: dreamDraft.tidy.enabled,
          intervalHours: Math.round(Number(dreamDraft.tidy.intervalHours)),
        },
      },
    })
    queryClient.setQueryData(['models-settings'], saved)
    syncDreamFromSaved(saved)
    void queryClient.invalidateQueries({ queryKey: ['models-settings'] })
    void queryClient.invalidateQueries({ queryKey: ME_KEY })
    void queryClient.invalidateQueries({ queryKey: ['inbox'] })
    toast.add({ title: '定时计划已保存', color: 'success' })
  } catch (err) {
    toast.add({ title: err instanceof ApiError ? err.message : '保存失败', color: 'error' })
  } finally {
    saving.value = false
  }
}

function discardSchedule() {
  const saved = settingsQuery.data.value
  if (!saved) return
  syncDreamFromSaved(saved)
}

const triggeringMode = ref<DreamMode | null>(null)
async function triggerDreamNow(mode: DreamMode, label: string) {
  if (triggeringMode.value) return
  triggeringMode.value = mode
  try {
    const res = await api.runDream({ mode })
    if (res.status === 'queued') {
      toast.add({
        title: `已将${label}加入后台队列${res.position ? `（第 ${res.position} 位）` : ''}`,
        color: 'success',
      })
    } else if (res.started) {
      toast.add({ title: `已开始${label}`, color: 'success' })
    } else {
      toast.add({ title: res.reason ?? `${label}未启动`, color: 'neutral' })
    }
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
  <form v-else class="editor-pane is-single-col" @submit.prevent="saveSchedule">
    <!-- 顶部吸顶标题栏 -->
    <header class="editor-head">
      <div class="head-main">
        <div class="head-identity">
          <div class="head-title-row">
            <h1>定时计划</h1>
          </div>
          <div class="head-status-line">
            <span class="tabular-nums">已启用 {{ enabledScheduleCount }} / 3 项定时整理</span>
            <span class="status-sep" aria-hidden="true">·</span>
            <span>生成的建议均进入整理页待确认</span>
          </div>
        </div>

        <div class="head-actions">
          <UButton
            size="sm"
            color="neutral"
            variant="ghost"
            :icon="icons.barChart"
            :to="modelUsageRoute()"
            class="shrink-0 whitespace-nowrap"
          >
            调用与用量
          </UButton>
          <UButton
            size="sm"
            color="neutral"
            variant="outline"
            :icon="icons.listChecks"
            :to="{ name: 'organize' }"
            class="shrink-0 whitespace-nowrap"
          >
            前往整理页
          </UButton>
        </div>
      </div>
    </header>

    <!-- 正文滚动纸面 -->
    <div class="editor-scroll">
      <div class="page-stack">
        <ReadFailureNote v-if="settingsQuery.isError.value" :query="settingsQuery" />

        <div v-if="settingsQuery.isPending.value" class="space-y-4">
          <USkeleton v-for="n in 3" :key="n" class="h-24 w-full" />
        </div>

        <template v-else-if="settingsQuery.data.value">
          <NoteLine v-if="!chatEnabled" tone="warning" flush>
            尚未启用深度整理对话模型，定时整理开启后不会实际执行。
            <template #actions>
              <UButton
                size="xs"
                color="neutral"
                variant="outline"
                :icon="icons.sliders"
                :to="settingsRoute('routing')"
              >
                前往功能选用
              </UButton>
            </template>
          </NoteLine>

          <section class="paper-section">
            <SectionHeading title="自动整理周期" :icon="icons.clock" :level="2" />
            <p class="section-lead">
              三种整理各自独立计时；生成的建议均进入整理页待确认列表，确认后才写入记忆。
            </p>

            <div class="schedule-list">
              <div
                v-for="row in scheduleRows"
                :key="row.key"
                class="schedule-row"
                :class="{ 'is-disabled': !row.draft.enabled }"
              >
                <div class="schedule-switch">
                  <USwitch v-model="row.draft.enabled" :aria-label="`启用定时${row.label}`" />
                </div>

                <div class="schedule-info">
                  <div class="schedule-title-row">
                    <UIcon :name="row.icon" class="schedule-icon" aria-hidden="true" />
                    <span class="schedule-name">{{ row.label }}</span>
                  </div>
                  <p class="schedule-desc">{{ row.desc }}</p>
                  <p class="schedule-run-meta">
                    <template v-if="row.lastAt">
                      <span>
                        上次：
                        <time :datetime="row.lastAt" :title="formatTime(row.lastAt)">
                          {{ formatRelative(row.lastAt, now) }}
                        </time>
                      </span>
                      <template v-if="row.latestRun">
                        <span
                          :class="{
                            'meta-ok': row.latestRun.outcome === 'ok',
                            'meta-warn': row.latestRun.outcome === 'partial',
                            'meta-err': row.latestRun.outcome === 'failed',
                          }"
                        >
                          （{{ dreamOutcomeLabels[row.latestRun.outcome]
                          }}<template v-if="row.latestRun.suggested > 0"
                            >，新增 {{ row.latestRun.suggested }} 条建议</template
                          >）
                        </span>
                      </template>
                    </template>
                    <span v-else>上次：尚未运行</span>
                    <template v-if="row.nextHint">
                      <span class="status-sep" aria-hidden="true">·</span>
                      <span>预计下次：{{ row.nextHint }}</span>
                    </template>
                  </p>
                </div>

                <div class="schedule-controls">
                  <div class="schedule-interval tabular-nums">
                    <span class="interval-label">每</span>
                    <UInputNumber
                      v-model="row.draft.intervalHours"
                      :min="DREAM_INTERVAL_HOURS_MIN"
                      :max="DREAM_INTERVAL_HOURS_MAX"
                      :disabled="!row.draft.enabled"
                      :aria-label="`${row.label}间隔小时`"
                      size="sm"
                      class="w-24"
                    />
                    <span class="interval-label">小时</span>
                    <span class="interval-human">
                      {{ formatHoursHuman(row.draft.intervalHours) }}
                    </span>
                  </div>

                  <UButton
                    type="button"
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :icon="icons.refresh"
                    :loading="triggeringMode === row.mode"
                    :disabled="!chatEnabled"
                    class="shrink-0 whitespace-nowrap"
                    @click="triggerDreamNow(row.mode, row.label)"
                  >
                    立即运行
                  </UButton>
                </div>
              </div>
            </div>
          </section>
        </template>
      </div>
    </div>

    <!-- 全宽吸底 SaveBar -->
    <div
      v-if="settingsQuery.data.value"
      class="savebar-dock"
      :class="{ 'is-idle': scheduleDirtyCount === 0 && !saving }"
    >
      <div class="savebar-dock-inner">
        <SaveBar
          always-show
          :count="scheduleDirtyCount"
          :changes="scheduleDirtyChanges"
          :saving="saving"
          :problem="scheduleValidationProblem"
          discard-label="重置"
          save-label="保存更改"
          @discard="discardSchedule"
        />
      </div>
    </div>
  </form>
</template>

<style scoped>
.editor-pane {
  --canvas-max: 880px;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  background: var(--ui-bg);
}
.editor-head {
  flex: none;
  padding: 16px 28px 14px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
.head-main {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 16px;
  width: 100%;
  max-width: var(--canvas-max);
  margin-inline: auto;
}
.head-identity {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1 1 18rem;
}
.head-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.head-title-row h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--ui-text-highlighted);
}
.head-status-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 7px;
  min-width: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}
.status-sep {
  color: var(--ui-border-accented);
}
.head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  flex: none;
}
.editor-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 28px 32px;
}
.page-stack {
  display: flex;
  flex-direction: column;
  gap: 24px;
  width: 100%;
  max-width: var(--canvas-max);
  margin-inline: auto;
}
.paper-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.section-lead {
  margin: -4px 0 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--ui-text-muted);
}

/* 三模式定时整理 */
.schedule-list {
  display: flex;
  flex-direction: column;
}
.schedule-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 14px;
  padding: 14px 2px;
  border-bottom: 1px solid var(--ui-border);
}
.schedule-row.is-disabled .schedule-name {
  color: var(--ui-text-muted);
}
.schedule-switch {
  display: flex;
  align-items: center;
}
.schedule-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.schedule-title-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.schedule-icon {
  display: inline-block;
  flex: none;
  width: 14px;
  height: 14px;
  color: var(--ui-text-toned);
}
.schedule-row.is-disabled .schedule-icon {
  color: var(--ui-text-dimmed);
}
.schedule-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.schedule-desc {
  margin: 0;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.schedule-run-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--ui-text-dimmed);
}
.meta-ok {
  color: var(--ui-success);
}
.meta-warn {
  color: var(--ui-warning);
}
.meta-err {
  color: var(--ui-error);
}
.schedule-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 10px 14px;
}
.schedule-interval {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.interval-label {
  font-size: 12px;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.interval-human {
  min-width: 3.5rem;
  font-size: 12px;
  color: var(--ui-text-dimmed);
  white-space: nowrap;
}

/* 全宽吸底 SaveBar 容器 */
.savebar-dock {
  flex: none;
  border-top: 1px solid var(--ui-rule);
  background: var(--ui-bg-muted);
  padding-inline: 28px;
}
.savebar-dock-inner {
  width: 100%;
  max-width: var(--canvas-max);
  margin-inline: auto;
}
.savebar-dock-inner :deep(.save-bar) {
  position: static;
  margin-top: 0;
  border: 0;
  background: transparent;
}
.savebar-dock-inner :deep(.save-main) {
  padding-inline: 0;
}
.savebar-dock-inner :deep(.save-diff-wrap) {
  padding-inline: 0;
  background: transparent;
}

@media (max-width: 860px) {
  .schedule-row {
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
  }
  .schedule-controls {
    grid-column: 2;
    justify-content: flex-start;
  }
}
@media (max-height: 760px) {
  .editor-head {
    padding-top: 10px;
    padding-bottom: 8px;
  }
  .head-title-row h1 {
    font-size: 20px;
  }
  .editor-scroll {
    padding-top: 14px;
    padding-bottom: 24px;
  }
}
@media (max-width: 767.98px) {
  .editor-head {
    padding: 12px 14px 10px;
  }
  .head-title-row h1 {
    font-size: 19px;
  }
  .editor-scroll {
    padding: 14px 14px 28px;
  }
  .savebar-dock {
    padding-inline: 14px;
  }
}
@media (max-width: 639.98px) {
  .status-sep {
    display: none;
  }
  .head-status-line,
  .schedule-run-meta {
    column-gap: 10px;
  }
}
@media (max-width: 639.98px), (max-height: 760px) {
  .savebar-dock.is-idle {
    display: none;
  }
}
</style>
