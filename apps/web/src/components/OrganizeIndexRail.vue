<script setup lang="ts">
import type {
  DreamFailedItem,
  DreamMode,
  DreamState,
  DreamSuggestionKind,
  OrganizeModelSummary,
} from '@kioku/contracts'
import type { DropdownMenuItem } from '@nuxt/ui'
import { computed, ref, watch } from 'vue'

import { icons } from '../icons'
import { dreamKindIcons, dreamKindLabels } from '../labels'
import { settingsRoute } from '../routes'
import { formatRelative, formatTime } from '../time'
import OrganizeStatusPopover from './OrganizeStatusPopover.vue'

export type OrganizeScopeFilter = 'all' | 'review' | 'safe'

export interface OrganizeKindOption {
  kind: DreamSuggestionKind
  count: number
}

export interface OrganizeScheduleItem {
  mode: DreamMode
  label: string
  icon: string
  enabled: boolean
  intervalHours: number
  lastRunAt: string | null
  nextRunAt: string | null
}

const props = withDefaults(
  defineProps<{
    scopeFilter: OrganizeScopeFilter
    kindFilter: 'all' | DreamSuggestionKind
    totalCount: number
    reviewCount: number
    safeCount: number
    nonZeroKinds: readonly OrganizeKindOption[]
    tidyPendingCount: number
    hasChatModel: boolean
    meLoaded: boolean
    state: DreamState | null
    organizeModel?: OrganizeModelSummary | null
    scheduleItems: readonly OrganizeScheduleItem[]
    scheduleSummaryText: string
    runningStageLabel: string
    runningModeIcon: string
    progressPercent: number
    showFailureBanner: boolean
    latestFailedItems: readonly DreamFailedItem[]
    latestRetryableShortIds: readonly string[]
    standardBusy: boolean
    standardLabel: string
    standardDisabled: boolean
    tidySingleDisabled: boolean
    tidyMenuDisabled: boolean
    crossMemoryDisabled: boolean
    retryFailedBusy: boolean
    retryFailedDisabled: boolean
    cancellingDream: boolean
    queuedCount: number
    tidyMenuItems: DropdownMenuItem[][]
    inDrawer?: boolean
  }>(),
  { organizeModel: null, inDrawer: false },
)

const emit = defineEmits<{
  'update:scopeFilter': [value: OrganizeScopeFilter]
  'update:kindFilter': [value: 'all' | DreamSuggestionKind]
  runStandard: []
  runTidySingle: []
  runCrossMemory: []
  openSweep: []
  cancelDream: []
  retryFailed: []
  dismissFailure: []
}>()

const statusPopoverOpen = ref(false)
const failedDetailsOpen = ref(false)

watch(statusPopoverOpen, (open) => {
  if (!open) failedDetailsOpen.value = false
})
watch(
  () => props.latestFailedItems.length,
  (len) => {
    if (len === 0) failedDetailsOpen.value = false
  },
)

const progress = computed(() => props.state?.progress ?? null)
const hasEnabledSchedule = computed(() => props.scheduleItems.some((item) => item.enabled))

function selectScope(next: OrganizeScopeFilter) {
  emit('update:scopeFilter', next)
}

function selectKind(kind: DreamSuggestionKind) {
  emit('update:kindFilter', props.kindFilter === kind ? 'all' : kind)
}

function openFailureDetailsPopover() {
  failedDetailsOpen.value = true
  statusPopoverOpen.value = true
}
</script>

