<script lang="ts">
import {
  localizeContractMessage,
  UpdateModelsSettingsRequest,
  type ModelBindingsConfig,
  type ModelKind,
  type ModelProviderConfig,
  type ModelProviderInput,
  type ModelRef,
  type ModelSlot,
  type ProviderModelItem,
} from '@kioku/contracts'

import { activeLocale, t, type WebMessageKey } from '../i18n'
import type { SaveBarChange } from './ui/SaveBar.vue'

type LibSuffix<K> = K extends `settings.models.library.${infer S}` ? S : never
type Bindings = ModelBindingsConfig | null | undefined
const tl = (key: LibSuffix<WebMessageKey>, params?: Record<string, string | number>) =>
  t(`settings.models.library.${key}`, params)
const UPSTREAM_API_KEY = 'API Key'
const API_KEY_PARAM = { apiKey: UPSTREAM_API_KEY }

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

const SLOT_KEYS: Record<ModelSlot, WebMessageKey> = {
  embedding: 'settings.models.slot.embedding',
  fast: 'settings.models.slot.fast',
  organize: 'settings.models.slot.organize',
}
export const MODEL_SLOT_LABELS: Record<ModelSlot, string> = new Proxy(SLOT_KEYS, {
  get: (o, k) => (typeof k === 'string' && k in o ? t(o[k as ModelSlot]) : Reflect.get(o, k)),
})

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

export const findBoundSlotsForModel = (b: Bindings, pid: string, mid: string) =>
  findBoundSlots(b, pid, mid)
export const findBoundSlotsForProvider = (b: Bindings, pid: string) => findBoundSlots(b, pid)
export const findAffectedSlotsOnDisable = (b: Bindings, pid: string) =>
  findBoundSlots(b, pid, undefined, true)
export const formatSlotNames = (slots: readonly ModelSlot[]) =>
  slots.map((slot) => MODEL_SLOT_LABELS[slot]).join(t('settings.models.listSeparator'))

export type EmbeddingProviderImpact = 'disable' | 'rebuild' | null

export function detectEmbeddingImpactOnProvider(
  providerDraft: ProviderDraft,
  savedProvider: ModelProviderConfig | null | undefined,
  savedBindings: Bindings,
): EmbeddingProviderImpact {
  const embedRef = savedBindings?.embedding.modelRef
  if (!embedRef || embedRef.providerId !== providerDraft.id || !savedProvider?.enabled) return null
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
  savedBindings: Bindings,
): boolean {
  if (!savedBindings || !savedProviders.some((p) => p.enabled)) return false
  return (
    !savedBindings.embedding.modelRef &&
    !savedBindings.organize.modelRef &&
    (savedBindings.fast.mode !== 'custom' || !savedBindings.fast.modelRef)
  )
}

export const computeDefaultExpandedProviderIds = (providers: readonly { id: string }[]) =>
  providers.length > 0 ? new Set([providers[0]!.id]) : new Set<string>()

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

function boundKindMismatch(
  savedBindings: ModelBindingsConfig | null | undefined,
  providerId: string,
  model: ProviderModelDraft,
): 'embedding' | 'chat_llm' | null {
  const slots = findBoundSlots(savedBindings, providerId, model.id)
  if (slots.includes('embedding') && model.kind !== 'embedding') return 'embedding'
  if ((slots.includes('fast') || slots.includes('organize')) && model.kind !== 'chat_llm')
    return 'chat_llm'
  return null
}

