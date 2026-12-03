import type {
  ModelCostCurrency,
  ModelKind,
  ModelPricingRule,
  ModelUsageConfigResponse,
  ModelUsageRange,
  ModelUsageRetentionDays,
  ModelUsageTimeseriesBucket,
} from '@kioku/contracts'

import { t } from './i18n'

export interface KnownModelsSource {
  providers?: readonly { models: readonly { model: string; kind: ModelKind }[] }[] | null
}

export interface KnownModelUsageItem {
  model: string
  modelKind: ModelKind
}

export function collectKnownModels(
  modelsSettings?: KnownModelsSource | null,
  usageByModel?: readonly KnownModelUsageItem[] | null,
): KnownModelUsageItem[] {
  const seen = new Set<string>()
  const result: KnownModelUsageItem[] = []
  const add = (model: string | null | undefined, modelKind: ModelKind) => {
    const clean = model?.trim()
    if (!clean) return
    const key = `${modelKind}:${clean.toLowerCase()}`
    if (seen.has(key)) return
    seen.add(key)
    result.push({ model: clean, modelKind })
  }

  for (const provider of modelsSettings?.providers ?? []) {
    for (const item of provider.models) {
      add(item.model, item.kind)
    }
  }

  for (const item of usageByModel ?? []) {
    add(item.model, item.modelKind)
  }
  return result
}

export function collectKnownModelNames(
  modelsSettings?: KnownModelsSource | null,
  usageByModel?: readonly KnownModelUsageItem[] | null,
): string[] {
  const seen = new Set<string>()
  const names: string[] = []
  for (const item of collectKnownModels(modelsSettings, usageByModel)) {
    const key = item.model.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    names.push(item.model)
  }
  return names
}

export function formatInteger(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return Math.round(value).toLocaleString('en-US')
}

