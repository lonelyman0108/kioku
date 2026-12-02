<script setup lang="ts">
import type { BootPreviewResponse } from '@kioku/contracts'
import { computed } from 'vue'

import { t } from '../i18n'
import { runtimeName } from '../runtimes'
import { computeBudgetMetrics } from './bootPreviewModel'

const props = defineProps<{
  preview: BootPreviewResponse | null
  loading: boolean
}>()

const metrics = computed(() => (props.preview ? computeBudgetMetrics(props.preview) : null))
</script>

<template>
  <div class="budget-panel" :aria-label="t('memories.boot.budgetTitle')">
    <h4 class="block-title">{{ t('memories.boot.budgetTitle') }}</h4>

    <div v-if="loading && !preview" class="space-y-3">
      <USkeleton class="h-14 w-full" />
      <USkeleton class="h-24 w-full" />
      <USkeleton class="h-14 w-full" />
    </div>

    <template v-else-if="preview && metrics">
      <div class="metric-card">
        <div class="metric-head">
          <span class="metric-label">{{ t('memories.boot.totalRendered') }}</span>
          <span
            v-if="metrics.hostPct !== null"
            class="k-tag tabular-nums"
            :class="metrics.hostTone"
          >
            {{ metrics.hostPct }}%
          </span>
          <span v-else class="k-tag is-neutral">{{ t('memories.boot.noLimit') }}</span>
        </div>
        <div class="metric-big tabular-nums">
          {{ preview.totalRenderedChars.toLocaleString() }}
          <span class="metric-cap">
            {{
              preview.hostLimit
                ? t('memories.boot.charsCapUnit', { cap: preview.hostLimit.toLocaleString() })
                : t('memories.boot.charsUnit')
            }}
          </span>
        </div>
        <span class="metric-sub">
          {{
            preview.runtimeFamily
              ? t('memories.boot.includesGuideClient', {
                  client: runtimeName(preview.runtimeFamily),
                })
              : t('memories.boot.includesGuideUnlimited')
          }}
        </span>
      </div>

      <div class="metric-card metric-divider">
        <div class="metric-head">
          <span class="metric-label">{{ t('memories.boot.fullExpanded') }}</span>
          <span class="legend-val tabular-nums">
            {{ preview.usedFullChars.toLocaleString() }}
            <span class="legend-sub">
              {{ t('memories.boot.charsCapUnit', { cap: preview.fullBudget.toLocaleString() }) }}
            </span>
          </span>
        </div>

        <div class="seg-wrap">
          <div
            class="seg-track"
            role="img"
            :aria-label="
              t('memories.boot.fullBreakdownAria', {
                exact: metrics.bucketChars.exact.toLocaleString(),
                context: metrics.bucketChars.context.toLocaleString(),
                global: metrics.bucketChars.global.toLocaleString(),
              })
            "
          >
            <div class="seg-part is-exact" :style="{ width: `${metrics.segmentWidths.exact}%` }" />
            <div
              class="seg-part is-context"
              :style="{ width: `${metrics.segmentWidths.context}%` }"
            />
            <div
              class="seg-part is-global"
              :class="{ 'is-warn': metrics.globalNearCap }"
              :style="{ width: `${metrics.segmentWidths.global}%` }"
            />
          </div>
          <div class="cap-line" aria-hidden="true" />
          <span class="cap-label tabular-nums" aria-hidden="true">
            {{ t('memories.boot.globalCapHalf') }}
          </span>
        </div>

        <div class="bucket-legend">
          <div class="legend-row">
            <span class="swatch is-exact" aria-hidden="true" />
            <span class="legend-name">
              {{ t('memories.boot.bucketExactCount', { count: metrics.bucketCounts.exact }) }}
            </span>
            <span class="legend-val tabular-nums">
              {{
                t('memories.boot.charsCount', { count: metrics.bucketChars.exact.toLocaleString() })
              }}
            </span>
          </div>
          <div class="legend-row">
            <span class="swatch is-context" aria-hidden="true" />
            <span class="legend-name">
              {{ t('memories.boot.bucketContextCount', { count: metrics.bucketCounts.context }) }}
            </span>
            <span class="legend-val tabular-nums">
              {{
                t('memories.boot.charsCount', {
                  count: metrics.bucketChars.context.toLocaleString(),
                })
              }}
            </span>
          </div>
          <div class="legend-row">
            <span
              class="swatch is-global"
              :class="{ 'is-warn': metrics.globalNearCap }"
              aria-hidden="true"
            />
            <span class="legend-name">
              {{ t('memories.boot.bucketGlobalCount', { count: metrics.bucketCounts.global }) }}
            </span>
            <span class="legend-val tabular-nums">
              {{ metrics.bucketChars.global.toLocaleString() }}
              <span class="legend-sub">/ {{ preview.globalCapChars.toLocaleString() }}</span>
            </span>
          </div>
          <div v-if="metrics.fullOverheadChars > 0" class="legend-row">
            <span class="swatch is-overhead" aria-hidden="true" />
            <span class="legend-name">{{ t('memories.boot.bucketOverhead') }}</span>
            <span class="legend-val tabular-nums">
              {{
                t('memories.boot.charsCount', {
                  count: metrics.fullOverheadChars.toLocaleString(),
                })
              }}
            </span>
          </div>
        </div>
      </div>

      <div class="metric-card metric-divider">
        <div class="metric-head">
          <span class="metric-label">{{ t('memories.boot.catalogSection') }}</span>
          <span class="legend-val tabular-nums">
            {{ preview.usedCatalogChars.toLocaleString() }}
            <span class="legend-sub">
              {{ t('memories.boot.charsCapUnit', { cap: preview.catalogBudget.toLocaleString() }) }}
            </span>
          </span>
        </div>
        <div class="meter-track" aria-hidden="true">
          <div
            class="meter-fill"
            :class="{ 'is-warn': metrics.catalogPct >= 85 }"
            :style="{ width: `${metrics.catalogPct}%` }"
          />
        </div>
        <span class="metric-sub tabular-nums">
          {{
            t('memories.boot.catalogSummary', {
              indexed: preview.indexed.length,
              demoted: preview.demoted.length,
            })
          }}
        </span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.budget-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
}
.block-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}
.metric-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.metric-divider {
  padding-top: 10px;
  border-top: 1px solid var(--ui-border);
}
.metric-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.metric-label {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.metric-big {
  font-size: 18px;
  font-weight: 600;
  line-height: 1.25;
  color: var(--ui-text-highlighted);
}
.metric-cap {
  font-size: 12px;
  font-weight: 400;
  color: var(--ui-text-muted);
}
.metric-sub {
  font-size: 12px;
  color: var(--ui-text-dimmed);
}
.seg-wrap {
  position: relative;
  padding-top: 2px;
  padding-bottom: 16px;
}
.seg-track {
  display: flex;
  height: 8px;
  width: 100%;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-elevated);
  overflow: hidden;
}
.seg-part {
  height: 100%;
  flex: none;
}
.seg-part.is-exact,
.swatch.is-exact {
  background: var(--ui-info);
}
.seg-part.is-context,
.swatch.is-context {
  background: var(--ui-success);
}
.seg-part.is-global,
.swatch.is-global {
  background: var(--ui-text-muted);
}
.seg-part.is-global.is-warn,
.swatch.is-global.is-warn {
  background: var(--ui-warning);
}
.swatch.is-overhead {
  border: 1px dashed var(--ui-border-accented);
  background: var(--ui-bg-elevated);
}
.cap-line {
  position: absolute;
  top: 0;
  bottom: 14px;
  left: 50%;
  width: 1px;
  background: var(--ui-rule);
  pointer-events: none;
}
.cap-label {
  position: absolute;
  top: 11px;
  left: 50%;
  transform: translateX(-50%);
  font-size: 12px;
  line-height: 1.1;
  color: var(--ui-text-dimmed);
  white-space: nowrap;
  pointer-events: none;
}
.bucket-legend {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.legend-row {
  display: grid;
  grid-template-columns: 10px minmax(0, 1fr) auto;
  align-items: center;
  gap: 7px;
  font-size: 12px;
}
.swatch {
  display: inline-block;
  width: 8px;
  height: 8px;
}
.legend-name {
  color: var(--ui-text-toned);
}
.legend-val {
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
  white-space: nowrap;
}
.legend-sub {
  font-weight: 400;
  color: var(--ui-text-dimmed);
}
.meter-track {
  height: 5px;
  width: 100%;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-elevated);
}
.meter-fill {
  height: 100%;
  background: var(--ui-rule);
}
.meter-fill.is-warn {
  background: var(--ui-warning);
}
</style>
