<script lang="ts">
import type {
  ModelBindingsConfig,
  ModelKind,
  ModelProviderConfig,
  ModelProviderInput,
  ModelRef,
  ModelSlot,
} from '@kioku/contracts'

import type { SaveBarChange } from './ui/SaveBar.vue'

export interface ProviderModelDraft {
  id: string
  kind: ModelKind
  model: string
  label: string
}

export interface ProviderDraft {
  id: string
  name: string
  baseUrl: string
  apiKey: string
  clearKey: boolean
  hasApiKey: boolean
  enabled: boolean
  models: ProviderModelDraft[]
}

export const MODEL_SLOT_LABELS: Record<ModelSlot, string> = {
  embedding: '嵌入与向量索引',
  fast: '快速任务',
  organize: '深度整理',
}

const SLUG_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'
const BASE_URL_PATTERN = /^https?:\/\/[^\s/?#@\\]+(?:\/[^\s?#\\]*)?$/i
const CONTROL_CHAR_PATTERN = /\p{Cc}/u

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

function randomSlugSuffix(length = 8): string {
  const bytes = new Uint8Array(length)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  let out = ''
  for (let i = 0; i < length; i += 1) {
    out += SLUG_ALPHABET[bytes[i]! % SLUG_ALPHABET.length]
  }
  return out
}

export function generateModelSlugId(prefix: 'p' | 'm', existingIds: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const candidate = `${prefix}_${randomSlugSuffix(8)}`
    if (!existingIds.has(candidate)) return candidate
  }
  return `${prefix}_${Date.now().toString(36)}`
}

function matchesRef(
  ref: ModelRef | null | undefined,
  providerId: string,
  modelId?: string,
): boolean {
  if (!ref || ref.providerId !== providerId) return false
  return modelId === undefined ? true : ref.modelId === modelId
}

export function findBoundSlotsForModel(
  bindings: ModelBindingsConfig | null | undefined,
  providerId: string,
  modelId: string,
): ModelSlot[] {
  if (!bindings) return []
  const slots: ModelSlot[] = []
  if (matchesRef(bindings.embedding.modelRef, providerId, modelId)) slots.push('embedding')
  if (bindings.fast.mode === 'custom' && matchesRef(bindings.fast.modelRef, providerId, modelId)) {
    slots.push('fast')
  }
  if (matchesRef(bindings.organize.modelRef, providerId, modelId)) slots.push('organize')
  return slots
}

export function findBoundSlotsForProvider(
  bindings: ModelBindingsConfig | null | undefined,
  providerId: string,
): ModelSlot[] {
  if (!bindings) return []
  const slots: ModelSlot[] = []
  if (matchesRef(bindings.embedding.modelRef, providerId)) slots.push('embedding')
  if (bindings.fast.mode === 'custom' && matchesRef(bindings.fast.modelRef, providerId)) {
    slots.push('fast')
  }
  if (matchesRef(bindings.organize.modelRef, providerId)) slots.push('organize')
  return slots
}

export function formatSlotNames(slots: readonly ModelSlot[]): string {
  return slots.map((slot) => MODEL_SLOT_LABELS[slot]).join('、')
}

