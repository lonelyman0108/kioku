<script setup lang="ts">
import type {
  ModelCallLogDetail,
  ModelCallLogItem,
  ModelCallPurpose,
  ModelCallStatus,
  ModelCostCurrency,
  ModelKind,
  ModelPricingRule,
  ModelUsageRange,
  ModelUsageRetentionDays,
  ModelUsageTimeseriesBucket,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { icons } from '../icons'
import {
  formatModelCallPurpose,
  modelCallPurposeLabels,
  modelCallStatusLabels,
  modelCallSubStageLabels,
  modelCallTriggerLabels,
  modelErrorCategoryLabels,
  modelKindLabels,
  modelRetryAttemptKindLabels,
  modelUsageRangeLabels,
  reasoningEffortLabels,
} from '../labels'
import {
  buildPaginationItems,
  createFreePricingRule,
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
} from '../modelUsage'
import { entryRoute } from '../routes'
import { formatTime } from '../time'
import ConsequenceModal from './ConsequenceModal.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import ReadFailureNote from './ui/ReadFailureNote.vue'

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
  { value: 'none' as const, label: '手动关闭前持续开启' },
]

const dirtyModel = defineModel<boolean>('dirty', { default: false })
const route = useRoute()
const router = useRouter()
const toast = useToast()
const queryClient = useQueryClient()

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
const logsSectionRef = ref<HTMLElement | null>(null)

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

// ===== 趋势图纯 SVG 计算（零外部图表库、自动跟随纸墨浅/深色令牌） =====
const SVG_W = 840
const SVG_H = 212
const PAD_L = 56
const PAD_R = 16
const PAD_T = 20
const PAD_B = 30
const PLOT_W = SVG_W - PAD_L - PAD_R
const PLOT_H = SVG_H - PAD_T - PAD_B

const hoveredBucketIdx = ref<number | null>(null)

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
  return [0, 0.5, 1].map((ratio) => {
    const value = max * ratio
    const y = PAD_T + PLOT_H * (1 - ratio)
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
  const step = PLOT_W / count
  const barW = Math.max(4, Math.min(44, step * 0.56))
  const maxLabels = count <= 10 ? count : 8
  const labelStride = Math.max(1, Math.ceil(count / maxLabels))

  return list.map((b, idx) => {
    const cx = PAD_L + step * idx + step / 2
    const x = cx - barW / 2
    const showLabel = idx === 0 || idx === count - 1 || idx % labelStride === 0
    const axisLabel = formatBucketAxisLabel(b.bucketStart, chartGranularity.value)
    const tooltipLabel = formatBucketTooltipLabel(b.bucketStart, chartGranularity.value)

    let inputH = 0
    let outputH = 0
    let singleH = 0
    let topY: number

    if (chartMetric.value === 'tokens') {
      inputH = (b.promptTokens / max) * PLOT_H
      outputH = (b.completionTokens / max) * PLOT_H
      topY = PAD_T + PLOT_H - inputH - outputH
    } else if (chartMetric.value === 'calls') {
      singleH = (b.totalCalls / max) * PLOT_H
      topY = PAD_T + PLOT_H - singleH
    } else {
      singleH = (bucketCostMicros(b) / max) * PLOT_H
      topY = PAD_T + PLOT_H - singleH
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
    }
  })
})

const hoveredBar = computed(() => {
  if (hoveredBucketIdx.value === null) return null
  return chartBars.value[hoveredBucketIdx.value] ?? null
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
  resetPagination(true)
}

function selectKind(next: KindFilter) {
  if (kindFilter.value === next) return
  kindFilter.value = next
  hoveredBucketIdx.value = null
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
    markConfigDirty()
  },
})

