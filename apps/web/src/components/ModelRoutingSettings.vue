<script lang="ts">
import type {
  ModelBindingsConfig,
  ModelKind,
  ModelProviderConfig,
  ModelRef,
  ProviderModelItem,
} from '@kioku/contracts'

import { reasoningEffortLabels } from '../labels'
import type { SaveBarChange } from './ui/SaveBar.vue'

export const UNASSIGNED_MODEL_VALUE = '__none__'

export interface ResolvedModelTarget {
  provider: ModelProviderConfig
  model: ProviderModelItem
}

export function encodeModelRef(ref: ModelRef | null): string {
  if (!ref) return UNASSIGNED_MODEL_VALUE
  return `${ref.providerId}::${ref.modelId}`
}

export function decodeModelRef(raw: string): ModelRef | null {
  if (!raw || raw === UNASSIGNED_MODEL_VALUE) return null
  const sep = raw.indexOf('::')
  if (sep <= 0 || sep >= raw.length - 2) return null
  return {
    providerId: raw.slice(0, sep),
    modelId: raw.slice(sep + 2),
  }
}

export function resolveModelTarget(
  providers: readonly ModelProviderConfig[],
  ref: ModelRef | null,
  expectedKind: ModelKind,
): ResolvedModelTarget | null {
  if (!ref) return null
  const provider = providers.find((p) => p.id === ref.providerId)
  if (!provider) return null
  const model = provider.models.find((m) => m.id === ref.modelId && m.kind === expectedKind)
  if (!model) return null
  return { provider, model }
}

export function formatModelDisplay(
  providers: readonly ModelProviderConfig[],
  ref: ModelRef | null,
  expectedKind: ModelKind,
): string {
  if (!ref) return '不启用'
  const resolved = resolveModelTarget(providers, ref, expectedKind)
  if (!resolved) return `未找到模型（${ref.providerId} / ${ref.modelId}）`
  const modelName = resolved.model.label?.trim()
    ? `${resolved.model.label.trim()}（${resolved.model.model}）`
    : resolved.model.model
  const suffix = resolved.provider.enabled ? '' : '（所属渠道已停用）'
  return `${resolved.provider.name} / ${modelName}${suffix}`
}

export function buildModelSelectItems(
  providers: readonly ModelProviderConfig[],
  kind: ModelKind,
  currentRef: ModelRef | null,
): { value: string; label: string }[] {
  const items: { value: string; label: string }[] = [
    { value: UNASSIGNED_MODEL_VALUE, label: '不启用' },
  ]
  const seen = new Set<string>([UNASSIGNED_MODEL_VALUE])
  for (const provider of providers) {
    for (const model of provider.models) {
      if (model.kind !== kind) continue
      const value = encodeModelRef({ providerId: provider.id, modelId: model.id })
      if (seen.has(value)) continue
      seen.add(value)
      const modelName = model.label?.trim()
        ? `${model.label.trim()}（${model.model}）`
        : model.model
      const disabledSuffix = provider.enabled ? '' : '（所属渠道已停用）'
      items.push({
        value,
        label: `${provider.name} / ${modelName}${disabledSuffix}`,
      })
    }
  }
  if (currentRef) {
    const encoded = encodeModelRef(currentRef)
    if (!seen.has(encoded)) {
      items.push({
        value: encoded,
        label: `未找到模型（${currentRef.providerId} / ${currentRef.modelId}）`,
      })
    }
  }
  return items
}

function sameModelRef(a: ModelRef | null, b: ModelRef | null): boolean {
  if (a === null && b === null) return true
  if (!a || !b) return false
  return a.providerId === b.providerId && a.modelId === b.modelId
}

export function collectRoutingChanges(
  draft: ModelBindingsConfig,
  saved: ModelBindingsConfig,
  providers: readonly ModelProviderConfig[],
): SaveBarChange[] {
  const changes: SaveBarChange[] = []

  if (!sameModelRef(draft.embedding.modelRef, saved.embedding.modelRef)) {
    changes.push({
      label: '嵌入与向量索引模型',
      before: formatModelDisplay(providers, saved.embedding.modelRef, 'embedding'),
      after: formatModelDisplay(providers, draft.embedding.modelRef, 'embedding'),
    })
  }

  const savedFastRef = saved.fast.mode === 'custom' ? saved.fast.modelRef : null
  const draftFastRef = draft.fast.mode === 'custom' ? draft.fast.modelRef : null

  if (draft.fast.mode !== saved.fast.mode) {
    changes.push({
      label: '快速任务模型来源',
      before: saved.fast.mode === 'inherit' ? '跟随深度整理' : '单独指定模型',
      after: draft.fast.mode === 'inherit' ? '跟随深度整理' : '单独指定模型',
    })
  }
  if (
    (draft.fast.mode === 'custom' || saved.fast.mode === 'custom') &&
    !sameModelRef(draftFastRef, savedFastRef)
  ) {
    changes.push({
      label: '快速任务模型',
      before:
        saved.fast.mode === 'inherit'
          ? '跟随深度整理'
          : formatModelDisplay(providers, savedFastRef, 'chat_llm'),
      after:
        draft.fast.mode === 'inherit'
          ? '跟随深度整理'
          : formatModelDisplay(providers, draftFastRef, 'chat_llm'),
    })
  }
  if (draft.fast.reasoningEffort !== saved.fast.reasoningEffort) {
    changes.push({
      label: '快速任务思考等级',
      before: reasoningEffortLabels[saved.fast.reasoningEffort],
      after: reasoningEffortLabels[draft.fast.reasoningEffort],
    })
  }

  if (!sameModelRef(draft.organize.modelRef, saved.organize.modelRef)) {
    changes.push({
      label: '深度整理模型',
      before: formatModelDisplay(providers, saved.organize.modelRef, 'chat_llm'),
      after: formatModelDisplay(providers, draft.organize.modelRef, 'chat_llm'),
    })
  }
  if (draft.organize.reasoningEffort !== saved.organize.reasoningEffort) {
    changes.push({
      label: '深度整理思考等级',
      before: reasoningEffortLabels[saved.organize.reasoningEffort],
      after: reasoningEffortLabels[draft.organize.reasoningEffort],
    })
  }

  return changes
}
</script>

