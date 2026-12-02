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
import { computed, nextTick, onBeforeUnmount, reactive, ref, useId, watch, type Ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { useViewport } from '../composables/useViewport'
import { t, type WebMessageKey } from '../i18n'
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
  collectKnownModelNames,
  collectModelUsageConfigChanges,
  computeAxisLabelFlags,
  createModelUsageConfigSnapshot,
  formatBucketAxisLabel,
  formatBucketTooltipLabel,
  formatCompactTokens,
  formatCostMicros,
  formatDurationMs,
  formatEstimatedCostTotals,
  formatInteger,
  formatLogShortTime,
  formatPercent,
  validatePricingDraft,
  type ModelUsageConfigSnapshot,
  type PricingDraftRowInput,
} from '../modelUsage'
import { entryRoute } from '../routes'
import { formatTime } from '../time'
import ConsequenceModal from './ConsequenceModal.vue'
import ModelUsageLogDetailPanel from './ModelUsageLogDetailPanel.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import SettingsPaneShell from './SettingsPaneShell.vue'
import ReadFailureNote from './ui/ReadFailureNote.vue'
import SaveBar from './ui/SaveBar.vue'

type UsageSubTab = 'overview' | 'logs' | 'settings'
type KindFilter = 'all' | ModelKind
type ChartMetric = 'tokens' | 'calls' | 'cost'
type QuickPill = 'all' | 'error' | 'slow' | 'retried' | 'missing'
type UsageKey =
  Extract<WebMessageKey, `settings.usage.${string}`> extends `settings.usage.${infer K}` ? K : never

const u = (key: UsageKey, params?: Record<string, string | number>) =>
  t(`settings.usage.${key}`, params)
const kindLabel = (kind: ModelKind) => (kind === 'chat_llm' ? u('kindChat') : u('kindEmbedding'))
const fmtCalls = (n: number) => u('callsCountShort', { count: formatInteger(n) })
const fmtAvgLatency = (ms: number | null) =>
  u('avgLatencyShort', { duration: formatDurationMs(ms) })
const fmtFailed = (n: number | string) => u('failedCallsCount', { count: n })
const fmtTokensCompact = (n: number) => u('detail.tokenCount', { count: formatCompactTokens(n) })
const fmtCacheRate = (r: number) => u('cacheRateShort', { rate: formatPercent(r, 0) })
const fmtInput = (n: number | null) => u('kpiInput', { count: n !== null ? formatInteger(n) : '—' })
const fmtOutput = (n: number | null) =>
  u('kpiOutput', { count: n !== null ? formatInteger(n) : '—' })
const fmtCachedParen = (n: number) => u('cachedCountParen', { count: formatInteger(n) })
const fmtReasonParen = (n: number) => u('reasoningCountParen', { count: formatInteger(n) })
const fmtParenInt = (n: number) => u('parenValue', { value: formatInteger(n) })
const QUICK_PILLS: readonly { value: QuickPill; key: UsageKey }[] = [
  { value: 'all', key: 'filterAll' },
  { value: 'error', key: 'filterError' },
  { value: 'slow', key: 'filterSlow' },
  { value: 'retried', key: 'filterRetried' },
  { value: 'missing', key: 'filterMissingTokens' },
]

const choiceItems = <T extends string>(pairs: readonly (readonly [T, UsageKey])[]) =>
  computed(() => pairs.map(([value, key]) => ({ value, label: u(key) })))
const rangeChoiceItems = choiceItems<ModelUsageRange>([
  ['24h', 'range24h'],
  ['7d', 'range7d'],
  ['30d', 'range30d'],
  ['90d', 'range90d'],
])
const kindChoiceItems = choiceItems<KindFilter>([
  ['all', 'filterAll'],
  ['chat_llm', 'kindChat'],
  ['embedding', 'kindEmbedding'],
])
const metricChoiceItems = choiceItems<ChartMetric>([
  ['tokens', 'metricTokens'],
  ['calls', 'metricCalls'],
  ['cost', 'metricCost'],
])
const PAGE_SIZE_CHOICE_ITEMS = (['20', '50', '100'] as const).map((v) => ({ value: v, label: v }))
const retentionChoiceItems = choiceItems<'7' | '30' | '90'>([
  ['7', 'retention7d'],
  ['30', 'retention30d'],
  ['90', 'retention90d'],
])
const previewHoursChoiceItems = choiceItems<'6' | '24' | '72' | 'none'>([
  ['6', 'previewHours6'],
  ['24', 'previewHours24'],
  ['72', 'previewHours72'],
  ['none', 'previewHoursNone'],
])
const pricingKindItems = choiceItems<ModelKind>([
  ['chat_llm', 'kindChat'],
  ['embedding', 'kindEmbedding'],
])
const PRICING_CURRENCY_ITEMS = (['USD', 'CNY'] as const).map((v) => ({ value: v, label: v }))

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
const pricingModelDatalistId = `${tabIdPrefix}-pricing-models`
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

const shellRef = ref<{ scrollEl: HTMLElement | null } | null>(null)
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

function observeElementWidth(elRef: Ref<HTMLElement | null>, widthRef: Ref<number>) {
  watch(elRef, (el, _prev, onCleanup) => {
    if (!el) return
    const sync = () => {
      if (el.clientWidth > 0) widthRef.value = el.clientWidth
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    onCleanup(() => ro.disconnect())
  })
}
observeElementWidth(usageCanvasRef, usageCanvasWidth)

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
  const rangeLabel = modelUsageRangeLabels[range.value]
  if (!s) return u('subtitleRangeOnly', { range: rangeLabel })
  const parts = [
    u('subtitleCallsSummary', { range: rangeLabel, calls: formatInteger(s.totalCalls) }),
  ]
  if (s.totalCalls > 0 && usageCoverageRate.value !== null) {
    const rate = formatPercent(usageCoverageRate.value)
    parts.push(
      s.usageMissingCalls > 0
        ? u('subtitleCoverageWithMissing', { rate, missing: s.usageMissingCalls })
        : u('subtitleCoverage', { rate }),
    )
  }
  if (overview.value?.source === 'daily') parts.push(u('sourceDaily'))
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
  return formatEstimatedCostTotals(s.estimatedCosts) ?? '—'
})

