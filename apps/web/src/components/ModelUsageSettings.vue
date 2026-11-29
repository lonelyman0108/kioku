<script setup lang="ts">
import type {
  ModelCallLogDetail,
  ModelCallLogItem,
  ModelCallPurpose,
  ModelCallStatus,
  ModelCostCurrency,
  ModelKind,
  ModelPricingRule,
  ModelUsageConfigResponse,
  ModelUsageRange,
  ModelUsageRetentionDays,
  ModelUsageTimeseriesBucket,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, nextTick, onBeforeUnmount, reactive, ref, useId, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { useViewport } from '../composables/useViewport'
import { icons } from '../icons'
import {
  formatModelCallPurpose,
  modelCallPurposeLabels,
  modelCallStatusLabels,
  modelCallSubStageLabels,
  modelErrorCategoryLabels,
  modelKindLabels,
  modelUsageRangeLabels,
} from '../labels'
import {
  buildPaginationItems,
  collectModelUsageConfigChanges,
  computeAxisLabelFlags,
  createFreePricingRule,
  createModelUsageConfigSnapshot,
  findMatchingPricingPreset,
  formatBucketAxisLabel,
  formatBucketTooltipLabel,
  formatCompactTokens,
  formatCostMicros,
  formatDurationMs,
  formatEstimatedCostTotals,
  formatInteger,
  formatLogShortTime,
  formatPercent,
  MODEL_PRICING_PRESETS,
  PRICING_PRESET_REFERENCE_DATE,
  validatePricingDraft,
  type ModelUsageConfigSnapshot,
  type PricingDraftRowInput,
} from '../modelUsage'
import { entryRoute } from '../routes'
import { formatTime } from '../time'
import ConsequenceModal from './ConsequenceModal.vue'
import ModelUsageLogDetailPanel from './ModelUsageLogDetailPanel.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import ReadFailureNote from './ui/ReadFailureNote.vue'
import SaveBar from './ui/SaveBar.vue'

type UsageSubTab = 'overview' | 'logs' | 'settings'
type KindFilter = 'all' | ModelKind
type ChartMetric = 'tokens' | 'calls' | 'cost'
type QuickPill = 'all' | 'error' | 'slow' | 'retried' | 'missing'

const RANGE_CHOICE_ITEMS = [
  { value: '24h' as const, label: '24 小时' },
  { value: '7d' as const, label: '7 天' },
  { value: '30d' as const, label: '30 天' },
  { value: '90d' as const, label: '90 天' },
]
const KIND_CHOICE_ITEMS = [
  { value: 'all' as const, label: '全部' },
  { value: 'chat_llm' as const, label: '对话' },
  { value: 'embedding' as const, label: '嵌入' },
]
const METRIC_CHOICE_ITEMS = [
  { value: 'tokens' as const, label: 'token' },
  { value: 'calls' as const, label: '调用次数' },
  { value: 'cost' as const, label: '估算费用' },
]
const PAGE_SIZE_CHOICE_ITEMS = [
  { value: '20' as const, label: '20' },
  { value: '50' as const, label: '50' },
  { value: '100' as const, label: '100' },
]
const RETENTION_CHOICE_ITEMS = [
  { value: '7' as const, label: '7 天' },
  { value: '30' as const, label: '30 天（默认）' },
  { value: '90' as const, label: '90 天' },
]
const PREVIEW_HOURS_CHOICE_ITEMS = [
  { value: '6' as const, label: '6 小时' },
  { value: '24' as const, label: '24 小时' },
  { value: '72' as const, label: '72 小时' },
  { value: 'none' as const, label: '手动关闭', title: '手动关闭前持续开启' },
]

const dirtyModel = defineModel<boolean>('dirty', { default: false })
const route = useRoute()
const router = useRouter()
const toast = useToast()
const queryClient = useQueryClient()
const viewport = useViewport()

function queryString(raw: unknown): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function parseRangeQuery(raw: unknown): ModelUsageRange {
  const value = queryString(raw)
  if (value === '24h' || value === '7d' || value === '30d' || value === '90d') return value
  return '7d'
}

function parseKindQuery(rawKind: unknown, rawModelKind: unknown): KindFilter {
  const value = queryString(rawKind) ?? queryString(rawModelKind)
  if (value === 'chat_llm' || value === 'embedding') return value
  return 'all'
}

function hasDeepLinkFilter(query: typeof route.query): boolean {
  return Boolean(
    queryString(query.dreamRunId) ||
    queryString(query.jobId) ||
    queryString(query.entryShortId) ||
    queryString(query.purpose) ||
    queryString(query.status),
  )
}

function parseInitialTab(query: typeof route.query): UsageSubTab {
  const raw = queryString(query.tab)
  if (raw === 'overview' || raw === 'logs' || raw === 'settings') return raw
  return hasDeepLinkFilter(query) ? 'logs' : 'overview'
}

const SUBTAB_ORDER: readonly UsageSubTab[] = ['overview', 'logs', 'settings']
const tabIdPrefix = useId()
const subtabId = (tab: UsageSubTab) => `${tabIdPrefix}-tab-${tab}`
const subpanelId = (tab: UsageSubTab) => `${tabIdPrefix}-panel-${tab}`
const subtabButtons = reactive<Partial<Record<UsageSubTab, HTMLButtonElement | null>>>({})

function setSubtabRef(tab: UsageSubTab, el: unknown) {
  subtabButtons[tab] = el instanceof HTMLButtonElement ? el : null
}

function onSubtabKeydown(event: KeyboardEvent, current: UsageSubTab) {
  const idx = SUBTAB_ORDER.indexOf(current)
  if (idx === -1) return
  let nextIdx: number | null = null
  if (event.key === 'ArrowRight') nextIdx = (idx + 1) % SUBTAB_ORDER.length
  else if (event.key === 'ArrowLeft')
    nextIdx = (idx - 1 + SUBTAB_ORDER.length) % SUBTAB_ORDER.length
  else if (event.key === 'Home') nextIdx = 0
  else if (event.key === 'End') nextIdx = SUBTAB_ORDER.length - 1
  if (nextIdx === null) return
  event.preventDefault()
  const nextTab = SUBTAB_ORDER[nextIdx]!
  activeTab.value = nextTab
  subtabButtons[nextTab]?.focus()
}

const activeTab = ref<UsageSubTab>(parseInitialTab(route.query))
const range = ref<ModelUsageRange>(parseRangeQuery(route.query.range))
const kindFilter = ref<KindFilter>(parseKindQuery(route.query.kind, route.query.modelKind))
const chartMetric = ref<ChartMetric>('tokens')

// 日志筛选与传统页码分页状态（所有行默认收起）
const quickPill = ref<QuickPill>(queryString(route.query.status) === 'error' ? 'error' : 'all')
const searchInput = ref('')
const debouncedSearch = ref('')
const purposeFilter = ref<ModelCallPurpose | null>(
  (queryString(route.query.purpose) as ModelCallPurpose | null) ?? null,
)
const modelFilter = ref<string | null>(null)
const dreamRunIdFilter = ref<string | null>(queryString(route.query.dreamRunId))
const jobIdFilter = ref<string | null>(queryString(route.query.jobId))
const entryShortIdFilter = ref<string | null>(queryString(route.query.entryShortId))

const page = ref(1)
const pageSize = ref<number>(20)
const snapshotBefore = ref<string | null>(null)

// 行内手风琴展开状态与按需拉取的详情缓存（默认全部收起）
const expandedRowIds = ref<Set<string>>(new Set())
const detailCache = reactive<Record<string, ModelCallLogDetail>>({})
const detailLoading = reactive<Record<string, boolean>>({})
const detailErrors = reactive<Record<string, string>>({})
const openPreviews = ref<Set<string>>(new Set())

const scrollHostRef = ref<HTMLElement | null>(null)
const usageCanvasRef = ref<HTMLElement | null>(null)
const logsSectionRef = ref<HTMLElement | null>(null)

// 按实际内容区宽度决定调用日志采用紧凑卡片流还是高密表格
const usageCanvasWidth = ref(
  typeof window !== 'undefined'
    ? window.innerWidth >= 1024
      ? Math.max(320, window.innerWidth - 272)
      : Math.max(300, window.innerWidth - 28)
    : 1168,
)

watch(usageCanvasRef, (el, _prev, onCleanup) => {
  if (!el) return
  const syncWidth = () => {
    const w = el.clientWidth
    if (w > 0) usageCanvasWidth.value = w
  }
  syncWidth()
  if (typeof ResizeObserver === 'undefined') return
  const ro = new ResizeObserver(() => syncWidth())
  ro.observe(el)
  onCleanup(() => ro.disconnect())
})

const useCompactLogCards = computed(
  () => viewport.value.width < 1024 || usageCanvasWidth.value < 920,
)

let searchTimer: ReturnType<typeof setTimeout> | null = null
watch(searchInput, (val) => {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    const clean = val.trim()
    if (debouncedSearch.value !== clean) {
      debouncedSearch.value = clean
      resetPagination()
    }
  }, 240)
})
onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer)
})

function collapseAllRows() {
  if (expandedRowIds.value.size > 0) expandedRowIds.value = new Set()
  if (openPreviews.value.size > 0) openPreviews.value = new Set()
}

function resetPagination(resetSnapshot = true) {
  page.value = 1
  if (resetSnapshot) snapshotBefore.value = null
  collapseAllRows()
}

// 监听来自后台任务抽屉、整理页或模型设置页的深链参数变化
watch(
  () => route.query,
  (q) => {
    const nextRun = queryString(q.dreamRunId)
    const nextJob = queryString(q.jobId)
    const nextShort = queryString(q.entryShortId)
    const nextPurpose = (queryString(q.purpose) as ModelCallPurpose | null) ?? null
    const nextStatus = queryString(q.status)
    const nextKind = parseKindQuery(q.kind, q.modelKind)
    const nextRange = queryString(q.range)
    const nextTab = queryString(q.tab)

    if (nextRange === '24h' || nextRange === '7d' || nextRange === '30d' || nextRange === '90d') {
      range.value = nextRange
    }
    if (queryString(q.kind) !== null || queryString(q.modelKind) !== null) {
      kindFilter.value = nextKind
    }
    if (nextRun !== dreamRunIdFilter.value) {
      dreamRunIdFilter.value = nextRun
      resetPagination()
    }
    if (nextJob !== jobIdFilter.value) {
      jobIdFilter.value = nextJob
      resetPagination()
    }
    if (nextShort !== entryShortIdFilter.value) {
      entryShortIdFilter.value = nextShort
      resetPagination()
    }
    if (nextPurpose !== purposeFilter.value && q.purpose !== undefined) {
      purposeFilter.value = nextPurpose
      resetPagination()
    }
    if (nextStatus === 'error') {
      quickPill.value = 'error'
      resetPagination()
    }
    if (nextTab === 'overview' || nextTab === 'logs' || nextTab === 'settings') {
      activeTab.value = nextTab
    } else if (hasDeepLinkFilter(q)) {
      activeTab.value = 'logs'
    }
  },
)

const activeModelKindParam = computed<ModelKind | undefined>(() =>
  kindFilter.value === 'all' ? undefined : kindFilter.value,
)

const overviewQuery = useQuery({
  queryKey: computed(() => ['model-usage-overview', range.value, kindFilter.value] as const),
  queryFn: () =>
    api.modelUsageOverview({
      range: range.value,
      modelKind: activeModelKindParam.value,
    }),
  staleTime: 20_000,
})

const timeseriesQuery = useQuery({
  queryKey: computed(() => ['model-usage-timeseries', range.value, kindFilter.value] as const),
  queryFn: () =>
    api.modelUsageTimeseries({
      range: range.value,
      modelKind: activeModelKindParam.value,
    }),
  staleTime: 20_000,
})

const hasDirectLookup = computed(() =>
  Boolean(dreamRunIdFilter.value || jobIdFilter.value || entryShortIdFilter.value),
)

const logsQueryParams = computed(() => ({
  // 通过深链定位批次、任务或记忆时不受时间窗限制，防止较早记录被误裁
  range: hasDirectLookup.value ? undefined : range.value,
  modelKind: activeModelKindParam.value,
  purpose: purposeFilter.value ?? undefined,
  model: modelFilter.value ?? undefined,
  status: quickPill.value === 'error' ? ('error' as ModelCallStatus) : undefined,
  minDurationMs: quickPill.value === 'slow' ? 3000 : undefined,
  retriedOnly: quickPill.value === 'retried' ? true : undefined,
  usageStatus: quickPill.value === 'missing' ? ('missing' as const) : undefined,
  dreamRunId: dreamRunIdFilter.value ?? undefined,
  jobId: jobIdFilter.value ?? undefined,
  entryShortId: entryShortIdFilter.value ?? undefined,
  q: debouncedSearch.value || undefined,
  before: snapshotBefore.value ?? undefined,
  page: page.value,
  pageSize: pageSize.value,
}))

const logsQuery = useQuery({
  queryKey: computed(() => ['model-usage-logs', logsQueryParams.value] as const),
  queryFn: () => api.modelUsageLogs(logsQueryParams.value),
  staleTime: 15_000,
})

const configQuery = useQuery({
  queryKey: ['model-usage-config'] as const,
  queryFn: () => api.modelUsageConfig(),
  staleTime: 30_000,
})

const modelsSettingsQuery = useQuery({
  queryKey: ['models-settings'] as const,
  queryFn: () => api.modelsSettings(),
  staleTime: 60_000,
})

