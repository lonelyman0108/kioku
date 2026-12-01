<script lang="ts">
import type { DreamSuggestionView } from '@kioku/contracts'

export type SingleOrganizeMode = 'tidy' | 'cross_check'

// 将单条查重与关联结果按是否直接涉及当前记忆拆分，便于把连带发现的关联记忆修订单独分组呈现
export function partitionCrossSuggestions(
  suggestions: readonly DreamSuggestionView[],
  anchorShortId: string,
): {
  direct: DreamSuggestionView[]
  related: DreamSuggestionView[]
} {
  const direct: DreamSuggestionView[] = []
  const related: DreamSuggestionView[] = []
  for (const item of suggestions) {
    if (item.entries.some((e) => e.shortId === anchorShortId)) {
      direct.push(item)
    } else {
      related.push(item)
    }
  }
  return { direct, related }
}
</script>

<script setup lang="ts">
import {
  checkCaptureIntegrity,
  normalizeSlugList,
  type ApplySuggestionRequest,
  type EntryDetailResponse,
  type SingleCrossCheckResponse,
  type SingleTidyPreviewResponse,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { useSession } from '../composables/useSession'
import { useTidyWarningCapture } from '../composables/useWarningCaptureQueue'
import { t } from '../i18n'
import { icons } from '../icons'
import { hygieneFixIcons, hygieneFixLabels } from '../labels'
import { formatShort } from '../time'
import type { EditorLocateTarget } from '../utils/editorLocate'
import ConsequenceModal from './ConsequenceModal.vue'
import DreamSuggestionCard, {
  type DreamSuggestionCredentialExtractedPayload,
} from './DreamSuggestionCard.vue'
import SecretWarningList, { type SecretWarningActionPayload } from './SecretWarningList.vue'
import TypedCredentialCaptureModal from './TypedCredentialCaptureModal.vue'
import DiffViewer from './ui/DiffViewer.vue'
import EmptyState from './ui/EmptyState.vue'
import NoteLine from './ui/NoteLine.vue'
import SectionHeading from './ui/SectionHeading.vue'

const props = defineProps<{
  shortId: string
  entryTitle: string
  entryRealms?: readonly string[]
  mode: SingleOrganizeMode
}>()

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{
  applied: [detail: EntryDetailResponse]
  staged: []
  locate: [target: EditorLocateTarget]
}>()

const toast = useToast()
const queryClient = useQueryClient()
const { me } = useSession()
const hasMasterKey = computed(() => me.data.value?.hasMasterKey ?? true)
const diffViewerRef = ref<InstanceType<typeof DiffViewer> | null>(null)
const tidyResult = ref<SingleTidyPreviewResponse | null>(null)
const fallbackEntryQuery = useQuery({
  queryKey: computed(() => ['entry', props.shortId] as const),
  queryFn: () => api.entry(props.shortId),
  enabled: computed(() => props.entryRealms === undefined && open.value),
})
const resolvedEntryRealms = computed<readonly string[] | undefined>(() => {
  if (props.entryRealms !== undefined) return props.entryRealms
  return (
    fallbackEntryQuery.data.value?.entry.realms ??
    queryClient.getQueryData<EntryDetailResponse>(['entry', props.shortId])?.entry.realms
  )
})
const {
  captureState,
  existingCredentials,
  queueTotal: captureQueueTotal,
  hasNext: captureHasNext,
  onConvertTidyWarning,
  handleExtractEntryCredential,
  onTidySecretConverted,
} = useTidyWarningCapture({
  shortId: computed(() => props.shortId),
  entryTitle: computed(() => props.entryTitle),
  resolvedEntryRealms,
  tidyResult,
  invalidateAfterExtract: () => invalidateDrawerTargets([props.shortId], { credentials: true }),
})

const loading = ref(false)
const stageMessage = ref('')
const loadError = ref<string | null>(null)
const submitError = ref<string | null>(null)
const submitConflict = ref(false)
const submitDeleted = ref(false)
const lastSubmitStage = ref(false)
const refreshingVersion = ref(false)
const crossResult = ref<SingleCrossCheckResponse | null>(null)
const applying = ref(false)
const staging = ref(false)
const cardBusyId = ref<string | null>(null)
const dirtyCardIds = ref<Set<string>>(new Set())
const discardConfirmOpen = ref(false)

const PART_CHECK_UI = {
  root: 'items-center',
  wrapper: 'w-auto',
  label: 'text-[13px]/5 cursor-pointer',
}
const DEFAULT_PARTS = {
  title: true,
  summary: true,
  topics: true,
  disclosure: true,
  content: true,
  archivedNotes: true,
} as const
const parts = reactive({ ...DEFAULT_PARTS })

let controller: AbortController | null = null

function abortInFlight() {
  if (!controller) return
  controller.abort()
  controller = null
}

function resetState() {
  loadError.value = null
  submitError.value = null
  submitConflict.value = false
  submitDeleted.value = false
  lastSubmitStage.value = false
  refreshingVersion.value = false
  tidyResult.value = null
  crossResult.value = null
  dirtyCardIds.value = new Set()
  discardConfirmOpen.value = false
  captureState.open = false
  stageMessage.value = ''
  Object.assign(parts, DEFAULT_PARTS)
}

function onCardDirtyChange(id: string, isDirty: boolean) {
  const next = new Set(dirtyCardIds.value)
  if (isDirty) next.add(id)
  else next.delete(id)
  dirtyCardIds.value = next
}

function clearCardDirty(id: string) {
  if (!dirtyCardIds.value.has(id)) return
  const next = new Set(dirtyCardIds.value)
  next.delete(id)
  dirtyCardIds.value = next
}

const isBusy = computed(
  () => applying.value || staging.value || refreshingVersion.value || cardBusyId.value !== null,
)
const hasPendingTidyPreview = computed(
  () => props.mode === 'tidy' && Boolean(tidyResult.value?.needed) && !loading.value,
)
const hasDirtyCards = computed(() => dirtyCardIds.value.size > 0)
const hasUnsavedState = computed(() => hasPendingTidyPreview.value || hasDirtyCards.value)

function requestClose() {
  if (isBusy.value || discardConfirmOpen.value || captureState.open) return
  if (loading.value) {
    cancelRun()
    return
  }
  if (hasUnsavedState.value) {
    discardConfirmOpen.value = true
    return
  }
  open.value = false
}

function onSlideoverOpenChange(next: boolean) {
  if (!next) {
    requestClose()
    return
  }
  open.value = true
}

function confirmDiscardAndClose() {
  discardConfirmOpen.value = false
  dirtyCardIds.value = new Set()
  open.value = false
}

async function runAction() {
  abortInFlight()
  resetState()
  loading.value = true
  controller = new AbortController()
  const signal = controller.signal

  try {
    if (props.mode === 'tidy') {
      stageMessage.value = t('memories.tidy.stagePreparing')
      const res = await api.previewSingleTidy(props.shortId, {
        signal,
        onStage: (_stage, msg) => {
          stageMessage.value = msg
        },
      })
      if (!signal.aborted) {
        tidyResult.value = res
        if (!res.needed) {
          void queryClient.invalidateQueries({ queryKey: ['inbox'] })
        }
      }
    } else {
      stageMessage.value = t('memories.tidy.stageCrossChecking')
      const res = await api.crossCheckEntry(props.shortId, signal)
      if (!signal.aborted) {
        crossResult.value = res
        const touchedShortIds = new Set<string>([
          props.shortId,
          ...res.suggestions.flatMap((s) => s.entries.map((e) => e.shortId)),
        ])
        void queryClient.invalidateQueries({ queryKey: ['inbox'] })
        for (const sid of touchedShortIds) {
          void queryClient.invalidateQueries({ queryKey: ['entry', sid] })
        }
      }
    }
  } catch (err) {
    if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) return
    loadError.value = err instanceof ApiError ? err.message : t('memories.tidy.runFailed')
  } finally {
    if (controller?.signal === signal) {
      controller = null
      loading.value = false
    }
  }
}

