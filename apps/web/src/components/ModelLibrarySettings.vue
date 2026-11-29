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

export type EmbeddingProviderImpact = 'disable' | 'rebuild' | null

export function detectEmbeddingImpactOnProvider(
  providerDraft: ProviderDraft,
  savedProvider: ModelProviderConfig | null | undefined,
  savedBindings: ModelBindingsConfig | null | undefined,
): EmbeddingProviderImpact {
  const embedRef = savedBindings?.embedding.modelRef
  if (!embedRef || embedRef.providerId !== providerDraft.id) return null
  if (!savedProvider || !savedProvider.enabled) return null
  const savedModel = savedProvider.models.find(
    (m) => m.id === embedRef.modelId && m.kind === 'embedding',
  )
  if (!savedModel) return null
  if (!providerDraft.enabled) return 'disable'
  const draftModel = providerDraft.models.find((m) => m.id === embedRef.modelId)
  if (!draftModel || draftModel.kind !== 'embedding') return null
  const baseUrlChanged =
    normalizeBaseUrl(providerDraft.baseUrl) !== normalizeBaseUrl(savedProvider.baseUrl)
  const modelNameChanged = draftModel.model.trim() !== savedModel.model.trim()
  return baseUrlChanged || modelNameChanged ? 'rebuild' : null
}

export function shouldGuideToRouting(
  savedProviders: readonly ModelProviderConfig[],
  savedBindings: ModelBindingsConfig | null | undefined,
): boolean {
  if (!savedBindings) return false
  if (!savedProviders.some((p) => p.enabled)) return false
  return (
    !savedBindings.embedding.modelRef &&
    !savedBindings.organize.modelRef &&
    (savedBindings.fast.mode !== 'custom' || !savedBindings.fast.modelRef)
  )
}

export function computeDefaultExpandedProviderIds(
  providers: readonly { id: string }[],
): Set<string> {
  return providers.length > 0 ? new Set([providers[0]!.id]) : new Set()
}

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

export function findInvalidProviderIds(
  drafts: readonly ProviderDraft[],
  savedBindings: ModelBindingsConfig | null | undefined,
): Set<string> {
  const invalid = new Set<string>()
  const parsed = UpdateModelsSettingsRequest.safeParse({ providers: buildProvidersPayload(drafts) })
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const [, pIdx] = issue.path
      if (typeof pIdx === 'number' && drafts[pIdx]) {
        invalid.add(drafts[pIdx].id)
      }
    }
    const idCounts = countBy(drafts, (p) => p.id)
    for (const p of drafts) {
      if ((idCounts.get(p.id) ?? 0) > 1) invalid.add(p.id)
    }
  }
  for (const p of drafts) {
    for (const m of p.models) {
      const slots = findBoundSlots(savedBindings, p.id, m.id)
      if (
        (slots.includes('embedding') && m.kind !== 'embedding') ||
        ((slots.includes('fast') || slots.includes('organize')) && m.kind !== 'chat_llm')
      ) {
        invalid.add(p.id)
      }
    }
  }
  return invalid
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
import { computed, nextTick, ref, watch } from 'vue'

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
const expandedProviderIds = ref<Set<string>>(new Set())
const revealedApiKeyIds = ref<Set<string>>(new Set())
const hasInitializedExpand = ref(false)
const providerSectionRefs = new Map<string, HTMLElement>()
const providerNameInputRefs = new Map<string, HTMLInputElement>()

function setProviderSectionRef(id: string, el: unknown) {
  if (el instanceof HTMLElement) providerSectionRefs.set(id, el)
  else providerSectionRefs.delete(id)
}

function setProviderNameInputRef(id: string, el: unknown) {
  const input =
    el instanceof HTMLInputElement
      ? el
      : ((el as { inputRef?: HTMLInputElement | null } | null)?.inputRef ?? null)
  if (input instanceof HTMLInputElement) providerNameInputRefs.set(id, input)
  else providerNameInputRefs.delete(id)
}