// 首页未携带快照时记录后端返回的数据库快照时间，供后续翻页稳定读取
watch(
  () => logsQuery.data.value,
  (data) => {
    if (data && !snapshotBefore.value) {
      snapshotBefore.value = data.snapshotBefore
    }
  },
)

const overview = computed(() => overviewQuery.data.value ?? null)
const summary = computed(() => overview.value?.summary ?? null)
const timeseries = computed(() => timeseriesQuery.data.value ?? null)
const logsData = computed(() => logsQuery.data.value ?? null)

const usageCoverageRate = computed<number | null>(() => {
  const s = summary.value
  if (!s || s.totalCalls <= 0) return null
  return s.usageReportedCalls / s.totalCalls
})

const subtitleText = computed(() => {
  const s = summary.value
  if (!s) return `统计范围：近 ${modelUsageRangeLabels[range.value]}`
  const parts: string[] = [
    `近 ${modelUsageRangeLabels[range.value]}共 ${formatInteger(s.totalCalls)} 次模型调用`,
  ]
  if (s.totalCalls > 0 && usageCoverageRate.value !== null) {
    const missingPart = s.usageMissingCalls > 0 ? `（${s.usageMissingCalls} 次上游未上报）` : ''
    parts.push(`token 上报覆盖率 ${formatPercent(usageCoverageRate.value)}${missingPart}`)
  }
  if (overview.value?.source === 'daily') {
    parts.push('长周期自动读取日汇总表')
  }
  return parts.join(' · ')
})

const logsTabBadge = computed(() => {
  if (activeTab.value === 'logs' && logsData.value) {
    return formatInteger(logsData.value.total)
  }
  if (summary.value) {
    return formatInteger(summary.value.totalCalls)
  }
  return null
})

const totalCostText = computed(() => {
  const s = summary.value
  if (!s) return '—'
  return formatEstimatedCostTotals(s.estimatedCosts) ?? '未配置单价'
})

const totalPricedCalls = computed(() => {
  const s = summary.value
  if (!s) return 0
  return s.estimatedCosts.reduce((sum, item) => sum + item.pricedCalls, 0)
})

// ===== 趋势图纯 SVG 计算（零外部图表库、按容器实宽 1:1 渲染并跟随纸墨浅/深色令牌） =====
const chartStageRef = ref<HTMLElement | null>(null)
const chartStageWidth = ref(840)

watch(chartStageRef, (el, _prev, onCleanup) => {
  if (!el) return
  const syncWidth = () => {
    const w = el.clientWidth
    if (w > 0) chartStageWidth.value = w
  }
  syncWidth()
  if (typeof ResizeObserver === 'undefined') return
  const ro = new ResizeObserver(() => syncWidth())
  ro.observe(el)
  onCleanup(() => ro.disconnect())
})

const svgW = computed(() => Math.max(260, Math.round(chartStageWidth.value)))
const isCompactChart = computed(() => svgW.value < 520)
const svgH = computed(() => (isCompactChart.value ? 184 : 212))
const padL = computed(() => (isCompactChart.value ? 48 : 56))
const padR = computed(() => (isCompactChart.value ? 18 : 20))
const PAD_T = 18
const PAD_B = 28
const plotW = computed(() => Math.max(120, svgW.value - padL.value - padR.value))
const plotH = computed(() => svgH.value - PAD_T - PAD_B)

const hoveredBucketIdx = ref<number | null>(null)
const selectedBucketIdx = ref<number | null>(null)

watch(chartMetric, () => {
  hoveredBucketIdx.value = null
  selectedBucketIdx.value = null
})

function toggleSelectedBucket(idx: number) {
  selectedBucketIdx.value = selectedBucketIdx.value === idx ? null : idx
}

const chartBuckets = computed(() => timeseries.value?.buckets ?? [])
const chartGranularity = computed<'hour' | 'day'>(() => timeseries.value?.granularity ?? 'day')

const primaryChartCurrency = computed<ModelCostCurrency>(() => {
  const first = summary.value?.estimatedCosts[0]?.currency
  return first === 'CNY' ? 'CNY' : 'USD'
})

const hasMultiCurrency = computed(() => (summary.value?.estimatedCosts.length ?? 0) > 1)

function bucketCostMicros(bucket: ModelUsageTimeseriesBucket): number {
  const currency = primaryChartCurrency.value
  if (bucket.estimatedCosts && bucket.estimatedCosts.length > 0) {
    return bucket.estimatedCosts
      .filter((item) => item.currency === currency)
      .reduce((sum, item) => sum + item.amountMicros, 0)
  }
  if (bucket.costCurrency === currency) {
    return bucket.estimatedCostMicros ?? 0
  }
  return 0
}

const chartMaxVal = computed(() => {
  let max = 0
  for (const b of chartBuckets.value) {
    const v =
      chartMetric.value === 'tokens'
        ? b.promptTokens + b.completionTokens
        : chartMetric.value === 'calls'
          ? b.totalCalls
          : bucketCostMicros(b)
    if (v > max) max = v
  }
  return max
})

const chartHasData = computed(() => chartMaxVal.value > 0)

const chartYAxisTicks = computed(() => {
  const max = Math.max(1, chartMaxVal.value)
  const height = plotH.value
  return [0, 0.5, 1].map((ratio) => {
    const value = max * ratio
    const y = PAD_T + height * (1 - ratio)
    let label: string
    if (chartMetric.value === 'tokens') {
      label = formatCompactTokens(value)
    } else if (chartMetric.value === 'calls') {
      label = formatInteger(value)
    } else {
      label = formatCostMicros(Math.round(value), primaryChartCurrency.value)
    }
    return { ratio, y, label }
  })
})

const chartBars = computed(() => {
  const list = chartBuckets.value
  const count = list.length
  if (count === 0) return []
  const max = Math.max(1, chartMaxVal.value)
  const width = plotW.value
  const height = plotH.value
  const left = padL.value
  const step = width / count
  const barW = Math.max(3, Math.min(44, step * 0.58))
  const labelFlags = computeAxisLabelFlags(count, width, isCompactChart.value ? 52 : 58)

  return list.map((b, idx) => {
    const cx = left + step * idx + step / 2
    const x = cx - barW / 2
    const showLabel = Boolean(labelFlags[idx])
    const axisLabel = formatBucketAxisLabel(b.bucketStart, chartGranularity.value)
    const tooltipLabel = formatBucketTooltipLabel(b.bucketStart, chartGranularity.value)

    let inputH = 0
    let outputH = 0
    let singleH = 0
    let topY: number
    let ariaSummary: string

    if (chartMetric.value === 'tokens') {
      inputH = (b.promptTokens / max) * height
      outputH = (b.completionTokens / max) * height
      topY = PAD_T + height - inputH - outputH
      ariaSummary = `${tooltipLabel}，输入 ${formatInteger(b.promptTokens)}，输出 ${formatInteger(b.completionTokens)} token`
    } else if (chartMetric.value === 'calls') {
      singleH = (b.totalCalls / max) * height
      topY = PAD_T + height - singleH
      ariaSummary = `${tooltipLabel}，${formatInteger(b.totalCalls)} 次调用`
    } else {
      singleH = (bucketCostMicros(b) / max) * height
      topY = PAD_T + height - singleH
      ariaSummary = `${tooltipLabel}，估算 ${formatCostMicros(bucketCostMicros(b), primaryChartCurrency.value)}`
    }

    return {
      idx,
      bucket: b,
      cx,
      x,
      step,
      barW,
      inputH,
      outputH,
      singleH,
      topY,
      showLabel,
      axisLabel,
      tooltipLabel,
      ariaSummary,
    }
  })
})

const activeBar = computed(() => {
  const idx = hoveredBucketIdx.value ?? selectedBucketIdx.value
  if (idx === null) return null
  return chartBars.value[idx] ?? null
})

const chartHeadingText = computed(() => {
  if (chartMetric.value === 'tokens') return '消耗趋势（浅墨输入 · 深墨输出 · 砖红微点为失败时段）'
  if (chartMetric.value === 'calls') return '调用次数趋势（砖红微点为失败时段）'
  if (hasMultiCurrency.value) {
    return `估算费用趋势（仅展示主币种 ${primaryChartCurrency.value}，总览卡片已分币种列示）`
  }
  return '估算费用趋势（按本地单价快照统计）'
})

// ===== 刷新与筛选交互 =====
const refreshing = ref(false)
async function refreshAll() {
  refreshing.value = true
  resetPagination(true)
  // 清空详情缓存确保展开时读取最新数据
  for (const key of Object.keys(detailCache)) {
    delete detailCache[key]
  }
  try {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['model-usage-overview'] }),
      queryClient.invalidateQueries({ queryKey: ['model-usage-timeseries'] }),
      queryClient.invalidateQueries({ queryKey: ['model-usage-logs'] }),
      queryClient.invalidateQueries({ queryKey: ['model-usage-config'] }),
    ])
  } finally {
    refreshing.value = false
  }
}

function selectRange(next: ModelUsageRange) {
  if (range.value === next) return
  range.value = next
  hoveredBucketIdx.value = null
  selectedBucketIdx.value = null
  resetPagination(true)
}

function selectKind(next: KindFilter) {
  if (kindFilter.value === next) return
  kindFilter.value = next
  hoveredBucketIdx.value = null
  selectedBucketIdx.value = null
  resetPagination(true)
}

const rangeModel = computed<ModelUsageRange>({
  get: () => range.value,
  set: (next) => selectRange(next),
})

const kindModel = computed<KindFilter>({
  get: () => kindFilter.value,
  set: (next) => selectKind(next),
})

const pageSizeModel = computed<'20' | '50' | '100'>({
  get: () => String(pageSize.value) as '20' | '50' | '100',
  set: (next) => changePageSize(Number(next)),
})

const retentionDaysModel = computed<'7' | '30' | '90'>({
  get: () => String(retentionDaysDraft.value) as '7' | '30' | '90',
  set: (next) => {
    retentionDaysDraft.value = Number(next) as ModelUsageRetentionDays
  },
})

const previewHoursModel = computed<'6' | '24' | '72' | 'none'>({
  get: () =>
    previewHoursDraft.value === null
      ? 'none'
      : (String(previewHoursDraft.value) as '6' | '24' | '72'),
  set: (next) => {
    previewHoursDraft.value = next === 'none' ? null : Number(next)
  },
})

function selectQuickPill(next: QuickPill) {
  if (quickPill.value === next) return
  quickPill.value = next
  resetPagination(true)
}

function jumpToPurposeLogs(purpose: ModelCallPurpose) {
  purposeFilter.value = purpose
  activeTab.value = 'logs'
  resetPagination(true)
}

function jumpToModelLogs(model: string) {
  modelFilter.value = model
  activeTab.value = 'logs'
  resetPagination(true)
}

function jumpToErrorLogs() {
  quickPill.value = 'error'
  activeTab.value = 'logs'
  resetPagination(true)
}

function filterByDreamRun(runId: string) {
  dreamRunIdFilter.value = runId
  activeTab.value = 'logs'
  resetPagination(true)
  void router.replace({ query: { ...route.query, dreamRunId: runId, tab: 'logs' } })
}

function filterByJob(jobId: string) {
  jobIdFilter.value = jobId
  activeTab.value = 'logs'
  resetPagination(true)
  void router.replace({ query: { ...route.query, jobId, tab: 'logs' } })
}

function clearFilterKey(key: 'purpose' | 'model' | 'dreamRunId' | 'jobId' | 'entryShortId') {
  if (key === 'purpose') purposeFilter.value = null
  if (key === 'model') modelFilter.value = null
  if (key === 'dreamRunId') dreamRunIdFilter.value = null
  if (key === 'jobId') jobIdFilter.value = null
  if (key === 'entryShortId') entryShortIdFilter.value = null
  resetPagination(true)
  if (key === 'dreamRunId' || key === 'jobId' || key === 'entryShortId' || key === 'purpose') {
    const nextQuery = { ...route.query }
    delete nextQuery[key]
    void router.replace({ query: nextQuery })
  }
}

const activeFilterChips = computed(() => {
  const chips: {
    key: 'purpose' | 'model' | 'dreamRunId' | 'jobId' | 'entryShortId'
    label: string
  }[] = []
  if (purposeFilter.value) {
    chips.push({
      key: 'purpose',
      label: `用途：${modelCallPurposeLabels[purposeFilter.value] ?? purposeFilter.value}`,
    })
  }
  if (modelFilter.value) {
    chips.push({ key: 'model', label: `模型：${modelFilter.value}` })
  }
  if (dreamRunIdFilter.value) {
    chips.push({ key: 'dreamRunId', label: `整理批次：${dreamRunIdFilter.value}` })
  }
  if (jobIdFilter.value) {
    chips.push({ key: 'jobId', label: `后台任务：${jobIdFilter.value}` })
  }
  if (entryShortIdFilter.value) {
    chips.push({ key: 'entryShortId', label: `记忆：${entryShortIdFilter.value}` })
  }
  return chips
})

function clearAllActiveFilters() {
  purposeFilter.value = null
  modelFilter.value = null
  dreamRunIdFilter.value = null
  jobIdFilter.value = null
  entryShortIdFilter.value = null
  quickPill.value = 'all'
  searchInput.value = ''
  debouncedSearch.value = ''
  resetPagination(true)
  const nextQuery = { ...route.query }
  delete nextQuery.dreamRunId
  delete nextQuery.jobId
  delete nextQuery.entryShortId
  delete nextQuery.purpose
  delete nextQuery.status
  void router.replace({ query: nextQuery })
}

// ===== 传统页码分页操作 =====
const paginationItems = computed(() => {
  const totalPages = logsData.value?.totalPages ?? 1
  return buildPaginationItems(page.value, totalPages)
})