watch(
  [open, () => props.shortId, () => props.mode],
  ([isOpen]) => {
    if (isOpen) {
      void runAction()
    } else {
      abortInFlight()
      loading.value = false
      discardConfirmOpen.value = false
      dirtyCardIds.value = new Set()
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => abortInFlight())

function cancelRun() {
  abortInFlight()
  loading.value = false
  open.value = false
}

const tidyDiff = computed(() => {
  const r = tidyResult.value
  if (!r) {
    return {
      title: false,
      summary: false,
      topics: false,
      disclosure: false,
      content: false,
      archived: false,
      missingRefs: false,
      showLinks: false,
      showCreds: false,
    }
  }
  const bt = normalizeSlugList(r.before.topics)
  const pt = normalizeSlugList(r.proposed.topics)
  const intg = r.integrity
  const missingRefs = intg.missingLinks.length > 0 || intg.missingCreds.length > 0
  const normal = intg.intact && !intg.severeShrink && !missingRefs
  return {
    title: r.proposed.title !== r.before.title,
    summary: (r.proposed.summary ?? '') !== (r.before.summary ?? ''),
    topics: bt.length !== pt.length || bt.some((v, i) => v !== pt[i]),
    disclosure: (r.proposed.disclosure?.trim() ?? '') !== (r.before.disclosure?.trim() ?? ''),
    content: r.proposed.content !== r.before.content,
    archived: r.proposed.archivedNotes.length > 0,
    missingRefs,
    showLinks: !normal || intg.linksBefore > 0 || intg.linksAfter > 0,
    showCreds: !normal || intg.credsBefore > 0 || intg.credsAfter > 0,
  }
})

const anySelected = computed(() => {
  const d = tidyDiff.value
  return (
    (d.title && parts.title) ||
    (d.summary && parts.summary) ||
    (d.topics && parts.topics) ||
    (d.disclosure && parts.disclosure) ||
    (d.content && parts.content) ||
    (d.archived && parts.content && parts.archivedNotes)
  )
})

const lengthDelta = computed(() => {
  const res = tidyResult.value
  if (!res) return null
  const before = res.before.content.length
  const after = parts.content ? res.proposed.content.length : before
  const diff = after - before
  const pct = before > 0 ? Math.round((diff / before) * 100) : 0
  const sign = diff > 0 ? '+' : diff < 0 ? '−' : ''
  return { before, after, text: `${sign}${Math.abs(pct)}%` }
})

async function refreshBaseVersion() {
  const res = tidyResult.value
  if (!res || refreshingVersion.value || applying.value || staging.value) return
  refreshingVersion.value = true
  try {
    const latest = await api.entry(props.shortId)
    queryClient.setQueryData(['entry', props.shortId], latest)
    if (latest.entry.deletedAt) {
      submitError.value = t('memories.tidy.entryDeletedError')
      submitConflict.value = false
      submitDeleted.value = true
      return
    }
    const nextBefore = {
      title: latest.entry.title,
      summary: latest.entry.summary ?? null,
      content: latest.entry.content,
      topics: [...latest.entry.topics],
      disclosure: latest.entry.disclosure ?? null,
    }
    tidyResult.value = {
      ...res,
      baseVersion: latest.entry.version,
      before: nextBefore,
      integrity: checkCaptureIntegrity(nextBefore.content, res.proposed.content),
    }
    submitError.value = null
    submitConflict.value = false
    toast.add({
      title: t('memories.tidy.refreshedVersionToast', { version: latest.entry.version }),
      color: 'neutral',
    })
  } catch (err) {
    submitError.value =
      err instanceof ApiError ? err.message : t('memories.tidy.refreshVersionFailed')
  } finally {
    refreshingVersion.value = false
  }
}

async function submitSingleTidy(stageToInbox: boolean) {
  const res = tidyResult.value
  if (!res || applying.value || staging.value || refreshingVersion.value || !anySelected.value) {
    return
  }
  if (stageToInbox) staging.value = true
  else applying.value = true
  lastSubmitStage.value = stageToInbox
  submitError.value = null
  submitConflict.value = false
  try {
    const d = tidyDiff.value
    const applyTitle = d.title && parts.title
    const applySummary = d.summary && parts.summary
    const applyTopics = d.topics && parts.topics
    const applyDisclosure = d.disclosure && parts.disclosure
    const applyContent = d.content && parts.content
    const nextTitle = applyTitle ? res.proposed.title : res.before.title
    const nextSummary = applySummary ? res.proposed.summary : res.before.summary
    const nextContent = applyContent ? res.proposed.content : res.before.content
    const applyArchived = parts.content && parts.archivedNotes && d.archived
    const effectiveChangeSummary = applyContent
      ? res.proposed.changeSummary || t('memories.tidy.summaryTitleAndStructure')
      : [
          applyTitle ? t('memories.tidy.partTitle') : '',
          applySummary ? t('memories.tidy.partSummaryUpdate') : '',
          applyTopics ? t('memories.tidy.partTopics') : '',
          applyDisclosure ? t('memories.tidy.partRecallCueUpdate') : '',
        ]
          .filter(Boolean)
          .join(t('memories.tidy.summaryJoiner')) || t('memories.tidy.summaryFallback')
    const out = await api.applySingleTidy(props.shortId, {
      expectedVersion: res.baseVersion,
      title: nextTitle,
      summary: nextSummary,
      content: nextContent,
      ...(applyTopics ? { topics: res.proposed.topics } : {}),
      ...(applyDisclosure ? { disclosure: res.proposed.disclosure } : {}),
      changeSummary: effectiveChangeSummary,
      archivedNotes: applyArchived ? res.proposed.archivedNotes : [],
      applyArchivedNotes: applyArchived,
      stageToInbox,
      reason: res.reason,
      ...(res.secretWarnings?.length ? { secretWarnings: res.secretWarnings } : {}),
    })
    if (stageToInbox) {
      toast.add({ title: t('memories.tidy.stagedToast'), color: 'success' })
      await invalidateDrawerTargets([props.shortId])
      emit('staged')
      open.value = false
    } else if (out.entry) {
      toast.add({ title: t('memories.tidy.appliedToast'), color: 'success' })
      await invalidateDrawerTargets([props.shortId])
      emit('applied', out.entry)
      open.value = false
    }
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      submitConflict.value = true
      submitError.value = err.message || t('memories.tidy.versionConflictError')
      void invalidateDrawerTargets([props.shortId])
    } else {
      submitConflict.value = false
      submitError.value =
        err instanceof ApiError ? err.message : t('memories.tidy.applyFailedRetry')
    }
  } finally {
    applying.value = false
    staging.value = false
  }
}

function invalidateDrawerTargets(
  shortIds: Iterable<string>,
  options: { allEntries?: boolean; credentials?: boolean } = {},
) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ['inbox'] }),
    queryClient.invalidateQueries({ queryKey: ['entries'] }),
    queryClient.invalidateQueries({ queryKey: ['boot-preview'] }),
    ...(options.credentials ? [queryClient.invalidateQueries({ queryKey: ['credentials'] })] : []),
    ...(options.allEntries
      ? [
          queryClient.invalidateQueries({ queryKey: ['entry'] }),
          queryClient.invalidateQueries({ queryKey: ['entry-history'] }),
        ]
      : [...new Set(shortIds)].flatMap((sid) => [
          queryClient.invalidateQueries({ queryKey: ['entry', sid] }),
          queryClient.invalidateQueries({ queryKey: ['entry-history', sid] }),
        ])),
  ])
}