const previewHoursModel = computed<'6' | '24' | '72' | 'none'>({
  get: () =>
    previewHoursDraft.value === null
      ? 'none'
      : (String(previewHoursDraft.value) as '6' | '24' | '72'),
  set: (next) => {
    previewHoursDraft.value = next === 'none' ? null : Number(next)
    previewPolicyTouched.value = true
    markConfigDirty()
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

function rowTtftPercent(item: ModelCallLogItem): number {
  if (item.ttftMs === null || item.durationMs <= 0) return 0
  return Math.max(4, Math.min(96, Math.round((item.ttftMs / item.durationMs) * 100)))
}

function rowTokenBreakdown(item: ModelCallLogItem) {
  const prompt = item.promptTokens ?? 0
  const completion = item.completionTokens ?? 0
  const cached = Math.min(prompt, item.cachedPromptTokens ?? 0)
  const plainInput = Math.max(0, prompt - cached)
  const reasoning = Math.min(completion, item.reasoningTokens ?? 0)
  const plainOutput = Math.max(0, completion - reasoning)
  const sum = Math.max(1, cached + plainInput + reasoning + plainOutput)
  const displayTotal = item.totalTokens ?? prompt + completion
  const cacheRate = prompt > 0 && cached > 0 ? cached / prompt : null
  return {
    displayTotal,
    prompt,
    completion,
    cached,
    plainInput,
    reasoning,
    plainOutput,
    cacheRate,
    pctCache: (cached / sum) * 100,
    pctInput: (plainInput / sum) * 100,
    pctReasoning: (reasoning / sum) * 100,
    pctOutput: (plainOutput / sum) * 100,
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

function formatAttemptTokens(attempt: {
  promptTokens: number | null
  completionTokens: number | null
}): string {
  if (attempt.promptTokens === null && attempt.completionTokens === null) return '—'
  const total = (attempt.promptTokens ?? 0) + (attempt.completionTokens ?? 0)
  return `${formatInteger(total)} token`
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

// ===== Tab 3：单价与保留设置表单状态 =====
interface PricingDraftRow {
  key: string
  model: string
  modelKind: ModelKind
  currency: ModelCostCurrency
  inputPerMillion: string
  cachedInputPerMillion: string
  outputPerMillion: string
}

let draftRowCounter = 0
function nextRowKey(): string {
  draftRowCounter += 1
  return `pr-${draftRowCounter}`
}

const retentionDaysDraft = ref<ModelUsageRetentionDays>(30)
const capturePreviewDraft = ref(false)
const previewHoursDraft = ref<number | null>(24)
const previewPolicyTouched = ref(false)
const pricingDraft = ref<PricingDraftRow[]>([])
const configDirty = ref(false)
const savingConfig = ref(false)

watch(
  configDirty,
  (val) => {
    dirtyModel.value = val
  },
  { immediate: true },
)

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

watch(
  () => configQuery.data.value,
  (cfg) => {
    if (!cfg || configDirty.value) return
    retentionDaysDraft.value = cfg.retentionDays
    capturePreviewDraft.value = cfg.capturePreview
    previewHoursDraft.value = cfg.capturePreview && cfg.previewExpiresAt === null ? null : 24
    previewPolicyTouched.value = false
    pricingDraft.value = cfg.pricing.map(toDraftRow)
  },
  { immediate: true },
)

function markConfigDirty() {
  configDirty.value = true
}

function togglePreviewCapture() {
  capturePreviewDraft.value = !capturePreviewDraft.value
  if (capturePreviewDraft.value && previewHoursDraft.value === null) {
    previewHoursDraft.value = 24
  }
  previewPolicyTouched.value = true
  markConfigDirty()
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
  markConfigDirty()
}

function removePricingRow(idx: number) {
  pricingDraft.value.splice(idx, 1)
  markConfigDirty()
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
    row.currency = matched.rule.currency
    row.inputPerMillion = String(matched.rule.inputPerMillion)
    row.cachedInputPerMillion =
      matched.rule.cachedInputPerMillion === null ||
      matched.rule.cachedInputPerMillion === undefined
        ? ''
        : String(matched.rule.cachedInputPerMillion)
    row.outputPerMillion = String(matched.rule.outputPerMillion ?? 0)
    updated += 1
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

  markConfigDirty()
  toast.add({
    title:
      updated > 0
        ? `已按参考价（${PRICING_PRESET_REFERENCE_DATE}）更新 ${updated} 项，保存后生效`
        : '当前表中未命中内置参考价，请直接填写实际单价',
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
      row.outputPerMillion = row.modelKind === 'chat_llm' ? '0' : '0'
    }
  }
  markConfigDirty()
  toast.add({ title: '已将单价设为本地免费（0），点击保存生效', color: 'neutral' })
}

function parseNonNegativeNumber(raw: string, fallback = 0): number | null {
  const clean = raw.trim()
  if (!clean) return fallback
  const n = Number(clean)
  if (!Number.isFinite(n) || n < 0 || n > 100_000) return null
  return n
}

async function saveConfig() {
  const normalizedRules: ModelPricingRule[] = []
  const seenKeys = new Set<string>()
  for (const row of pricingDraft.value) {
    const model = row.model.trim()
    if (!model) {
      toast.add({ title: '单价表中存在空的模型名称，请补全或删除该行', color: 'error' })
      return
    }
    const dedup = `${row.modelKind}:${model.toLowerCase()}`
    if (seenKeys.has(dedup)) {
      toast.add({ title: `单价表中存在重复模型：${model}`, color: 'error' })
      return
    }
    seenKeys.add(dedup)

    const inputRate = parseNonNegativeNumber(row.inputPerMillion, 0)
    const outputRate =
      row.modelKind === 'embedding' ? 0 : parseNonNegativeNumber(row.outputPerMillion, 0)
    const cachedRate =
      row.modelKind === 'embedding' || !row.cachedInputPerMillion.trim()
        ? null
        : parseNonNegativeNumber(row.cachedInputPerMillion, 0)

    if (
      inputRate === null ||
      outputRate === null ||
      (row.cachedInputPerMillion.trim() && cachedRate === null)
    ) {
      toast.add({ title: `模型 ${model} 的单价须为 0 至 100,000 之间的数字`, color: 'error' })
      return
    }

    normalizedRules.push({
      model,
      modelKind: row.modelKind,
      currency: row.currency,
      inputPerMillion: inputRate,
      cachedInputPerMillion: cachedRate,
      outputPerMillion: outputRate,
    })
  }

  savingConfig.value = true
  try {
    const saved = await api.saveModelUsageConfig({
      retentionDays: retentionDaysDraft.value,
      capturePreview: capturePreviewDraft.value,
      ...(capturePreviewDraft.value && previewPolicyTouched.value
        ? { previewHours: previewHoursDraft.value }
        : {}),
      pricing: normalizedRules,
    })
    queryClient.setQueryData(['model-usage-config'], saved)
    retentionDaysDraft.value = saved.retentionDays
    capturePreviewDraft.value = saved.capturePreview
    previewHoursDraft.value =
      saved.capturePreview && saved.previewExpiresAt === null ? null : previewHoursDraft.value
    previewPolicyTouched.value = false
    pricingDraft.value = saved.pricing.map(toDraftRow)
    configDirty.value = false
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
    <!-- 吸顶页头 -->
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

      <!-- 三子视图切换栏 -->
      <nav class="subtabs" role="tablist" aria-label="调用与用量视图">
        <button
          type="button"
          role="tab"
          class="subtab"
          :class="{ 'is-active': activeTab === 'overview' }"
          :aria-selected="activeTab === 'overview'"
          @click="activeTab = 'overview'"
        >
          <span>用量总览</span>
        </button>
        <button
          type="button"
          role="tab"
          class="subtab"
          :class="{ 'is-active': activeTab === 'logs' }"
          :aria-selected="activeTab === 'logs'"
          @click="activeTab = 'logs'"
        >
          <span>调用日志</span>
          <span v-if="logsTabBadge !== null" class="subtab-count tabular-nums">
            {{ logsTabBadge }}
          </span>
        </button>
        <button
          type="button"
          role="tab"
          class="subtab"
          :class="{ 'is-active': activeTab === 'settings' }"
          :aria-selected="activeTab === 'settings'"
          @click="activeTab = 'settings'"
        >
          <span>单价与保留设置</span>
        </button>
      </nav>
    </header>

    <!-- 正文滚动纸面 -->
    <div ref="scrollHostRef" class="usage-scroll">
      <div class="usage-canvas">
        <!-- ==================== TAB 1：用量总览 ==================== -->
        <section v-if="activeTab === 'overview'" class="tab-panel" aria-label="用量总览">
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
                  <span>估算费用（本地单价）</span>
                  <button
                    type="button"
                    class="kpi-action-link text-primary"
                    @click="activeTab = 'settings'"
                  >
                    管理单价
                  </button>
                </div>
                <div class="kpi-val" :class="{ 'is-muted-val': totalCostText === '未配置单价' }">
                  {{ totalCostText }}
                </div>
                <div class="kpi-sub">
                  <template v-if="summary && totalPricedCalls > 0">
                    已计费 {{ formatInteger(totalPricedCalls) }} /
                    {{ formatInteger(summary.totalCalls) }} 次 · 按调用时点快照
                  </template>
                  <span v-else>配置本地单价后自动估算新调用费用</span>
                </div>
              </article>
            </div>

            <!-- 全宽消耗趋势图（纯手写 SVG，无图表依赖） -->
            <div class="card-box">
              <div class="card-head">
                <div class="card-head-title-wrap">
                  <span>{{ chartHeadingText }}</span>
                  <span v-if="hoveredBar" class="chart-hover-readout tabular-nums">
                    {{ hoveredBar.tooltipLabel }}：
                    <template v-if="chartMetric === 'tokens'">
                      输入 {{ formatInteger(hoveredBar.bucket.promptTokens) }} · 输出
                      {{ formatInteger(hoveredBar.bucket.completionTokens) }} token
                    </template>
                    <template v-else-if="chartMetric === 'calls'">
                      {{ formatInteger(hoveredBar.bucket.totalCalls) }} 次调用
                    </template>
                    <template v-else>
                      {{
                        formatCostMicros(bucketCostMicros(hoveredBar.bucket), primaryChartCurrency)
                      }}
                    </template>
                    <template v-if="hoveredBar.bucket.errorCalls > 0">
                      · <strong class="tone-err">失败 {{ hoveredBar.bucket.errorCalls }} 次</strong>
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
                <div v-if="timeseriesQuery.isPending.value" class="empty-cell">
                  正在加载趋势数据…
                </div>
                <div v-else-if="!chartHasData" class="empty-cell">
                  当前时间范围与筛选条件下暂无消耗数据。
                </div>
                <svg
                  v-else
                  class="trend-svg tabular-nums"
                  :viewBox="`0 0 ${SVG_W} ${SVG_H}`"
                  role="img"
                  aria-label="模型调用消耗趋势图"
                  @mouseleave="hoveredBucketIdx = null"
                >
                  <!-- 网格横线与纵轴刻度 -->
                  <g v-for="tick in chartYAxisTicks" :key="tick.ratio">
                    <line
                      :x1="PAD_L"
                      :y1="tick.y"
                      :x2="SVG_W - PAD_R"
                      :y2="tick.y"
                      class="svg-grid-line"
                    />
                    <text :x="PAD_L - 8" :y="tick.y + 4" text-anchor="end" class="svg-axis-label">
                      {{ tick.label }}
                    </text>
                  </g>

                  <!-- 柱形与交互热区 -->
                  <g
                    v-for="bar in chartBars"
                    :key="bar.bucket.bucketStart"
                    class="svg-bar-group"
                    :class="{ 'is-hovered': hoveredBucketIdx === bar.idx }"
                    @mouseenter="hoveredBucketIdx = bar.idx"
                  >
                    <rect
                      :x="PAD_L + bar.step * bar.idx"
                      :y="PAD_T"
                      :width="bar.step"
                      :height="PLOT_H"
                      class="svg-hit-zone"
                    />

                    <template v-if="chartMetric === 'tokens'">
                      <rect
                        v-if="bar.inputH > 0"
                        :x="bar.x"
                        :y="PAD_T + PLOT_H - bar.inputH"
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
                      :y="SVG_H - 8"
                      text-anchor="middle"
                      class="svg-axis-label"
                    >
                      {{ bar.axisLabel }}
                    </text>
                  </g>
                </svg>
              </div>
            </div>

            <!-- 底部双栏拆解表 -->
            <div class="two-col">
              <div class="card-box">
                <div class="card-head">
                  <span>按记忆用途拆解</span>
                  <span class="card-head-hint">点击任意行前往日志筛选</span>
                </div>
                <div class="table-scroll is-borderless">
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
                        tabindex="0"
                        @click="jumpToPurposeLogs(row.purpose)"
                        @keydown.enter.prevent="jumpToPurposeLogs(row.purpose)"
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
              </div>

              <div class="card-box">
                <div class="card-head">
                  <span>按模型与路由拆解</span>
                  <span class="card-head-hint">点击任意行按模型筛选</span>
                </div>
                <div class="table-scroll is-borderless">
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
                        tabindex="0"
                        @click="jumpToModelLogs(row.model)"
                        @keydown.enter.prevent="jumpToModelLogs(row.model)"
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
              </div>
            </div>
          </template>
        </section>

        <!-- ==================== TAB 2：调用日志 ==================== -->
        <section
          v-else-if="activeTab === 'logs'"
          ref="logsSectionRef"
          class="tab-panel"
          aria-label="调用日志"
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
            <div class="table-scroll">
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
                      @keydown.enter.prevent="toggleRowExpand(item)"
                      @keydown.space.prevent="toggleRowExpand(item)"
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
                        <div
                          class="exp-panel"
                          :class="{
                            'is-err': item.status === 'error',
                            'is-warn': item.status === 'ok' && item.usageStatus === 'missing',
                          }"
                        >
                          <!-- 1. 按需异常 / 未上报说明横幅 -->
                          <div v-if="item.status === 'error'" class="exp-banner is-err">
                            <span>
                              <strong>
                                {{
                                  item.errorCategory
                                    ? modelErrorCategoryLabels[item.errorCategory]
                                    : '调用失败'
                                }}
                                <template v-if="item.httpStatus">
                                  （HTTP {{ item.httpStatus }}）
                                </template>
                              </strong>
                              <template v-if="item.errorMessage"
                                >：{{ item.errorMessage }}</template
                              >
                            </span>
                            <span class="tabular-nums">总尝试 {{ item.attemptCount }} 次</span>
                          </div>

                          <div v-else-if="item.status === 'cancelled'" class="exp-banner is-warn">
                            <span>
                              <strong>调用已取消</strong>
                              <template v-if="item.errorMessage"
                                >：{{ item.errorMessage }}</template
                              >
                            </span>
                            <span class="tabular-nums">总尝试 {{ item.attemptCount }} 次</span>
                          </div>

                          <div
                            v-if="item.status === 'ok' && item.usageStatus === 'missing'"
                            class="exp-banner is-warn"
                          >
                            <span>
                              <strong>上游未上报 token 用量</strong>
                              （未记为 0，不影响单次均耗统计）
                            </span>
                            <span class="tabular-nums">
                              本地字符参考：输入 {{ formatInteger(item.inputChars) }} 字 / 输出
                              {{ formatInteger(item.outputChars) }} 字（{{ item.inputCount }} 条）
                            </span>
                          </div>

                          <!-- 2. 可视化双诊断条：耗时构成 + token 构成 -->
                          <div class="diag-grid">
                            <div class="diag-card">
                              <div class="diag-head">
                                <strong>耗时构成</strong>
                                <span class="tabular-nums">
                                  总计 {{ formatDurationMs(item.durationMs) }}
                                  <template v-if="item.ttftMs !== null">
                                    · 首字 {{ formatDurationMs(item.ttftMs) }}（{{
                                      rowTtftPercent(item)
                                    }}%）
                                  </template>
                                  <template v-else-if="item.isStream">
                                    · {{ item.status === 'ok' ? '未记录首字' : '未达首字即中止' }}
                                  </template>
                                  <template v-else>· 非流式请求</template>
                                </span>
                              </div>
                              <div class="diag-bar">
                                <template v-if="item.ttftMs !== null">
                                  <div
                                    class="seg-ttft"
                                    :style="{ width: `${rowTtftPercent(item)}%` }"
                                  />
                                  <div
                                    class="seg-gen"
                                    :style="{ width: `${100 - rowTtftPercent(item)}%` }"
                                  />
                                </template>
                                <div
                                  v-else
                                  :class="item.status === 'error' ? 'seg-err' : 'seg-gen'"
                                  style="width: 100%"
                                />
                              </div>
                              <div class="diag-legend tabular-nums">
                                <template v-if="item.ttftMs !== null">
                                  <span>
                                    <span class="legend-dot seg-ttft" aria-hidden="true" />
                                    首字等待 {{ formatDurationMs(item.ttftMs) }}
                                  </span>
                                  <span>
                                    <span class="legend-dot seg-gen" aria-hidden="true" />
                                    生成传输
                                    {{
                                      formatDurationMs(Math.max(0, item.durationMs - item.ttftMs))
                                    }}
                                  </span>
                                </template>
                                <span v-else>
                                  <span
                                    class="legend-dot"
                                    :class="item.status === 'error' ? 'seg-err' : 'seg-gen'"
                                    aria-hidden="true"
                                  />
                                  端到端总耗时 {{ formatDurationMs(item.durationMs) }}
                                </span>
                              </div>
                            </div>

                            <div class="diag-card">
                              <template v-if="item.usageStatus === 'missing'">
                                <div class="diag-head">
                                  <strong>token 构成与费用</strong>
                                  <span class="tone-warn">未上报</span>
                                </div>
                                <div class="diag-missing-note tabular-nums">
                                  输入字符 {{ formatInteger(item.inputChars) }} 字 · 输出字符
                                  {{ formatInteger(item.outputChars) }} 字 · 批内条数
                                  {{ formatInteger(item.inputCount) }} · 估算费用 —
                                </div>
                              </template>
                              <template v-else>
                                <div class="diag-head">
                                  <strong>token 构成与费用</strong>
                                  <span class="tabular-nums">
                                    合计
                                    <strong>{{
                                      formatInteger(rowTokenBreakdown(item).displayTotal)
                                    }}</strong>
                                    token · 估算
                                    <strong>{{
                                      formatCostMicros(item.estimatedCostMicros, item.costCurrency)
                                    }}</strong>
                                  </span>
                                </div>
                                <div class="diag-bar">
                                  <div
                                    v-if="rowTokenBreakdown(item).pctCache > 0"
                                    class="seg-cache"
                                    :style="{ width: `${rowTokenBreakdown(item).pctCache}%` }"
                                  />
                                  <div
                                    v-if="rowTokenBreakdown(item).pctInput > 0"
                                    class="seg-inp"
                                    :style="{ width: `${rowTokenBreakdown(item).pctInput}%` }"
                                  />
                                  <div
                                    v-if="rowTokenBreakdown(item).pctReasoning > 0"
                                    class="seg-reason"
                                    :style="{ width: `${rowTokenBreakdown(item).pctReasoning}%` }"
                                  />
                                  <div
                                    v-if="rowTokenBreakdown(item).pctOutput > 0"
                                    class="seg-out"
                                    :style="{ width: `${rowTokenBreakdown(item).pctOutput}%` }"
                                  />
                                </div>
                                <div class="diag-legend tabular-nums">
                                  <span v-if="rowTokenBreakdown(item).cached > 0">
                                    <span class="legend-dot seg-cache" aria-hidden="true" />
                                    缓存命中 {{ formatInteger(rowTokenBreakdown(item).cached)
                                    }}<template v-if="rowTokenBreakdown(item).cacheRate !== null"
                                      >（{{
                                        formatPercent(rowTokenBreakdown(item).cacheRate, 0)
                                      }}）</template
                                    >
                                  </span>
                                  <span>
                                    <span class="legend-dot seg-inp" aria-hidden="true" />
                                    普通输入 {{ formatInteger(rowTokenBreakdown(item).plainInput) }}
                                  </span>
                                  <span v-if="rowTokenBreakdown(item).reasoning > 0">
                                    <span class="legend-dot seg-reason" aria-hidden="true" />
                                    推理 {{ formatInteger(rowTokenBreakdown(item).reasoning) }}
                                  </span>
                                  <span v-if="item.completionTokens !== null">
                                    <span class="legend-dot seg-out" aria-hidden="true" />
                                    常规输出
                                    {{ formatInteger(rowTokenBreakdown(item).plainOutput) }}
                                  </span>
                                </div>
                              </template>
                            </div>
                          </div>

                          <!-- 3. 两栏整齐结构化元数据 -->
                          <div class="meta-grid">
                            <div class="meta-card">
                              <div class="meta-title">请求与路由</div>
                              <div class="kv-row">
                                <span class="kv-k">触发来源 / 用途</span>
                                <span class="kv-v">
                                  {{ modelCallTriggerLabels[item.triggerSource] }} ·
                                  {{ formatModelCallPurpose(item.purpose, item.subStage) }}
                                </span>
                              </div>
                              <div class="kv-row">
                                <span class="kv-k">模型路由</span>
                                <span class="kv-v font-mono">
                                  <span>{{ item.requestedModel }}</span>
                                  <span
                                    v-if="
                                      item.responseModel &&
                                      item.responseModel !== item.requestedModel
                                    "
                                    class="tone-warn"
                                  >
                                    → {{ item.responseModel }}
                                  </span>
                                </span>
                              </div>
                              <div class="kv-row">
                                <span class="kv-k">网关主机 / 协议</span>
                                <span class="kv-v">
                                  <span class="font-mono">{{ item.baseUrlHost }}</span>
                                  <span>· {{ item.isStream ? '流式 SSE' : '非流式' }}</span>
                                  <span v-if="item.finishReason" class="font-mono">
                                    · {{ item.finishReason }}
                                  </span>
                                </span>
                              </div>
                              <div class="kv-row">
                                <span class="kv-k">思考等级</span>
                                <span class="kv-v">
                                  <span>
                                    {{
                                      item.reasoningEffort
                                        ? reasoningEffortLabels[item.reasoningEffort]
                                        : '不适用'
                                    }}
                                  </span>
                                  <span v-if="item.reasoningFallback" class="status-tag is-warn">
                                    已降级回退
                                  </span>
                                </span>
                              </div>
                              <div class="kv-row">
                                <span class="kv-k">上游 Request ID</span>
                                <span class="kv-v">
                                  <template v-if="detailLoading[item.id] && !detailCache[item.id]">
                                    <span class="text-muted-cell">加载中…</span>
                                  </template>
                                  <template v-else-if="detailCache[item.id]?.upstreamRequestId">
                                    <span class="font-mono">
                                      {{ detailCache[item.id]!.upstreamRequestId }}
                                    </span>
                                    <UButton
                                      type="button"
                                      size="xs"
                                      color="neutral"
                                      variant="outline"
                                      :icon="icons.copy"
                                      @click.stop="
                                        copyRequestId(detailCache[item.id]!.upstreamRequestId!)
                                      "
                                    >
                                      复制
                                    </UButton>
                                  </template>
                                  <span v-else class="text-muted-cell">—</span>
                                </span>
                              </div>
                            </div>

                            <div class="meta-card">
                              <div class="meta-title">业务关联与定位</div>
                              <div class="kv-row">
                                <span class="kv-k">关联记忆</span>
                                <span class="kv-v">
                                  <template v-if="detailCache[item.id]?.entries.length">
                                    <template
                                      v-for="refEntry in detailCache[item.id]!.entries"
                                      :key="refEntry.id"
                                    >
                                      <span
                                        v-if="refEntry.deleted"
                                        class="status-tag is-muted font-mono"
                                        :title="refEntry.title ?? refEntry.shortId"
                                      >
                                        {{ refEntry.shortId }}（已删除）
                                      </span>
                                      <RouterLink
                                        v-else
                                        :to="entryRoute(refEntry.shortId)"
                                        class="status-tag is-info is-clickable font-mono"
                                        :title="refEntry.title ?? refEntry.shortId"
                                        @click.stop
                                      >
                                        {{ refEntry.shortId }}
                                      </RouterLink>
                                    </template>
                                  </template>
                                  <template v-else-if="item.entryShortIds.length">
                                    <RouterLink
                                      v-for="sid in item.entryShortIds"
                                      :key="sid"
                                      :to="entryRoute(sid)"
                                      class="status-tag is-info is-clickable font-mono"
                                      @click.stop
                                    >
                                      {{ sid }}
                                    </RouterLink>
                                  </template>
                                  <span v-else class="text-muted-cell">无关联记忆</span>
                                </span>
                              </div>
                              <div class="kv-row">
                                <span class="kv-k">整理批次</span>
                                <span class="kv-v">
                                  <UButton
                                    v-if="item.dreamRunId"
                                    type="button"
                                    size="xs"
                                    color="neutral"
                                    variant="outline"
                                    :icon="icons.filter"
                                    class="font-mono"
                                    @click.stop="filterByDreamRun(item.dreamRunId!)"
                                  >
                                    筛选 {{ item.dreamRunId }}
                                  </UButton>
                                  <span v-else class="text-muted-cell">—</span>
                                </span>
                              </div>
                              <div class="kv-row">
                                <span class="kv-k">后台任务</span>
                                <span class="kv-v">
                                  <UButton
                                    v-if="item.jobId"
                                    type="button"
                                    size="xs"
                                    color="neutral"
                                    variant="outline"
                                    :icon="icons.filter"
                                    class="font-mono"
                                    @click.stop="filterByJob(item.jobId!)"
                                  >
                                    筛选 {{ item.jobId }}
                                  </UButton>
                                  <span v-else class="text-muted-cell">—</span>
                                </span>
                              </div>
                              <div class="kv-row">
                                <span class="kv-k">输入规模</span>
                                <span class="kv-v tabular-nums">
                                  {{ formatInteger(item.inputCount) }} 条 · 输入
                                  {{ formatInteger(item.inputChars) }} 字 / 输出
                                  {{ formatInteger(item.outputChars) }} 字
                                </span>
                              </div>
                            </div>
                          </div>

                          <p v-if="detailErrors[item.id]" class="detail-err-note" role="alert">
                            {{ detailErrors[item.id] }}
                          </p>

                          <!-- 4. 重试 / 降级 / 扩容时间线（仅 attemptCount > 1 时展示） -->
                          <div
                            v-if="
                              item.attemptCount > 1 &&
                              detailCache[item.id]?.retryAttempts &&
                              detailCache[item.id]!.retryAttempts!.length > 0
                            "
                            class="retry-box"
                          >
                            <div class="retry-head">
                              <span>重试 / 降级 / 扩容时间线</span>
                              <span class="retry-head-sub tabular-nums">
                                共 {{ item.attemptCount }} 次尝试（token 已按实计累加）
                              </span>
                            </div>
                            <div class="table-scroll is-borderless">
                              <table class="ledger-table is-compact">
                                <thead>
                                  <tr>
                                    <th>次序</th>
                                    <th>类型</th>
                                    <th>HTTP / 耗时</th>
                                    <th>本次 token</th>
                                    <th>说明</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  <tr
                                    v-for="attempt in detailCache[item.id]!.retryAttempts!"
                                    :key="attempt.attempt"
                                  >
                                    <td class="tabular-nums">#{{ attempt.attempt }}</td>
                                    <td>
                                      {{
                                        modelRetryAttemptKindLabels[attempt.kind] ?? attempt.kind
                                      }}
                                    </td>
                                    <td class="tabular-nums">
                                      {{ attempt.httpStatus ?? '—' }} ·
                                      {{ formatDurationMs(attempt.durationMs) }}
                                    </td>
                                    <td class="tabular-nums">
                                      {{ formatAttemptTokens(attempt) }}
                                    </td>
                                    <td class="wrap-cell">
                                      <template v-if="attempt.note">{{ attempt.note }}</template>
                                      <template v-else-if="attempt.errorCategory">
                                        {{ modelErrorCategoryLabels[attempt.errorCategory] }}
                                      </template>
                                      <template v-else>正常完成</template>
                                    </td>
                                  </tr>
                                </tbody>
                              </table>
                            </div>
                          </div>

                          <!-- 5. 脱敏预览折叠区（仅存在 payloadPreview 时默认折叠显示） -->
                          <div v-if="detailCache[item.id]?.payloadPreview" class="preview-box">
                            <button
                              type="button"
                              class="preview-toggle"
                              :aria-expanded="openPreviews.has(item.id)"
                              @click.stop="togglePreviewOpen(item.id)"
                            >
                              <span class="preview-toggle-lead">
                                <UIcon
                                  :name="
                                    openPreviews.has(item.id)
                                      ? icons.chevronDown
                                      : icons.chevronRight
                                  "
                                  class="row-chevron-icon"
                                  aria-hidden="true"
                                />
                                <strong>脱敏内容预览</strong>
                                <span class="preview-toggle-hint">
                                  ≤ 2KB · 已清洗敏感串 · 不进入导出备份
                                </span>
                              </span>
                              <span class="status-tag is-warn">
                                {{
                                  detailCache[item.id]!.payloadPreview!.truncated
                                    ? '已截断'
                                    : '排障预览'
                                }}
                              </span>
                            </button>

                            <div v-if="openPreviews.has(item.id)" class="preview-content">
                              <div>
                                <div class="preview-label">请求摘要（脱敏）</div>
                                <pre class="preview-pre font-mono">{{
                                  detailCache[item.id]!.payloadPreview!.inputPreview || '（空）'
                                }}</pre>
                              </div>
                              <div>
                                <div class="preview-label">响应摘要（脱敏）</div>
                                <pre class="preview-pre font-mono">{{
                                  detailCache[item.id]!.payloadPreview!.outputPreview || '（空）'
                                }}</pre>
                              </div>
                            </div>
                          </div>
                        </div>
                      </td>
                    </tr>
                  </template>
                </tbody>
              </table>
            </div>

            <!-- 传统页码分页底栏 -->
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
                  @click="goToPage(logsData.page - 1)"
                >
                  上一页
                </UButton>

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
                  @click="goToPage(logsData.page + 1)"
                >
                  下一页
                </UButton>
              </div>
            </div>
          </template>
        </section>

        <!-- ==================== TAB 3：单价与保留设置 ==================== -->
        <section v-else class="tab-panel" aria-label="单价与保留设置">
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
                      v-if="configQuery.data.value?.previewExpiresAt && !configDirty"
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

            <!-- 右栏：本地模型单价表 -->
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
                    @click="addPricingRow"
                  >
                    添加模型
                  </UButton>
                </div>
              </div>

              <div class="cfg-price-body">
                <div class="table-scroll">
                  <table class="ledger-table is-compact is-pricing">
                    <thead>
                      <tr>
                        <th>模型名称</th>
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
                        <td>
                          <input
                            v-model="row.model"
                            type="text"
                            class="cell-input is-model font-mono"
                            placeholder="如 gpt-4o-mini"
                            aria-label="模型名称"
                            @input="markConfigDirty"
                          />
                        </td>
                        <td>
                          <select
                            v-model="row.modelKind"
                            class="cell-select"
                            aria-label="模型类别"
                            @change="markConfigDirty"
                          >
                            <option value="chat_llm">对话</option>
                            <option value="embedding">嵌入</option>
                          </select>
                        </td>
                        <td>
                          <select
                            v-model="row.currency"
                            class="cell-select"
                            aria-label="币种"
                            @change="markConfigDirty"
                          >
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
                            @input="markConfigDirty"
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
                            @input="markConfigDirty"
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
                            @input="markConfigDirty"
                          />
                          <span v-else class="text-muted-cell">—</span>
                        </td>
                        <td>
                          <UButton
                            type="button"
                            size="xs"
                            color="neutral"
                            variant="ghost"
                            :icon="icons.remove"
                            @click="removePricingRow(idx)"
                          >
                            删除
                          </UButton>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div class="cfg-save-foot">
                  <p class="cfg-desc">
                    修改单价仅对保存后新产生的调用生效，不回溯改写历史快照（内置参考价基准：{{
                      PRICING_PRESET_REFERENCE_DATE
                    }}）。
                  </p>
                  <UButton
                    type="button"
                    size="sm"
                    color="primary"
                    :icon="icons.save"
                    :loading="savingConfig"
                    class="shrink-0 whitespace-nowrap"
                    @click="saveConfig"
                  >
                    保存统计设置
                  </UButton>
                </div>
              </div>
            </div>
          </div>
        </section>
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
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  background: var(--ui-bg);
}

.usage-head {
  flex: none;
  background: var(--ui-bg);
  border-bottom: 1px solid var(--ui-border);
}

.head-main {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px 16px;
  padding: 16px 28px 12px;
}

.head-identity {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.head-identity h1 {
  margin: 0;
  font-size: 20px;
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
}

/* 二级下划线 Tab */
.subtabs {
  display: flex;
  align-items: stretch;
  gap: 4px;
  padding: 0 28px;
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

/* 滚动正文区 */
.usage-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}

.usage-canvas {
  padding: 20px 28px 48px;
}

.tab-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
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
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-bright);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.kpi-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--ui-text-muted);
}

.kpi-meta-note {
  color: var(--ui-text-dimmed);
}

.kpi-action-link {
  padding: 0;
  font-size: 12px;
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

.trend-svg {
  display: block;
  width: 100%;
  height: 212px;
}

.svg-grid-line {
  stroke: var(--ui-border);
  stroke-width: 1;
}

.svg-axis-label {
  font-size: 12px;
  fill: var(--ui-text-muted);
}

.svg-hit-zone {
  fill: transparent;
}

.svg-bar-group.is-hovered .svg-hit-zone {
  fill: color-mix(in srgb, var(--ui-bg-elevated) 55%, transparent);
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

/* 高密账本表格 */
.table-scroll {
  overflow-x: auto;
  border: 1px solid var(--ui-border);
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
  max-width: 132px;
}

.cell-ellipsis.is-model {
  max-width: 148px;
}

.cell-ellipsis.is-purpose {
  max-width: 148px;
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

.wrap-cell {
  white-space: normal;
}

.empty-cell {
  padding: 24px 12px;
  text-align: center;
  font-size: 13px;
  color: var(--ui-text-muted);
}

/* 行内手风琴展开面板 */
.detail-row > td {
  padding: 0;
  white-space: normal;
  background: var(--ui-bg-bright);
  border-bottom: 1px solid var(--ui-rule);
}

.exp-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 14px 16px 16px 22px;
  border-top: 1px dashed var(--ui-border-accented);
  border-left: 3px solid var(--ui-rule);
}

.exp-panel.is-err {
  border-left-color: var(--ui-error);
}

.exp-panel.is-warn {
  border-left-color: var(--ui-warning);
}

.exp-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 8px 12px;
  font-size: 12px;
  line-height: 1.5;
}

.exp-banner.is-err {
  border: 1px solid color-mix(in srgb, var(--ui-error) 40%, var(--ui-border));
  background: color-mix(in srgb, var(--ui-error) 10%, var(--ui-bg));
  color: var(--ui-error);
}

.exp-banner.is-warn {
  border: 1px solid color-mix(in srgb, var(--ui-warning) 42%, var(--ui-border));
  background: color-mix(in srgb, var(--ui-warning) 11%, var(--ui-bg));
  color: var(--ui-warning);
}

/* 双诊断条 */
.diag-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr);
  gap: 14px;
}

.diag-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px 12px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
}

.diag-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px 10px;
  font-size: 12px;
  color: var(--ui-text-muted);
}

.diag-head strong {
  color: var(--ui-text-highlighted);
}

.diag-bar {
  display: flex;
  width: 100%;
  height: 10px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-elevated);
}