<script setup lang="ts">
import {
  REASONING_EFFORTS,
  type FastSlotMode,
  type ModelsSettingsResponse,
  type ModelSlot,
  type ReasoningEffort,
  type TestModelResponse,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { icons } from '../icons'
import { reasoningEffortDescriptions, reasoningEffortWireValues } from '../labels'
import { ME_KEY } from '../query'
import { modelUsageRoute, settingsRoute } from '../routes'
import Hint from './Hint.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import NoteLine from './ui/NoteLine.vue'
import ReadFailureNote from './ui/ReadFailureNote.vue'
import SaveBar from './ui/SaveBar.vue'
import SectionHeading from './ui/SectionHeading.vue'

interface SlotTestDisplay extends TestModelResponse {
  probedEffort?: ReasoningEffort
}

const FAST_MODE_ITEMS: readonly { value: FastSlotMode; label: string }[] = [
  { value: 'inherit', label: '跟随深度整理（默认）' },
  { value: 'custom', label: '单独指定模型' },
]

const reasoningSelectItems = REASONING_EFFORTS.map((value) => {
  const wire = reasoningEffortWireValues[value]
  return {
    value,
    label: wire
      ? `${reasoningEffortLabels[value]} · ${wire}`
      : `${reasoningEffortLabels[value]}（不注入参数）`,
  }
})

const dirtyModel = defineModel<boolean>('dirty', { default: false })
const toast = useToast()
const queryClient = useQueryClient()

const settingsQuery = useQuery({
  queryKey: ['models-settings'] as const,
  queryFn: () => api.modelsSettings(),
})

const inboxQuery = useQuery({
  queryKey: ['inbox'] as const,
  queryFn: () => api.inbox(),
  staleTime: 30_000,
})
const backfillState = computed(() => inboxQuery.data.value?.embeddingBackfill ?? null)
const backfillRunning = computed(() => Boolean(backfillState.value?.running))

const draft = reactive<ModelBindingsConfig>({
  embedding: { modelRef: null },
  fast: { mode: 'inherit', modelRef: null, reasoningEffort: 'default' },
  organize: { modelRef: null, reasoningEffort: 'default' },
})

function syncFromSaved(data: ModelsSettingsResponse) {
  draft.embedding = {
    modelRef: data.bindings.embedding.modelRef ? { ...data.bindings.embedding.modelRef } : null,
  }
  draft.fast = {
    mode: data.bindings.fast.mode,
    modelRef:
      data.bindings.fast.mode === 'custom' && data.bindings.fast.modelRef
        ? { ...data.bindings.fast.modelRef }
        : null,
    reasoningEffort: data.bindings.fast.reasoningEffort,
  }
  draft.organize = {
    modelRef: data.bindings.organize.modelRef ? { ...data.bindings.organize.modelRef } : null,
    reasoningEffort: data.bindings.organize.reasoningEffort,
  }
}

watch(
  () => settingsQuery.data.value,
  (data) => {
    if (data && !dirtyModel.value) syncFromSaved(data)
  },
  { immediate: true },
)

const providers = computed(() => settingsQuery.data.value?.providers ?? [])
const hasEmbeddingModels = computed(() =>
  providers.value.some((p) => p.models.some((m) => m.kind === 'embedding')),
)
const hasChatModels = computed(() =>
  providers.value.some((p) => p.models.some((m) => m.kind === 'chat_llm')),
)

const embeddingSelectItems = computed(() =>
  buildModelSelectItems(providers.value, 'embedding', draft.embedding.modelRef),
)
const fastSelectItems = computed(() =>
  buildModelSelectItems(providers.value, 'chat_llm', draft.fast.modelRef),
)
const organizeSelectItems = computed(() =>
  buildModelSelectItems(providers.value, 'chat_llm', draft.organize.modelRef),
)

const embeddingSelectValue = computed<string>({
  get: () => encodeModelRef(draft.embedding.modelRef),
  set: (value) => {
    draft.embedding.modelRef = decodeModelRef(value)
    delete testResults.embedding
  },
})

const fastSelectValue = computed<string>({
  get: () => encodeModelRef(draft.fast.modelRef),
  set: (value) => {
    draft.fast.modelRef = decodeModelRef(value)
    delete testResults.fast
  },
})

const organizeSelectValue = computed<string>({
  get: () => encodeModelRef(draft.organize.modelRef),
  set: (value) => {
    draft.organize.modelRef = decodeModelRef(value)
    delete testResults.organize
    if (draft.fast.mode === 'inherit') delete testResults.fast
  },
})

const fastModeModel = computed<FastSlotMode>({
  get: () => draft.fast.mode,
  set: (next) => {
    draft.fast.mode = next
    if (next === 'inherit') draft.fast.modelRef = null
    delete testResults.fast
  },
})

const resolvedEmbeddingTarget = computed(() =>
  resolveModelTarget(providers.value, draft.embedding.modelRef, 'embedding'),
)
const resolvedOrganizeTarget = computed(() =>
  resolveModelTarget(providers.value, draft.organize.modelRef, 'chat_llm'),
)
const resolvedFastTarget = computed(() =>
  draft.fast.mode === 'inherit'
    ? resolvedOrganizeTarget.value
    : resolveModelTarget(providers.value, draft.fast.modelRef, 'chat_llm'),
)

const embeddingReady = computed(() => Boolean(resolvedEmbeddingTarget.value?.provider.enabled))
const organizeReady = computed(() => Boolean(resolvedOrganizeTarget.value?.provider.enabled))
const fastReady = computed(() => Boolean(resolvedFastTarget.value?.provider.enabled))
const readySlotCount = computed(
  () => (embeddingReady.value ? 1 : 0) + (fastReady.value ? 1 : 0) + (organizeReady.value ? 1 : 0),
)

const fastWireValue = computed(() => reasoningEffortWireValues[draft.fast.reasoningEffort])
const organizeWireValue = computed(() => reasoningEffortWireValues[draft.organize.reasoningEffort])

const coverage = computed(() => settingsQuery.data.value?.embeddingCoverage ?? null)
const missingEmbeddings = computed(() => {
  const c = coverage.value
  if (!c) return 0
  return Math.max(0, c.total - c.embedded)
})
const coveragePercent = computed(() => {
  const c = coverage.value
  if (!c || !c.total) return null
  return Math.round((c.embedded / c.total) * 100)
})
const backfillPercent = computed(() => {
  const state = backfillState.value
  if (!state || !state.running || state.total <= 0) return null
  return Math.min(100, Math.round((state.processed / state.total) * 100))
})
const meterPercent = computed(() =>
  backfillRunning.value && backfillPercent.value !== null
    ? backfillPercent.value
    : coveragePercent.value,
)

const dirtyChanges = computed(() => {
  const saved = settingsQuery.data.value
  if (!saved) return []
  return collectRoutingChanges(draft, saved.bindings, providers.value)
})
const dirtyCount = computed(() => dirtyChanges.value.length)

const embeddingRefChanged = computed(() => {
  const saved = settingsQuery.data.value?.bindings.embedding.modelRef ?? null
  return encodeModelRef(draft.embedding.modelRef) !== encodeModelRef(saved)
})

watch(
  () => dirtyCount.value > 0,
  (changed) => {
    dirtyModel.value = changed
  },
  { immediate: true },
)

const testingSlot = ref<ModelSlot | null>(null)
const testResults = reactive<Partial<Record<ModelSlot, SlotTestDisplay>>>({})

function clearAllTestResults() {
  delete testResults.embedding
  delete testResults.fast
  delete testResults.organize
}

function formatEffortSuffix(res: SlotTestDisplay): string {
  if (!res.probedEffort) return ''
  if (res.probedEffort === 'default') return ' · 不注入思考参数'
  const label = reasoningEffortLabels[res.probedEffort]
  const wire = reasoningEffortWireValues[res.probedEffort]
  return ` · 思考等级：${label} (${wire})`
}

async function runSlotTest(slot: ModelSlot) {
  if (testingSlot.value) return
  const target =
    slot === 'embedding'
      ? resolvedEmbeddingTarget.value
      : slot === 'fast'
        ? resolvedFastTarget.value
        : resolvedOrganizeTarget.value
  if (!target) return

  const effort =
    slot === 'fast'
      ? draft.fast.reasoningEffort
      : slot === 'organize'
        ? draft.organize.reasoningEffort
        : undefined

  testingSlot.value = slot
  delete testResults[slot]
  try {
    const res = await api.testModel({
      kind: slot === 'embedding' ? 'embedding' : 'chat_llm',
      baseUrl: target.provider.baseUrl,
      model: target.model.model,
      useSavedKey: target.provider.hasApiKey,
      providerId: target.provider.id,
      ...(effort !== undefined ? { reasoningEffort: effort } : {}),
    })
    testResults[slot] = effort !== undefined ? { ...res, probedEffort: effort } : res
  } catch (err) {
    testResults[slot] = {
      ok: false,
      latencyMs: 0,
      error: err instanceof ApiError ? err.message : '测试失败',
      ...(effort !== undefined ? { probedEffort: effort } : {}),
    }
  } finally {
    testingSlot.value = null
  }
}

const saving = ref(false)
async function save() {
  if (saving.value || !dirtyCount.value) return
  saving.value = true
  const wasDreamEnabled = settingsQuery.data.value?.dream.enabled ?? false
  try {
    const saved = await api.saveModelsSettings({
      bindings: {
        embedding: { modelRef: draft.embedding.modelRef },
        fast: {
          mode: draft.fast.mode,
          modelRef: draft.fast.mode === 'custom' ? draft.fast.modelRef : null,
          reasoningEffort: draft.fast.reasoningEffort,
        },
        organize: {
          modelRef: draft.organize.modelRef,
          reasoningEffort: draft.organize.reasoningEffort,
        },
      },
    })
    queryClient.setQueryData(['models-settings'], saved)
    syncFromSaved(saved)
    clearAllTestResults()
    void queryClient.invalidateQueries({ queryKey: ['models-settings'] })
    void queryClient.invalidateQueries({ queryKey: ME_KEY })
    void queryClient.invalidateQueries({ queryKey: ['inbox'] })
    if (!wasDreamEnabled && saved.dream.enabled) {
      toast.add({ title: '功能选用已保存，已自动开启增量整理', color: 'success' })
    } else {
      toast.add({ title: '功能选用已保存', color: 'success' })
    }
  } catch (err) {
    toast.add({ title: err instanceof ApiError ? err.message : '保存失败', color: 'error' })
  } finally {
    saving.value = false
  }
}

function discard() {
  const saved = settingsQuery.data.value
  if (!saved) return
  syncFromSaved(saved)
  clearAllTestResults()
}

const rebuilding = ref(false)
const cancellingBackfill = ref(false)
async function rebuildEmbeddings() {
  if (rebuilding.value || backfillRunning.value) return
  rebuilding.value = true
  try {
    const res = await api.backfillEmbeddings()
    toast.add({
      title:
        res.queued > 0 ? `已加入向量补齐队列（${res.queued} 条）` : '当前全部记忆均已完成向量索引',
      color: 'success',
    })
    void queryClient.invalidateQueries({ queryKey: ['models-settings'] })
    void queryClient.invalidateQueries({ queryKey: ['inbox'] })
  } catch (err) {
    toast.add({ title: err instanceof ApiError ? err.message : '触发补齐失败', color: 'error' })
  } finally {
    rebuilding.value = false
  }
}

async function cancelBackfill() {
  if (cancellingBackfill.value || !backfillRunning.value) return
  cancellingBackfill.value = true
  try {
    const res = await api.cancelEmbeddingBackfill()
    if (!res.cancelled) {
      toast.add({ title: '当前没有可取消的向量补齐任务', color: 'neutral' })
    }
    void queryClient.invalidateQueries({ queryKey: ['inbox'] })
    void queryClient.invalidateQueries({ queryKey: ['models-settings'] })
  } catch (err) {
    toast.add({ title: err instanceof ApiError ? err.message : '取消补齐失败', color: 'error' })
  } finally {
    cancellingBackfill.value = false
  }
}
</script>

<template>
  <form class="editor-pane is-single-col" @submit.prevent="save">
    <!-- 顶部吸顶标题栏 -->
    <header class="editor-head">
      <div class="head-main">
        <div class="head-identity">
          <div class="head-title-row">
            <h1>功能选用</h1>
          </div>
          <div class="head-status-line">
            <span class="status-pill" :class="{ 'is-ok': readySlotCount > 0 }">
              <span class="status-dot" aria-hidden="true" />
              <span class="tabular-nums">已就绪 {{ readySlotCount }} / 3 槽位</span>
            </span>
            <template v-if="coverage">
              <span class="status-sep" aria-hidden="true">·</span>
              <span class="tabular-nums">
                向量覆盖 {{ coverage.embedded }} / {{ coverage.total
                }}<template v-if="coveragePercent !== null">（{{ coveragePercent }}%）</template>
              </span>
            </template>
          </div>
        </div>

        <div class="head-actions">
          <UButton
            size="sm"
            color="neutral"
            variant="ghost"
            :icon="icons.barChart"
            :to="modelUsageRoute()"
            class="shrink-0 whitespace-nowrap"
          >
            调用与用量
          </UButton>
          <UButton
            size="sm"
            color="neutral"
            variant="outline"
            :icon="icons.models"
            :to="settingsRoute('models')"
            class="shrink-0 whitespace-nowrap"
          >
            管理模型库
          </UButton>
        </div>
      </div>
    </header>

    <!-- 正文滚动纸面 -->
    <div class="editor-scroll">
      <div class="page-stack">
        <ReadFailureNote v-if="settingsQuery.isError.value" :query="settingsQuery" />

        <div v-if="settingsQuery.isPending.value" class="space-y-4">
          <USkeleton v-for="n in 3" :key="n" class="h-28 w-full" />
        </div>

        <template v-else-if="settingsQuery.data.value">
          <!-- 槽位 1：嵌入与向量索引 -->
          <section class="paper-section">
            <SectionHeading title="嵌入与向量索引" :icon="icons.database" :level="2">
              <template #actions>
                <span
                  class="slot-state"
                  :class="{
                    'is-ok': embeddingReady,
                    'is-warn': Boolean(
                      resolvedEmbeddingTarget && !resolvedEmbeddingTarget.provider.enabled,
                    ),
                  }"
                >
                  {{
                    embeddingReady
                      ? '已启用'
                      : resolvedEmbeddingTarget
                        ? '所属渠道已停用'
                        : '未启用'
                  }}
                </span>
                <UButton
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.activity"
                  :loading="testingSlot === 'embedding'"
                  :disabled="!resolvedEmbeddingTarget || Boolean(testingSlot)"
                  class="shrink-0 whitespace-nowrap"
                  @click="runSlotTest('embedding')"
                >
                  测试当前配置
                </UButton>
              </template>
            </SectionHeading>
            <p class="section-lead">
              用于语义检索与查重向量化；停用后仍完整保留中文分词与全文检索。
            </p>

            <NoteLine v-if="!hasEmbeddingModels" tone="neutral" flush>
              模型库中尚未添加嵌入模型。
              <template #actions>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.add"
                  :to="settingsRoute('models')"
                >
                  前往模型库添加
                </UButton>
              </template>
            </NoteLine>

            <UFormField v-if="hasEmbeddingModels || draft.embedding.modelRef" label="选用嵌入模型">
              <USelect
                v-model="embeddingSelectValue"
                :items="embeddingSelectItems"
                value-key="value"
                aria-label="嵌入与向量索引模型"
                class="slot-model-select"
              />
              <p v-if="resolvedEmbeddingTarget" class="slot-model-meta">
                <span>渠道：{{ resolvedEmbeddingTarget.provider.name }}</span>
                <span class="status-sep" aria-hidden="true">·</span>
                <code class="font-mono">{{ resolvedEmbeddingTarget.model.model }}</code>
                <span class="status-sep" aria-hidden="true">·</span>
                <code class="font-mono">{{ resolvedEmbeddingTarget.provider.baseUrl }}</code>
              </p>
            </UFormField>

            <NoteLine
              v-if="resolvedEmbeddingTarget && !resolvedEmbeddingTarget.provider.enabled"
              tone="warning"
              flush
            >
              所选模型所属渠道「{{
                resolvedEmbeddingTarget.provider.name
              }}」已停用，保存后不会实际启用向量索引。
              <template #actions>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.models"
                  :to="settingsRoute('models')"
                >
                  前往模型库
                </UButton>
              </template>
            </NoteLine>

            <NoteLine v-if="embeddingRefChanged" tone="neutral" flush>
              变更或停用嵌入模型并保存后，系统将清理旧模型向量并按新模型重新补齐索引。
            </NoteLine>

            <NoteLine
              v-if="testResults.embedding"
              :tone="testResults.embedding.ok ? 'success' : 'error'"
              flush
            >
              {{
                testResults.embedding.ok
                  ? `连接正常（${testResults.embedding.latencyMs} ms${testResults.embedding.dimensions ? `，${testResults.embedding.dimensions} 维` : ''}）`
                  : `连接失败：${testResults.embedding.error ?? '未知原因'}`
              }}
            </NoteLine>

            <!-- 向量覆盖率摘要块 -->
            <section v-if="coverage" class="summary-block" aria-label="向量索引覆盖率">
              <div class="summary-top">
                <div class="min-w-0">
                  <div class="summary-label">
                    <UIcon
                      :name="
                        backfillRunning
                          ? icons.loader
                          : coveragePercent === 100
                            ? icons.checkCircle
                            : icons.database
                      "
                      class="summary-label-icon"
                      :class="{
                        'is-complete': !backfillRunning && coveragePercent === 100,
                        'is-spinning': backfillRunning,
                      }"
                      aria-hidden="true"
                    />
                    <span>{{ backfillRunning ? '向量索引补齐中' : '向量索引覆盖率' }}</span>
                  </div>
                  <div class="summary-metrics">
                    <template v-if="backfillRunning && backfillState && backfillState.total > 0">
                      <strong class="summary-figure tabular-nums">
                        {{ backfillState.processed }} / {{ backfillState.total }}
                      </strong>
                      <span v-if="backfillPercent !== null" class="summary-sub tabular-nums">
                        （{{ backfillPercent }}%）
                      </span>
                    </template>
                    <template v-else>
                      <strong class="summary-figure tabular-nums">
                        {{ coverage.embedded }} / {{ coverage.total }}
                      </strong>
                      <span v-if="coveragePercent !== null" class="summary-sub tabular-nums">
                        （{{ coveragePercent }}%）
                      </span>
                      <template v-if="missingEmbeddings > 0">
                        <span class="status-sep" aria-hidden="true">·</span>
                        <span class="summary-sub tabular-nums">
                          缺失 {{ missingEmbeddings }} 条
                        </span>
                      </template>
                    </template>
                    <span class="status-sep" aria-hidden="true">·</span>
                    <span class="summary-sub">停用嵌入模型后仍保留全文检索</span>
                  </div>
                </div>

                <UButton
                  v-if="backfillRunning"
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.stop"
                  :loading="cancellingBackfill"
                  class="shrink-0 whitespace-nowrap"
                  @click="cancelBackfill"
                >
                  取消补齐
                </UButton>
                <UButton
                  v-else
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.refresh"
                  :loading="rebuilding"
                  :disabled="!settingsQuery.data.value?.embedding?.enabled || dirtyCount > 0"
                  class="shrink-0 whitespace-nowrap"
                  @click="rebuildEmbeddings"
                >
                  {{ missingEmbeddings > 0 ? `补齐索引（${missingEmbeddings}）` : '复核索引' }}
                </UButton>
              </div>
              <div v-if="meterPercent !== null" class="coverage-track">
                <div class="coverage-fill" :style="{ width: `${meterPercent}%` }" />
              </div>
              <p v-if="dirtyCount > 0" class="summary-warn">
                请先保存下方配置更改后再发起向量补齐。
              </p>
            </section>
          </section>

          <!-- 槽位 2：快速任务 -->
          <section class="paper-section">
            <SectionHeading title="快速任务" :icon="icons.trigger" :level="2">
              <template #actions>
                <span
                  class="slot-state"
                  :class="{
                    'is-ok': fastReady,
                    'is-warn': Boolean(resolvedFastTarget && !resolvedFastTarget.provider.enabled),
                  }"
                >
                  {{
                    fastReady
                      ? draft.fast.mode === 'inherit'
                        ? '跟随深度整理'
                        : '已启用'
                      : resolvedFastTarget
                        ? '所属渠道已停用'
                        : '未启用'
                  }}
                </span>
                <UButton
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.activity"
                  :loading="testingSlot === 'fast'"
                  :disabled="!resolvedFastTarget || Boolean(testingSlot)"
                  class="shrink-0 whitespace-nowrap"
                  @click="runSlotTest('fast')"
                >
                  测试当前配置
                </UButton>
              </template>
            </SectionHeading>
            <p class="section-lead">
              用于会话摘要抽取、随手记规划等轻量任务；可跟随深度整理，也可单独指定更轻快的模型并降低思考等级。
            </p>

            <UFormField label="模型来源">
              <SegmentedChoice
                v-model="fastModeModel"
                label="快速任务模型来源"
                :items="FAST_MODE_ITEMS"
              />
            </UFormField>

            <div v-if="draft.fast.mode === 'inherit'" class="inherit-readout">
              <span class="inherit-label">当前解析模型：</span>
              <template v-if="resolvedOrganizeTarget">
                <span class="inherit-value">
                  {{ resolvedOrganizeTarget.provider.name }} /
                  <code class="font-mono">{{ resolvedOrganizeTarget.model.model }}</code>
                  <template v-if="!resolvedOrganizeTarget.provider.enabled">
                    （所属渠道已停用）
                  </template>
                </span>
              </template>
              <span v-else class="inherit-empty">深度整理尚未绑定对话模型</span>
            </div>

            <template v-else>
              <NoteLine v-if="!hasChatModels" tone="neutral" flush>
                模型库中尚未添加对话模型。
                <template #actions>
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :icon="icons.add"
                    :to="settingsRoute('models')"
                  >
                    前往模型库添加
                  </UButton>
                </template>
              </NoteLine>

              <UFormField v-if="hasChatModels || draft.fast.modelRef" label="选用对话模型">
                <USelect
                  v-model="fastSelectValue"
                  :items="fastSelectItems"
                  value-key="value"
                  aria-label="快速任务模型"
                  class="slot-model-select"
                />
                <p v-if="resolvedFastTarget" class="slot-model-meta">
                  <span>渠道：{{ resolvedFastTarget.provider.name }}</span>
                  <span class="status-sep" aria-hidden="true">·</span>
                  <code class="font-mono">{{ resolvedFastTarget.model.model }}</code>
                  <span class="status-sep" aria-hidden="true">·</span>
                  <code class="font-mono">{{ resolvedFastTarget.provider.baseUrl }}</code>
                </p>
              </UFormField>

              <NoteLine
                v-if="resolvedFastTarget && !resolvedFastTarget.provider.enabled"
                tone="warning"
                flush
              >
                所选模型所属渠道「{{
                  resolvedFastTarget.provider.name
                }}」已停用，保存后不会实际启用快速任务。
                <template #actions>
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :icon="icons.models"
                    :to="settingsRoute('models')"
                  >
                    前往模型库
                  </UButton>
                </template>
              </NoteLine>
            </template>

            <UFormField label="思考等级" :ui="{ labelWrapper: 'justify-start gap-1.5' }">
              <template #hint>
                <Hint label="快速任务思考等级说明">
                  透传 OpenAI 兼容接口的 reasoning_effort 参数（none / minimal / low / medium / high
                  / xhigh / max）；选「跟随默认」不注入该字段。轻量任务建议关闭或选低档位。
                </Hint>
              </template>
              <div class="effort-control-row">
                <USelect
                  v-model="draft.fast.reasoningEffort"
                  :items="reasoningSelectItems"
                  value-key="value"
                  aria-label="快速任务思考等级"
                  class="effort-select"
                  @update:model-value="delete testResults.fast"
                />
                <span class="effort-wire-badge font-mono">
                  <UIcon :name="icons.gauge" class="effort-wire-icon" aria-hidden="true" />
                  <span>
                    {{ fastWireValue ? `reasoning_effort = "${fastWireValue}"` : '不注入思考参数' }}
                  </span>
                </span>
              </div>
              <p class="effort-desc">
                {{ reasoningEffortDescriptions[draft.fast.reasoningEffort] }}
              </p>
            </UFormField>

            <NoteLine
              v-if="testResults.fast"
              :tone="testResults.fast.ok ? 'success' : 'error'"
              flush
            >
              {{
                testResults.fast.ok
                  ? `连接正常（${testResults.fast.latencyMs} ms${formatEffortSuffix(testResults.fast)}）`
                  : `连接失败：${testResults.fast.error ?? '未知原因'}${formatEffortSuffix(testResults.fast)}`
              }}
            </NoteLine>
          </section>

          <!-- 槽位 3：深度整理 -->
          <section class="paper-section">
            <SectionHeading title="深度整理" :icon="icons.sparkles" :level="2">
              <template #actions>
                <span
                  class="slot-state"
                  :class="{
                    'is-ok': organizeReady,
                    'is-warn': Boolean(
                      resolvedOrganizeTarget && !resolvedOrganizeTarget.provider.enabled,
                    ),
                  }"
                >
                  {{
                    organizeReady ? '已启用' : resolvedOrganizeTarget ? '所属渠道已停用' : '未启用'
                  }}
                </span>
                <UButton
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.activity"
                  :loading="testingSlot === 'organize'"
                  :disabled="!resolvedOrganizeTarget || Boolean(testingSlot)"
                  class="shrink-0 whitespace-nowrap"
                  @click="runSlotTest('organize')"
                >
                  测试当前配置
                </UButton>
              </template>
            </SectionHeading>
            <p class="section-lead">
              用于增量整理、规范整理、查重与关联与按说明修订建议；不配置时基础存储、双链与检索仍完整可用。
            </p>

            <NoteLine v-if="!hasChatModels" tone="neutral" flush>
              模型库中尚未添加对话模型。
              <template #actions>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.add"
                  :to="settingsRoute('models')"
                >
                  前往模型库添加
                </UButton>
              </template>
            </NoteLine>

            <UFormField v-if="hasChatModels || draft.organize.modelRef" label="选用对话模型">
              <USelect
                v-model="organizeSelectValue"
                :items="organizeSelectItems"
                value-key="value"
                aria-label="深度整理模型"
                class="slot-model-select"
              />
              <p v-if="resolvedOrganizeTarget" class="slot-model-meta">
                <span>渠道：{{ resolvedOrganizeTarget.provider.name }}</span>
                <span class="status-sep" aria-hidden="true">·</span>
                <code class="font-mono">{{ resolvedOrganizeTarget.model.model }}</code>
                <span class="status-sep" aria-hidden="true">·</span>
                <code class="font-mono">{{ resolvedOrganizeTarget.provider.baseUrl }}</code>
              </p>
            </UFormField>

            <NoteLine
              v-if="resolvedOrganizeTarget && !resolvedOrganizeTarget.provider.enabled"
              tone="warning"
              flush
            >
              所选模型所属渠道「{{
                resolvedOrganizeTarget.provider.name
              }}」已停用，保存后不会实际启用深度整理。
              <template #actions>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.models"
                  :to="settingsRoute('models')"
                >
                  前往模型库
                </UButton>
              </template>
            </NoteLine>

            <UFormField label="思考等级" :ui="{ labelWrapper: 'justify-start gap-1.5' }">
              <template #hint>
                <Hint label="深度整理思考等级说明">
                  透传 OpenAI 兼容接口的 reasoning_effort 参数（none / minimal / low / medium / high
                  / xhigh /
                  max）；选「跟随默认」不注入该字段。更改后可点击「测试当前配置」验证支持性。
                </Hint>
              </template>
              <div class="effort-control-row">
                <USelect
                  v-model="draft.organize.reasoningEffort"
                  :items="reasoningSelectItems"
                  value-key="value"
                  aria-label="深度整理思考等级"
                  class="effort-select"
                  @update:model-value="delete testResults.organize"
                />
                <span class="effort-wire-badge font-mono">
                  <UIcon :name="icons.gauge" class="effort-wire-icon" aria-hidden="true" />
                  <span>
                    {{
                      organizeWireValue
                        ? `reasoning_effort = "${organizeWireValue}"`
                        : '不注入思考参数'
                    }}
                  </span>
                </span>
              </div>
              <p class="effort-desc">
                {{ reasoningEffortDescriptions[draft.organize.reasoningEffort] }}
              </p>
            </UFormField>

            <NoteLine
              v-if="testResults.organize"
              :tone="testResults.organize.ok ? 'success' : 'error'"
              flush
            >
              {{
                testResults.organize.ok
                  ? `连接正常（${testResults.organize.latencyMs} ms${formatEffortSuffix(testResults.organize)}）`
                  : `连接失败：${testResults.organize.error ?? '未知原因'}${formatEffortSuffix(testResults.organize)}`
              }}
            </NoteLine>
          </section>
        </template>
      </div>
    </div>

    <!-- 全宽吸底 SaveBar -->
    <div
      v-if="settingsQuery.data.value"
      class="savebar-dock"
      :class="{ 'is-idle': dirtyCount === 0 && !saving }"
    >
      <div class="savebar-dock-inner">
        <SaveBar
          always-show
          :count="dirtyCount"
          :changes="dirtyChanges"
          :saving="saving"
          discard-label="重置"
          save-label="保存更改"
          @discard="discard"
        />
      </div>
    </div>
  </form>
