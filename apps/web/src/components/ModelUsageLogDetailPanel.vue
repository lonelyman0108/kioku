<script setup lang="ts">
import type { ModelCallLogDetail, ModelCallLogItem } from '@kioku/contracts'
import { computed } from 'vue'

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
  return `${formatInteger(total)} token`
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
          {{ item.errorCategory ? modelErrorCategoryLabels[item.errorCategory] : '调用失败' }}
          <template v-if="item.httpStatus"> （HTTP {{ item.httpStatus }}） </template>
        </strong>
        <template v-if="item.errorMessage">：{{ item.errorMessage }}</template>
      </span>
      <span class="exp-banner-meta tabular-nums">总尝试 {{ item.attemptCount }} 次</span>
    </div>

    <div v-else-if="item.status === 'cancelled'" class="exp-banner is-warn">
      <span class="exp-banner-copy">
        <strong>调用已取消</strong>
        <template v-if="item.errorMessage">：{{ item.errorMessage }}</template>
      </span>
      <span class="exp-banner-meta tabular-nums">总尝试 {{ item.attemptCount }} 次</span>
    </div>

    <div v-if="item.status === 'ok' && item.usageStatus === 'missing'" class="exp-banner is-warn">
      <span class="exp-banner-copy">
        <strong>上游未上报 token 用量</strong>
        （未记为 0，不影响单次均耗统计）
      </span>
      <span class="exp-banner-meta tabular-nums">
        本地字符参考：输入 {{ formatInteger(item.inputChars) }} 字 / 输出
        {{ formatInteger(item.outputChars) }} 字（{{ item.inputCount }} 条）
      </span>
    </div>

    <!-- 可视化双诊断条：耗时构成 + token 构成 -->
    <div class="diag-grid">
      <div class="diag-card">
        <div class="diag-head">
          <strong>耗时构成</strong>
          <span class="tabular-nums">
            总计 {{ formatDurationMs(item.durationMs) }}
            <template v-if="item.ttftMs !== null">
              · 首字 {{ formatDurationMs(item.ttftMs) }}（{{ ttftPercent }}%）
            </template>
            <template v-else-if="item.isStream">
              · {{ item.status === 'ok' ? '未记录首字' : '未达首字即中止' }}
            </template>
            <template v-else>· 非流式请求</template>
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
              首字等待 {{ formatDurationMs(item.ttftMs) }}
            </span>
            <span>
              <span class="legend-dot seg-gen" aria-hidden="true" />
              生成传输
              {{ formatDurationMs(Math.max(0, item.durationMs - item.ttftMs)) }}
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
              <strong>{{ formatInteger(tokenBreakdown.displayTotal) }}</strong>
              token · 估算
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
              缓存命中 {{ formatInteger(tokenBreakdown.cached)
              }}<template v-if="tokenBreakdown.cacheRate !== null"
                >（{{ formatPercent(tokenBreakdown.cacheRate, 0) }}）</template
              >
            </span>
            <span>
              <span class="legend-dot seg-inp" aria-hidden="true" />
              普通输入 {{ formatInteger(tokenBreakdown.plainInput) }}
            </span>
            <span v-if="tokenBreakdown.reasoning > 0">
              <span class="legend-dot seg-reason" aria-hidden="true" />
              推理 {{ formatInteger(tokenBreakdown.reasoning) }}
            </span>
            <span v-if="item.completionTokens !== null">
              <span class="legend-dot seg-out" aria-hidden="true" />
              常规输出 {{ formatInteger(tokenBreakdown.plainOutput) }}
            </span>
          </div>
        </template>
      </div>
    </div>

    <!-- 结构化元数据（统一左对齐键值） -->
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
              v-if="item.responseModel && item.responseModel !== item.requestedModel"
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
            <span v-if="item.finishReason" class="font-mono"> · {{ item.finishReason }} </span>
          </span>
        </div>
        <div class="kv-row">
          <span class="kv-k">思考等级</span>
          <span class="kv-v">
            <span>
              {{ item.reasoningEffort ? reasoningEffortLabels[item.reasoningEffort] : '不适用' }}
            </span>
            <span v-if="item.reasoningFallback" class="status-tag is-warn">已降级回退</span>
          </span>
        </div>
        <div class="kv-row">
          <span class="kv-k">上游 Request ID</span>
          <span class="kv-v">
            <template v-if="loading && !detail">
              <span class="text-muted-cell">加载中…</span>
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
            <template v-if="detail?.entries.length">
              <template v-for="refEntry in detail.entries" :key="refEntry.id">
                <span
                  v-if="refEntry.deleted"
                  class="status-tag is-muted"
                  :title="refEntry.title ?? refEntry.shortId"
                >
                  <span>
                    <span class="font-mono">{{ refEntry.shortId }}</span
                    >（已删除）
                  </span>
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
              class="kv-action-btn"
              @click.stop="emit('filterDreamRun', item.dreamRunId)"
            >
              <span class="kv-btn-label"
                >筛选 <span class="font-mono">{{ item.dreamRunId }}</span></span
              >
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
              class="kv-action-btn"
              @click.stop="emit('filterJob', item.jobId)"
            >
              <span class="kv-btn-label"
                >筛选 <span class="font-mono">{{ item.jobId }}</span></span
              >
            </UButton>
            <span v-else class="text-muted-cell">—</span>
          </span>
        </div>
        <div class="kv-row">
          <span class="kv-k">输入规模</span>
          <span class="kv-v tabular-nums">
            {{ formatInteger(item.inputCount) }} 条 · 输入 {{ formatInteger(item.inputChars) }} 字 /
            输出 {{ formatInteger(item.outputChars) }} 字
          </span>
        </div>
      </div>
    </div>

    <p v-if="error" class="detail-err-note" role="alert">{{ error }}</p>

    <!-- 重试 / 降级 / 扩容时间线（仅 attemptCount > 1 时展示） -->
    <div
      v-if="item.attemptCount > 1 && detail?.retryAttempts && detail.retryAttempts.length > 0"
      class="retry-box"
    >
      <div class="retry-head">
        <span>重试 / 降级 / 扩容时间线</span>
        <span class="retry-head-sub tabular-nums">
          共 {{ item.attemptCount }} 次尝试（token 已按实计累加）
        </span>
      </div>

      <!-- 宽容器下保持高密五列表 -->
      <div class="retry-table-wrap">
        <table class="retry-table">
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
                <template v-else>正常完成</template>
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
              <span class="retry-tl-seq tabular-nums">第 {{ attempt.attempt }} 次</span>
              <span class="retry-tl-kind">
                {{ modelRetryAttemptKindLabels[attempt.kind] ?? attempt.kind }}
              </span>
            </span>
            <span class="retry-tl-metric tabular-nums">
              {{ attempt.httpStatus ? `HTTP ${attempt.httpStatus}` : '无状态码' }} ·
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
              <template v-else>正常完成</template>
            </span>
          </div>
        </li>
      </ol>
    </div>

    <!-- 脱敏预览折叠区（仅存在 payloadPreview 时默认折叠显示） -->
    <div v-if="detail?.payloadPreview" class="preview-box">
      <button
        type="button"
        class="preview-toggle"
        :aria-expanded="previewOpen"
        @click.stop="emit('togglePreview')"
      >
        <span class="preview-toggle-lead">
          <UIcon
            :name="previewOpen ? icons.chevronDown : icons.chevronRight"
            class="row-chevron-icon"
            aria-hidden="true"
          />
          <strong>脱敏内容预览</strong>
          <span class="preview-toggle-hint"> ≤ 2KB · 已清洗敏感串 · 不进入导出备份 </span>
        </span>
        <span class="status-tag is-warn">
          {{ detail.payloadPreview.truncated ? '已截断' : '排障预览' }}
        </span>
      </button>

      <div v-if="previewOpen" class="preview-content">
        <div class="preview-col">
          <div class="preview-label">请求摘要（脱敏）</div>
          <pre class="preview-pre font-mono">{{
            detail.payloadPreview.inputPreview || '（空）'
          }}</pre>
        </div>
        <div class="preview-col">
          <div class="preview-label">响应摘要（脱敏）</div>
          <pre class="preview-pre font-mono">{{
            detail.payloadPreview.outputPreview || '（空）'
          }}</pre>
        </div>
      </div>
    </div>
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

.row-chevron-icon {
  display: inline-block;
  flex: none;
  width: 14px;
  height: 14px;
  color: var(--ui-text-muted);
}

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
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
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
  min-width: 0;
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
.retry-box {
  min-width: 0;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
}

.retry-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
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

.retry-table-wrap {
  overflow-x: auto;
}

.retry-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.retry-table th {
  padding: 6px 10px;
  border-bottom: 1px solid var(--ui-rule);
  background: var(--ui-bg-muted);
  text-align: left;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
  white-space: nowrap;
}

.retry-table td {
  padding: 6px 10px;
  border-bottom: 1px solid var(--ui-border);
  vertical-align: middle;
  white-space: nowrap;
}

.retry-table tbody tr:last-child td {
  border-bottom: none;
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

/* 脱敏预览折叠区 */
.preview-box {
  min-width: 0;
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
  min-width: 0;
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

.preview-col {
  min-width: 0;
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
  overflow-wrap: anywhere;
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
  .preview-toggle {
    min-height: 36px;
  }
  .status-tag.is-clickable {
    height: auto;
    min-height: 36px;
    padding: 4px 10px;
  }
  .kv-action-btn {
    min-height: 36px;
  }
}
</style>
