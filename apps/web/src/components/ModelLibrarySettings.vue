<script lang="ts">
import {
  UpdateModelsSettingsRequest,
  type ModelBindingsConfig,
  type ModelKind,
  type ModelProviderConfig,
  type ModelProviderInput,
  type ModelRef,
  type ModelSlot,
  type ProviderModelItem,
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
export const normalizeBaseUrl = (raw: string) => raw.trim().replace(/\/+$/, '')

export function generateModelSlugId(prefix: 'p' | 'm', existingIds: ReadonlySet<string>): string {
  const bytes = new Uint8Array(8)
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes)
    } else {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
    }
    const candidate = `${prefix}_${Array.from(bytes, (b) => SLUG_ALPHABET[b % SLUG_ALPHABET.length]).join('')}`
    if (!existingIds.has(candidate)) return candidate
  }
  return `${prefix}_${Date.now().toString(36)}`
}

const matchesRef = (ref: ModelRef | null | undefined, providerId: string, modelId?: string) =>
  Boolean(
    ref && ref.providerId === providerId && (modelId === undefined || ref.modelId === modelId),
  )

function findBoundSlots(
  bindings: ModelBindingsConfig | null | undefined,
  providerId: string,
  modelId?: string,
  includeInheritedFast = false,
): ModelSlot[] {
  if (!bindings) return []
  const slots: ModelSlot[] = []
  if (matchesRef(bindings.embedding.modelRef, providerId, modelId)) slots.push('embedding')
  const org = matchesRef(bindings.organize.modelRef, providerId, modelId)
  const fastCustom =
    bindings.fast.mode === 'custom' && matchesRef(bindings.fast.modelRef, providerId, modelId)
  if (includeInheritedFast) {
    if (org) slots.push('organize')
    if (fastCustom || (bindings.fast.mode === 'inherit' && org)) slots.push('fast')
  } else {
    if (fastCustom) slots.push('fast')
    if (org) slots.push('organize')
  }
  return slots
}

export const findBoundSlotsForModel = (
  b: ModelBindingsConfig | null | undefined,
  pid: string,
  mid: string,
) => findBoundSlots(b, pid, mid)
export const findBoundSlotsForProvider = (b: ModelBindingsConfig | null | undefined, pid: string) =>
  findBoundSlots(b, pid)
export const findAffectedSlotsOnDisable = (
  b: ModelBindingsConfig | null | undefined,
  pid: string,
) => findBoundSlots(b, pid, undefined, true)
export const formatSlotNames = (slots: readonly ModelSlot[]) =>
  slots.map((slot) => MODEL_SLOT_LABELS[slot]).join('、')

export function buildProvidersPayload(drafts: readonly ProviderDraft[]): ModelProviderInput[] {
  return drafts.map((p) => ({
    id: p.id,
    name: p.name.trim(),
    baseUrl: normalizeBaseUrl(p.baseUrl),
    enabled: p.enabled,
    ...(p.clearKey ? { apiKey: null } : p.apiKey.trim() ? { apiKey: p.apiKey.trim() } : {}),
    models: p.models.map((m) => ({
      id: m.id,
      kind: m.kind,
      model: m.model.trim(),
      ...(m.label.trim() ? { label: m.label.trim() } : {}),
    })),
  }))
}

export function validateProvidersDraft(
  drafts: readonly ProviderDraft[],
  savedBindings: ModelBindingsConfig | null | undefined,
): string | null {
  const parsed = UpdateModelsSettingsRequest.safeParse({ providers: buildProvidersPayload(drafts) })
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    if (!issue) return '模型库配置无效'
    const [, pIdx, field, mIdx] = issue.path
    if (typeof pIdx === 'number') {
      const name = drafts[pIdx]?.name.trim()
      const prefix = name ? `渠道「${name}」` : `第 ${pIdx + 1} 个渠道`
      return field === 'models' && typeof mIdx === 'number'
        ? `${prefix}第 ${mIdx + 1} 个模型：${issue.message}`
        : `${prefix}：${issue.message}`
    }
    return issue.message
  }
  for (const p of drafts) {
    for (const m of p.models) {
      const slots = findBoundSlots(savedBindings, p.id, m.id)
      if (slots.includes('embedding') && m.kind !== 'embedding') {
        return `模型「${m.model.trim()}」正被「嵌入与向量索引」选用，不可改为对话类型`
      }
      if ((slots.includes('fast') || slots.includes('organize')) && m.kind !== 'chat_llm') {
        return `模型「${m.model.trim()}」正被对话功能选用，不可改为嵌入类型`
      }
    }
  }
  return null
}