export function validateProvidersDraft(
  drafts: readonly ProviderDraft[],
  savedBindings: ModelBindingsConfig | null | undefined,
): string | null {
  if (drafts.length > 32) return '最多配置 32 个渠道'
  const seenProviders = new Set<string>()
  for (let i = 0; i < drafts.length; i += 1) {
    const provider = drafts[i]!
    const label = provider.name.trim() || `第 ${i + 1} 个渠道`
    if (seenProviders.has(provider.id)) return `渠道标识重复：${provider.id}`
    seenProviders.add(provider.id)

    const name = provider.name.trim()
    if (!name) return `请填写第 ${i + 1} 个渠道的名称`
    if (name.length > 80) return `渠道「${label}」名称最多 80 个字符`
    if (CONTROL_CHAR_PATTERN.test(name)) return `渠道「${label}」名称不能含控制字符`

    const baseUrl = provider.baseUrl.trim()
    if (!baseUrl) return `请填写渠道「${label}」的接口地址`
    if (baseUrl.length > 500) return `渠道「${label}」接口地址最多 500 个字符`
    if (!BASE_URL_PATTERN.test(baseUrl)) {
      return `渠道「${label}」接口地址须以 http:// 或 https:// 开头，不含查询参数与 #`
    }

    if (provider.apiKey.trim().length > 1024) {
      return `渠道「${label}」API Key 最多 1024 个字符`
    }

    if (provider.models.length > 64) return `渠道「${label}」最多配置 64 个模型`
    const seenModels = new Set<string>()
    for (let j = 0; j < provider.models.length; j += 1) {
      const model = provider.models[j]!
      if (seenModels.has(model.id)) return `渠道「${label}」下存在重复模型标识`
      seenModels.add(model.id)

      const modelName = model.model.trim()
      if (!modelName) return `请填写渠道「${label}」第 ${j + 1} 行的模型名称`
      if (modelName.length > 200) return `渠道「${label}」模型名称最多 200 个字符`
      if (CONTROL_CHAR_PATTERN.test(modelName)) return `渠道「${label}」模型名称不能含控制字符`

      const alias = model.label.trim()
      if (alias.length > 80) return `渠道「${label}」展示别名最多 80 个字符`
      if (CONTROL_CHAR_PATTERN.test(alias)) return `渠道「${label}」展示别名不能含控制字符`

      const boundSlots = findBoundSlotsForModel(savedBindings, provider.id, model.id)
      if (boundSlots.includes('embedding') && model.kind !== 'embedding') {
        return `模型「${modelName}」正被「嵌入与向量索引」选用，不可改为对话类型`
      }
      if (
        (boundSlots.includes('fast') || boundSlots.includes('organize')) &&
        model.kind !== 'chat_llm'
      ) {
        return `模型「${modelName}」正被对话功能选用，不可改为嵌入类型`
      }
    }
  }
  return null
}

function modelKindShortLabel(kind: ModelKind): string {
  return kind === 'embedding' ? '嵌入' : '对话'
}

function describeModelItem(item: { model: string; kind: ModelKind; label?: string }): string {
  const name = item.model.trim() || '（未填写）'
  const alias = item.label?.trim()
  const base = alias ? `${alias}（${name}）` : name
  return `${base} [${modelKindShortLabel(item.kind)}]`
}

export function collectLibraryChanges(
  drafts: readonly ProviderDraft[],
  savedList: readonly ModelProviderConfig[],
): SaveBarChange[] {
  const changes: SaveBarChange[] = []
  const savedById = new Map(savedList.map((p) => [p.id, p]))
  const draftById = new Map(drafts.map((p) => [p.id, p]))

  for (const saved of savedList) {
    if (!draftById.has(saved.id)) {
      changes.push({
        label: `删除渠道 · ${saved.name || saved.id}`,
        before: `${saved.models.length} 个模型`,
        after: '已移除',
      })
    }
  }

  const nameCounts = new Map<string, number>()
  for (const draft of drafts) {
    const key = draft.name.trim() || savedById.get(draft.id)?.name || ''
    if (key) nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1)
  }

  for (let i = 0; i < drafts.length; i += 1) {
    const draft = drafts[i]!
    const saved = savedById.get(draft.id)
    const rawName = draft.name.trim() || saved?.name || ''
    const displayName = rawName
      ? (nameCounts.get(rawName) ?? 0) > 1
        ? `${rawName}（${i + 1}）`
        : rawName
      : `新渠道 ${i + 1}`

    if (!saved) {
      changes.push({
        label: `新增渠道 · ${displayName}`,
        before: '无',
        after: `${draft.models.length} 个模型`,
      })
      continue
    }

    const prefix = `${displayName} · `
    if (draft.name.trim() !== saved.name) {
      changes.push({
        label: `${prefix}名称`,
        before: saved.name || '（空）',
        after: draft.name.trim() || '（空）',
      })
    }
    if (normalizeBaseUrl(draft.baseUrl) !== normalizeBaseUrl(saved.baseUrl)) {
      changes.push({
        label: `${prefix}接口地址`,
        before: saved.baseUrl || '（空）',
        after: normalizeBaseUrl(draft.baseUrl) || '（空）',
      })
    }
    if (draft.enabled !== saved.enabled) {
      changes.push({
        label: `${prefix}启用状态`,
        before: saved.enabled ? '已启用' : '已停用',
        after: draft.enabled ? '已启用' : '已停用',
      })
    }
    if (draft.clearKey && saved.hasApiKey) {
      changes.push({
        label: `${prefix}API Key`,
        before: '已保存',
        after: '清除',
      })
    } else if (draft.apiKey.trim().length > 0) {
      changes.push({
        label: `${prefix}API Key`,
        before: saved.hasApiKey ? '已保存' : '未设置',
        after: '更新密钥',
      })
    }

    const savedModels = new Map(saved.models.map((m) => [m.id, m]))
    const draftModels = new Map(draft.models.map((m) => [m.id, m]))

    for (const sm of saved.models) {
      if (!draftModels.has(sm.id)) {
        changes.push({
          label: `${prefix}移除模型（${sm.model}）`,
          before: describeModelItem(sm),
          after: '已移除',
        })
      }
    }

    for (let j = 0; j < draft.models.length; j += 1) {
      const dm = draft.models[j]!
      const sm = savedModels.get(dm.id)
      if (!sm) {
        changes.push({
          label: `${prefix}新增模型（第 ${j + 1} 项）`,
          before: '无',
          after: describeModelItem(dm),
        })
        continue
      }
      const sameModel =
        dm.model.trim() === sm.model &&
        dm.kind === sm.kind &&
        dm.label.trim() === (sm.label ?? '').trim()
      if (!sameModel) {
        changes.push({
          label: `${prefix}模型（${sm.model}）`,
          before: describeModelItem(sm),
          after: describeModelItem(dm),
        })
      }
    }
  }

  return changes
}

