import type {
  ModelCostCurrency,
  ModelKind,
  ModelPricingRule,
  ModelUsageConfigResponse,
  ModelUsageRetentionDays,
} from '@kioku/contracts'

export const PRICING_PRESET_REFERENCE_DATE = '2026-04'

export interface ModelPricingPreset {
  label: string
  matchPrefixes: readonly string[]
  rule: ModelPricingRule
}

// 静态参考单价表（仅作快捷填入，不联网拉取，费用始终按本地配置口径估算）
export const MODEL_PRICING_PRESETS: readonly ModelPricingPreset[] = [
  {
    label: 'DeepSeek Chat (CNY)',
    matchPrefixes: ['deepseek-chat', 'deepseek-v3'], // lint-comments: allow
    rule: {
      model: 'deepseek-chat',
      modelKind: 'chat_llm',
      currency: 'CNY',
      inputPerMillion: 2,
      cachedInputPerMillion: 0.2,
      outputPerMillion: 3,
    },
  },
  {
    label: 'DeepSeek Reasoner (CNY)',
    matchPrefixes: ['deepseek-reasoner', 'deepseek-r1'],
    rule: {
      model: 'deepseek-reasoner',
      modelKind: 'chat_llm',
      currency: 'CNY',
      inputPerMillion: 4,
      cachedInputPerMillion: 1,
      outputPerMillion: 16,
    },
  },
  {
    label: 'GPT-4o mini (USD)',
    matchPrefixes: ['gpt-4o-mini'],
    rule: {
      model: 'gpt-4o-mini',
      modelKind: 'chat_llm',
      currency: 'USD',
      inputPerMillion: 0.15,
      cachedInputPerMillion: 0.075,
      outputPerMillion: 0.6,
    },
  },
  {
    label: 'GPT-4.1 mini (USD)',
    matchPrefixes: ['gpt-4.1-mini'],
    rule: {
      model: 'gpt-4.1-mini',
      modelKind: 'chat_llm',
      currency: 'USD',
      inputPerMillion: 0.4,
      cachedInputPerMillion: 0.1,
      outputPerMillion: 1.6,
    },
  },
  {
    label: 'GPT-5 mini (USD)',
    matchPrefixes: ['gpt-5-mini'],
    rule: {
      model: 'gpt-5-mini',
      modelKind: 'chat_llm',
      currency: 'USD',
      inputPerMillion: 0.25,
      cachedInputPerMillion: 0.025,
      outputPerMillion: 2,
    },
  },
  {
    label: 'Claude Sonnet 4.6 (USD)',
    matchPrefixes: ['claude-sonnet-4-6', 'claude-sonnet-4'],
    rule: {
      model: 'claude-sonnet-4-6',
      modelKind: 'chat_llm',
      currency: 'USD',
      inputPerMillion: 3,
      cachedInputPerMillion: 0.3,
      outputPerMillion: 15,
    },
  },
  {
    label: 'Gemini 2.5 Flash (USD)',
    matchPrefixes: ['gemini-2.5-flash'],
    rule: {
      model: 'gemini-2.5-flash',
      modelKind: 'chat_llm',
      currency: 'USD',
      inputPerMillion: 0.3,
      cachedInputPerMillion: 0.075,
      outputPerMillion: 2.5,
    },
  },
  {
    label: 'Qwen Plus (CNY)',
    matchPrefixes: ['qwen-plus'],
    rule: {
      model: 'qwen-plus',
      modelKind: 'chat_llm',
      currency: 'CNY',
      inputPerMillion: 0.8,
      cachedInputPerMillion: 0.2,
      outputPerMillion: 2,
    },
  },
  {
    label: 'text-embedding-3-small (USD)',
    matchPrefixes: ['text-embedding-3-small'],
    rule: {
      model: 'text-embedding-3-small',
      modelKind: 'embedding',
      currency: 'USD',
      inputPerMillion: 0.02,
      cachedInputPerMillion: null,
      outputPerMillion: 0,
    },
  },
  {
    label: 'text-embedding-3-large (USD)',
    matchPrefixes: ['text-embedding-3-large'],
    rule: {
      model: 'text-embedding-3-large',
      modelKind: 'embedding',
      currency: 'USD',
      inputPerMillion: 0.13,
      cachedInputPerMillion: null,
      outputPerMillion: 0,
    },
  },
  {
    label: 'BAAI/bge-m3 (CNY)',
    matchPrefixes: ['baai/bge-m3', 'bge-m3'],
    rule: {
      model: 'BAAI/bge-m3',
      modelKind: 'embedding',
      currency: 'CNY',
      inputPerMillion: 0,
      cachedInputPerMillion: null,
      outputPerMillion: 0,
    },
  },
]

export function findMatchingPricingPreset(
  model: string,
  modelKind: ModelKind,
): ModelPricingPreset | null {
  const normalized = model.trim().toLowerCase()
  if (!normalized) return null
  const tail = normalized.includes('/')
    ? normalized.slice(normalized.lastIndexOf('/') + 1)
    : normalized
  for (const preset of MODEL_PRICING_PRESETS) {
    if (preset.rule.modelKind !== modelKind) continue
    if (
      preset.matchPrefixes.some(
        (prefix) =>
          normalized === prefix ||
          tail === prefix ||
          normalized.startsWith(prefix) ||
          tail.startsWith(prefix),
      )
    ) {
      return preset
    }
  }
  return null
}

