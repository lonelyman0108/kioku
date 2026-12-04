import {
  localizeContractMessage,
  UpdateModelsSettingsRequest,
  UPSTREAM_API_KEY_LABEL,
  type Me,
  type ModelKind,
  type ModelProviderInput,
  type ModelRef,
  type ModelsSettingsResponse,
  type OrganizeModelSummary,
} from '@kioku/contracts'

import { activeLocale, t } from './i18n'
import { generateModelSlugId, normalizeBaseUrl } from './modelLibrary'

export interface QuickSetupDraft {
  baseUrl: string
  apiKey: string
  chatModel: string
  embeddingModel: string
  separateEmbedding: boolean
  embeddingBaseUrl: string
  embeddingApiKey: string
}

export interface QuickSetupFieldErrors {
  baseUrl?: string
  apiKey?: string
  chatModel?: string
  embeddingBaseUrl?: string
  embeddingApiKey?: string
  embeddingModel?: string
}

export interface QuickSetupValidation {
  hasChat: boolean
  hasEmbedding: boolean
  canSubmit: boolean
  problem: string | null
  fieldErrors: QuickSetupFieldErrors
}

export function createEmptyQuickSetupDraft(): QuickSetupDraft {
  return {
    baseUrl: '',
    apiKey: '',
    chatModel: '',
    embeddingModel: '',
    separateEmbedding: false,
    embeddingBaseUrl: '',
    embeddingApiKey: '',
  }
}

function stripControlChars(raw: string): string {
  return raw.replace(/\p{Cc}/gu, '').trim()
}

export function deriveProviderName(baseUrl: string, fallback: string): string {
  const safeFallback = stripControlChars(fallback).slice(0, 80) || 'Provider'
  const trimmed = baseUrl.trim()
  if (!trimmed) return safeFallback
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname.toLowerCase()
    const isLoopback =
      host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
    if (isLoopback && parsed.port === '11434') return 'Ollama'
    const cleanHost = stripControlChars(parsed.hostname.replace(/^www\./i, ''))
    if (!cleanHost) return safeFallback
    const display = isLoopback && parsed.port ? `${cleanHost}:${parsed.port}` : cleanHost
    return display.slice(0, 80)
  } catch {
    return safeFallback
  }
}

export function buildQuickSetupPayload(
  draft: QuickSetupDraft,
  options: {
    hasMasterKey: boolean
    sharedProviderFallback?: string
    chatProviderFallback?: string
    embeddingProviderFallback?: string
    embeddingNameSuffix?: string
  },
): UpdateModelsSettingsRequest {
  const chatModel = draft.chatModel.trim()
  const embeddingModel = draft.embeddingModel.trim()
  const hasChat = chatModel.length > 0
  const hasEmbedding = embeddingModel.length > 0
  const sharedFallback =
    options.sharedProviderFallback ?? t('settings.models.quick.defaultProviderName')
  const chatFallback =
    options.chatProviderFallback ?? t('settings.models.quick.defaultChatProviderName')
  const embeddingFallback =
    options.embeddingProviderFallback ?? t('settings.models.quick.defaultEmbeddingProviderName')
  const embeddingSuffix =
    options.embeddingNameSuffix ?? t('settings.models.quick.embeddingProviderSuffix')

  const providerIds = new Set<string>()
  const providers: ModelProviderInput[] = []
  let chatRef: ModelRef | null = null
  let embeddingRef: ModelRef | null = null

  if (!draft.separateEmbedding) {
    if (hasChat || hasEmbedding) {
      const providerId = generateModelSlugId('p', providerIds)
      providerIds.add(providerId)
      const modelIds = new Set<string>()
      const models: ModelProviderInput['models'] = []
      if (hasChat) {
        const modelId = generateModelSlugId('m', modelIds)
        modelIds.add(modelId)
        models.push({ id: modelId, kind: 'chat_llm', model: chatModel })
        chatRef = { providerId, modelId }
      }
      if (hasEmbedding) {
        const modelId = generateModelSlugId('m', modelIds)
        modelIds.add(modelId)
        models.push({ id: modelId, kind: 'embedding', model: embeddingModel })
        embeddingRef = { providerId, modelId }
      }
      const trimmedKey = options.hasMasterKey ? draft.apiKey.trim() : ''
      providers.push({
        id: providerId,
        name: deriveProviderName(draft.baseUrl, sharedFallback),
        baseUrl: normalizeBaseUrl(draft.baseUrl),
        enabled: true,
        ...(trimmedKey ? { apiKey: trimmedKey } : {}),
        models,
      })
    }
  } else {
    let chatProviderName = ''
    if (hasChat) {
      const providerId = generateModelSlugId('p', providerIds)
      providerIds.add(providerId)
      const modelId = generateModelSlugId('m', new Set())
      chatProviderName = deriveProviderName(draft.baseUrl, chatFallback)
      const trimmedKey = options.hasMasterKey ? draft.apiKey.trim() : ''
      providers.push({
        id: providerId,
        name: chatProviderName,
        baseUrl: normalizeBaseUrl(draft.baseUrl),
        enabled: true,
        ...(trimmedKey ? { apiKey: trimmedKey } : {}),
        models: [{ id: modelId, kind: 'chat_llm', model: chatModel }],
      })
      chatRef = { providerId, modelId }
    }
    if (hasEmbedding) {
      const providerId = generateModelSlugId('p', providerIds)
      providerIds.add(providerId)
      const modelId = generateModelSlugId('m', new Set())
      let embedProviderName = deriveProviderName(draft.embeddingBaseUrl, embeddingFallback)
      if (chatProviderName && embedProviderName === chatProviderName) {
        const maxBase = Math.max(1, 80 - embeddingSuffix.length)
        embedProviderName = `${embedProviderName.slice(0, maxBase)}${embeddingSuffix}`
      }
      const trimmedKey = options.hasMasterKey ? draft.embeddingApiKey.trim() : ''
      providers.push({
        id: providerId,
        name: embedProviderName,
        baseUrl: normalizeBaseUrl(draft.embeddingBaseUrl),
        enabled: true,
        ...(trimmedKey ? { apiKey: trimmedKey } : {}),
        models: [{ id: modelId, kind: 'embedding', model: embeddingModel }],
      })
      embeddingRef = { providerId, modelId }
    }
  }

  return {
    providers,
    bindings: {
      embedding: { modelRef: embeddingRef },
      organize: { modelRef: chatRef, reasoningEffort: 'default' },
      fast: { mode: 'inherit', modelRef: null, reasoningEffort: 'default' },
    },
  }
}

