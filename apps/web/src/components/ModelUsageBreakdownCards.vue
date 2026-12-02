<script setup lang="ts">
import type {
  ModelCallPurpose,
  ModelCostCurrency,
  ModelKind,
  ModelUsageModelStat,
  ModelUsagePurposeStat,
} from '@kioku/contracts'

import { t, type WebMessageKey } from '../i18n'
import { modelCallPurposeLabels } from '../labels'
import {
  formatCompactTokens,
  formatCostMicros,
  formatDurationMs,
  formatEstimatedCostTotals,
  formatInteger,
  formatPercent,
} from '../modelUsage'

type UsageKey =
  Extract<WebMessageKey, `settings.usage.${string}`> extends `settings.usage.${infer K}` ? K : never

const props = defineProps<{
  byPurpose: readonly ModelUsagePurposeStat[]
  byModel: readonly ModelUsageModelStat[]
  totalTokens: number
  loading?: boolean
}>()

const emit = defineEmits<{
  selectPurpose: [purpose: ModelCallPurpose]
  selectModel: [model: string]
}>()

const u = (key: UsageKey, params?: Record<string, string | number>) =>
  t(`settings.usage.${key}`, params)
const kindLabel = (kind: ModelKind) => (kind === 'chat_llm' ? u('kindChat') : u('kindEmbedding'))
const fmtCalls = (n: number) => u('callsCountShort', { count: formatInteger(n) })
const fmtAvgLatency = (ms: number | null) =>
  u('avgLatencyShort', { duration: formatDurationMs(ms) })
const fmtTokensCompact = (n: number) => u('detail.tokenCount', { count: formatCompactTokens(n) })
const fmtCacheRate = (r: number) => u('cacheRateShort', { rate: formatPercent(r, 0) })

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

function purposeShareText(tokens: number): string {
  if (props.totalTokens <= 0) return '—'
  return formatPercent(tokens / props.totalTokens, 0)
}
</script>

<template>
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
            <tr v-if="loading">
              <td colspan="6" class="skeleton-cell">
                <div class="space-y-2">
                  <USkeleton v-for="n in 3" :key="n" class="h-6 w-full" />
                </div>
              </td>
            </tr>
            <tr v-else-if="!byPurpose.length">
              <td colspan="6" class="empty-cell">
                {{ u('emptyByPurpose') }}
              </td>
            </tr>
            <tr
              v-for="row in byPurpose"
              v-else
              :key="row.purpose"
              class="is-clickable"
              @click="emit('selectPurpose', row.purpose)"
            >
              <td>
                <button
                  type="button"
                  class="breakdown-cell-btn"
                  :aria-label="
                    u('filterLogsByPurposeAria', {
                      purpose: modelCallPurposeLabels[row.purpose] ?? row.purpose,
                    })
                  "
                  @click.stop="emit('selectPurpose', row.purpose)"
                >
                  {{ modelCallPurposeLabels[row.purpose] ?? row.purpose }}
                </button>
              </td>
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
        <div v-if="loading" class="skeleton-cell">
          <div class="space-y-2">
            <USkeleton v-for="n in 3" :key="n" class="h-11 w-full" />
          </div>
        </div>
        <div v-else-if="!byPurpose.length" class="empty-cell">
          {{ u('emptyByPurpose') }}
        </div>
        <button
          v-for="row in byPurpose"
          v-else
          :key="`m-p:${row.purpose}`"
          type="button"
          class="breakdown-mobile-row tabular-nums"
          @click="emit('selectPurpose', row.purpose)"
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
            <tr v-if="loading">
              <td colspan="7" class="skeleton-cell">
                <div class="space-y-2">
                  <USkeleton v-for="n in 3" :key="n" class="h-6 w-full" />
                </div>
              </td>
            </tr>
            <tr v-else-if="!byModel.length">
              <td colspan="7" class="empty-cell">{{ u('emptyByModel') }}</td>
            </tr>
            <tr
              v-for="row in byModel"
              v-else
              :key="`${row.modelKind}:${row.model}`"
              class="is-clickable"
              @click="emit('selectModel', row.model)"
            >
              <td class="cell-ellipsis is-model-sm" :title="row.model">
                <button
                  type="button"
                  class="breakdown-cell-btn font-mono"
                  :aria-label="u('filterLogsByModelAria', { model: row.model })"
                  @click.stop="emit('selectModel', row.model)"
                >
                  <span class="k-truncate">{{ row.model }}</span>
                </button>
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
        <div v-if="loading" class="skeleton-cell">
          <div class="space-y-2">
            <USkeleton v-for="n in 3" :key="n" class="h-11 w-full" />
          </div>
        </div>
        <div v-else-if="!byModel.length" class="empty-cell">
          {{ u('emptyByModel') }}
        </div>
        <button
          v-for="row in byModel"
          v-else
          :key="`m-m:${row.modelKind}:${row.model}`"
          type="button"
          class="breakdown-mobile-row tabular-nums"
          @click="emit('selectModel', row.model)"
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

<style scoped>
.two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.table-scroll {
  min-width: 0;
  overflow-x: auto;
}
.cell-ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
}
.cell-ellipsis.is-model-sm {
  max-width: 156px;
}
.breakdown-cell-btn {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.breakdown-cell-btn:hover {
  text-decoration: underline;
  text-underline-offset: 2px;
}
.tone-err {
  color: var(--ui-error);
}
.empty-cell {
  padding: 24px 12px;
  text-align: center;
  font-size: 13px;
  color: var(--ui-text-muted);
}
.skeleton-cell {
  padding: 12px;
}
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
@container usage-scroll (min-width: 1120px) {
  .cell-ellipsis.is-model-sm {
    max-width: 200px;
  }
}
@container usage-scroll (min-width: 1260px) {
  .cell-ellipsis.is-model-sm {
    max-width: 240px;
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
@media (max-width: 767.98px) {
  .breakdown-table-wrap {
    display: none;
  }
  .breakdown-mobile-list {
    display: flex;
  }
}
</style>