export function findInvalidProviderIds(
  drafts: readonly ProviderDraft[],
  savedBindings: ModelBindingsConfig | null | undefined,
): Set<string> {
  const invalid = new Set<string>()
  const parsed = UpdateModelsSettingsRequest.safeParse({ providers: buildProvidersPayload(drafts) })
  if (!parsed.success) {
    for (const { path } of parsed.error.issues) {
      if (typeof path[1] === 'number' && drafts[path[1]]) invalid.add(drafts[path[1]]!.id)
    }
    const idCounts = countBy(drafts, (p) => p.id)
    for (const p of drafts) if ((idCounts.get(p.id) ?? 0) > 1) invalid.add(p.id)
  }
  for (const p of drafts) {
    if (p.models.some((m) => boundKindMismatch(savedBindings, p.id, m) !== null)) invalid.add(p.id)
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
    if (!issue) return tl('invalidConfig')
    const message = localizeContractMessage(issue.message, activeLocale.value)
    const [, pIdx, field, mIdx] = issue.path
    if (typeof pIdx === 'number') {
      const name = drafts[pIdx]?.name.trim()
      const prefix = name
        ? tl('providerNamedPrefix', { name })
        : tl('providerIndexedPrefix', { index: pIdx + 1 })
      return field === 'models' && typeof mIdx === 'number'
        ? tl('providerModelIssue', { prefix, index: mIdx + 1, message })
        : tl('providerIssue', { prefix, message })
    }
    return message
  }
  for (const p of drafts) {
    for (const m of p.models) {
      const mismatch = boundKindMismatch(savedBindings, p.id, m)
      if (mismatch === 'embedding') return tl('boundEmbeddingKindError', { model: m.model.trim() })
      if (mismatch === 'chat_llm') return tl('boundChatKindError', { model: m.model.trim() })
    }
  }
  return null
}

const describeModel = (item: { model: string; kind: ModelKind; label?: string }) => {
  const id = item.model.trim() || tl('unsetModelId')
  const display = item.label?.trim() ? tl('modelWithAlias', { label: item.label.trim(), id }) : id
  const kind =
    item.kind === 'embedding' ? t('settings.models.kind.embedding') : t('settings.models.kind.chat')
  return `${display} [${kind}]`
}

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
      const suffix = tl('itemIndex', { index: i + 1 })
      return alias && aliasCounts.get(`${m.model}\0${alias}`) === 1
        ? [m.id, `${m.model} · ${alias}`]
        : [m.id, `${m.model} · ${alias ? `${alias} · ` : ''}${suffix}`]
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
  const diff = (label: string, before: string, after: string) => {
    if (before !== after) add(label, before || tl('unset'), after || tl('cleared'))
  }
  const savedById = new Map(savedList.map((p) => [p.id, p]))
  const draftById = new Map(drafts.map((p) => [p.id, p]))
  const removedText = tl('removed')
  const countText = (count: number) => tl('modelCount', { count })

  for (const s of savedList) {
    if (!draftById.has(s.id))
      add(
        tl('changeDeleteProvider', { name: s.name || s.id }),
        countText(s.models.length),
        removedText,
      )
  }

  const nameCounts = countBy(drafts, (d) => d.name.trim() || savedById.get(d.id)?.name || '')
  drafts.forEach((draft, i) => {
    const saved = savedById.get(draft.id)
    const rawName = draft.name.trim() || saved?.name || ''
    const pName = rawName
      ? (nameCounts.get(rawName) ?? 0) > 1
        ? tl('indexedName', { name: rawName, index: i + 1 })
        : rawName
      : tl('newProviderIndexed', { index: i + 1 })
    if (!saved)
      return add(tl('changeAddProvider', { name: pName }), '—', countText(draft.models.length))

    const fl = (field: string) => tl('changeField', { provider: pName, field })
    diff(fl(tl('changeName')), saved.name, draft.name.trim())
    diff(fl(tl('changeBaseUrl')), normalizeBaseUrl(saved.baseUrl), normalizeBaseUrl(draft.baseUrl))
    const on = tl('enabled')
    const off = tl('disabled')
    diff(fl(tl('changeEnabled')), saved.enabled ? on : off, draft.enabled ? on : off)
    if (draft.clearKey && saved.hasApiKey)
      add(fl(UPSTREAM_API_KEY), tl('savedState'), tl('clearAction'))
    else if (draft.apiKey.trim())
      add(
        fl(UPSTREAM_API_KEY),
        saved.hasApiKey ? tl('savedState') : tl('unset'),
        tl('updateKeyAction'),
      )

    const savedModels = new Map(saved.models.map((m) => [m.id, m]))
    const draftModels = new Map(draft.models.map((m) => [m.id, m]))
    const savedTags = buildSavedModelTags(saved.models)
    for (const sm of saved.models) {
      if (!draftModels.has(sm.id)) {
        const tag = savedTags.get(sm.id) ?? sm.model
        add(tl('changeRemoveModel', { provider: pName, tag }), describeModel(sm), removedText)
      }
    }
    draft.models.forEach((dm, j) => {
      const sm = savedModels.get(dm.id)
      if (!sm)
        add(
          tl('changeAddModel', { provider: pName, index: j + 1 }),
          t('common.none'),
          describeModel(dm),
        )
      else if (
        dm.model.trim() !== sm.model ||
        dm.kind !== sm.kind ||
        dm.label.trim() !== (sm.label ?? '').trim()
      ) {
        const tag = savedTags.get(sm.id) ?? sm.model
        add(tl('changeEditModel', { provider: pName, tag }), describeModel(sm), describeModel(dm))
      }
    })
  })

  const used = new Map<string, number>()
  return changes.map((item) => {
    const n = used.get(item.label) ?? 0
    used.set(item.label, n + 1)
    return n === 0
      ? item
      : { ...item, label: tl('indexedName', { name: item.label, index: n + 1 }) }
  })
}
</script>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'