.seg-ttft {
  background: var(--ui-warning);
}

.seg-gen,
.seg-out {
  background: var(--ui-primary);
}

.seg-err {
  background: var(--ui-error);
}

.seg-cache {
  background: var(--ui-success);
}

.seg-inp {
  background: var(--ui-border-accented);
}

.seg-reason {
  background: var(--ui-info);
}

.diag-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  font-size: 12px;
  color: var(--ui-text-muted);
}

.legend-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: 4px;
  vertical-align: middle;
}

.diag-missing-note {
  font-size: 12px;
  color: var(--ui-text-muted);
}

/* 两栏结构化元数据 */
.meta-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
  gap: 14px;
}

.meta-card {
  padding: 10px 12px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
}

.meta-title {
  padding-bottom: 6px;
  margin-bottom: 6px;
  border-bottom: 1px solid var(--ui-border);
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}

.kv-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 4px 0;
  border-bottom: 1px dashed var(--ui-border);
  font-size: 12px;
}

.kv-row:last-child {
  border-bottom: none;
}

.kv-k {
  flex: none;
  color: var(--ui-text-muted);
}

.kv-v {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  text-align: right;
  word-break: break-all;
}

.detail-err-note {
  margin: 0;
  font-size: 12px;
  color: var(--ui-error);
}