function scrollLogsToTop() {
  void nextTick(() => {
    if (logsSectionRef.value) {
      logsSectionRef.value.scrollIntoView({ behavior: 'instant', block: 'start' })
    } else if (scrollHostRef.value) {
      scrollHostRef.value.scrollTop = 0
    }
  })
}

function goToPage(nextPage: number) {
  const maxPage = logsData.value?.totalPages ?? 1
  const clamped = Math.min(maxPage, Math.max(1, nextPage))
  if (clamped === page.value) return
  page.value = clamped
  collapseAllRows()
  scrollLogsToTop()
}

function changePageSize(nextSize: number) {
  if (pageSize.value === nextSize) return
  pageSize.value = nextSize
  page.value = 1
  collapseAllRows()
  scrollLogsToTop()
}

// ===== 行内手风琴展开与详情按需拉取 =====
async function ensureRowDetail(id: string) {
  if (detailCache[id] || detailLoading[id]) return
  detailLoading[id] = true
  delete detailErrors[id]
  try {
    detailCache[id] = await api.modelUsageLogDetail(id)
  } catch (err) {
    detailErrors[id] = err instanceof ApiError ? err.message : '读取调用详情失败'
  } finally {
    detailLoading[id] = false
  }
}

function toggleRowExpand(item: ModelCallLogItem) {
  const next = new Set(expandedRowIds.value)
  if (next.has(item.id)) {
    next.delete(item.id)
    expandedRowIds.value = next
    return
  }
  next.add(item.id)
  expandedRowIds.value = next
  void ensureRowDetail(item.id)
}