import { icons } from '../icons'
import { scrollIntoViewRespectingMotion } from '../motion'
import { settingsRoute } from '../routes'
import ConsequenceModal from './ConsequenceModal.vue'
import SettingsPaneShell, {
  formatProbeMessage,
  useModelProbe,
  useModelsSettingsSync,
} from './SettingsPaneShell.vue'
import EmptyState from './ui/EmptyState.vue'
import NoteLine from './ui/NoteLine.vue'

const BASE_URL_PLACEHOLDER = 'https://api.example.com/v1'
const modelKindItems = computed<{ value: ModelKind; label: string }[]>(() => [
  { value: 'chat_llm', label: t('settings.models.kind.chat') },
  { value: 'embedding', label: t('settings.models.kind.embedding') },
])
const modelPlaceholders = computed<Record<ModelKind, { id: string; label: string }>>(() => ({
  chat_llm: { id: tl('chatModelIdPlaceholder'), label: tl('chatModelLabelPlaceholder') },
  embedding: { id: tl('embeddingModelIdPlaceholder'), label: tl('embeddingModelLabelPlaceholder') },
}))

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
  text: tl('statusPill', { enabled: stats.value.enabled, total: stats.value.total }),
  ok: stats.value.enabled > 0,
}))
const modelSummaryText = computed(() =>
  tl('modelSummary', {
    total: stats.value.totalModels,
    chat: stats.value.chat,
    embedding: stats.value.embedding,
  }),
)
const allProvidersExpanded = computed(
  () =>
    draftProviders.value.length > 0 &&
    draftProviders.value.every((p) => expandedProviderIds.value.has(p.id)),
)

function updateSet(setRef: { value: Set<string> }, id: string, mode: 'toggle' | 'add' | 'delete') {
  const has = setRef.value.has(id)
  if ((mode === 'add' && has) || (mode === 'delete' && !has)) return
  const next = new Set(setRef.value)
  if (mode === 'delete' || (mode === 'toggle' && has)) next.delete(id)
  else next.add(id)
  setRef.value = next
}
const toggleProviderExpanded = (id: string) => updateSet(expandedProviderIds, id, 'toggle')
const toggleRevealApiKey = (id: string) => updateSet(revealedApiKeyIds, id, 'toggle')
const hideRevealedKey = (id: string) => updateSet(revealedApiKeyIds, id, 'delete')
function toggleAllProvidersExpanded() {
  expandedProviderIds.value = allProvidersExpanded.value
    ? new Set()
    : new Set(draftProviders.value.map((p) => p.id))
}