function removeCrossSuggestion(id: string) {
  if (crossResult.value) {
    crossResult.value = {
      ...crossResult.value,
      suggestions: crossResult.value.suggestions.filter((s) => s.id !== id),
    }
  }
  clearCardDirty(id)
}

function onLocateTidyWarning(payload: SecretWarningActionPayload) {
  const line = payload.resolved?.lineStart ?? payload.warning.lineStart
  const firstSpan = payload.resolved?.secretSpans[0]
  if (tidyResult.value?.needed && tidyDiff.value.content && parts.content && diffViewerRef.value) {
    const ok = line
      ? diffViewerRef.value.scrollToLine(line, payload.resolved ? 'old' : 'new')
      : false
    if (!ok) toast.add({ title: t('memories.tidy.locateNotFoundToast'), color: 'neutral' })
    return
  }
  open.value = false
  emit('locate', { line, start: firstSpan?.start, end: firstSpan?.end })
}

async function onCrossCredentialExtracted({
  suggestionId,
  suggestion,
  response,
}: DreamSuggestionCredentialExtractedPayload) {
  if (response.autoApplied) {
    removeCrossSuggestion(suggestionId)
  } else if (response.suggestion && crossResult.value) {
    const next = response.suggestion
    crossResult.value = {
      ...crossResult.value,
      suggestions: crossResult.value.suggestions.map((s) => (s.id === suggestionId ? next : s)),
    }
  }
  await invalidateDrawerTargets(
    [
      props.shortId,
      ...(response.entryShortId ? [response.entryShortId] : []),
      ...suggestion.entries.map((e) => e.shortId),
    ],
    { credentials: true },
  )
}