function togglePreviewOpen(id: string) {
  const next = new Set(openPreviews.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  openPreviews.value = next
}

async function copyRequestId(requestId: string) {
  try {
    await navigator.clipboard.writeText(requestId)
    toast.add({ title: `已复制 Request ID：${requestId}`, color: 'success' })
  } catch {
    toast.add({ title: '复制失败，请手动选中复制', color: 'error' })
  }
}

function statusBadgeLabel(item: ModelCallLogItem): string {
  const base =
    item.status === 'ok'
      ? modelCallStatusLabels.ok
      : item.status === 'cancelled'
        ? modelCallStatusLabels.cancelled
        : item.errorCategory
          ? modelErrorCategoryLabels[item.errorCategory]
          : modelCallStatusLabels.error
  return item.attemptCount > 1 ? `${base} ×${item.attemptCount}` : base
}

function formatBreakdownCost(stat: {
  estimatedCostMicros: number | null
  costCurrency: ModelCostCurrency | null
  estimatedCosts?: readonly { currency: string; amountMicros: number }[] | undefined
}): string {
  if (stat.estimatedCosts && stat.estimatedCosts.length > 0) {
    return formatEstimatedCostTotals(stat.estimatedCosts) ?? '—'
  }
  return formatCostMicros(stat.estimatedCostMicros, stat.costCurrency)
}

function purposeShareText(totalTokens: number): string {
  const grandTotal = summary.value?.totalTokens ?? 0
  if (grandTotal <= 0) return '—'
  return formatPercent(totalTokens / grandTotal, 0)
}

// ===== 单价与保留设置表单状态（基于已保存快照精确比对脏态） =====
interface PricingDraftRow extends PricingDraftRowInput {
  key: string
}

let draftRowCounter = 0
function nextRowKey(): string {
  draftRowCounter += 1
  return `pr-${draftRowCounter}`
}

const savedConfigSnapshot = ref<ModelUsageConfigSnapshot | null>(null)
const retentionDaysDraft = ref<ModelUsageRetentionDays>(30)
const capturePreviewDraft = ref(false)
const previewHoursDraft = ref<number | null>(24)
const pricingDraft = ref<PricingDraftRow[]>([])
const savingConfig = ref(false)

function toDraftRow(rule: ModelPricingRule): PricingDraftRow {
  return {
    key: nextRowKey(),
    model: rule.model,
    modelKind: rule.modelKind,
    currency: rule.currency,
    inputPerMillion: String(rule.inputPerMillion),
    cachedInputPerMillion:
      rule.cachedInputPerMillion === null || rule.cachedInputPerMillion === undefined
        ? ''
        : String(rule.cachedInputPerMillion),
    outputPerMillion: rule.outputPerMillion === undefined ? '0' : String(rule.outputPerMillion),
  }
}

const configChanges = computed(() =>
  savedConfigSnapshot.value
    ? collectModelUsageConfigChanges(
        {
          retentionDays: retentionDaysDraft.value,
          capturePreview: capturePreviewDraft.value,
          previewHours: previewHoursDraft.value,
          pricing: pricingDraft.value,
        },
        savedConfigSnapshot.value,
      )
    : [],
)

const configDirty = computed(() => configChanges.value.length > 0)

const previewPolicyDirty = computed(() => {
  const snap = savedConfigSnapshot.value
  if (!snap) return false
  return (
    capturePreviewDraft.value !== snap.capturePreview ||
    (capturePreviewDraft.value && previewHoursDraft.value !== snap.previewHours)
  )
})

const pricingValidation = computed(() => validatePricingDraft(pricingDraft.value))
const configValidationProblem = computed(() =>
  configDirty.value ? pricingValidation.value.error : null,
)

watch(
  configDirty,
  (val) => {
    dirtyModel.value = val
  },
  { immediate: true },
)

function syncConfigFromServer(cfg: ModelUsageConfigResponse, explicitPreviewHours?: number | null) {
  const prevSnap = savedConfigSnapshot.value
  const resolvedHours =
    explicitPreviewHours !== undefined
      ? explicitPreviewHours
      : !cfg.capturePreview
        ? 24
        : cfg.previewExpiresAt === null
          ? null
          : prevSnap?.capturePreview && prevSnap.previewExpiresAt === cfg.previewExpiresAt
            ? prevSnap.previewHours
            : 24
  const nextSnap = createModelUsageConfigSnapshot(cfg, resolvedHours)
  savedConfigSnapshot.value = nextSnap
  retentionDaysDraft.value = nextSnap.retentionDays
  capturePreviewDraft.value = nextSnap.capturePreview
  previewHoursDraft.value = nextSnap.previewHours
  pricingDraft.value = nextSnap.pricing.map(toDraftRow)
}

watch(
  () => configQuery.data.value,
  (cfg) => {
    if (!cfg) return
    if (savedConfigSnapshot.value && configDirty.value) return
    syncConfigFromServer(cfg)
  },
  { immediate: true },
)

function discardConfig() {
  const snap = savedConfigSnapshot.value
  if (snap) {
    retentionDaysDraft.value = snap.retentionDays
    capturePreviewDraft.value = snap.capturePreview
    previewHoursDraft.value = snap.previewHours
    pricingDraft.value = snap.pricing.map(toDraftRow)
    return
  }
  const cfg = configQuery.data.value
  if (cfg) syncConfigFromServer(cfg)
}

function togglePreviewCapture() {
  capturePreviewDraft.value = !capturePreviewDraft.value
}

function addPricingRow() {
  pricingDraft.value.push({
    key: nextRowKey(),
    model: '',
    modelKind: 'chat_llm',
    currency: 'USD',
    inputPerMillion: '0',
    cachedInputPerMillion: '0',
    outputPerMillion: '0',
  })
}

function removePricingRow(idx: number) {
  pricingDraft.value.splice(idx, 1)
}

function collectKnownModels(): { model: string; modelKind: ModelKind }[] {
  const seen = new Set<string>()
  const result: { model: string; modelKind: ModelKind }[] = []
  const add = (model: string | null | undefined, modelKind: ModelKind) => {
    const clean = model?.trim()
    if (!clean) return
    const key = `${modelKind}:${clean.toLowerCase()}`
    if (seen.has(key)) return
    seen.add(key)
    result.push({ model: clean, modelKind })
  }

  const ms = modelsSettingsQuery.data.value
  for (const provider of ms?.providers ?? []) {
    for (const item of provider.models) {
      add(item.model, item.kind)
    }
  }
  add(ms?.chatLlm?.model, 'chat_llm')
  add(ms?.embedding?.model, 'embedding')

  for (const item of overview.value?.byModel ?? []) {
    add(item.model, item.modelKind)
  }
  return result
}

function fillReferencePresets() {
  const existingKeys = new Set(
    pricingDraft.value.map((r) => `${r.modelKind}:${r.model.trim().toLowerCase()}`),
  )
  let updated = 0

  // 1. 先为现有草稿行按模型名填入匹配的参考价
  for (const row of pricingDraft.value) {
    const matched = findMatchingPricingPreset(row.model, row.modelKind)
    if (!matched) continue
    const nextCurrency = matched.rule.currency
    const nextInput = String(matched.rule.inputPerMillion)
    const nextCached =
      matched.rule.cachedInputPerMillion === null ||
      matched.rule.cachedInputPerMillion === undefined
        ? ''
        : String(matched.rule.cachedInputPerMillion)
    const nextOutput = String(matched.rule.outputPerMillion ?? 0)
    if (
      row.currency !== nextCurrency ||
      String(row.inputPerMillion) !== nextInput ||
      String(row.cachedInputPerMillion) !== nextCached ||
      String(row.outputPerMillion) !== nextOutput
    ) {
      row.currency = nextCurrency
      row.inputPerMillion = nextInput
      row.cachedInputPerMillion = nextCached
      row.outputPerMillion = nextOutput
      updated += 1
    }
  }

  // 2. 再检查已配置/已调用但未在表中的模型，命中参考价的自动补入
  for (const known of collectKnownModels()) {
    const key = `${known.modelKind}:${known.model.toLowerCase()}`
    if (existingKeys.has(key)) continue
    const matched = findMatchingPricingPreset(known.model, known.modelKind)
    if (!matched) continue
    pricingDraft.value.push(
      toDraftRow({
        ...matched.rule,
        model: known.model,
      }),
    )
    existingKeys.add(key)
    updated += 1
  }

  // 3. 若表仍为空，则填入常用对话与嵌入参考价模板供直接编辑
  if (pricingDraft.value.length === 0) {
    const defaults = MODEL_PRICING_PRESETS.filter((p) =>
      ['deepseek-chat', 'gpt-4o-mini', 'text-embedding-3-small'].includes(p.rule.model),
    )
    pricingDraft.value = defaults.map((p) => toDraftRow(p.rule))
    updated = pricingDraft.value.length
  }

  toast.add({
    title:
      updated > 0
        ? `已按参考价（${PRICING_PRESET_REFERENCE_DATE}）更新 ${updated} 项，保存后生效`
        : '当前表中未命中新的内置参考价，请直接填写实际单价',
    color: 'neutral',
  })
}

function setAllLocalFree() {
  if (pricingDraft.value.length === 0) {
    const known = collectKnownModels()
    if (known.length > 0) {
      pricingDraft.value = known.map((k) => toDraftRow(createFreePricingRule(k.model, k.modelKind)))
    } else {
      pricingDraft.value = [toDraftRow(createFreePricingRule('local-model', 'chat_llm'))]
    }
  } else {
    for (const row of pricingDraft.value) {
      row.inputPerMillion = '0'
      row.cachedInputPerMillion = row.modelKind === 'chat_llm' ? '0' : ''
      row.outputPerMillion = '0'
    }
  }
  toast.add({ title: '已将单价设为本地免费（0），点击保存生效', color: 'neutral' })
}

async function saveConfig() {
  if (savingConfig.value || !configDirty.value) return
  const { rules: normalizedRules, error } = validatePricingDraft(pricingDraft.value)
  if (error) {
    toast.add({ title: error, color: 'error' })
    return
  }

  const snap = savedConfigSnapshot.value
  const shouldSendPreviewHours =
    capturePreviewDraft.value &&
    (!snap || !snap.capturePreview || previewHoursDraft.value !== snap.previewHours)

  savingConfig.value = true
  try {
    const saved = await api.saveModelUsageConfig({
      retentionDays: retentionDaysDraft.value,
      capturePreview: capturePreviewDraft.value,
      ...(shouldSendPreviewHours ? { previewHours: previewHoursDraft.value } : {}),
      pricing: normalizedRules,
    })
    const savedPreviewHours = saved.capturePreview
      ? saved.previewExpiresAt === null
        ? null
        : previewHoursDraft.value
      : 24
    syncConfigFromServer(saved, savedPreviewHours)
    queryClient.setQueryData(['model-usage-config'], saved)
    toast.add({ title: '统计与单价设置已保存', color: 'success' })
  } catch (err) {
    toast.add({
      title: err instanceof ApiError ? err.message : '保存统计设置失败',
      color: 'error',
    })
  } finally {
    savingConfig.value = false
  }
}

// ===== 清空日志二次确认 =====
const purgeOpen = ref(false)
const purging = ref(false)
const purgeError = ref<string | null>(null)

async function confirmPurgeLogs() {
  purging.value = true
  purgeError.value = null
  try {
    const res = await api.purgeModelUsage({})
    purgeOpen.value = false
    toast.add({
      title: `已清空 ${formatInteger(res.deletedLogs)} 条调用明细与 ${formatInteger(res.deletedDaily)} 条日汇总`,
      color: 'success',
    })
    await refreshAll()
  } catch (err) {
    purgeError.value = err instanceof ApiError ? err.message : '清空调用日志失败'
  } finally {
    purging.value = false
  }
}
</script>

<template>
  <div class="usage-pane">
    <!-- 页头（窄屏随正文滚动，仅保留下方子标签吸顶） -->
    <header class="usage-head">
      <div class="head-main">
        <div class="head-identity">
          <h1>调用与用量</h1>
          <p class="head-sub tabular-nums">{{ subtitleText }}</p>
        </div>

        <div class="head-controls">
          <SegmentedChoice
            v-model="rangeModel"
            :items="RANGE_CHOICE_ITEMS"
            label="统计时间范围"
            compact
          />

          <SegmentedChoice
            v-model="kindModel"
            :items="KIND_CHOICE_ITEMS"
            label="模型类别筛选"
            compact
          />

          <UButton
            type="button"
            size="sm"
            color="neutral"
            variant="outline"
            :icon="icons.refresh"
            :loading="refreshing"
            class="shrink-0 whitespace-nowrap"
            @click="refreshAll"
          >
            刷新
          </UButton>
        </div>
      </div>
    </header>

    <!-- 三子视图切换栏（全设备吸顶） -->
    <div class="subtabs-bar">
      <nav class="subtabs" role="tablist" aria-label="调用与用量视图">
        <button
          :id="subtabId('overview')"
          :ref="(el) => setSubtabRef('overview', el)"
          type="button"
          role="tab"
          class="subtab"
          :class="{ 'is-active': activeTab === 'overview' }"
          :aria-selected="activeTab === 'overview'"
          :aria-controls="subpanelId('overview')"
          :tabindex="activeTab === 'overview' ? 0 : -1"
          @click="activeTab = 'overview'"
          @keydown="onSubtabKeydown($event, 'overview')"
        >
          <span>用量总览</span>
        </button>
        <button
          :id="subtabId('logs')"
          :ref="(el) => setSubtabRef('logs', el)"
          type="button"
          role="tab"
          class="subtab"
          :class="{ 'is-active': activeTab === 'logs' }"
          :aria-selected="activeTab === 'logs'"
          :aria-controls="subpanelId('logs')"
          :tabindex="activeTab === 'logs' ? 0 : -1"
          @click="activeTab = 'logs'"
          @keydown="onSubtabKeydown($event, 'logs')"
        >
          <span>调用日志</span>
          <span v-if="logsTabBadge !== null" class="subtab-count tabular-nums">
            {{ logsTabBadge }}
          </span>
        </button>
        <button
          :id="subtabId('settings')"
          :ref="(el) => setSubtabRef('settings', el)"
          type="button"
          role="tab"
          class="subtab"
          :class="{ 'is-active': activeTab === 'settings' }"
          :aria-selected="activeTab === 'settings'"
          :aria-controls="subpanelId('settings')"
          :tabindex="activeTab === 'settings' ? 0 : -1"
          @click="activeTab = 'settings'"
          @keydown="onSubtabKeydown($event, 'settings')"
        >
          <span>单价与保留设置</span>
          <span
            v-if="configDirty"
            class="subtab-unsaved tabular-nums"
            :title="`${configChanges.length} 项未保存改动`"
            :aria-label="`${configChanges.length} 项未保存`"
          >
            <span class="subtab-unsaved-dot" aria-hidden="true" />
            <span>{{ configChanges.length }}</span>
          </span>
        </button>
      </nav>
    </div>

    <!-- 正文滚动纸面 -->
    <div ref="scrollHostRef" class="usage-scroll">
      <div ref="usageCanvasRef" class="usage-canvas">
        <!-- ==================== 用量总览 ==================== -->
        <section
          v-if="activeTab === 'overview'"
          :id="subpanelId('overview')"
          class="tab-panel"
          role="tabpanel"
          :aria-labelledby="subtabId('overview')"
        >
          <ReadFailureNote
            v-if="overviewQuery.isError.value"
            :query="overviewQuery"
            fallback="读取调用用量总览失败"
          />

          <template v-else>
            <!-- 4 张 1px 墨线 KPI 卡片 -->
            <div class="kpi-grid tabular-nums">
              <article class="kpi-card">
                <div class="kpi-label">
                  <span>调用次数</span>
                  <span class="kpi-meta-note">
                    {{ kindFilter === 'all' ? '全部模型' : modelKindLabels[kindFilter] }}
                  </span>
                </div>
                <div class="kpi-val">
                  {{ summary ? formatInteger(summary.totalCalls) : '—' }}
                </div>
                <div class="kpi-sub">
                  <template v-if="summary && summary.totalCalls > 0">
                    成功率
                    <strong class="tone-ok">{{ formatPercent(summary.successRate) }}</strong>
                    ·
                    <button
                      v-if="summary.errorCalls > 0"
                      type="button"
                      class="inline-err-link"
                      @click="jumpToErrorLogs"
                    >
                      失败 {{ formatInteger(summary.errorCalls) }} 次
                    </button>
                    <span v-else>失败 0 次</span>
                  </template>
                  <span v-else>当前时间范围暂无调用</span>
                </div>
              </article>

              <article class="kpi-card">
                <div class="kpi-label">
                  <span>累计 token</span>
                  <span
                    v-if="usageCoverageRate !== null"
                    :class="usageCoverageRate < 1 ? 'tone-warn' : 'tone-ok'"
                  >
                    覆盖 {{ formatPercent(usageCoverageRate) }}
                  </span>
                </div>
                <div class="kpi-val">
                  {{ summary ? formatCompactTokens(summary.totalTokens) : '—' }}
                </div>
                <div class="kpi-sub">
                  <template v-if="summary && summary.totalTokens > 0">
                    输入 {{ formatCompactTokens(summary.promptTokens)
                    }}<template
                      v-if="summary.cacheHitRate !== null && summary.cachedPromptTokens > 0"
                      >（缓存 {{ formatPercent(summary.cacheHitRate, 0) }}）</template
                    >
                    · 输出 {{ formatCompactTokens(summary.completionTokens) }}
                    <template v-if="summary.reasoningTokens > 0">
                      · 推理 {{ formatCompactTokens(summary.reasoningTokens) }}
                    </template>
                  </template>
                  <span v-else>尚无已上报的 token 统计</span>
                </div>
              </article>

              <article class="kpi-card">
                <div class="kpi-label">
                  <span>{{
                    overview?.source === 'daily' ? '平均响应耗时' : '响应耗时（P95）'
                  }}</span>
                  <span class="kpi-meta-note">
                    {{ overview?.source === 'daily' ? '日汇总统计' : '明细统计' }}
                  </span>
                </div>
                <div class="kpi-val">
                  {{
                    summary
                      ? formatDurationMs(
                          overview?.source === 'daily'
                            ? summary.avgDurationMs
                            : (summary.p95DurationMs ?? summary.avgDurationMs),
                        )
                      : '—'
                  }}
                </div>
                <div class="kpi-sub">
                  <template v-if="overview?.source === 'daily'">
                    当前周期读取日汇总表，仅统计平均耗时
                  </template>
                  <template v-else-if="summary && summary.totalCalls > 0">
                    均值 {{ formatDurationMs(summary.avgDurationMs) }} · 流式首字
                    {{ formatDurationMs(summary.avgTtftMs) }}
                  </template>
                  <span v-else>尚无耗时样本</span>
                </div>
              </article>

              <article class="kpi-card">
                <div class="kpi-label">
                  <span>估算费用</span>
                  <span class="kpi-meta-note">本地单价</span>
                </div>
                <div class="kpi-val" :class="{ 'is-muted-val': totalCostText === '未配置单价' }">
                  {{ totalCostText }}
                </div>
                <div class="kpi-sub kpi-sub-cost">
                  <span v-if="summary && totalPricedCalls > 0">
                    已计费 {{ formatInteger(totalPricedCalls) }} /
                    {{ formatInteger(summary.totalCalls) }} 次 · 按调用时点快照
                  </span>
                  <span v-else>配置本地单价后自动估算新调用费用</span>
                  <button
                    type="button"
                    class="kpi-action-link text-primary"
                    @click="activeTab = 'settings'"
                  >
                    管理单价
                  </button>
                </div>
              </article>
            </div>

            <!-- 全宽消耗趋势图（纯手写 SVG，按容器实宽动态绘制，支持触屏与键盘点选） -->
            <div class="card-box">
              <div class="card-head">
                <div class="card-head-title-wrap">
                  <span>{{ chartHeadingText }}</span>
                  <span v-if="activeBar" class="chart-hover-readout tabular-nums">
                    {{ activeBar.tooltipLabel }}：
                    <template v-if="chartMetric === 'tokens'">
                      输入 {{ formatInteger(activeBar.bucket.promptTokens) }} · 输出
                      {{ formatInteger(activeBar.bucket.completionTokens) }} token
                    </template>
                    <template v-else-if="chartMetric === 'calls'">
                      {{ formatInteger(activeBar.bucket.totalCalls) }} 次调用
                    </template>
                    <template v-else>
                      {{
                        formatCostMicros(bucketCostMicros(activeBar.bucket), primaryChartCurrency)
                      }}
                    </template>
                    <template v-if="activeBar.bucket.errorCalls > 0">
                      · <strong class="tone-err">失败 {{ activeBar.bucket.errorCalls }} 次</strong>
                    </template>
                  </span>
                </div>

                <SegmentedChoice
                  v-model="chartMetric"
                  :items="METRIC_CHOICE_ITEMS"
                  label="趋势指标切换"
                  compact
                />
              </div>

              <div class="chart-body">
                <div ref="chartStageRef" class="chart-stage">
                  <div v-if="timeseriesQuery.isPending.value" class="empty-cell">
                    正在加载趋势数据…
                  </div>
                  <div v-else-if="!chartHasData" class="empty-cell">
                    当前时间范围与筛选条件下暂无消耗数据。
                  </div>
                  <svg
                    v-else
                    class="trend-svg tabular-nums"
                    :viewBox="`0 0 ${svgW} ${svgH}`"
                    :style="{ height: `${svgH}px` }"
                    role="img"
                    aria-label="模型调用消耗趋势图"
                    @mouseleave="hoveredBucketIdx = null"
                  >
                    <!-- 网格横线与纵轴刻度 -->
                    <g v-for="tick in chartYAxisTicks" :key="tick.ratio">
                      <line
                        :x1="padL"
                        :y1="tick.y"
                        :x2="svgW - padR"
                        :y2="tick.y"
                        class="svg-grid-line"
                      />
                      <text :x="padL - 8" :y="tick.y + 4" text-anchor="end" class="svg-axis-label">
                        {{ tick.label }}
                      </text>
                    </g>

                    <!-- 柱形与交互热区（支持悬停、点选与键盘聚焦查看读数） -->
                    <g
                      v-for="bar in chartBars"
                      :key="bar.bucket.bucketStart"
                      class="svg-bar-group"
                      :class="{
                        'is-hovered': hoveredBucketIdx === bar.idx || selectedBucketIdx === bar.idx,
                        'is-selected': selectedBucketIdx === bar.idx,
                      }"
                      tabindex="0"
                      role="button"
                      :aria-label="bar.ariaSummary"
                      :aria-pressed="selectedBucketIdx === bar.idx"
                      @mouseenter="hoveredBucketIdx = bar.idx"
                      @focus="selectedBucketIdx = bar.idx"
                      @click="toggleSelectedBucket(bar.idx)"
                      @keydown.enter.prevent="toggleSelectedBucket(bar.idx)"
                      @keydown.space.prevent="toggleSelectedBucket(bar.idx)"
                    >
                      <rect
                        :x="padL + bar.step * bar.idx"
                        :y="PAD_T"
                        :width="bar.step"
                        :height="plotH"
                        class="svg-hit-zone"
                      />

                      <template v-if="chartMetric === 'tokens'">
                        <rect
                          v-if="bar.inputH > 0"
                          :x="bar.x"
                          :y="PAD_T + plotH - bar.inputH"
                          :width="bar.barW"
                          :height="bar.inputH"
                          class="svg-bar-input"
                        >
                          <title>
                            {{ bar.tooltipLabel }}：输入
                            {{ formatInteger(bar.bucket.promptTokens) }} / 输出
                            {{ formatInteger(bar.bucket.completionTokens) }} token
                          </title>
                        </rect>
                        <rect
                          v-if="bar.outputH > 0"
                          :x="bar.x"
                          :y="bar.topY"
                          :width="bar.barW"
                          :height="bar.outputH"
                          class="svg-bar-output"
                        >
                          <title>
                            {{ bar.tooltipLabel }}：输入
                            {{ formatInteger(bar.bucket.promptTokens) }} / 输出
                            {{ formatInteger(bar.bucket.completionTokens) }} token
                          </title>
                        </rect>
                      </template>
                      <rect
                        v-else-if="bar.singleH > 0"
                        :x="bar.x"
                        :y="bar.topY"
                        :width="bar.barW"
                        :height="bar.singleH"
                        class="svg-bar-output"
                      >
                        <title>
                          {{ bar.tooltipLabel }}：{{
                            chartMetric === 'calls'
                              ? `${formatInteger(bar.bucket.totalCalls)} 次`
                              : formatCostMicros(bucketCostMicros(bar.bucket), primaryChartCurrency)
                          }}
                        </title>
                      </rect>

                      <!-- 失败时段砖红微点 -->
                      <rect
                        v-if="bar.bucket.errorCalls > 0"
                        :x="bar.cx - 4"
                        :y="Math.max(4, bar.topY - 9)"
                        width="8"
                        height="4"
                        class="svg-err-mark"
                      >
                        <title>{{ bar.tooltipLabel }}：失败 {{ bar.bucket.errorCalls }} 次</title>
                      </rect>

                      <text
                        v-if="bar.showLabel"
                        :x="bar.cx"
                        :y="svgH - 8"
                        text-anchor="middle"
                        class="svg-axis-label"
                      >
                        {{ bar.axisLabel }}
                      </text>
                    </g>
                  </svg>
                </div>
              </div>
            </div>

            <!-- 底部双栏拆解表（手机端自动切换无横滚双行摘要列表） -->
            <div class="two-col">
              <div class="card-box">
                <div class="card-head">
                  <span>按记忆用途拆解</span>
                  <span class="card-head-hint">点击任意行前往日志筛选</span>
                </div>
                <div class="table-scroll is-borderless breakdown-table-wrap">
                  <table class="ledger-table is-compact">
                    <thead>
                      <tr>
                        <th>用途</th>
                        <th>次数</th>
                        <th>token</th>
                        <th>占比</th>
                        <th>均耗</th>
                        <th>费用</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-if="!overview?.byPurpose.length">
                        <td colspan="6" class="empty-cell">暂无按用途拆解数据</td>
                      </tr>
                      <tr
                        v-for="row in overview?.byPurpose ?? []"
                        :key="row.purpose"
                        class="clickable-row"
                        role="button"
                        tabindex="0"
                        :aria-label="`按用途筛选调用日志：${modelCallPurposeLabels[row.purpose] ?? row.purpose}`"
                        @click="jumpToPurposeLogs(row.purpose)"
                        @keydown.enter.prevent="jumpToPurposeLogs(row.purpose)"
                        @keydown.space.prevent="jumpToPurposeLogs(row.purpose)"
                      >
                        <td>
                          {{ modelCallPurposeLabels[row.purpose] ?? row.purpose }}
                        </td>
                        <td class="tabular-nums">
                          {{ formatInteger(row.totalCalls) }}
                          <span v-if="row.errorCalls > 0" class="tone-err">
                            ({{ row.errorCalls }} 错)
                          </span>
                        </td>
                        <td class="tabular-nums">{{ formatCompactTokens(row.totalTokens) }}</td>
                        <td class="tabular-nums">{{ purposeShareText(row.totalTokens) }}</td>
                        <td class="tabular-nums">{{ formatDurationMs(row.avgDurationMs) }}</td>
                        <td class="tabular-nums">{{ formatBreakdownCost(row) }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div class="breakdown-mobile-list">
                  <div v-if="!overview?.byPurpose.length" class="empty-cell">
                    暂无按用途拆解数据
                  </div>
                  <button
                    v-for="row in overview?.byPurpose ?? []"
                    :key="`m-p:${row.purpose}`"
                    type="button"
                    class="breakdown-mobile-row tabular-nums"
                    @click="jumpToPurposeLogs(row.purpose)"
                  >
                    <span class="bm-top">
                      <strong class="bm-title">
                        {{ modelCallPurposeLabels[row.purpose] ?? row.purpose }}
                      </strong>
                      <span class="bm-cost">{{ formatBreakdownCost(row) }}</span>
                    </span>
                    <span class="bm-sub">
                      <span>
                        {{ formatInteger(row.totalCalls) }} 次
                        <span v-if="row.errorCalls > 0" class="tone-err">
                          ({{ row.errorCalls }} 错)
                        </span>
                      </span>
                      <span>
                        {{ formatCompactTokens(row.totalTokens) }} token（{{
                          purposeShareText(row.totalTokens)
                        }}）
                      </span>
                      <span>均耗 {{ formatDurationMs(row.avgDurationMs) }}</span>
                    </span>
                  </button>
                </div>
              </div>

              <div class="card-box">
                <div class="card-head">
                  <span>按模型与路由拆解</span>
                  <span class="card-head-hint">点击任意行按模型筛选</span>
                </div>
                <div class="table-scroll is-borderless breakdown-table-wrap">
                  <table class="ledger-table is-compact is-tight">
                    <thead>
                      <tr>
                        <th>模型</th>
                        <th>类别</th>
                        <th>次数</th>
                        <th>token</th>
                        <th>缓存率</th>
                        <th>均耗</th>
                        <th>费用</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-if="!overview?.byModel.length">
                        <td colspan="7" class="empty-cell">暂无按模型拆解数据</td>
                      </tr>
                      <tr
                        v-for="row in overview?.byModel ?? []"
                        :key="`${row.modelKind}:${row.model}`"
                        class="clickable-row"
                        role="button"
                        tabindex="0"
                        :aria-label="`按模型筛选调用日志：${row.model}`"
                        @click="jumpToModelLogs(row.model)"
                        @keydown.enter.prevent="jumpToModelLogs(row.model)"
                        @keydown.space.prevent="jumpToModelLogs(row.model)"
                      >
                        <td class="font-mono cell-ellipsis is-model-sm" :title="row.model">
                          {{ row.model }}
                        </td>
                        <td>{{ row.modelKind === 'chat_llm' ? '对话' : '嵌入' }}</td>
                        <td class="tabular-nums">{{ formatInteger(row.totalCalls) }}</td>
                        <td class="tabular-nums">{{ formatCompactTokens(row.totalTokens) }}</td>
                        <td class="tabular-nums">
                          {{
                            row.modelKind === 'chat_llm' && row.cacheHitRate !== null
                              ? formatPercent(row.cacheHitRate, 0)
                              : '—'
                          }}
                        </td>
                        <td class="tabular-nums">{{ formatDurationMs(row.avgDurationMs) }}</td>
                        <td class="tabular-nums">{{ formatBreakdownCost(row) }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div class="breakdown-mobile-list">
                  <div v-if="!overview?.byModel.length" class="empty-cell">暂无按模型拆解数据</div>
                  <button
                    v-for="row in overview?.byModel ?? []"
                    :key="`m-m:${row.modelKind}:${row.model}`"
                    type="button"
                    class="breakdown-mobile-row tabular-nums"
                    @click="jumpToModelLogs(row.model)"
                  >
                    <span class="bm-top">
                      <span class="bm-model-lead">
                        <strong class="bm-model font-mono" :title="row.model">{{
                          row.model
                        }}</strong>
                        <span class="status-tag">
                          {{ row.modelKind === 'chat_llm' ? '对话' : '嵌入' }}
                        </span>
                      </span>
                      <span class="bm-cost">{{ formatBreakdownCost(row) }}</span>
                    </span>
                    <span class="bm-sub">
                      <span>{{ formatInteger(row.totalCalls) }} 次</span>
                      <span>{{ formatCompactTokens(row.totalTokens) }} token</span>
                      <span v-if="row.modelKind === 'chat_llm' && row.cacheHitRate !== null">
                        缓存 {{ formatPercent(row.cacheHitRate, 0) }}
                      </span>
                      <span>均耗 {{ formatDurationMs(row.avgDurationMs) }}</span>
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </template>
        </section>

        <!-- ==================== 调用日志 ==================== -->
        <section
          v-else-if="activeTab === 'logs'"
          :id="subpanelId('logs')"
          ref="logsSectionRef"
          class="tab-panel"
          role="tabpanel"
          :aria-labelledby="subtabId('logs')"
        >
          <!-- 快捷过滤胶囊 + 关键字搜索 -->
          <div class="filter-bar">
            <div class="filter-left" role="group" aria-label="快捷状态筛选">
              <button
                type="button"
                class="pill-btn"
                :class="{ 'is-active': quickPill === 'all' }"
                :aria-pressed="quickPill === 'all'"
                @click="selectQuickPill('all')"
              >
                全部
              </button>
              <button
                type="button"
                class="pill-btn"
                :class="{ 'is-active': quickPill === 'error' }"
                :aria-pressed="quickPill === 'error'"
                @click="selectQuickPill('error')"
              >
                <span>仅失败</span>
                <span v-if="summary && summary.errorCalls > 0" class="pill-err-num tabular-nums">
                  {{ formatInteger(summary.errorCalls) }}
                </span>
              </button>
              <button
                type="button"
                class="pill-btn"
                :class="{ 'is-active': quickPill === 'slow' }"
                :aria-pressed="quickPill === 'slow'"
                @click="selectQuickPill('slow')"
              >
                慢请求 (&gt;3s)
              </button>
              <button
                type="button"
                class="pill-btn"
                :class="{ 'is-active': quickPill === 'retried' }"
                :aria-pressed="quickPill === 'retried'"
                @click="selectQuickPill('retried')"
              >
                发生重试
              </button>
              <button
                type="button"
                class="pill-btn"
                :class="{ 'is-active': quickPill === 'missing' }"
                :aria-pressed="quickPill === 'missing'"
                @click="selectQuickPill('missing')"
              >
                未上报 token
              </button>
            </div>

            <div class="filter-right">
              <div class="search-box">
                <UIcon :name="icons.search" class="search-icon" aria-hidden="true" />
                <input
                  v-model="searchInput"
                  type="text"
                  class="search-input"
                  placeholder="搜索模型、用途、短 ID 或批次…"
                  aria-label="搜索调用日志"
                />
                <UButton
                  v-if="searchInput"
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="link"
                  class="shrink-0 p-0"
                  @click="searchInput = ''"
                >
                  清空
                </UButton>
              </div>
            </div>
          </div>

          <!-- 激活筛选芯片条 -->
          <div v-if="activeFilterChips.length > 0" class="active-chips">
            <span class="chips-label">已激活筛选：</span>
            <button
              v-for="chip in activeFilterChips"
              :key="chip.key"
              type="button"
              class="status-tag is-info is-clickable"
              @click="clearFilterKey(chip.key)"
            >
              <span>{{ chip.label }}</span>
              <UIcon :name="icons.cancel" class="chip-x-icon" aria-hidden="true" />
            </button>
            <UButton
              type="button"
              size="xs"
              color="neutral"
              variant="link"
              class="p-0"
              @click="clearAllActiveFilters"
            >
              清空筛选
            </UButton>
          </div>

          <ReadFailureNote
            v-if="logsQuery.isError.value"
            :query="logsQuery"
            fallback="读取调用日志列表失败"
          />

          <template v-else>
            <!-- 移动端与窄容器：全宽紧凑日志卡片列表 + 卡内 100% 宽度手风琴展开 -->
            <div
              v-if="useCompactLogCards"
              class="log-card-list"
              role="list"
              aria-label="调用日志列表"
            >
              <div v-if="logsQuery.isPending.value" class="empty-cell">正在加载调用日志…</div>
              <div v-else-if="!logsData?.items.length" class="empty-cell">
                当前筛选条件下暂无调用记录。
              </div>

              <article
                v-for="item in logsData?.items ?? []"
                :key="item.id"
                class="log-card"
                :class="{ 'is-open': expandedRowIds.has(item.id) }"
                role="listitem"
              >
                <div class="log-card-head" :class="{ 'has-refs': item.entryShortIds.length > 0 }">
                  <div
                    class="log-card-toggle"
                    role="button"
                    tabindex="0"
                    :aria-expanded="expandedRowIds.has(item.id)"
                    @click="toggleRowExpand(item)"
                    @keydown.enter.self.prevent="toggleRowExpand(item)"
                    @keydown.space.self.prevent="toggleRowExpand(item)"
                  >
                    <div class="log-card-r1">
                      <span class="log-card-r1-lead">
                        <span
                          class="status-tag tabular-nums"
                          :class="{
                            'is-ok': item.status === 'ok',
                            'is-err': item.status === 'error',
                            'is-muted': item.status === 'cancelled',
                          }"
                        >
                          {{ statusBadgeLabel(item) }}
                        </span>
                        <span
                          class="log-card-purpose"
                          :title="formatModelCallPurpose(item.purpose, item.subStage)"
                        >
                          <span>{{ modelCallPurposeLabels[item.purpose] ?? item.purpose }}</span>
                          <span v-if="item.subStage" class="stage-suffix">
                            · {{ modelCallSubStageLabels[item.subStage] ?? item.subStage }}
                          </span>
                        </span>
                      </span>

                      <span class="log-card-r1-tail">
                        <time
                          class="log-card-time tabular-nums"
                          :datetime="item.createdAt"
                          :title="formatTime(item.createdAt)"
                        >
                          {{ formatLogShortTime(item.createdAt) }}
                        </time>
                        <UIcon
                          :name="
                            expandedRowIds.has(item.id) ? icons.chevronDown : icons.chevronRight
                          "
                          class="row-chevron-icon"
                          aria-hidden="true"
                        />
                      </span>
                    </div>

                    <div class="log-card-r2">
                      <span class="log-card-model font-mono" :title="item.requestedModel">
                        {{ item.requestedModel }}
                      </span>
                      <span class="log-card-metrics tabular-nums">
                        <span>{{ formatDurationMs(item.durationMs) }}</span>
                        <template
                          v-if="
                            formatCostMicros(item.estimatedCostMicros, item.costCurrency) !== '—'
                          "
                        >
                          <span class="metric-dot" aria-hidden="true">·</span>
                          <span>{{
                            formatCostMicros(item.estimatedCostMicros, item.costCurrency)
                          }}</span>
                        </template>
                      </span>
                    </div>

                    <div class="log-card-r3 tabular-nums">
                      <span class="log-card-tokens">
                        <span v-if="item.usageStatus === 'missing'" class="tone-warn">
                          未上报 token
                        </span>
                        <template v-else>
                          <span>
                            入
                            {{ item.promptTokens !== null ? formatInteger(item.promptTokens) : '—'
                            }}<span
                              v-if="item.cachedPromptTokens && item.cachedPromptTokens > 0"
                              class="tone-ok"
                            >
                              (缓 {{ formatInteger(item.cachedPromptTokens) }})
                            </span>
                          </span>
                          <span class="metric-dot" aria-hidden="true">/</span>
                          <span>
                            出
                            {{
                              item.completionTokens !== null
                                ? formatInteger(item.completionTokens)
                                : '—'
                            }}<span
                              v-if="item.reasoningTokens && item.reasoningTokens > 0"
                              class="tone-info"
                            >
                              +推 {{ formatInteger(item.reasoningTokens) }}
                            </span>
                          </span>
                        </template>
                      </span>
                    </div>
                  </div>

                  <div v-if="item.entryShortIds.length > 0" class="log-card-refs-bar">
                    <span class="log-card-refs-label">关联记忆</span>
                    <span class="log-card-refs font-mono tabular-nums">
                      <RouterLink
                        :to="entryRoute(item.entryShortIds[0]!)"
                        class="status-tag is-info is-clickable"
                      >
                        {{ item.entryShortIds[0] }}
                      </RouterLink>
                      <span v-if="item.entryShortIds.length > 1" class="text-muted-cell">
                        +{{ item.entryShortIds.length - 1 }}
                      </span>
                    </span>
                  </div>
                </div>

                <ModelUsageLogDetailPanel
                  v-if="expandedRowIds.has(item.id)"
                  :item="item"
                  :detail="detailCache[item.id]"
                  :loading="detailLoading[item.id]"
                  :error="detailErrors[item.id]"
                  :preview-open="openPreviews.has(item.id)"
                  in-card
                  @copy-request-id="copyRequestId"
                  @filter-dream-run="filterByDreamRun"
                  @filter-job="filterByJob"
                  @toggle-preview="togglePreviewOpen(item.id)"
                />
              </article>
            </div>

            <!-- 宽桌面端：保留高密 10 列表 + 行内 sticky 全宽手风琴展开 -->
            <div v-else class="table-scroll is-log-table">
              <table class="ledger-table is-compact is-tight">
                <thead>
                  <tr>
                    <th class="col-chevron" aria-label="展开状态" />
                    <th>时间</th>
                    <th>状态</th>
                    <th>用途 / 阶段</th>
                    <th>模型</th>
                    <th>输入（缓存）</th>
                    <th>输出（推理）</th>
                    <th>耗时 / 首字</th>
                    <th>估算费用</th>
                    <th>关联</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-if="logsQuery.isPending.value">
                    <td colspan="10" class="empty-cell">正在加载调用日志…</td>
                  </tr>
                  <tr v-else-if="!logsData?.items.length">
                    <td colspan="10" class="empty-cell">当前筛选条件下暂无调用记录。</td>
                  </tr>

                  <template v-for="item in logsData?.items ?? []" :key="item.id">
                    <tr
                      class="log-row"
                      :class="{ 'is-open': expandedRowIds.has(item.id) }"
                      tabindex="0"
                      :aria-expanded="expandedRowIds.has(item.id)"
                      @click="toggleRowExpand(item)"
                      @keydown.enter.self.prevent="toggleRowExpand(item)"
                      @keydown.space.self.prevent="toggleRowExpand(item)"
                    >
                      <td class="col-chevron">
                        <UIcon
                          :name="
                            expandedRowIds.has(item.id) ? icons.chevronDown : icons.chevronRight
                          "
                          class="row-chevron-icon"
                          aria-hidden="true"
                        />
                      </td>
                      <td class="tabular-nums text-muted-cell" :title="formatTime(item.createdAt)">
                        {{ formatLogShortTime(item.createdAt) }}
                      </td>
                      <td>
                        <span
                          class="status-tag tabular-nums"
                          :class="{
                            'is-ok': item.status === 'ok',
                            'is-err': item.status === 'error',
                            'is-muted': item.status === 'cancelled',
                          }"
                        >
                          {{ statusBadgeLabel(item) }}
                        </span>
                      </td>
                      <td
                        class="cell-ellipsis is-purpose"
                        :title="formatModelCallPurpose(item.purpose, item.subStage)"
                      >
                        <span>{{ modelCallPurposeLabels[item.purpose] ?? item.purpose }}</span>
                        <span v-if="item.subStage" class="stage-suffix">
                          · {{ modelCallSubStageLabels[item.subStage] ?? item.subStage }}
                        </span>
                      </td>
                      <td class="font-mono cell-ellipsis is-model" :title="item.requestedModel">
                        <span>{{ item.requestedModel }}</span>
                      </td>
                      <td class="tabular-nums">
                        <span v-if="item.usageStatus === 'missing'" class="tone-warn">未上报</span>
                        <template v-else-if="item.promptTokens !== null">
                          {{ formatInteger(item.promptTokens) }}
                          <span
                            v-if="item.cachedPromptTokens && item.cachedPromptTokens > 0"
                            class="tone-ok"
                          >
                            ({{ formatInteger(item.cachedPromptTokens) }})
                          </span>
                        </template>
                        <span v-else class="text-muted-cell">—</span>
                      </td>
                      <td class="tabular-nums">
                        <span v-if="item.usageStatus === 'missing'" class="text-muted-cell">—</span>
                        <template v-else-if="item.completionTokens !== null">
                          {{ formatInteger(item.completionTokens) }}
                          <span
                            v-if="item.reasoningTokens && item.reasoningTokens > 0"
                            class="tone-info"
                          >
                            +{{ formatInteger(item.reasoningTokens) }}
                          </span>
                        </template>
                        <span v-else class="text-muted-cell">—</span>
                      </td>
                      <td class="tabular-nums">
                        {{ formatDurationMs(item.durationMs) }}
                        <span v-if="item.ttftMs !== null" class="text-muted-cell">
                          / {{ formatDurationMs(item.ttftMs) }}
                        </span>
                      </td>
                      <td class="tabular-nums">
                        {{ formatCostMicros(item.estimatedCostMicros, item.costCurrency) }}
                      </td>
                      <td class="font-mono">
                        <template v-if="item.entryShortIds.length > 0">
                          <RouterLink
                            :to="entryRoute(item.entryShortIds[0]!)"
                            class="mem-link text-primary"
                            @click.stop
                          >
                            {{ item.entryShortIds[0] }}
                          </RouterLink>
                          <span v-if="item.entryShortIds.length > 1" class="text-muted-cell">
                            +{{ item.entryShortIds.length - 1 }}
                          </span>
                        </template>
                        <span v-else class="text-muted-cell">—</span>
                      </td>
                    </tr>

                    <!-- 精修版行内手风琴展开面板 -->
                    <tr v-if="expandedRowIds.has(item.id)" class="detail-row">
                      <td colspan="10">
                        <ModelUsageLogDetailPanel
                          :item="item"
                          :detail="detailCache[item.id]"
                          :loading="detailLoading[item.id]"
                          :error="detailErrors[item.id]"
                          :preview-open="openPreviews.has(item.id)"
                          @copy-request-id="copyRequestId"
                          @filter-dream-run="filterByDreamRun"
                          @filter-job="filterByJob"
                          @toggle-preview="togglePreviewOpen(item.id)"
                        />
                      </td>
                    </tr>
                  </template>
                </tbody>
              </table>
            </div>

            <!-- 传统页码分页底栏（手机端简化为「上一页 · 第 X / Y 页 · 下一页」） -->
            <div v-if="logsData" class="logs-pager tabular-nums">
              <div class="pager-summary">
                <span>
                  共 {{ formatInteger(logsData.total) }} 条 · 第 {{ logsData.page }} /
                  {{ logsData.totalPages }} 页
                </span>
                <div class="page-size-group">
                  <span class="page-size-label">每页</span>
                  <SegmentedChoice
                    v-model="pageSizeModel"
                    :items="PAGE_SIZE_CHOICE_ITEMS"
                    label="每页显示条数"
                    compact
                  />
                </div>
              </div>

              <div v-if="logsData.totalPages > 1" class="pager-nav">
                <UButton
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.chevronLeft"
                  :disabled="logsData.page <= 1"
                  class="pager-nav-btn shrink-0 whitespace-nowrap"
                  @click="goToPage(logsData.page - 1)"
                >
                  上一页
                </UButton>

                <span class="pager-mobile-pos tabular-nums">
                  第 {{ logsData.page }} / {{ logsData.totalPages }} 页
                </span>

                <div class="pager-numbers">
                  <template v-for="(item, idx) in paginationItems" :key="`${item}-${idx}`">
                    <span v-if="item === 'ellipsis'" class="pager-ellipsis" aria-hidden="true">
                      …
                    </span>
                    <button
                      v-else
                      type="button"
                      class="page-num-btn"
                      :class="{ 'is-active': item === logsData.page }"
                      :aria-current="item === logsData.page ? 'page' : undefined"
                      @click="goToPage(item)"
                    >
                      {{ item }}
                    </button>
                  </template>
                </div>

                <UButton
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :trailing-icon="icons.chevronRight"
                  :disabled="logsData.page >= logsData.totalPages"
                  class="pager-nav-btn shrink-0 whitespace-nowrap"
                  @click="goToPage(logsData.page + 1)"
                >
                  下一页
                </UButton>
              </div>
            </div>
          </template>
        </section>

        <!-- ==================== 单价与保留设置 ==================== -->
        <section
          v-else
          :id="subpanelId('settings')"
          class="tab-panel"
          role="tabpanel"
          :aria-labelledby="subtabId('settings')"
        >
          <ReadFailureNote
            v-if="configQuery.isError.value"
            :query="configQuery"
            fallback="读取统计与单价设置失败"
          />

          <div v-else class="cfg-grid">
            <!-- 左栏：保留期、脱敏预览与手工清空 -->
            <div class="card-box">
              <div class="card-head">
                <span>保留期与隐私策略</span>
              </div>

              <div class="cfg-sec">
                <div class="cfg-block">
                  <div class="cfg-label">调用明细保留期（由定时清理每小时分批回收）</div>
                  <SegmentedChoice
                    v-model="retentionDaysModel"
                    :items="RETENTION_CHOICE_ITEMS"
                    label="调用明细保留期"
                    compact
                  />
                  <p class="cfg-desc">
                    日汇总表固定保留 365 天，明细超期回收后仍支持 90 天与长期趋势统计。
                  </p>
                </div>

                <div class="cfg-block cfg-divider">
                  <div class="cfg-row">
                    <div class="cfg-row-copy">
                      <div class="cfg-label">记录脱敏内容预览（仅排障临时开启）</div>
                      <p class="cfg-desc">
                        默认关闭，零正文落库；开启后仅截断保存 ≤
                        2KB，入库前自动清洗鉴权与私钥串，且绝不进入导出备份。
                      </p>
                    </div>
                    <UButton
                      type="button"
                      size="sm"
                      :color="capturePreviewDraft ? 'primary' : 'neutral'"
                      :variant="capturePreviewDraft ? 'solid' : 'outline'"
                      :icon="capturePreviewDraft ? icons.reveal : icons.hide"
                      class="shrink-0 whitespace-nowrap"
                      @click="togglePreviewCapture"
                    >
                      {{ capturePreviewDraft ? '当前：已开启' : '当前：已关闭' }}
                    </UButton>
                  </div>

                  <div v-if="capturePreviewDraft" class="preview-expire-box">
                    <div class="preview-expire-row">
                      <span>自动关闭时长：</span>
                      <SegmentedChoice
                        v-model="previewHoursModel"
                        :items="PREVIEW_HOURS_CHOICE_ITEMS"
                        label="自动关闭时长"
                        compact
                      />
                    </div>
                    <p
                      v-if="configQuery.data.value?.previewExpiresAt && !previewPolicyDirty"
                      class="preview-expire-note tabular-nums"
                    >
                      当前预计自动关闭时间：{{
                        formatTime(configQuery.data.value.previewExpiresAt)
                      }}
                    </p>
                  </div>
                </div>

                <div class="cfg-block cfg-divider">
                  <div class="cfg-row">
                    <div class="cfg-row-copy">
                      <div class="cfg-label tone-err">手工清空调用日志</div>
                      <p class="cfg-desc">立即清空已保存的全部调用明细与日汇总记录，不可恢复。</p>
                    </div>
                    <UButton
                      type="button"
                      size="sm"
                      color="error"
                      variant="outline"
                      :icon="icons.remove"
                      class="shrink-0 whitespace-nowrap"
                      @click="
                        () => {
                          purgeError = null
                          purgeOpen = true
                        }
                      "
                    >
                      清空历史日志
                    </UButton>
                  </div>
                </div>
              </div>
            </div>

            <!-- 右栏：本地模型单价表（移动端自动切换单模型卡片表单） -->
            <div class="card-box">
              <div class="card-head">
                <span>本地模型单价表（每百万 token · 纯本地估算）</span>
                <div class="cfg-head-actions">
                  <UButton
                    type="button"
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :icon="icons.sparkles"
                    class="cfg-action-btn"
                    @click="fillReferencePresets"
                  >
                    填入参考价
                  </UButton>
                  <UButton
                    type="button"
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :icon="icons.eraser"
                    class="cfg-action-btn"
                    @click="setAllLocalFree"
                  >
                    设为本地免费 (0)
                  </UButton>
                  <UButton
                    type="button"
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :icon="icons.add"
                    class="cfg-action-btn"
                    @click="addPricingRow"
                  >
                    添加模型
                  </UButton>
                </div>
              </div>

              <div class="cfg-price-body">
                <!-- 桌面与平板：7 列弹性单价表 -->
                <div class="table-scroll pricing-table-wrap">
                  <table class="ledger-table is-compact is-pricing">
                    <thead>
                      <tr>
                        <th class="col-pricing-model">模型名称</th>
                        <th>类别</th>
                        <th>币种</th>
                        <th>输入</th>
                        <th>缓存命中</th>
                        <th>输出</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-if="pricingDraft.length === 0">
                        <td colspan="7" class="empty-cell">
                          暂未配置模型单价，可点击上方「填入参考价」「设为本地免费
                          (0)」或「添加模型」。
                        </td>
                      </tr>
                      <tr v-for="(row, idx) in pricingDraft" :key="row.key">
                        <td class="col-pricing-model">
                          <input
                            v-model="row.model"
                            type="text"
                            class="cell-input is-model font-mono"
                            placeholder="如 gpt-4o-mini"
                            aria-label="模型名称"
                          />
                        </td>
                        <td>
                          <select v-model="row.modelKind" class="cell-select" aria-label="模型类别">
                            <option value="chat_llm">对话</option>
                            <option value="embedding">嵌入</option>
                          </select>
                        </td>
                        <td>
                          <select v-model="row.currency" class="cell-select" aria-label="币种">
                            <option value="USD">USD</option>
                            <option value="CNY">CNY</option>
                          </select>
                        </td>
                        <td>
                          <input
                            v-model="row.inputPerMillion"
                            type="number"
                            step="any"
                            min="0"
                            class="cell-input is-num tabular-nums"
                            aria-label="每百万输入单价"
                          />
                        </td>
                        <td>
                          <input
                            v-if="row.modelKind === 'chat_llm'"
                            v-model="row.cachedInputPerMillion"
                            type="number"
                            step="any"
                            min="0"
                            placeholder="同输入"
                            class="cell-input is-num tabular-nums"
                            aria-label="每百万缓存命中单价"
                          />
                          <span v-else class="text-muted-cell">—</span>
                        </td>
                        <td>
                          <input
                            v-if="row.modelKind === 'chat_llm'"
                            v-model="row.outputPerMillion"
                            type="number"
                            step="any"
                            min="0"
                            class="cell-input is-num tabular-nums"
                            aria-label="每百万输出单价"
                          />
                          <span v-else class="text-muted-cell">—</span>
                        </td>
                        <td>
                          <UButton
                            type="button"
                            size="xs"
                            color="error"
                            variant="ghost"
                            :icon="icons.remove"
                            class="cfg-action-btn"
                            @click="removePricingRow(idx)"
                          >
                            删除
                          </UButton>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <!-- 手机端（<768px）：单模型卡片表单（控件高 36px 适配 16px 防缩放字号） -->
                <div class="pricing-mobile-list">
                  <div v-if="pricingDraft.length === 0" class="empty-cell">
                    暂未配置模型单价，可点击上方「填入参考价」「设为本地免费 (0)」或「添加模型」。
                  </div>
                  <article
                    v-for="(row, idx) in pricingDraft"
                    :key="`mc:${row.key}`"
                    class="pricing-card"
                  >
                    <div class="pricing-card-r1">
                      <input
                        v-model="row.model"
                        type="text"
                        class="pricing-card-input font-mono"
                        placeholder="模型名称，如 gpt-4o-mini"
                        aria-label="模型名称"
                      />
                      <UButton
                        type="button"
                        size="sm"
                        color="error"
                        variant="ghost"
                        :icon="icons.remove"
                        class="shrink-0 whitespace-nowrap"
                        @click="removePricingRow(idx)"
                      >
                        删除
                      </UButton>
                    </div>

                    <div class="pricing-card-r2">
                      <label class="pricing-field">
                        <span class="pricing-field-label">类别</span>
                        <select
                          v-model="row.modelKind"
                          class="pricing-card-select"
                          aria-label="模型类别"
                        >
                          <option value="chat_llm">对话</option>
                          <option value="embedding">嵌入</option>
                        </select>
                      </label>
                      <label class="pricing-field">
                        <span class="pricing-field-label">币种</span>
                        <select
                          v-model="row.currency"
                          class="pricing-card-select"
                          aria-label="币种"
                        >
                          <option value="USD">USD</option>
                          <option value="CNY">CNY</option>
                        </select>
                      </label>
                    </div>

                    <div class="pricing-card-r3">
                      <label class="pricing-field">
                        <span class="pricing-field-label">输入</span>
                        <input
                          v-model="row.inputPerMillion"
                          type="number"
                          step="any"
                          min="0"
                          class="pricing-card-input is-num tabular-nums"
                          aria-label="每百万输入单价"
                        />
                      </label>
                      <label class="pricing-field">
                        <span class="pricing-field-label">缓存</span>
                        <input
                          v-if="row.modelKind === 'chat_llm'"
                          v-model="row.cachedInputPerMillion"
                          type="number"
                          step="any"
                          min="0"
                          placeholder="同输入"
                          class="pricing-card-input is-num tabular-nums"
                          aria-label="每百万缓存命中单价"
                        />
                        <span v-else class="pricing-card-na">—</span>
                      </label>
                      <label class="pricing-field">
                        <span class="pricing-field-label">输出</span>
                        <input
                          v-if="row.modelKind === 'chat_llm'"
                          v-model="row.outputPerMillion"
                          type="number"
                          step="any"
                          min="0"
                          class="pricing-card-input is-num tabular-nums"
                          aria-label="每百万输出单价"
                        />
                        <span v-else class="pricing-card-na">—</span>
                      </label>
                    </div>
                  </article>
                </div>

                <div class="cfg-save-foot">
                  <p class="cfg-desc">
                    修改单价仅对保存后新产生的调用生效，不回溯改写历史快照（内置参考价基准：{{
                      PRICING_PRESET_REFERENCE_DATE
                    }}）。
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>

    <!-- 单价与保留设置统一吸底保存条 -->
    <div
      v-if="activeTab === 'settings' && configQuery.data.value"
      class="usage-savebar-dock"
      :class="{ 'is-idle': !configDirty && !savingConfig && !configValidationProblem }"
    >
      <div class="usage-savebar-inner">
        <SaveBar
          always-show
          :disable-discard-when-idle="true"
          :count="configChanges.length"
          :changes="configChanges"
          :saving="savingConfig"
          :problem="configValidationProblem"
          submit-type="button"
          discard-label="重置"
          save-label="保存统计设置"
          @discard="discardConfig"
          @save="saveConfig"
        />
      </div>
    </div>

    <ConsequenceModal
      :open="purgeOpen"
      title="清空全部模型调用日志"
      :consequences="[
        '永久删除已记录的全部模型调用明细与排障预览内容',
        '永久删除历史日汇总表记录，清空后趋势图与累计统计归零',
        '仅清理调用日志，不影响已保存的记忆、凭据或模型配置',
      ]"
      action="确认清空"
      :action-icon="icons.remove"
      tone="error"
      :busy="purging"
      :error="purgeError"
      @close="purgeOpen = false"
      @confirm="confirmPurgeLogs"
    />
  </div>