const totalPricedCalls = computed(() =>
  summary.value ? summary.value.estimatedCosts.reduce((sum, item) => sum + item.pricedCalls, 0) : 0,
)
const kpiTokenSummary = computed(() => {
  const s = summary.value
  if (!s || s.totalTokens <= 0) return ''
  const input =
    s.cacheHitRate !== null && s.cachedPromptTokens > 0
      ? u('kpiInputWithCache', {
          count: formatCompactTokens(s.promptTokens),
          rate: formatPercent(s.cacheHitRate, 0),
        })
      : u('kpiInput', { count: formatCompactTokens(s.promptTokens) })
  const parts = [input, u('kpiOutput', { count: formatCompactTokens(s.completionTokens) })]
  if (s.reasoningTokens > 0)
    parts.push(u('kpiReasoning', { count: formatCompactTokens(s.reasoningTokens) }))
  return parts.join(' · ')
})
const kpiAvgTtftText = computed(() =>
  summary.value
    ? u('kpiAvgAndTtft', {
        avg: formatDurationMs(summary.value.avgDurationMs),
        ttft: formatDurationMs(summary.value.avgTtftMs),
      })
    : '',
)
const pricedCallsText = computed(() =>
  summary.value
    ? u('pricedCallsRatio', {
        priced: formatInteger(totalPricedCalls.value),
        total: formatInteger(summary.value.totalCalls),
      })
    : '',
)
const pagerSummaryText = computed(() =>
  logsData.value
    ? u('pagerSummary', {
        total: formatInteger(logsData.value.total),
        page: logsData.value.page,
        totalPages: logsData.value.totalPages,
      })
    : '',
)
const pagerMobilePosText = computed(() =>
  logsData.value
    ? u('pagerMobilePos', { page: logsData.value.page, totalPages: logsData.value.totalPages })
    : '',
)

// ===== 趋势图纯 SVG 计算（零外部图表库、按容器实宽 1:1 渲染并跟随纸墨浅/深色令牌） =====
const chartStageRef = ref<HTMLElement | null>(null)
const chartStageWidth = ref(840)
observeElementWidth(chartStageRef, chartStageWidth)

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
    const label =
      chartMetric.value === 'tokens'
        ? formatCompactTokens(value)
        : chartMetric.value === 'calls'
          ? formatInteger(value)
          : formatCostMicros(Math.round(value), primaryChartCurrency.value)
    return { ratio, y: PAD_T + height * (1 - ratio), label }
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
    let barTitle: string
    let readout: string

    if (chartMetric.value === 'tokens') {
      inputH = (b.promptTokens / max) * height
      outputH = (b.completionTokens / max) * height
      topY = PAD_T + height - inputH - outputH
      const p = {
        label: tooltipLabel,
        input: formatInteger(b.promptTokens),
        output: formatInteger(b.completionTokens),
      }
      ariaSummary = u('chartAriaTokens', p)
      barTitle = u('chartTitleTokens', p)
      readout = u('chartReadoutTokens', p)
    } else if (chartMetric.value === 'calls') {
      singleH = (b.totalCalls / max) * height
      topY = PAD_T + height - singleH
      const p = { label: tooltipLabel, calls: formatInteger(b.totalCalls) }
      ariaSummary = u('chartAriaCalls', p)
      barTitle = u('chartTitleCalls', p)
      readout = u('chartReadoutCalls', p)
    } else {
      singleH = (bucketCostMicros(b) / max) * height
      topY = PAD_T + height - singleH
      const p = {
        label: tooltipLabel,
        cost: formatCostMicros(bucketCostMicros(b), primaryChartCurrency.value),
      }
      ariaSummary = u('chartAriaCost', p)
      barTitle = u('chartReadoutCost', p)
      readout = barTitle
    }
    const errorTitle = u('chartTitleErrors', { label: tooltipLabel, count: b.errorCalls })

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
      barTitle,
      readout,
      errorTitle,
    }
  })
})

const activeBar = computed(() => {
  const idx = hoveredBucketIdx.value ?? selectedBucketIdx.value
  return idx === null ? null : (chartBars.value[idx] ?? null)
})