const describeModel = (item: { model: string; kind: ModelKind; label?: string }) =>
  `${item.label?.trim() ? `${item.label.trim()}（${item.model.trim() || '（未填写）'}）` : item.model.trim() || '（未填写）'} [${item.kind === 'embedding' ? '嵌入' : '对话'}]`

function countBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const item of items) {
    const k = keyOf(item)
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  return counts
}

function buildSavedModelTags(models: readonly ProviderModelItem[]): Map<string, string> {
  const nameCounts = countBy(models, (m) => m.model)
  const aliasCounts = countBy(models, (m) =>
    m.label?.trim() ? `${m.model}\0${m.label.trim()}` : '',
  )
  return new Map(
    models.map((m, i) => {
      if ((nameCounts.get(m.model) ?? 0) <= 1) return [m.id, m.model]
      const alias = m.label?.trim() ?? ''
      return alias && aliasCounts.get(`${m.model}\0${alias}`) === 1
        ? [m.id, `${m.model} · ${alias}`]
        : [m.id, `${m.model} · ${alias ? `${alias} · ` : ''}第 ${i + 1} 项`]
    }),
  )
}

export function collectLibraryChanges(
  drafts: readonly ProviderDraft[],
  savedList: readonly ModelProviderConfig[],
): SaveBarChange[] {
  const changes: SaveBarChange[] = []
  const add = (label: string, before: string, after: string) =>
    changes.push({ label, before, after })
  const pushDiff = (label: string, before: string, after: string) => {
    if (before !== after) add(label, before || '（空）', after || '（空）')
  }
  const savedById = new Map(savedList.map((p) => [p.id, p]))
  const draftById = new Map(drafts.map((p) => [p.id, p]))

  for (const s of savedList) {
    if (!draftById.has(s.id))
      add(`删除渠道 · ${s.name || s.id}`, `${s.models.length} 个模型`, '已移除')
  }

  const nameCounts = countBy(drafts, (d) => d.name.trim() || savedById.get(d.id)?.name || '')
  drafts.forEach((draft, i) => {
    const saved = savedById.get(draft.id)
    const rawName = draft.name.trim() || saved?.name || ''
    const displayName = rawName
      ? (nameCounts.get(rawName) ?? 0) > 1
        ? `${rawName}（${i + 1}）`
        : rawName
      : `新渠道 ${i + 1}`
    if (!saved) return add(`新增渠道 · ${displayName}`, '无', `${draft.models.length} 个模型`)

    const prefix = `${displayName} · `
    pushDiff(`${prefix}名称`, saved.name, draft.name.trim())
    pushDiff(`${prefix}接口地址`, normalizeBaseUrl(saved.baseUrl), normalizeBaseUrl(draft.baseUrl))
    pushDiff(
      `${prefix}启用状态`,
      saved.enabled ? '已启用' : '已停用',
      draft.enabled ? '已启用' : '已停用',
    )
    if (draft.clearKey && saved.hasApiKey) add(`${prefix}API Key`, '已保存', '清除')
    else if (draft.apiKey.trim())
      add(`${prefix}API Key`, saved.hasApiKey ? '已保存' : '未设置', '更新密钥')

    const savedModels = new Map(saved.models.map((m) => [m.id, m]))
    const draftModels = new Map(draft.models.map((m) => [m.id, m]))
    const savedTags = buildSavedModelTags(saved.models)

    for (const sm of saved.models) {
      if (!draftModels.has(sm.id))
        add(`${prefix}移除模型（${savedTags.get(sm.id) ?? sm.model}）`, describeModel(sm), '已移除')
    }
    draft.models.forEach((dm, j) => {
      const sm = savedModels.get(dm.id)
      if (!sm) add(`${prefix}新增模型（第 ${j + 1} 项）`, '无', describeModel(dm))
      else if (
        dm.model.trim() !== sm.model ||
        dm.kind !== sm.kind ||
        dm.label.trim() !== (sm.label ?? '').trim()
      ) {
        add(
          `${prefix}模型（${savedTags.get(sm.id) ?? sm.model}）`,
          describeModel(sm),
          describeModel(dm),
        )
      }
    })
  })

  const used = new Map<string, number>()
  return changes.map((item) => {
    const n = used.get(item.label) ?? 0
    used.set(item.label, n + 1)
    return n === 0 ? item : { ...item, label: `${item.label}（${n + 1}）` }
  })
}
</script>