</template>

<style scoped>
.usage-pane {
  --canvas-max: 1320px;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--ui-bg);
}

.usage-head {
  flex: none;
  padding: 16px 28px 12px;
  background: var(--ui-bg);
}

.head-main {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px 16px;
  width: 100%;
  max-width: var(--canvas-max);
  margin-inline: auto;
}

.head-identity {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.head-identity h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--ui-text-highlighted);
}

.head-sub {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}

.head-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
}

/* 二级下划线 Tab（全设备吸顶） */
.subtabs-bar {
  flex: none;
  padding: 0 28px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg);
}

.subtabs {
  display: flex;
  align-items: stretch;
  gap: 4px;
  width: 100%;
  max-width: var(--canvas-max);
  margin-inline: auto;
  overflow-x: auto;
  scrollbar-width: none;
}

.subtabs::-webkit-scrollbar {
  display: none;
}

.subtab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  margin-bottom: -1px;
  border-bottom: 2px solid transparent;
  font-size: 13px;
  line-height: 1.4;
  color: var(--ui-text-muted);
  white-space: nowrap;
  cursor: pointer;
}

.subtab:hover {
  color: var(--ui-text-highlighted);
}

.subtab.is-active {
  border-bottom-color: var(--ui-rule);
  color: var(--ui-text-highlighted);
  font-weight: 600;
}

