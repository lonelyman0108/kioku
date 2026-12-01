import {
  DEFAULT_LOCALE,
  type Locale,
  type ModelCostCurrency,
  type ModelUsageCostTotal,
  type ModelUsageRange,
} from '@kioku/contracts'

import { t } from '../i18n'
import { MemoryError } from '../memory/errors'

export const HOUR_MS = 3_600_000
export const DAY_MS = 24 * HOUR_MS
export const MAX_RANGE_MS = 366 * DAY_MS
export const MAX_HOUR_GRANULARITY_MS = 7 * DAY_MS

export const RANGE_MS: Record<ModelUsageRange, number> = {
  '24h': DAY_MS,
  '7d': 7 * DAY_MS,
  '30d': 30 * DAY_MS,
  '90d': 90 * DAY_MS,
}

export function resolveTimeRange(
  input: {
    range?: ModelUsageRange | undefined
    from?: string | undefined
    to?: string | undefined
  },
  now: Date,
  locale: Locale = DEFAULT_LOCALE,
): { fromDate: Date; toDate: Date } {
  const rangeSpan = RANGE_MS[input.range ?? '7d']
  let toDate = now
  if (input.to) {
    const parsedTo = new Date(input.to)
    if (Number.isNaN(parsedTo.getTime()))
      throw new MemoryError(400, t(locale, 'modelUsage.invalidToTime'))
    toDate = parsedTo
  }
  let fromDate: Date
  if (input.from) {
    const parsedFrom = new Date(input.from)
    if (Number.isNaN(parsedFrom.getTime()))
      throw new MemoryError(400, t(locale, 'modelUsage.invalidFromTime'))
    fromDate = parsedFrom
  } else {
    fromDate = new Date(toDate.getTime() - rangeSpan)
  }
  if (fromDate.getTime() > toDate.getTime())
    throw new MemoryError(400, t(locale, 'modelUsage.fromAfterTo'))
  if (toDate.getTime() - fromDate.getTime() > MAX_RANGE_MS) {
    throw new MemoryError(400, t(locale, 'modelUsage.spanTooLong'))
  }
  return { fromDate, toDate }
}

export function toUtcDayString(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export function toInt(val: unknown): number {
  const n = Number(val ?? 0)
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0
}

export function toNullableInt(val: unknown): number | null {
  if (val === null || val === undefined) return null
  const n = Number(val)
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : null
}

export function computeRate(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null
  return Number(Math.min(1, Math.max(0, numerator / denominator)).toFixed(4))
}

export type CurrencyCostAcc = Map<ModelCostCurrency, { amountMicros: number; pricedCalls: number }>

export function addCurrencyCost(
  acc: CurrencyCostAcc,
  currency: ModelCostCurrency,
  amountMicros: number,
  pricedCalls: number,
): void {
  if (pricedCalls <= 0) return
  const prev = acc.get(currency)
  if (prev) {
    prev.amountMicros = Math.min(Number.MAX_SAFE_INTEGER, prev.amountMicros + amountMicros)
    prev.pricedCalls += pricedCalls
  } else {
    acc.set(currency, { amountMicros, pricedCalls })
  }
}

export function toCostList(acc: CurrencyCostAcc): ModelUsageCostTotal[] {
  return [...acc.entries()]
    .map(([currency, v]) => ({
      currency,
      amountMicros: v.amountMicros,
      pricedCalls: v.pricedCalls,
    }))
    .sort((a, b) => a.currency.localeCompare(b.currency))
}