<script setup lang="ts">
import { computed, ref } from 'vue'

import { icons } from '../icons'
import { settingsRoute } from '../routes'
import ConsequenceModal from './ConsequenceModal.vue'
import ModelSettingsShell, {
  formatProbeMessage,
  useModelProbe,
  useModelsSettingsSync,
} from './ModelSettingsShell.vue'
import EmptyState from './ui/EmptyState.vue'
import NoteLine from './ui/NoteLine.vue'

const BASE_URL_PLACEHOLDER = 'https://api.example.com/v1'
const MODEL_KIND_ITEMS: { value: ModelKind; label: string }[] = [
  { value: 'chat_llm', label: '对话' },
  { value: 'embedding', label: '嵌入' },
]

const dirtyModel = defineModel<boolean>('dirty', { default: false })
const draftProviders = ref<ProviderDraft[]>([])
const probe = useModelProbe()
const blockedDeleteProviderId = ref<string | null>(null)
const pendingDeleteProviderId = ref<string | null>(null)

const { settingsQuery, saving, toast, bindDirty, commit, discard } = useModelsSettingsSync({
  dirtyModel,
  sync(data) {
    draftProviders.value = data.providers.map((p) => ({
      ...p,
      apiKey: '',
      clearKey: false,
      models: p.models.map((m) => ({ ...m, label: m.label ?? '' })),
    }))
    blockedDeleteProviderId.value = null
  },
  onReset: () => probe.clear(),
})

const hasMasterKey = computed(() => settingsQuery.data.value?.hasMasterKey ?? true)
const savedBindings = computed(() => settingsQuery.data.value?.bindings ?? null)

const stats = computed(() => {
  const all = draftProviders.value
  const enabled = all.filter((p) => p.enabled).length
  const embedding = all.reduce(
    (n, p) => n + p.models.filter((m) => m.kind === 'embedding').length,
    0,
  )
  const totalModels = all.reduce((n, p) => n + p.models.length, 0)
  return { total: all.length, enabled, embedding, chat: totalModels - embedding, totalModels }
})
const statusPill = computed(() => ({
  text: `已启用 ${stats.value.enabled} / ${stats.value.total} 个渠道`,
  ok: stats.value.enabled > 0,
}))