const invalidProviderIds = computed(() =>
  findInvalidProviderIds(draftProviders.value, savedBindings.value),
)
const autoExpandTargetIds = computed(() => {
  const ids = new Set(invalidProviderIds.value)
  for (const p of draftProviders.value) {
    if (detectEmbeddingImpactOnProvider(p, savedProvidersById.value.get(p.id), savedBindings.value))
      ids.add(p.id)
  }
  return ids
})

watch(
  autoExpandTargetIds,
  (next, prev) => {
    const toOpen = [...next].filter((id) => !prev?.has(id) && !expandedProviderIds.value.has(id))
    if (toOpen.length > 0)
      expandedProviderIds.value = new Set([...expandedProviderIds.value, ...toOpen])
  },
  { immediate: true },
)

const providerViews = computed(() =>
  draftProviders.value.map((provider, pIdx) => {
    const savedProvider = savedProvidersById.value.get(provider.id) ?? null
    const boundSlots = findBoundSlotsForProvider(savedBindings.value, provider.id)
    const affected = !provider.enabled
      ? findAffectedSlotsOnDisable(savedBindings.value, provider.id)
      : []
    const impact = detectEmbeddingImpactOnProvider(provider, savedProvider, savedBindings.value)
    const alerts: { text: string; linkRouting: boolean }[] = []
    const pushAlert = (text: string, linkRouting = false) => alerts.push({ text, linkRouting })
    if (blockedDeleteProviderId.value === provider.id && boundSlots.length > 0)
      pushAlert(tl('alertBoundDelete', { slots: formatSlotNames(boundSlots) }), true)
    if (impact === 'disable') {
      const other = affected.filter((slot) => slot !== 'embedding')
      pushAlert(
        other.length > 0
          ? tl('alertEmbeddingDisableWithOthers', { slots: formatSlotNames(other) })
          : tl('alertEmbeddingDisable'),
      )
    } else if (impact === 'rebuild') {
      pushAlert(tl('alertEmbeddingRebuild'))
    } else if (affected.length > 0) {
      pushAlert(
        tl(savedProvider?.enabled ? 'alertDisableAffected' : 'alertDisabledAffected', {
          slots: formatSlotNames(affected),
        }),
      )
    }
    const noKey = !hasMasterKey.value
    const keepKey = !noKey && provider.hasApiKey && !provider.clearKey
    const showApiKey = revealedApiKeyIds.value.has(provider.id) && provider.apiKey.length > 0
    return {
      provider,
      isDraft: savedProvider === null,
      expanded: expandedProviderIds.value.has(provider.id),
      title: provider.name.trim() || tl('unnamedProviderIndexed', { index: pIdx + 1 }),
      baseUrlDisplay: normalizeBaseUrl(provider.baseUrl),
      boundSlots,
      boundText: boundSlots.length ? formatSlotNames(boundSlots) : '',
      alerts,
      showApiKey,
      keyHint: tl(
        noKey
          ? 'keyHintNoMaster'
          : provider.clearKey
            ? 'keyHintClear'
            : keepKey
              ? 'keyHintKeep'
              : 'keyHintUnset',
      ),
      keyHintClass:
        noKey || provider.clearKey
          ? 'text-warning'
          : provider.hasApiKey
            ? 'text-success'
            : 'text-muted',
      keyPlaceholder: noKey
        ? tl('keyPlaceholderNoMaster', API_KEY_PARAM)
        : keepKey
          ? tl('keyPlaceholderKeep', API_KEY_PARAM)
          : 'sk-...',
      models: provider.models.map((model) => {
        const key = `${provider.id}:${model.id}`
        const boundSlots = findBoundSlotsForModel(savedBindings.value, provider.id, model.id)
        const slots = boundSlots.length ? formatSlotNames(boundSlots) : ''
        return {
          model,
          boundSlots,
          boundTitle: slots ? tl('modelInUseTooltip', { slots }) : undefined,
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
    return toast.add({ title: tl('maxProvidersError'), color: 'warning' })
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
  updateSet(expandedProviderIds, newId, 'add')
  void nextTick(() => {
    const sectionEl = providerSectionRefs.get(newId)
    scrollIntoViewRespectingMotion(sectionEl, { block: 'nearest' })
    const sel = 'input[data-provider-name], [data-provider-name] input'
    ;(providerNameInputRefs.get(newId) ?? sectionEl?.querySelector<HTMLInputElement>(sel))?.focus({
      preventScroll: true,
    })
  })
}

function addModelRow(provider: ProviderDraft) {
  if (provider.models.length >= 64)
    return toast.add({ title: tl('maxModelsError'), color: 'warning' })
  provider.models.push(makeEmptyModel(new Set(provider.models.map((m) => m.id))))
}

function warnBoundDelete(
  providerId: string,
  target: 'model' | 'provider',
  name: string,
  bound: ModelSlot[],
) {
  blockedDeleteProviderId.value = providerId
  toast.add({
    title: tl(target === 'model' ? 'cannotDeleteModel' : 'cannotDeleteProvider', {
      name,
      slots: formatSlotNames(bound),
    }),
    color: 'warning',
  })
}

function removeModelRow(provider: ProviderDraft, model: ProviderModelDraft) {
  const bound = findBoundSlotsForModel(savedBindings.value, provider.id, model.id)
  if (bound.length > 0)
    return warnBoundDelete(provider.id, 'model', model.model.trim() || tl('unnamedModel'), bound)
  provider.models = provider.models.filter((item) => item.id !== model.id)
  probe.clear(`${provider.id}:${model.id}`)
}

function removeProviderFromDraft(targetId: string) {
  draftProviders.value = draftProviders.value.filter((p) => p.id !== targetId)
  probe.clear(`${targetId}:`)
  updateSet(expandedProviderIds, targetId, 'delete')
  if (draftProviders.value.length === 1)
    updateSet(expandedProviderIds, draftProviders.value[0]!.id, 'add')
  hideRevealedKey(targetId)
}

function requestRemoveProvider(provider: ProviderDraft) {
  const bound = findBoundSlotsForProvider(savedBindings.value, provider.id)
  if (bound.length > 0)
    return warnBoundDelete(
      provider.id,
      'provider',
      provider.name.trim() || tl('unnamedProvider'),
      bound,
    )
  blockedDeleteProviderId.value = null
  if (!savedProvidersById.value.has(provider.id)) return removeProviderFromDraft(provider.id)
  pendingDeleteProviderId.value = provider.id
}

const pendingDeleteProvider = computed(
  () => draftProviders.value.find((p) => p.id === pendingDeleteProviderId.value) ?? null,
)
const deleteProviderTitle = computed(() =>
  tl('deleteProviderTitle', {
    name: pendingDeleteProvider.value?.name.trim() || tl('unnamedProvider'),
  }),
)
const deleteProviderConsequences = computed<string[]>(() => {
  const target = pendingDeleteProvider.value
  if (!target) return []
  return [
    tl('deleteProviderConsequence', {
      name: target.name.trim() || tl('unnamedProvider'),
      count: target.models.length,
    }),
    target.hasApiKey
      ? tl('deleteProviderConsequenceKey', API_KEY_PARAM)
      : tl('deleteProviderConsequenceApply'),
  ]
})

function confirmRemoveProvider() {
  if (!pendingDeleteProviderId.value) return
  removeProviderFromDraft(pendingDeleteProviderId.value)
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
    if (invalidProviderIds.value.size > 0)
      expandedProviderIds.value = new Set([
        ...expandedProviderIds.value,
        ...invalidProviderIds.value,
      ])
    return
  }
  await commit({ providers: buildProvidersPayload(draftProviders.value) }, tl('saved'))
}
</script>

<template>
  <SettingsPaneShell
    :title="tl('title')"
    canvas-max="1060px"
    has-save-bar
    show-usage-link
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
      <span class="tabular-nums">{{ modelSummaryText }}</span>
    </template>

    <template #actions>
      <UButton
        v-if="stats.total > 1"
        type="button"
        size="sm"
        color="neutral"
        variant="outline"
        :icon="allProvidersExpanded ? icons.foldVertical : icons.unfoldVertical"
        :label="allProvidersExpanded ? tl('collapseAll') : tl('expandAll')"
        class="shrink-0 whitespace-nowrap"
        @click="toggleAllProvidersExpanded"
      />
      <UButton
        size="sm"
        color="neutral"
        variant="outline"
        :icon="icons.sliders"
        :to="settingsRoute('routing')"
        :label="t('settings.models.goRouting')"
        class="shrink-0 whitespace-nowrap"
      />
      <UButton
        type="button"
        size="sm"
        color="primary"
        :icon="icons.add"
        :disabled="stats.total >= 32"
        :label="tl('addProvider')"
        class="shrink-0 whitespace-nowrap"
        @click="addProvider"
      />
    </template>

    <template #before>
      <NoteLine v-if="!hasMasterKey" tone="warning" flush>
        {{ tl('noMasterKeyNotice', API_KEY_PARAM) }}
      </NoteLine>
      <NoteLine v-if="showRoutingGuide" tone="neutral" flush>
        {{ tl('routingGuideNotice') }}
        <template #actions>
          <UButton
            size="xs"
            color="primary"
            variant="outline"
            :icon="icons.sliders"
            :to="settingsRoute('routing')"
            :label="t('settings.models.goRouting')"
          />
        </template>
      </NoteLine>
    </template>

    <EmptyState
      v-if="providerViews.length === 0"
      :title="tl('emptyTitle')"
      :description="tl('emptyDescription')"
      :icon="icons.models"
    >
      <template #actions>
        <UButton
          type="button"
          color="primary"
          :icon="icons.add"
          :label="tl('addProvider')"
          @click="addProvider"
        />
      </template>
    </EmptyState>

    <div v-else class="flex flex-col gap-[18px]">
      <section
        v-for="pv in providerViews"
        :key="pv.provider.id"
        :ref="(el) => setProviderSectionRef(pv.provider.id, el)"
        class="k-card"
        :class="pv.provider.enabled ? 'border-accented' : ''"
        :aria-label="pv.title"
      >
        <div
          class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 bg-muted px-3.5 py-2.5"
          :class="{ 'border-b border-default': pv.expanded || pv.alerts.length > 0 }"
        >
          <button
            type="button"
            class="provider-head-toggle k-touch-36 flex min-w-0 flex-[1_1_16rem] flex-wrap items-center gap-x-2 gap-y-1 text-left"
            :aria-expanded="pv.expanded"
            :aria-controls="`provider-body-${pv.provider.id}`"
            @click="toggleProviderExpanded(pv.provider.id)"
          >
            <UIcon
              :name="pv.expanded ? icons.chevronDown : icons.chevronRight"
              class="k-icon-16 k-icon-muted"
              aria-hidden="true"
            />
            <UIcon
              :name="icons.plug"
              class="k-icon-15"
              :class="pv.provider.enabled ? 'text-toned' : 'text-dimmed'"
              aria-hidden="true"
            />
            <span
              class="m-0 text-sm/snug font-semibold wrap-anywhere"
              :class="pv.provider.enabled ? 'text-highlighted' : 'text-muted'"
            >
              {{ pv.title }}
            </span>
            <span v-if="pv.isDraft" class="k-tag">{{ tl('draftTag') }}</span>
            <code
              v-if="pv.baseUrlDisplay"
              class="k-truncate max-w-[min(100%,24rem)] font-mono text-xs/snug text-muted"
              :title="pv.baseUrlDisplay"
              >{{ pv.baseUrlDisplay }}</code
            >
            <span class="text-xs whitespace-nowrap text-muted tabular-nums">{{
              tl('modelCount', { count: pv.models.length })
            }}</span>
            <span
              v-for="slot in pv.boundSlots"
              :key="slot"
              class="k-tag border-rule text-highlighted"
              >{{ MODEL_SLOT_LABELS[slot] }}</span
            >
          </button>
          <div class="flex flex-none flex-wrap items-center gap-2.5">
            <USwitch
              v-model="pv.provider.enabled"
              :label="pv.provider.enabled ? tl('enabled') : tl('disabled')"
            />
            <span
              v-if="pv.boundSlots.length > 0"
              class="k-tag is-neutral bg-default"
              :title="tl('providerInUseTooltip', { slots: pv.boundText })"
            >
              <UIcon :name="icons.lock" class="k-icon-14" aria-hidden="true" />
              <span>{{ tl('inUse') }}</span>
            </span>
            <UButton
              v-else
              type="button"
              size="xs"
              color="error"
              variant="ghost"
              :icon="icons.remove"
              :label="tl('deleteProvider')"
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
                :label="t('settings.models.goRouting')"
              />
            </template>
          </NoteLine>
        </div>

        <div v-if="pv.expanded" :id="`provider-body-${pv.provider.id}`">
          <div class="provider-fields-grid p-3.5">
            <UFormField :label="tl('fieldProviderName')">
              <UInput
                :ref="(el) => setProviderNameInputRef(pv.provider.id, el)"
                v-model="pv.provider.name"
                data-provider-name
                :placeholder="tl('providerNamePlaceholder')"
                class="w-full"
              />
            </UFormField>
            <UFormField :label="tl('fieldBaseUrl')">
              <UInput
                v-model="pv.provider.baseUrl"
                :placeholder="BASE_URL_PLACEHOLDER"
                class="w-full font-mono"
                @update:model-value="probe.clear(`${pv.provider.id}:`)"
              />
            </UFormField>
            <UFormField :label="UPSTREAM_API_KEY" class="provider-field-full">
              <template #hint>
                <span class="text-xs" :class="pv.keyHintClass">{{ pv.keyHint }}</span>
              </template>
              <div class="k-input-row flex-wrap gap-x-2.5 gap-y-2">
                <UInput
                  v-model="pv.provider.apiKey"
                  :type="pv.showApiKey ? 'text' : 'password'"
                  :disabled="!hasMasterKey"
                  :placeholder="pv.keyPlaceholder"
                  class="min-w-[min(100%,20rem)] flex-1 font-mono"
                  autocomplete="off"
                  @update:model-value="onApiKeyInput(pv.provider)"
                />
                <UButton
                  type="button"
                  color="neutral"
                  variant="outline"
                  :icon="pv.showApiKey ? icons.hide : icons.reveal"
                  :disabled="!hasMasterKey || !pv.provider.apiKey"
                  :label="pv.showApiKey ? tl('hideKey') : tl('showKey')"
                  :aria-label="
                    tl(pv.showApiKey ? 'hideApiKeyAria' : 'showApiKeyAria', API_KEY_PARAM)
                  "
                  :aria-pressed="pv.showApiKey"
                  class="shrink-0 whitespace-nowrap"
                  @click="toggleRevealApiKey(pv.provider.id)"
                />
                <UCheckbox
                  v-if="pv.provider.hasApiKey"
                  :model-value="pv.provider.clearKey"
                  :disabled="!hasMasterKey"
                  :label="tl('clearSavedKey')"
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
                <UIcon :name="icons.models" class="k-icon-14 k-icon-muted" aria-hidden="true" />
                <span>{{ tl('modelListTitle') }}</span>
                <span class="k-count">{{ tl('countParen', { count: pv.models.length }) }}</span>
              </div>
              <UButton
                type="button"
                size="xs"
                color="neutral"
                variant="outline"
                :icon="icons.add"
                :disabled="pv.models.length >= 64"
                :label="tl('addModel')"
                class="shrink-0 whitespace-nowrap"
                @click="addModelRow(pv.provider)"
              />
            </div>

            <p
              v-if="pv.models.length === 0"
              class="m-0 border-t border-default pt-2.5 pb-1 text-[13px] text-muted"
            >
              {{ tl('emptyModelsHint') }}
            </p>

            <div v-else class="flex flex-col">
              <div class="model-table-head" aria-hidden="true">
                <span>{{ tl('colModelId') }}</span>
                <span>{{ tl('colKind') }}</span>
                <span>{{ tl('colDisplayName') }}</span>
                <span>{{ tl('colBoundSlots') }}</span>
                <span class="model-head-actions">{{ tl('colActions') }}</span>
              </div>
              <div
                v-for="mv in pv.models"
                :key="mv.model.id"
                class="flex flex-col gap-1.5 border-t border-default py-2.5 last:pb-0.5"
              >
                <div class="model-row-main">
                  <div class="model-cell">
                    <span class="model-field-label">{{ tl('colModelId') }}</span>
                    <UInput
                      v-model="mv.model.model"
                      size="sm"
                      :aria-label="tl('colModelId')"
                      :placeholder="modelPlaceholders[mv.model.kind].id"
                      class="w-full font-mono"
                      @update:model-value="probe.clear(`${pv.provider.id}:${mv.model.id}`)"
                    />
                  </div>
                  <div class="model-cell">
                    <span class="model-field-label">{{ tl('colKind') }}</span>
                    <USelect
                      v-model="mv.model.kind"
                      :items="modelKindItems"
                      value-key="value"
                      size="sm"
                      :disabled="mv.boundSlots.length > 0"
                      :title="mv.boundTitle"
                      :aria-label="tl('modelKindAria')"
                      class="w-full"
                      @update:model-value="probe.clear(`${pv.provider.id}:${mv.model.id}`)"
                    />
                  </div>
                  <div class="model-cell model-cell-alias">
                    <span class="model-field-label">{{ tl('colDisplayName') }}</span>
                    <UInput
                      v-model="mv.model.label"
                      size="sm"
                      :aria-label="tl('colDisplayName')"
                      :placeholder="modelPlaceholders[mv.model.kind].label"
                      class="w-full"
                    />
                  </div>
                  <div
                    class="model-cell model-cell-usage"
                    :class="{ 'is-empty': mv.boundSlots.length === 0 }"
                  >
                    <span class="model-field-label">{{ tl('colBoundSlots') }}</span>
                    <div
                      v-if="mv.boundSlots.length > 0"
                      class="model-usage-list"
                      :title="tl('modelInUseShortTooltip')"
                    >
                      <span v-for="slot in mv.boundSlots" :key="slot" class="k-tag bg-muted">{{
                        MODEL_SLOT_LABELS[slot]
                      }}</span>
                    </div>
                    <span v-else class="text-xs text-dimmed">{{ tl('unused') }}</span>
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
                      :label="tl('testConnection')"
                      class="shrink-0 whitespace-nowrap"
                      @click="runModelTest(pv.provider, mv.model)"
                    />
                    <span
                      v-if="mv.boundSlots.length > 0"
                      class="k-tag is-neutral min-h-8 bg-muted px-2"
                      :title="mv.boundTitle"
                    >
                      <UIcon :name="icons.lock" class="k-icon-14" aria-hidden="true" />
                      <span>{{ tl('inUse') }}</span>
                    </span>
                    <UButton
                      v-else
                      type="button"
                      size="sm"
                      color="error"
                      variant="ghost"
                      :icon="icons.remove"
                      :label="tl('removeModel')"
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
                    class="k-icon-14 mt-0.5"
                    aria-hidden="true"
                  />
                  <span class="tabular-nums">{{ formatProbeMessage(mv.probe) }}</span>
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      <div class="pt-1">
        <UButton
          type="button"
          size="sm"
          color="neutral"
          variant="outline"
          :icon="icons.add"
          :disabled="stats.total >= 32"
          :label="tl('addProvider')"
          @click="addProvider"
        />
      </div>
    </div>
  </SettingsPaneShell>

  <ConsequenceModal
    :open="pendingDeleteProvider !== null"
    :title="deleteProviderTitle"
    :consequences="deleteProviderConsequences"
    :action="tl('deleteProvider')"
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
</style>