.subtab-count {
  font-size: 12px;
  color: var(--ui-text-muted);
}

.subtab-unsaved {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 5px;
  border: 1px solid color-mix(in srgb, var(--ui-warning) 42%, var(--ui-border));
  background: color-mix(in srgb, var(--ui-warning) 11%, var(--ui-bg));
  font-size: 12px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--ui-warning);
}

.subtab-unsaved-dot {
  display: inline-block;
  flex: none;
  width: 6px;
  height: 6px;
  background: var(--ui-warning);
}

/* 滚动正文区（启用容器查询，避免被左目录轨占宽后误判多栏） */
.usage-scroll {
  container-type: inline-size;
  container-name: usage-scroll;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 28px 48px;
}

.usage-canvas {
  width: 100%;
  max-width: var(--canvas-max);
  min-width: 0;
  margin-inline: auto;
}

.tab-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
  scroll-margin-top: 48px;
}

/* 语义文字色 */
.tone-ok {
  color: var(--ui-success);
}
.tone-warn {
  color: var(--ui-warning);
}
.tone-err {
  color: var(--ui-error);
}
.tone-info {
  color: var(--ui-info);
}
.text-muted-cell {
  color: var(--ui-text-muted);
}

/* KPI 四格带 */
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.kpi-card {
  min-width: 0;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-bright);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.kpi-label {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 2px 8px;
  font-size: 12px;
  color: var(--ui-text-muted);
}