const providerViews = computed(() =>
  draftProviders.value.map((provider, pIdx) => {
    const bound = findBoundSlotsForProvider(savedBindings.value, provider.id)
    const affected = !provider.enabled
      ? findAffectedSlotsOnDisable(savedBindings.value, provider.id)
      : []
    const alert =
      blockedDeleteProviderId.value === provider.id && bound.length > 0
        ? {
            text: `该渠道下模型正被「${formatSlotNames(bound)}」选用，须先解除绑定再删除。`,
            linkRouting: true,
          }
        : affected.length > 0
          ? {
              text: `停用该渠道后，正选用的「${formatSlotNames(affected)}」功能将暂停生效。`,
              linkRouting: false,
            }
          : null
    const noKey = !hasMasterKey.value
    const keepKey = !noKey && provider.hasApiKey && !provider.clearKey
    return {
      provider,
      title: provider.name.trim() || `未命名渠道 ${pIdx + 1}`,
      boundText: bound.length ? formatSlotNames(bound) : '',
      alert,
      keyHint: noKey
        ? '未配置主密钥，已禁用密钥输入'
        : provider.clearKey
          ? '保存后将清除已存密钥'
          : keepKey
            ? '已保存密钥，留空保持不变'
            : '未设置（无需鉴权可留空）',
      keyHintClass:
        noKey || provider.clearKey
          ? 'text-warning'
          : provider.hasApiKey
            ? 'text-success'
            : 'text-muted',
      keyPlaceholder: noKey
        ? '未配置主密钥，无法保存 API Key'
        : keepKey
          ? '留空保持已保存的 API Key 不变'
          : 'sk-...（无需鉴权可留空）',
      models: provider.models.map((model) => {
        const key = `${provider.id}:${model.id}`
        const modelBound = findBoundSlotsForModel(savedBindings.value, provider.id, model.id)
        return {
          model,
          boundText: modelBound.length ? formatSlotNames(modelBound) : '',
          probe: probe.results[key] ?? null,
          testing: probe.testingKey.value === key,
          canTest:
            Boolean(provider.baseUrl.trim() && model.model.trim()) && !probe.testingKey.value,
        }
      }),
    }
  }),
)

const makeEmptyModel = (ids: ReadonlySet<string>): ProviderModelDraft => ({
  id: generateModelSlugId('m', ids),
  kind: 'chat_llm',
  model: '',
  label: '',
})

function onApiKeyInput(provider: ProviderDraft) {
  provider.clearKey = false
  probe.clear(`${provider.id}:`)
}

function onClearKeyToggle(provider: ProviderDraft, val: boolean | 'indeterminate') {
  provider.clearKey = val === true
  if (provider.clearKey) provider.apiKey = ''
  probe.clear(`${provider.id}:`)
}

function addProvider() {
  if (draftProviders.value.length >= 32)
    return toast.add({ title: '最多配置 32 个渠道', color: 'warning' })
  draftProviders.value.push({
    id: generateModelSlugId('p', new Set(draftProviders.value.map((p) => p.id))),
    name: '',
    baseUrl: '',
    apiKey: '',
    clearKey: false,
    hasApiKey: false,
    enabled: true,
    models: [makeEmptyModel(new Set())],
  })
}

function addModelRow(provider: ProviderDraft) {
  if (provider.models.length >= 64)
    return toast.add({ title: '单个渠道最多配置 64 个模型', color: 'warning' })
  provider.models.push(makeEmptyModel(new Set(provider.models.map((m) => m.id))))
}

function warnBoundDelete(providerId: string, noun: string, name: string, bound: ModelSlot[]) {
  blockedDeleteProviderId.value = providerId
  toast.add({
    title: `无法删除${noun}「${name}」：正被「${formatSlotNames(bound)}」选用，请先前往功能选用解除绑定`,
    color: 'warning',
  })
}

function removeModelRow(provider: ProviderDraft, model: ProviderModelDraft) {
  const bound = findBoundSlotsForModel(savedBindings.value, provider.id, model.id)
  if (bound.length > 0)
    return warnBoundDelete(provider.id, '模型', model.model.trim() || '未命名模型', bound)
  provider.models = provider.models.filter((item) => item.id !== model.id)
  probe.clear(`${provider.id}:${model.id}`)
}

function requestRemoveProvider(provider: ProviderDraft) {
  const bound = findBoundSlotsForProvider(savedBindings.value, provider.id)
  if (bound.length > 0)
    return warnBoundDelete(provider.id, '渠道', provider.name.trim() || '未命名渠道', bound)
  blockedDeleteProviderId.value = null
  pendingDeleteProviderId.value = provider.id
}

const pendingDeleteProvider = computed(
  () => draftProviders.value.find((p) => p.id === pendingDeleteProviderId.value) ?? null,
)
const deleteProviderConsequences = computed<string[]>(() => {
  const t = pendingDeleteProvider.value
  if (!t) return []
  return [
    `将从模型库草稿中移除渠道「${t.name.trim() || '未命名渠道'}」及其下 ${t.models.length} 个模型配置。`,
    t.hasApiKey
      ? '已加密保存的渠道 API Key 将在点击底部「保存更改」后一并清除。'
      : '点击底部「保存更改」后生效，保存前仍可通过「重置」恢复。',
  ]
})

