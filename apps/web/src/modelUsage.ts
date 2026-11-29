import type { ModelCostCurrency, ModelKind, ModelPricingRule } from '@kioku/contracts'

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