export function buildProvidersPayload(drafts: readonly ProviderDraft[]): ModelProviderInput[] {
  return drafts.map((provider) => ({
    id: provider.id,
    name: provider.name.trim(),
    baseUrl: normalizeBaseUrl(provider.baseUrl),
    enabled: provider.enabled,
    ...(provider.clearKey
      ? { apiKey: null }
      : provider.apiKey.trim()
        ? { apiKey: provider.apiKey.trim() }
        : {}),
    models: provider.models.map((m) => ({
      id: m.id,
      kind: m.kind,
      model: m.model.trim(),
      ...(m.label.trim() ? { label: m.label.trim() } : {}),
    })),
  }))
}
</script>

<script setup lang="ts">
import type { ModelsSettingsResponse, TestModelResponse } from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { icons } from '../icons'
import { ME_KEY } from '../query'
import { modelUsageRoute, settingsRoute } from '../routes'
import ConsequenceModal from './ConsequenceModal.vue'
import EmptyState from './ui/EmptyState.vue'
import NoteLine from './ui/NoteLine.vue'
import ReadFailureNote from './ui/ReadFailureNote.vue'
import SaveBar from './ui/SaveBar.vue'

const BASE_URL_PLACEHOLDER = 'https://api.example.com/v1'
const MODEL_KIND_ITEMS: { value: ModelKind; label: string }[] = [
  { value: 'chat_llm', label: '对话' },
  { value: 'embedding', label: '嵌入' },
]

const dirtyModel = defineModel<boolean>('dirty', { default: false })
const toast = useToast()
const queryClient = useQueryClient()

const settingsQuery = useQuery({
  queryKey: ['models-settings'] as const,
  queryFn: () => api.modelsSettings(),
})

const draftProviders = ref<ProviderDraft[]>([])
const testResults = reactive<Record<string, TestModelResponse>>({})
const testingKey = ref<string | null>(null)
const blockedDeleteProviderId = ref<string | null>(null)
const pendingDeleteProviderId = ref<string | null>(null)

function syncFromSaved(data: ModelsSettingsResponse) {
  draftProviders.value = data.providers.map((provider) => ({
    id: provider.id,
    name: provider.name,
    baseUrl: provider.baseUrl,
    apiKey: '',
    clearKey: false,
    hasApiKey: provider.hasApiKey,
    enabled: provider.enabled,
    models: provider.models.map((item) => ({
      id: item.id,
      kind: item.kind,
      model: item.model,
      label: item.label ?? '',
    })),
  }))
  blockedDeleteProviderId.value = null
}

watch(
  () => settingsQuery.data.value,
  (data) => {
    if (data && !dirtyModel.value) syncFromSaved(data)
  },
  { immediate: true },
)

const hasMasterKey = computed(() => settingsQuery.data.value?.hasMasterKey ?? true)
const savedBindings = computed(() => settingsQuery.data.value?.bindings ?? null)

const totalProviderCount = computed(() => draftProviders.value.length)
const enabledProviderCount = computed(
  () => draftProviders.value.filter((provider) => provider.enabled).length,
)
const chatModelCount = computed(() =>
  draftProviders.value.reduce(
    (sum, p) => sum + p.models.filter((m) => m.kind === 'chat_llm').length,
    0,
  ),
)
const embeddingModelCount = computed(() =>
  draftProviders.value.reduce(
    (sum, p) => sum + p.models.filter((m) => m.kind === 'embedding').length,
    0,
  ),
)
const totalModelCount = computed(() => chatModelCount.value + embeddingModelCount.value)