/* 重试时间线 */
.retry-box {
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
}

.retry-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
  font-size: 12px;
  font-weight: 600;
}

.retry-head-sub {
  font-weight: 400;
  color: var(--ui-text-muted);
}

/* 脱敏预览折叠区 */
.preview-box {
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
}

.preview-toggle {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 7px 12px;
  background: var(--ui-bg-muted);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.preview-toggle:hover {
  background: var(--ui-bg-elevated);
}

.preview-toggle-lead {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.preview-toggle-hint {
  color: var(--ui-text-muted);
}

.preview-content {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  padding: 10px 12px;
  border-top: 1px solid var(--ui-border);
}

.preview-label {
  font-size: 12px;
  color: var(--ui-text-muted);
}

.preview-pre {
  margin: 4px 0 0;
  padding: 8px 10px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-bright);
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 180px;
  overflow-y: auto;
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
  grid-template-columns: minmax(300px, 0.84fr) minmax(0, 1.66fr);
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
  padding: 12px 14px;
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
  width: 148px;
}

.cell-input.is-num {
  width: 62px;
  text-align: right;
}

.cfg-save-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
}

/* 响应式断点 */
@media (max-width: 1120px) {
  .kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .cfg-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 960px) {
  .two-col,
  .diag-grid,
  .meta-grid,
  .preview-content {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 639.98px) {
  .head-main,
  .subtabs,
  .usage-canvas {
    padding-inline: 14px;
  }
  .kpi-grid {
    grid-template-columns: 1fr;
  }
  .pill-btn,
  .search-box {
    height: 30px;
  }
  .search-box {
    width: 100%;
  }
  .exp-panel {
    padding: 12px;
  }
}
</style>