const chartHeadingText = computed(() => {
  if (chartMetric.value === 'tokens') return u('chartHeadingTokens')
  if (chartMetric.value === 'calls') return u('chartHeadingCalls')
  return u('chartHeadingCost')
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

function onOverviewFilterChange() {
  hoveredBucketIdx.value = null
  selectedBucketIdx.value = null
  resetPagination(true)
}

const rangeModel = computed<ModelUsageRange>({
  get: () => range.value,
  set: (next) => {
    if (range.value === next) return
    range.value = next
    onOverviewFilterChange()
  },
})

const kindModel = computed<KindFilter>({
  get: () => kindFilter.value,
  set: (next) => {
    if (kindFilter.value === next) return
    kindFilter.value = next
    onOverviewFilterChange()
  },
})

const pageSizeModel = computed<'20' | '50' | '100'>({
  get: () => String(pageSize.value) as '20' | '50' | '100',
  set: (next) => changePageSize(Number(next)),
})

const retentionDaysModel = computed<'7' | '30' | '90'>({
  get: () => String(retentionDaysDraft.value) as '7' | '30' | '90',
  set: (next) => (retentionDaysDraft.value = Number(next) as ModelUsageRetentionDays),
})

const previewHoursModel = computed<'6' | '24' | '72' | 'none'>({
  get: () =>
    previewHoursDraft.value === null
      ? 'none'
      : (String(previewHoursDraft.value) as '6' | '24' | '72'),
  set: (next) => (previewHoursDraft.value = next === 'none' ? null : Number(next)),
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
    const value = modelCallPurposeLabels[purposeFilter.value] ?? purposeFilter.value
    chips.push({ key: 'purpose', label: u('chipPurpose', { value }) })
  }
  if (modelFilter.value)
    chips.push({ key: 'model', label: u('chipModel', { value: modelFilter.value }) })
  if (dreamRunIdFilter.value)
    chips.push({
      key: 'dreamRunId',
      label: u('chipOrganizeRun', { value: dreamRunIdFilter.value }),
    })
  if (jobIdFilter.value)
    chips.push({ key: 'jobId', label: u('chipJob', { value: jobIdFilter.value }) })
  if (entryShortIdFilter.value)
    chips.push({ key: 'entryShortId', label: u('chipEntry', { value: entryShortIdFilter.value }) })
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
    } else if (shellRef.value?.scrollEl) {
      shellRef.value.scrollEl.scrollTop = 0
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
    detailErrors[id] = err instanceof ApiError ? err.message : u('loadDetailFailed')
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
    toast.add({ title: u('requestIdCopied', { id: requestId }), color: 'success' })
  } catch {
    toast.add({ title: u('copyFailed'), color: 'error' })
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
  inputPerMillion: string
  cachedInputPerMillion: string
  outputPerMillion: string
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

function addPricingRow() {
  pricingDraft.value.push({
    key: nextRowKey(),
    model: '',
    modelKind: 'chat_llm',
    currency: 'USD',
    inputPerMillion: '0',
    cachedInputPerMillion: '',
    outputPerMillion: '0',
  })
}

function removePricingRow(idx: number) {
  pricingDraft.value.splice(idx, 1)
}

const knownModelNames = computed(() =>
  collectKnownModelNames(modelsSettingsQuery.data.value, overview.value?.byModel),
)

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
    for (const key of Object.keys(detailCache)) {
      delete detailCache[key]
    }
    collapseAllRows()
    toast.add({ title: u('configSaved'), color: 'success' })
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: ['model-usage-overview'] }),
      queryClient.invalidateQueries({ queryKey: ['model-usage-timeseries'] }),
      queryClient.invalidateQueries({ queryKey: ['model-usage-logs'] }),
    ])
  } catch (err) {
    toast.add({
      title: err instanceof ApiError ? err.message : u('configSaveFailed'),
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
const purgeConsequences = computed(() => [
  u('purgeConsequence1'),
  u('purgeConsequence2'),
  u('purgeConsequence3'),
])

async function confirmPurgeLogs() {
  purging.value = true
  purgeError.value = null
  try {
    const res = await api.purgeModelUsage({})
    purgeOpen.value = false
    toast.add({
      title: u('purgeSuccess', {
        logs: formatInteger(res.deletedLogs),
        daily: formatInteger(res.deletedDaily),
      }),
      color: 'success',
    })
    await refreshAll()
  } catch (err) {
    purgeError.value = err instanceof ApiError ? err.message : u('purgeFailed')
  } finally {
    purging.value = false
  }
}
</script>

<template>
  <SettingsPaneShell
    ref="shellRef"
    :title="u('title')"
    canvas-max="1320px"
    container-name="usage-scroll"
    stack-class=""
    :show-save-bar="activeTab === 'settings' && Boolean(configQuery.data.value)"
    :save-bar-idle="!configDirty && !savingConfig && !configValidationProblem"
  >
    <template #status>
      <span class="tabular-nums">{{ subtitleText }}</span>
    </template>

    <template #actions>
      <SegmentedChoice
        v-model="rangeModel"
        :items="rangeChoiceItems"
        :label="u('rangeAria')"
        compact
      />

      <SegmentedChoice
        v-model="kindModel"
        :items="kindChoiceItems"
        :label="u('kindAria')"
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
        {{ t('common.refresh') }}
      </UButton>
    </template>

    <template #tabs>
      <nav class="subtabs" role="tablist" :aria-label="u('subtabsAria')">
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
          <span>{{ u('tabOverview') }}</span>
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
          <span>{{ u('tabLogs') }}</span>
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
          <span>{{ u('tabSettings') }}</span>
          <span
            v-if="configDirty"
            class="subtab-unsaved tabular-nums"
            :title="u('unsavedTitle', { count: configChanges.length })"
            :aria-label="u('unsavedAria', { count: configChanges.length })"
          >
            <span class="subtab-unsaved-dot" aria-hidden="true" />
            <span>{{ configChanges.length }}</span>
          </span>
        </button>
      </nav>
    </template>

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
          :fallback="u('loadOverviewFailed')"
        />

        <template v-else>
          <!-- 4 张 1px 墨线 KPI 卡片 -->
          <div class="kpi-grid tabular-nums">
            <article class="kpi-card">
              <div class="kpi-label">
                <span>{{ u('metricCalls') }}</span>
                <span class="kpi-meta-note">
                  {{ kindFilter === 'all' ? u('allModels') : modelKindLabels[kindFilter] }}
                </span>
              </div>
              <div class="kpi-val">{{ summary ? formatInteger(summary.totalCalls) : '—' }}</div>
              <div class="kpi-sub">
                <template v-if="summary && summary.totalCalls > 0">
                  {{ u('successRateLabel') }}
                  <strong class="tone-ok">{{ formatPercent(summary.successRate) }}</strong>
                  ·
                  <button
                    v-if="summary.errorCalls > 0"
                    type="button"
                    class="inline-err-link"
                    @click="jumpToErrorLogs"
                  >
                    {{ fmtFailed(formatInteger(summary.errorCalls)) }}
                  </button>
                  <span v-else>{{ fmtFailed(0) }}</span>
                </template>
                <span v-else>{{ u('noCallsInRange') }}</span>
              </div>
            </article>

            <article class="kpi-card">
              <div class="kpi-label">
                <span>{{ u('kpiTotalTokens') }}</span>
                <span
                  v-if="usageCoverageRate !== null"
                  :class="usageCoverageRate < 1 ? 'tone-warn' : 'tone-ok'"
                >
                  {{ u('coverageRate', { rate: formatPercent(usageCoverageRate) }) }}
                </span>
              </div>
              <div class="kpi-val">
                {{ summary ? formatCompactTokens(summary.totalTokens) : '—' }}
              </div>
              <div class="kpi-sub">
                <template v-if="kpiTokenSummary">{{ kpiTokenSummary }}</template>
                <span v-else>{{ u('noReportedTokens') }}</span>
              </div>
            </article>

            <article class="kpi-card">
              <div class="kpi-label">
                <span>{{
                  overview?.source === 'daily' ? u('kpiAvgLatency') : u('kpiP95Latency')
                }}</span>
                <span class="kpi-meta-note">
                  {{ overview?.source === 'daily' ? u('sourceDaily') : u('sourceLogs') }}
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
                  {{ u('dailyOnlyAvgLatency') }}
                </template>
                <template v-else-if="summary && summary.totalCalls > 0">{{
                  kpiAvgTtftText
                }}</template>
                <span v-else>{{ u('noLatencySamples') }}</span>
              </div>
            </article>

            <article class="kpi-card">
              <div class="kpi-label">
                <span>{{ u('metricCost') }}</span>
              </div>
              <div class="kpi-val">{{ totalCostText }}</div>
              <div class="kpi-sub kpi-sub-cost">
                <span v-if="summary && totalPricedCalls > 0">{{ pricedCallsText }}</span>
                <span v-else>{{ u('noPricingConfiguredShort') }}</span>
                <button
                  type="button"
                  class="kpi-action-link text-primary"
                  @click="activeTab = 'settings'"
                >
                  {{ u('managePricing') }}
                </button>
              </div>
            </article>
          </div>

          <!-- 全宽消耗趋势图（纯手写 SVG，按容器实宽动态绘制，支持触屏与键盘点选） -->
          <div class="k-card">
            <div class="k-card-head">
              <span>{{ chartHeadingText }}</span>
              <SegmentedChoice
                v-model="chartMetric"
                :items="metricChoiceItems"
                :label="u('chartMetricAria')"
                compact
              />
            </div>

            <div class="chart-body">
              <div class="chart-meta-bar">
                <div class="chart-legend">
                  <template v-if="chartMetric === 'tokens'">
                    <span class="chart-legend-item">
                      <span class="chart-legend-swatch is-input" aria-hidden="true" />
                      <span>{{ u('input') }}</span>
                    </span>
                    <span class="chart-legend-item">
                      <span class="chart-legend-swatch is-primary" aria-hidden="true" />
                      <span>{{ u('output') }}</span>
                    </span>
                  </template>
                  <span v-else-if="chartMetric === 'calls'" class="chart-legend-item">
                    <span class="chart-legend-swatch is-primary" aria-hidden="true" />
                    <span>{{ u('metricCalls') }}</span>
                  </span>
                  <span v-else class="chart-legend-item">
                    <span class="chart-legend-swatch is-primary" aria-hidden="true" />
                    <span>{{ u('metricCost') }}</span>
                    <span v-if="hasMultiCurrency" class="chart-legend-note">
                      {{ u('primaryCurrencyNote', { currency: primaryChartCurrency }) }}
                    </span>
                  </span>
                  <span class="chart-legend-item">
                    <span class="chart-legend-swatch is-err" aria-hidden="true" />
                    <span>{{ u('legendFailed') }}</span>
                  </span>
                </div>

                <span class="chart-hover-readout tabular-nums" aria-live="polite">
                  <template v-if="activeBar">
                    {{ activeBar.readout }}
                    <template v-if="activeBar.bucket.errorCalls > 0">
                      ·
                      <strong class="tone-err">{{ fmtFailed(activeBar.bucket.errorCalls) }}</strong>
                    </template>
                  </template>
                </span>
              </div>

              <div ref="chartStageRef" class="chart-stage">
                <div v-if="timeseriesQuery.isPending.value" class="empty-cell">
                  {{ u('loadingTrend') }}
                </div>
                <div v-else-if="!chartHasData" class="empty-cell">
                  {{ u('emptyTrend') }}
                </div>
                <svg
                  v-else
                  class="trend-svg tabular-nums"
                  :viewBox="`0 0 ${svgW} ${svgH}`"
                  :style="{ height: `${svgH}px` }"
                  role="img"
                  :aria-label="u('chartAria')"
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
                        <title>{{ bar.barTitle }}</title>
                      </rect>
                      <rect
                        v-if="bar.outputH > 0"
                        :x="bar.x"
                        :y="bar.topY"
                        :width="bar.barW"
                        :height="bar.outputH"
                        class="svg-bar-output"
                      >
                        <title>{{ bar.barTitle }}</title>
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
                      <title>{{ bar.barTitle }}</title>
                    </rect>
                    <!-- 失败时段标记 -->
                    <rect
                      v-if="bar.bucket.errorCalls > 0"
                      :x="bar.cx - 4"
                      :y="Math.max(4, bar.topY - 9)"
                      width="8"
                      height="4"
                      class="svg-err-mark"
                    >
                      <title>{{ bar.errorTitle }}</title>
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
            <div class="k-card">
              <div class="k-card-head">
                <span>{{ u('byPurposeTitle') }}</span>
              </div>
              <div class="table-scroll is-borderless breakdown-table-wrap">
                <table class="k-table is-compact">
                  <thead>
                    <tr>
                      <th>{{ u('colPurpose') }}</th>
                      <th>{{ u('colCalls') }}</th>
                      <th>{{ u('colTokens') }}</th>
                      <th>{{ u('colShare') }}</th>
                      <th>{{ u('colAvgLatency') }}</th>
                      <th>{{ u('colCost') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-if="!overview?.byPurpose.length">
                      <td colspan="6" class="empty-cell">
                        {{ u('emptyByPurpose') }}
                      </td>
                    </tr>
                    <tr
                      v-for="row in overview?.byPurpose ?? []"
                      :key="row.purpose"
                      class="is-clickable"
                      role="button"
                      tabindex="0"
                      :aria-label="
                        u('filterLogsByPurposeAria', {
                          purpose: modelCallPurposeLabels[row.purpose] ?? row.purpose,
                        })
                      "
                      @click="jumpToPurposeLogs(row.purpose)"
                      @keydown.enter.prevent="jumpToPurposeLogs(row.purpose)"
                      @keydown.space.prevent="jumpToPurposeLogs(row.purpose)"
                    >
                      <td>{{ modelCallPurposeLabels[row.purpose] ?? row.purpose }}</td>
                      <td class="tabular-nums">
                        {{ formatInteger(row.totalCalls)
                        }}<span v-if="row.errorCalls > 0" class="tone-err">{{
                          u('failedCallsParen', { count: row.errorCalls })
                        }}</span>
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
                  {{ u('emptyByPurpose') }}
                </div>
                <button
                  v-for="row in overview?.byPurpose ?? []"
                  :key="`m-p:${row.purpose}`"
                  type="button"
                  class="breakdown-mobile-row tabular-nums"
                  @click="jumpToPurposeLogs(row.purpose)"
                >
                  <span class="bm-top">
                    <strong class="k-truncate bm-title">
                      {{ modelCallPurposeLabels[row.purpose] ?? row.purpose }}
                    </strong>
                    <span class="bm-cost">{{ formatBreakdownCost(row) }}</span>
                  </span>
                  <span class="bm-sub">
                    <span>
                      {{ fmtCalls(row.totalCalls)
                      }}<span v-if="row.errorCalls > 0" class="tone-err">{{
                        u('failedCallsParen', { count: row.errorCalls })
                      }}</span>
                    </span>
                    <span>
                      {{
                        u('tokensWithShare', {
                          tokens: formatCompactTokens(row.totalTokens),
                          share: purposeShareText(row.totalTokens),
                        })
                      }}
                    </span>
                    <span>{{ fmtAvgLatency(row.avgDurationMs) }}</span>
                  </span>
                </button>
              </div>
            </div>

            <div class="k-card">
              <div class="k-card-head">
                <span>{{ u('byModelTitle') }}</span>
              </div>
              <div class="table-scroll is-borderless breakdown-table-wrap">
                <table class="k-table is-compact is-tight">
                  <thead>
                    <tr>
                      <th>{{ u('colModel') }}</th>
                      <th>{{ u('colType') }}</th>
                      <th>{{ u('colCalls') }}</th>
                      <th>{{ u('colTokens') }}</th>
                      <th>{{ u('colCacheRate') }}</th>
                      <th>{{ u('colAvgLatency') }}</th>
                      <th>{{ u('colCost') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-if="!overview?.byModel.length">
                      <td colspan="7" class="empty-cell">{{ u('emptyByModel') }}</td>
                    </tr>
                    <tr
                      v-for="row in overview?.byModel ?? []"
                      :key="`${row.modelKind}:${row.model}`"
                      class="is-clickable"
                      role="button"
                      tabindex="0"
                      :aria-label="u('filterLogsByModelAria', { model: row.model })"
                      @click="jumpToModelLogs(row.model)"
                      @keydown.enter.prevent="jumpToModelLogs(row.model)"
                      @keydown.space.prevent="jumpToModelLogs(row.model)"
                    >
                      <td class="font-mono cell-ellipsis is-model-sm" :title="row.model">
                        {{ row.model }}
                      </td>
                      <td>{{ kindLabel(row.modelKind) }}</td>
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
                <div v-if="!overview?.byModel.length" class="empty-cell">
                  {{ u('emptyByModel') }}
                </div>
                <button
                  v-for="row in overview?.byModel ?? []"
                  :key="`m-m:${row.modelKind}:${row.model}`"
                  type="button"
                  class="breakdown-mobile-row tabular-nums"
                  @click="jumpToModelLogs(row.model)"
                >
                  <span class="bm-top">
                    <span class="bm-model-lead">
                      <strong class="k-truncate bm-model font-mono" :title="row.model">{{
                        row.model
                      }}</strong>
                      <span class="k-tag">{{ kindLabel(row.modelKind) }}</span>
                    </span>
                    <span class="bm-cost">{{ formatBreakdownCost(row) }}</span>
                  </span>
                  <span class="bm-sub">
                    <span>{{ fmtCalls(row.totalCalls) }}</span>
                    <span>{{ fmtTokensCompact(row.totalTokens) }}</span>
                    <span v-if="row.modelKind === 'chat_llm' && row.cacheHitRate !== null">
                      {{ fmtCacheRate(row.cacheHitRate) }}
                    </span>
                    <span>{{ fmtAvgLatency(row.avgDurationMs) }}</span>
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
          <div class="filter-left" role="group" :aria-label="u('quickFiltersAria')">
            <button
              v-for="pill in QUICK_PILLS"
              :key="pill.value"
              type="button"
              class="k-chip filter-pill"
              :class="{ 'is-active': quickPill === pill.value }"
              :aria-pressed="quickPill === pill.value"
              @click="selectQuickPill(pill.value)"
            >
              <span>{{ u(pill.key) }}</span>
              <span
                v-if="pill.value === 'error' && summary && summary.errorCalls > 0"
                class="pill-err-num tabular-nums"
              >
                {{ formatInteger(summary.errorCalls) }}
              </span>
            </button>
          </div>

          <div class="filter-right">
            <UInput
              v-model="searchInput"
              size="sm"
              :icon="icons.search"
              :placeholder="u('searchPlaceholder')"
              :aria-label="u('searchAria')"
              :ui="{ base: searchInput ? 'text-[13px]/5 pe-8' : 'text-[13px]/5' }"
              class="log-search-input"
            >
              <template v-if="searchInput" #trailing>
                <UButton
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="link"
                  :icon="icons.cancel"
                  :aria-label="u('clearSearchAria')"
                  @click="searchInput = ''"
                />
              </template>
            </UInput>
          </div>
        </div>

        <!-- 激活筛选芯片条 -->
        <div v-if="activeFilterChips.length > 0" class="active-chips">
          <span class="text-muted">{{ u('activeFiltersLabel') }}</span>
          <button
            v-for="chip in activeFilterChips"
            :key="chip.key"
            type="button"
            class="k-filter-pill is-clickable"
            @click="clearFilterKey(chip.key)"
          >
            <span class="k-truncate k-filter-pill-text">{{ chip.label }}</span>
            <UIcon :name="icons.cancel" class="k-icon-12 k-filter-pill-x" aria-hidden="true" />
          </button>
          <UButton
            type="button"
            size="xs"
            color="neutral"
            variant="ghost"
            :icon="icons.filterX"
            class="shrink-0 whitespace-nowrap"
            @click="clearAllActiveFilters"
          >
            {{ t('common.clearFilters') }}
          </UButton>
        </div>

        <ReadFailureNote
          v-if="logsQuery.isError.value"
          :query="logsQuery"
          :fallback="u('loadLogsFailed')"
        />

        <template v-else>
          <!-- 移动端与窄容器：全宽紧凑日志卡片列表 + 卡内 100% 宽度手风琴展开 -->
          <div
            v-if="useCompactLogCards"
            class="k-card log-card-list"
            role="list"
            :aria-label="u('logsListAria')"
          >
            <div v-if="logsQuery.isPending.value" class="empty-cell">
              {{ u('loadingLogs') }}
            </div>
            <div v-else-if="!logsData?.items.length" class="empty-cell">
              {{ u('emptyLogs') }}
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
                        class="k-tag tabular-nums"
                        :class="{
                          'is-ok': item.status === 'ok',
                          'is-err': item.status === 'error',
                          'is-neutral': item.status === 'cancelled',
                        }"
                      >
                        {{ statusBadgeLabel(item) }}
                      </span>
                      <span
                        class="k-truncate log-card-purpose"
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
                        :name="expandedRowIds.has(item.id) ? icons.chevronDown : icons.chevronRight"
                        class="k-icon-14 k-icon-muted"
                        aria-hidden="true"
                      />
                    </span>
                  </div>

                  <div class="log-card-r2">
                    <span class="k-truncate log-card-model font-mono" :title="item.requestedModel">
                      {{ item.requestedModel }}
                    </span>
                    <span class="log-card-metrics tabular-nums">
                      <span>{{ formatDurationMs(item.durationMs) }}</span>
                      <template
                        v-if="formatCostMicros(item.estimatedCostMicros, item.costCurrency) !== '—'"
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
                        {{ u('filterMissingTokens') }}
                      </span>
                      <template v-else>
                        <span>
                          {{ fmtInput(item.promptTokens)
                          }}<span
                            v-if="item.cachedPromptTokens && item.cachedPromptTokens > 0"
                            class="tone-ok"
                            >{{ fmtCachedParen(item.cachedPromptTokens) }}</span
                          >
                        </span>
                        <span class="metric-dot" aria-hidden="true">·</span>
                        <span>
                          {{ fmtOutput(item.completionTokens)
                          }}<span
                            v-if="item.reasoningTokens && item.reasoningTokens > 0"
                            class="tone-info"
                            >{{ fmtReasonParen(item.reasoningTokens) }}</span
                          >
                        </span>
                      </template>
                    </span>
                  </div>
                </div>

                <div v-if="item.entryShortIds.length > 0" class="log-card-refs-bar">
                  <span class="log-card-refs-label">{{ u('relatedMemories') }}</span>
                  <span class="log-card-refs font-mono tabular-nums">
                    <RouterLink
                      :to="entryRoute(item.entryShortIds[0]!)"
                      class="k-tag is-info is-clickable"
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
            <table class="k-table is-compact is-tight">
              <thead>
                <tr>
                  <th class="col-chevron" :aria-label="u('colExpandAria')" />
                  <th>{{ u('colTime') }}</th>
                  <th>{{ u('colStatus') }}</th>
                  <th>{{ u('colPurposeStage') }}</th>
                  <th>{{ u('colModel') }}</th>
                  <th>{{ u('colInputCached') }}</th>
                  <th>{{ u('colOutputReasoning') }}</th>
                  <th>{{ u('colDurationTtft') }}</th>
                  <th>{{ u('metricCost') }}</th>
                  <th>{{ u('colRelations') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-if="logsQuery.isPending.value">
                  <td colspan="10" class="empty-cell">{{ u('loadingLogs') }}</td>
                </tr>
                <tr v-else-if="!logsData?.items.length">
                  <td colspan="10" class="empty-cell">{{ u('emptyLogs') }}</td>
                </tr>

                <template v-for="item in logsData?.items ?? []" :key="item.id">
                  <tr
                    class="log-row is-clickable"
                    :class="{ 'is-open': expandedRowIds.has(item.id) }"
                    tabindex="0"
                    :aria-expanded="expandedRowIds.has(item.id)"
                    @click="toggleRowExpand(item)"
                    @keydown.enter.self.prevent="toggleRowExpand(item)"
                    @keydown.space.self.prevent="toggleRowExpand(item)"
                  >
                    <td class="col-chevron">
                      <UIcon
                        :name="expandedRowIds.has(item.id) ? icons.chevronDown : icons.chevronRight"
                        class="k-icon-14 k-icon-muted"
                        aria-hidden="true"
                      />
                    </td>
                    <td class="tabular-nums text-muted-cell" :title="formatTime(item.createdAt)">
                      {{ formatLogShortTime(item.createdAt) }}
                    </td>
                    <td>
                      <span
                        class="k-tag tabular-nums"
                        :class="{
                          'is-ok': item.status === 'ok',
                          'is-err': item.status === 'error',
                          'is-neutral': item.status === 'cancelled',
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
                      <span v-if="item.usageStatus === 'missing'" class="tone-warn">
                        {{ u('notReported') }}
                      </span>
                      <template v-else-if="item.promptTokens !== null">
                        {{ formatInteger(item.promptTokens)
                        }}<span
                          v-if="item.cachedPromptTokens && item.cachedPromptTokens > 0"
                          class="tone-ok"
                          >{{ fmtParenInt(item.cachedPromptTokens) }}</span
                        >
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
              <span>{{ pagerSummaryText }}</span>
              <div class="page-size-group">
                <span class="page-size-label">{{ u('perPage') }}</span>
                <SegmentedChoice
                  v-model="pageSizeModel"
                  :items="PAGE_SIZE_CHOICE_ITEMS"
                  :label="u('perPageAria')"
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
                {{ u('prevPage') }}
              </UButton>

              <span class="pager-mobile-pos tabular-nums">{{ pagerMobilePosText }}</span>

              <div class="pager-numbers">
                <template v-for="(item, idx) in paginationItems" :key="`${item}-${idx}`">
                  <span v-if="item === 'ellipsis'" class="pager-ellipsis" aria-hidden="true"
                    >…</span
                  >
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
                {{ u('nextPage') }}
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
          :fallback="u('loadConfigFailed')"
        />

        <div v-else class="cfg-grid">
          <!-- 左栏：保留期、排障内容预览与清空日志 -->
          <div class="k-card">
            <div class="k-card-head">
              <span>{{ u('retentionCardTitle') }}</span>
            </div>

            <div class="cfg-sec">
              <div class="cfg-block">
                <div class="cfg-label">{{ u('retentionLabel') }}</div>
                <SegmentedChoice
                  v-model="retentionDaysModel"
                  :items="retentionChoiceItems"
                  :label="u('retentionLabel')"
                  compact
                />
                <p class="cfg-desc">{{ u('retentionDesc') }}</p>
              </div>

              <div class="cfg-block cfg-divider">
                <div class="cfg-row">
                  <div class="cfg-row-copy">
                    <div class="cfg-label">{{ u('previewTitle') }}</div>
                    <p class="cfg-desc">{{ u('previewDesc') }}</p>
                  </div>
                  <div class="preview-switch-wrap">
                    <span class="preview-switch-state" :class="{ 'is-on': capturePreviewDraft }">
                      {{ capturePreviewDraft ? u('stateEnabled') : u('stateDisabled') }}
                    </span>
                    <USwitch v-model="capturePreviewDraft" :aria-label="u('previewTitle')" />
                  </div>
                </div>

                <div v-if="capturePreviewDraft" class="preview-expire-box">
                  <div class="preview-expire-row">
                    <span>{{ u('autoOffDurationColon') }}</span>
                    <SegmentedChoice
                      v-model="previewHoursModel"
                      :items="previewHoursChoiceItems"
                      :label="u('autoOffDurationAria')"
                      compact
                    />
                  </div>
                  <p
                    v-if="configQuery.data.value?.previewExpiresAt && !previewPolicyDirty"
                    class="preview-expire-note tabular-nums"
                  >
                    {{
                      u('previewExpiresAt', {
                        time: formatTime(configQuery.data.value.previewExpiresAt),
                      })
                    }}
                  </p>
                </div>
              </div>

              <div class="cfg-block cfg-divider">
                <div class="cfg-row">
                  <div class="cfg-row-copy">
                    <div class="cfg-label tone-err">{{ u('purgeTitle') }}</div>
                    <p class="cfg-desc">{{ u('purgeDesc') }}</p>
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
                    {{ u('purgeButton') }}
                  </UButton>
                </div>
              </div>
            </div>
          </div>

          <!-- 右栏：模型单价表（移动端自动切换单模型卡片表单） -->
          <div class="k-card">
            <div class="k-card-head">
              <div class="card-head-title-wrap">
                <span>{{ u('pricingCardTitle') }}</span>
                <span class="card-head-unit">{{ u('perMillionTokens') }}</span>
              </div>
              <div class="cfg-head-actions">
                <UButton
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.add"
                  class="shrink-0 whitespace-nowrap"
                  @click="addPricingRow"
                >
                  {{ u('addModel') }}
                </UButton>
              </div>
            </div>

            <div class="cfg-price-body">
              <datalist :id="pricingModelDatalistId">
                <option v-for="name in knownModelNames" :key="name" :value="name" />
              </datalist>

              <!-- 桌面与平板：7 列弹性单价表 -->
              <div class="table-scroll pricing-table-wrap">
                <table class="k-table is-compact is-pricing">
                  <thead>
                    <tr>
                      <th class="col-pricing-model">{{ u('pricingColModel') }}</th>
                      <th>{{ u('colType') }}</th>
                      <th>{{ u('pricingColCurrency') }}</th>
                      <th>{{ u('input') }}</th>
                      <th>{{ u('pricingColCached') }}</th>
                      <th>{{ u('output') }}</th>
                      <th>{{ u('pricingColActions') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-if="pricingDraft.length === 0">
                      <td colspan="7" class="empty-cell">{{ u('emptyPricing') }}</td>
                    </tr>
                    <tr v-for="(row, idx) in pricingDraft" :key="row.key">
                      <td class="col-pricing-model">
                        <UInput
                          v-model="row.model"
                          size="sm"
                          :list="pricingModelDatalistId"
                          :placeholder="u('modelPlaceholder')"
                          :aria-label="u('pricingColModel')"
                          class="pricing-model-input font-mono"
                        />
                      </td>
                      <td>
                        <USelect
                          v-model="row.modelKind"
                          :items="pricingKindItems"
                          value-key="value"
                          size="sm"
                          :aria-label="u('modelKindAria')"
                          class="w-[6.25rem]"
                        />
                      </td>
                      <td>
                        <USelect
                          v-model="row.currency"
                          :items="PRICING_CURRENCY_ITEMS"
                          value-key="value"
                          size="sm"
                          :aria-label="u('pricingColCurrency')"
                          class="w-[6.25rem]"
                        />
                      </td>
                      <td>
                        <UInput
                          v-model="row.inputPerMillion"
                          type="text"
                          inputmode="decimal"
                          size="sm"
                          :aria-label="u('inputPriceAria')"
                          class="pricing-num-input tabular-nums"
                          :ui="{ base: 'text-right' }"
                        />
                      </td>
                      <td>
                        <UInput
                          v-if="row.modelKind === 'chat_llm'"
                          v-model="row.cachedInputPerMillion"
                          type="text"
                          inputmode="decimal"
                          size="sm"
                          :placeholder="u('sameAsInput')"
                          :aria-label="u('cachedPriceAria')"
                          class="pricing-num-input tabular-nums"
                          :ui="{ base: 'text-right' }"
                        />
                        <span v-else class="text-muted-cell">—</span>
                      </td>
                      <td>
                        <UInput
                          v-if="row.modelKind === 'chat_llm'"
                          v-model="row.outputPerMillion"
                          type="text"
                          inputmode="decimal"
                          size="sm"
                          :aria-label="u('outputPriceAria')"
                          class="pricing-num-input tabular-nums"
                          :ui="{ base: 'text-right' }"
                        />
                        <span v-else class="text-muted-cell">—</span>
                      </td>
                      <td>
                        <UButton
                          type="button"
                          size="sm"
                          color="error"
                          variant="ghost"
                          :icon="icons.remove"
                          class="shrink-0 whitespace-nowrap"
                          @click="removePricingRow(idx)"
                        >
                          {{ u('remove') }}
                        </UButton>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <!-- 手机端（<768px）：单模型卡片表单 -->
              <div class="pricing-mobile-list">
                <div v-if="pricingDraft.length === 0" class="empty-cell">
                  {{ u('emptyPricing') }}
                </div>
                <article
                  v-for="(row, idx) in pricingDraft"
                  :key="`mc:${row.key}`"
                  class="pricing-card"
                >
                  <div class="pricing-card-r1">
                    <UInput
                      v-model="row.model"
                      size="md"
                      :list="pricingModelDatalistId"
                      :placeholder="u('modelMobilePlaceholder')"
                      :aria-label="u('pricingColModel')"
                      class="min-w-0 flex-1 font-mono"
                    />
                    <UButton
                      type="button"
                      color="error"
                      variant="ghost"
                      :icon="icons.remove"
                      class="shrink-0 whitespace-nowrap"
                      @click="removePricingRow(idx)"
                    >
                      {{ u('remove') }}
                    </UButton>
                  </div>

                  <div class="pricing-card-r2">
                    <div class="pricing-field">
                      <span class="pricing-field-label">{{ u('colType') }}</span>
                      <USelect
                        v-model="row.modelKind"
                        :items="pricingKindItems"
                        value-key="value"
                        size="md"
                        :aria-label="u('modelKindAria')"
                        class="w-full"
                      />
                    </div>
                    <div class="pricing-field">
                      <span class="pricing-field-label">{{ u('pricingColCurrency') }}</span>
                      <USelect
                        v-model="row.currency"
                        :items="PRICING_CURRENCY_ITEMS"
                        value-key="value"
                        size="md"
                        :aria-label="u('pricingColCurrency')"
                        class="w-full"
                      />
                    </div>
                  </div>

                  <div class="pricing-card-r3">
                    <div class="pricing-field">
                      <span class="pricing-field-label">{{ u('input') }}</span>
                      <UInput
                        v-model="row.inputPerMillion"
                        type="text"
                        inputmode="decimal"
                        size="md"
                        :aria-label="u('inputPriceAria')"
                        class="w-full tabular-nums"
                        :ui="{ base: 'text-right' }"
                      />
                    </div>
                    <div class="pricing-field">
                      <span class="pricing-field-label">{{ u('cached') }}</span>
                      <UInput
                        v-if="row.modelKind === 'chat_llm'"
                        v-model="row.cachedInputPerMillion"
                        type="text"
                        inputmode="decimal"
                        size="md"
                        :placeholder="u('sameAsInput')"
                        :aria-label="u('cachedPriceAria')"
                        class="w-full tabular-nums"
                        :ui="{ base: 'text-right' }"
                      />
                      <span v-else class="pricing-card-na">—</span>
                    </div>
                    <div class="pricing-field">
                      <span class="pricing-field-label">{{ u('output') }}</span>
                      <UInput
                        v-if="row.modelKind === 'chat_llm'"
                        v-model="row.outputPerMillion"
                        type="text"
                        inputmode="decimal"
                        size="md"
                        :aria-label="u('outputPriceAria')"
                        class="w-full tabular-nums"
                        :ui="{ base: 'text-right' }"
                      />
                      <span v-else class="pricing-card-na">—</span>
                    </div>
                  </div>
                </article>
              </div>

              <div class="cfg-save-foot">
                <p class="cfg-desc">{{ u('pricingFootDesc') }}</p>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>

    <template #savebar>
      <SaveBar
        always-show
        :disable-discard-when-idle="true"
        :count="configChanges.length"
        :changes="configChanges"
        :saving="savingConfig"
        :problem="configValidationProblem"
        submit-type="button"
        :discard-label="u('reset')"
        :save-label="u('saveChanges')"
        @discard="discardConfig"
        @save="saveConfig"
      />
    </template>
  </SettingsPaneShell>

  <ConsequenceModal
    :open="purgeOpen"
    :title="u('purgeModalTitle')"
    :consequences="purgeConsequences"
    :action="u('purgeModalAction')"
    :action-icon="icons.remove"
    tone="error"
    :busy="purging"
    :error="purgeError"
    @close="purgeOpen = false"
    @confirm="confirmPurgeLogs"
  />
</template>

<style scoped>
/* 二级下划线 Tab */
.subtabs {
  display: flex;
  align-items: stretch;
  gap: 4px;
  width: 100%;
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
.usage-canvas {
  width: 100%;
  min-width: 0;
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
  overflow-wrap: anywhere;
}
.kpi-sub {
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
  overflow-wrap: anywhere;
}
.kpi-sub-cost {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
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

.card-head-title-wrap {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 10px;
  min-width: 0;
}
.card-head-unit {
  font-size: 12px;
  font-weight: 400;
  color: var(--ui-text-muted);
}

/* 趋势图 */
.chart-meta-bar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 6px 14px;
  margin-bottom: 8px;
}
.chart-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 14px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.chart-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.chart-legend-swatch {
  display: inline-block;
  flex: none;
  width: 8px;
  height: 8px;
}
.chart-legend-swatch.is-input {
  background: var(--ui-border-accented);
}
.chart-legend-swatch.is-primary {
  background: var(--ui-primary);
}
.chart-legend-swatch.is-err {
  height: 4px;
  background: var(--ui-error);
}
.chart-legend-note {
  color: var(--ui-text-dimmed);
}
.chart-hover-readout {
  flex: 1 1 280px;
  min-height: 18px;
  line-height: 18px;
  text-align: right;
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
.breakdown-mobile-row:last-child,
.log-card:last-child {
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
.pill-err-num {
  color: var(--ui-error);
  font-weight: 600;
}
.filter-pill.is-active .pill-err-num {
  color: var(--ui-on-selected);
}
.log-search-input {
  width: 270px;
  max-width: 100%;
}
.active-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

/* 移动端与窄容器紧凑日志卡片流 */
.log-card-list {
  display: flex;
  flex-direction: column;
}
.log-card {
  min-width: 0;
  border-bottom: 1px solid var(--ui-border);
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
  flex: 1 1 auto;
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

/* 表格滚动壳与本页列宽 */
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
.k-table.is-pricing th,
.k-table.is-pricing td {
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
.k-table.is-compact.is-tight tr.detail-row > td {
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

/* 单价与保留设置 */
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
.cfg-block .cfg-row,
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
.preview-switch-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
.preview-switch-state {
  font-size: 12px;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.preview-switch-state.is-on {
  color: var(--ui-text-highlighted);
  font-weight: 500;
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
.pricing-model-input {
  width: 100%;
  min-width: 180px;
}
.pricing-num-input {
  width: 76px;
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
.pricing-card-na {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 30px;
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
@container usage-scroll (max-width: 960px) {
  .kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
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

/* 移动端与窄平板（<768px）：卡片单价、紧凑 2×2 KPI、满宽搜索与无横滚拆解卡 */
@media (max-width: 767.98px) {
  .subtab {
    padding: 8px 10px;
  }
  .tab-panel {
    gap: 12px;
  }
  .k-card-head {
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
  .kpi-sub {
    line-height: 1.4;
  }
  .kpi-sub-cost {
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }
  .chart-hover-readout {
    text-align: left;
  }
  .chart-body {
    padding: 10px 12px;
  }
  .breakdown-table-wrap,
  .pricing-table-wrap,
  .pager-numbers {
    display: none;
  }
  .breakdown-mobile-list,
  .pricing-mobile-list {
    display: flex;
  }
  .filter-right {
    flex: 1 1 100%;
    width: 100%;
  }
  .log-search-input {
    width: 100%;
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
  .cfg-sec {
    padding: 12px;
  }
  .cfg-price-body {
    padding: 10px 12px;
  }
}

/* 触屏粗指针统一保证交互热区高度 */
@media (pointer: coarse) {
  .inline-err-link,
  .kpi-action-link {
    display: inline-flex;
    align-items: center;
    min-height: 36px;
    margin-block: -9px;
  }
  .subtab {
    min-height: 38px;
  }
  .page-num-btn {
    min-width: 36px;
    height: 36px;
  }
  .pager-nav-btn {
    min-height: 36px;
  }
  .pricing-card-na {
    min-height: 36px;
  }
}
</style>
