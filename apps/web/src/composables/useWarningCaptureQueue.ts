import {
  locateSecretWarningInContent,
  type CredentialMeta,
  type DreamSecretWarning,
  type DreamSuggestionView,
  type ExtractCredentialRequest,
  type ExtractCredentialResponse,
  type SingleTidyPreviewResponse,
  type StructuredSecretFinding,
} from '@kioku/contracts'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, reactive, watch, type ComputedRef, type Ref } from 'vue'

import { api } from '../api/endpoints'
import type { SecretWarningActionPayload } from '../components/SecretWarningList.vue'
import type { TypedCredentialCaptureCompletedPayload } from '../components/TypedCredentialCaptureModal.vue'
import { t } from '../i18n'
import {
  recommendCredentialAction,
  type CredentialActionRecommendation,
} from '../utils/credentialRecommend'
import { syncTidyPreviewAfterExtract } from '../utils/editorLocate'

export interface NextWarningCaptureStep {
  warning: DreamSecretWarning
  index: number
  finding: StructuredSecretFinding | null
  recommendation: CredentialActionRecommendation
}

export function resolveSuggestionBaseEntry(suggestion: DreamSuggestionView) {
  if (suggestion.keepId) {
    return (
      suggestion.entries.find((e) => e.id === suggestion.keepId) ?? suggestion.entries[0] ?? null
    )
  }
  return suggestion.entries[0] ?? null
}

export function resolveNextWarningCapture(params: {
  warnings: readonly DreamSecretWarning[]
  sourceContent: string
  sourceTitle?: string
  sourceRealms?: readonly string[]
  existingCredentials: readonly CredentialMeta[]
}): NextWarningCaptureStep | null {
  const warning = params.warnings[0]
  if (!warning) return null
  const finding = params.sourceContent.trim()
    ? locateSecretWarningInContent(params.sourceContent, warning)
    : null
  const recommendation = recommendCredentialAction({
    finding,
    warning,
    sourceContent: params.sourceContent,
    sourceTitle: params.sourceTitle,
    sourceRealms: params.sourceRealms,
    existingCredentials: params.existingCredentials,
  })
  return { warning, index: 0, finding, recommendation }
}

export function resolveNextSuggestionCaptureStep(params: {
  nextSuggestion: DreamSuggestionView
  isDistillEpisode: boolean
  effectiveRealms?: readonly string[]
  fallbackContent: string
  sourceTitle: string
  existingCredentials: readonly CredentialMeta[]
  savedCredential: CredentialMeta
}): NextWarningCaptureStep | null {
  const warnings = params.nextSuggestion.secretWarnings ?? []
  if (!warnings.length) return null
  const nextEntry = resolveSuggestionBaseEntry(params.nextSuggestion)
  const nextContent = params.isDistillEpisode
    ? (params.nextSuggestion.proposedContent ?? nextEntry?.content ?? params.fallbackContent)
    : (nextEntry?.content ?? params.fallbackContent)
  const nextRealms = params.isDistillEpisode ? params.effectiveRealms : nextEntry?.realms
  const mergedCreds = [
    params.savedCredential,
    ...params.existingCredentials.filter((c) => c.id !== params.savedCredential.id),
  ]
  return resolveNextWarningCapture({
    warnings,
    sourceContent: nextContent,
    sourceTitle: params.sourceTitle,
    sourceRealms: nextRealms,
    existingCredentials: mergedCreds,
  })
}