const { settingsQuery, saving, toast, bindDirty, commit, discard } = useModelsSettingsSync({
  dirtyModel,
  sync(data) {
    draftProviders.value = data.providers.map((p) => ({
      ...p,
      apiKey: '',
      clearKey: false,
      models: p.models.map((m) => ({ ...m, label: m.label ?? '' })),
    }))
    const nextIds = new Set(data.providers.map((p) => p.id))
    if (!hasInitializedExpand.value) {
      expandedProviderIds.value = computeDefaultExpandedProviderIds(data.providers)
      hasInitializedExpand.value = true
    } else {
      const kept = new Set([...expandedProviderIds.value].filter((id) => nextIds.has(id)))
      if (data.providers.length === 1) kept.add(data.providers[0]!.id)
      expandedProviderIds.value = kept
    }
    revealedApiKeyIds.value = new Set()
    blockedDeleteProviderId.value = null
  },
  onReset() {
    probe.clear()
    revealedApiKeyIds.value = new Set()
  },
})

const hasMasterKey = computed(() => settingsQuery.data.value?.hasMasterKey ?? true)
const savedBindings = computed(() => settingsQuery.data.value?.bindings ?? null)
const savedProviders = computed(() => settingsQuery.data.value?.providers ?? [])
const savedProvidersById = computed(() => new Map(savedProviders.value.map((p) => [p.id, p])))

const showRoutingGuide = computed(() =>
  shouldGuideToRouting(savedProviders.value, savedBindings.value),
)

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

const allProvidersExpanded = computed(
  () =>
    draftProviders.value.length > 0 &&
    draftProviders.value.every((p) => expandedProviderIds.value.has(p.id)),
)