<template>
  <aside class="k-index-rail" aria-label="整理目录与运行状态">
    <div class="k-rail-scroll">
      <nav class="tree-group" aria-label="待确认视图">
        <button
          type="button"
          class="k-tree-item"
          :class="{ 'is-active': kindFilter === 'all' && scopeFilter === 'all' }"
          :aria-current="kindFilter === 'all' && scopeFilter === 'all' ? 'page' : undefined"
          @click="selectScope('all')"
        >
          <span class="tree-item-lead">
            <UIcon :name="icons.layers" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span>全部待确认</span>
          </span>
          <span class="k-count">{{ totalCount }}</span>
        </button>

        <button
          type="button"
          class="k-tree-item"
          :class="{ 'is-active': kindFilter === 'all' && scopeFilter === 'review' }"
          :aria-current="kindFilter === 'all' && scopeFilter === 'review' ? 'page' : undefined"
          title="含合并重复、移入回收站、正文变动或存在完整性提示的建议，须逐条核对"
          @click="selectScope('review')"
        >
          <span class="tree-item-lead">
            <span class="risk-swatch is-review" aria-hidden="true" />
            <UIcon :name="icons.lock" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span>须逐条核对</span>
          </span>
          <span
            class="k-count"
            :class="{
              'is-hot': reviewCount > 0 && !(kindFilter === 'all' && scopeFilter === 'review'),
            }"
          >
            {{ reviewCount }}
          </span>
        </button>

        <button
          type="button"
          class="k-tree-item"
          :class="{ 'is-active': kindFilter === 'all' && scopeFilter === 'safe' }"
          :aria-current="kindFilter === 'all' && scopeFilter === 'safe' ? 'page' : undefined"
          title="无引用缺失的标题/概要规范、启动加载调整与双链补全建议，支持批量安全应用"
          @click="selectScope('safe')"
        >
          <span class="tree-item-lead">
            <span class="risk-swatch is-safe" aria-hidden="true" />
            <UIcon :name="icons.shieldCheck" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span>安全快批</span>
          </span>
          <span
            class="k-count"
            :class="{
              'is-safe': safeCount > 0 && !(kindFilter === 'all' && scopeFilter === 'safe'),
            }"
          >
            {{ safeCount }}
          </span>
        </button>
      </nav>

      <template v-if="nonZeroKinds.length > 0">
        <div class="k-rail-divider" aria-hidden="true" />
        <div class="k-rail-section-title">建议类型</div>
        <nav class="tree-group" aria-label="按建议类型筛选">
          <button
            v-for="item in nonZeroKinds"
            :key="item.kind"
            type="button"
            class="k-tree-item"
            :class="{ 'is-active': kindFilter === item.kind }"
            :aria-current="kindFilter === item.kind ? 'page' : undefined"
            @click="selectKind(item.kind)"
          >
            <span class="tree-item-lead">
              <UIcon
                :name="dreamKindIcons[item.kind]"
                class="k-icon-14 k-icon-muted"
                aria-hidden="true"
              />
              <span class="k-truncate">{{ dreamKindLabels[item.kind] }}</span>
            </span>
            <span class="k-count">{{ item.count }}</span>
          </button>
        </nav>
      </template>

      <div class="k-rail-divider" aria-hidden="true" />
      <div class="k-rail-section-title">发起整理</div>
      <div class="rail-actions">
        <template v-if="meLoaded && !hasChatModel">
          <UButton
            size="xs"
            color="primary"
            variant="solid"
            :icon="icons.shieldCheck"
            block
            class="justify-start gap-1.5 px-2 py-1"
            @click="emit('openSweep')"
          >
            结构检查
          </UButton>
          <UButton
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.sliders"
            :to="settingsRoute('routing')"
            block
            class="justify-start gap-1.5 px-2 py-1"
          >
            前往功能选用
          </UButton>
        </template>
        <template v-else>
          <UButton
            size="xs"
            color="primary"
            variant="solid"
            :icon="icons.sparkles"
            :loading="standardBusy"
            :disabled="standardDisabled"
            block
            class="justify-start gap-1.5 px-2 py-1"
            @click="emit('runStandard')"
          >
            {{ standardLabel || '增量整理' }}
          </UButton>

          <UDropdownMenu
            v-if="tidyPendingCount > 10"
            :items="tidyMenuItems"
            :content="{ align: 'start', side: inDrawer ? 'bottom' : 'right', sideOffset: 6 }"
            :ui="{ content: 'min-w-52' }"
          >
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.tidy"
              :disabled="tidyMenuDisabled"
              title="逐条规范标题、补概要并归档旧日志"
              block
              class="justify-start gap-1.5 px-2 py-1"
            >
              <span>规范整理</span>
              <template #trailing>
                <span class="rail-action-right ms-auto">
                  <span class="k-tag is-warn pending-chip tabular-nums">{{
                    tidyPendingCount
                  }}</span>
                  <UIcon
                    :name="inDrawer ? icons.chevronDown : icons.chevronRight"
                    class="k-icon-12 rail-action-caret"
                    aria-hidden="true"
                  />
                </span>
              </template>
            </UButton>
          </UDropdownMenu>
          <UButton
            v-else
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.tidy"
            :disabled="tidySingleDisabled"
            :title="
              tidyPendingCount > 0 ? '逐条规范标题、补概要并归档旧日志' : '当前暂无待规范记忆'
            "
            block
            class="justify-start gap-1.5 px-2 py-1"
            @click="emit('runTidySingle')"
          >
            <span>规范整理</span>
            <template v-if="tidyPendingCount > 0" #trailing>
              <span class="k-tag is-warn pending-chip ms-auto tabular-nums">
                {{ tidyPendingCount }}
              </span>
            </template>
          </UButton>

          <UButton
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.links"
            :disabled="crossMemoryDisabled"
            title="全库扫描重复合并、补全双链与常驻巡检"
            block
            class="justify-start gap-1.5 px-2 py-1"
            @click="emit('runCrossMemory')"
          >
            查重与关联
          </UButton>

          <UButton
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.shieldCheck"
            title="不消耗模型，检查并清理重复标题、旧引用与悬空断链"
            block
            class="justify-start gap-1.5 px-2 py-1"
            @click="emit('openSweep')"
          >
            结构检查
          </UButton>
        </template>
      </div>
    </div>

    <!-- 底部固定调度与运行状态条（同记忆页 health-strip 视觉重心） -->
    <div
      class="rail-status"
      :class="{
        'is-running': Boolean(state?.running),
        'is-failed': !state?.running && showFailureBanner,
        'is-partial':
          !state?.running &&
          showFailureBanner &&
          (state?.lastOutcome === 'partial' || state?.lastOutcome === 'cancelled'),
      }"
    >
      <div
        v-if="state?.running"
        class="rail-progress-edge"
        role="progressbar"
        aria-label="整理进度"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-valuenow="progressPercent"
      >
        <div class="rail-progress-fill" :style="{ width: `${progressPercent}%` }" />
      </div>

      <!-- 运行中状态 -->
      <template v-if="state?.running">
        <div class="status-row tabular-nums" role="status" aria-live="polite">
          <span class="status-lead is-running">
            <UIcon :name="runningModeIcon" class="k-icon-13" aria-hidden="true" />
            <span>{{ runningStageLabel }}</span>
          </span>
          <span v-if="progress && progress.total > 0" class="k-truncate status-val">
            {{ progress.processed }} / {{ progress.total }}
          </span>
        </div>
        <p class="status-sub tabular-nums">
          <template v-if="progress">
            已生成 {{ progress.suggested }} 条<template v-if="progress.failed > 0"
              >，失败 {{ progress.failed }} 条</template
            ><template v-if="queuedCount > 0"> · 等待 {{ queuedCount }} 项</template>
          </template>
          <template v-else
            >正在准备候选记忆…<template v-if="queuedCount > 0">
              · 等待 {{ queuedCount }} 项</template
            ></template
          >
        </p>
        <div class="status-btn-row">
          <UButton
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.stop"
            :loading="cancellingDream"
            class="flex-1 justify-start gap-1.5 px-2 py-1"
            @click="emit('cancelDream')"
          >
            取消整理
          </UButton>
        </div>
      </template>

      <!-- 上次失败就地重试态 -->
      <template v-else-if="showFailureBanner">
        <div class="status-row tabular-nums" role="status">
          <span class="status-lead is-error">
            <UIcon
              :name="
                state?.lastOutcome === 'partial' || state?.lastOutcome === 'cancelled'
                  ? icons.warning
                  : icons.error
              "
              class="k-icon-13"
              aria-hidden="true"
            />
            <span v-if="latestFailedItems.length > 0">
              上次 {{ latestFailedItems.length }} 条失败
            </span>
            <span v-else>上次整理异常</span>
          </span>
          <UButton
            size="xs"
            color="neutral"
            variant="link"
            class="shrink-0 p-0 pointer-coarse:min-h-9 pointer-coarse:px-1.5"
            aria-label="关闭失败提示"
            @click="emit('dismissFailure')"
          >
            关闭
          </UButton>
        </div>
        <p v-if="state?.lastError" class="status-sub is-clamp">{{ state.lastError }}</p>
        <div class="status-btn-row">
          <UButton
            v-if="hasChatModel && latestRetryableShortIds.length > 0"
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.refresh"
            :loading="retryFailedBusy"
            :disabled="retryFailedDisabled"
            class="flex-1 justify-start gap-1.5 px-2 py-1"
            @click="emit('retryFailed')"
          >
            仅重试（{{ latestRetryableShortIds.length }}）
          </UButton>
          <UButton
            v-if="latestFailedItems.length > 0"
            size="xs"
            color="neutral"
            variant="ghost"
            :icon="icons.reveal"
            class="py-1"
            @click="openFailureDetailsPopover"
          >
            明细
          </UButton>
        </div>
      </template>

      <!-- 空闲摘要态 -->
      <template v-else>
        <div class="status-row">
          <span class="status-label">
            <span
              class="status-sq"
              :class="hasEnabledSchedule ? 'is-on' : 'is-off'"
              aria-hidden="true"
            />
            <span>自动整理</span>
          </span>
          <span class="k-truncate status-val tabular-nums">{{ scheduleSummaryText }}</span>
        </div>
        <div class="status-row">
          <span class="status-label">最近评估</span>
          <span
            v-if="state?.lastRunAt"
            class="k-truncate status-val tabular-nums"
            :title="formatTime(state.lastRunAt)"
          >
            {{ formatRelative(state.lastRunAt) }}
          </span>
          <span v-else class="k-truncate status-val">尚未整理</span>
        </div>
      </template>

      <!-- 运行详情 Popover（所有状态均可打开查看） -->
      <UPopover
        v-model:open="statusPopoverOpen"
        :content="{ side: 'top', align: 'start', sideOffset: 6 }"
      >
        <UButton
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.activity"
          :trailing-icon="statusPopoverOpen ? icons.chevronDown : icons.chevronUp"
          :aria-expanded="statusPopoverOpen"
          :ui="{ trailingIcon: 'ms-auto' }"
          block
          class="justify-start gap-1.5 px-2 py-1"
        >
          运行详情
        </UButton>

        <template #content>
          <OrganizeStatusPopover
            v-model:failed-details-open="failedDetailsOpen"
            :state="state"
            :organize-model="organizeModel"
            :has-chat-model="hasChatModel"
            :me-loaded="meLoaded"
            :tidy-pending-count="tidyPendingCount"
            :schedule-items="scheduleItems"
            :progress-percent="progressPercent"
            :latest-failed-items="latestFailedItems"
            :latest-retryable-short-ids="latestRetryableShortIds"
            :retry-failed-busy="retryFailedBusy"
            :retry-failed-disabled="retryFailedDisabled"
            @close="statusPopoverOpen = false"
            @retry-failed="emit('retryFailed')"
          />
        </template>
      </UPopover>
    </div>
  </aside>