async function onApplyCrossSuggestion(id: string, body: ApplySuggestionRequest) {
  if (cardBusyId.value) return
  const suggestion = crossResult.value?.suggestions.find((s) => s.id === id)
  cardBusyId.value = id
  try {
    const res = await api.applySuggestion(id, body)
    if (res.outcome === 'already_satisfied') {
      toast.add({
        title: res.entry
          ? t('memories.tidy.suggestionAlreadySatisfiedEntry', { title: res.entry.title })
          : t('memories.tidy.suggestionAlreadySatisfied'),
        color: 'neutral',
      })
    } else {
      const count = res.redirectedBacklinkCount ?? 0
      const key = res.entry
        ? res.outcome === 'rebased'
          ? count
            ? 'memories.tidy.suggestionRebasedEntryRedirected'
            : 'memories.tidy.suggestionRebasedEntry'
          : count
            ? 'memories.tidy.suggestionAppliedEntryRedirected'
            : 'memories.tidy.suggestionAppliedEntry'
        : count
          ? 'memories.tidy.suggestionAppliedRedirected'
          : 'memories.tidy.suggestionApplied'
      toast.add({ title: t(key, { title: res.entry?.title ?? '', count }), color: 'success' })
    }
    removeCrossSuggestion(id)
    const affectedShortIds = [
      props.shortId,
      ...(res.entry ? [res.entry.shortId] : []),
      ...(suggestion?.entries.map((e) => e.shortId) ?? []),
      ...(suggestion?.proposedLinks?.map((l) => l.targetShortId) ?? []),
    ]
    await invalidateDrawerTargets(affectedShortIds, {
      allEntries: (res.redirectedBacklinkCount ?? 0) > 0,
    })
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      const code = err.code
      toast.add({
        title: err.message || t('memories.tidy.crossConflictToast'),
        description: code === 'version_conflict' ? t('memories.tidy.crossConflictDesc') : undefined,
        color: 'warning',
      })
      if (code === 'suggestion_already_decided' || code === 'entry_deleted') {
        removeCrossSuggestion(id)
      }
      await invalidateDrawerTargets([props.shortId])
    } else {
      toast.add({
        title: err instanceof ApiError ? err.message : t('memories.tidy.applyFailed'),
        color: 'error',
      })
    }
  } finally {
    cardBusyId.value = null
  }
}

const crossSuggestionGroups = computed(() =>
  partitionCrossSuggestions(crossResult.value?.suggestions ?? [], props.shortId),
)

async function onDismissCrossSuggestion(id: string) {
  if (cardBusyId.value) return
  const suggestion = crossResult.value?.suggestions.find((s) => s.id === id)
  cardBusyId.value = id
  try {
    await api.dismissSuggestion(id)
    toast.add({ title: t('memories.tidy.dismissedToast'), color: 'neutral' })
    removeCrossSuggestion(id)
    await invalidateDrawerTargets([
      props.shortId,
      ...(suggestion?.entries.map((e) => e.shortId) ?? []),
    ])
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      toast.add({ title: err.message || t('memories.tidy.alreadyDecidedToast'), color: 'warning' })
      removeCrossSuggestion(id)
      void queryClient.invalidateQueries({ queryKey: ['inbox'] })
    } else {
      toast.add({
        title: err instanceof ApiError ? err.message : t('memories.tidy.dismissFailed'),
        color: 'error',
      })
    }
  } finally {
    cardBusyId.value = null
  }
}

const drawerTitle = computed(() =>
  props.mode === 'tidy' ? t('memories.tidy.drawerTitleTidy') : t('memories.tidy.drawerTitleCross'),
)
const drawerDescription = computed(() =>
  props.mode === 'tidy'
    ? t('memories.tidy.drawerDescTidy', { title: props.entryTitle })
    : t('memories.tidy.drawerDescCross', { title: props.entryTitle }),
)