function modelTestKey(providerId: string, modelId: string): string {
  return `${providerId}:${modelId}`
}

function clearModelTestResult(providerId: string, modelId: string) {
  delete testResults[modelTestKey(providerId, modelId)]
}

function clearProviderTestResults(providerId: string) {
  const prefix = `${providerId}:`
  for (const key of Object.keys(testResults)) {
    if (key.startsWith(prefix)) delete testResults[key]
  }
}

function clearAllTestResults() {
  for (const key of Object.keys(testResults)) {
    delete testResults[key]
  }
}

function getProviderBoundSlots(providerId: string): ModelSlot[] {
  return findBoundSlotsForProvider(savedBindings.value, providerId)
}

function getModelBoundSlots(providerId: string, modelId: string): ModelSlot[] {
  return findBoundSlotsForModel(savedBindings.value, providerId, modelId)
}

function onApiKeyInput(provider: ProviderDraft) {
  provider.clearKey = false
  clearProviderTestResults(provider.id)
}

function onClearKeyToggle(provider: ProviderDraft, checked: boolean) {
  provider.clearKey = checked
  if (checked) provider.apiKey = ''
  clearProviderTestResults(provider.id)
}

function addProvider() {
  if (draftProviders.value.length >= 32) {
    toast.add({ title: '最多配置 32 个渠道', color: 'warning' })
    return
  }
  const existingProviderIds = new Set(draftProviders.value.map((p) => p.id))
  const providerId = generateModelSlugId('p', existingProviderIds)
  const modelId = generateModelSlugId('m', new Set())
  draftProviders.value.push({
    id: providerId,
    name: '',
    baseUrl: '',
    apiKey: '',
    clearKey: false,
    hasApiKey: false,
    enabled: true,
    models: [
      {
        id: modelId,
        kind: 'chat_llm',
        model: '',
        label: '',
      },
    ],
  })
}

function addModelRow(provider: ProviderDraft) {
  if (provider.models.length >= 64) {
    toast.add({ title: '单个渠道最多配置 64 个模型', color: 'warning' })
    return
  }
  const existingModelIds = new Set(provider.models.map((m) => m.id))
  provider.models.push({
    id: generateModelSlugId('m', existingModelIds),
    kind: 'chat_llm',
    model: '',
    label: '',
  })
}

function removeModelRow(provider: ProviderDraft, model: ProviderModelDraft) {
  const boundSlots = getModelBoundSlots(provider.id, model.id)
  if (boundSlots.length > 0) {
    blockedDeleteProviderId.value = provider.id
    toast.add({
      title: `无法删除模型「${model.model.trim() || '未命名模型'}」：正被「${formatSlotNames(boundSlots)}」选用，请先前往功能选用解除绑定`,
      color: 'warning',
    })
    return
  }
  const idx = provider.models.findIndex((item) => item.id === model.id)
  if (idx >= 0) {
    provider.models.splice(idx, 1)
    clearModelTestResult(provider.id, model.id)
  }
}

function requestRemoveProvider(provider: ProviderDraft) {
  const boundSlots = getProviderBoundSlots(provider.id)
  if (boundSlots.length > 0) {
    blockedDeleteProviderId.value = provider.id
    toast.add({
      title: `无法删除渠道「${provider.name.trim() || '未命名渠道'}」：正被「${formatSlotNames(boundSlots)}」选用，请先前往功能选用解除绑定`,
      color: 'warning',
    })
    return
  }
  blockedDeleteProviderId.value = null
  pendingDeleteProviderId.value = provider.id
}

const pendingDeleteProvider = computed(() =>
  pendingDeleteProviderId.value
    ? (draftProviders.value.find((p) => p.id === pendingDeleteProviderId.value) ?? null)
    : null,
)

const deleteProviderConsequences = computed<string[]>(() => {
  const target = pendingDeleteProvider.value
  if (!target) return []
  const lines = [
    `将从模型库草稿中移除渠道「${target.name.trim() || '未命名渠道'}」及其下 ${target.models.length} 个模型配置。`,
  ]
  if (target.hasApiKey) {
    lines.push('已加密保存的渠道 API Key 将在点击底部「保存更改」后一并清除。')
  } else {
    lines.push('点击底部「保存更改」后生效，保存前仍可通过「重置」恢复。')
  }
  return lines
})

function confirmRemoveProvider() {
  const targetId = pendingDeleteProviderId.value
  if (!targetId) return
  const idx = draftProviders.value.findIndex((p) => p.id === targetId)
  if (idx >= 0) {
    draftProviders.value.splice(idx, 1)
    clearProviderTestResults(targetId)
  }
  pendingDeleteProviderId.value = null
}

