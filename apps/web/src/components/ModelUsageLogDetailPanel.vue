<script setup lang="ts">
import type { ModelCallLogDetail, ModelCallLogItem } from '@kioku/contracts'
import { computed } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'
import {
  formatModelCallPurpose,
  modelCallTriggerLabels,
  modelErrorCategoryLabels,
  modelRetryAttemptKindLabels,
  reasoningEffortLabels,
} from '../labels'
import { formatCostMicros, formatDurationMs, formatInteger, formatPercent } from '../modelUsage'
import { entryRoute } from '../routes'

const props = withDefaults(
  defineProps<{
    item: ModelCallLogItem
    detail?: ModelCallLogDetail
    loading?: boolean
    error?: string
    previewOpen: boolean
    inCard?: boolean
  }>(),
  {
    detail: undefined,
    loading: false,
    error: undefined,
    inCard: false,
  },
)

const emit = defineEmits<{
  copyRequestId: [requestId: string]
  filterDreamRun: [runId: string]
  filterJob: [jobId: string]
  togglePreview: []
}>()

const ttftPercent = computed(() => {
  if (props.item.ttftMs === null || props.item.durationMs <= 0) return 0
  return Math.max(4, Math.min(96, Math.round((props.item.ttftMs / props.item.durationMs) * 100)))
})

const tokenBreakdown = computed(() => {
  const prompt = props.item.promptTokens ?? 0
  const completion = props.item.completionTokens ?? 0
  const cached = Math.min(prompt, props.item.cachedPromptTokens ?? 0)
  const plainInput = Math.max(0, prompt - cached)
  const reasoning = Math.min(completion, props.item.reasoningTokens ?? 0)
  const plainOutput = Math.max(0, completion - reasoning)
  const sum = Math.max(1, cached + plainInput + reasoning + plainOutput)
  const displayTotal = props.item.totalTokens ?? prompt + completion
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
})

function formatAttemptTokens(attempt: {
  promptTokens: number | null
  completionTokens: number | null
}): string {
  if (attempt.promptTokens === null && attempt.completionTokens === null) return '—'
  const total = (attempt.promptTokens ?? 0) + (attempt.completionTokens ?? 0)
  return t('settings.usage.detail.tokenCount', { count: formatInteger(total) })
}
</script>