function confirmRemoveProvider() {
  const targetId = pendingDeleteProviderId.value
  if (!targetId) return
  draftProviders.value = draftProviders.value.filter((p) => p.id !== targetId)
  probe.clear(`${targetId}:`)
  pendingDeleteProviderId.value = null
}

async function runModelTest(provider: ProviderDraft, model: ProviderModelDraft) {
  if (!provider.baseUrl.trim() || !model.model.trim()) return
  const trimmed = provider.apiKey.trim()
  await probe.run(`${provider.id}:${model.id}`, {
    kind: model.kind,
    baseUrl: provider.baseUrl.trim(),
    model: model.model.trim(),
    ...(trimmed ? { apiKey: trimmed } : {}),
    useSavedKey: !trimmed && provider.hasApiKey && !provider.clearKey,
    providerId: provider.id,
  })
}

const dirtyChanges = computed(() =>
  settingsQuery.data.value
    ? collectLibraryChanges(draftProviders.value, settingsQuery.data.value.providers)
    : [],
)
bindDirty(dirtyChanges)
const validationProblem = computed(() =>
  validateProvidersDraft(draftProviders.value, savedBindings.value),
)

async function save() {
  if (saving.value || !dirtyChanges.value.length || validationProblem.value) return
  await commit({ providers: buildProvidersPayload(draftProviders.value) }, '模型库已保存')
}
</script>