.kpi-meta-note {
  color: var(--ui-text-dimmed);
}

.kpi-action-link {
  padding: 0;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}

.kpi-val {
  font-size: 24px;
  font-weight: 600;
  line-height: 1.2;
  color: var(--ui-text-highlighted);
}

.kpi-val.is-muted-val {
  font-size: 18px;
  font-weight: 500;
  color: var(--ui-text-muted);
}

.kpi-sub {
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}

.kpi-sub-cost {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 8px;
}

.inline-err-link {
  padding: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-error);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}

/* 卡片盒 */
.card-box {
  min-width: 0;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
}

.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 9px 14px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
  font-size: 13px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}

.card-head-title-wrap {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 14px;
  min-width: 0;
}

.card-head-hint {
  font-size: 12px;
  font-weight: 400;
  color: var(--ui-text-muted);
}

.chart-hover-readout {
  font-size: 12px;
  font-weight: 400;
  color: var(--ui-text-toned);
}

.chart-body {
  padding: 14px 16px;
}

.chart-stage {
  width: 100%;
  min-width: 0;
}

.trend-svg {
  display: block;
  width: 100%;
}

.svg-grid-line {
  stroke: var(--ui-border);
  stroke-width: 1;
}

.svg-axis-label {
  font-size: 12px;
  fill: var(--ui-text-muted);
}

.svg-bar-group {
  cursor: pointer;
  outline: none;
}

.svg-hit-zone {
  fill: transparent;
}

.svg-bar-group.is-hovered .svg-hit-zone,
.svg-bar-group.is-selected .svg-hit-zone {
  fill: color-mix(in srgb, var(--ui-bg-elevated) 60%, transparent);
}

.svg-bar-group:focus-visible .svg-hit-zone {
  fill: color-mix(in srgb, var(--ui-bg-elevated) 70%, transparent);
  stroke: var(--ui-rule);
  stroke-width: 1;
}

.svg-bar-input {
  fill: var(--ui-border-accented);
}

.svg-bar-output {
  fill: var(--ui-primary);
}

.svg-err-mark {
  fill: var(--ui-error);
}

.two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

/* 总览底部手机端双行摘要列表 */
.breakdown-mobile-list {
  display: none;
  flex-direction: column;
}

.breakdown-mobile-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  min-height: 44px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg);
  text-align: left;
  cursor: pointer;
}

.breakdown-mobile-row:last-child {
  border-bottom: none;
}

.breakdown-mobile-row:hover {
  background: var(--ui-bg-muted);
}

.bm-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  font-size: 13px;
}

.bm-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}

.bm-model-lead {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}

.bm-model {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}

.bm-cost {
  flex: none;
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-toned);
  white-space: nowrap;
}

.bm-sub {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  font-size: 12px;
  color: var(--ui-text-muted);
}

/* 日志筛选工具栏 */
.filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--ui-border);
}

.filter-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.filter-right {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
}

.pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--ui-border-accented);
  background: transparent;
  font-size: 12px;
  line-height: 1;
  color: var(--ui-text-toned);
  white-space: nowrap;
  cursor: pointer;
}

.pill-btn:hover {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
}

.pill-btn.is-active {
  border-color: var(--ui-selected);
  background: var(--ui-selected);
  color: var(--ui-on-selected);
  font-weight: 500;
}

.pill-err-num {
  color: var(--ui-error);
  font-weight: 600;
}

.pill-btn.is-active .pill-err-num {
  color: var(--ui-on-selected);
}

.search-box {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  width: 270px;
  max-width: 100%;
  padding: 0 8px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg);
}

.search-box:focus-within {
  outline: 2px solid var(--ui-rule);
  outline-offset: -2px;
}

.search-icon {
  display: inline-block;
  flex: none;
  width: 13px;
  height: 13px;
  color: var(--ui-text-muted);
}

.search-input {
  flex: 1 1 auto;
  min-width: 0;
  border: none;
  background: transparent;
  font-size: 12px;
  line-height: 1.4;
  color: var(--ui-text);
  outline: none;
}

.active-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.chips-label {
  color: var(--ui-text-muted);
}

.chip-x-icon {
  display: inline-block;
  flex: none;
  width: 12px;
  height: 12px;
}

/* 标签 */
.status-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 6px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg);
  font-size: 12px;
  line-height: 18px;
  color: var(--ui-text-muted);
  white-space: nowrap;
}