<template>
  <div
    class="exp-panel"
    :class="{
      'is-card': inCard,
      'is-err': item.status === 'error',
      'is-warn': item.status === 'ok' && item.usageStatus === 'missing',
    }"
    @click.stop
  >
    <!-- 按需异常 / 未上报说明横幅 -->
    <div v-if="item.status === 'error'" class="exp-banner is-err">
      <span class="exp-banner-copy">
        <strong>
          {{
            item.errorCategory
              ? modelErrorCategoryLabels[item.errorCategory]
              : t('settings.usage.detail.callFailed')
          }}<template v-if="item.httpStatus">{{
            t('settings.usage.detail.httpStatusBadge', { status: item.httpStatus })
          }}</template>
        </strong>
        <template v-if="item.errorMessage">{{
          t('settings.usage.detail.errorMessageSuffix', { message: item.errorMessage })
        }}</template>
      </span>
      <span class="exp-banner-meta tabular-nums">
        {{ t('settings.usage.detail.totalAttempts', { count: item.attemptCount }) }}
      </span>
    </div>

    <div v-else-if="item.status === 'cancelled'" class="exp-banner is-warn">
      <span class="exp-banner-copy">
        <strong>{{ t('settings.usage.detail.callCancelled') }}</strong>
        <template v-if="item.errorMessage">{{
          t('settings.usage.detail.errorMessageSuffix', { message: item.errorMessage })
        }}</template>
      </span>
      <span class="exp-banner-meta tabular-nums">
        {{ t('settings.usage.detail.totalAttempts', { count: item.attemptCount }) }}
      </span>
    </div>

    <div v-if="item.status === 'ok' && item.usageStatus === 'missing'" class="exp-banner is-warn">
      <span class="exp-banner-copy">
        <strong>{{ t('settings.usage.detail.usageMissingTitle') }}</strong
        >{{ t('settings.usage.detail.usageMissingNote') }}
      </span>
      <span class="exp-banner-meta tabular-nums">
        {{
          t('settings.usage.detail.charReference', {
            input: formatInteger(item.inputChars),
            output: formatInteger(item.outputChars),
            count: item.inputCount,
          })
        }}
      </span>
    </div>

    <!-- 可视化双诊断条：耗时构成 + token 构成 -->
    <div class="diag-grid">
      <div class="k-card diag-card">
        <div class="diag-head">
          <strong>{{ t('settings.usage.detail.latencyTitle') }}</strong>
          <span class="tabular-nums">
            {{
              t('settings.usage.detail.latencyTotal', {
                duration: formatDurationMs(item.durationMs),
              })
            }}
            <template v-if="item.ttftMs !== null">
              ·
              {{
                t('settings.usage.detail.latencyTtft', {
                  ttft: formatDurationMs(item.ttftMs),
                  pct: ttftPercent,
                })
              }}
            </template>
            <template v-else-if="item.isStream">
              ·
              {{
                item.status === 'ok'
                  ? t('settings.usage.detail.ttftUnrecorded')
                  : t('settings.usage.detail.ttftAborted')
              }}
            </template>
            <template v-else>· {{ t('settings.usage.detail.nonStreaming') }}</template>
          </span>
        </div>
        <div class="diag-bar">
          <template v-if="item.ttftMs !== null">
            <div class="seg-ttft" :style="{ width: `${ttftPercent}%` }" />
            <div class="seg-gen" :style="{ width: `${100 - ttftPercent}%` }" />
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
              {{ t('settings.usage.detail.ttftWait', { duration: formatDurationMs(item.ttftMs) }) }}
            </span>
            <span>
              <span class="legend-dot seg-gen" aria-hidden="true" />
              {{
                t('settings.usage.detail.generationTransfer', {
                  duration: formatDurationMs(Math.max(0, item.durationMs - item.ttftMs)),
                })
              }}
            </span>
          </template>
          <span v-else>
            <span
              class="legend-dot"
              :class="item.status === 'error' ? 'seg-err' : 'seg-gen'"
              aria-hidden="true"
            />
            {{
              t('settings.usage.detail.endToEndDuration', {
                duration: formatDurationMs(item.durationMs),
              })
            }}
          </span>
        </div>
      </div>

      <div class="k-card diag-card">
        <template v-if="item.usageStatus === 'missing'">
          <div class="diag-head">
            <strong>{{ t('settings.usage.detail.tokenCostTitle') }}</strong>
            <span class="tone-warn">{{ t('settings.usage.notReported') }}</span>
          </div>
          <div class="diag-missing-note tabular-nums">
            {{
              t('settings.usage.detail.missingTokenSummary', {
                inputChars: formatInteger(item.inputChars),
                outputChars: formatInteger(item.outputChars),
                inputCount: formatInteger(item.inputCount),
              })
            }}
          </div>
        </template>
        <template v-else>
          <div class="diag-head">
            <strong>{{ t('settings.usage.detail.tokenCostTitle') }}</strong>
            <span class="tabular-nums">
              {{ t('settings.usage.detail.tokenTotalPrefix') }}
              <strong>{{ formatInteger(tokenBreakdown.displayTotal) }}</strong>
              {{ t('settings.usage.detail.tokenUnit') }} ·
              {{ t('settings.usage.detail.estimatedPrefix') }}
              <strong>{{ formatCostMicros(item.estimatedCostMicros, item.costCurrency) }}</strong>
            </span>
          </div>
          <div class="diag-bar">
            <div
              v-if="tokenBreakdown.pctCache > 0"
              class="seg-cache"
              :style="{ width: `${tokenBreakdown.pctCache}%` }"
            />
            <div
              v-if="tokenBreakdown.pctInput > 0"
              class="seg-inp"
              :style="{ width: `${tokenBreakdown.pctInput}%` }"
            />
            <div
              v-if="tokenBreakdown.pctReasoning > 0"
              class="seg-reason"
              :style="{ width: `${tokenBreakdown.pctReasoning}%` }"
            />
            <div
              v-if="tokenBreakdown.pctOutput > 0"
              class="seg-out"
              :style="{ width: `${tokenBreakdown.pctOutput}%` }"
            />
          </div>
          <div class="diag-legend tabular-nums">
            <span v-if="tokenBreakdown.cached > 0">
              <span class="legend-dot seg-cache" aria-hidden="true" />
              {{
                tokenBreakdown.cacheRate !== null
                  ? t('settings.usage.detail.cachedHitWithRate', {
                      count: formatInteger(tokenBreakdown.cached),
                      rate: formatPercent(tokenBreakdown.cacheRate, 0),
                    })
                  : t('settings.usage.detail.cachedHit', {
                      count: formatInteger(tokenBreakdown.cached),
                    })
              }}
            </span>
            <span>
              <span class="legend-dot seg-inp" aria-hidden="true" />
              {{
                t('settings.usage.detail.plainInput', {
                  count: formatInteger(tokenBreakdown.plainInput),
                })
              }}
            </span>
            <span v-if="tokenBreakdown.reasoning > 0">
              <span class="legend-dot seg-reason" aria-hidden="true" />
              {{
                t('settings.usage.detail.reasoningCount', {
                  count: formatInteger(tokenBreakdown.reasoning),
                })
              }}
            </span>
            <span v-if="item.completionTokens !== null">
              <span class="legend-dot seg-out" aria-hidden="true" />
              {{
                t('settings.usage.detail.plainOutput', {
                  count: formatInteger(tokenBreakdown.plainOutput),
                })
              }}
            </span>
          </div>
        </template>
      </div>
    </div>

    <!-- 结构化元数据（统一左对齐键值） -->
    <div class="meta-grid">
      <div class="k-card meta-card">
        <div class="meta-title">{{ t('settings.usage.detail.requestRouting') }}</div>
        <div class="kv-row">
          <span class="kv-k">{{ t('settings.usage.detail.triggerPurpose') }}</span>
          <span class="kv-v">
            {{ modelCallTriggerLabels[item.triggerSource] }} ·
            {{ formatModelCallPurpose(item.purpose, item.subStage) }}
          </span>
        </div>
        <div class="kv-row">
          <span class="kv-k">{{ t('settings.usage.detail.modelRouting') }}</span>
          <span class="kv-v font-mono">
            <span>{{ item.requestedModel }}</span>
            <span
              v-if="item.responseModel && item.responseModel !== item.requestedModel"
              class="tone-warn"
            >
              → {{ item.responseModel }}
            </span>
          </span>
        </div>
        <div class="kv-row">
          <span class="kv-k">{{ t('settings.usage.detail.gatewayProtocol') }}</span>
          <span class="kv-v">
            <span class="font-mono">{{ item.baseUrlHost }}</span>
            <span>
              ·
              {{
                item.isStream
                  ? t('settings.usage.detail.streamSse')
                  : t('settings.usage.detail.nonStreamShort')
              }}
            </span>
            <span v-if="item.finishReason" class="font-mono"> · {{ item.finishReason }} </span>
          </span>
        </div>
        <div class="kv-row">
          <span class="kv-k">{{ t('settings.usage.detail.reasoningEffort') }}</span>
          <span class="kv-v">
            <span>
              {{
                item.reasoningEffort
                  ? reasoningEffortLabels[item.reasoningEffort]
                  : t('settings.usage.detail.notApplicable')
              }}
            </span>
            <span v-if="item.reasoningFallback" class="k-tag is-warn">
              {{ t('settings.usage.detail.reasoningFallback') }}
            </span>
          </span>
        </div>
        <div class="kv-row">
          <span class="kv-k">{{ t('settings.usage.detail.upstreamRequestId') }}</span>
          <span class="kv-v">
            <template v-if="loading && !detail">
              <span class="text-muted-cell">{{ t('common.loading') }}</span>
            </template>
            <template v-else-if="detail?.upstreamRequestId">
              <span class="font-mono kv-code-break">{{ detail.upstreamRequestId }}</span>
              <UButton
                type="button"
                size="xs"
                color="neutral"
                variant="outline"
                :icon="icons.copy"
                class="kv-action-btn shrink-0 whitespace-nowrap"
                @click.stop="emit('copyRequestId', detail.upstreamRequestId)"
              >
                {{ t('common.copy') }}
              </UButton>
            </template>
            <span v-else class="text-muted-cell">—</span>
          </span>
        </div>
      </div>

      <div class="k-card meta-card">
        <div class="meta-title">{{ t('settings.usage.detail.relationsTitle') }}</div>
        <div class="kv-row">
          <span class="kv-k">{{ t('settings.usage.relatedMemories') }}</span>
          <span class="kv-v">
            <template v-if="detail?.entries.length">
              <template v-for="refEntry in detail.entries" :key="refEntry.id">
                <span
                  v-if="refEntry.deleted"
                  class="k-tag is-neutral"
                  :title="refEntry.title ?? refEntry.shortId"
                >
                  <span>
                    <span class="font-mono">{{ refEntry.shortId }}</span
                    >{{ t('settings.usage.detail.deletedSuffix') }}
                  </span>
                </span>
                <RouterLink
                  v-else
                  :to="entryRoute(refEntry.shortId)"
                  class="k-tag is-info is-clickable font-mono"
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
                class="k-tag is-info is-clickable font-mono"
                @click.stop
              >
                {{ sid }}
              </RouterLink>
            </template>
            <span v-else class="text-muted-cell">
              {{ t('settings.usage.detail.noRelatedMemories') }}
            </span>
          </span>
        </div>
        <div class="kv-row">
          <span class="kv-k">{{ t('settings.usage.detail.organizeRun') }}</span>
          <span class="kv-v">
            <UButton
              v-if="item.dreamRunId"
              type="button"
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.filter"
              class="kv-action-btn"
              @click.stop="emit('filterDreamRun', item.dreamRunId)"
            >
              <span class="kv-btn-label"
                >{{ t('settings.usage.detail.filterById') }}
                <span class="font-mono">{{ item.dreamRunId }}</span></span
              >
            </UButton>
            <span v-else class="text-muted-cell">—</span>
          </span>
        </div>
        <div class="kv-row">
          <span class="kv-k">{{ t('settings.usage.detail.backgroundJob') }}</span>
          <span class="kv-v">
            <UButton
              v-if="item.jobId"
              type="button"
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.filter"
              class="kv-action-btn"
              @click.stop="emit('filterJob', item.jobId)"
            >
              <span class="kv-btn-label"
                >{{ t('settings.usage.detail.filterById') }}
                <span class="font-mono">{{ item.jobId }}</span></span
              >
            </UButton>
            <span v-else class="text-muted-cell">—</span>
          </span>
        </div>
        <div class="kv-row">
          <span class="kv-k">{{ t('settings.usage.detail.inputScale') }}</span>
          <span class="kv-v tabular-nums">
            {{
              t('settings.usage.detail.inputScaleValue', {
                count: formatInteger(item.inputCount),
                inputChars: formatInteger(item.inputChars),
                outputChars: formatInteger(item.outputChars),
              })
            }}
          </span>
        </div>
      </div>
    </div>

    <p v-if="error" class="detail-err-note" role="alert">{{ error }}</p>

    <!-- 重试 / 降级 / 扩容时间线（仅 attemptCount > 1 时展示） -->
    <div
      v-if="item.attemptCount > 1 && detail?.retryAttempts && detail.retryAttempts.length > 0"
      class="k-card"
    >
      <div class="k-card-head retry-head">
        <span>{{ t('settings.usage.detail.retryTimelineTitle') }}</span>
        <span class="retry-head-sub tabular-nums">
          {{ t('settings.usage.detail.retryTimelineSub', { count: item.attemptCount }) }}
        </span>
      </div>

      <!-- 宽容器下保持高密五列表 -->
      <div class="retry-table-wrap">
        <table class="k-table is-compact">
          <thead>
            <tr>
              <th>{{ t('settings.usage.detail.retryColSeq') }}</th>
              <th>{{ t('settings.usage.colType') }}</th>
              <th>{{ t('settings.usage.detail.retryColHttpDuration') }}</th>
              <th>{{ t('settings.usage.detail.retryColTokens') }}</th>
              <th>{{ t('settings.usage.detail.retryColNote') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="attempt in detail.retryAttempts" :key="attempt.attempt">
              <td class="tabular-nums">#{{ attempt.attempt }}</td>
              <td>{{ modelRetryAttemptKindLabels[attempt.kind] ?? attempt.kind }}</td>
              <td class="tabular-nums">
                {{ attempt.httpStatus ?? '—' }} · {{ formatDurationMs(attempt.durationMs) }}
              </td>
              <td class="tabular-nums">{{ formatAttemptTokens(attempt) }}</td>
              <td class="wrap-cell">
                <template v-if="attempt.note">{{ attempt.note }}</template>
                <template v-else-if="attempt.errorCategory">
                  {{ modelErrorCategoryLabels[attempt.errorCategory] }}
                </template>
                <template v-else>{{ t('settings.usage.detail.attemptCompleted') }}</template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- 窄容器下切换为无横滚纵向时间线列表 -->
      <ol class="retry-timeline-list">
        <li
          v-for="attempt in detail.retryAttempts"
          :key="`tl:${attempt.attempt}`"
          class="retry-timeline-item"
        >
          <div class="retry-tl-top">
            <span class="retry-tl-lead">
              <span class="retry-tl-seq tabular-nums">
                {{ t('settings.usage.detail.attemptOrdinal', { n: attempt.attempt }) }}
              </span>
              <span class="retry-tl-kind">
                {{ modelRetryAttemptKindLabels[attempt.kind] ?? attempt.kind }}
              </span>
            </span>
            <span class="retry-tl-metric tabular-nums">
              {{
                attempt.httpStatus
                  ? `HTTP ${attempt.httpStatus}`
                  : t('settings.usage.detail.noHttpStatus')
              }}
              ·
              {{ formatDurationMs(attempt.durationMs) }}
            </span>
          </div>
          <div class="retry-tl-sub">
            <span v-if="formatAttemptTokens(attempt) !== '—'" class="retry-tl-tokens tabular-nums">
              {{ formatAttemptTokens(attempt) }}
            </span>
            <span class="retry-tl-note">
              <template v-if="attempt.note">{{ attempt.note }}</template>
              <template v-else-if="attempt.errorCategory">
                {{ modelErrorCategoryLabels[attempt.errorCategory] }}
              </template>
              <template v-else>{{ t('settings.usage.detail.attemptCompleted') }}</template>
            </span>
          </div>
        </li>
      </ol>
    </div>

    <!-- 排障内容预览折叠区（有预览内容时默认折叠显示） -->
    <details v-if="detail?.payloadPreview" :open="previewOpen" class="k-disclosure">
      <summary @click.prevent.stop="emit('togglePreview')">
        <span class="preview-toggle-lead">
          <UIcon
            :name="previewOpen ? icons.chevronDown : icons.chevronRight"
            class="k-icon-14 k-icon-muted"
            aria-hidden="true"
          />
          <strong>{{ t('settings.usage.previewTitle') }}</strong>
          <span class="preview-toggle-hint">{{ t('settings.usage.detail.previewHint') }}</span>
        </span>
        <span class="k-tag is-warn">
          {{
            detail.payloadPreview.truncated
              ? t('settings.usage.detail.previewTruncated')
              : t('settings.usage.detail.previewTag')
          }}
        </span>
      </summary>

      <div v-if="previewOpen" class="k-disclosure-body preview-content">
        <div class="preview-col">
          <div class="preview-label">{{ t('settings.usage.detail.requestPreview') }}</div>
          <pre class="k-code-box preview-pre">{{ detail.payloadPreview.inputPreview || '—' }}</pre>
        </div>
        <div class="preview-col">
          <div class="preview-label">{{ t('settings.usage.detail.responsePreview') }}</div>
          <pre class="k-code-box preview-pre">{{ detail.payloadPreview.outputPreview || '—' }}</pre>
        </div>
      </div>
    </details>
  </div>
</template>

<style scoped>
.exp-panel {
  container-type: inline-size;
  container-name: exp-panel;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  box-sizing: border-box;
  padding: 14px 16px 16px 22px;
  border-top: 1px dashed var(--ui-border-accented);
  border-left: 3px solid var(--ui-rule);
  background: var(--ui-bg-bright);
}
.exp-panel:not(.is-card) {
  position: sticky;
  left: 0;
  width: 100cqi;
  max-width: 100%;
}
.exp-panel.is-card {
  width: 100%;
  padding: 12px;
}
.exp-panel.is-err {
  border-left-color: var(--ui-error);
}
.exp-panel.is-warn {
  border-left-color: var(--ui-warning);
}
.tone-warn {
  color: var(--ui-warning);
}
.text-muted-cell {
  color: var(--ui-text-muted);
}
.exp-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px 12px;
  padding: 8px 12px;
  font-size: 12px;
  line-height: 1.5;
}
.exp-banner-copy {
  min-width: 0;
  overflow-wrap: anywhere;
}
.exp-banner-meta {
  flex: none;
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
}
.diag-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 10px;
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
  line-height: 1.5;
  color: var(--ui-text-muted);
}