export function validateQuickSetupDraft(
  draft: QuickSetupDraft,
  options: { hasMasterKey: boolean },
): QuickSetupValidation {
  const hasChat = draft.chatModel.trim().length > 0
  const hasEmbedding = draft.embeddingModel.trim().length > 0
  if (!hasChat && !hasEmbedding) {
    return { hasChat: false, hasEmbedding: false, canSubmit: false, problem: null, fieldErrors: {} }
  }

  const fieldErrors: QuickSetupFieldErrors = {}
  const checkPrimary = !draft.separateEmbedding || hasChat
  const checkEmbeddingGroup = draft.separateEmbedding && hasEmbedding

  if (!options.hasMasterKey) {
    const keyErr = t('settings.models.quick.masterKeyRequired', { apiKey: UPSTREAM_API_KEY_LABEL })
    if (checkPrimary && draft.apiKey.trim()) fieldErrors.apiKey = keyErr
    if (checkEmbeddingGroup && draft.embeddingApiKey.trim()) fieldErrors.embeddingApiKey = keyErr
  }

  const payload = buildQuickSetupPayload(draft, options)
  const parsed = UpdateModelsSettingsRequest.safeParse(payload)
  if (!parsed.success) {
    const embeddingProviderIndex = draft.separateEmbedding && hasChat ? 1 : 0
    for (const issue of parsed.error.issues) {
      const msg = localizeContractMessage(issue.message, activeLocale.value)
      const [root, pIdx, field, mIdx] = issue.path
      if (root === 'providers' && typeof pIdx === 'number') {
        const isEmbeddingProvider =
          draft.separateEmbedding && hasEmbedding && pIdx === embeddingProviderIndex
        if (field === 'baseUrl') {
          if (isEmbeddingProvider) fieldErrors.embeddingBaseUrl ??= msg
          else fieldErrors.baseUrl ??= msg
        } else if (field === 'apiKey') {
          if (isEmbeddingProvider) fieldErrors.embeddingApiKey ??= msg
          else fieldErrors.apiKey ??= msg
        } else if (field === 'models' && typeof mIdx === 'number') {
          const modelKind = payload.providers?.[pIdx]?.models[mIdx]?.kind
          if (modelKind === 'embedding') fieldErrors.embeddingModel ??= msg
          else fieldErrors.chatModel ??= msg
        }
      }
    }
    const firstIssue = parsed.error.issues[0]
    const fallbackProblem = firstIssue
      ? localizeContractMessage(firstIssue.message, activeLocale.value)
      : t('settings.models.library.invalidConfig')
    const problem = Object.values(fieldErrors)[0] ?? fallbackProblem
    return { hasChat, hasEmbedding, canSubmit: false, problem, fieldErrors }
  }

  const problem = Object.values(fieldErrors)[0] ?? null
  return {
    hasChat,
    hasEmbedding,
    canSubmit: problem === null,
    problem,
    fieldErrors,
  }
}

function isActiveSlot(
  saved: ModelsSettingsResponse,
  ref: ModelRef | null,
  kind: ModelKind,
): boolean {
  if (!ref) return false
  const provider = saved.providers.find((p) => p.id === ref.providerId)
  if (!provider || !provider.enabled) return false
  return provider.models.some((m) => m.id === ref.modelId && m.kind === kind)
}

export function patchMeFromModelsSettings(
  prev: Me | null | undefined,
  saved: ModelsSettingsResponse,
): Me | null | undefined {
  if (!prev) return prev
  return {
    ...prev,
    hasEmbeddingModel: isActiveSlot(saved, saved.bindings.embedding.modelRef, 'embedding'),
    hasChatModel: isActiveSlot(saved, saved.bindings.organize.modelRef, 'chat_llm'),
    modelOnboardingPending: saved.providers.length > 0 ? false : prev.modelOnboardingPending,
  }
}

export function patchMeAfterOnboardingSkip(prev: Me | null | undefined): Me | null | undefined {
  if (!prev) return prev
  return {
    ...prev,
    modelOnboardingPending: false,
  }
}

export function resolveOrganizeModelConfigTab(opts: {
  hasChatModel: boolean
  hasEmbeddingModel: boolean
  organizeModel?: OrganizeModelSummary | null
}): 'models' | 'routing' {
  if (
    (!opts.hasChatModel && !opts.hasEmbeddingModel) ||
    (opts.organizeModel?.configured && !opts.organizeModel.providerEnabled)
  ) {
    return 'models'
  }
  return 'routing'
}