.status-tag.is-ok {
  border-color: color-mix(in srgb, var(--ui-success) 38%, var(--ui-border));
  background: color-mix(in srgb, var(--ui-success) 10%, var(--ui-bg));
  color: var(--ui-success);
}

.status-tag.is-err {
  border-color: color-mix(in srgb, var(--ui-error) 40%, var(--ui-border));
  background: color-mix(in srgb, var(--ui-error) 10%, var(--ui-bg));
  color: var(--ui-error);
}

.status-tag.is-warn {
  border-color: color-mix(in srgb, var(--ui-warning) 42%, var(--ui-border));
  background: color-mix(in srgb, var(--ui-warning) 11%, var(--ui-bg));
  color: var(--ui-warning);
}

.status-tag.is-info {
  border-color: color-mix(in srgb, var(--ui-info) 40%, var(--ui-border));
  background: color-mix(in srgb, var(--ui-info) 10%, var(--ui-bg));
  color: var(--ui-info);
}

.status-tag.is-clickable {
  cursor: pointer;
}

.status-tag.is-clickable:hover {
  border-color: var(--ui-rule);
  color: var(--ui-text-highlighted);
}

/* 移动端与窄容器紧凑日志卡片流 */
.log-card-list {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
}

.log-card {
  min-width: 0;
  border-bottom: 1px solid var(--ui-border);
}

.log-card:last-child {
  border-bottom: none;
}

.log-card.is-open {
  border-bottom-color: var(--ui-rule);
}

.log-card-head {
  display: flex;
  flex-direction: column;
  background: var(--ui-bg);
}

.log-card-head:hover,
.log-card.is-open .log-card-head {
  background: var(--ui-bg-muted);
}

.log-card-toggle {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  cursor: pointer;
}

.log-card-head.has-refs .log-card-toggle {
  padding-bottom: 6px;
}

.log-card-refs-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 8px;
  padding: 0 12px 10px;
  font-size: 12px;
  color: var(--ui-text-muted);
}

.log-card-refs-label {
  color: var(--ui-text-muted);
}

.log-card-r1 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.log-card-r1-lead {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}

.log-card-purpose {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}

.log-card-r1-tail {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.log-card-time {
  font-size: 12px;
  color: var(--ui-text-muted);
  white-space: nowrap;
}

.log-card-r2 {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.log-card-model {
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--ui-text-toned);
}

.log-card-metrics {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  flex: none;
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
  white-space: nowrap;
}

.metric-dot {
  color: var(--ui-border-accented);
}

.log-card-r3 {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 8px;
  font-size: 12px;
  color: var(--ui-text-muted);
}

.log-card-tokens {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
}

.log-card-refs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

/* 高密账本表格 */
.table-scroll {
  min-width: 0;
  overflow-x: auto;
  border: 1px solid var(--ui-border);
}

.table-scroll.is-log-table {
  container-type: inline-size;
  container-name: log-table;
}

.table-scroll.is-borderless {
  border: none;
}

.ledger-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.ledger-table th {
  padding: 8px 10px;
  border-bottom: 1px solid var(--ui-rule);
  background: var(--ui-bg-muted);
  text-align: left;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
  white-space: nowrap;
}

.ledger-table td {
  padding: 8px 10px;
  border-bottom: 1px solid var(--ui-border);
  vertical-align: middle;
  white-space: nowrap;
}

.ledger-table.is-compact th,
.ledger-table.is-compact td {
  padding: 6px 10px;
  font-size: 12px;
}

.ledger-table.is-tight th,
.ledger-table.is-tight td {
  padding: 6px 7px;
}

.ledger-table.is-pricing th,
.ledger-table.is-pricing td {
  padding: 5px 6px;
}

.cell-ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
}

.cell-ellipsis.is-model-sm {
  max-width: 156px;
}

.cell-ellipsis.is-model {
  max-width: 168px;
}

.cell-ellipsis.is-purpose {
  max-width: 152px;
}

.ledger-table tbody tr:last-child td {
  border-bottom: none;
}

.clickable-row,
.log-row {
  cursor: pointer;
  background: var(--ui-bg);
}

.clickable-row:hover,
.log-row:hover {
  background: var(--ui-bg-muted);
}

.log-row.is-open {
  background: var(--ui-bg-muted);
  font-weight: 500;
}

.log-row.is-open td {
  border-bottom-color: transparent;
}

.col-chevron {
  width: 24px;
  padding-inline: 4px;
  text-align: center;
}

.row-chevron-icon {
  display: inline-block;
  flex: none;
  width: 14px;
  height: 14px;
  color: var(--ui-text-muted);
}

.stage-suffix {
  color: var(--ui-text-muted);
}

.mem-link {
  font-size: 12px;
}

.empty-cell {
  padding: 24px 12px;
  text-align: center;
  font-size: 13px;
  color: var(--ui-text-muted);
}

/* 行内手风琴展开行宿主单元格（选择器优先级须高于紧凑表格 td 内边距规则） */
.ledger-table.is-compact.is-tight tr.detail-row > td {
  padding: 0;
  white-space: normal;
  background: var(--ui-bg-bright);
  border-bottom: 1px solid var(--ui-rule);
}

/* 传统页码分页底栏 */
.logs-pager {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  font-size: 12px;
  color: var(--ui-text-muted);
}

.pager-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
}

.page-size-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.page-size-label {
  color: var(--ui-text-muted);
}

.pager-nav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.pager-mobile-pos {
  display: none;
  font-size: 12px;
  color: var(--ui-text-toned);
}

.pager-numbers {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.page-num-btn {
  min-width: 26px;
  height: 24px;
  padding: 0 6px;
  border: 1px solid transparent;
  background: transparent;
  font-size: 12px;
  color: var(--ui-text-toned);
  cursor: pointer;
}

.page-num-btn:hover {
  border-color: var(--ui-border-accented);
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
}

.page-num-btn.is-active {
  border-color: var(--ui-selected);
  background: var(--ui-selected);
  color: var(--ui-on-selected);
  font-weight: 600;
}

.pager-ellipsis {
  padding: 0 4px;
  color: var(--ui-text-dimmed);
}

/* Tab 3：单价与保留设置 */
.cfg-grid {
  display: grid;
  grid-template-columns: minmax(320px, 0.84fr) minmax(0, 1.66fr);
  gap: 16px;
  align-items: start;
}

.cfg-sec {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 14px 16px;
}

.cfg-block {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
}

.cfg-block .cfg-row {
  width: 100%;
}

.cfg-block .preview-expire-box {
  width: 100%;
}

.cfg-divider {
  padding-top: 14px;
  border-top: 1px solid var(--ui-border);
}

.cfg-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
}

.cfg-row-copy {
  flex: 1 1 14rem;
  min-width: 0;
}

.cfg-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}

.cfg-desc {
  margin: 2px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}

.preview-expire-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  margin-top: 6px;
  padding: 9px 11px;
  border: 1px solid color-mix(in srgb, var(--ui-warning) 42%, var(--ui-border));
  background: color-mix(in srgb, var(--ui-warning) 10%, var(--ui-bg));
  font-size: 12px;
  color: var(--ui-warning);
}

.preview-expire-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.preview-expire-note {
  margin: 0;
}

.cfg-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.cfg-price-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding: 12px 14px;
}

.col-pricing-model {
  width: 100%;
}

.cell-input,
.cell-select {
  height: 26px;
  padding: 0 6px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg);
  font-size: 12px;
  color: var(--ui-text);
}

.cell-input.is-model {
  width: 100%;
  min-width: 180px;
}

.cell-input.is-num {
  width: 76px;
  text-align: right;
}

/* 手机端单模型单价卡片表单（<768px） */
.pricing-mobile-list {
  display: none;
  flex-direction: column;
  gap: 10px;
}

.pricing-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-bright);
}

.pricing-card-r1 {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.pricing-card-r2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.pricing-card-r3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.pricing-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.pricing-field-label {
  font-size: 12px;
  color: var(--ui-text-muted);
}

.pricing-card-input,
.pricing-card-select {
  width: 100%;
  min-width: 0;
  height: 36px;
  padding: 0 8px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg);
  font-size: 13px;
  color: var(--ui-text);
}

.pricing-card-input.is-num {
  text-align: right;
}

.pricing-card-na {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 36px;
  border: 1px dashed var(--ui-border);
  background: var(--ui-bg-muted);
  font-size: 12px;
  color: var(--ui-text-muted);
}

.cfg-save-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
}

/* 底部吸底 SaveBar */
.usage-savebar-dock {
  flex: none;
  border-top: 1px solid var(--ui-rule);
  background: var(--ui-bg-muted);
  padding-inline: 28px;
}

.usage-savebar-inner {
  width: 100%;
  max-width: var(--canvas-max);
  margin-inline: auto;
}

.usage-savebar-inner :deep(.save-bar) {
  position: static;
  margin-top: 0;
  border: 0;
  background: transparent;
}

.usage-savebar-inner :deep(.save-main),
.usage-savebar-inner :deep(.save-diff-wrap) {
  padding-inline: 0;
  background: transparent;
}

/* 容器查询断点：基于正文区实宽响应，不受左侧目录轨误导 */
@container usage-scroll (min-width: 1120px) {
  .cell-ellipsis.is-model {
    max-width: 240px;
  }
  .cell-ellipsis.is-purpose {
    max-width: 180px;
  }
  .cell-ellipsis.is-model-sm {
    max-width: 200px;
  }
}

@container usage-scroll (min-width: 1260px) {
  .cell-ellipsis.is-model {
    max-width: 260px;
  }
  .cell-ellipsis.is-model-sm {
    max-width: 240px;
  }
}

@container usage-scroll (max-width: 1100px) {
  .cfg-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@container usage-scroll (max-width: 900px) {
  .two-col {
    grid-template-columns: minmax(0, 1fr);
  }
  .cell-ellipsis.is-model-sm {
    max-width: 280px;
  }
}

@container usage-scroll (max-width: 840px) {
  .kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

/* 短屏笔记本收紧顶栏垂直占位 */
@media (min-width: 768px) and (max-height: 760px) {
  .usage-head {
    padding-top: 10px;
    padding-bottom: 8px;
  }
  .head-identity h1 {
    font-size: 20px;
  }
  .usage-scroll {
    padding-top: 14px;
    padding-bottom: 28px;
  }
}

/* 移动端与窄平板（<768px）：统一内边距、整页滚动、子标签吸顶与卡片单价表单 */
@media (max-width: 767.98px) {
  .usage-pane {
    display: flex;
    flex-direction: column;
    overflow-y: auto;
  }
  .usage-head {
    padding: 12px 14px 10px;
  }
  .head-main {
    gap: 8px 12px;
  }
  .head-identity h1 {
    font-size: 19px;
  }
  .subtabs-bar {
    position: sticky;
    top: 0;
    z-index: 10;
    padding: 0 14px;
  }
  .subtab {
    padding: 8px 10px;
  }
  .usage-scroll {
    flex: 1 0 auto;
    overflow: visible;
    padding: 14px 14px 32px;
  }
  .pricing-table-wrap {
    display: none;
  }
  .pricing-mobile-list {
    display: flex;
  }
  .cfg-sec {
    padding: 12px;
  }
  .cfg-price-body {
    padding: 10px 12px;
  }
  .usage-savebar-dock {
    position: sticky;
    bottom: 0;
    z-index: 12;
    padding-inline: 14px;
  }
}

@media (max-width: 767.98px), (max-height: 760px) {
  .usage-savebar-dock.is-idle {
    display: none;
  }
}

/* 手机窄屏：紧凑 2×2 KPI、搜索满宽、简化分页与无横滚拆解卡 */
@media (max-width: 639.98px) {
  .usage-head {
    padding: 8px 14px 6px;
  }
  .head-main {
    gap: 6px;
  }
  .usage-scroll {
    padding: 10px 14px 32px;
  }
  .tab-panel {
    gap: 12px;
  }
  .card-head {
    padding: 8px 12px;
    gap: 6px 10px;
  }
  .kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .kpi-card {
    padding: 10px;
    gap: 3px;
  }
  .kpi-meta-note {
    display: none;
  }
  .kpi-val {
    font-size: 19px;
  }
  .kpi-val.is-muted-val {
    font-size: 15px;
  }
  .kpi-sub {
    line-height: 1.4;
  }
  .kpi-sub-cost {
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }
  .chart-body {
    padding: 10px 12px;
  }
  .breakdown-table-wrap {
    display: none;
  }
  .breakdown-mobile-list {
    display: flex;
  }
  .filter-right {
    flex: 1 1 100%;
    width: 100%;
  }
  .search-box {
    width: 100%;
    height: 36px;
  }
  .pager-numbers {
    display: none;
  }
  .pager-mobile-pos {
    display: inline-flex;
    align-items: center;
    padding: 0 4px;
  }
  .pager-nav {
    width: 100%;
    justify-content: space-between;
  }
}

/* 触屏粗指针统一保证交互热区高度 */
@media (pointer: coarse) {
  .subtab {
    min-height: 38px;
  }
  .pill-btn {
    height: auto;
    min-height: 36px;
    padding: 6px 10px;
  }
  .status-tag.is-clickable {
    height: auto;
    min-height: 36px;
    padding: 4px 10px;
  }
  .search-box {
    min-height: 36px;
    height: 36px;
  }
  .page-num-btn {
    min-width: 36px;
    height: 36px;
  }
  .pager-nav-btn {
    min-height: 36px;
  }
  .cell-input,
  .cell-select {
    height: 36px;
  }
  .cfg-action-btn {
    min-height: 36px;
  }
}
</style>