function canTestModel(provider: ProviderDraft, model: ProviderModelDraft): boolean {
  return Boolean(provider.baseUrl.trim() && model.model.trim())
}

async function runModelTest(provider: ProviderDraft, model: ProviderModelDraft) {
  if (!canTestModel(provider, model) || testingKey.value) return
  const key = modelTestKey(provider.id, model.id)
  testingKey.value = key
  delete testResults[key]
  const trimmed = provider.apiKey.trim()
  try {
    const res = await api.testModel({
      kind: model.kind,
      baseUrl: provider.baseUrl.trim(),
      model: model.model.trim(),
      ...(trimmed ? { apiKey: trimmed } : {}),
      useSavedKey: !trimmed && provider.hasApiKey && !provider.clearKey,
      providerId: provider.id,
    })
    testResults[key] = res
  } catch (err) {
    testResults[key] = {
      ok: false,
      latencyMs: 0,
      error: err instanceof ApiError ? err.message : '测试失败',
    }
  } finally {
    testingKey.value = null
  }
}

const dirtyChanges = computed(() => {
  const saved = settingsQuery.data.value
  if (!saved) return []
  return collectLibraryChanges(draftProviders.value, saved.providers)
})

const dirtyCount = computed(() => dirtyChanges.value.length)

watch(
  () => dirtyCount.value > 0,
  (changed) => {
    dirtyModel.value = changed
  },
  { immediate: true },
)

const validationProblem = computed(() =>
  validateProvidersDraft(draftProviders.value, savedBindings.value),
)