const crossGroupsList = computed(() => {
  const { direct, related } = crossSuggestionGroups.value
  const hasRelated = related.length > 0
  return [
    ...(direct.length
      ? [
          {
            key: 'direct',
            items: direct,
            showHead: hasRelated,
            title: t('memories.tidy.crossDirectHeading'),
            icon: icons.links,
          },
        ]
      : []),
    ...(hasRelated
      ? [
          {
            key: 'related',
            items: related,
            showHead: true,
            title: t('memories.tidy.crossRelatedHeading'),
            icon: icons.updateDoc,
            desc: t('memories.tidy.crossRelatedDesc'),
          },
        ]
      : []),
  ]
})

type TidyPartKey = keyof typeof parts
const partChecks = computed<{ key: TidyPartKey; label: string }[]>(() => {
  const res = tidyResult.value
  const d = tidyDiff.value
  if (!res) return []
  return [
    d.title && { key: 'title' as const, label: t('memories.tidy.partTitle') },
    d.summary && {
      key: 'summary' as const,
      label: res.proposed.summary?.trim()
        ? t('memories.tidy.partSummaryUpdate')
        : t('memories.tidy.partSummaryClear'),
    },
    d.topics && { key: 'topics' as const, label: t('memories.tidy.partTopics') },
    d.disclosure && {
      key: 'disclosure' as const,
      label: res.proposed.disclosure?.trim()
        ? t('memories.tidy.partRecallCueUpdate')
        : t('memories.tidy.partRecallCueClear'),
    },
    d.content && { key: 'content' as const, label: t('memories.tidy.partContent') },
    d.archived &&
      parts.content && {
        key: 'archivedNotes' as const,
        label: t('memories.tidy.partArchivedNotes', { count: res.proposed.archivedNotes.length }),
      },
  ].filter((x): x is { key: TidyPartKey; label: string } => Boolean(x))
})

const guardCopy = computed(() => {
  const intg = tidyResult.value?.integrity
  const d = lengthDelta.value
  return {
    status: tidyDiff.value.missingRefs
      ? t('memories.tidy.guardMissingRefs')
      : intg?.severeShrink
        ? t('memories.tidy.guardSevereShrink')
        : t('memories.tidy.guardIntact'),
    links: intg
      ? t('memories.tidy.guardLinks', { before: intg.linksBefore, after: intg.linksAfter })
      : '',
    creds: intg
      ? t('memories.tidy.guardCreds', { before: intg.credsBefore, after: intg.credsAfter })
      : '',
    length: d
      ? t('memories.tidy.guardLength', {
          before: d.before.toLocaleString(),
          after: d.after.toLocaleString(),
          delta: d.text,
        })
      : '',
  }
})

const crossCopy = computed(() => {
  const res = crossResult.value
  const hasWarn = Boolean(res?.warnings?.length)
  return {
    summary: res
      ? t('memories.tidy.crossSummary', {
          neighbors: res.consideredNeighbors,
          created: res.createdCount,
        })
      : '',
    relatedTag: t('memories.tidy.crossRelatedTag', {
      count: crossSuggestionGroups.value.related.length,
    }),
    emptyTitle: hasWarn
      ? t('memories.tidy.crossEmptyPartialTitle')
      : t('memories.tidy.crossEmptyCleanTitle'),
    emptyDesc: hasWarn
      ? t('memories.tidy.crossEmptyPartialDesc')
      : t('memories.tidy.crossEmptyCleanDesc'),
  }
})
</script>