<template>
  <ModelSettingsShell
    title="模型库"
    :status-pill="statusPill"
    :query="settingsQuery"
    :dirty-changes="dirtyChanges"
    :saving="saving"
    :problem="validationProblem"
    stack-class="gap-5"
    @save="save"
    @discard="discard"
  >
    <template #status>
      <span class="status-sep" aria-hidden="true">·</span>
      <span class="tabular-nums"
        >共 {{ stats.totalModels }} 个模型（对话 {{ stats.chat }} · 嵌入
        {{ stats.embedding }}）</span
      >
    </template>

    <template #actions>
      <UButton
        size="sm"
        color="neutral"
        variant="outline"
        :icon="icons.sliders"
        :to="settingsRoute('routing')"
        label="功能选用"
        class="shrink-0 whitespace-nowrap"
      />
      <UButton
        type="button"
        size="sm"
        color="primary"
        :icon="icons.add"
        :disabled="stats.total >= 32"
        label="新增渠道"
        class="shrink-0 whitespace-nowrap"
        @click="addProvider"
      />
    </template>

    <template #before>
      <NoteLine v-if="!hasMasterKey" tone="warning" flush>
        未配置主密钥 KIOKU_MASTER_KEY，无法加密保存渠道 API
        Key；无需鉴权的本地服务仍可填写接口地址与模型。
      </NoteLine>
    </template>

    <EmptyState
      v-if="providerViews.length === 0"
      title="尚未添加模型渠道"
      description="先添加一个 OpenAI 兼容的模型渠道并登记对话或嵌入模型，再前往功能选用为各槽位绑定模型。"
      :icon="icons.models"
    >
      <template #actions>
        <UButton
          type="button"
          color="primary"
          :icon="icons.add"
          label="新增渠道"
          @click="addProvider"
        />
      </template>
    </EmptyState>

    <div v-else class="flex flex-col gap-[18px]">
      <section
        v-for="pv in providerViews"
        :key="pv.provider.id"
        class="min-w-0 border bg-default"
        :class="pv.provider.enabled ? 'border-accented' : 'border-default'"
        :aria-label="pv.title"
      >
        <div
          class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-default bg-muted px-3.5 py-2.5"
        >
          <div class="flex min-w-0 flex-[1_1_14rem] flex-wrap items-center gap-x-2 gap-y-1.5">
            <UIcon
              :name="icons.plug"
              class="inline-block size-[15px] flex-none"
              :class="pv.provider.enabled ? 'text-toned' : 'text-dimmed'"
              aria-hidden="true"
            />
            <h2
              class="m-0 text-sm/snug font-semibold wrap-anywhere"
              :class="pv.provider.enabled ? 'text-highlighted' : 'text-muted'"
            >
              {{ pv.title }}
            </h2>
            <span class="text-xs whitespace-nowrap text-muted tabular-nums"
              >{{ pv.models.length }} 个模型</span
            >
            <span
              v-if="pv.boundText"
              class="border border-rule px-1.5 py-px text-xs/snug wrap-anywhere text-highlighted"
              >正用于：{{ pv.boundText }}</span
            >
          </div>
          <div class="flex flex-none flex-wrap items-center gap-2.5">
            <USwitch
              v-model="pv.provider.enabled"
              :label="pv.provider.enabled ? '已启用' : '已停用'"
            />
            <UButton
              type="button"
              size="xs"
              color="error"
              variant="ghost"
              :icon="icons.remove"
              label="删除渠道"
              class="shrink-0 whitespace-nowrap"
              @click="requestRemoveProvider(pv.provider)"
            />
          </div>
        </div>

        <div v-if="pv.alert" class="border-b border-default bg-(--ui-bg-bright) px-3.5 py-1.5">
          <NoteLine tone="warning" flush>
            {{ pv.alert.text }}
            <template v-if="pv.alert.linkRouting" #actions>
              <UButton
                size="xs"
                color="neutral"
                variant="outline"
                :icon="icons.sliders"
                :to="settingsRoute('routing')"
                label="前往功能选用"
              />
            </template>
          </NoteLine>
        </div>

        <div class="grid grid-cols-2 gap-x-3.5 gap-y-3 p-3.5 max-sm:grid-cols-1">
          <UFormField label="渠道名称">
            <UInput
              v-model="pv.provider.name"
              placeholder="例如：主力网关 / 本地 Ollama"
              class="w-full"
            />
          </UFormField>
          <UFormField label="接口地址（OpenAI 兼容）">
            <UInput
              v-model="pv.provider.baseUrl"
              :placeholder="BASE_URL_PLACEHOLDER"
              class="w-full font-mono"
              @update:model-value="probe.clear(`${pv.provider.id}:`)"
            />
          </UFormField>
          <UFormField label="API Key" class="col-span-full">
            <template #hint>
              <span class="text-xs" :class="pv.keyHintClass">{{ pv.keyHint }}</span>
            </template>
            <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
              <UInput
                v-model="pv.provider.apiKey"
                type="password"
                :disabled="!hasMasterKey"
                :placeholder="pv.keyPlaceholder"
                class="min-w-[min(100%,15rem)] flex-1 font-mono"
                autocomplete="off"
                @update:model-value="onApiKeyInput(pv.provider)"
              />
              <UCheckbox
                v-if="pv.provider.hasApiKey"
                :model-value="pv.provider.clearKey"
                :disabled="!hasMasterKey"
                label="清除已存密钥"
                class="shrink-0"
                @update:model-value="(val) => onClearKeyToggle(pv.provider, val)"
              />
            </div>
          </UFormField>
        </div>

        <div class="flex flex-col gap-2.5 border-t border-default bg-default px-3.5 pt-3 pb-3.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div
              class="inline-flex items-center gap-1.5 text-[13px] font-semibold text-highlighted"
            >
              <UIcon
                :name="icons.models"
                class="inline-block size-3.5 flex-none text-muted"
                aria-hidden="true"
              />
              <span>模型清单</span>
              <span class="text-xs font-normal text-muted tabular-nums"
                >（{{ pv.models.length }}）</span
              >
            </div>
            <UButton
              type="button"
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.add"
              :disabled="pv.models.length >= 64"
              label="添加模型"
              class="shrink-0 whitespace-nowrap"
              @click="addModelRow(pv.provider)"
            />
          </div>

          <p
            v-if="pv.models.length === 0"
            class="m-0 border-t border-default pt-2.5 pb-1 text-[13px] text-muted"
          >
            该渠道暂无模型，点击「添加模型」登记对话或嵌入模型。
          </p>

          <div v-else class="flex flex-col">
            <div
              v-for="mv in pv.models"
              :key="mv.model.id"
              class="flex flex-col gap-1.5 border-t border-default py-2.5 last:pb-0.5"
            >
              <div class="model-row-main">
                <UFormField label="模型名称" size="xs">
                  <UInput
                    v-model="mv.model.model"
                    size="sm"
                    :placeholder="
                      mv.model.kind === 'embedding' ? 'text-embedding-3-small' : 'gpt-4o-mini'
                    "
                    class="w-full font-mono"
                    @update:model-value="probe.clear(`${pv.provider.id}:${mv.model.id}`)"
                  />
                </UFormField>
                <UFormField label="类型" size="xs">
                  <USelect
                    v-model="mv.model.kind"
                    :items="MODEL_KIND_ITEMS"
                    value-key="value"
                    size="sm"
                    :disabled="Boolean(mv.boundText)"
                    aria-label="模型类型"
                    class="w-full"
                    @update:model-value="probe.clear(`${pv.provider.id}:${mv.model.id}`)"
                  />
                </UFormField>
                <UFormField label="展示别名（可选）" size="xs" class="model-col-alias">
                  <UInput
                    v-model="mv.model.label"
                    size="sm"
                    placeholder="例如：轻量快速"
                    class="w-full"
                  />
                </UFormField>
                <div class="model-row-actions inline-flex flex-wrap items-center gap-1.5 pb-px">
                  <UButton
                    type="button"
                    size="sm"
                    color="neutral"
                    variant="outline"
                    :icon="icons.activity"
                    :loading="mv.testing"
                    :disabled="!mv.canTest"
                    label="测试连接"
                    class="shrink-0 whitespace-nowrap"
                    @click="runModelTest(pv.provider, mv.model)"
                  />
                  <UButton
                    type="button"
                    size="sm"
                    color="error"
                    variant="ghost"
                    :icon="icons.remove"
                    label="删除"
                    class="shrink-0 whitespace-nowrap"
                    @click="removeModelRow(pv.provider, mv.model)"
                  />
                </div>
              </div>

              <p
                v-if="mv.boundText"
                class="m-0 flex items-start gap-[5px] text-xs/normal text-muted"
              >
                <UIcon
                  :name="icons.sliders"
                  class="mt-0.5 inline-block size-3.5 flex-none"
                  aria-hidden="true"
                />
                <span>正被「{{ mv.boundText }}」选用（解除绑定后可更改类型或删除）</span>
              </p>

              <p
                v-if="mv.probe"
                class="m-0 flex items-start gap-[5px] text-xs/normal wrap-anywhere"
                :class="mv.probe.ok ? 'text-success' : 'text-error'"
                role="status"
              >
                <UIcon
                  :name="mv.probe.ok ? icons.checkCircle : icons.error"
                  class="mt-0.5 inline-block size-3.5 flex-none"
                  aria-hidden="true"
                />
                <span class="tabular-nums">{{ formatProbeMessage(mv.probe) }}</span>
              </p>
            </div>
          </div>
        </div>
      </section>

      <div class="flex flex-wrap items-center justify-between gap-x-3.5 gap-y-2 pt-1">
        <UButton
          type="button"
          size="sm"
          color="neutral"
          variant="outline"
          :icon="icons.add"
          :disabled="stats.total >= 32"
          label="新增渠道"
          @click="addProvider"
        />
        <span class="text-xs text-muted"
          >同一网关下的对话与嵌入模型可登记在同一渠道，共享接口地址与密钥。</span
        >
      </div>
    </div>
  </ModelSettingsShell>

  <ConsequenceModal
    :open="pendingDeleteProvider !== null"
    :title="`删除渠道「${pendingDeleteProvider?.name.trim() || '未命名渠道'}」`"
    :consequences="deleteProviderConsequences"
    action="确认删除"
    :action-icon="icons.remove"
    @close="pendingDeleteProviderId = null"
    @confirm="confirmRemoveProvider"
  />
</template>

<style scoped>
.model-row-main {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) 7.5rem minmax(0, 1fr) auto;
  gap: 8px;
  align-items: end;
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
@media (max-width: 479.98px) {
  .model-row-main {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
