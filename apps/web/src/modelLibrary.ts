import {
  localizeContractMessage,
  UpdateModelsSettingsRequest,
  UPSTREAM_API_KEY_LABEL,
  type ModelBindingsConfig,
  type ModelKind,
  type ModelProviderConfig,
  type ModelProviderInput,
  type ModelRef,
  type ModelSlot,
  type ProviderModelItem,
} from '@kioku/contracts'

import type { SaveBarChange } from './components/ui/SaveBar.vue'
import { activeLocale, t, type WebMessageKey } from './i18n'

type LibSuffix<K> = K extends `settings.models.library.${infer S}` ? S : never
type Bindings = ModelBindingsConfig | null | undefined
const tl = (key: LibSuffix<WebMessageKey>, params?: Record<string, string | number>) =>
  t(`settings.models.library.${key}`, params)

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
  bindings: Bindings,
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

export function shouldShowLibraryQuickSetup(
  loaded: boolean,
  savedCount: number,
  draftCount: number,
): boolean {
  return loaded && savedCount === 0 && draftCount === 0
}

export function resolveProviderKeyUi(
  provider: Pick<ProviderDraft, 'hasApiKey' | 'clearKey'>,
  hasMasterKey: boolean,
): { keyHint: string; keyHintClass: string; keyPlaceholder: string } {
  const apiKeyParam = { apiKey: UPSTREAM_API_KEY_LABEL }
  const noKey = !hasMasterKey
  const keepKey = !noKey && provider.hasApiKey && !provider.clearKey
  return {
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
      ? tl('keyPlaceholderNoMaster', apiKeyParam)
      : keepKey
        ? tl('keyPlaceholderKeep', apiKeyParam)
        : 'sk-...',
  }
}

export function buildProviderAlerts(options: {
  provider: ProviderDraft
  savedProvider: ModelProviderConfig | null
  savedBindings: Bindings
  blockedDeleteProviderId: string | null
}): { text: string; linkRouting: boolean }[] {
  const { provider, savedProvider, savedBindings, blockedDeleteProviderId } = options
  const boundSlots = findBoundSlotsForProvider(savedBindings, provider.id)
  const affected = !provider.enabled ? findAffectedSlotsOnDisable(savedBindings, provider.id) : []
  const impact = detectEmbeddingImpactOnProvider(provider, savedProvider, savedBindings)
  const alerts: { text: string; linkRouting: boolean }[] = []
  const pushAlert = (text: string, linkRouting = false) => alerts.push({ text, linkRouting })
  if (blockedDeleteProviderId === provider.id && boundSlots.length > 0)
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
  return alerts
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

function boundKindMismatch(
  savedBindings: Bindings,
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
  savedBindings: Bindings,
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
  savedBindings: Bindings,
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
      add(fl(UPSTREAM_API_KEY_LABEL), tl('savedState'), tl('clearAction'))
    else if (draft.apiKey.trim())
      add(
        fl(UPSTREAM_API_KEY_LABEL),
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