<template>
  <USlideover
    :open="open"
    side="right"
    :title="drawerTitle"
    :description="drawerDescription"
    :dismissible="!isBusy && !discardConfirmOpen && !captureState.open && !hasUnsavedState"
    :close="!isBusy"
    :ui="{
      content: 'w-[min(94vw,960px)] max-w-[94vw] sm:max-w-[960px]',
      header: 'shrink-0',
    }"
    @update:open="onSlideoverOpenChange"
    @close:prevent="requestClose"
  >
    <template #body>
      <div class="drawer-body">
        <div v-if="loading" class="progress-panel" role="status" aria-live="polite">
          <div class="progress-head">
            <span class="progress-title">
              <UIcon
                :name="mode === 'tidy' ? icons.tidy : icons.links"
                class="k-icon-15 k-icon-muted"
                aria-hidden="true"
              />
              <span>{{ stageMessage || t('memories.tidy.stageRunning') }}</span>
            </span>
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.cancel"
              @click="cancelRun"
            >
              {{ t('common.cancel') }}
            </UButton>
          </div>
          <USkeleton class="h-10 w-full" />
          <USkeleton class="h-44 w-full" />
        </div>

        <NoteLine v-else-if="loadError" tone="error">
          {{ loadError }}
          <template #actions>
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.refresh"
              @click="runAction"
            >
              {{ t('common.retry') }}
            </UButton>
          </template>
        </NoteLine>

        <!-- 模式 1：单条快速规范 -->
        <template v-else-if="mode === 'tidy' && tidyResult">
          <NoteLine v-if="submitError" tone="error" flush>
            {{ submitError }}
            <template #actions>
              <UButton
                v-if="submitConflict"
                size="xs"
                color="neutral"
                variant="outline"
                :icon="icons.refresh"
                :loading="refreshingVersion"
                :disabled="applying || staging"
                @click="refreshBaseVersion"
              >
                {{ t('memories.tidy.refreshVersion') }}
              </UButton>
              <UButton
                v-else-if="!submitDeleted"
                size="xs"
                color="neutral"
                variant="outline"
                :icon="icons.refresh"
                :loading="lastSubmitStage ? staging : applying"
                :disabled="applying || staging || refreshingVersion || !anySelected"
                @click="submitSingleTidy(lastSubmitStage)"
              >
                {{ t('memories.tidy.resubmit') }}
              </UButton>
            </template>
          </NoteLine>
          <SecretWarningList
            v-if="tidyResult.secretWarnings?.length"
            :warnings="tidyResult.secretWarnings"
            :source-content="tidyResult.before.content"
            :source-title="entryTitle"
            :source-realms="resolvedEntryRealms"
            :existing-credentials="existingCredentials"
            compact
            :disabled="applying || staging || refreshingVersion"
            @locate="onLocateTidyWarning"
            @convert="onConvertTidyWarning"
          />

          <p v-if="!tidyResult.needed && tidyResult.secretWarnings?.length" class="reason-line">
            {{ tidyResult.reason }}
          </p>
          <EmptyState
            v-else-if="!tidyResult.needed"
            :icon="icons.shieldCheck"
            tone="success"
            :title="t('memories.tidy.alreadyCleanTitle')"
            :description="tidyResult.reason"
          />

          <template v-else>
            <p class="reason-line">{{ tidyResult.reason }}</p>

            <div v-if="tidyResult.preCleanedFixes.length" class="fix-strip">
              <span class="strip-label">
                <UIcon :name="icons.shieldCheck" class="k-icon-13" aria-hidden="true" />
                <span>{{ t('memories.tidy.preCleanedLabel') }}</span>
              </span>
              <span v-for="fix in tidyResult.preCleanedFixes" :key="fix" class="k-tag">
                <UIcon
                  :name="hygieneFixIcons[fix]"
                  class="k-icon-12 k-icon-muted"
                  aria-hidden="true"
                />
                <span>{{ hygieneFixLabels[fix] }}</span>
              </span>
            </div>

            <div class="partial-bar" role="group" :aria-label="t('memories.tidy.selectPartsAria')">
              <span class="strip-label">
                <UIcon :name="icons.listChecks" class="k-icon-13" aria-hidden="true" />
                <span>{{ t('memories.tidy.selectPartsLabel') }}</span>
              </span>
              <div class="partial-checks">
                <UCheckbox
                  v-for="item in partChecks"
                  :key="item.key"
                  v-model="parts[item.key]"
                  size="sm"
                  :label="item.label"
                  :disabled="applying || staging || refreshingVersion"
                  class="part-check"
                  :ui="PART_CHECK_UI"
                />
              </div>
            </div>

            <div v-if="tidyDiff.title && parts.title" class="k-compare-strip">
              <span class="strip-label">{{ t('memories.tidy.compareTitleLabel') }}</span>
              <span class="k-compare-old">{{ tidyResult.before.title }}</span>
              <UIcon :name="icons.inherits" class="k-icon-13 compare-arrow" aria-hidden="true" />
              <span class="k-compare-new">{{ tidyResult.proposed.title }}</span>
            </div>

            <div v-if="tidyDiff.summary && parts.summary" class="k-callout summary-box">
              <span class="strip-label">
                <UIcon :name="icons.summary" class="k-icon-13" aria-hidden="true" />
                <span>{{
                  tidyResult.proposed.summary?.trim()
                    ? t('memories.tidy.proposedSummaryLabel')
                    : t('memories.tidy.clearSummaryLabel')
                }}</span>
              </span>
              <p v-if="tidyResult.proposed.summary?.trim()" class="summary-text">
                {{ tidyResult.proposed.summary }}
              </p>
              <p v-else-if="tidyResult.before.summary?.trim()" class="summary-cleared">
                <span class="k-compare-old">{{ tidyResult.before.summary }}</span>
              </p>
            </div>

            <div v-if="tidyDiff.topics && parts.topics" class="k-compare-strip">
              <span class="strip-label">
                <UIcon :name="icons.topic" class="k-icon-13" aria-hidden="true" />
                <span>{{ t('memories.tidy.compareTopicsLabel') }}</span>
              </span>
              <span class="k-compare-old">
                {{
                  tidyResult.before.topics.length
                    ? tidyResult.before.topics.join(t('memories.tidy.listSep'))
                    : t('memories.tidy.topicsUnset')
                }}
              </span>
              <UIcon :name="icons.inherits" class="k-icon-13 compare-arrow" aria-hidden="true" />
              <span class="k-compare-new">
                {{
                  tidyResult.proposed.topics.length
                    ? tidyResult.proposed.topics.join(t('memories.tidy.listSep'))
                    : t('memories.tidy.topicsCleared')
                }}
              </span>
            </div>

            <div v-if="tidyDiff.disclosure && parts.disclosure" class="k-callout summary-box">
              <span class="strip-label">
                <UIcon :name="icons.trigger" class="k-icon-13" aria-hidden="true" />
                <span>{{
                  tidyResult.proposed.disclosure?.trim()
                    ? t('memories.tidy.proposedRecallCueLabel')
                    : t('memories.tidy.clearRecallCueLabel')
                }}</span>
              </span>
              <p v-if="tidyResult.proposed.disclosure?.trim()" class="summary-text">
                {{ tidyResult.proposed.disclosure }}
              </p>
              <p v-else-if="tidyResult.before.disclosure?.trim()" class="summary-cleared">
                <span class="k-compare-old">{{ tidyResult.before.disclosure }}</span>
              </p>
            </div>

            <div
              v-if="tidyDiff.content && parts.content"
              class="k-guard tabular-nums"
              :class="
                tidyDiff.missingRefs
                  ? 'is-err'
                  : tidyResult.integrity.severeShrink
                    ? 'is-warn'
                    : 'is-ok'
              "
            >
              <span class="guard-status">
                <UIcon
                  :name="
                    tidyDiff.missingRefs
                      ? icons.shieldAlert
                      : tidyResult.integrity.severeShrink
                        ? icons.warning
                        : icons.check
                  "
                  class="k-icon-14"
                  aria-hidden="true"
                />
                {{ guardCopy.status }}
              </span>
              <span v-if="tidyDiff.showLinks" class="guard-meta">{{ guardCopy.links }}</span>
              <span v-if="tidyDiff.showCreds" class="guard-meta">{{ guardCopy.creds }}</span>
              <span v-if="lengthDelta" class="guard-meta">{{ guardCopy.length }}</span>
            </div>

            <DiffViewer
              v-if="tidyDiff.content && parts.content"
              ref="diffViewerRef"
              :before="tidyResult.before.content"
              :after="tidyResult.proposed.content"
              :context="3"
              :expand-step="10"
              max-height="26rem"
            />

            <details
              v-if="tidyDiff.archived && parts.content && parts.archivedNotes"
              class="k-disclosure archived-box"
            >
              <summary class="archived-head">
                <UIcon
                  :name="icons.chevronRight"
                  class="k-icon-13 k-icon-muted archived-chevron"
                  aria-hidden="true"
                />
                <UIcon :name="icons.history" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                <span>
                  {{
                    t('memories.tidy.archivedNotesHeading', {
                      count: tidyResult.proposed.archivedNotes.length,
                    })
                  }}
                </span>
              </summary>
              <ul class="k-disclosure-body archived-list">
                <li v-for="(item, idx) in tidyResult.proposed.archivedNotes" :key="idx">
                  <span v-if="item.occurredAt" class="archived-date font-mono">
                    {{ formatShort(item.occurredAt) }}
                  </span>
                  <span>{{ item.note }}</span>
                </li>
              </ul>
            </details>
          </template>
        </template>

        <!-- 模式 2：单条深度查重与关联 -->
        <template v-else-if="mode === 'cross_check' && crossResult">
          <div class="cross-meta tabular-nums">
            <span class="cross-meta-summary">
              <UIcon :name="icons.links" class="k-icon-14 k-icon-muted" aria-hidden="true" />
              <span>{{ crossCopy.summary }}</span>
              <span v-if="crossSuggestionGroups.related.length > 0" class="k-tag">
                <UIcon :name="icons.updateDoc" class="k-icon-12 k-icon-muted" aria-hidden="true" />
                <span>{{ crossCopy.relatedTag }}</span>
              </span>
            </span>
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              :icon="icons.refresh"
              :disabled="cardBusyId !== null"
              @click="runAction"
            >
              {{ t('memories.tidy.rescan') }}
            </UButton>
          </div>

          <NoteLine v-if="crossResult.warnings?.length" tone="warning" flush>
            {{ t('memories.tidy.crossPartialWarning') }}
            <template #detail>
              {{ crossResult.warnings.join(t('memories.tidy.warnSep')) }}
            </template>
          </NoteLine>

          <EmptyState
            v-if="!crossResult.suggestions.length"
            :icon="crossResult.warnings?.length ? icons.warning : icons.shieldCheck"
            :tone="crossResult.warnings?.length ? 'neutral' : 'success'"
            :title="crossCopy.emptyTitle"
            :description="crossCopy.emptyDesc"
          />

          <div v-else class="cross-groups">
            <section v-for="group in crossGroupsList" :key="group.key" class="cross-group">
              <div v-if="group.showHead" class="cross-group-head">
                <SectionHeading :title="group.title" :icon="group.icon" :level="3">
                  <template #hint>
                    <span class="k-count">
                      {{ t('memories.tidy.countInParens', { count: group.items.length }) }}
                    </span>
                  </template>
                </SectionHeading>
                <p v-if="group.desc" class="cross-group-desc">{{ group.desc }}</p>
              </div>
              <div class="space-y-4">
                <DreamSuggestionCard
                  v-for="item in group.items"
                  :key="item.id"
                  :suggestion="item"
                  :busy="cardBusyId === item.id"
                  :disabled="cardBusyId !== null && cardBusyId !== item.id"
                  @apply="onApplyCrossSuggestion"
                  @dismiss="onDismissCrossSuggestion"
                  @dirty-change="(d) => onCardDirtyChange(item.id, d)"
                  @credential-extracted="onCrossCredentialExtracted"
                />
              </div>
            </section>
          </div>
        </template>
      </div>
    </template>

    <template
      v-if="mode === 'tidy' && tidyResult?.needed && !loading && !loadError && !submitDeleted"
      #footer
    >
      <div class="drawer-foot">
        <UButton
          size="sm"
          color="neutral"
          variant="ghost"
          :icon="icons.refresh"
          :disabled="applying || staging || refreshingVersion"
          @click="runAction"
        >
          {{ t('memories.tidy.regenerate') }}
        </UButton>
        <div class="foot-actions">
          <UButton
            size="sm"
            color="neutral"
            variant="outline"
            :icon="icons.listChecks"
            :loading="staging"
            :disabled="applying || refreshingVersion || !anySelected"
            @click="submitSingleTidy(true)"
          >
            {{ t('memories.tidy.stageToOrganize') }}
          </UButton>
          <UButton
            size="sm"
            :icon="icons.check"
            :loading="applying"
            :disabled="staging || refreshingVersion || !anySelected"
            @click="submitSingleTidy(false)"
          >
            {{ t('memories.tidy.applyChanges') }}
          </UButton>
        </div>
      </div>
    </template>
  </USlideover>

  <ConsequenceModal
    :open="discardConfirmOpen"
    :title="
      hasDirtyCards ? t('memories.tidy.discardCardsTitle') : t('memories.tidy.discardPreviewTitle')
    "
    :consequences="
      hasDirtyCards
        ? [t('memories.tidy.discardCardsLine1'), t('memories.tidy.discardCardsLine2')]
        : [t('memories.tidy.discardPreviewLine1'), t('memories.tidy.discardPreviewLine2')]
    "
    :action="t('memories.tidy.discardAction')"
    :action-icon="icons.cancel"
    @confirm="confirmDiscardAndClose"
    @close="discardConfirmOpen = false"
  />

  <TypedCredentialCaptureModal
    v-model:open="captureState.open"
    :finding="captureState.finding"
    :warning="captureState.warning"
    :warning-index="captureState.warningIndex"
    :recommendation="captureState.recommendation"
    :queue-total="captureQueueTotal"
    :queue-index="captureState.processedCount"
    :has-next="captureHasNext"
    :source-content="tidyResult?.before.content ?? ''"
    :source-title="entryTitle"
    :source-realms="resolvedEntryRealms"
    :existing-credentials="existingCredentials"
    :has-master-key="hasMasterKey"
    :target-short-id="shortId"
    :expected-version="tidyResult?.baseVersion"
    :submit-handler="handleExtractEntryCredential"
    @completed="onTidySecretConverted"
  />