export function useSuggestionWarningCapture(opts: {
  suggestion: ComputedRef<DreamSuggestionView>
  editing: Ref<boolean>
  isDistillEpisode: ComputedRef<boolean>
  displayTitle: ComputedRef<string>
  warningSourceContent: ComputedRef<string>
  draftContent: ComputedRef<string>
  setDraftContent: (next: string) => void
  draftRealms: ComputedRef<readonly string[]>
  effectiveRealms: ComputedRef<readonly string[]>
  suggestionSecretWarnings: ComputedRef<readonly DreamSecretWarning[]>
  remainingEditLlmWarnings: ComputedRef<readonly DreamSecretWarning[]>
  resolvedDraftWarnings: Ref<Set<DreamSecretWarning>>
  onExtracted: (payload: {
    suggestionId: string
    suggestion: DreamSuggestionView
    response: ExtractCredentialResponse
  }) => void
}) {
  const queryClient = useQueryClient()

  const typedCapture = reactive<{
    open: boolean
    finding: StructuredSecretFinding | null
    warning: DreamSecretWarning | null
    warningIndex: number | undefined
    recommendation: CredentialActionRecommendation | null
    mode: 'atomic' | 'draft'
    processedCount: number
    liveSuggestion: DreamSuggestionView | null
  }>({
    open: false,
    finding: null,
    warning: null,
    warningIndex: undefined,
    recommendation: null,
    mode: 'atomic',
    processedCount: 0,
    liveSuggestion: null,
  })

  function resetTypedCapture(close = true) {
    if (close) typedCapture.open = false
    Object.assign(typedCapture, {
      finding: null,
      warning: null,
      warningIndex: undefined,
      recommendation: null,
      processedCount: 0,
      liveSuggestion: null,
    })
  }

  const credentialsQuery = useQuery({
    queryKey: ['credentials'] as const,
    queryFn: () => api.credentials(),
    enabled: computed(
      () =>
        typedCapture.open ||
        opts.suggestionSecretWarnings.value.length > 0 ||
        opts.remainingEditLlmWarnings.value.length > 0,
    ),
  })
  const existingCredentials = computed(() => credentialsQuery.data.value?.items ?? [])

  const baseEntry = computed(() => resolveSuggestionBaseEntry(opts.suggestion.value))
  const warningSourceRealms = computed(() =>
    opts.editing.value
      ? opts.draftRealms.value
      : opts.isDistillEpisode.value
        ? opts.effectiveRealms.value
        : baseEntry.value?.realms,
  )
  const primaryConvertLabel = computed(() =>
    opts.suggestionSecretWarnings.value.length > 1
      ? t('credentials.extract.processSequentially', {
          count: opts.suggestionSecretWarnings.value.length,
        })
      : t('credentials.extract.convertAction'),
  )
  const captureSuggestion = computed(() => typedCapture.liveSuggestion ?? opts.suggestion.value)
  const captureBaseEntry = computed(() => resolveSuggestionBaseEntry(captureSuggestion.value))
  const captureRemainingWarnings = computed(() =>
    typedCapture.mode === 'atomic' ? (captureSuggestion.value.secretWarnings ?? []) : [],
  )
  const typedCaptureQueueTotal = computed(() =>
    typedCapture.mode === 'atomic'
      ? typedCapture.processedCount + captureRemainingWarnings.value.length
      : 0,
  )
  const typedCaptureHasNext = computed(
    () => typedCapture.mode === 'atomic' && captureRemainingWarnings.value.length > 1,
  )
  const typedCaptureSourceContent = computed(() =>
    typedCapture.mode === 'draft'
      ? opts.draftContent.value
      : opts.isDistillEpisode.value
        ? (captureSuggestion.value.proposedContent ?? captureBaseEntry.value?.content ?? '')
        : (captureBaseEntry.value?.content ?? ''),
  )
  const typedCaptureSourceRealms = computed(() =>
    typedCapture.mode === 'draft'
      ? opts.draftRealms.value
      : opts.isDistillEpisode.value
        ? opts.effectiveRealms.value
        : captureBaseEntry.value?.realms,
  )

  watch(
    () => typedCapture.open,
    (visible) => {
      if (!visible) resetTypedCapture(false)
    },
  )
  watch(
    () => opts.suggestion.value.id,
    () => resetTypedCapture(true),
  )

  function onConvertWarning(payload: SecretWarningActionPayload) {
    Object.assign(typedCapture, {
      mode: opts.editing.value ? 'draft' : 'atomic',
      finding: payload.resolved,
      warning: payload.warning,
      warningIndex: payload.index,
      recommendation: payload.recommendation,
      processedCount: 0,
      liveSuggestion: null,
      open: true,
    })
  }

  function convertFirstWarning() {
    const next = resolveNextWarningCapture({
      warnings: opts.suggestionSecretWarnings.value,
      sourceContent: opts.warningSourceContent.value,
      sourceTitle: opts.displayTitle.value,
      sourceRealms: warningSourceRealms.value,
      existingCredentials: existingCredentials.value,
    })
    if (next) {
      onConvertWarning({
        warning: next.warning,
        index: next.index,
        resolved: next.finding,
        recommendation: next.recommendation,
      })
    }
  }

  function openEditSecretCapture(finding: StructuredSecretFinding) {
    Object.assign(typedCapture, {
      mode: 'draft',
      finding,
      warning: null,
      warningIndex: undefined,
      recommendation: null,
      processedCount: 0,
      liveSuggestion: null,
      open: true,
    })
  }

  const handleAtomicSuggestionExtract = (payload: ExtractCredentialRequest) =>
    api.extractSuggestionCredential(opts.suggestion.value.id, payload)

  function onTypedCaptureCompleted(payload: TypedCredentialCaptureCompletedPayload) {
    if (typedCapture.mode === 'draft') {
      if (payload.replacements.length > 0) opts.setDraftContent(payload.replacedContent)
      if (typedCapture.warning) {
        const next = new Set(opts.resolvedDraftWarnings.value)
        next.add(typedCapture.warning)
        opts.resolvedDraftWarnings.value = next
      }
      return
    }
    const res = payload.response
    if (!res) return
    opts.onExtracted({
      suggestionId: opts.suggestion.value.id,
      suggestion: captureSuggestion.value,
      response: res,
    })
    void queryClient.invalidateQueries({ queryKey: ['inbox'] })
    void queryClient.invalidateQueries({ queryKey: ['credentials'] })
    void queryClient.invalidateQueries({ queryKey: ['entries'] })
    const sid = res.entryShortId ?? captureBaseEntry.value?.shortId
    if (sid) {
      void queryClient.invalidateQueries({ queryKey: ['entry', sid] })
      void queryClient.invalidateQueries({ queryKey: ['entry-history', sid] })
    }
    if (payload.intent === 'saveAndNext' && !res.autoApplied && res.suggestion) {
      const nextStep = resolveNextSuggestionCaptureStep({
        nextSuggestion: res.suggestion,
        isDistillEpisode: opts.isDistillEpisode.value,
        effectiveRealms: opts.effectiveRealms.value,
        fallbackContent: payload.replacedContent,
        sourceTitle: opts.displayTitle.value,
        existingCredentials: existingCredentials.value,
        savedCredential: payload.credential,
      })
      if (nextStep) {
        Object.assign(typedCapture, {
          liveSuggestion: res.suggestion,
          processedCount: typedCapture.processedCount + 1,
          finding: nextStep.finding,
          warning: nextStep.warning,
          warningIndex: nextStep.index,
          recommendation: nextStep.recommendation,
        })
        return
      }
    }
    if (typedCapture.open) typedCapture.open = false
  }

  return {
    typedCapture,
    resetTypedCapture,
    existingCredentials,
    warningSourceRealms,
    primaryConvertLabel,
    captureBaseEntry,
    typedCaptureQueueTotal,
    typedCaptureHasNext,
    typedCaptureSourceContent,
    typedCaptureSourceRealms,
    onConvertWarning,
    convertFirstWarning,
    openEditSecretCapture,
    handleAtomicSuggestionExtract,
    onTypedCaptureCompleted,
  }
}