const saving = ref(false)
async function save() {
  if (saving.value || !dirtyCount.value || validationProblem.value) return
  saving.value = true
  try {
    const saved = await api.saveModelsSettings({
      providers: buildProvidersPayload(draftProviders.value),
    })
    queryClient.setQueryData(['models-settings'], saved)
    syncFromSaved(saved)
    clearAllTestResults()
    void queryClient.invalidateQueries({ queryKey: ['models-settings'] })
    void queryClient.invalidateQueries({ queryKey: ME_KEY })
    void queryClient.invalidateQueries({ queryKey: ['inbox'] })
    toast.add({ title: '模型库已保存', color: 'success' })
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
</script>

<template>
  <form class="editor-pane is-single-col" @submit.prevent="save">
    <!-- 顶部吸顶标题栏 -->
    <header class="editor-head">
      <div class="head-main">
        <div class="head-identity">
          <div class="head-title-row">
            <h1>模型库</h1>
          </div>
          <div class="head-status-line">
            <span class="status-pill" :class="{ 'is-ok': enabledProviderCount > 0 }">
              <span class="status-dot" aria-hidden="true" />
              <span class="tabular-nums">
                已启用 {{ enabledProviderCount }} / {{ totalProviderCount }} 个渠道
              </span>
            </span>
            <span class="status-sep" aria-hidden="true">·</span>
            <span class="tabular-nums">
              共 {{ totalModelCount }} 个模型（对话 {{ chatModelCount }} · 嵌入
              {{ embeddingModelCount }}）
            </span>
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
            :icon="icons.sliders"
            :to="settingsRoute('routing')"
            class="shrink-0 whitespace-nowrap"
          >
            功能选用
          </UButton>
          <UButton
            type="button"
            size="sm"
            color="primary"
            :icon="icons.add"
            :disabled="totalProviderCount >= 32"
            class="shrink-0 whitespace-nowrap"
            @click="addProvider"
          >
            新增渠道
          </UButton>
        </div>
      </div>
    </header>

    <!-- 正文滚动纸面 -->
    <div class="editor-scroll">
      <div class="page-stack">
        <ReadFailureNote v-if="settingsQuery.isError.value" :query="settingsQuery" />
        <NoteLine v-if="!hasMasterKey" tone="warning" flush>
          未配置主密钥 KIOKU_MASTER_KEY，无法加密保存渠道 API
          Key；无需鉴权的本地服务仍可填写接口地址与模型。
        </NoteLine>

        <div v-if="settingsQuery.isPending.value" class="space-y-4">
          <USkeleton v-for="n in 3" :key="n" class="h-28 w-full" />
        </div>

        <template v-else-if="settingsQuery.data.value">
          <EmptyState
            v-if="draftProviders.length === 0"
            title="尚未添加模型渠道"
            description="先添加一个 OpenAI 兼容的模型渠道并登记对话或嵌入模型，再前往功能选用为各槽位绑定模型。"
            :icon="icons.models"
          >
            <template #actions>
              <UButton type="button" color="primary" :icon="icons.add" @click="addProvider">
                新增渠道
              </UButton>
            </template>
          </EmptyState>

          <div v-else class="provider-list">
            <section
              v-for="(provider, pIdx) in draftProviders"
              :key="provider.id"
              class="provider-card"
              :class="{ 'is-disabled': !provider.enabled }"
              :aria-label="provider.name.trim() || `渠道 ${pIdx + 1}`"
            >
              <!-- 渠道卡头 -->
              <div class="provider-head">
                <div class="provider-head-main">
                  <UIcon :name="icons.plug" class="provider-head-icon" aria-hidden="true" />
                  <h2 class="provider-title">
                    {{ provider.name.trim() || `未命名渠道 ${pIdx + 1}` }}
                  </h2>
                  <span class="provider-count tabular-nums"
                    >{{ provider.models.length }} 个模型</span
                  >
                  <span
                    v-if="getProviderBoundSlots(provider.id).length > 0"
                    class="provider-bound-tag"
                  >
                    正用于：{{ formatSlotNames(getProviderBoundSlots(provider.id)) }}
                  </span>
                </div>

                <div class="provider-head-actions">
                  <USwitch
                    v-model="provider.enabled"
                    :label="provider.enabled ? '已启用' : '已停用'"
                  />
                  <UButton
                    type="button"
                    size="xs"
                    color="error"
                    variant="ghost"
                    :icon="icons.remove"
                    class="shrink-0 whitespace-nowrap"
                    @click="requestRemoveProvider(provider)"
                  >
                    删除渠道
                  </UButton>
                </div>
              </div>

              <!-- 占用拦截或停用提醒 -->
              <div
                v-if="
                  blockedDeleteProviderId === provider.id &&
                  getProviderBoundSlots(provider.id).length > 0
                "
                class="provider-alert-strip"
              >
                <NoteLine tone="warning" flush>
                  该渠道下模型正被「{{
                    formatSlotNames(getProviderBoundSlots(provider.id))
                  }}」选用，须先解除绑定再删除。
                  <template #actions>
                    <UButton
                      size="xs"
                      color="neutral"
                      variant="outline"
                      :icon="icons.sliders"
                      :to="settingsRoute('routing')"
                    >
                      前往功能选用
                    </UButton>
                  </template>
                </NoteLine>
              </div>
              <div
                v-else-if="!provider.enabled && getProviderBoundSlots(provider.id).length > 0"
                class="provider-alert-strip"
              >
                <NoteLine tone="warning" flush>
                  停用该渠道后，正选用的「{{
                    formatSlotNames(getProviderBoundSlots(provider.id))
                  }}」功能将暂停生效。
                </NoteLine>
              </div>

              <!-- 渠道基础配置 -->
              <div class="provider-fields">
                <UFormField label="渠道名称">
                  <UInput
                    v-model="provider.name"
                    placeholder="例如：主力网关 / 本地 Ollama"
                    class="w-full"
                  />
                </UFormField>

                <UFormField label="接口地址（OpenAI 兼容）">
                  <UInput
                    v-model="provider.baseUrl"
                    :placeholder="BASE_URL_PLACEHOLDER"
                    class="w-full font-mono"
                    @update:model-value="clearProviderTestResults(provider.id)"
                  />
                </UFormField>

                <UFormField label="API Key" class="provider-field-full">
                  <template #hint>
                    <span
                      class="key-state-hint"
                      :class="{
                        'is-saved': hasMasterKey && provider.hasApiKey && !provider.clearKey,
                        'is-clearing': !hasMasterKey || provider.clearKey,
                      }"
                    >
                      {{
                        !hasMasterKey
                          ? '未配置主密钥，已禁用密钥输入'
                          : provider.clearKey
                            ? '保存后将清除已存密钥'
                            : provider.hasApiKey
                              ? '已保存密钥，留空保持不变'
                              : '未设置（无需鉴权可留空）'
                      }}
                    </span>
                  </template>
                  <div class="key-input-row">
                    <UInput
                      v-model="provider.apiKey"
                      type="password"
                      :disabled="!hasMasterKey"
                      :placeholder="
                        !hasMasterKey
                          ? '未配置主密钥，无法保存 API Key'
                          : provider.hasApiKey && !provider.clearKey
                            ? '留空保持已保存的 API Key 不变'
                            : 'sk-...（无需鉴权可留空）'
                      "
                      class="min-w-0 flex-1 font-mono"
                      autocomplete="off"
                      @update:model-value="onApiKeyInput(provider)"
                    />
                    <UCheckbox
                      v-if="provider.hasApiKey"
                      :model-value="provider.clearKey"
                      :disabled="!hasMasterKey"
                      label="清除已存密钥"
                      class="shrink-0"
                      @update:model-value="(val) => onClearKeyToggle(provider, val === true)"
                    />
                  </div>
                </UFormField>
              </div>

              <!-- 渠道内嵌模型清单 -->
              <div class="provider-models">
                <div class="models-subhead">
                  <div class="models-subhead-title">
                    <UIcon :name="icons.models" class="models-subhead-icon" aria-hidden="true" />
                    <span>模型清单</span>
                    <span class="models-count tabular-nums">（{{ provider.models.length }}）</span>
                  </div>
                  <UButton
                    type="button"
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :icon="icons.add"
                    :disabled="provider.models.length >= 64"
                    class="shrink-0 whitespace-nowrap"
                    @click="addModelRow(provider)"
                  >
                    添加模型
                  </UButton>
                </div>

                <p v-if="provider.models.length === 0" class="models-empty">
                  该渠道暂无模型，点击「添加模型」登记对话或嵌入模型。
                </p>

                <div v-else class="model-list">
                  <div v-for="model in provider.models" :key="model.id" class="model-row">
                    <div class="model-row-main">
                      <UFormField label="模型名称" size="xs" class="model-col-name">
                        <UInput
                          v-model="model.model"
                          size="sm"
                          :placeholder="
                            model.kind === 'embedding' ? 'text-embedding-3-small' : 'gpt-4o-mini'
                          "
                          class="w-full font-mono"
                          @update:model-value="clearModelTestResult(provider.id, model.id)"
                        />
                      </UFormField>

                      <UFormField label="类型" size="xs" class="model-col-kind">
                        <USelect
                          v-model="model.kind"
                          :items="MODEL_KIND_ITEMS"
                          value-key="value"
                          size="sm"
                          :disabled="getModelBoundSlots(provider.id, model.id).length > 0"
                          aria-label="模型类型"
                          class="w-full"
                          @update:model-value="clearModelTestResult(provider.id, model.id)"
                        />
                      </UFormField>

                      <UFormField label="展示别名（可选）" size="xs" class="model-col-alias">
                        <UInput
                          v-model="model.label"
                          size="sm"
                          placeholder="例如：轻量快速"
                          class="w-full"
                        />
                      </UFormField>

                      <div class="model-row-actions">
                        <UButton
                          type="button"
                          size="sm"
                          color="neutral"
                          variant="outline"
                          :icon="icons.activity"
                          :loading="testingKey === modelTestKey(provider.id, model.id)"
                          :disabled="!canTestModel(provider, model) || Boolean(testingKey)"
                          class="shrink-0 whitespace-nowrap"
                          @click="runModelTest(provider, model)"
                        >
                          测试连接
                        </UButton>
                        <UButton
                          type="button"
                          size="sm"
                          color="error"
                          variant="ghost"
                          :icon="icons.remove"
                          class="shrink-0 whitespace-nowrap"
                          @click="removeModelRow(provider, model)"
                        >
                          删除
                        </UButton>
                      </div>
                    </div>

                    <p
                      v-if="getModelBoundSlots(provider.id, model.id).length > 0"
                      class="model-bound-note"
                    >
                      <UIcon :name="icons.sliders" class="inline-meta-icon" aria-hidden="true" />
                      <span>
                        正被「{{
                          formatSlotNames(getModelBoundSlots(provider.id, model.id))
                        }}」选用（解除绑定后可更改类型或删除）
                      </span>
                    </p>

                    <p
                      v-if="testResults[modelTestKey(provider.id, model.id)]"
                      class="model-test-strip"
                      :class="
                        testResults[modelTestKey(provider.id, model.id)]!.ok ? 'is-ok' : 'is-err'
                      "
                      role="status"
                    >
                      <UIcon
                        :name="
                          testResults[modelTestKey(provider.id, model.id)]!.ok
                            ? icons.checkCircle
                            : icons.error
                        "
                        class="inline-meta-icon"
                        aria-hidden="true"
                      />
                      <span class="tabular-nums">
                        {{
                          testResults[modelTestKey(provider.id, model.id)]!.ok
                            ? `连接正常（${testResults[modelTestKey(provider.id, model.id)]!.latencyMs} ms${testResults[modelTestKey(provider.id, model.id)]!.dimensions ? `，${testResults[modelTestKey(provider.id, model.id)]!.dimensions} 维` : ''}）`
                            : `连接失败：${testResults[modelTestKey(provider.id, model.id)]!.error ?? '未知原因'}`
                        }}
                      </span>
                    </p>
                  </div>
                </div>
              </div>
            </section>

            <div class="provider-list-footer">
              <UButton
                type="button"
                size="sm"
                color="neutral"
                variant="outline"
                :icon="icons.add"
                :disabled="totalProviderCount >= 32"
                @click="addProvider"
              >
                新增渠道
              </UButton>
              <span class="footer-hint">
                同一网关下的对话与嵌入模型可登记在同一渠道，共享接口地址与密钥。
              </span>
            </div>
          </div>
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
          :problem="validationProblem"
          discard-label="重置"
          save-label="保存更改"
          @discard="discard"
        />
      </div>
    </div>

    <ConsequenceModal
      :open="pendingDeleteProvider !== null"
      :title="`删除渠道「${pendingDeleteProvider?.name.trim() || '未命名渠道'}」`"
      :consequences="deleteProviderConsequences"
      action="确认删除"
      :action-icon="icons.remove"
      @close="pendingDeleteProviderId = null"
      @confirm="confirmRemoveProvider"
    />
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
  gap: 20px;
  width: 100%;
  max-width: var(--canvas-max);
  margin-inline: auto;
}