export function createFreePricingRule(
  model: string,
  modelKind: ModelKind,
  currency: ModelCostCurrency = 'CNY',
): ModelPricingRule {
  return {
    model: model.trim(),
    modelKind,
    currency,
    inputPerMillion: 0,
    cachedInputPerMillion: modelKind === 'chat_llm' ? 0 : null,
    outputPerMillion: 0,
  }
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

// 按实际绘图宽度动态抽稀横轴刻度：首尾优先保留，相邻标签间距不小于最小像素阈值
export function computeAxisLabelFlags(count: number, plotWidth: number, minGapPx = 56): boolean[] {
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

export interface PricingDraftRowInput {
  model: string
  modelKind: ModelKind
  currency: ModelCostCurrency
  inputPerMillion: string | number
  cachedInputPerMillion: string | number
  outputPerMillion: string | number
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

function formatRateText(rate: ParsedRate, nullLabel = '同输入'): string {
  if (!rate.valid) return rate.raw
  return rate.value === null ? nullLabel : String(rate.value)
}

function formatNormalizedPricing(item: NormalizedPricing): string {
  const kindLabel = item.modelKind === 'embedding' ? '嵌入' : '对话'
  if (item.modelKind === 'embedding') {
    return `${kindLabel} · ${item.currency} 输入 ${formatRateText(item.input, '0')}`
  }
  return `${kindLabel} · ${item.currency} 输入 ${formatRateText(item.input, '0')} / 缓存 ${formatRateText(item.cached, '同输入')} / 输出 ${formatRateText(item.output, '0')}`
}

function formatPreviewHoursLabel(hours: number | null): string {
  return hours === null ? '手动关闭' : `${hours} 小时`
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
    return { rules: [], error: `单价表最多配置 ${MAX_PRICING_RULES} 条规则` }
  }
  const rules: ModelPricingRule[] = []
  const seenKeys = new Set<string>()
  for (const row of rows) {
    const model = row.model.trim()
    if (!model) {
      return { rules: [], error: '单价表中存在空的模型名称，请补全或删除该行' }
    }
    if (model.length > MAX_MODEL_NAME_LENGTH) {
      return { rules: [], error: `模型名称最多 ${MAX_MODEL_NAME_LENGTH} 个字符` }
    }
    if (CONTROL_CHAR_RE.test(model)) {
      return { rules: [], error: `模型 ${model} 的名称不能含控制字符` }
    }
    const dedup = `${row.modelKind}:${model.toLowerCase()}`
    if (seenKeys.has(dedup)) {
      return { rules: [], error: `单价表中存在重复模型：${model}` }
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
      return { rules: [], error: `模型 ${model} 的单价须为 0 至 100,000 之间的数字` }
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
      label: '调用明细保留期',
      before: `${snapshot.retentionDays} 天`,
      after: `${draft.retentionDays} 天`,
    })
  }

  if (draft.capturePreview !== snapshot.capturePreview) {
    changes.push({
      label: '脱敏内容预览',
      before: snapshot.capturePreview
        ? `已开启（${formatPreviewHoursLabel(snapshot.previewHours)}）`
        : '已关闭',
      after: draft.capturePreview
        ? `已开启（${formatPreviewHoursLabel(draft.previewHours)}）`
        : '已关闭',
    })
  } else if (
    draft.capturePreview &&
    snapshot.capturePreview &&
    draft.previewHours !== snapshot.previewHours
  ) {
    changes.push({
      label: '脱敏预览自动关闭时长',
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
      return `${item.model}（${item.modelKind === 'embedding' ? '嵌入' : '对话'}）`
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
      label: `移除单价 · ${formatModelTag(savedItem)}`,
      before: formatNormalizedPricing(savedItem),
      after: '已移除',
    })
  }

  for (let di = 0; di < draftList.length; di += 1) {
    const draftItem = draftList[di]!
    const savedIdx = modifiedByDraft.get(di)
    if (savedIdx !== undefined) {
      const savedItem = savedList[savedIdx]!
      const includeName = savedItem.model !== draftItem.model
      changes.push({
        label: `单价 · ${formatModelTag(savedItem)}`,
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
          ? `新增单价 · ${formatModelTag(draftItem)}`
          : `新增单价（第 ${di + 1} 行）`,
        before: '无',
        after: draftItem.model
          ? formatNormalizedPricing(draftItem)
          : `未填写模型名称（${formatNormalizedPricing(draftItem)}）`,
      })
    }
  }

  const labelCounts = new Map<string, number>()
  return changes.map((item) => {
    const count = labelCounts.get(item.label) ?? 0
    labelCounts.set(item.label, count + 1)
    return count === 0 ? item : { ...item, label: `${item.label}（${count + 1}）` }
  })
}