export function useTidyWarningCapture(opts: {
  shortId: ComputedRef<string>
  entryTitle: ComputedRef<string>
  resolvedEntryRealms: ComputedRef<readonly string[] | undefined>
  tidyResult: Ref<SingleTidyPreviewResponse | null>
  invalidateAfterExtract: () => Promise<unknown>
}) {
  const captureState = reactive<{
    open: boolean
    finding: StructuredSecretFinding | null
    warning: DreamSecretWarning | null
    warningIndex: number | undefined
    recommendation: CredentialActionRecommendation | null
    processedCount: number
  }>({
    open: false,
    finding: null,
    warning: null,
    warningIndex: undefined,
    recommendation: null,
    processedCount: 0,
  })

  const credentialsQuery = useQuery({
    queryKey: ['credentials'] as const,
    queryFn: () => api.credentials(),
    enabled: computed(
      () => captureState.open || Boolean(opts.tidyResult.value?.secretWarnings?.length),
    ),
  })
  const existingCredentials = computed(() => credentialsQuery.data.value?.items ?? [])
  const queueTotal = computed(
    () => captureState.processedCount + (opts.tidyResult.value?.secretWarnings?.length ?? 0),
  )
  const hasNext = computed(() => (opts.tidyResult.value?.secretWarnings?.length ?? 0) > 1)

  watch(
    () => captureState.open,
    (visible) => {
      if (!visible) {
        Object.assign(captureState, {
          finding: null,
          warning: null,
          warningIndex: undefined,
          recommendation: null,
          processedCount: 0,
        })
      }
    },
  )

  function onConvertTidyWarning(payload: SecretWarningActionPayload) {
    Object.assign(captureState, {
      finding: payload.resolved,
      warning: payload.warning,
      warningIndex: payload.index,
      recommendation: payload.recommendation,
      processedCount: 0,
      open: true,
    })
  }

  const handleExtractEntryCredential = (payload: ExtractCredentialRequest) =>
    api.extractEntryCredential(opts.shortId.value, payload)

  async function onTidySecretConverted(payload: TypedCredentialCaptureCompletedPayload) {
    const res = opts.tidyResult.value
    let nextPreview: SingleTidyPreviewResponse | null = null
    if (res && payload.response?.replacedContent !== undefined) {
      nextPreview = syncTidyPreviewAfterExtract(res, {
        replacedContent: payload.response.replacedContent,
        nextVersion: payload.response.entryVersion,
        replacements: payload.replacements,
        warningIndex: payload.warningIndex,
      })
      opts.tidyResult.value = nextPreview
    }
    if (payload.intent === 'saveAndNext' && nextPreview?.secretWarnings?.length) {
      const mergedCreds = [
        payload.credential,
        ...existingCredentials.value.filter((c) => c.id !== payload.credential.id),
      ]
      const nextStep = resolveNextWarningCapture({
        warnings: nextPreview.secretWarnings,
        sourceContent: nextPreview.before.content,
        sourceTitle: opts.entryTitle.value,
        sourceRealms: opts.resolvedEntryRealms.value,
        existingCredentials: mergedCreds,
      })
      if (nextStep) {
        Object.assign(captureState, {
          finding: nextStep.finding,
          warning: nextStep.warning,
          warningIndex: nextStep.index,
          recommendation: nextStep.recommendation,
          processedCount: captureState.processedCount + 1,
        })
      } else {
        captureState.open = false
      }
    } else if (captureState.open) {
      captureState.open = false
    }
    await opts.invalidateAfterExtract()
  }

  return {
    captureState,
    existingCredentials,
    queueTotal,
    hasNext,
    onConvertTidyWarning,
    handleExtractEntryCredential,
    onTidySecretConverted,
  }
}