</template>

<style scoped>
.editor-pane {
  --canvas-max: 880px;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  background: var(--ui-bg);
}
.editor-head {
  flex: none;
  padding: 16px 28px 14px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
.head-main {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 16px;
  width: 100%;
  max-width: var(--canvas-max);
  margin-inline: auto;
}
.head-identity {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1 1 18rem;
}
.head-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.head-title-row h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--ui-text-highlighted);
}
.head-status-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 7px;
  min-width: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}
.status-sep {
  color: var(--ui-border-accented);
}
.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 7px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-bright);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.status-pill.is-ok {
  border-color: var(--ui-success);
  color: var(--ui-success);
}
.status-dot {
  display: inline-block;
  flex: none;
  width: 6px;
  height: 6px;
  background: currentColor;
}
.head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  flex: none;
}
.editor-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 28px 32px;
}
.page-stack {
  display: flex;
  flex-direction: column;
  gap: 28px;
  width: 100%;
  max-width: var(--canvas-max);
  margin-inline: auto;
}
.paper-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.section-lead {
  margin: -4px 0 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--ui-text-muted);
}

.slot-state {
  font-size: 12px;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.slot-state.is-ok {
  color: var(--ui-success);
}
.slot-state.is-warn {
  color: var(--ui-warning);
}
.slot-model-select {
  width: 100%;
  max-width: 34rem;
}
.slot-model-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 7px;
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
  overflow-wrap: anywhere;
}
.inherit-readout {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  padding: 8px 12px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.inherit-label {
  color: var(--ui-text-muted);
}
.inherit-value {
  color: var(--ui-text-highlighted);
}
.inherit-empty {
  color: var(--ui-warning);
}

/* 向量覆盖率摘要块 */
.summary-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border-left: 3px solid var(--ui-rule);
  background: var(--ui-bg-muted);
}
.summary-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
}
.summary-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 2px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}
.summary-label-icon {
  display: inline-block;
  flex: none;
  width: 14px;
  height: 14px;
  color: var(--ui-text-muted);
}
.summary-label-icon.is-complete {
  color: var(--ui-success);
}
.summary-label-icon.is-spinning {
  color: var(--ui-text-highlighted);
  animation: routing-spin 1.1s linear infinite;
}
@keyframes routing-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .summary-label-icon.is-spinning {
    animation: none;
  }
}
.summary-metrics {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
}
.summary-figure {
  font-size: 18px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.summary-sub {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.summary-warn {
  margin: 0;
  font-size: 12px;
  color: var(--ui-warning);
}
.coverage-track {
  position: relative;
  height: 5px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-bright);
  overflow: hidden;
}
.coverage-fill {
  height: 100%;
  background: var(--ui-rule);
  transition: width 240ms ease;
}

/* 思考等级选择与协议参数预览 */
.effort-control-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
.effort-select {
  width: 15.5rem;
  max-width: 100%;
}
.effort-wire-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 4px 9px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-muted);
  font-size: 12px;
  line-height: 1.4;
  color: var(--ui-text-toned);
}
.effort-wire-icon {
  display: inline-block;
  flex: none;
  width: 13px;
  height: 13px;
  color: var(--ui-text-muted);
}
.effort-desc {
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.55;
  color: var(--ui-text-muted);
}