/* 结构化元数据：定宽键列 + 左对齐值列 */
.meta-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
  gap: 14px;
}
.meta-card {
  padding: 10px 12px;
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
  display: grid;
  grid-template-columns: 112px minmax(0, 1fr);
  align-items: baseline;
  gap: 6px 12px;
  padding: 5px 0;
  border-bottom: 1px dashed var(--ui-border);
  font-size: 12px;
  line-height: 1.5;
}
.kv-row:last-child {
  border-bottom: none;
}
.kv-k {
  color: var(--ui-text-muted);
}
.kv-v {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-start;
  gap: 6px;
  min-width: 0;
  text-align: left;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.kv-code-break {
  overflow-wrap: anywhere;
  word-break: break-all;
}
.kv-action-btn {
  max-width: 100%;
  justify-content: flex-start;
  text-align: left;
}
.kv-btn-label {
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-all;
}
.detail-err-note {
  margin: 0;
  font-size: 12px;
  color: var(--ui-error);
}

/* 重试时间线 */
.retry-head {
  gap: 6px 10px;
  padding: 6px 12px;
  font-size: 12px;
}
.retry-head-sub {
  font-weight: 400;
  color: var(--ui-text-muted);
}
.retry-table-wrap {
  overflow-x: auto;
}
.wrap-cell {
  white-space: normal;
  overflow-wrap: anywhere;
}
.retry-timeline-list {
  display: none;
  margin: 0;
  padding: 0;
  list-style: none;
}
.retry-timeline-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--ui-border);
  font-size: 12px;
}
.retry-timeline-item:last-child {
  border-bottom: none;
}
.retry-tl-top {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 8px;
}
.retry-tl-lead {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
}
.retry-tl-seq {
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.retry-tl-kind {
  color: var(--ui-text-toned);
}
.retry-tl-metric {
  color: var(--ui-text-muted);
}
.retry-tl-sub {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 10px;
  color: var(--ui-text-muted);
  line-height: 1.5;
}
.retry-tl-tokens {
  flex: none;
  color: var(--ui-text-toned);
}
.retry-tl-note {
  min-width: 0;
  overflow-wrap: anywhere;
}

/* 排障内容预览折叠区 */
.preview-toggle-lead {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.preview-toggle-hint {
  font-weight: 400;
  color: var(--ui-text-muted);
}
.preview-content {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.preview-col {
  min-width: 0;
}
.preview-label {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.preview-pre {
  margin-top: 4px;
  word-break: break-word;
  max-height: 180px;
  overflow-y: auto;
}

@container exp-panel (max-width: 780px) {
  .meta-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
}
@container exp-panel (max-width: 679.98px) {
  .diag-grid,
  .preview-content {
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
  .kv-row {
    grid-template-columns: 96px minmax(0, 1fr);
    gap: 4px 10px;
  }
  .retry-table-wrap {
    display: none;
  }
  .retry-timeline-list {
    display: block;
  }
}
@container exp-panel (max-width: 419.98px) {
  .kv-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
  }
  .exp-banner {
    padding: 8px 10px;
  }
}
@media (pointer: coarse) {
  .kv-action-btn {
    min-height: 36px;
  }
}
</style>