.provider-list {
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.provider-card {
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg);
  min-width: 0;
}
.provider-card.is-disabled {
  border-color: var(--ui-border);
}
.provider-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
}
.provider-head-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  min-width: 0;
  flex: 1 1 14rem;
}
.provider-head-icon {
  display: inline-block;
  flex: none;
  width: 15px;
  height: 15px;
  color: var(--ui-text-toned);
}
.provider-card.is-disabled .provider-head-icon {
  color: var(--ui-text-dimmed);
}
.provider-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
.provider-card.is-disabled .provider-title {
  color: var(--ui-text-muted);
}
.provider-count {
  font-size: 12px;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.provider-bound-tag {
  padding: 1px 6px;
  border: 1px solid var(--ui-rule);
  font-size: 12px;
  line-height: 1.4;
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
.provider-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  flex: none;
}
.provider-alert-strip {
  padding: 6px 14px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-bright);
}
.provider-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 14px;
  padding: 14px;
}
.provider-field-full {
  grid-column: 1 / -1;
}
.key-state-hint {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.key-state-hint.is-saved {
  color: var(--ui-success);
}
.key-state-hint.is-clearing {
  color: var(--ui-warning);
}
.key-input-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.provider-models {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px 14px;
  border-top: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
.models-subhead {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.models-subhead-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.models-subhead-icon {
  display: inline-block;
  flex: none;
  width: 14px;
  height: 14px;
  color: var(--ui-text-muted);
}
.models-count {
  font-size: 12px;
  font-weight: 400;
  color: var(--ui-text-muted);
}
.models-empty {
  margin: 0;
  padding: 10px 0 4px;
  border-top: 1px solid var(--ui-border);
  font-size: 13px;
  color: var(--ui-text-muted);
}
.model-list {
  display: flex;
  flex-direction: column;
}
.model-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 0;
  border-top: 1px solid var(--ui-border);
}
.model-row:last-child {
  padding-bottom: 2px;
}
.model-row-main {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) 7.5rem minmax(0, 1fr) auto;
  gap: 8px;
  align-items: end;
}
.model-row-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding-bottom: 1px;
}
.model-bound-note {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}
.model-test-strip {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.model-test-strip.is-ok {
  color: var(--ui-success);
}
.model-test-strip.is-err {
  color: var(--ui-error);
}
.inline-meta-icon {
  display: inline-block;
  flex: none;
  width: 14px;
  height: 14px;
  margin-top: 2px;
}

.provider-list-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  padding-top: 4px;
}
.footer-hint {
  font-size: 12px;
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

@media (max-width: 820px) {
  .model-row-main {
    grid-template-columns: minmax(0, 1fr) 7.5rem;
  }
  .model-col-alias,
  .model-row-actions {
    grid-column: 1 / -1;
  }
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
  .provider-fields {
    grid-template-columns: minmax(0, 1fr);
  }
  .status-sep {
    display: none;
  }
  .head-status-line {
    column-gap: 10px;
  }
}
@media (max-width: 479.98px) {
  .model-row-main {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 639.98px), (max-height: 760px) {
  .savebar-dock.is-idle {
    display: none;
  }
}
</style>
