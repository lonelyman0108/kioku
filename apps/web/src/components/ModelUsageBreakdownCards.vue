<script setup lang="ts">
import type {
  ModelCallPurpose,
  ModelKind,
  ModelUsageModelStat,
  ModelUsagePurposeStat,
} from '@kioku/contracts'
import { computed } from 'vue'

import { t, type WebMessageKey } from '../i18n'
import { modelCallPurposeLabels } from '../labels'
import {
  formatBreakdownCost,
  formatCompactTokens,
  formatDurationMs,
  formatInteger,
  formatPercent,
  type UsageBreakdownDimension,
} from '../modelUsage'
import SegmentedChoice from './SegmentedChoice.vue'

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

const activeDimension = defineModel<UsageBreakdownDimension>('dimension', { default: 'purpose' })

const u = (key: UsageKey, params?: Record<string, string | number>) =>
  t(`settings.usage.${key}`, params)
const kindLabel = (kind: ModelKind) => (kind === 'chat_llm' ? u('kindChat') : u('kindEmbedding'))
const purposeLabel = (purpose: ModelCallPurpose) => modelCallPurposeLabels[purpose] ?? purpose
const fmtCalls = (n: number) => u('callsCountShort', { count: formatInteger(n) })
const fmtAvgLatency = (ms: number | null) =>
  u('avgLatencyShort', { duration: formatDurationMs(ms) })
const fmtTokensCompact = (n: number) => u('detail.tokenCount', { count: formatCompactTokens(n) })
const fmtCacheRate = (r: number) => u('cacheRateShort', { rate: formatPercent(r, 0) })

const PURPOSE_COLS: readonly UsageKey[] = [
  'colPurpose',
  'colCalls',
  'colTokens',
  'colShare',
  'colAvgLatency',
  'colCost',
]
const MODEL_COLS: readonly UsageKey[] = [
  'colModel',
  'colType',
  'colCalls',
  'colTokens',
  'colCacheRate',
  'colAvgLatency',
  'colCost',
]

const isPurpose = computed(() => activeDimension.value === 'purpose')
const headerKeys = computed(() => (isPurpose.value ? PURPOSE_COLS : MODEL_COLS))
const hasRows = computed(() =>
  isPurpose.value ? props.byPurpose.length > 0 : props.byModel.length > 0,
)
const emptyText = computed(() => (isPurpose.value ? u('emptyByPurpose') : u('emptyByModel')))

const dimensionChoiceItems = computed(() =>
  (
    [
      ['purpose', 'breakdownByPurpose', props.byPurpose.length],
      ['model', 'breakdownByModel', props.byModel.length],
    ] as const
  ).map(([value, key, count]) => ({
    value,
    label: !props.loading && count > 0 ? `${u(key)} ${formatInteger(count)}` : u(key),
  })),
)

function purposeShareText(tokens: number): string {
  if (props.totalTokens <= 0) return '—'
  return formatPercent(tokens / props.totalTokens, 0)
}
</script>

<template>
  <div class="k-card breakdown-card">
    <div class="k-card-head">
      <span>{{ u('breakdownTitle') }}</span>
      <SegmentedChoice
        v-model="activeDimension"
        :items="dimensionChoiceItems"
        :label="u('breakdownSwitchAria')"
        compact
        class="tabular-nums"
      />
    </div>

    <div class="table-scroll breakdown-table-wrap">
      <table class="k-table is-compact is-tight">
        <thead>
          <tr>
            <th v-for="key in headerKeys" :key="key">{{ u(key) }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading">
            <td :colspan="headerKeys.length" class="skeleton-cell">
              <div class="space-y-2">
                <USkeleton v-for="n in 3" :key="n" class="h-6 w-full" />
              </div>
            </td>
          </tr>
          <tr v-else-if="!hasRows">
            <td :colspan="headerKeys.length" class="empty-cell">{{ emptyText }}</td>
          </tr>
          <template v-else-if="isPurpose">
            <tr
              v-for="row in byPurpose"
              :key="row.purpose"
              class="is-clickable"
              @click="emit('selectPurpose', row.purpose)"
            >
              <td class="cell-ellipsis is-purpose-sm" :title="purposeLabel(row.purpose)">
                <button
                  type="button"
                  class="breakdown-cell-btn"
                  :title="purposeLabel(row.purpose)"
                  :aria-label="u('filterLogsByPurposeAria', { purpose: purposeLabel(row.purpose) })"
                  @click.stop="emit('selectPurpose', row.purpose)"
                >
                  <span class="k-truncate">{{ purposeLabel(row.purpose) }}</span>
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
          </template>
          <template v-else>
            <tr
              v-for="row in byModel"
              :key="`${row.modelKind}:${row.model}`"
              class="is-clickable"
              @click="emit('selectModel', row.model)"
            >
              <td class="cell-ellipsis is-model-sm" :title="row.model">
                <button
                  type="button"
                  class="breakdown-cell-btn font-mono"
                  :title="row.model"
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
          </template>
        </tbody>
      </table>
    </div>

    <div class="breakdown-mobile-list">
      <div v-if="loading" class="skeleton-cell">
        <div class="space-y-2">
          <USkeleton v-for="n in 3" :key="n" class="h-11 w-full" />
        </div>
      </div>
      <div v-else-if="!hasRows" class="empty-cell">{{ emptyText }}</div>
      <template v-else-if="isPurpose">
        <button
          v-for="row in byPurpose"
          :key="`m-p:${row.purpose}`"
          type="button"
          class="breakdown-mobile-row tabular-nums"
          @click="emit('selectPurpose', row.purpose)"
        >
          <span class="bm-top">
            <strong class="k-truncate bm-title" :title="purposeLabel(row.purpose)">
              {{ purposeLabel(row.purpose) }}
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
      </template>
      <template v-else>
        <button
          v-for="row in byModel"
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
      </template>
    </div>
  </div>
</template>

<style scoped>
:is(.breakdown-card, .breakdown-mobile-row) {
  display: flex;
  flex-direction: column;
}
.breakdown-card {
  min-width: 0;
}
.table-scroll {
  min-width: 0;
  overflow-x: auto;
}
.cell-ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
}
:is(.cell-ellipsis.is-purpose-sm, .cell-ellipsis.is-model-sm) {
  --cell-max-w: 280px;
  max-width: var(--cell-max-w);
}
.breakdown-cell-btn {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: min(100%, var(--cell-max-w, 100%));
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
:is(.bm-title, .bm-model) {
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
  .breakdown-table-wrap {
    max-height: 250px;
    overflow-y: auto;
    scroll-padding-top: 34px;
  }
  .breakdown-table-wrap .k-table {
    border-collapse: separate;
    border-spacing: 0;
  }
  .breakdown-table-wrap thead th {
    position: sticky;
    top: 0;
    z-index: 1;
  }
  .cell-ellipsis.is-purpose-sm {
    --cell-max-w: 168px;
  }
  .cell-ellipsis.is-model-sm {
    --cell-max-w: 164px;
  }
}
@container usage-scroll (min-width: 1260px) {
  :is(.cell-ellipsis.is-purpose-sm, .cell-ellipsis.is-model-sm) {
    --cell-max-w: 210px;
  }
}
@media (max-width: 767.98px) {
  .k-card-head {
    padding: 8px 12px;
    gap: 6px 10px;
  }
  .breakdown-table-wrap {
    display: none;
  }
  .breakdown-mobile-list {
    display: flex;
  }
}
</style>