/* 全宽吸底 SaveBar 容器 */
.savebar-dock {
  flex: none;
  border-top: 1px solid var(--ui-rule);
  background: var(--ui-bg-muted);
  padding-inline: 28px;
}
.savebar-dock-inner {
  width: 100%;
  max-width: var(--canvas-max);
  margin-inline: auto;
}
.savebar-dock-inner :deep(.save-bar) {
  position: static;
  margin-top: 0;
  border: 0;
  background: transparent;
}
.savebar-dock-inner :deep(.save-main) {
  padding-inline: 0;
}
.savebar-dock-inner :deep(.save-diff-wrap) {
  padding-inline: 0;
  background: transparent;
}

@media (max-height: 760px) {
  .editor-head {
    padding-top: 10px;
    padding-bottom: 8px;
  }
  .head-title-row h1 {
    font-size: 20px;
  }
  .editor-scroll {
    padding-top: 14px;
    padding-bottom: 24px;
  }
}
@media (max-width: 767.98px) {
  .editor-head {
    padding: 12px 14px 10px;
  }
  .head-title-row h1 {
    font-size: 19px;
  }
  .editor-scroll {
    padding: 14px 14px 28px;
  }
  .savebar-dock {
    padding-inline: 14px;
  }
}
@media (max-width: 639.98px) {
  .status-sep {
    display: none;
  }
  .head-status-line,
  .summary-metrics,
  .slot-model-meta {
    column-gap: 10px;
  }
}
@media (max-width: 639.98px), (max-height: 760px) {
  .savebar-dock.is-idle {
    display: none;
  }
}
</style>