export function formatCompactTokens(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs < 1_000) return Math.round(value).toLocaleString('en-US')
  if (abs < 1_000_000) {
    const k = value / 1_000
    const formatted = abs >= 100_000 ? k.toFixed(0) : k.toFixed(1).replace(/\.0$/, '')
    return `${formatted}K`
  }
  if (abs < 1_000_000_000) {
    const m = value / 1_000_000
    const formatted = abs >= 100_000_000 ? m.toFixed(1) : m.toFixed(2).replace(/\.?0+$/, '')
    return `${formatted}M`
  }
  return `${(value / 1_000_000_000).toFixed(2).replace(/\.?0+$/, '')}B`
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—'
  if (ms < 1_000) return `${Math.round(ms)}ms`
  if (ms < 10_000) return `${(ms / 1_000).toFixed(2)}s`
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`
  const mins = Math.floor(ms / 60_000)
  const secs = Math.round((ms % 60_000) / 1_000)
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
}

export function formatPercent(rate: number | null | undefined, digits = 1): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return '—'
  const pct = rate * 100
  if (pct === 0) return '0%'
  if (pct === 100) return '100%'
  return `${pct.toFixed(digits).replace(/\.0+$/, '')}%`
}

export function currencySymbol(currency: ModelCostCurrency | string): string {
  return currency === 'CNY' ? '¥' : '$'
}

export function formatCostMicros(
  micros: number | null | undefined,
  currency: ModelCostCurrency | string | null | undefined,
): string {
  if (micros === null || micros === undefined || !Number.isFinite(micros) || !currency) return '—'
  const sym = currencySymbol(currency)
  if (micros === 0) return `${sym}0.00`
  const amount = micros / 1_000_000
  if (Math.abs(amount) < 0.0001) return `< ${sym}0.0001`
  if (Math.abs(amount) < 0.01) return `${sym}${amount.toFixed(4)}`
  if (Math.abs(amount) < 1) return `${sym}${amount.toFixed(3)}`
  return `${sym}${amount.toFixed(2)}`
}

export function formatMultiCurrencyCost(byCurrency: Record<string, number>): string | null {
  const entries = Object.entries(byCurrency).filter(([, v]) => Number.isFinite(v))
  if (entries.length === 0) return null
  entries.sort(([a], [b]) => (a === 'USD' ? -1 : b === 'USD' ? 1 : a.localeCompare(b)))
  return entries.map(([currency, micros]) => formatCostMicros(micros, currency)).join(' + ')
}

export function formatLogShortTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hours = String(d.getHours()).padStart(2, '0')
  const minutes = String(d.getMinutes()).padStart(2, '0')
  const seconds = String(d.getSeconds()).padStart(2, '0')
  return `${month}-${day} ${hours}:${minutes}:${seconds}`
}

export function formatBucketAxisLabel(iso: string, granularity: 'hour' | 'day'): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  if (granularity === 'hour') {
    return `${String(d.getHours()).padStart(2, '0')}:00`
  }
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function formatBucketTooltipLabel(iso: string, granularity: 'hour' | 'day'): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  if (granularity === 'hour') {
    return `${month}-${day} ${String(d.getHours()).padStart(2, '0')}:00`
  }
  return `${d.getFullYear()}-${month}-${day}`
}

export function buildPaginationItems(current: number, totalPages: number): (number | 'ellipsis')[] {
  const safeTotal = Math.max(1, Math.floor(totalPages))
  const safeCurrent = Math.min(safeTotal, Math.max(1, Math.floor(current)))
  if (safeTotal <= 7) {
    return Array.from({ length: safeTotal }, (_, i) => i + 1)
  }
  const pages = new Set<number>([1, safeTotal, safeCurrent, safeCurrent - 1, safeCurrent + 1])
  if (safeCurrent <= 3) {
    pages.add(2)
    pages.add(3)
    pages.add(4)
  }
  if (safeCurrent >= safeTotal - 2) {
    pages.add(safeTotal - 1)
    pages.add(safeTotal - 2)
    pages.add(safeTotal - 3)
  }
  const sorted = [...pages].filter((p) => p >= 1 && p <= safeTotal).sort((a, b) => a - b)
  const out: (number | 'ellipsis')[] = []
  for (let i = 0; i < sorted.length; i++) {
    const page = sorted[i]!
    const prev = sorted[i - 1]
    if (prev !== undefined && page - prev > 1) {
      out.push('ellipsis')
    }
    out.push(page)
  }
  return out
}

export function formatEstimatedCostTotals(
  costs: readonly { currency: string; amountMicros: number }[] | null | undefined,
): string | null {
  if (!costs || costs.length === 0) return null
  const byCurrency: Record<string, number> = {}
  for (const item of costs) {
    byCurrency[item.currency] = (byCurrency[item.currency] ?? 0) + item.amountMicros
  }
  return formatMultiCurrencyCost(byCurrency)
}

export function formatBreakdownCost(stat: {
  estimatedCostMicros: number | null
  costCurrency: ModelCostCurrency | null
  estimatedCosts?: readonly { currency: string; amountMicros: number }[] | undefined
}): string {
  if (stat.estimatedCosts && stat.estimatedCosts.length > 0) {
    return formatEstimatedCostTotals(stat.estimatedCosts) ?? '—'
  }
  return formatCostMicros(stat.estimatedCostMicros, stat.costCurrency)
}

export const USD_TO_CNY_REFERENCE_RATE = 7.2

export type UsageSubTab = 'overview' | 'logs' | 'settings'
export type UsageKindFilter = 'all' | ModelKind
export type UsageChartMetric = 'tokens' | 'calls' | 'cost'
export type UsageBreakdownDimension = 'purpose' | 'model'

export function readUsageQueryString(raw: unknown): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export function parseUsageRangeQuery(raw: unknown): ModelUsageRange {
  const value = readUsageQueryString(raw)
  if (value === '24h' || value === '7d' || value === '30d' || value === '90d') return value
  return '7d'
}

export function parseUsageKindQuery(rawKind: unknown, rawModelKind: unknown): UsageKindFilter {
  const value = readUsageQueryString(rawKind) ?? readUsageQueryString(rawModelKind)
  if (value === 'chat_llm' || value === 'embedding') return value
  return 'all'
}

const USAGE_DEEP_LINK_KEYS = ['dreamRunId', 'jobId', 'entryShortId', 'purpose', 'status'] as const
export type UsageDeepLinkKey = (typeof USAGE_DEEP_LINK_KEYS)[number]

export function hasUsageDeepLinkFilter(query: Record<string, unknown>): boolean {
  return USAGE_DEEP_LINK_KEYS.some((key) => Boolean(readUsageQueryString(query[key])))
}

export function parseUsageInitialTab(query: Record<string, unknown>): UsageSubTab {
  const raw = readUsageQueryString(query.tab)
  if (raw === 'overview' || raw === 'logs' || raw === 'settings') return raw
  return hasUsageDeepLinkFilter(query) ? 'logs' : 'overview'
}

export function buildUsageSubtabQuery(
  current: Record<string, unknown>,
  nextTab: UsageSubTab,
): { changed: boolean; clearedKeys: UsageDeepLinkKey[]; query: Record<string, unknown> } {
  const next: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(current)) {
    if (val !== undefined) next[key] = val
  }
  const clearedKeys: UsageDeepLinkKey[] = []
  if (nextTab !== 'logs') {
    for (const key of USAGE_DEEP_LINK_KEYS) {
      if (key in next) {
        delete next[key]
        clearedKeys.push(key)
      }
    }
  }
  if (nextTab === 'overview') delete next.tab
  else next.tab = nextTab

  const prevKeys = Object.keys(current).filter((k) => current[k] !== undefined)
  const nextKeys = Object.keys(next)
  const changed =
    prevKeys.length !== nextKeys.length || nextKeys.some((k) => current[k] !== next[k])
  return { changed, clearedKeys, query: next }
}

export interface ChartYAxisTick {
  ratio: number
  y: number
  label: string
}

// 收集统计区间内涉及的费用币种，按 USD 优先排序供图例切换
export function collectChartCostCurrencies(
  costs: readonly { currency: ModelCostCurrency; amountMicros: number }[] | null | undefined,
): ModelCostCurrency[] {
  if (!costs || costs.length === 0) return []
  const seen = new Set<ModelCostCurrency>()
  for (const item of costs) {
    if (item.currency === 'USD' || item.currency === 'CNY') seen.add(item.currency)
  }
  return [...seen].sort((a, b) => (a === 'USD' ? -1 : b === 'USD' ? 1 : a.localeCompare(b)))
}

// 多币种并存时按大致参考汇率折算量级挑选主币种，避免按字母序误选零头币种
export function selectDefaultChartCurrency(
  costs: readonly { currency: ModelCostCurrency; amountMicros: number }[] | null | undefined,
): ModelCostCurrency {
  if (!costs || costs.length === 0) return 'USD'
  const totals = new Map<ModelCostCurrency, number>()
  for (const item of costs) {
    if (item.currency !== 'USD' && item.currency !== 'CNY') continue
    const amount =
      Number.isFinite(item.amountMicros) && item.amountMicros > 0 ? item.amountMicros : 0
    totals.set(item.currency, (totals.get(item.currency) ?? 0) + amount)
  }
  if (totals.size === 0) return 'USD'
  if (totals.size === 1) return [...totals.keys()][0]!

  const usdWeight = (totals.get('USD') ?? 0) * USD_TO_CNY_REFERENCE_RATE
  const cnyWeight = totals.get('CNY') ?? 0
  if (usdWeight === 0 && cnyWeight === 0) return 'USD'
  return cnyWeight > usdWeight ? 'CNY' : 'USD'
}

export function getBucketCostMicros(
  bucket: Pick<
    ModelUsageTimeseriesBucket,
    'estimatedCosts' | 'costCurrency' | 'estimatedCostMicros'
  >,
  currency: ModelCostCurrency,
): number {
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

export function buildChartYAxisTicks(params: {
  maxVal: number
  plotH: number
  padT: number
  metric: UsageChartMetric
  currency: ModelCostCurrency
}): ChartYAxisTick[] {
  const max = Math.max(1, params.maxVal)
  return [0, 0.5, 1].map((ratio) => {
    const value = max * ratio
    const label =
      params.metric === 'tokens'
        ? formatCompactTokens(value)
        : params.metric === 'calls'
          ? formatInteger(value)
          : formatCostMicros(Math.round(value), params.currency)
    return { ratio, y: params.padT + params.plotH * (1 - ratio), label }
  })
}

// 根据纵轴最长刻度字符自适应左侧留白，防止窄屏下货币符号或多位数字左裁切
export function computeChartPadL(labels: readonly string[], compact: boolean): number {
  const minPad = compact ? 48 : 56
  const maxLen = labels.reduce((max, label) => Math.max(max, label.length), 0)
  if (maxLen === 0) return minPad
  return Math.min(72, Math.max(minPad, maxLen * 8 + 12))
}

// 根据柱宽自适应失败标记宽度，避免窄柱密排时相邻红标粘连
export function computeChartErrorMarkWidth(barWidth: number): number {
  if (!Number.isFinite(barWidth)) return 2
  return Math.min(8, Math.max(2, Math.round(barWidth)))
}

// 结合紧凑态选择横轴刻度抽稀的最小像素间距，避免并排临界宽度下 7 天刻度误抽稀
export function getChartAxisMinGapPx(compact: boolean): number {
  return compact ? 46 : 52
}

// 按实际绘图宽度动态抽稀横轴刻度：首尾优先保留，相邻标签间距不小于最小像素阈值
export function computeAxisLabelFlags(count: number, plotWidth: number, minGapPx = 52): boolean[] {
  if (count <= 0) return []
  if (count === 1) return [true]
  const safePlot = Math.max(1, plotWidth)
  const step = safePlot / count
  const stride = Math.max(1, Math.ceil(minGapPx / Math.max(1, step)))
  const flags = Array.from({ length: count }, () => false)
  let lastShown = 0
  flags[0] = true
  for (let i = stride; i < count - 1; i += stride) {
    flags[i] = true
    lastShown = i
  }
  const tailDist = (count - 1 - lastShown) * step
  if (lastShown > 0 && tailDist < minGapPx * 0.85) {
    flags[lastShown] = false
  }
  flags[count - 1] = true
  return flags
}

export interface ChartBarLayoutItem {
  idx: number
  cx: number
  x: number
  hitX: number
  hitZoneWidth: number
  errMarkX: number
  errMarkW: number
  barW: number
  inputH: number
  outputH: number
  singleH: number
  topY: number
  showLabel: boolean
}

export function computeChartMaxValue(
  buckets: readonly ModelUsageTimeseriesBucket[],
  metric: UsageChartMetric,
  currency: ModelCostCurrency,
): number {
  let max = 0
  for (const b of buckets) {
    const v =
      metric === 'tokens'
        ? b.promptTokens + b.completionTokens
        : metric === 'calls'
          ? b.totalCalls
          : getBucketCostMicros(b, currency)
    if (v > max) max = v
  }
  return max
}

export function computeChartBarLayout(params: {
  buckets: readonly ModelUsageTimeseriesBucket[]
  maxVal: number
  plotW: number
  plotH: number
  padL: number
  padT: number
  metric: UsageChartMetric
  currency: ModelCostCurrency
  compact: boolean
}): ChartBarLayoutItem[] {
  const { buckets, plotW, plotH, padL, padT, metric, currency, compact } = params
  const count = buckets.length
  if (count === 0) return []
  const max = Math.max(1, params.maxVal)
  const slotWidth = plotW / count
  const barW = Math.min(
    44,
    slotWidth <= 4 ? Math.max(1, slotWidth * 0.8) : Math.max(3, slotWidth * 0.58),
  )
  const hitZoneWidth = Math.min(slotWidth, Math.max(barW, slotWidth))
  const errMarkW = computeChartErrorMarkWidth(barW)
  const labelFlags = computeAxisLabelFlags(count, plotW, getChartAxisMinGapPx(compact))

  return buckets.map((b, idx) => {
    const cx = padL + slotWidth * idx + slotWidth / 2
    const x = cx - barW / 2
    const hitX = cx - hitZoneWidth / 2
    const errMarkX = x + (barW - errMarkW) / 2
    const showLabel = Boolean(labelFlags[idx])

    let inputH = 0
    let outputH = 0
    let singleH = 0
    let topY: number

    if (metric === 'tokens') {
      inputH = (b.promptTokens / max) * plotH
      outputH = (b.completionTokens / max) * plotH
      topY = padT + plotH - inputH - outputH
    } else if (metric === 'calls') {
      singleH = (b.totalCalls / max) * plotH
      topY = padT + plotH - singleH
    } else {
      singleH = (getBucketCostMicros(b, currency) / max) * plotH
      topY = padT + plotH - singleH
    }

    return {
      idx,
      cx,
      x,
      hitX,
      hitZoneWidth,
      errMarkX,
      errMarkW,
      barW,
      inputH,
      outputH,
      singleH,
      topY,
      showLabel,
    }
  })
}

export interface PricingDraftRowInput {
  model: string
  modelKind: ModelKind
  currency: ModelCostCurrency
  inputPerMillion: string | number
  cachedInputPerMillion: string | number
  outputPerMillion: string | number
}

export interface PricingDraftRow extends PricingDraftRowInput {
  key: string
  inputPerMillion: string
  cachedInputPerMillion: string
  outputPerMillion: string
}

export function toPricingDraftRow(rule: ModelPricingRule, key: string): PricingDraftRow {
  return {
    key,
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

export interface ModelUsageConfigDraft {
  retentionDays: ModelUsageRetentionDays
  capturePreview: boolean
  previewHours: number | null
  pricing: readonly PricingDraftRowInput[]
}

export interface ModelUsageConfigSnapshot {
  retentionDays: ModelUsageRetentionDays
  capturePreview: boolean
  previewHours: number | null
  previewExpiresAt: string | null
  pricing: readonly ModelPricingRule[]
}

export interface ModelUsageConfigChange {
  label: string
  before: string
  after: string
}

export interface PricingDraftValidationResult {
  rules: ModelPricingRule[]
  error: string | null
}

type ParsedRate = { valid: true; value: number | null } | { valid: false; raw: string }

interface NormalizedPricing {
  model: string
  modelKind: ModelKind
  currency: ModelCostCurrency
  input: ParsedRate
  cached: ParsedRate
  output: ParsedRate
}

const MAX_PRICING_RATE = 100_000
const MAX_PRICING_RULES = 100
const MAX_MODEL_NAME_LENGTH = 200
const CONTROL_CHAR_RE = /\p{Cc}/u

export function parseNonNegativePricingRate(
  raw: string | number | null | undefined,
  fallback = 0,
): number | null {
  const clean = raw === null || raw === undefined ? '' : String(raw).trim()
  if (!clean) return fallback
  const n = Number(clean)
  if (!Number.isFinite(n) || n < 0 || n > MAX_PRICING_RATE) return null
  return n
}

function parseDraftRate(
  raw: string | number | null | undefined,
  emptyValue: number | null,
): ParsedRate {
  const clean = raw === null || raw === undefined ? '' : String(raw).trim()
  if (!clean) return { valid: true, value: emptyValue }
  const n = Number(clean)
  if (!Number.isFinite(n) || n < 0 || n > MAX_PRICING_RATE) {
    return { valid: false, raw: clean }
  }
  return { valid: true, value: n }
}

function isSameRate(a: ParsedRate, b: ParsedRate): boolean {
  if (a.valid !== b.valid) return false
  return a.valid && b.valid ? a.value === b.value : !a.valid && !b.valid && a.raw === b.raw
}

function normalizeSavedPricing(rule: ModelPricingRule): NormalizedPricing {
  return {
    model: rule.model.trim(),
    modelKind: rule.modelKind,
    currency: rule.currency,
    input: { valid: true, value: rule.inputPerMillion },
    cached: {
      valid: true,
      value: rule.modelKind === 'embedding' ? null : (rule.cachedInputPerMillion ?? null),
    },
    output: {
      valid: true,
      value: rule.modelKind === 'embedding' ? 0 : (rule.outputPerMillion ?? 0),
    },
  }
}

function normalizeDraftPricing(row: PricingDraftRowInput): NormalizedPricing {
  return {
    model: row.model.trim(),
    modelKind: row.modelKind,
    currency: row.currency,
    input: parseDraftRate(row.inputPerMillion, 0),
    cached:
      row.modelKind === 'embedding'
        ? { valid: true, value: null }
        : parseDraftRate(row.cachedInputPerMillion, null),
    output:
      row.modelKind === 'embedding'
        ? { valid: true, value: 0 }
        : parseDraftRate(row.outputPerMillion, 0),
  }
}

function isSameNormalizedPricing(a: NormalizedPricing, b: NormalizedPricing): boolean {
  return (
    a.model === b.model &&
    a.modelKind === b.modelKind &&
    a.currency === b.currency &&
    isSameRate(a.input, b.input) &&
    isSameRate(a.cached, b.cached) &&
    isSameRate(a.output, b.output)
  )
}

function pricingCanonicalKey(item: Pick<NormalizedPricing, 'model' | 'modelKind'>): string | null {
  const lower = item.model.toLowerCase()
  return lower ? `${item.modelKind}:${lower}` : null
}

function formatRateText(rate: ParsedRate, nullLabel = t('modelUsageHelper.sameAsInput')): string {
  if (!rate.valid) return rate.raw
  return rate.value === null ? nullLabel : String(rate.value)
}

function formatNormalizedPricing(item: NormalizedPricing): string {
  const kind =
    item.modelKind === 'embedding'
      ? t('modelUsageHelper.kindEmbedding')
      : t('modelUsageHelper.kindChat')
  if (item.modelKind === 'embedding') {
    return t('modelUsageHelper.pricingEmbedding', {
      kind,
      currency: item.currency,
      input: formatRateText(item.input, '0'),
    })
  }
  return t('modelUsageHelper.pricingChat', {
    kind,
    currency: item.currency,
    input: formatRateText(item.input, '0'),
    cached: formatRateText(item.cached, t('modelUsageHelper.sameAsInput')),
    output: formatRateText(item.output, '0'),
  })
}

function formatPreviewHoursLabel(hours: number | null): string {
  return hours === null
    ? t('modelUsageHelper.previewNeverClose')
    : t('modelUsageHelper.previewHours', { hours })
}

export function createModelUsageConfigSnapshot(
  cfg: ModelUsageConfigResponse,
  previewHours?: number | null,
): ModelUsageConfigSnapshot {
  const resolvedHours =
    previewHours !== undefined
      ? previewHours
      : cfg.capturePreview && cfg.previewExpiresAt === null
        ? null
        : 24
  return {
    retentionDays: cfg.retentionDays,
    capturePreview: cfg.capturePreview,
    previewHours: resolvedHours,
    previewExpiresAt: cfg.previewExpiresAt,
    pricing: cfg.pricing.map((rule) => ({ ...rule })),
  }
}

export function validatePricingDraft(
  rows: readonly PricingDraftRowInput[],
): PricingDraftValidationResult {
  if (rows.length > MAX_PRICING_RULES) {
    return { rules: [], error: t('modelUsageHelper.error.maxRules', { max: MAX_PRICING_RULES }) }
  }
  const rules: ModelPricingRule[] = []
  const seenKeys = new Set<string>()
  for (const row of rows) {
    const model = row.model.trim()
    if (!model) {
      return { rules: [], error: t('modelUsageHelper.error.emptyModel') }
    }
    if (model.length > MAX_MODEL_NAME_LENGTH) {
      return {
        rules: [],
        error: t('modelUsageHelper.error.modelTooLong', { max: MAX_MODEL_NAME_LENGTH }),
      }
    }
    if (CONTROL_CHAR_RE.test(model)) {
      return { rules: [], error: t('modelUsageHelper.error.controlChars', { model }) }
    }
    const dedup = `${row.modelKind}:${model.toLowerCase()}`
    if (seenKeys.has(dedup)) {
      return { rules: [], error: t('modelUsageHelper.error.duplicateModel', { model }) }
    }
    seenKeys.add(dedup)

    const inputRate = parseNonNegativePricingRate(row.inputPerMillion, 0)
    const outputRate =
      row.modelKind === 'embedding' ? 0 : parseNonNegativePricingRate(row.outputPerMillion, 0)
    const cachedText = String(row.cachedInputPerMillion ?? '').trim()
    const cachedRate =
      row.modelKind === 'embedding' || !cachedText
        ? null
        : parseNonNegativePricingRate(cachedText, 0)

    if (
      inputRate === null ||
      outputRate === null ||
      (row.modelKind === 'chat_llm' && cachedText && cachedRate === null)
    ) {
      return { rules: [], error: t('modelUsageHelper.error.invalidRate', { model }) }
    }

    rules.push({
      model,
      modelKind: row.modelKind,
      currency: row.currency,
      inputPerMillion: inputRate,
      cachedInputPerMillion: cachedRate,
      outputPerMillion: outputRate,
    })
  }
  return { rules, error: null }
}

export function collectModelUsageConfigChanges(
  draft: ModelUsageConfigDraft,
  snapshot: ModelUsageConfigSnapshot,
): ModelUsageConfigChange[] {
  const changes: ModelUsageConfigChange[] = []

  if (draft.retentionDays !== snapshot.retentionDays) {
    changes.push({
      label: t('modelUsageHelper.change.retentionLabel'),
      before: t('modelUsageHelper.change.days', { days: snapshot.retentionDays }),
      after: t('modelUsageHelper.change.days', { days: draft.retentionDays }),
    })
  }

  if (draft.capturePreview !== snapshot.capturePreview) {
    changes.push({
      label: t('modelUsageHelper.change.previewLabel'),
      before: snapshot.capturePreview
        ? t('modelUsageHelper.change.previewEnabled', {
            duration: formatPreviewHoursLabel(snapshot.previewHours),
          })
        : t('modelUsageHelper.change.previewDisabled'),
      after: draft.capturePreview
        ? t('modelUsageHelper.change.previewEnabled', {
            duration: formatPreviewHoursLabel(draft.previewHours),
          })
        : t('modelUsageHelper.change.previewDisabled'),
    })
  } else if (
    draft.capturePreview &&
    snapshot.capturePreview &&
    draft.previewHours !== snapshot.previewHours
  ) {
    changes.push({
      label: t('modelUsageHelper.change.previewHoursLabel'),
      before: formatPreviewHoursLabel(snapshot.previewHours),
      after: formatPreviewHoursLabel(draft.previewHours),
    })
  }

  const savedList = snapshot.pricing.map(normalizeSavedPricing)
  const draftList = draft.pricing.map(normalizeDraftPricing)

  // 同名模型若同时出现在对话与嵌入两类中，标签追加类别以区分
  const kindsByModel = new Map<string, Set<ModelKind>>()
  for (const item of [...savedList, ...draftList]) {
    const lower = item.model.toLowerCase()
    if (!lower) continue
    const set = kindsByModel.get(lower) ?? new Set<ModelKind>()
    set.add(item.modelKind)
    kindsByModel.set(lower, set)
  }
  const formatModelTag = (item: NormalizedPricing) => {
    const kinds = kindsByModel.get(item.model.toLowerCase())
    if (kinds && kinds.size > 1) {
      return t('modelUsageHelper.change.modelWithKind', {
        model: item.model,
        kind:
          item.modelKind === 'embedding'
            ? t('modelUsageHelper.kindEmbedding')
            : t('modelUsageHelper.kindChat'),
      })
    }
    return item.model
  }

  const matchedSaved = new Set<number>()
  const matchedDraft = new Set<number>()
  const modifiedByDraft = new Map<number, number>()

  // 第一轮：优先配对键与数值完全一致的规则，确保增删或改回原值时不产生误报
  for (let di = 0; di < draftList.length; di += 1) {
    const draftItem = draftList[di]!
    const dKey = pricingCanonicalKey(draftItem)
    if (!dKey) continue
    for (let si = 0; si < savedList.length; si += 1) {
      if (matchedSaved.has(si)) continue
      const savedItem = savedList[si]!
      if (
        pricingCanonicalKey(savedItem) === dKey &&
        isSameNormalizedPricing(draftItem, savedItem)
      ) {
        matchedSaved.add(si)
        matchedDraft.add(di)
        break
      }
    }
  }

  // 第二轮：配对同键但字段被修改的规则
  for (let di = 0; di < draftList.length; di += 1) {
    if (matchedDraft.has(di)) continue
    const draftItem = draftList[di]!
    const dKey = pricingCanonicalKey(draftItem)
    if (!dKey) continue
    for (let si = 0; si < savedList.length; si += 1) {
      if (matchedSaved.has(si)) continue
      if (pricingCanonicalKey(savedList[si]!) === dKey) {
        matchedSaved.add(si)
        matchedDraft.add(di)
        modifiedByDraft.set(di, si)
        break
      }
    }
  }

  for (let si = 0; si < savedList.length; si += 1) {
    if (matchedSaved.has(si)) continue
    const savedItem = savedList[si]!
    changes.push({
      label: t('modelUsageHelper.change.removePricing', { model: formatModelTag(savedItem) }),
      before: formatNormalizedPricing(savedItem),
      after: t('modelUsageHelper.change.removed'),
    })
  }

  for (let di = 0; di < draftList.length; di += 1) {
    const draftItem = draftList[di]!
    const savedIdx = modifiedByDraft.get(di)
    if (savedIdx !== undefined) {
      const savedItem = savedList[savedIdx]!
      const includeName = savedItem.model !== draftItem.model
      changes.push({
        label: t('modelUsageHelper.change.updatePricing', { model: formatModelTag(savedItem) }),
        before: includeName
          ? `${savedItem.model} · ${formatNormalizedPricing(savedItem)}`
          : formatNormalizedPricing(savedItem),
        after: includeName
          ? `${draftItem.model} · ${formatNormalizedPricing(draftItem)}`
          : formatNormalizedPricing(draftItem),
      })
    } else if (!matchedDraft.has(di)) {
      changes.push({
        label: draftItem.model
          ? t('modelUsageHelper.change.addPricing', { model: formatModelTag(draftItem) })
          : t('modelUsageHelper.change.addPricingRow', { row: di + 1 }),
        before: '—',
        after: draftItem.model
          ? formatNormalizedPricing(draftItem)
          : t('modelUsageHelper.change.missingModelName', {
              pricing: formatNormalizedPricing(draftItem),
            }),
      })
    }
  }

  const labelCounts = new Map<string, number>()
  return changes.map((item) => {
    const count = labelCounts.get(item.label) ?? 0
    labelCounts.set(item.label, count + 1)
    return count === 0
      ? item
      : {
          ...item,
          label: t('modelUsageHelper.change.duplicateIndex', {
            label: item.label,
            index: count + 1,
          }),
        }
  })
}