function toggleProviderExpanded(id: string) {
  const next = new Set(expandedProviderIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedProviderIds.value = next
}

function toggleAllProvidersExpanded() {
  expandedProviderIds.value = allProvidersExpanded.value
    ? new Set()
    : new Set(draftProviders.value.map((p) => p.id))
}

function toggleRevealApiKey(providerId: string) {
  const next = new Set(revealedApiKeyIds.value)
  if (next.has(providerId)) next.delete(providerId)
  else next.add(providerId)
  revealedApiKeyIds.value = next
}

const invalidProviderIds = computed(() =>
  findInvalidProviderIds(draftProviders.value, savedBindings.value),
)

const embeddingWarningProviderIds = computed(
  () =>
    new Set(
      draftProviders.value
        .filter(
          (p) =>
            detectEmbeddingImpactOnProvider(
              p,
              savedProvidersById.value.get(p.id),
              savedBindings.value,
            ) !== null,
        )
        .map((p) => p.id),
    ),
)

const autoExpandTargetIds = computed(() => {
  const ids = new Set<string>()
  for (const id of invalidProviderIds.value) ids.add(id)
  for (const id of embeddingWarningProviderIds.value) ids.add(id)
  return ids
})

watch(
  autoExpandTargetIds,
  (next, prev) => {
    const toOpen: string[] = []
    for (const id of next) {
      if (!prev?.has(id) && !expandedProviderIds.value.has(id)) toOpen.push(id)
    }
    if (toOpen.length > 0) {
      const updated = new Set(expandedProviderIds.value)
      for (const id of toOpen) updated.add(id)
      expandedProviderIds.value = updated
    }
  },
  { immediate: true },
)

const providerViews = computed(() =>
  draftProviders.value.map((provider, pIdx) => {
    const savedProvider = savedProvidersById.value.get(provider.id) ?? null
    const isDraft = savedProvider === null
    const boundSlots = findBoundSlotsForProvider(savedBindings.value, provider.id)
    const affected = !provider.enabled
      ? findAffectedSlotsOnDisable(savedBindings.value, provider.id)
      : []
    const embeddingImpact = detectEmbeddingImpactOnProvider(
      provider,
      savedProvider,
      savedBindings.value,
    )
    const alerts: { text: string; linkRouting: boolean }[] = []
    if (blockedDeleteProviderId.value === provider.id && boundSlots.length > 0) {
      alerts.push({
        text: `该渠道下模型正被「${formatSlotNames(boundSlots)}」选用，须先解除绑定再删除。`,
        linkRouting: true,
      })
    }
    if (embeddingImpact === 'disable') {
      const otherAffected = affected.filter((slot) => slot !== 'embedding')
      alerts.push({
        text:
          otherAffected.length > 0
            ? `停用该渠道后，保存会立即取消向量补齐并清空全库现有向量索引（仅保留全文检索），同时「${formatSlotNames(otherAffected)}」功能将暂停生效。`
            : '停用该渠道后，保存会立即取消向量补齐并清空全库现有向量索引（仅保留全文检索）。',
        linkRouting: false,
      })
    } else if (embeddingImpact === 'rebuild') {
      alerts.push({
        text: '修改嵌入渠道接口地址或已绑定嵌入模型名称后，保存会清空旧向量索引并按新配置后台重算。',
        linkRouting: false,
      })
    } else if (affected.length > 0) {
      alerts.push({
        text: savedProvider?.enabled
          ? `停用该渠道后，正选用的「${formatSlotNames(affected)}」功能将暂停生效。`
          : `该渠道已停用，正选用的「${formatSlotNames(affected)}」功能当前暂停生效。`,
        linkRouting: false,
      })
    }
    const noKey = !hasMasterKey.value
    const keepKey = !noKey && provider.hasApiKey && !provider.clearKey
    const showApiKey = revealedApiKeyIds.value.has(provider.id) && provider.apiKey.length > 0
    return {
      provider,
      isDraft,
      expanded: expandedProviderIds.value.has(provider.id),
      title: provider.name.trim() || `未命名渠道 ${pIdx + 1}`,
      baseUrlDisplay: normalizeBaseUrl(provider.baseUrl),
      boundSlots,
      boundText: boundSlots.length ? formatSlotNames(boundSlots) : '',
      alerts,
      showApiKey,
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
          boundSlots: modelBound,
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

function hideRevealedKey(providerId: string) {
  if (!revealedApiKeyIds.value.has(providerId)) return
  const next = new Set(revealedApiKeyIds.value)
  next.delete(providerId)
  revealedApiKeyIds.value = next
}

function onApiKeyInput(provider: ProviderDraft) {
  provider.clearKey = false
  if (!provider.apiKey) hideRevealedKey(provider.id)
  probe.clear(`${provider.id}:`)
}

function onClearKeyToggle(provider: ProviderDraft, val: boolean | 'indeterminate') {
  provider.clearKey = val === true
  if (provider.clearKey) {
    provider.apiKey = ''
    hideRevealedKey(provider.id)
  }
  probe.clear(`${provider.id}:`)
}

function addProvider() {
  if (draftProviders.value.length >= 32)
    return toast.add({ title: '最多配置 32 个渠道', color: 'warning' })
  const newId = generateModelSlugId('p', new Set(draftProviders.value.map((p) => p.id)))
  draftProviders.value.push({
    id: newId,
    name: '',
    baseUrl: '',
    apiKey: '',
    clearKey: false,
    hasApiKey: false,
    enabled: true,
    models: [makeEmptyModel(new Set())],
  })
  const nextExpanded = new Set(expandedProviderIds.value)
  nextExpanded.add(newId)
  expandedProviderIds.value = nextExpanded
  void nextTick(() => {
    const sectionEl = providerSectionRefs.get(newId)
    sectionEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    const input =
      providerNameInputRefs.get(newId) ??
      sectionEl?.querySelector<HTMLInputElement>(
        'input[data-provider-name], [data-provider-name] input',
      ) ??
      null
    input?.focus({ preventScroll: true })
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

function removeProviderFromDraft(targetId: string) {
  draftProviders.value = draftProviders.value.filter((p) => p.id !== targetId)
  probe.clear(`${targetId}:`)
  const nextExpanded = new Set(expandedProviderIds.value)
  nextExpanded.delete(targetId)
  if (draftProviders.value.length === 1) nextExpanded.add(draftProviders.value[0]!.id)
  expandedProviderIds.value = nextExpanded
  hideRevealedKey(targetId)
}

function requestRemoveProvider(provider: ProviderDraft) {
  const bound = findBoundSlotsForProvider(savedBindings.value, provider.id)
  if (bound.length > 0)
    return warnBoundDelete(provider.id, '渠道', provider.name.trim() || '未命名渠道', bound)
  blockedDeleteProviderId.value = null
  if (!savedProvidersById.value.has(provider.id)) {
    removeProviderFromDraft(provider.id)
    return
  }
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
  removeProviderFromDraft(targetId)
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
  if (saving.value || !dirtyChanges.value.length) return
  if (validationProblem.value) {
    if (invalidProviderIds.value.size > 0) {
      const nextExpanded = new Set(expandedProviderIds.value)
      for (const id of invalidProviderIds.value) nextExpanded.add(id)
      expandedProviderIds.value = nextExpanded
    }
    return
  }
  await commit({ providers: buildProvidersPayload(draftProviders.value) }, '模型库已保存')
}
</script>

<template>
  <ModelSettingsShell
    title="模型库"
    canvas-max="1060px"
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
        v-if="stats.total > 1"
        type="button"
        size="sm"
        color="neutral"
        variant="outline"
        :icon="allProvidersExpanded ? icons.foldVertical : icons.unfoldVertical"
        :label="allProvidersExpanded ? '全部折叠' : '全部展开'"
        class="shrink-0 whitespace-nowrap"
        @click="toggleAllProvidersExpanded"
      />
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
      <NoteLine v-if="showRoutingGuide" tone="neutral" flush>
        已保存可用模型渠道，但各功能槽位尚未绑定模型；前往功能选用分配后即可生效。
        <template #actions>
          <UButton
            size="xs"
            color="primary"
            variant="outline"
            :icon="icons.sliders"
            :to="settingsRoute('routing')"
            label="前往功能选用"
          />
        </template>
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
        :ref="(el) => setProviderSectionRef(pv.provider.id, el)"
        class="min-w-0 border bg-default"
        :class="pv.provider.enabled ? 'border-accented' : 'border-default'"
        :aria-label="pv.title"
      >
        <div
          class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 bg-muted px-3.5 py-2.5"
          :class="{ 'border-b border-default': pv.expanded || pv.alerts.length > 0 }"
        >
          <button
            type="button"
            class="provider-head-toggle flex min-w-0 flex-[1_1_16rem] flex-wrap items-center gap-x-2 gap-y-1 text-left"
            :aria-expanded="pv.expanded"
            :aria-controls="`provider-body-${pv.provider.id}`"
            @click="toggleProviderExpanded(pv.provider.id)"
          >
            <UIcon
              :name="pv.expanded ? icons.chevronDown : icons.chevronRight"
              class="inline-block size-4 flex-none text-muted"
              aria-hidden="true"
            />
            <UIcon
              :name="icons.plug"
              class="inline-block size-[15px] flex-none"
              :class="pv.provider.enabled ? 'text-toned' : 'text-dimmed'"
              aria-hidden="true"
            />
            <span
              class="m-0 text-sm/snug font-semibold wrap-anywhere"
              :class="pv.provider.enabled ? 'text-highlighted' : 'text-muted'"
            >
              {{ pv.title }}
            </span>
            <span
              v-if="pv.isDraft"
              class="border border-accented bg-default px-1.5 py-px text-xs/snug whitespace-nowrap text-toned"
              >草稿</span
            >
            <code
              v-if="pv.baseUrlDisplay"
              class="provider-head-url font-mono text-xs/snug text-muted"
              :title="pv.baseUrlDisplay"
              >{{ pv.baseUrlDisplay }}</code
            >
            <span class="text-xs whitespace-nowrap text-muted tabular-nums"
              >{{ pv.models.length }} 个模型</span
            >
            <span
              v-for="slot in pv.boundSlots"
              :key="slot"
              class="border border-rule bg-default px-1.5 py-px text-xs/snug whitespace-nowrap text-highlighted"
              >{{ MODEL_SLOT_LABELS[slot] }}</span
            >
          </button>
          <div class="flex flex-none flex-wrap items-center gap-2.5">
            <USwitch
              v-model="pv.provider.enabled"
              :label="pv.provider.enabled ? '已启用' : '已停用'"
            />
            <span
              v-if="pv.boundSlots.length > 0"
              class="inline-flex items-center gap-1 border border-default bg-default px-1.5 py-0.5 text-xs whitespace-nowrap text-muted"
              :title="`正被「${pv.boundText}」选用，前往功能选用解除绑定后可删除`"
            >
              <UIcon
                :name="icons.lock"
                class="inline-block size-3.5 flex-none"
                aria-hidden="true"
              />
              <span>槽位占用中</span>
            </span>
            <UButton
              v-else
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

        <div
          v-if="pv.alerts.length > 0"
          class="flex flex-col gap-1 bg-(--ui-bg-bright) px-3.5 py-1.5"
          :class="{ 'border-b border-default': pv.expanded }"
        >
          <NoteLine v-for="(alert, idx) in pv.alerts" :key="idx" tone="warning" flush>
            {{ alert.text }}
            <template v-if="alert.linkRouting" #actions>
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

        <div v-if="pv.expanded" :id="`provider-body-${pv.provider.id}`">
          <div class="provider-fields-grid p-3.5">
            <UFormField label="渠道名称">
              <UInput
                :ref="(el) => setProviderNameInputRef(pv.provider.id, el)"
                v-model="pv.provider.name"
                data-provider-name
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
            <UFormField label="API Key" class="provider-field-full">
              <template #hint>
                <span class="text-xs" :class="pv.keyHintClass">{{ pv.keyHint }}</span>
              </template>
              <div class="flex flex-wrap items-center gap-x-2.5 gap-y-2">
                <UInput
                  v-model="pv.provider.apiKey"
                  :type="pv.showApiKey ? 'text' : 'password'"
                  :disabled="!hasMasterKey"
                  :placeholder="pv.keyPlaceholder"
                  class="min-w-[min(100%,15rem)] flex-1 font-mono"
                  autocomplete="off"
                  @update:model-value="onApiKeyInput(pv.provider)"
                />
                <UButton
                  type="button"
                  size="sm"
                  color="neutral"
                  variant="outline"
                  :icon="pv.showApiKey ? icons.hide : icons.reveal"
                  :disabled="!hasMasterKey || !pv.provider.apiKey"
                  :label="pv.showApiKey ? '隐藏' : '显示'"
                  :aria-label="pv.showApiKey ? '隐藏当前输入的 API Key' : '显示当前输入的 API Key'"
                  :aria-pressed="pv.showApiKey"
                  class="shrink-0 whitespace-nowrap"
                  @click="toggleRevealApiKey(pv.provider.id)"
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
              <div class="model-table-head" aria-hidden="true">
                <span>模型名称</span>
                <span>类型</span>
                <span>展示别名</span>
                <span>功能占用</span>
                <span class="model-head-actions">操作</span>
              </div>
              <div
                v-for="mv in pv.models"
                :key="mv.model.id"
                class="flex flex-col gap-1.5 border-t border-default py-2.5 last:pb-0.5"
              >
                <div class="model-row-main">
                  <div class="model-cell">
                    <span class="model-field-label">模型名称</span>
                    <UInput
                      v-model="mv.model.model"
                      size="sm"
                      aria-label="模型名称"
                      :placeholder="
                        mv.model.kind === 'embedding' ? 'text-embedding-3-small' : 'gpt-4o-mini'
                      "
                      class="w-full font-mono"
                      @update:model-value="probe.clear(`${pv.provider.id}:${mv.model.id}`)"
                    />
                  </div>
                  <div class="model-cell">
                    <span class="model-field-label">类型</span>
                    <USelect
                      v-model="mv.model.kind"
                      :items="MODEL_KIND_ITEMS"
                      value-key="value"
                      size="sm"
                      :disabled="mv.boundSlots.length > 0"
                      aria-label="模型类型"
                      class="w-full"
                      @update:model-value="probe.clear(`${pv.provider.id}:${mv.model.id}`)"
                    />
                  </div>
                  <div class="model-cell model-cell-alias">
                    <span class="model-field-label">展示别名（可选）</span>
                    <UInput
                      v-model="mv.model.label"
                      size="sm"
                      aria-label="展示别名"
                      placeholder="例如：轻量快速"
                      class="w-full"
                    />
                  </div>
                  <div
                    class="model-cell model-cell-usage"
                    :class="{ 'is-empty': mv.boundSlots.length === 0 }"
                  >
                    <span class="model-field-label">功能占用</span>
                    <div
                      v-if="mv.boundSlots.length > 0"
                      class="model-usage-list"
                      title="解除绑定后可更改类型或删除"
                    >
                      <span
                        v-for="slot in mv.boundSlots"
                        :key="slot"
                        class="border border-accented bg-muted px-1.5 py-px text-xs/snug whitespace-nowrap text-toned"
                        >{{ MODEL_SLOT_LABELS[slot] }}</span
                      >
                    </div>
                    <span v-else class="text-xs text-dimmed">未占用</span>
                  </div>
                  <div class="model-row-actions">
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
                    <span
                      v-if="mv.boundSlots.length > 0"
                      class="inline-flex items-center gap-1 border border-default bg-muted px-2 py-1 text-xs whitespace-nowrap text-muted"
                      :title="`正被「${mv.boundText}」选用，解除绑定后可更改类型或删除`"
                    >
                      <UIcon
                        :name="icons.lock"
                        class="inline-block size-3.5 flex-none"
                        aria-hidden="true"
                      />
                      <span>已绑定</span>
                    </span>
                    <UButton
                      v-else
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
.provider-head-toggle {
  cursor: pointer;
  padding: 2px 0;
}
.provider-head-url {
  max-width: min(100%, 24rem);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.provider-fields-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 14px;
}
.provider-field-full {
  grid-column: 1 / -1;
}
.model-table-head {
  display: none;
}
.model-row-main {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 7rem;
  gap: 8px;
  align-items: end;
}
.model-cell {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}
.model-field-label {
  font-size: 12px;
  line-height: 1.4;
  color: var(--ui-text-muted);
}
.model-cell-alias,
.model-cell-usage,
.model-row-actions {
  grid-column: 1 / -1;
}
.model-cell-usage.is-empty {
  display: none;
}
.model-usage-list {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.model-row-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
@container settings-canvas (min-width: 760px) {
  .model-table-head {
    display: grid;
    grid-template-columns: minmax(0, 1.6fr) 6.25rem minmax(0, 1fr) minmax(6.5rem, 0.85fr) 11rem;
    gap: 8px;
    align-items: center;
    padding: 4px 0 6px;
    border-top: 1px solid var(--ui-border);
    font-size: 12px;
    font-weight: 500;
    line-height: 1.4;
    color: var(--ui-text-muted);
  }
  .model-head-actions {
    text-align: right;
  }
  .model-row-main {
    grid-template-columns: minmax(0, 1.6fr) 6.25rem minmax(0, 1fr) minmax(6.5rem, 0.85fr) 11rem;
    align-items: center;
  }
  .model-field-label {
    display: none;
  }
  .model-cell-alias,
  .model-cell-usage,
  .model-row-actions {
    grid-column: auto;
  }
  .model-cell-usage.is-empty {
    display: flex;
  }
  .model-row-actions {
    flex-wrap: nowrap;
    justify-content: flex-end;
  }
}
@container settings-canvas (max-width: 540px) {
  .provider-fields-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
@container settings-canvas (max-width: 459.98px) {
  .model-row-main {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (pointer: coarse) {
  .provider-head-toggle {
    min-height: 36px;
  }
}
</style>