</template>

<style scoped>
.tree-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tree-item-lead {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.k-count.is-hot {
  font-weight: 600;
  color: var(--ui-error);
}
.k-count.is-safe {
  font-weight: 500;
  color: var(--ui-success);
}
.risk-swatch {
  display: inline-block;
  flex: none;
  width: 3px;
  height: 11px;
}
.risk-swatch.is-review {
  background: var(--ui-error);
}
.risk-swatch.is-safe {
  background: var(--ui-success);
}
.rail-actions {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 0 4px;
}
.rail-action-right {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
}
.rail-action-caret {
  color: var(--ui-text-dimmed);
}
.pending-chip {
  min-height: auto;
  padding: 0 5px;
  font-weight: 600;
  line-height: 1.3;
}

/* 底部调度与状态微条 */
.rail-status {
  position: relative;
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px 10px 12px;
  border-top: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-elevated);
}
.rail-status.is-failed {
  border-top-color: var(--ui-error);
  background: color-mix(in srgb, var(--ui-error) 5%, var(--ui-bg-elevated));
}
.rail-status.is-failed.is-partial {
  border-top-color: var(--ui-warning);
  background: color-mix(in srgb, var(--ui-warning) 6%, var(--ui-bg-elevated));
}
.rail-progress-edge {
  position: absolute;
  top: -1px;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--ui-border);
  overflow: hidden;
}
.rail-progress-fill {
  height: 100%;
  background: var(--ui-info);
  transition: width 220ms ease;
}
.status-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
  line-height: 1.4;
}
.status-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--ui-text-muted);
}
.status-lead {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-weight: 600;
}
.status-lead.is-running {
  color: var(--ui-info);
}
.status-lead.is-error {
  color: var(--ui-error);
}
.rail-status.is-partial .status-lead.is-error {
  color: var(--ui-warning);
}
.status-sq {
  display: inline-block;
  flex: none;
  width: 6px;
  height: 6px;
}
.status-sq.is-on {
  background: var(--ui-success);
}
.status-sq.is-off {
  background: var(--ui-text-dimmed);
}
.status-val {
  color: var(--ui-text-toned);
  text-align: right;
}
.status-sub {
  font-size: 12px;
  line-height: 1.45;
  color: var(--ui-text-muted);
  overflow-wrap: anywhere;
}
.status-sub.is-clamp {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.status-btn-row {
  display: flex;
  align-items: center;
  gap: 5px;
}
</style>