</template>

<style scoped>
.drawer-body,
.progress-panel,
.archived-list,
.cross-groups,
.cross-group,
.cross-group-head {
  display: flex;
  flex-direction: column;
}
.drawer-body {
  gap: 14px;
}
.progress-panel {
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-muted);
}
.progress-head,
.foot-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.progress-head {
  justify-content: space-between;
  gap: 12px;
}
.progress-title,
.strip-label,
.part-check,
.guard-status,
.cross-meta-summary {
  display: inline-flex;
  align-items: center;
}
.progress-title {
  gap: 6px;
  font-size: 14px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.reason-line {
  font-size: 14px;
  line-height: 1.6;
  color: var(--ui-text);
}
.fix-strip,
.partial-bar,
.cross-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 8px 12px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
  font-size: 13px;
}
.cross-meta {
  justify-content: space-between;
  color: var(--ui-text-toned);
}
.strip-label {
  gap: 4px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.partial-checks {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
}
.compare-arrow {
  color: var(--ui-text-dimmed);
}
.summary-box {
  padding: 8px 12px;
}
.summary-text,
.summary-cleared {
  margin-top: 2px;
  font-size: 13px;
  line-height: 1.6;
}
.guard-status {
  gap: 5px;
  font-weight: 500;
}
.k-guard.is-ok .guard-status {
  color: var(--ui-success);
}
.k-guard.is-ok .guard-meta,
.k-guard.is-warn .guard-meta {
  color: var(--ui-text-muted);
}
.archived-box {
  font-size: 13px;
}
.archived-head {
  flex-wrap: nowrap;
  justify-content: flex-start;
  gap: 5px;
  padding: 7px 12px;
  color: var(--ui-text-toned);
}
.archived-chevron {
  transition: transform 150ms ease;
}
.archived-box[open] .archived-chevron {
  transform: rotate(90deg);
}
.archived-list {
  gap: 6px;
  padding: 8px 12px 10px;
}
.archived-date {
  margin-right: 8px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.cross-meta-summary {
  flex-wrap: wrap;
  gap: 6px 8px;
}
.cross-groups {
  gap: 20px;
}
.cross-group {
  gap: 12px;
}
.cross-group-head {
  gap: 6px;
}
.cross-group-desc {
  font-size: 13px;
  line-height: 1.55;
  color: var(--ui-text-muted);
}
.drawer-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
}
@media (pointer: coarse) {
  .part-check {
    min-height: 36px;
  }
}
</style>
