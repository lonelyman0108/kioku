<script setup lang="ts">
import {
  BOOT_MODES,
  CHANGE_SUMMARY_MAX,
  ChangeSummary,
  checkCaptureIntegrity,
  DISCLOSURE_MAX,
  Disclosure,
  effectiveBootMode,
  ENTRY_SUMMARY_MAX,
  ENTRY_TITLE_MAX,
  EntrySummary,
  EntryTitle,
  extractCredentialPlaceholders,
  extractTargetShortIds,
  localizeContractMessage,
  mergeFallbackTopics,
  normalizeSlugList,
  REVISABLE_DREAM_KINDS,
  REVISE_INSTRUCTION_MAX,
  type ApplySuggestionRequest,
  type BootMode,
  type CaptureIntegrity,
  type DreamSuggestionKind,
  type DreamSuggestionSyncState,
  type DreamSuggestionView,
  type ReviseSuggestionRequest,
} from '@kioku/contracts'
import type { DropdownMenuItem } from '@nuxt/ui'
import { useToast } from '@nuxt/ui/composables'
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { confirmDiscardDraft, DISCARD_DRAFT_OPTIONS } from '../composables/unsavedChanges'
import { useSession } from '../composables/useSession'
import { useViewport } from '../composables/useViewport'
import { localizeSecretMatchLabel, replaceMatchAtRange } from '../credentials'
import { isTitleOnlyTidy } from '../diff'
import { activeLocale, intlLocale, t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import { isImeComposing } from '../keyboard'
import {
  bootModeDescriptions,
  bootModeIcons,
  bootModeLabels,
  dreamKindIcons,
  dreamKindLabels,
  dreamSyncStateIcons,
  dreamSyncStateLabels,
  dreamSyncStateShortLabels,
  entryKindLabels,
  envDisplayName,
} from '../labels'
import {
  buildEditedSuggestionPayload,
  hasSuggestionVersionDrift,
  resolveInitialEditBootMode,
} from '../organize'
import { entryRoute } from '../routes'
import { runtimeName } from '../runtimes'
import { findSecretMatches, type SecretMatch } from '../secretHint'
import { formatRelative, formatShort, formatShortRange, formatTime } from '../time'
import ConsequenceModal from './ConsequenceModal.vue'
import InlineCredentialCaptureModal, {
  type InlineCredentialSavedPayload,
} from './InlineCredentialCaptureModal.vue'
import SceneScopePicker, { type SceneScopeValue } from './SceneScopePicker.vue'
import SecretAlertBox from './SecretAlertBox.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import DiffViewer, {
  readSessionDiffLayout,
  writeSessionDiffLayout,
  type DiffLayoutMode,
} from './ui/DiffViewer.vue'
import NoteLine from './ui/NoteLine.vue'
import WikiText from './ui/WikiText.vue'

const props = withDefaults(
  defineProps<{
    suggestion: DreamSuggestionView
    busy: boolean
    disabled?: boolean
    layout?: 'card' | 'inspector'
    riskLevel?: 'high' | 'medium' | 'safe'
    position?: number
    totalCount?: number
    showBack?: boolean
    fullscreen?: boolean
    hasPrev?: boolean
    hasNext?: boolean
    relatedSuggestions?: readonly {
      id: string
      kind: DreamSuggestionKind
      syncState?: DreamSuggestionSyncState | undefined
    }[]
  }>(),
  {
    disabled: false,
    layout: 'card',
    riskLevel: 'medium',
    position: 0,
    totalCount: 0,
    showBack: false,
    fullscreen: false,
    hasPrev: false,
    hasNext: false,
    relatedSuggestions: () => [],
  },
)

const emit = defineEmits<{
  apply: [id: string, body: ApplySuggestionRequest]
  dismiss: [id: string]
  back: []
  prev: []
  next: []
  toggleFullscreen: []
  dirtyChange: [dirty: boolean]
  selectRelated: [id: string]
  recalculate: []
}>()

const editing = ref(false)
const isInspector = computed(() => props.layout === 'inspector')
const viewport = useViewport()
const isSmallPhone = computed(() => viewport.value.width < 768)
const isCompactReview = computed(() => viewport.value.height <= 760 || viewport.value.width < 840)
const diffLayout = ref<DiffLayoutMode>(readSessionDiffLayout('unified'))
watch(diffLayout, (mode) => {
  writeSessionDiffLayout(mode)
})
const inspectorDiffRef = ref<InstanceType<typeof DiffViewer> | null>(null)
const workbenchScrollRef = ref<HTMLElement | null>(null)
const revisePreviewRef = ref<HTMLElement | null>(null)
const isSplitDiffActive = computed(
  () => diffLayout.value === 'split' && Boolean(inspectorDiffRef.value?.canSplit),
)
const metaPreviewOpen = ref(false)
const reasonExpanded = ref(false)
const secretDetailExpanded = ref(false)
const showEditLatestDiff = ref(false)

interface PendingSecretApplyConfirm {
  id: string
  body: ApplySuggestionRequest
  count: number
  labels: string[]
}
const pendingSecretConfirm = ref<PendingSecretApplyConfirm | null>(null)

const syncState = computed<DreamSuggestionSyncState>(() => props.suggestion.syncState ?? 'fresh')
const showSyncPill = computed(() => syncState.value !== 'fresh')
const isTargetDeleted = computed(() => syncState.value === 'target_deleted')
const isConflicted = computed(() => syncState.value === 'conflicted')
const isAlreadySatisfied = computed(() => syncState.value === 'already_satisfied')
const hasVersionDrift = computed(() => hasSuggestionVersionDrift(props.suggestion))

const fmtNum = (n: number) => n.toLocaleString(intlLocale.value)
const titleWithId = (title: string, shortId: string) =>
  t('organize.card.titleWithId', { title, shortId })
const charCountText = (len: number) => t('organize.card.charCount', { count: fmtNum(len) })
const selectLinkAria = (link: { targetTitle?: string | null; targetShortId: string }) =>
  t('organize.card.selectLinkAria', { target: link.targetTitle || link.targetShortId })
const anchorSectionText = (heading: string) => t('organize.card.anchorSection', { heading })
const partCheckUi = {
  root: 'items-center',
  wrapper: 'w-auto',
  label:
    'text-[13px]/5 cursor-pointer pointer-coarse:min-h-9 pointer-coarse:inline-flex pointer-coarse:items-center',
}

const riskBadge = computed(() => {
  if (props.riskLevel === 'high') {
    return { label: t('organize.card.riskHigh'), icon: icons.lock }
  }
  if (props.riskLevel === 'safe') {
    return { label: t('organize.card.riskSafe'), icon: icons.shieldCheck }
  }
  return { label: t('organize.card.riskMedium'), icon: icons.reveal }
})

const riskTagClass = computed(() => {
  if (props.riskLevel === 'high') return 'is-err'
  if (props.riskLevel === 'safe') return 'is-ok'
  return 'is-warn'
})

const syncStateTagClasses: Record<DreamSuggestionSyncState, string> = {
  fresh: '',
  replayable: 'is-info',
  already_satisfied: 'is-ok',
  conflicted: 'is-warn',
  target_deleted: 'is-err',
}
const syncTagClass = computed(() => syncStateTagClasses[syncState.value])

const { me } = useSession()
const hasChatModel = computed(() => Boolean(me.data.value?.hasChatModel))
const isRevisableKind = computed(() =>
  (REVISABLE_DREAM_KINDS as readonly string[]).includes(props.suggestion.kind),
)
const showReviseBar = computed(
  () => isRevisableKind.value && hasChatModel.value && !isTargetDeleted.value,
)

const reviseInstruction = ref('')
const reviseBusy = ref(false)
const reviseError = ref<string | null>(null)
const revisedReason = ref<string | null>(null)
const revisedEntryVersions = ref<number[] | null>(null)
const showRevisedDiff = ref(true)
let reviseController: AbortController | null = null

function abortRevise() {
  if (reviseController) {
    reviseController.abort()
    reviseController = null
  }
}

onBeforeUnmount(() => {
  abortRevise()
  captureTarget.value = null
})

const baseEntry = computed(() => {
  if (props.suggestion.keepId) {
    return (
      props.suggestion.entries.find((e) => e.id === props.suggestion.keepId) ??
      props.suggestion.entries[0] ??
      null
    )
  }
  return props.suggestion.entries[0] ?? null
})

const mergedSourceEntries = computed(() => {
  if (props.suggestion.kind !== 'merge_duplicates' || !baseEntry.value) return []
  return props.suggestion.entries.filter((e) => e.id !== baseEntry.value!.id)
})

const displayTitle = computed(() => {
  const proposed = props.suggestion.proposedTitle?.trim()
  const base = baseEntry.value?.title
  const fallback = t('organize.card.untitledMemory')
  return props.suggestion.kind === 'distill_episode'
    ? proposed || base || fallback
    : base || proposed || fallback
})

const knownTitles = computed<ReadonlyMap<string, { title: string }> | null>(() => {
  const map = new Map<string, { title: string }>()
  for (const entry of props.suggestion.entries) {
    if (entry.title) map.set(entry.shortId, { title: entry.title })
  }
  for (const link of props.suggestion.proposedLinks ?? []) {
    if (link.targetTitle) map.set(link.targetShortId, { title: link.targetTitle })
  }
  return map.size > 0 ? map : null
})

// 规范与精简建议的分项勾选状态
const parts = reactive({
  title: true,
  summary: true,
  topics: true,
  disclosure: true,
  content: true,
})

// 补全双链建议的逐条勾选列表
const selectedLinkShortIds = ref<string[]>([])
const captureModalOpen = ref(false)
const captureTarget = ref<SecretMatch | null>(null)

watch(
  () => props.suggestion.id,
  () => {
    abortRevise()
    parts.title = true
    parts.summary = true
    parts.topics = true
    parts.disclosure = true
    parts.content = true
    selectedLinkShortIds.value = (props.suggestion.proposedLinks ?? []).map((l) => l.targetShortId)
    editing.value = false
    metaPreviewOpen.value = false
    reasonExpanded.value = false
    secretDetailExpanded.value = false
    reviseInstruction.value = ''
    reviseBusy.value = false
    reviseError.value = null
    revisedReason.value = null
    revisedEntryVersions.value = null
    showRevisedDiff.value = true
    showEditLatestDiff.value = false
    captureModalOpen.value = false
    captureTarget.value = null
    pendingSecretConfirm.value = null
  },
  { immediate: true },
)

const isTidy = computed(() => props.suggestion.kind === 'tidy')
const isLinkEntries = computed(() => props.suggestion.kind === 'link_entries')
const isAdjustBootMode = computed(() => props.suggestion.kind === 'adjust_boot_mode')
const isMergeDuplicates = computed(() => props.suggestion.kind === 'merge_duplicates')
const isMarkStale = computed(() => props.suggestion.kind === 'mark_stale')
const isDistillEpisode = computed(() => props.suggestion.kind === 'distill_episode')
const isUpdate = computed(() => props.suggestion.kind === 'update')

// 计算直接应用时实际落库的适用场景，与服务端应用时的继承回退口径一致（显式 [] 表示主动放宽该维度）
const effectiveScope = computed<SceneScopeValue>(() => {
  const s = props.suggestion
  const base = baseEntry.value
  if (s.kind === 'distill_episode') {
    const fallbackRealms = base?.realms.length
      ? base.realms
      : normalizeSlugList(s.entries.flatMap((e) => e.realms))
    return {
      envs: s.proposedEnvs !== null ? [...s.proposedEnvs] : [...(base?.envs ?? [])],
      realms: s.proposedRealms?.length ? [...s.proposedRealms] : [...fallbackRealms],
      projects: s.proposedProjects !== null ? [...s.proposedProjects] : [...(base?.projects ?? [])],
      runtimes: s.proposedRuntimes !== null ? [...s.proposedRuntimes] : [],
    }
  }
  if (s.kind === 'merge_duplicates') {
    return {
      envs:
        s.proposedEnvs !== null
          ? [...s.proposedEnvs]
          : normalizeSlugList(s.entries.flatMap((e) => e.envs)),
      realms: [...(base?.realms ?? [])],
      projects:
        s.proposedProjects !== null
          ? [...s.proposedProjects]
          : normalizeSlugList(s.entries.flatMap((e) => e.projects)),
      runtimes:
        s.proposedRuntimes !== null
          ? [...s.proposedRuntimes]
          : normalizeSlugList(s.entries.flatMap((e) => e.runtimes)),
    }
  }
  if (s.kind === 'update' || s.kind === 'tidy') {
    return {
      envs: s.proposedEnvs !== null ? [...s.proposedEnvs] : [...(base?.envs ?? [])],
      realms: s.proposedRealms?.length ? [...s.proposedRealms] : [...(base?.realms ?? [])],
      projects: s.proposedProjects !== null ? [...s.proposedProjects] : [...(base?.projects ?? [])],
      runtimes: s.proposedRuntimes !== null ? [...s.proposedRuntimes] : [...(base?.runtimes ?? [])],
    }
  }
  return {
    envs: [...(base?.envs ?? [])],
    realms: [...(base?.realms ?? [])],
    projects: [...(base?.projects ?? [])],
    runtimes: [...(base?.runtimes ?? [])],
  }
})

const effectiveTopics = computed<string[]>(() => {
  const s = props.suggestion
  const base = baseEntry.value
  if (s.proposedTopics !== null) return [...s.proposedTopics]
  if (s.kind === 'distill_episode') return []
  if (s.kind === 'merge_duplicates') {
    return mergeFallbackTopics(
      base?.topics ?? [],
      s.entries.map((e) => e.topics),
    )
  }
  return [...(base?.topics ?? [])]
})

const hasTopicsChange = computed(() => {
  const s = props.suggestion
  if (s.kind === 'distill_episode' || s.proposedTopics === null || !baseEntry.value) return false
  const before = normalizeSlugList(baseEntry.value.topics)
  const proposed = normalizeSlugList(s.proposedTopics)
  return before.length !== proposed.length || before.some((v, i) => v !== proposed[i])
})

const widenedScopeLabels = computed<string[]>(() => {
  const s = props.suggestion
  const base = baseEntry.value
  if (!base || isMarkStale.value || isLinkEntries.value || isAdjustBootMode.value) return []
  const labels: string[] = []
  const baseProjects = isMergeDuplicates.value
    ? normalizeSlugList(s.entries.flatMap((e) => e.projects))
    : base.projects
  const baseEnvs = isMergeDuplicates.value
    ? normalizeSlugList(s.entries.flatMap((e) => e.envs))
    : base.envs
  const baseRuntimes = isMergeDuplicates.value
    ? normalizeSlugList(s.entries.flatMap((e) => e.runtimes))
    : base.runtimes
  if (s.proposedProjects !== null && s.proposedProjects.length === 0 && baseProjects.length > 0) {
    labels.push(t('organize.card.widenedProjects'))
  }
  if (s.proposedEnvs !== null && s.proposedEnvs.length === 0 && baseEnvs.length > 0) {
    labels.push(t('organize.card.widenedEnvs'))
  }
  if (s.proposedRuntimes !== null && s.proposedRuntimes.length === 0 && baseRuntimes.length > 0) {
    labels.push(t('organize.card.widenedRuntimes'))
  }
  return labels
})

const distillBootMode = computed<BootMode | null>(() => {
  if (!isDistillEpisode.value) return null
  const mode = props.suggestion.proposedBootMode
  return mode && mode !== 'none' ? mode : null
})

const effectiveDisclosure = computed<string | null>(() => {
  if (isMarkStale.value || isLinkEntries.value || isAdjustBootMode.value) {
    return baseEntry.value?.disclosure?.trim() || null
  }
  const proposed = props.suggestion.proposedDisclosure?.trim()
  if (proposed) return proposed
  if (isDistillEpisode.value) return null
  return baseEntry.value?.disclosure?.trim() || null
})

const isProposedDisclosureNew = computed(() => {
  const proposed = props.suggestion.proposedDisclosure?.trim()
  if (!proposed) return false
  if (isDistillEpisode.value) return true
  return proposed !== (baseEntry.value?.disclosure?.trim() ?? '')
})

const sourceDeviceKeys = computed(() => {
  const seen = new Set<string>()
  const list: string[] = []
  for (const entry of props.suggestion.entries) {
    const key = entry.deviceKey?.trim()
    if (key && !seen.has(key)) {
      seen.add(key)
      list.push(key)
    }
  }
  return list
})

const sourceEpisodeProvenance = computed(() => {
  const episodes = props.suggestion.entries.filter((e) => e.kind === 'episode')
  if (episodes.length < 2) return null
  const projects = normalizeSlugList(episodes.flatMap((e) => e.projects))
  const dateRange = formatShortRange(episodes.map((e) => e.updatedAt))
  return {
    episodeCount: episodes.length,
    projects,
    dateRange,
  }
})

interface ScopeTagGroup {
  key: 'envs' | 'projects' | 'realms' | 'runtimes'
  label: string
  icon: string
  items: string[]
}

const scopeTagGroups = computed<ScopeTagGroup[]>(() => {
  const s = effectiveScope.value
  const defs: ScopeTagGroup[] = [
    {
      key: 'envs',
      label: t('organize.card.scopeEnv'),
      icon: icons.env,
      items: s.envs.map(envDisplayName),
    },
    {
      key: 'projects',
      label: t('organize.card.scopeProject'),
      icon: icons.project,
      items: s.projects,
    },
    { key: 'realms', label: t('organize.card.scopeRealm'), icon: icons.realm, items: s.realms },
    {
      key: 'runtimes',
      label: t('organize.card.scopeRuntime'),
      icon: icons.terminal,
      items: s.runtimes.map(runtimeName),
    },
  ]
  return defs.filter((g) => g.items.length > 0)
})

const hasBootModeChange = computed(() => {
  const proposed = props.suggestion.proposedBootMode
  if (!proposed) return false
  if (isDistillEpisode.value) return proposed !== 'none'
  if (!baseEntry.value) return false
  return proposed !== effectiveBootMode(baseEntry.value)
})

const hasProposedMeta = computed(() =>
  Boolean(
    props.suggestion.proposedEnvs !== null ||
    props.suggestion.proposedRealms?.length ||
    props.suggestion.proposedProjects !== null ||
    props.suggestion.proposedRuntimes !== null ||
    (isDistillEpisode.value && props.suggestion.proposedTopics?.length) ||
    (props.suggestion.proposedDisclosure?.trim() && (!isTidy.value || parts.disclosure)) ||
    distillBootMode.value ||
    hasBootModeChange.value,
  ),
)

const showScopeReview = computed(() => {
  if (isMarkStale.value || isLinkEntries.value || isAdjustBootMode.value) return false
  return (
    isDistillEpisode.value ||
    isUpdate.value ||
    isMergeDuplicates.value ||
    hasProposedMeta.value ||
    sourceDeviceKeys.value.length > 0
  )
})
const bootModeChoices = computed(() =>
  BOOT_MODES.map((value) => ({
    value,
    label: bootModeLabels[value],
    icon: bootModeIcons[value],
  })),
)

const selectedProposedLinks = computed(() =>
  (props.suggestion.proposedLinks ?? []).filter((l) =>
    selectedLinkShortIds.value.includes(l.targetShortId),
  ),
)

function toggleProposedLink(shortId: string) {
  if (selectedLinkShortIds.value.includes(shortId)) {
    selectedLinkShortIds.value = selectedLinkShortIds.value.filter((s) => s !== shortId)
  } else {
    selectedLinkShortIds.value = [...selectedLinkShortIds.value, shortId]
  }
}

const hasTitleChange = computed(() => {
  if (isDistillEpisode.value) return false
  const proposed = props.suggestion.proposedTitle?.trim() ?? ''
  return Boolean(proposed && baseEntry.value && proposed !== baseEntry.value.title)
})

const hasSummaryChange = computed(() => {
  const proposed = props.suggestion.proposedSummary
  if (proposed === undefined || proposed === null) return false
  return proposed.trim() !== (baseEntry.value?.summary?.trim() ?? '')
})

const isClearingSummary = computed(
  () =>
    hasSummaryChange.value &&
    Boolean(baseEntry.value?.summary?.trim()) &&
    !props.suggestion.proposedSummary?.trim(),
)

const hasContentChange = computed(() =>
  Boolean(
    props.suggestion.proposedContent &&
    baseEntry.value &&
    props.suggestion.proposedContent !== baseEntry.value.content,
  ),
)

const hasArchivedNotes = computed(() => Boolean(props.suggestion.archivedNotes?.length))

const showPartialChecks = computed(
  () =>
    isTidy.value &&
    Boolean(baseEntry.value) &&
    (hasTitleChange.value ||
      hasSummaryChange.value ||
      hasTopicsChange.value ||
      isProposedDisclosureNew.value ||
      hasContentChange.value ||
      hasArchivedNotes.value),
)

const anyPartSelected = computed(() => {
  if (isLinkEntries.value) return selectedLinkShortIds.value.length > 0
  if (!showPartialChecks.value) return true
  return (
    (hasTitleChange.value && parts.title) ||
    (hasSummaryChange.value && parts.summary) ||
    (hasTopicsChange.value && parts.topics) ||
    (isProposedDisclosureNew.value && parts.disclosure) ||
    ((hasContentChange.value || hasArchivedNotes.value) && parts.content)
  )
})

const draft = reactive({
  title: '',
  summary: '',
  content: '',
  disclosure: '',
  changeSummary: '',
  applyArchivedNotes: true,
  topics: [] as string[],
  bootMode: 'none' as BootMode,
})
const draftScope = ref<SceneScopeValue>({ envs: [], realms: [], projects: [], runtimes: [] })
const initialEditSnapshot = ref('')
const initialEditContent = ref('')

function serializeDraftSnapshot(): string {
  return JSON.stringify({
    title: draft.title,
    summary: draft.summary,
    content: draft.content,
    disclosure: draft.disclosure,
    changeSummary: draft.changeSummary,
    applyArchivedNotes: draft.applyArchivedNotes,
    topics: draft.topics,
    bootMode: draft.bootMode,
    scope: draftScope.value,
  })
}

const hasUnsavedDraft = computed(
  () =>
    editing.value &&
    (revisedReason.value !== null || serializeDraftSnapshot() !== initialEditSnapshot.value),
)

watch(
  hasUnsavedDraft,
  (dirty) => {
    emit('dirtyChange', dirty)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  emit('dirtyChange', false)
})

function openEditor() {
  const s = props.suggestion
  const base = baseEntry.value
  const preferLatestBaseContent =
    hasVersionDrift.value &&
    syncState.value === 'replayable' &&
    Boolean(base) &&
    (s.proposedContent === null || isTitleOnlyTidy(s))
  draft.title = s.proposedTitle ?? base?.title ?? ''
  draft.summary = s.proposedSummary ?? base?.summary ?? ''
  draft.content = preferLatestBaseContent
    ? base!.content
    : (s.proposedContent ?? base?.content ?? '')
  draft.disclosure = effectiveDisclosure.value ?? ''
  draft.changeSummary = s.proposedChangeSummary ?? ''
  draft.applyArchivedNotes = Boolean(s.archivedNotes?.length)
  draft.topics = [...effectiveTopics.value]
  draft.bootMode = resolveInitialEditBootMode(s)
  draftScope.value = {
    envs: [...effectiveScope.value.envs],
    realms: [...effectiveScope.value.realms],
    projects: [...effectiveScope.value.projects],
    runtimes: [...effectiveScope.value.runtimes],
  }
  initialEditContent.value = draft.content
  initialEditSnapshot.value = serializeDraftSnapshot()
  showEditLatestDiff.value = false
  editing.value = true
}

function loadLatestBaseContent() {
  const base = baseEntry.value
  if (!base) return
  draft.content = base.content
  toast.add({ title: t('organize.card.toastLoadedLatest'), color: 'neutral' })
}

function discardDraft() {
  abortRevise()
  reviseBusy.value = false
  editing.value = false
  revisedReason.value = null
  revisedEntryVersions.value = null
  reviseError.value = null
  showRevisedDiff.value = true
  showEditLatestDiff.value = false
  captureModalOpen.value = false
  captureTarget.value = null
  pendingSecretConfirm.value = null
  initialEditContent.value = ''
  initialEditSnapshot.value = ''
}

function closeEditor() {
  if (props.busy || props.disabled || reviseBusy.value) return
  editing.value = false
  revisedReason.value = null
  revisedEntryVersions.value = null
  reviseError.value = null
  showEditLatestDiff.value = false
}

async function requestCloseEditor() {
  if (!editing.value || props.busy || props.disabled || reviseBusy.value) return
  if (hasUnsavedDraft.value && !(await confirmDiscardDraft(DISCARD_DRAFT_OPTIONS))) return
  if (!editing.value || props.busy || props.disabled || reviseBusy.value) return
  closeEditor()
}

function cancelRevise() {
  if (!reviseBusy.value) return
  abortRevise()
  reviseBusy.value = false
  reviseError.value = null
  toast.add({ title: t('organize.card.toastCancelledRevise'), color: 'neutral' })
}

async function scrollToRevisePreview() {
  await nextTick()
  const preview = revisePreviewRef.value
  if (!preview) return
  const scroller = workbenchScrollRef.value
  if (scroller && scroller.scrollHeight > scroller.clientHeight + 1) {
    const scrollerRect = scroller.getBoundingClientRect()
    const previewRect = preview.getBoundingClientRect()
    const targetTop = Math.max(0, scroller.scrollTop + (previewRect.top - scrollerRect.top) - 16)
    if (typeof scroller.scrollTo === 'function') {
      scroller.scrollTo({ top: targetTop, behavior: 'smooth' })
    } else {
      scroller.scrollTop = targetTop
    }
    return
  }
  preview.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}

async function submitRevise() {
  const instruction = reviseInstruction.value.trim()
  if (!instruction || reviseBusy.value || props.busy || props.disabled || !showReviseBar.value) {
    return
  }
  abortRevise()
  const controller = new AbortController()
  reviseController = controller
  reviseBusy.value = true
  reviseError.value = null

  const body: ReviseSuggestionRequest = {
    instruction,
    ...(editing.value
      ? {
          ...(draft.title.trim() ? { title: draft.title.trim() } : {}),
          summary: draft.summary.replace(/[\r\n]+/g, ' ').trim() || null,
          ...(draft.content.trim() ? { content: draft.content } : {}),
          disclosure: draft.disclosure.trim() || null,
          ...(draft.changeSummary.trim() ? { changeSummary: draft.changeSummary.trim() } : {}),
          topics: draft.topics,
          envs: draftScope.value.envs,
          realms: draftScope.value.realms,
          projects: draftScope.value.projects,
          runtimes: draftScope.value.runtimes,
          bootMode: draft.bootMode,
        }
      : {}),
  }

  try {
    const res = await api.reviseInboxSuggestion(props.suggestion.id, body, controller.signal)
    if (reviseController !== controller) return
    if (!editing.value) openEditor()
    if (res.proposedTitle !== null) draft.title = res.proposedTitle
    draft.summary = res.proposedSummary ?? ''
    draft.content = res.proposedContent
    draft.disclosure = res.proposedDisclosure ?? ''
    if (res.proposedChangeSummary !== null) draft.changeSummary = res.proposedChangeSummary
    if (res.proposedTopics !== null) draft.topics = [...res.proposedTopics]
    if (res.proposedBootMode !== null) draft.bootMode = res.proposedBootMode
    draftScope.value = {
      envs: res.proposedEnvs !== null ? [...res.proposedEnvs] : [...draftScope.value.envs],
      realms: res.proposedRealms !== null ? [...res.proposedRealms] : [...draftScope.value.realms],
      projects:
        res.proposedProjects !== null ? [...res.proposedProjects] : [...draftScope.value.projects],
      runtimes:
        res.proposedRuntimes !== null ? [...res.proposedRuntimes] : [...draftScope.value.runtimes],
    }
    revisedReason.value = res.reason
    revisedEntryVersions.value = res.revisedEntryVersions ?? null
    showRevisedDiff.value = true
    showEditLatestDiff.value = false
    reviseInstruction.value = ''
    toast.add({ title: t('organize.card.toastRevisedDraft'), color: 'success' })
    void scrollToRevisePreview()
  } catch (err) {
    if (reviseController !== controller) return
    if (err instanceof Error && err.name === 'AbortError') return
    reviseError.value = err instanceof ApiError ? err.message : t('organize.card.reviseFailed')
  } finally {
    if (reviseController === controller) {
      reviseController = null
      reviseBusy.value = false
    }
  }
}

function onReviseKeydown(event: KeyboardEvent) {
  if (isImeComposing(event) || event.key !== 'Enter') return
  event.preventDefault()
  void submitRevise()
}

const reviseDiffBefore = computed(() => {
  if (isDistillEpisode.value) {
    return props.suggestion.proposedContent ?? baseEntry.value?.content ?? ''
  }
  return baseEntry.value?.content ?? ''
})

const effectiveProposedContent = computed<string | null>(() => {
  const s = props.suggestion
  if (s.kind === 'mark_stale' || s.kind === 'link_entries' || s.kind === 'adjust_boot_mode') {
    return null
  }
  if (s.kind === 'distill_episode') {
    return editing.value && revisedReason.value !== null ? draft.content : null
  }
  if (editing.value) return draft.content
  if (isTidy.value && !parts.content) return null
  return s.proposedContent
})

const integrity = computed<CaptureIntegrity | null>(() => {
  const base = baseEntry.value
  const next = effectiveProposedContent.value
  if (!base || next === null) return null
  if (props.suggestion.kind === 'distill_episode') {
    return checkCaptureIntegrity(reviseDiffBefore.value, next)
  }
  if (props.suggestion.kind === 'merge_duplicates' && props.suggestion.entries.length > 1) {
    // 合并场景汇总全部待合并记忆的引用集合（排除被合并记忆自身短 ID）
    const mergedSelfIds = new Set(props.suggestion.entries.map((e) => e.shortId))
    const linksBeforeSet = new Set<string>()
    const credsBeforeSet = new Set<string>()
    const credKey = (p: { slug: string; field: string | null }) =>
      p.field ? `${p.slug}#${p.field}` : p.slug
    for (const item of props.suggestion.entries) {
      for (const sid of extractTargetShortIds(item.content)) {
        if (!mergedSelfIds.has(sid)) linksBeforeSet.add(sid)
      }
      for (const cred of extractCredentialPlaceholders(item.content)) {
        credsBeforeSet.add(credKey(cred))
      }
    }
    const linksAfterSet = new Set(extractTargetShortIds(next))
    const credsAfterSet = new Set(extractCredentialPlaceholders(next).map(credKey))
    const missingLinks = [...linksBeforeSet].filter((id) => !linksAfterSet.has(id))
    const missingCreds = [...credsBeforeSet].filter((k) => !credsAfterSet.has(k))
    const severeShrink =
      base.content.length >= 200 && next.length < Math.floor(base.content.length * 0.5)
    return {
      intact: missingLinks.length === 0 && missingCreds.length === 0 && !severeShrink,
      linksBefore: linksBeforeSet.size,
      linksAfter: linksAfterSet.size,
      missingLinks,
      credsBefore: credsBeforeSet.size,
      credsAfter: credsAfterSet.size,
      missingCreds,
      severeShrink,
    }
  }
  return checkCaptureIntegrity(base.content, next)
})

const toast = useToast()
const suggestionSecretWarnings = computed(() => props.suggestion.secretWarnings ?? [])
const editSecretMatches = computed(() => (editing.value ? findSecretMatches(draft.content) : []))

watch(captureModalOpen, (visible) => {
  if (!visible) captureTarget.value = null
})

function openEditSecretCapture(match: SecretMatch) {
  captureTarget.value = match
  captureModalOpen.value = true
}

function onEditSecretSaved(payload: InlineCredentialSavedPayload) {
  const target = captureTarget.value
  captureTarget.value = null
  if (!target) return
  draft.content = replaceMatchAtRange(draft.content, target, payload.placeholder)
  toast.add({
    title: t('organize.card.toastSecretReplaced', { placeholder: payload.placeholder }),
    color: 'success',
  })
}

const editValidationProblem = computed(() => {
  if (!editing.value) return null
  const checks: [
    string,
    { safeParse: (v: string) => { success: boolean; error?: { issues: { message: string }[] } } },
    WebMessageKey,
  ][] = [
    [draft.title, EntryTitle, 'organize.card.invalidTitle'],
    [draft.summary, EntrySummary, 'organize.card.invalidSummary'],
    [draft.disclosure, Disclosure, 'organize.card.invalidDisclosure'],
    [draft.changeSummary, ChangeSummary, 'organize.card.invalidChangeSummary'],
  ]
  for (const [val, schema, fallback] of checks) {
    if (!val.trim()) continue
    const res = schema.safeParse(val)
    if (!res.success) {
      const msg = res.error?.issues[0]?.message
      return msg ? localizeContractMessage(msg, activeLocale.value) : t(fallback)
    }
  }
  return draft.content.trim() ? null : t('organize.card.emptyContent')
})

const hasLostRefs = computed(() =>
  Boolean(
    integrity.value &&
    (integrity.value.missingLinks.length > 0 || integrity.value.missingCreds.length > 0),
  ),
)

const isGuardNormal = computed(() =>
  Boolean(integrity.value && integrity.value.intact && !integrity.value.severeShrink),
)

const lengthDelta = computed(() => {
  const base = baseEntry.value
  const next = effectiveProposedContent.value
  if (!base || next === null) return null
  const before = base.content.length
  const after = next.length
  const delta = after - before
  const pct = before > 0 ? Math.round((delta / before) * 100) : 0
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : ''
  return {
    before,
    after,
    delta,
    pct,
    deltaText: `${sign}${Math.abs(pct)}%`,
  }
})

// 正常态隐藏 0 → 0 无信息量护栏项，只在有引用或存在异常时展示
const showLinksMetric = computed(() =>
  Boolean(
    integrity.value &&
    (!isGuardNormal.value || integrity.value.linksBefore > 0 || integrity.value.linksAfter > 0),
  ),
)

const showCredsMetric = computed(() =>
  Boolean(
    integrity.value &&
    (!isGuardNormal.value || integrity.value.credsBefore > 0 || integrity.value.credsAfter > 0),
  ),
)

const integrityMessage = computed(() => {
  const check = integrity.value
  if (!check) return null
  const sep = t('organize.card.listSep')
  const missing: string[] = []
  if (check.missingLinks.length) {
    missing.push(t('organize.card.integrityMissingLinks', { links: check.missingLinks.join(sep) }))
  }
  if (check.missingCreds.length) {
    missing.push(t('organize.card.integrityMissingCreds', { creds: check.missingCreds.join(sep) }))
  }
  if (missing.length) return missing.join(t('organize.card.clauseSep'))
  if (check.severeShrink) {
    return isTidy.value
      ? t('organize.card.integritySevereShrinkTidy')
      : t('organize.card.integritySevereShrink')
  }
  return t('organize.card.integrityIntact')
})

const hasDiffChanges = computed(() => {
  const next = effectiveProposedContent.value
  if (next === null) return false
  const before = baseEntry.value?.content ?? ''
  return before.replace(/\r\n/g, '\n') !== next.replace(/\r\n/g, '\n')
})

const currentBootMode = computed<BootMode>(() =>
  baseEntry.value ? effectiveBootMode(baseEntry.value) : 'none',
)

const indexPreviewSummary = computed(
  () => props.suggestion.proposedSummary?.trim() || baseEntry.value?.summary?.trim() || '',
)

const canRecalculate = computed(
  () =>
    isInspector.value &&
    isConflicted.value &&
    Boolean(baseEntry.value) &&
    baseEntry.value?.kind === 'entry' &&
    hasChatModel.value,
)

const syncBanner = computed<{
  tone: 'neutral' | 'success' | 'warning' | 'error'
  icon: string
  text: string
} | null>(() => {
  if (syncState.value === 'replayable') {
    return { tone: 'neutral', icon: icons.refresh, text: t('organize.card.syncReplayable') }
  }
  if (syncState.value === 'already_satisfied') {
    return {
      tone: 'success',
      icon: icons.checkCircle,
      text: t('organize.card.syncAlreadySatisfied'),
    }
  }
  if (syncState.value === 'conflicted') {
    let text = t('organize.card.syncConflictedDefault')
    if (canRecalculate.value && isRevisableKind.value) {
      text = t('organize.card.syncConflictedRecalcAndRevise')
    } else if (canRecalculate.value) {
      text = t('organize.card.syncConflictedRecalcOnly')
    } else if (isRevisableKind.value && hasChatModel.value) {
      text = t('organize.card.syncConflictedReviseOrEdit')
    } else if (!isMarkStale.value && !isLinkEntries.value) {
      text = t('organize.card.syncConflictedEditOnly')
    }
    return { tone: 'warning', icon: icons.warning, text }
  }
  if (syncState.value === 'target_deleted') {
    return { tone: 'error', icon: icons.remove, text: t('organize.card.syncTargetDeleted') }
  }
  return null
})

const primaryApplyLabel = computed(() => {
  if (isAlreadySatisfied.value) return t('organize.card.applyArchive')
  if (isMarkStale.value) return t('organize.card.applyMoveToTrash')
  if (isMergeDuplicates.value) return t('organize.card.applyMerge')
  if (isLinkEntries.value) {
    return t('organize.card.applySelectedLinks', { count: selectedLinkShortIds.value.length })
  }
  return isInspector.value ? t('organize.card.applyChanges') : t('organize.card.apply')
})

const primaryApplyIcon = computed(() =>
  isMarkStale.value ? icons.remove : isMergeDuplicates.value ? icons.merge : icons.check,
)

const deltaSectionTitle = computed(() => {
  if (editing.value) return t('organize.card.deltaEdit')
  if (isAdjustBootMode.value) return t('organize.card.deltaBoot')
  if (isLinkEntries.value) return t('organize.card.deltaLinks')
  if (isMergeDuplicates.value) return t('organize.card.deltaMerge')
  if (isTidy.value) return t('organize.card.deltaTidy')
  if (isDistillEpisode.value) return t('organize.card.deltaDistill')
  if (isMarkStale.value) return t('organize.card.deltaMarkStale')
  return t('organize.card.deltaUpdate')
})

const nonContentImpactNote = computed<string | null>(() => {
  if (integrity.value) return null
  if (isAdjustBootMode.value && baseEntry.value && props.suggestion.proposedBootMode) {
    const chars = fmtNum(baseEntry.value.content.length)
    if (currentBootMode.value === 'full' && props.suggestion.proposedBootMode === 'index') {
      return t('organize.card.impactBootDowngrade', { chars })
    }
    return t('organize.card.impactBootOnly')
  }
  if (isLinkEntries.value) {
    const count = selectedLinkShortIds.value.length
    return count === 1
      ? t('organize.card.impactLinksOne')
      : t('organize.card.impactLinks', { count })
  }
  if (isMarkStale.value) return t('organize.card.impactMarkStale')
  if (isDistillEpisode.value) {
    if (distillBootMode.value) {
      return t('organize.card.impactDistillWithBoot', {
        bootMode: bootModeLabels[distillBootMode.value],
      })
    }
    return t('organize.card.impactDistill')
  }
  return null
})

function submitApplyWithSecretCheck(
  id: string,
  body: ApplySuggestionRequest,
  source: 'direct' | 'edited',
) {
  if (source === 'direct') {
    if (
      suggestionSecretWarnings.value.length > 0 &&
      !isAlreadySatisfied.value &&
      !isMarkStale.value
    ) {
      pendingSecretConfirm.value = {
        id,
        body,
        count: suggestionSecretWarnings.value.length,
        labels: [...new Set(suggestionSecretWarnings.value.map((w) => w.label))],
      }
      return
    }
  } else if (editSecretMatches.value.length > 0) {
    pendingSecretConfirm.value = {
      id,
      body,
      count: editSecretMatches.value.length,
      labels: [...new Set(editSecretMatches.value.map((m) => localizeSecretMatchLabel(m.label)))],
    }
    return
  } else if (
    draft.content === initialEditContent.value &&
    suggestionSecretWarnings.value.length > 0 &&
    !isAlreadySatisfied.value &&
    !isMarkStale.value
  ) {
    pendingSecretConfirm.value = {
      id,
      body,
      count: suggestionSecretWarnings.value.length,
      labels: [...new Set(suggestionSecretWarnings.value.map((w) => w.label))],
    }
    return
  }
  emit('apply', id, body)
}

function confirmSecretApply() {
  const pending = pendingSecretConfirm.value
  if (!pending || props.busy || props.disabled) return
  pendingSecretConfirm.value = null
  emit('apply', pending.id, pending.body)
}

const secretConfirmConsequences = computed<string[]>(() => {
  const pending = pendingSecretConfirm.value
  if (!pending) return []
  const labels = pending.labels.join(t('organize.card.listSep'))
  const first = labels
    ? pending.count === 1
      ? t('organize.card.secretConfirmConsequence1LabeledOne', { labels })
      : t('organize.card.secretConfirmConsequence1Labeled', { count: pending.count, labels })
    : pending.count === 1
      ? t('organize.card.secretConfirmConsequence1One')
      : t('organize.card.secretConfirmConsequence1', { count: pending.count })
  return [first, t('organize.card.secretConfirmConsequence2')]
})

function applyDirect() {
  const s = props.suggestion
  const base = baseEntry.value
  if (isLinkEntries.value) {
    submitApplyWithSecretCheck(s.id, { proposedLinks: selectedProposedLinks.value }, 'direct')
    return
  }
  if (showPartialChecks.value && base) {
    const allChecked =
      (!hasTitleChange.value || parts.title) &&
      (!hasSummaryChange.value || parts.summary) &&
      (!hasTopicsChange.value || parts.topics) &&
      (!isProposedDisclosureNew.value || parts.disclosure) &&
      (!(hasContentChange.value || hasArchivedNotes.value) || parts.content)
    if (!allChecked) {
      const applyTitle = hasTitleChange.value && parts.title && Boolean(s.proposedTitle?.trim())
      const applySummary = hasSummaryChange.value && parts.summary
      const applyTopics = hasTopicsChange.value && parts.topics
      const applyDisclosure = isProposedDisclosureNew.value && parts.disclosure
      const applyContent = (hasContentChange.value || hasArchivedNotes.value) && parts.content
      let changeSummary: string | undefined
      if (applyContent && s.proposedChangeSummary?.trim()) {
        changeSummary = s.proposedChangeSummary.trim()
      } else {
        const appliedLabels: string[] = []
        if (applyTitle) appliedLabels.push(t('organize.card.partTitle'))
        if (applySummary) appliedLabels.push(t('organize.card.partSummary'))
        if (applyTopics) appliedLabels.push(t('organize.card.partTopics'))
        if (applyDisclosure) appliedLabels.push(t('organize.card.partDisclosure'))
        if (appliedLabels.length) changeSummary = appliedLabels.join(t('organize.card.changeJoin'))
      }
      const body: ApplySuggestionRequest = {
        title: applyTitle ? s.proposedTitle!.trim() : base.title,
        summary: applySummary ? s.proposedSummary?.trim() || null : (base.summary ?? null),
        ...(hasTopicsChange.value
          ? { topics: applyTopics ? [...(s.proposedTopics ?? base.topics)] : [...base.topics] }
          : {}),
        ...(isProposedDisclosureNew.value
          ? {
              disclosure: applyDisclosure
                ? s.proposedDisclosure?.trim() || null
                : (base.disclosure ?? null),
            }
          : {}),
        ...(hasContentChange.value && !applyContent ? { content: base.content } : {}),
        applyArchivedNotes: applyContent && hasArchivedNotes.value,
        ...(changeSummary ? { changeSummary } : {}),
      }
      submitApplyWithSecretCheck(s.id, body, 'direct')
      return
    }
  }
  submitApplyWithSecretCheck(s.id, {}, 'direct')
}

function applyEdited() {
  if (editValidationProblem.value) return
  const body = buildEditedSuggestionPayload(
    props.suggestion,
    {
      title: draft.title,
      summary: draft.summary,
      content: draft.content,
      disclosure: draft.disclosure,
      changeSummary: draft.changeSummary,
      applyArchivedNotes: draft.applyArchivedNotes,
      topics: draft.topics,
      envs: draftScope.value.envs,
      realms: draftScope.value.realms,
      projects: draftScope.value.projects,
      runtimes: draftScope.value.runtimes,
      bootMode: draft.bootMode,
    },
    {
      initialContent: initialEditContent.value,
      revisedEntryVersions: revisedEntryVersions.value,
    },
  )
  submitApplyWithSecretCheck(props.suggestion.id, body, 'edited')
}

// 存在场景放宽、疑似明文告警或常驻等级变动时，紧凑屏也不把元信息折叠到对比块下方，防止盲批
const hasHighRiskMetaChange = computed(
  () =>
    widenedScopeLabels.value.length > 0 ||
    suggestionSecretWarnings.value.length > 0 ||
    hasBootModeChange.value,
)

const compactDiffFirst = computed(
  () =>
    isCompactReview.value &&
    effectiveProposedContent.value !== null &&
    hasDiffChanges.value &&
    !hasHighRiskMetaChange.value,
)

const metaPreviewItems = computed<string[]>(() => {
  const labels: string[] = []
  if (isMergeDuplicates.value) {
    if (hasTitleChange.value && baseEntry.value) labels.push(t('organize.card.metaMergedTitle'))
    if (hasTopicsChange.value && baseEntry.value) labels.push(t('organize.card.fieldTopics'))
    if (isClearingSummary.value) labels.push(t('organize.card.metaClearingSummary'))
    else if (props.suggestion.proposedSummary?.trim()) labels.push(t('organize.card.summaryLabel'))
    if (hasBootModeChange.value) labels.push(t('organize.card.bootModeLabel'))
    if (showScopeReview.value) labels.push(t('organize.card.fieldScope'))
    if (showScopeReview.value && effectiveDisclosure.value) {
      labels.push(t('organize.card.disclosure'))
    }
    return labels
  }
  if (hasTitleChange.value && baseEntry.value && (!isTidy.value || parts.title)) {
    labels.push(t('organize.card.fieldTitle'))
  }
  if (hasTopicsChange.value && baseEntry.value && (!isTidy.value || parts.topics)) {
    labels.push(t('organize.card.fieldTopics'))
  }
  if (!isTidy.value || parts.summary) {
    if (isClearingSummary.value) labels.push(t('organize.card.metaClearingSummary'))
    else if (props.suggestion.proposedSummary?.trim()) labels.push(t('organize.card.summaryLabel'))
  }
  if (hasBootModeChange.value) labels.push(t('organize.card.bootModeLabel'))
  if (showScopeReview.value) labels.push(t('organize.card.fieldScope'))
  if (showScopeReview.value && effectiveDisclosure.value && (!isTidy.value || parts.disclosure)) {
    labels.push(t('organize.card.disclosure'))
  }
  return labels
})

const hasMetaPreview = computed(() => metaPreviewItems.value.length > 0)

const editDriftNotice = computed(() => {
  if (!hasVersionDrift.value || revisedReason.value !== null) return null
  if (isAdjustBootMode.value) return t('organize.card.editDriftBootMode')
  if (syncState.value === 'replayable') return t('organize.card.editDriftReplayable')
  return t('organize.card.editDriftConflicted')
})

const mobileMoreMenuItems = computed<DropdownMenuItem[][]>(() => {
  const list: DropdownMenuItem[] = []
  if (canRecalculate.value && !isMarkStale.value && !isLinkEntries.value) {
    list.push({
      label: t('organize.card.deltaEdit'),
      icon: icons.edit,
      disabled: props.busy || props.disabled || reviseBusy.value || isTargetDeleted.value,
      onSelect: () => openEditor(),
    })
  }
  if (canRecalculate.value || (!isMarkStale.value && !isLinkEntries.value)) {
    list.push({
      label: t('organize.card.dismiss'),
      icon: icons.cancel,
      disabled: props.busy || props.disabled || reviseBusy.value,
      onSelect: () => emit('dismiss', props.suggestion.id),
    })
  }
  return list.length ? [list] : []
})

const vt = computed(() => {
  const base = baseEntry.value
  const check = integrity.value
  const delta = lengthDelta.value
  const prov = sourceEpisodeProvenance.value
  const sep = t('organize.card.listSep')
  const colon = t('organize.card.colon')
  const backlinks = props.suggestion.affectedBacklinkCount ?? 0
  const secrets = suggestionSecretWarnings.value.length
  return {
    backlinks:
      backlinks === 1
        ? t('organize.card.backlinkRedirectNoticeOne')
        : t('organize.card.backlinkRedirectNotice', { count: backlinks }),
    secrets:
      secrets === 1
        ? t('organize.card.secretWarningBannerOne')
        : t('organize.card.secretWarningBanner', { count: secrets }),
    pos: t('organize.card.positionOfTotal', { position: props.position, total: props.totalCount }),
    openOrig: base
      ? t('organize.card.openOriginalTitle', { title: base.title, shortId: base.shortId })
      : '',
    related: t('organize.card.relatedSameMemory', { count: props.relatedSuggestions.length }),
    links: check
      ? t('organize.card.guardLinks', { before: check.linksBefore, after: check.linksAfter })
      : '',
    creds: check
      ? t('organize.card.guardCreds', { before: check.credsBefore, after: check.credsAfter })
      : '',
    len: delta
      ? t('organize.card.guardLength', {
          before: fmtNum(delta.before),
          after: fmtNum(delta.after),
          delta: delta.deltaText,
        })
      : '',
    involved: t('organize.card.involvedCount', { count: props.suggestion.entries.length }),
    selLinks: t('organize.card.selectedLinksCount', {
      selected: selectedLinkShortIds.value.length,
      total: props.suggestion.proposedLinks?.length ?? 0,
    }),
    topicsOld: base?.topics.length ? base.topics.join(sep) : t('organize.card.unset'),
    topicsNew: effectiveTopics.value.length
      ? effectiveTopics.value.join(sep)
      : t('organize.card.cleared'),
    disclosure: isProposedDisclosureNew.value
      ? t('organize.card.proposedDisclosure')
      : t('organize.card.disclosure'),
    provEps: prov ? t('organize.card.provenanceEpisodes', { count: prov.episodeCount }) : '',
    provProj: prov?.projects.length
      ? t('organize.card.provenanceProjects', { projects: prov.projects.join(sep) })
      : '',
    archived: t('organize.card.archivedNotesSummary', {
      count: props.suggestion.archivedNotes?.length ?? 0,
    }),
    partBody: hasArchivedNotes.value
      ? t('organize.card.partContentWithArchive')
      : t('organize.card.partContent'),
    revDiff: showRevisedDiff.value ? t('organize.card.hideDiff') : t('organize.card.showDiff'),
    latDiff: showEditLatestDiff.value
      ? t('organize.card.hideDiff')
      : t('organize.card.compareLatestBody'),
    secLoc: secretDetailExpanded.value
      ? t('organize.card.hideSecretLocations')
      : t('organize.card.viewSecretLocations'),
    bootCur:
      currentBootMode.value === 'full' && base
        ? t('organize.card.bootFullInjectDetail', { chars: fmtNum(base.content.length) })
        : bootModeDescriptions[currentBootMode.value],
    idxChars: base ? t('organize.card.charsParen', { count: fmtNum(base.content.length) }) : '',
    linkCode: selectedProposedLinks.value
      .map((l) => {
        const label = l.relation?.trim() || l.targetTitle?.trim() || ''
        const wiki = label ? `[[${l.targetShortId}|${label}]]` : `[[${l.targetShortId}]]`
        return `+ - ${wiki}${l.reason?.trim() ? `${colon}${l.reason.trim()}` : ''}`
      })
      .join('\n'),
  }
})

defineExpose({
  isEditing: () => editing.value,
  isReviseBusy: () => reviseBusy.value,
  hasUnsavedDraft: () => hasUnsavedDraft.value,
  canApplyDirect: () =>
    !editing.value &&
    !reviseBusy.value &&
    !props.busy &&
    !props.disabled &&
    !isTargetDeleted.value &&
    anyPartSelected.value,
  canOpenEditor: () =>
    !editing.value &&
    !reviseBusy.value &&
    !props.busy &&
    !props.disabled &&
    !isTargetDeleted.value &&
    !isMarkStale.value &&
    !isLinkEntries.value,
  canCloseEditor: () => editing.value && !props.busy && !props.disabled && !reviseBusy.value,
  applyDirect,
  openEditor,
  closeEditor,
  requestCloseEditor,
  discardDraft,
})
</script>

<template>
  <!-- 全高审校台态（整理页右栏：顶部依据与护栏 + 中央宽幅变更对比 + 底部固定决断栏） -->
  <div
    v-if="isInspector"
    class="k-pane workbench-shell"
    :class="{ 'is-fullscreen': fullscreen, 'is-split-diff': isSplitDiffActive }"
  >
    <div v-if="showBack" class="k-mobile-back mobile-back-bar">
      <UButton
        size="sm"
        color="neutral"
        variant="ghost"
        :icon="icons.back"
        class="shrink-0 whitespace-nowrap"
        @click="emit('back')"
      >
        {{ t('organize.card.backToQueue') }}
      </UButton>
      <div v-if="position && totalCount" class="mobile-back-nav">
        <UButton
          v-if="totalCount > 1"
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.up"
          :disabled="!hasPrev || busy || disabled || reviseBusy"
          class="shrink-0 whitespace-nowrap"
          @click="emit('prev')"
        >
          {{ t('organize.card.prev') }}
        </UButton>
        <span class="mobile-back-pos tabular-nums">{{ position }} / {{ totalCount }}</span>
        <UButton
          v-if="totalCount > 1"
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.down"
          :disabled="!hasNext || busy || disabled || reviseBusy"
          class="shrink-0 whitespace-nowrap"
          @click="emit('next')"
        >
          {{ t('organize.card.next') }}
        </UButton>
      </div>
    </div>

    <div v-else-if="fullscreen" class="fullscreen-top-bar">
      <div class="fullscreen-top-inner">
        <UButton
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.minimize"
          class="shrink-0 whitespace-nowrap"
          @click="emit('toggleFullscreen')"
        >
          {{ t('organize.card.exitFullscreen') }}
        </UButton>
        <div v-if="position && totalCount" class="fullscreen-top-nav">
          <span class="fullscreen-pos tabular-nums">{{ vt.pos }}</span>
          <template v-if="totalCount > 1">
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.up"
              :disabled="!hasPrev || busy || disabled || reviseBusy"
              class="shrink-0 whitespace-nowrap"
              @click="emit('prev')"
            >
              {{ t('organize.card.prev') }}
            </UButton>
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.down"
              :disabled="!hasNext || busy || disabled || reviseBusy"
              class="shrink-0 whitespace-nowrap"
              @click="emit('next')"
            >
              {{ t('organize.card.next') }}
            </UButton>
          </template>
        </div>
      </div>
    </div>

    <div ref="workbenchScrollRef" class="k-pane-scroll workbench-scroll">
      <div class="workbench-inner">
        <header class="workbench-head">
          <div class="workbench-head-top">
            <div class="workbench-badges">
              <span class="k-tag pill-strong" :class="riskTagClass">
                <UIcon
                  :name="dreamKindIcons[suggestion.kind]"
                  class="k-icon-13"
                  aria-hidden="true"
                />
                <span>{{ dreamKindLabels[suggestion.kind] }}</span>
              </span>
              <span class="k-tag pill-strong" :class="riskTagClass">
                <UIcon :name="riskBadge.icon" class="k-icon-12" aria-hidden="true" />
                <span>{{ riskBadge.label }}</span>
              </span>
              <span v-if="showSyncPill" class="k-tag pill-strong" :class="syncTagClass">
                <UIcon
                  :name="dreamSyncStateIcons[syncState]"
                  class="k-icon-12"
                  aria-hidden="true"
                />
                <span>{{ dreamSyncStateLabels[syncState] }}</span>
              </span>
              <span v-if="baseEntry?.isPinned" class="k-tag is-neutral">
                <UIcon
                  :name="bootModeIcons[effectiveBootMode(baseEntry)]"
                  class="k-icon-11"
                  aria-hidden="true"
                />
                <span>{{ bootModeLabels[effectiveBootMode(baseEntry)] }}</span>
              </span>
            </div>

            <div class="workbench-head-meta">
              <UButton
                v-if="baseEntry && !isDistillEpisode"
                size="xs"
                color="neutral"
                variant="outline"
                :icon="icons.promote"
                :to="entryRoute(baseEntry.shortId)"
                :title="vt.openOrig"
                class="shrink-0 whitespace-nowrap"
              >
                {{ t('organize.card.viewOriginal') }}
              </UButton>
              <UButton
                v-if="!showBack && !fullscreen"
                size="xs"
                color="neutral"
                variant="outline"
                :icon="icons.maximize"
                class="desktop-fullscreen-btn shrink-0 whitespace-nowrap"
                @click="emit('toggleFullscreen')"
              >
                {{ t('organize.card.fullscreen') }}
              </UButton>
              <time
                class="workbench-time"
                :datetime="suggestion.createdAt"
                :title="formatTime(suggestion.createdAt)"
              >
                {{ formatRelative(suggestion.createdAt) }}
              </time>
            </div>
          </div>

          <h2 class="workbench-title">{{ displayTitle }}</h2>

          <p
            class="workbench-reason"
            :class="{ 'is-clamped': isSmallPhone && !reasonExpanded }"
            @click="isSmallPhone && (reasonExpanded = !reasonExpanded)"
          >
            <span class="workbench-reason-label">
              <UIcon :name="icons.lightbulb" class="k-icon-14" aria-hidden="true" />
              <span>{{ t('organize.card.reasonLabel') }}</span>
            </span>
            <WikiText
              :text="suggestion.reason"
              :titles="knownTitles"
              :mark-missing="false"
              compact
            />
          </p>

          <div v-if="relatedSuggestions.length > 0" class="related-bar">
            <span class="related-bar-label tabular-nums">
              <UIcon :name="icons.layers" class="k-icon-12" aria-hidden="true" />
              <span>{{ vt.related }}</span>
            </span>
            <div class="related-chips">
              <UButton
                v-for="rel in relatedSuggestions"
                :key="rel.id"
                size="xs"
                color="neutral"
                variant="outline"
                :icon="dreamKindIcons[rel.kind]"
                :disabled="busy || disabled || reviseBusy"
                class="related-switch-btn shrink-0 whitespace-nowrap"
                @click="emit('selectRelated', rel.id)"
              >
                <span>{{ dreamKindLabels[rel.kind] }}</span>
                <span
                  v-if="rel.syncState && rel.syncState !== 'fresh'"
                  class="related-state-text"
                  :class="`is-${rel.syncState}`"
                >
                  {{ dreamSyncStateShortLabels[rel.syncState] }}
                </span>
              </UButton>
            </div>
          </div>
        </header>

        <!-- 同步状态提示（安全重放 / 已满足 / 冲突需重算 / 原记忆已删除） -->
        <NoteLine v-if="syncBanner" :tone="syncBanner.tone" flush :icon="syncBanner.icon">
          {{ syncBanner.text }}
        </NoteLine>

        <!-- 合并重复时的全库反链自动重定向提示 -->
        <NoteLine
          v-if="isMergeDuplicates && (suggestion.affectedBacklinkCount ?? 0) > 0"
          tone="warning"
          flush
        >
          {{ vt.backlinks }}
        </NoteLine>

        <!-- 整理发现的疑似明文凭据告警 -->
        <NoteLine
          v-if="suggestionSecretWarnings.length"
          tone="warning"
          flush
          :icon="icons.shieldAlert"
        >
          {{ vt.secrets }}
          <template v-if="!isSmallPhone || secretDetailExpanded" #detail>
            <span class="secret-warn-list">
              <span
                v-for="(w, idx) in suggestionSecretWarnings"
                :key="idx"
                class="secret-warn-item"
              >
                <span class="secret-warn-label">{{ w.label }}</span>
                <span v-if="w.location" class="secret-warn-loc">{{ w.location }}</span>
                <code v-if="w.maskedSnippet" class="k-tag font-mono">
                  {{ w.maskedSnippet }}
                </code>
              </span>
            </span>
          </template>
          <template #actions>
            <UButton
              v-if="isSmallPhone"
              size="xs"
              color="neutral"
              variant="ghost"
              :icon="secretDetailExpanded ? icons.chevronUp : icons.chevronDown"
              @click="secretDetailExpanded = !secretDetailExpanded"
            >
              {{ vt.secLoc }}
            </UButton>
            <UButton
              v-if="baseEntry && !isDistillEpisode"
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.edit"
              :to="entryRoute(baseEntry.shortId)"
            >
              {{ t('organize.card.editAndSaveSecret') }}
            </UButton>
            <UButton
              v-else-if="!editing && !isMarkStale && !isLinkEntries"
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.edit"
              @click="openEditor"
            >
              {{ t('organize.card.editAndReplace') }}
            </UButton>
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              :icon="icons.credentials"
              :to="{ name: 'credentials', query: { new: '1' } }"
            >
              {{ t('organize.card.newCredential') }}
            </UButton>
          </template>
        </NoteLine>

        <!-- 完整性护栏 / 改动影响条 -->
        <div
          v-if="integrity"
          class="k-guard guard-strip tabular-nums"
          :class="
            hasLostRefs || (!isTidy && integrity.severeShrink)
              ? 'is-err'
              : !hasLostRefs && isTidy && integrity.severeShrink
                ? 'is-warn'
                : 'is-ok'
          "
        >
          <span class="guard-status">
            <UIcon
              :name="
                hasLostRefs
                  ? icons.shieldAlert
                  : integrity.severeShrink
                    ? icons.warning
                    : icons.check
              "
              class="k-icon-14 guard-icon"
              aria-hidden="true"
            />
            <span>{{ integrityMessage }}</span>
          </span>
          <span v-if="showLinksMetric" class="guard-meta">{{ vt.links }}</span>
          <span v-if="showCredsMetric" class="guard-meta">{{ vt.creds }}</span>
          <span v-if="lengthDelta" class="guard-meta">{{ vt.len }}</span>
        </div>
        <div
          v-else-if="nonContentImpactNote"
          class="k-guard impact-bar"
          :class="isMarkStale ? 'is-err' : 'is-ok'"
        >
          <UIcon
            :name="isMarkStale ? icons.warning : icons.shieldCheck"
            class="k-icon-14 impact-icon"
            aria-hidden="true"
          />
          <span>{{ nonContentImpactNote }}</span>
        </div>

        <!-- 涉及记忆（多条或会话摘要提炼时呈现可跳转卡片） -->
        <section
          v-if="suggestion.entries.length > 1 || isDistillEpisode"
          class="k-card involved-panel"
          :aria-label="t('organize.card.involvedAria')"
        >
          <div class="involved-panel-head">
            <span class="sub-eyebrow">
              <UIcon :name="icons.file" class="k-icon-13" aria-hidden="true" />
              <span class="tabular-nums">{{ vt.involved }}</span>
            </span>
          </div>
          <ul class="involved-grid">
            <li v-for="entry in suggestion.entries" :key="entry.id" class="k-card involved-card">
              <div class="involved-card-top">
                <RouterLink
                  :to="entryRoute(entry.shortId)"
                  class="involved-card-link text-primary font-medium"
                  :title="titleWithId(entry.title, entry.shortId)"
                >
                  {{ entry.title }}
                </RouterLink>
                <span v-if="entry.id === suggestion.keepId" class="k-tag is-ok">
                  <UIcon :name="icons.check" class="k-icon-11" aria-hidden="true" />
                  <span>{{ t('organize.card.keepTarget') }}</span>
                </span>
                <span v-else-if="isMergeDuplicates" class="k-tag is-err">
                  <UIcon :name="icons.merge" class="k-icon-11" aria-hidden="true" />
                  <span>{{ t('organize.card.toMerge') }}</span>
                </span>
              </div>
              <div class="involved-meta">
                <span class="text-xs text-muted">{{ entryKindLabels[entry.kind] }}</span>
                <span class="text-xs text-muted tabular-nums">{{
                  charCountText(entry.content.length)
                }}</span>
                <span v-if="entry.deviceKey" class="k-tag is-neutral">
                  <UIcon :name="icons.deviceDesktop" class="k-icon-11" aria-hidden="true" />
                  <span class="font-mono">{{ entry.deviceKey }}</span>
                </span>
                <span v-if="entry.isPinned" class="k-tag is-neutral">
                  <UIcon
                    :name="bootModeIcons[effectiveBootMode(entry)]"
                    class="k-icon-11"
                    aria-hidden="true"
                  />
                  <span>{{ t('organize.card.pinnedTag') }}</span>
                </span>
              </div>
            </li>
          </ul>
        </section>

        <section class="k-card workbench-delta" :aria-label="t('organize.card.deltaAria')">
          <div class="section-eyebrow">
            <span class="eyebrow-lead">
              <UIcon
                :name="editing ? icons.edit : dreamKindIcons[suggestion.kind]"
                class="k-icon-14"
                aria-hidden="true"
              />
              <span>{{ deltaSectionTitle }}</span>
            </span>
            <span
              v-if="!editing && isLinkEntries && suggestion.proposedLinks?.length"
              class="tabular-nums"
            >
              {{ vt.selLinks }}
            </span>
          </div>

          <!-- 编辑后应用表单（不用 form 标签防误回车提交） -->
          <div v-if="editing" class="edit-box">
            <div v-if="revisedReason" ref="revisePreviewRef" class="revise-preview-panel">
              <div class="revise-preview-head">
                <span class="revise-preview-lead">
                  <UIcon :name="icons.sparkles" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                  <span>{{ t('organize.card.revisedDraftHeading') }}</span>
                </span>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :icon="showRevisedDiff ? icons.chevronUp : icons.compare"
                  @click="showRevisedDiff = !showRevisedDiff"
                >
                  {{ vt.revDiff }}
                </UButton>
              </div>
              <p class="revise-preview-reason">
                <WikiText
                  :text="revisedReason"
                  :titles="knownTitles"
                  :mark-missing="false"
                  compact
                />
              </p>
              <NoteLine v-if="hasLostRefs || integrity?.severeShrink" tone="warning" flush>
                {{ integrityMessage }}
              </NoteLine>
              <DiffViewer
                v-if="showRevisedDiff"
                :before="reviseDiffBefore"
                :after="draft.content"
                :context="3"
                :expand-step="10"
                max-height="18rem"
                :empty-text="t('organize.card.reviseDiffEmpty')"
              />
            </div>
            <NoteLine v-if="editDriftNotice" tone="warning" flush :icon="icons.warning">
              {{ editDriftNotice }}
              <template v-if="baseEntry && !isDistillEpisode && !isAdjustBootMode" #actions>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.refresh"
                  :disabled="busy || disabled || reviseBusy"
                  @click="loadLatestBaseContent"
                >
                  {{ t('organize.card.loadLatestBody') }}
                </UButton>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :icon="showEditLatestDiff ? icons.chevronUp : icons.compare"
                  @click="showEditLatestDiff = !showEditLatestDiff"
                >
                  {{ vt.latDiff }}
                </UButton>
              </template>
            </NoteLine>
            <DiffViewer
              v-if="showEditLatestDiff && baseEntry && !isDistillEpisode"
              :before="baseEntry.content"
              :after="draft.content"
              :context="3"
              :expand-step="10"
              max-height="16rem"
              :empty-text="t('organize.card.latestDiffEmpty')"
            />
            <div class="grid gap-3 sm:grid-cols-2">
              <UFormField :label="t('organize.card.fieldTitle')">
                <template #label>
                  <span class="field-label">
                    <UIcon
                      :name="icons.heading"
                      class="k-icon-13 k-icon-muted"
                      aria-hidden="true"
                    />
                    <span>{{ t('organize.card.fieldTitle') }}</span>
                  </span>
                </template>
                <UInput v-model="draft.title" :maxlength="ENTRY_TITLE_MAX" class="w-full" />
              </UFormField>
              <UFormField :label="t('organize.card.fieldTopics')">
                <template #label>
                  <span class="field-label">
                    <UIcon :name="icons.topic" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                    <span>{{ t('organize.card.fieldTopics') }}</span>
                  </span>
                </template>
                <UInputTags
                  v-model="draft.topics"
                  add-on-blur
                  :placeholder="t('organize.card.topicsPlaceholder')"
                  class="w-full"
                />
              </UFormField>
            </div>
            <UFormField :label="t('organize.card.fieldSummaryOptional')">
              <template #label>
                <span class="field-label">
                  <UIcon :name="icons.summary" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                  <span>{{ t('organize.card.fieldSummaryOptional') }}</span>
                </span>
              </template>
              <UTextarea
                v-model="draft.summary"
                :rows="2"
                autoresize
                :maxrows="4"
                :maxlength="ENTRY_SUMMARY_MAX"
                class="w-full"
              />
            </UFormField>
            <SecretAlertBox :matches="editSecretMatches" @capture="openEditSecretCapture" />
            <UFormField :label="t('organize.card.fieldContent')">
              <template #label>
                <span class="field-label">
                  <UIcon :name="icons.file" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                  <span>{{ t('organize.card.fieldContent') }}</span>
                </span>
              </template>
              <UTextarea v-model="draft.content" :rows="8" autoresize class="w-full font-mono" />
            </UFormField>
            <div class="grid gap-3 sm:grid-cols-2">
              <UFormField :label="t('organize.card.fieldDisclosureOptional')">
                <UInput v-model="draft.disclosure" :maxlength="DISCLOSURE_MAX" class="w-full" />
              </UFormField>
              <UFormField :label="t('organize.card.fieldChangeSummaryOptional')">
                <UInput
                  v-model="draft.changeSummary"
                  :maxlength="CHANGE_SUMMARY_MAX"
                  class="w-full"
                />
              </UFormField>
            </div>
            <UFormField :label="t('organize.card.fieldScope')">
              <SceneScopePicker v-model="draftScope" />
            </UFormField>
            <div class="flex flex-wrap items-center gap-6">
              <UFormField :label="t('organize.card.fieldBootMode')">
                <template #label>
                  <span class="field-label">
                    <UIcon :name="icons.pin" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                    <span>{{ t('organize.card.fieldBootMode') }}</span>
                  </span>
                </template>
                <SegmentedChoice
                  v-model="draft.bootMode"
                  :items="bootModeChoices"
                  :label="t('organize.card.fieldBootMode')"
                  compact
                />
              </UFormField>
              <USwitch
                v-if="hasArchivedNotes"
                v-model="draft.applyArchivedNotes"
                :label="t('organize.card.archiveNotesSwitch')"
              />
            </div>
            <p v-if="editValidationProblem" class="text-xs text-error" role="alert">
              {{ editValidationProblem }}
            </p>
          </div>

          <!-- 调整启动加载 -->
          <template v-else-if="isAdjustBootMode && baseEntry && suggestion.proposedBootMode">
            <div class="boot-transition">
              <div class="k-card boot-state-col">
                <span class="boot-state-kicker">{{ t('organize.card.beforeChange') }}</span>
                <span class="boot-state-name">
                  <UIcon
                    :name="bootModeIcons[currentBootMode]"
                    class="k-icon-16 k-icon-muted boot-state-icon"
                    aria-hidden="true"
                  />
                  <span>{{ bootModeLabels[currentBootMode] }}</span>
                </span>
                <span class="boot-state-detail tabular-nums">{{ vt.bootCur }}</span>
              </div>
              <div class="boot-arrow-mid" aria-hidden="true">
                <UIcon :name="icons.inherits" class="k-icon-16" aria-hidden="true" />
              </div>
              <div class="k-card boot-state-col is-target">
                <span class="boot-state-kicker">{{ t('organize.card.afterChange') }}</span>
                <span class="boot-state-name">
                  <UIcon
                    :name="bootModeIcons[suggestion.proposedBootMode]"
                    class="k-icon-16 k-icon-muted boot-state-icon"
                    aria-hidden="true"
                  />
                  <span>{{ bootModeLabels[suggestion.proposedBootMode] }}</span>
                </span>
                <span class="boot-state-detail">
                  {{ bootModeDescriptions[suggestion.proposedBootMode] }}
                </span>
              </div>
            </div>

            <div
              v-if="hasSummaryChange || suggestion.proposedSummary?.trim()"
              class="summary-change"
            >
              <span class="sub-eyebrow">
                <UIcon :name="icons.summary" class="k-icon-13" aria-hidden="true" />
                <span>{{ t('organize.card.attachedSummaryChange') }}</span>
              </span>
              <div class="summary-diff-grid">
                <div class="summary-row">
                  <span class="summary-tag">{{ t('organize.card.originalSummary') }}</span>
                  <span class="summary-old">
                    <WikiText
                      v-if="baseEntry.summary?.trim()"
                      :text="baseEntry.summary.trim()"
                      :titles="knownTitles"
                      :mark-missing="false"
                      compact
                    />
                    <template v-else>{{ t('organize.card.unset') }}</template>
                  </span>
                </div>
                <div class="summary-row">
                  <span class="summary-tag">{{ t('organize.card.proposedSummaryShort') }}</span>
                  <span class="summary-new">
                    <WikiText
                      v-if="!isClearingSummary"
                      :text="suggestion.proposedSummary ?? ''"
                      :titles="knownTitles"
                      :mark-missing="false"
                      compact
                    />
                    <template v-else>{{ t('organize.card.cleared') }}</template>
                  </span>
                </div>
              </div>
            </div>

            <div v-if="suggestion.proposedBootMode === 'index'" class="summary-change">
              <span class="sub-eyebrow">
                <UIcon :name="icons.bookmark" class="k-icon-13" aria-hidden="true" />
                <span>{{ t('organize.card.indexPreviewHeading') }}</span>
              </span>
              <div
                class="k-card index-preview-line tabular-nums"
                :title="titleWithId(baseEntry.title, baseEntry.shortId)"
              >
                <strong class="index-preview-title">{{ baseEntry.title }}</strong>
                <span>{{ vt.idxChars }}</span>
                <template v-if="indexPreviewSummary"
                  >{{ t('organize.card.colon')
                  }}<WikiText
                    :text="indexPreviewSummary"
                    :titles="knownTitles"
                    :mark-missing="false"
                    compact
                /></template>
              </div>
            </div>
          </template>

          <!-- 补全双链 -->
          <template v-else-if="isLinkEntries && suggestion.proposedLinks?.length">
            <ul class="link-checklist">
              <li
                v-for="link in suggestion.proposedLinks"
                :key="link.targetShortId"
                class="link-check-item"
              >
                <div class="link-check-label">
                  <label class="link-check-hit" @click.stop>
                    <UCheckbox
                      :aria-label="selectLinkAria(link)"
                      :model-value="selectedLinkShortIds.includes(link.targetShortId)"
                      :disabled="busy"
                      @update:model-value="toggleProposedLink(link.targetShortId)"
                    />
                  </label>
                  <span class="link-check-body">
                    <span class="link-check-top">
                      <RouterLink
                        :to="entryRoute(link.targetShortId)"
                        class="link-target-link text-primary font-medium"
                        :title="
                          link.targetTitle
                            ? titleWithId(link.targetTitle, link.targetShortId)
                            : link.targetShortId
                        "
                      >
                        {{ link.targetTitle || link.targetShortId }}
                      </RouterLink>
                      <span v-if="link.relation" class="k-tag is-info">{{ link.relation }}</span>
                      <span v-if="link.anchorHeading" class="text-xs text-muted">{{
                        anchorSectionText(link.anchorHeading)
                      }}</span>
                    </span>
                    <p v-if="link.reason" class="link-reason">
                      <WikiText
                        :text="link.reason"
                        :titles="knownTitles"
                        :mark-missing="false"
                        compact
                      />
                    </p>
                  </span>
                </div>
              </li>
            </ul>

            <div class="link-write-preview">
              <span class="sub-eyebrow">
                <UIcon :name="icons.code" class="k-icon-13" aria-hidden="true" />
                <span>{{ t('organize.card.writePreview') }}</span>
              </span>
              <pre v-if="selectedProposedLinks.length" class="k-code-box link-preview-code">{{
                vt.linkCode
              }}</pre>
              <p v-else class="skip-content-note">{{ t('organize.card.noLinksSelectedNote') }}</p>
            </div>
          </template>

          <!-- 合并重复记忆 -->
          <template v-else-if="isMergeDuplicates">
            <div v-if="baseEntry && mergedSourceEntries.length" class="structure-strip">
              <span class="strip-role">{{ t('organize.card.keepTarget') }}</span>
              <span class="k-compare-new" :title="titleWithId(baseEntry.title, baseEntry.shortId)">
                {{ baseEntry.title }}
              </span>
              <UIcon :name="icons.back" class="k-icon-13 compare-arrow" aria-hidden="true" />
              <span class="strip-role">{{ t('organize.card.mergeSource') }}</span>
              <template v-for="(src, idx) in mergedSourceEntries" :key="src.id">
                <span v-if="idx > 0" class="text-muted">{{ t('organize.card.listSep') }}</span>
                <span class="k-compare-old" :title="titleWithId(src.title, src.shortId)">
                  {{ src.title }}
                </span>
              </template>
            </div>

            <DiffViewer
              v-if="compactDiffFirst && effectiveProposedContent !== null && hasDiffChanges"
              ref="inspectorDiffRef"
              v-model:layout="diffLayout"
              :before="baseEntry?.content ?? ''"
              :after="effectiveProposedContent"
              :context="3"
              :expand-step="10"
              max-height="24rem"
            />

            <div
              v-if="hasMetaPreview"
              :class="[
                compactDiffFirst ? 'k-disclosure meta-preview-fold' : 'meta-preview-open',
                { 'is-high-risk-meta': hasHighRiskMetaChange && !compactDiffFirst },
              ]"
            >
              <button
                v-if="compactDiffFirst"
                type="button"
                class="meta-preview-toggle"
                :aria-expanded="metaPreviewOpen"
                @click="metaPreviewOpen = !metaPreviewOpen"
              >
                <span class="meta-preview-lead">
                  <UIcon
                    :name="metaPreviewOpen ? icons.chevronDown : icons.chevronRight"
                    class="k-icon-13 k-icon-muted"
                    aria-hidden="true"
                  />
                  <span>{{ t('organize.card.metaPreviewToggle') }}</span>
                </span>
                <span class="k-truncate meta-preview-summary">{{
                  metaPreviewItems.join(' / ')
                }}</span>
              </button>

              <div
                v-if="!compactDiffFirst || metaPreviewOpen"
                :class="
                  compactDiffFirst ? 'k-disclosure-body meta-preview-body' : 'meta-preview-stack'
                "
              >
                <div v-if="hasTitleChange && baseEntry" class="k-compare-strip title-compare">
                  <span class="compare-label">{{ t('organize.card.mergedTitleCompare') }}</span>
                  <span class="k-compare-old">{{ baseEntry.title }}</span>
                  <UIcon
                    :name="icons.inherits"
                    class="k-icon-13 compare-arrow"
                    aria-hidden="true"
                  />
                  <span class="k-compare-new">{{ suggestion.proposedTitle }}</span>
                </div>

                <div v-if="hasTopicsChange && baseEntry" class="k-compare-strip title-compare">
                  <span class="compare-label">{{ t('organize.card.topicsCompare') }}</span>
                  <span class="k-compare-old">{{ vt.topicsOld }}</span>
                  <UIcon
                    :name="icons.inherits"
                    class="k-icon-13 compare-arrow"
                    aria-hidden="true"
                  />
                  <span class="k-compare-new">{{ vt.topicsNew }}</span>
                </div>

                <div v-if="isClearingSummary && baseEntry" class="k-compare-strip title-compare">
                  <span class="compare-label">{{ t('organize.card.summaryLabel') }}</span>
                  <span class="k-compare-old">{{ baseEntry.summary }}</span>
                  <UIcon
                    :name="icons.inherits"
                    class="k-icon-13 compare-arrow"
                    aria-hidden="true"
                  />
                  <span class="k-compare-new">{{ t('organize.card.cleared') }}</span>
                </div>
                <div
                  v-else-if="suggestion.proposedSummary?.trim()"
                  class="k-callout summary-preview"
                >
                  <span class="summary-preview-label">
                    <UIcon :name="icons.summary" class="k-icon-13" aria-hidden="true" />
                    <span>{{ t('organize.card.proposedSummaryLabel') }}</span>
                  </span>
                  <p class="m-0">
                    <WikiText
                      :text="suggestion.proposedSummary ?? ''"
                      :titles="knownTitles"
                      :mark-missing="false"
                      compact
                    />
                  </p>
                </div>

                <div
                  v-if="hasBootModeChange && baseEntry && suggestion.proposedBootMode"
                  class="k-compare-strip title-compare"
                >
                  <span class="compare-label">{{ t('organize.card.bootModeLabel') }}</span>
                  <span class="k-compare-old">{{ bootModeLabels[currentBootMode] }}</span>
                  <UIcon
                    :name="icons.inherits"
                    class="k-icon-13 compare-arrow"
                    aria-hidden="true"
                  />
                  <span class="k-compare-new">{{
                    bootModeLabels[suggestion.proposedBootMode]
                  }}</span>
                </div>

                <div v-if="showScopeReview" class="k-card scope-review">
                  <div class="scope-review-row">
                    <span class="scope-review-label">
                      <UIcon :name="icons.sliders" class="k-icon-13" aria-hidden="true" />
                      <span>{{ t('organize.card.scopeToWrite') }}</span>
                    </span>
                    <div class="scope-review-chips">
                      <template v-if="scopeTagGroups.length">
                        <span v-for="group in scopeTagGroups" :key="group.key" class="scope-group">
                          <span class="scope-group-name">
                            <UIcon :name="group.icon" class="k-icon-12" aria-hidden="true" />
                            <span>{{ group.label }}</span>
                          </span>
                          <span
                            v-for="val in group.items"
                            :key="`${group.key}:${val}`"
                            class="k-tag scope-chip"
                          >
                            {{ val }}
                          </span>
                        </span>
                      </template>
                      <span v-else class="k-tag is-neutral scope-chip-universal">
                        <UIcon :name="icons.globe" class="k-icon-12" aria-hidden="true" />
                        <span>{{ t('organize.card.scopeGlobal') }}</span>
                      </span>
                      <span
                        v-for="label in widenedScopeLabels"
                        :key="`widen:${label}`"
                        class="k-tag is-warn"
                      >
                        <UIcon :name="icons.globe" class="k-icon-12" aria-hidden="true" />
                        <span>{{ label }}</span>
                      </span>
                      <span
                        v-for="dev in sourceDeviceKeys"
                        :key="`dev:${dev}`"
                        class="k-tag is-info scope-chip-device"
                      >
                        <UIcon :name="icons.deviceDesktop" class="k-icon-12" aria-hidden="true" />
                        <span class="scope-device-label">{{
                          t('organize.card.sourceDevice')
                        }}</span>
                        <span class="scope-device-value font-mono">{{ dev }}</span>
                      </span>
                    </div>
                  </div>
                  <div v-if="effectiveDisclosure" class="scope-review-row">
                    <span class="scope-review-label">
                      <UIcon :name="icons.trigger" class="k-icon-13" aria-hidden="true" />
                      <span>{{ vt.disclosure }}</span>
                    </span>
                    <span class="scope-disclosure-text">{{ effectiveDisclosure }}</span>
                  </div>
                </div>
              </div>
            </div>

            <DiffViewer
              v-if="!compactDiffFirst && effectiveProposedContent !== null && hasDiffChanges"
              ref="inspectorDiffRef"
              v-model:layout="diffLayout"
              :before="baseEntry?.content ?? ''"
              :after="effectiveProposedContent"
              :context="3"
              :expand-step="10"
              max-height="24rem"
            />
          </template>

          <!-- 提炼会话摘要 -->
          <template v-else-if="isDistillEpisode">
            <div v-if="suggestion.proposedTitle" class="structure-strip">
              <span class="strip-role">{{ t('organize.card.newMemoryTitle') }}</span>
              <span class="k-compare-new">{{ suggestion.proposedTitle }}</span>
            </div>
            <div v-if="suggestion.proposedSummary?.trim()" class="k-callout summary-preview">
              <span class="summary-preview-label">
                <UIcon :name="icons.summary" class="k-icon-13" aria-hidden="true" />
                <span>{{ t('organize.card.proposedSummaryLabel') }}</span>
              </span>
              <p class="m-0">
                <WikiText
                  :text="suggestion.proposedSummary ?? ''"
                  :titles="knownTitles"
                  :mark-missing="false"
                  compact
                />
              </p>
            </div>
            <div v-if="showScopeReview" class="k-card scope-review">
              <div class="scope-review-row">
                <span class="scope-review-label">
                  <UIcon :name="icons.sliders" class="k-icon-13" aria-hidden="true" />
                  <span>{{ t('organize.card.scopeToWrite') }}</span>
                </span>
                <div class="scope-review-chips">
                  <template v-if="scopeTagGroups.length">
                    <span v-for="group in scopeTagGroups" :key="group.key" class="scope-group">
                      <span class="scope-group-name">
                        <UIcon :name="group.icon" class="k-icon-12" aria-hidden="true" />
                        <span>{{ group.label }}</span>
                      </span>
                      <span
                        v-for="val in group.items"
                        :key="`${group.key}:${val}`"
                        class="k-tag scope-chip"
                      >
                        {{ val }}
                      </span>
                    </span>
                  </template>
                  <span v-else class="k-tag is-neutral scope-chip-universal">
                    <UIcon :name="icons.globe" class="k-icon-12" aria-hidden="true" />
                    <span>{{ t('organize.card.scopeGlobal') }}</span>
                  </span>
                  <span
                    v-for="label in widenedScopeLabels"
                    :key="`widen:${label}`"
                    class="k-tag is-warn"
                  >
                    <UIcon :name="icons.globe" class="k-icon-12" aria-hidden="true" />
                    <span>{{ label }}</span>
                  </span>
                  <span
                    v-for="dev in sourceDeviceKeys"
                    :key="`dev:${dev}`"
                    class="k-tag is-info scope-chip-device"
                  >
                    <UIcon :name="icons.deviceDesktop" class="k-icon-12" aria-hidden="true" />
                    <span class="scope-device-label">{{ t('organize.card.sourceDevice') }}</span>
                    <span class="scope-device-value font-mono">{{ dev }}</span>
                  </span>
                </div>
              </div>
              <div v-if="sourceEpisodeProvenance" class="scope-review-row">
                <span class="scope-review-label">
                  <UIcon :name="icons.history" class="k-icon-13" aria-hidden="true" />
                  <span>{{ t('organize.card.provenanceLabel') }}</span>
                </span>
                <div class="scope-review-chips tabular-nums">
                  <span class="k-tag scope-chip">{{ vt.provEps }}</span>
                  <span v-if="sourceEpisodeProvenance.projects.length" class="k-tag scope-chip">{{
                    vt.provProj
                  }}</span>
                  <span v-if="sourceEpisodeProvenance.dateRange" class="k-tag scope-chip">
                    {{ sourceEpisodeProvenance.dateRange }}
                  </span>
                </div>
              </div>
              <div v-if="distillBootMode" class="scope-review-row">
                <span class="scope-review-label">
                  <UIcon :name="icons.pin" class="k-icon-13" aria-hidden="true" />
                  <span>{{ t('organize.card.proposedBootMode') }}</span>
                </span>
                <span class="k-tag is-ok">
                  <UIcon
                    :name="bootModeIcons[distillBootMode]"
                    class="k-icon-12"
                    aria-hidden="true"
                  />
                  <span>{{ bootModeLabels[distillBootMode] }}</span>
                </span>
              </div>
              <div v-if="isDistillEpisode && effectiveTopics.length" class="scope-review-row">
                <span class="scope-review-label">
                  <UIcon :name="icons.topic" class="k-icon-13" aria-hidden="true" />
                  <span>{{ t('organize.card.fieldTopics') }}</span>
                </span>
                <div class="scope-review-chips">
                  <span
                    v-for="tag in effectiveTopics"
                    :key="`topic:${tag}`"
                    class="k-tag scope-chip"
                  >
                    {{ tag }}
                  </span>
                </div>
              </div>
              <div
                v-if="effectiveDisclosure && (!isTidy || parts.disclosure)"
                class="scope-review-row"
              >
                <span class="scope-review-label">
                  <UIcon :name="icons.trigger" class="k-icon-13" aria-hidden="true" />
                  <span>{{ vt.disclosure }}</span>
                </span>
                <span class="scope-disclosure-text">{{ effectiveDisclosure }}</span>
              </div>
            </div>
            <pre v-if="suggestion.proposedContent" class="k-code-box preview-box">{{
              suggestion.proposedContent
            }}</pre>
          </template>

          <!-- 标记过时记忆 -->
          <template v-else-if="isMarkStale">
            <div v-if="baseEntry" class="structure-strip tabular-nums">
              <span class="strip-role">
                <UIcon :name="icons.remove" class="k-icon-13 text-error" aria-hidden="true" />
                <span>{{ t('organize.card.pendingTrashRole') }}</span>
              </span>
              <span class="k-compare-new" :title="titleWithId(baseEntry.title, baseEntry.shortId)">
                {{ baseEntry.title }}
              </span>
              <span class="text-xs text-muted">{{ charCountText(baseEntry.content.length) }}</span>
              <span v-if="baseEntry.isPinned" class="k-tag is-neutral">
                <UIcon
                  :name="bootModeIcons[effectiveBootMode(baseEntry)]"
                  class="k-icon-11"
                  aria-hidden="true"
                />
                <span>{{ bootModeLabels[effectiveBootMode(baseEntry)] }}</span>
              </span>
            </div>
            <pre v-if="baseEntry?.content" class="k-code-box preview-box">{{
              baseEntry.content
            }}</pre>
          </template>

          <!-- 规范与精简 / 更新记忆内容 -->
          <template v-else>
            <div
              v-if="showPartialChecks"
              class="partial-row"
              role="group"
              :aria-label="t('organize.card.partialGroupAria')"
            >
              <span class="partial-label">
                <UIcon :name="icons.listChecks" class="k-icon-13" aria-hidden="true" />
                <span>{{ t('organize.card.partialLabel') }}</span>
              </span>
              <UCheckbox
                v-if="hasTitleChange"
                v-model="parts.title"
                size="sm"
                :label="t('organize.card.partTitle')"
                :disabled="busy"
                class="part-check"
                :ui="partCheckUi"
              />
              <UCheckbox
                v-if="hasSummaryChange"
                v-model="parts.summary"
                size="sm"
                :label="t('organize.card.partSummary')"
                :disabled="busy"
                class="part-check"
                :ui="partCheckUi"
              />
              <UCheckbox
                v-if="hasTopicsChange"
                v-model="parts.topics"
                size="sm"
                :label="t('organize.card.partTopics')"
                :disabled="busy"
                class="part-check"
                :ui="partCheckUi"
              />
              <UCheckbox
                v-if="isProposedDisclosureNew"
                v-model="parts.disclosure"
                size="sm"
                :label="t('organize.card.partDisclosure')"
                :disabled="busy"
                class="part-check"
                :ui="partCheckUi"
              />
              <UCheckbox
                v-if="hasContentChange || hasArchivedNotes"
                v-model="parts.content"
                size="sm"
                :label="vt.partBody"
                :disabled="busy"
                class="part-check"
                :ui="partCheckUi"
              />
            </div>

            <p v-if="isTidy && hasContentChange && !parts.content" class="skip-content-note">
              {{ t('organize.card.skippedContentNote') }}
            </p>
            <DiffViewer
              v-else-if="compactDiffFirst && effectiveProposedContent !== null && hasDiffChanges"
              ref="inspectorDiffRef"
              v-model:layout="diffLayout"
              :before="baseEntry?.content ?? ''"
              :after="effectiveProposedContent"
              :context="3"
              :expand-step="10"
              max-height="24rem"
            />

            <div
              v-if="hasMetaPreview"
              :class="[
                compactDiffFirst ? 'k-disclosure meta-preview-fold' : 'meta-preview-open',
                { 'is-high-risk-meta': hasHighRiskMetaChange && !compactDiffFirst },
              ]"
            >
              <button
                v-if="compactDiffFirst"
                type="button"
                class="meta-preview-toggle"
                :aria-expanded="metaPreviewOpen"
                @click="metaPreviewOpen = !metaPreviewOpen"
              >
                <span class="meta-preview-lead">
                  <UIcon
                    :name="metaPreviewOpen ? icons.chevronDown : icons.chevronRight"
                    class="k-icon-13 k-icon-muted"
                    aria-hidden="true"
                  />
                  <span>{{ t('organize.card.metaPreviewToggle') }}</span>
                </span>
                <span class="k-truncate meta-preview-summary">{{
                  metaPreviewItems.join(' / ')
                }}</span>
              </button>

              <div
                v-if="!compactDiffFirst || metaPreviewOpen"
                :class="
                  compactDiffFirst ? 'k-disclosure-body meta-preview-body' : 'meta-preview-stack'
                "
              >
                <div
                  v-if="hasTitleChange && baseEntry && (!isTidy || parts.title)"
                  class="k-compare-strip title-compare"
                >
                  <span class="compare-label">{{ t('organize.card.titleCompare') }}</span>
                  <span class="k-compare-old">{{ baseEntry.title }}</span>
                  <UIcon
                    :name="icons.inherits"
                    class="k-icon-13 compare-arrow"
                    aria-hidden="true"
                  />
                  <span class="k-compare-new">{{ suggestion.proposedTitle }}</span>
                </div>

                <div
                  v-if="hasTopicsChange && baseEntry && (!isTidy || parts.topics)"
                  class="k-compare-strip title-compare"
                >
                  <span class="compare-label">{{ t('organize.card.topicsCompare') }}</span>
                  <span class="k-compare-old">{{ vt.topicsOld }}</span>
                  <UIcon
                    :name="icons.inherits"
                    class="k-icon-13 compare-arrow"
                    aria-hidden="true"
                  />
                  <span class="k-compare-new">{{ vt.topicsNew }}</span>
                </div>

                <div
                  v-if="isClearingSummary && baseEntry && (!isTidy || parts.summary)"
                  class="k-compare-strip title-compare"
                >
                  <span class="compare-label">{{ t('organize.card.summaryLabel') }}</span>
                  <span class="k-compare-old">{{ baseEntry.summary }}</span>
                  <UIcon
                    :name="icons.inherits"
                    class="k-icon-13 compare-arrow"
                    aria-hidden="true"
                  />
                  <span class="k-compare-new">{{ t('organize.card.cleared') }}</span>
                </div>
                <div
                  v-else-if="suggestion.proposedSummary?.trim() && (!isTidy || parts.summary)"
                  class="k-callout summary-preview"
                >
                  <span class="summary-preview-label">
                    <UIcon :name="icons.summary" class="k-icon-13" aria-hidden="true" />
                    <span>{{ t('organize.card.proposedSummaryLabel') }}</span>
                  </span>
                  <p class="m-0">
                    <WikiText
                      :text="suggestion.proposedSummary ?? ''"
                      :titles="knownTitles"
                      :mark-missing="false"
                      compact
                    />
                  </p>
                </div>

                <div
                  v-if="hasBootModeChange && baseEntry && suggestion.proposedBootMode"
                  class="k-compare-strip title-compare"
                >
                  <span class="compare-label">{{ t('organize.card.bootModeLabel') }}</span>
                  <span class="k-compare-old">{{ bootModeLabels[currentBootMode] }}</span>
                  <UIcon
                    :name="icons.inherits"
                    class="k-icon-13 compare-arrow"
                    aria-hidden="true"
                  />
                  <span class="k-compare-new">{{
                    bootModeLabels[suggestion.proposedBootMode]
                  }}</span>
                </div>

                <div v-if="showScopeReview" class="k-card scope-review">
                  <div class="scope-review-row">
                    <span class="scope-review-label">
                      <UIcon :name="icons.sliders" class="k-icon-13" aria-hidden="true" />
                      <span>{{ t('organize.card.scopeToWrite') }}</span>
                    </span>
                    <div class="scope-review-chips">
                      <template v-if="scopeTagGroups.length">
                        <span v-for="group in scopeTagGroups" :key="group.key" class="scope-group">
                          <span class="scope-group-name">
                            <UIcon :name="group.icon" class="k-icon-12" aria-hidden="true" />
                            <span>{{ group.label }}</span>
                          </span>
                          <span
                            v-for="val in group.items"
                            :key="`${group.key}:${val}`"
                            class="k-tag scope-chip"
                          >
                            {{ val }}
                          </span>
                        </span>
                      </template>
                      <span v-else class="k-tag is-neutral scope-chip-universal">
                        <UIcon :name="icons.globe" class="k-icon-12" aria-hidden="true" />
                        <span>{{ t('organize.card.scopeGlobal') }}</span>
                      </span>
                      <span
                        v-for="label in widenedScopeLabels"
                        :key="`widen:${label}`"
                        class="k-tag is-warn"
                      >
                        <UIcon :name="icons.globe" class="k-icon-12" aria-hidden="true" />
                        <span>{{ label }}</span>
                      </span>
                      <span
                        v-for="dev in sourceDeviceKeys"
                        :key="`dev:${dev}`"
                        class="k-tag is-info scope-chip-device"
                      >
                        <UIcon :name="icons.deviceDesktop" class="k-icon-12" aria-hidden="true" />
                        <span class="scope-device-label">{{
                          t('organize.card.sourceDevice')
                        }}</span>
                        <span class="scope-device-value font-mono">{{ dev }}</span>
                      </span>
                    </div>
                  </div>
                  <div
                    v-if="effectiveDisclosure && (!isTidy || parts.disclosure)"
                    class="scope-review-row"
                  >
                    <span class="scope-review-label">
                      <UIcon :name="icons.trigger" class="k-icon-13" aria-hidden="true" />
                      <span>{{ vt.disclosure }}</span>
                    </span>
                    <span class="scope-disclosure-text">{{ effectiveDisclosure }}</span>
                  </div>
                </div>
              </div>
            </div>

            <DiffViewer
              v-if="
                !compactDiffFirst &&
                !(isTidy && hasContentChange && !parts.content) &&
                effectiveProposedContent !== null &&
                hasDiffChanges
              "
              ref="inspectorDiffRef"
              v-model:layout="diffLayout"
              :before="baseEntry?.content ?? ''"
              :after="effectiveProposedContent"
              :context="3"
              :expand-step="10"
              max-height="24rem"
            />
          </template>

          <!-- 归档说明折叠预览 -->
          <details
            v-if="
              hasArchivedNotes && (editing ? draft.applyArchivedNotes : !isTidy || parts.content)
            "
            class="k-disclosure archived-notes"
          >
            <summary>
              <span class="archived-summary-lead">
                <UIcon
                  :name="icons.chevronRight"
                  class="k-icon-13 k-icon-muted archived-chevron"
                  aria-hidden="true"
                />
                <UIcon :name="icons.history" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                <span>{{ vt.archived }}</span>
              </span>
            </summary>
            <ul class="k-disclosure-body archived-list">
              <li v-for="(item, idx) in suggestion.archivedNotes" :key="idx">
                <span v-if="item.occurredAt" class="archived-date font-mono">
                  {{ formatShort(item.occurredAt) }}
                </span>
                <WikiText :text="item.note" :titles="knownTitles" :mark-missing="false" compact />
              </li>
            </ul>
          </details>

          <!-- 单轮无状态按说明修订指令栏 -->
          <div v-if="showReviseBar" class="revise-bar">
            <div class="revise-bar-row">
              <UInput
                v-model="reviseInstruction"
                size="sm"
                :maxlength="REVISE_INSTRUCTION_MAX"
                :disabled="busy || disabled || reviseBusy"
                :placeholder="t('organize.card.revisePlaceholder')"
                :aria-label="t('organize.card.reviseAria')"
                class="revise-input"
                @keydown="onReviseKeydown"
              />
              <UButton
                size="sm"
                color="neutral"
                variant="outline"
                :icon="icons.sparkles"
                :loading="reviseBusy"
                :disabled="busy || disabled || reviseBusy || !reviseInstruction.trim()"
                @click="submitRevise"
              >
                {{ t('organize.card.reviseAction') }}
              </UButton>
              <UButton
                v-if="reviseBusy"
                size="sm"
                color="neutral"
                variant="ghost"
                :icon="icons.cancel"
                @click="cancelRevise"
              >
                {{ t('organize.card.cancelRevise') }}
              </UButton>
            </div>
            <p v-if="reviseError" class="text-xs text-error" role="alert">{{ reviseError }}</p>
          </div>
        </section>
      </div>
    </div>

    <footer class="workbench-decision-bar" :aria-label="t('organize.card.decisionBarAria')">
      <div class="decision-bar-inner">
        <div class="decision-actions">
          <template v-if="!editing">
            <UButton
              size="sm"
              :color="isMarkStale ? 'error' : 'primary'"
              :icon="primaryApplyIcon"
              :loading="busy"
              :disabled="disabled || reviseBusy || isTargetDeleted || !anyPartSelected"
              class="shrink-0 whitespace-nowrap"
              @click="applyDirect"
            >
              <span>{{ primaryApplyLabel }}</span>
              <span
                v-if="riskLevel !== 'high' && !isTargetDeleted"
                class="k-kbd-hint"
                aria-hidden="true"
              >
                <UKbd value="a" variant="solid" />
              </span>
            </UButton>
            <template v-if="isSmallPhone">
              <UButton
                v-if="canRecalculate"
                size="sm"
                color="neutral"
                variant="outline"
                :icon="icons.refresh"
                :disabled="busy || disabled || reviseBusy"
                class="shrink-0 whitespace-nowrap"
                @click="emit('recalculate')"
              >
                {{ t('organize.card.recalculateShort') }}
              </UButton>
              <UButton
                v-else-if="!isMarkStale && !isLinkEntries"
                size="sm"
                color="neutral"
                variant="outline"
                :icon="icons.edit"
                :disabled="busy || disabled || reviseBusy || isTargetDeleted"
                class="shrink-0 whitespace-nowrap"
                @click="openEditor"
              >
                {{ t('organize.card.editShort') }}
              </UButton>
              <UButton
                v-else
                size="sm"
                color="neutral"
                variant="ghost"
                :icon="icons.cancel"
                :disabled="busy || disabled || reviseBusy"
                class="shrink-0 whitespace-nowrap"
                @click="emit('dismiss', suggestion.id)"
              >
                {{ t('organize.card.dismiss') }}
              </UButton>
              <UDropdownMenu
                v-if="mobileMoreMenuItems.length"
                :items="mobileMoreMenuItems"
                :content="{ align: 'end', side: 'top' }"
                :ui="{ content: 'min-w-40' }"
              >
                <UButton
                  size="sm"
                  color="neutral"
                  variant="outline"
                  :trailing-icon="icons.chevronDown"
                  :aria-label="t('organize.card.moreActionsAria')"
                  class="shrink-0 whitespace-nowrap"
                >
                  {{ t('organize.card.more') }}
                </UButton>
              </UDropdownMenu>
            </template>
            <template v-else>
              <UButton
                v-if="canRecalculate"
                size="sm"
                color="neutral"
                variant="outline"
                :icon="icons.refresh"
                :disabled="busy || disabled || reviseBusy"
                @click="emit('recalculate')"
              >
                {{ t('organize.card.recalculateOnly') }}
              </UButton>
              <UButton
                v-if="!isMarkStale && !isLinkEntries"
                size="sm"
                color="neutral"
                variant="outline"
                :icon="icons.edit"
                :disabled="busy || disabled || reviseBusy || isTargetDeleted"
                @click="openEditor"
              >
                <span>{{ t('organize.card.deltaEdit') }}</span>
                <span class="k-kbd-hint" aria-hidden="true">
                  <UKbd value="e" variant="subtle" />
                </span>
              </UButton>
              <UButton
                size="sm"
                color="neutral"
                variant="ghost"
                :icon="icons.cancel"
                :disabled="busy || disabled || reviseBusy"
                @click="emit('dismiss', suggestion.id)"
              >
                <span>{{ t('organize.card.dismiss') }}</span>
                <span class="k-kbd-hint" aria-hidden="true">
                  <UKbd value="d" variant="subtle" />
                </span>
              </UButton>
            </template>
          </template>
          <template v-else>
            <UButton
              size="sm"
              :icon="icons.check"
              :loading="busy"
              :disabled="disabled || reviseBusy || Boolean(editValidationProblem)"
              @click="applyEdited"
            >
              {{ t('organize.card.saveAndApply') }}
            </UButton>
            <UButton
              size="sm"
              color="neutral"
              variant="ghost"
              :icon="icons.cancel"
              :disabled="busy || disabled || reviseBusy"
              @click="requestCloseEditor"
            >
              <span>{{ t('organize.card.exitEdit') }}</span>
              <span class="k-kbd-hint" aria-hidden="true">
                <UKbd value="escape" variant="subtle" />
              </span>
            </UButton>
          </template>
        </div>

        <div v-if="position && totalCount" class="decision-meta tabular-nums">
          <span class="decision-pos">{{ vt.pos }}</span>
        </div>
      </div>
    </footer>
  </div>

  <!-- 独立卡片态（用于单条深度查重抽屉等场景） -->
  <article v-else class="k-card suggestion-card">
    <header class="card-head">
      <div class="card-head-main">
        <span class="k-tag pill-strong is-card-kind">
          <UIcon :name="dreamKindIcons[suggestion.kind]" class="k-icon-13" aria-hidden="true" />
          <span>{{ dreamKindLabels[suggestion.kind] }}</span>
        </span>
        <span
          class="card-target-title"
          :title="baseEntry ? titleWithId(displayTitle, baseEntry.shortId) : displayTitle"
        >
          {{ displayTitle }}
        </span>
        <span v-if="showSyncPill" class="k-tag pill-strong" :class="syncTagClass">
          <UIcon :name="dreamSyncStateIcons[syncState]" class="k-icon-12" aria-hidden="true" />
          <span>{{ dreamSyncStateLabels[syncState] }}</span>
        </span>
        <span v-if="baseEntry?.isPinned" class="k-tag is-neutral">
          <UIcon
            :name="bootModeIcons[effectiveBootMode(baseEntry)]"
            class="k-icon-11"
            aria-hidden="true"
          />
          <span>{{ t('organize.card.pinnedTag') }}</span>
        </span>
      </div>
      <time
        class="text-xs text-muted"
        :datetime="suggestion.createdAt"
        :title="formatTime(suggestion.createdAt)"
      >
        {{ formatRelative(suggestion.createdAt) }}
      </time>
    </header>

    <NoteLine v-if="syncBanner" :tone="syncBanner.tone" flush :icon="syncBanner.icon">
      {{ syncBanner.text }}
    </NoteLine>

    <!-- 整理发现的疑似明文凭据告警 -->
    <NoteLine v-if="suggestionSecretWarnings.length" tone="warning" flush :icon="icons.shieldAlert">
      {{ vt.secrets }}
      <template #detail>
        <span class="secret-warn-list">
          <span v-for="(w, idx) in suggestionSecretWarnings" :key="idx" class="secret-warn-item">
            <span class="secret-warn-label">{{ w.label }}</span>
            <span v-if="w.location" class="secret-warn-loc">{{ w.location }}</span>
            <code v-if="w.maskedSnippet" class="k-tag font-mono">
              {{ w.maskedSnippet }}
            </code>
          </span>
        </span>
      </template>
      <template #actions>
        <UButton
          v-if="baseEntry && !isDistillEpisode"
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.edit"
          :to="entryRoute(baseEntry.shortId)"
        >
          {{ t('organize.card.editAndSaveSecret') }}
        </UButton>
        <UButton
          v-else-if="!editing && !isMarkStale && !isLinkEntries"
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.edit"
          @click="openEditor"
        >
          {{ t('organize.card.editAndReplace') }}
        </UButton>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="icons.credentials"
          :to="{ name: 'credentials', query: { new: '1' } }"
        >
          {{ t('organize.card.newCredential') }}
        </UButton>
      </template>
    </NoteLine>

    <!-- 唯一亮纸核心变更区 -->
    <div class="k-card card-delta-surface">
      <div v-if="editing" class="edit-box">
        <div v-if="revisedReason" ref="revisePreviewRef" class="revise-preview-panel">
          <div class="revise-preview-head">
            <span class="revise-preview-lead">
              <UIcon :name="icons.sparkles" class="k-icon-13 k-icon-muted" aria-hidden="true" />
              <span>{{ t('organize.card.revisedDraftHeading') }}</span>
            </span>
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              :icon="showRevisedDiff ? icons.chevronUp : icons.compare"
              @click="showRevisedDiff = !showRevisedDiff"
            >
              {{ vt.revDiff }}
            </UButton>
          </div>
          <p class="revise-preview-reason">
            <WikiText :text="revisedReason" :titles="knownTitles" :mark-missing="false" compact />
          </p>
          <NoteLine v-if="hasLostRefs || integrity?.severeShrink" tone="warning" flush>
            {{ integrityMessage }}
          </NoteLine>
          <DiffViewer
            v-if="showRevisedDiff"
            :before="reviseDiffBefore"
            :after="draft.content"
            :context="3"
            :expand-step="10"
            max-height="16rem"
            :empty-text="t('organize.card.reviseDiffEmpty')"
          />
        </div>
        <NoteLine v-if="editDriftNotice" tone="warning" flush :icon="icons.warning">
          {{ editDriftNotice }}
          <template v-if="baseEntry && !isDistillEpisode && !isAdjustBootMode" #actions>
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.refresh"
              :disabled="busy || disabled || reviseBusy"
              @click="loadLatestBaseContent"
            >
              {{ t('organize.card.loadLatestBody') }}
            </UButton>
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              :icon="showEditLatestDiff ? icons.chevronUp : icons.compare"
              @click="showEditLatestDiff = !showEditLatestDiff"
            >
              {{ vt.latDiff }}
            </UButton>
          </template>
        </NoteLine>
        <DiffViewer
          v-if="showEditLatestDiff && baseEntry && !isDistillEpisode"
          :before="baseEntry.content"
          :after="draft.content"
          :context="3"
          :expand-step="10"
          max-height="16rem"
          :empty-text="t('organize.card.latestDiffEmpty')"
        />
        <div class="grid gap-3 sm:grid-cols-2">
          <UFormField :label="t('organize.card.fieldTitle')">
            <template #label>
              <span class="field-label">
                <UIcon :name="icons.heading" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                <span>{{ t('organize.card.fieldTitle') }}</span>
              </span>
            </template>
            <UInput v-model="draft.title" :maxlength="ENTRY_TITLE_MAX" class="w-full" />
          </UFormField>
          <UFormField :label="t('organize.card.fieldTopics')">
            <template #label>
              <span class="field-label">
                <UIcon :name="icons.topic" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                <span>{{ t('organize.card.fieldTopics') }}</span>
              </span>
            </template>
            <UInputTags
              v-model="draft.topics"
              add-on-blur
              :placeholder="t('organize.card.topicsPlaceholder')"
              class="w-full"
            />
          </UFormField>
        </div>
        <UFormField :label="t('organize.card.fieldSummaryOptional')">
          <template #label>
            <span class="field-label">
              <UIcon :name="icons.summary" class="k-icon-13 k-icon-muted" aria-hidden="true" />
              <span>{{ t('organize.card.fieldSummaryOptional') }}</span>
            </span>
          </template>
          <UTextarea
            v-model="draft.summary"
            :rows="2"
            autoresize
            :maxrows="4"
            :maxlength="ENTRY_SUMMARY_MAX"
            class="w-full"
          />
        </UFormField>
        <SecretAlertBox :matches="editSecretMatches" @capture="openEditSecretCapture" />
        <UFormField :label="t('organize.card.fieldContent')">
          <template #label>
            <span class="field-label">
              <UIcon :name="icons.file" class="k-icon-13 k-icon-muted" aria-hidden="true" />
              <span>{{ t('organize.card.fieldContent') }}</span>
            </span>
          </template>
          <UTextarea v-model="draft.content" :rows="8" autoresize class="w-full font-mono" />
        </UFormField>
        <div class="grid gap-3 sm:grid-cols-2">
          <UFormField :label="t('organize.card.fieldDisclosureOptional')">
            <UInput v-model="draft.disclosure" :maxlength="DISCLOSURE_MAX" class="w-full" />
          </UFormField>
          <UFormField :label="t('organize.card.fieldChangeSummaryOptional')">
            <UInput v-model="draft.changeSummary" :maxlength="CHANGE_SUMMARY_MAX" class="w-full" />
          </UFormField>
        </div>
        <UFormField :label="t('organize.card.fieldScope')">
          <SceneScopePicker v-model="draftScope" />
        </UFormField>
        <div class="flex flex-wrap items-center gap-6">
          <UFormField :label="t('organize.card.fieldBootMode')">
            <template #label>
              <span class="field-label">
                <UIcon :name="icons.pin" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                <span>{{ t('organize.card.fieldBootMode') }}</span>
              </span>
            </template>
            <SegmentedChoice
              v-model="draft.bootMode"
              :items="bootModeChoices"
              :label="t('organize.card.fieldBootMode')"
              compact
            />
          </UFormField>
          <USwitch
            v-if="hasArchivedNotes"
            v-model="draft.applyArchivedNotes"
            :label="t('organize.card.archiveNotesSwitch')"
          />
        </div>
        <p v-if="editValidationProblem" class="text-xs text-error" role="alert">
          {{ editValidationProblem }}
        </p>
      </div>

      <template v-else-if="isMarkStale">
        <!-- 标记过时记忆 -->
        <div v-if="baseEntry" class="structure-strip tabular-nums">
          <span class="strip-role">
            <UIcon :name="icons.remove" class="k-icon-13 text-error" aria-hidden="true" />
            <span>{{ t('organize.card.pendingTrashRole') }}</span>
          </span>
          <span class="k-compare-new" :title="titleWithId(baseEntry.title, baseEntry.shortId)">
            {{ baseEntry.title }}
          </span>
          <span class="text-xs text-muted">{{ charCountText(baseEntry.content.length) }}</span>
          <span v-if="baseEntry.isPinned" class="k-tag is-neutral">
            <UIcon
              :name="bootModeIcons[effectiveBootMode(baseEntry)]"
              class="k-icon-11"
              aria-hidden="true"
            />
            <span>{{ bootModeLabels[effectiveBootMode(baseEntry)] }}</span>
          </span>
        </div>
        <div class="k-guard impact-bar is-err">
          <UIcon :name="icons.warning" class="k-icon-14 impact-icon" aria-hidden="true" />
          <span>{{ t('organize.card.impactMarkStale') }}</span>
        </div>
        <pre v-if="baseEntry?.content" class="k-code-box preview-box">{{ baseEntry.content }}</pre>
      </template>

      <template v-else>
        <!-- 合并结构 -->
        <div
          v-if="isMergeDuplicates && baseEntry && mergedSourceEntries.length"
          class="structure-strip"
        >
          <span class="strip-role">{{ t('organize.card.keepTarget') }}</span>
          <span class="k-compare-new" :title="titleWithId(baseEntry.title, baseEntry.shortId)">
            {{ baseEntry.title }}
          </span>
          <UIcon :name="icons.back" class="k-icon-13 compare-arrow" aria-hidden="true" />
          <span class="strip-role">{{ t('organize.card.mergeSource') }}</span>
          <template v-for="(src, idx) in mergedSourceEntries" :key="src.id">
            <span v-if="idx > 0" class="text-muted">{{ t('organize.card.listSep') }}</span>
            <span class="k-compare-old" :title="titleWithId(src.title, src.shortId)">
              {{ src.title }}
            </span>
          </template>
        </div>

        <!-- 启动加载前后对照 -->
        <div
          v-if="isAdjustBootMode && baseEntry && suggestion.proposedBootMode"
          class="k-compare-strip title-compare"
        >
          <span class="compare-label">{{ t('organize.card.bootModeAdjust') }}</span>
          <span class="k-compare-old compare-mode">
            <UIcon :name="bootModeIcons[currentBootMode]" class="k-icon-13" aria-hidden="true" />
            <span>{{ bootModeLabels[currentBootMode] }}</span>
          </span>
          <UIcon :name="icons.inherits" class="k-icon-13 compare-arrow" aria-hidden="true" />
          <span class="k-compare-new compare-mode">
            <UIcon
              :name="bootModeIcons[suggestion.proposedBootMode]"
              class="k-icon-13"
              aria-hidden="true"
            />
            <span>{{ bootModeLabels[suggestion.proposedBootMode] }}</span>
          </span>
        </div>

        <!-- 补全双链清单 -->
        <div v-if="isLinkEntries && suggestion.proposedLinks?.length" class="card-links-wrap">
          <span class="sub-eyebrow">
            <UIcon :name="icons.links" class="k-icon-13" aria-hidden="true" />
            <span>{{ t('organize.card.deltaLinks') }}</span>
          </span>
          <ul class="link-checklist">
            <li
              v-for="link in suggestion.proposedLinks"
              :key="link.targetShortId"
              class="link-check-item"
            >
              <div class="link-check-label">
                <label class="link-check-hit" @click.stop>
                  <UCheckbox
                    :aria-label="selectLinkAria(link)"
                    :model-value="selectedLinkShortIds.includes(link.targetShortId)"
                    :disabled="busy"
                    @update:model-value="toggleProposedLink(link.targetShortId)"
                  />
                </label>
                <span class="link-check-body">
                  <span class="link-check-top">
                    <RouterLink
                      :to="entryRoute(link.targetShortId)"
                      class="link-target-link text-primary font-medium"
                      :title="
                        link.targetTitle
                          ? titleWithId(link.targetTitle, link.targetShortId)
                          : link.targetShortId
                      "
                    >
                      {{ link.targetTitle || link.targetShortId }}
                    </RouterLink>
                    <span v-if="link.relation" class="k-tag is-info">{{ link.relation }}</span>
                    <span v-if="link.anchorHeading" class="text-xs text-muted">{{
                      anchorSectionText(link.anchorHeading)
                    }}</span>
                  </span>
                  <p v-if="link.reason" class="link-reason">
                    <WikiText
                      :text="link.reason"
                      :titles="knownTitles"
                      :mark-missing="false"
                      compact
                    />
                  </p>
                </span>
              </div>
            </li>
          </ul>
        </div>

        <!-- 规范与精简分项勾选 -->
        <div
          v-if="showPartialChecks"
          class="partial-row"
          role="group"
          :aria-label="t('organize.card.partialGroupAria')"
        >
          <span class="partial-label">
            <UIcon :name="icons.listChecks" class="k-icon-13" aria-hidden="true" />
            <span>{{ t('organize.card.partialLabel') }}</span>
          </span>
          <UCheckbox
            v-if="hasTitleChange"
            v-model="parts.title"
            size="sm"
            :label="t('organize.card.partTitle')"
            :disabled="busy"
            class="part-check"
            :ui="partCheckUi"
          />
          <UCheckbox
            v-if="hasSummaryChange"
            v-model="parts.summary"
            size="sm"
            :label="t('organize.card.partSummary')"
            :disabled="busy"
            class="part-check"
            :ui="partCheckUi"
          />
          <UCheckbox
            v-if="hasTopicsChange"
            v-model="parts.topics"
            size="sm"
            :label="t('organize.card.partTopics')"
            :disabled="busy"
            class="part-check"
            :ui="partCheckUi"
          />
          <UCheckbox
            v-if="isProposedDisclosureNew"
            v-model="parts.disclosure"
            size="sm"
            :label="t('organize.card.partDisclosure')"
            :disabled="busy"
            class="part-check"
            :ui="partCheckUi"
          />
          <UCheckbox
            v-if="hasContentChange || hasArchivedNotes"
            v-model="parts.content"
            size="sm"
            :label="vt.partBody"
            :disabled="busy"
            class="part-check"
            :ui="partCheckUi"
          />
        </div>

        <!-- 旧标题 → 新标题前后对照 -->
        <div
          v-if="hasTitleChange && baseEntry && (!isTidy || parts.title)"
          class="k-compare-strip title-compare"
        >
          <span class="compare-label">{{ t('organize.card.titleCompare') }}</span>
          <span class="k-compare-old">{{ baseEntry.title }}</span>
          <UIcon :name="icons.inherits" class="k-icon-13 compare-arrow" aria-hidden="true" />
          <span class="k-compare-new">{{ suggestion.proposedTitle }}</span>
        </div>

        <div
          v-if="hasTopicsChange && baseEntry && (!isTidy || parts.topics)"
          class="k-compare-strip title-compare"
        >
          <span class="compare-label">{{ t('organize.card.topicsCompare') }}</span>
          <span class="k-compare-old">{{ vt.topicsOld }}</span>
          <UIcon :name="icons.inherits" class="k-icon-13 compare-arrow" aria-hidden="true" />
          <span class="k-compare-new">{{ vt.topicsNew }}</span>
        </div>

        <!-- 建议现行概要预览 -->
        <div
          v-if="isClearingSummary && baseEntry && (!isTidy || parts.summary)"
          class="k-compare-strip title-compare"
        >
          <span class="compare-label">{{ t('organize.card.summaryLabel') }}</span>
          <span class="k-compare-old">{{ baseEntry.summary }}</span>
          <UIcon :name="icons.inherits" class="k-icon-13 compare-arrow" aria-hidden="true" />
          <span class="k-compare-new">{{ t('organize.card.cleared') }}</span>
        </div>
        <div
          v-else-if="suggestion.proposedSummary?.trim() && (!isTidy || parts.summary)"
          class="k-callout summary-preview"
        >
          <span class="summary-preview-label">
            <UIcon :name="icons.summary" class="k-icon-13" aria-hidden="true" />
            <span>{{ t('organize.card.proposedSummaryLabel') }}</span>
          </span>
          <p class="m-0">
            <WikiText
              :text="suggestion.proposedSummary ?? ''"
              :titles="knownTitles"
              :mark-missing="false"
              compact
            />
          </p>
        </div>

        <div
          v-if="!isAdjustBootMode && hasBootModeChange && baseEntry && suggestion.proposedBootMode"
          class="k-compare-strip title-compare"
        >
          <span class="compare-label">{{ t('organize.card.bootModeLabel') }}</span>
          <span class="k-compare-old">{{ bootModeLabels[currentBootMode] }}</span>
          <UIcon :name="icons.inherits" class="k-icon-13 compare-arrow" aria-hidden="true" />
          <span class="k-compare-new">{{ bootModeLabels[suggestion.proposedBootMode] }}</span>
        </div>

        <!-- 非编辑审阅态适用场景、来源设备与触发场景 -->
        <div v-if="showScopeReview" class="k-card scope-review">
          <div class="scope-review-row">
            <span class="scope-review-label">
              <UIcon :name="icons.sliders" class="k-icon-13" aria-hidden="true" />
              <span>{{ t('organize.card.scopeToWrite') }}</span>
            </span>
            <div class="scope-review-chips">
              <template v-if="scopeTagGroups.length">
                <span v-for="group in scopeTagGroups" :key="group.key" class="scope-group">
                  <span class="scope-group-name">
                    <UIcon :name="group.icon" class="k-icon-12" aria-hidden="true" />
                    <span>{{ group.label }}</span>
                  </span>
                  <span
                    v-for="val in group.items"
                    :key="`${group.key}:${val}`"
                    class="k-tag scope-chip"
                  >
                    {{ val }}
                  </span>
                </span>
              </template>
              <span v-else class="k-tag is-neutral scope-chip-universal">
                <UIcon :name="icons.globe" class="k-icon-12" aria-hidden="true" />
                <span>{{ t('organize.card.scopeGlobal') }}</span>
              </span>
              <span
                v-for="label in widenedScopeLabels"
                :key="`widen:${label}`"
                class="k-tag is-warn"
              >
                <UIcon :name="icons.globe" class="k-icon-12" aria-hidden="true" />
                <span>{{ label }}</span>
              </span>
              <span
                v-for="dev in sourceDeviceKeys"
                :key="`dev:${dev}`"
                class="k-tag is-info scope-chip-device"
              >
                <UIcon :name="icons.deviceDesktop" class="k-icon-12" aria-hidden="true" />
                <span class="scope-device-label">{{ t('organize.card.sourceDevice') }}</span>
                <span class="scope-device-value font-mono">{{ dev }}</span>
              </span>
            </div>
          </div>
          <div v-if="sourceEpisodeProvenance" class="scope-review-row">
            <span class="scope-review-label">
              <UIcon :name="icons.history" class="k-icon-13" aria-hidden="true" />
              <span>{{ t('organize.card.provenanceLabel') }}</span>
            </span>
            <div class="scope-review-chips tabular-nums">
              <span class="k-tag scope-chip">{{ vt.provEps }}</span>
              <span v-if="sourceEpisodeProvenance.projects.length" class="k-tag scope-chip">{{
                vt.provProj
              }}</span>
              <span v-if="sourceEpisodeProvenance.dateRange" class="k-tag scope-chip">
                {{ sourceEpisodeProvenance.dateRange }}
              </span>
            </div>
          </div>
          <div v-if="distillBootMode" class="scope-review-row">
            <span class="scope-review-label">
              <UIcon :name="icons.pin" class="k-icon-13" aria-hidden="true" />
              <span>{{ t('organize.card.proposedBootMode') }}</span>
            </span>
            <span class="k-tag is-ok">
              <UIcon :name="bootModeIcons[distillBootMode]" class="k-icon-12" aria-hidden="true" />
              <span>{{ bootModeLabels[distillBootMode] }}</span>
            </span>
          </div>
          <div v-if="isDistillEpisode && effectiveTopics.length" class="scope-review-row">
            <span class="scope-review-label">
              <UIcon :name="icons.topic" class="k-icon-13" aria-hidden="true" />
              <span>{{ t('organize.card.fieldTopics') }}</span>
            </span>
            <div class="scope-review-chips">
              <span v-for="tag in effectiveTopics" :key="`topic:${tag}`" class="k-tag scope-chip">
                {{ tag }}
              </span>
            </div>
          </div>
          <div v-if="effectiveDisclosure && (!isTidy || parts.disclosure)" class="scope-review-row">
            <span class="scope-review-label">
              <UIcon :name="icons.trigger" class="k-icon-13" aria-hidden="true" />
              <span>{{ vt.disclosure }}</span>
            </span>
            <span class="scope-disclosure-text">{{ effectiveDisclosure }}</span>
          </div>
        </div>

        <!-- 正文对比 / 预览 -->
        <p v-if="isTidy && hasContentChange && !parts.content" class="skip-content-note">
          {{ t('organize.card.skippedContentNote') }}
        </p>
        <DiffViewer
          v-else-if="effectiveProposedContent !== null && hasDiffChanges"
          :before="baseEntry?.content ?? ''"
          :after="effectiveProposedContent"
          :context="3"
          :expand-step="10"
          max-height="22rem"
        />
        <pre
          v-else-if="isDistillEpisode && suggestion.proposedContent"
          class="k-code-box preview-box"
          >{{ suggestion.proposedContent }}</pre>
      </template>

      <details
        v-if="hasArchivedNotes && (editing ? draft.applyArchivedNotes : !isTidy || parts.content)"
        class="k-disclosure archived-notes"
      >
        <summary>
          <span class="archived-summary-lead">
            <UIcon
              :name="icons.chevronRight"
              class="k-icon-13 k-icon-muted archived-chevron"
              aria-hidden="true"
            />
            <UIcon :name="icons.history" class="k-icon-13 k-icon-muted" aria-hidden="true" />
            <span>{{ vt.archived }}</span>
          </span>
        </summary>
        <ul class="k-disclosure-body archived-list">
          <li v-for="(item, idx) in suggestion.archivedNotes" :key="idx">
            <span v-if="item.occurredAt" class="archived-date font-mono">
              {{ formatShort(item.occurredAt) }}
            </span>
            <WikiText :text="item.note" :titles="knownTitles" :mark-missing="false" compact />
          </li>
        </ul>
      </details>

      <!-- 单轮无状态按说明修订指令栏 -->
      <div v-if="showReviseBar" class="revise-bar">
        <div class="revise-bar-row">
          <UInput
            v-model="reviseInstruction"
            size="sm"
            :maxlength="REVISE_INSTRUCTION_MAX"
            :disabled="busy || disabled || reviseBusy"
            :placeholder="t('organize.card.revisePlaceholder')"
            :aria-label="t('organize.card.reviseAria')"
            class="revise-input"
            @keydown="onReviseKeydown"
          />
          <UButton
            size="sm"
            color="neutral"
            variant="outline"
            :icon="icons.sparkles"
            :loading="reviseBusy"
            :disabled="busy || disabled || reviseBusy || !reviseInstruction.trim()"
            @click="submitRevise"
          >
            {{ t('organize.card.reviseAction') }}
          </UButton>
          <UButton
            v-if="reviseBusy"
            size="sm"
            color="neutral"
            variant="ghost"
            :icon="icons.cancel"
            @click="cancelRevise"
          >
            {{ t('organize.card.cancelRevise') }}
          </UButton>
        </div>
        <p v-if="reviseError" class="text-xs text-error" role="alert">{{ reviseError }}</p>
      </div>
    </div>

    <!-- 弱化整理的 AI 理由行 -->
    <p class="card-reason">
      <span class="card-reason-prefix">
        <UIcon :name="icons.lightbulb" class="k-icon-13" aria-hidden="true" />
        <span>{{ t('organize.card.reasonLabel') }}</span>
      </span>
      <WikiText :text="suggestion.reason" :titles="knownTitles" :mark-missing="false" compact />
    </p>

    <div v-if="suggestion.entries.length > 1" class="card-affected">
      <span class="sub-eyebrow">
        <UIcon :name="icons.file" class="k-icon-13" aria-hidden="true" />
        <span>{{ t('organize.card.involvedAria') }}</span>
      </span>
      <ul class="card-affected-list">
        <li v-for="entry in suggestion.entries" :key="entry.id">
          <RouterLink
            :to="entryRoute(entry.shortId)"
            class="card-affected-link text-primary"
            :title="titleWithId(entry.title, entry.shortId)"
          >
            {{ entry.title }}
          </RouterLink>
          <span class="text-xs text-muted">{{ entryKindLabels[entry.kind] }}</span>
          <span v-if="entry.deviceKey" class="k-tag is-neutral">
            <UIcon :name="icons.deviceDesktop" class="k-icon-11" aria-hidden="true" />
            <span class="font-mono">{{ entry.deviceKey }}</span>
          </span>
          <span v-if="entry.isPinned" class="k-tag is-neutral">
            <UIcon
              :name="bootModeIcons[effectiveBootMode(entry)]"
              class="k-icon-11"
              aria-hidden="true"
            />
            <span>{{ t('organize.card.pinnedTag') }}</span>
          </span>
          <span v-if="entry.id === suggestion.keepId" class="k-tag is-ok">
            <UIcon :name="icons.check" class="k-icon-11" aria-hidden="true" />
            <span>{{ t('organize.card.keepTarget') }}</span>
          </span>
          <span v-else-if="isMergeDuplicates" class="k-tag is-err">
            <UIcon :name="icons.merge" class="k-icon-11" aria-hidden="true" />
            <span>{{ t('organize.card.toMerge') }}</span>
          </span>
        </li>
      </ul>
    </div>

    <!-- 合并重复时的全库反链自动重定向提示 -->
    <NoteLine
      v-if="isMergeDuplicates && (suggestion.affectedBacklinkCount ?? 0) > 0"
      tone="warning"
      flush
    >
      {{ vt.backlinks }}
    </NoteLine>

    <!-- 完整性护栏条 -->
    <div
      v-if="integrity"
      class="k-guard guard-strip tabular-nums"
      :class="
        hasLostRefs || (!isTidy && integrity.severeShrink)
          ? 'is-err'
          : !hasLostRefs && isTidy && integrity.severeShrink
            ? 'is-warn'
            : 'is-ok'
      "
    >
      <span class="guard-status">
        <UIcon
          :name="
            hasLostRefs ? icons.shieldAlert : integrity.severeShrink ? icons.warning : icons.check
          "
          class="k-icon-14 guard-icon"
          aria-hidden="true"
        />
        {{ integrityMessage }}
      </span>
      <span v-if="showLinksMetric" class="guard-meta">{{ vt.links }}</span>
      <span v-if="showCredsMetric" class="guard-meta">{{ vt.creds }}</span>
      <span v-if="lengthDelta" class="guard-meta">{{ vt.len }}</span>
    </div>

    <footer class="card-actions">
      <template v-if="!editing">
        <UButton
          size="sm"
          :color="isMarkStale ? 'error' : 'primary'"
          :icon="primaryApplyIcon"
          :loading="busy"
          :disabled="disabled || reviseBusy || isTargetDeleted || !anyPartSelected"
          @click="applyDirect"
        >
          {{ primaryApplyLabel }}
        </UButton>
        <UButton
          v-if="!isMarkStale && !isLinkEntries"
          size="sm"
          color="neutral"
          variant="outline"
          :icon="icons.edit"
          :disabled="busy || disabled || reviseBusy || isTargetDeleted"
          @click="openEditor"
        >
          {{ t('organize.card.deltaEdit') }}
        </UButton>
        <UButton
          size="sm"
          color="neutral"
          variant="ghost"
          :icon="icons.cancel"
          :disabled="busy || disabled || reviseBusy"
          @click="emit('dismiss', suggestion.id)"
        >
          {{ t('organize.card.dismiss') }}
        </UButton>
      </template>
      <template v-else>
        <UButton
          size="sm"
          :icon="icons.check"
          :loading="busy"
          :disabled="disabled || reviseBusy || Boolean(editValidationProblem)"
          @click="applyEdited"
        >
          {{ t('organize.card.saveAndApply') }}
        </UButton>
        <UButton
          size="sm"
          color="neutral"
          variant="ghost"
          :icon="icons.cancel"
          :disabled="busy || disabled || reviseBusy"
          @click="requestCloseEditor"
        >
          {{ t('organize.card.exitEdit') }}
        </UButton>
      </template>
    </footer>
  </article>

  <InlineCredentialCaptureModal
    v-model:open="captureModalOpen"
    :initial-value="captureTarget?.match ?? ''"
    :initial-match="captureTarget"
    :default-realms="draftScope.realms"
    silent-success-toast
    :title="t('organize.card.captureModalTitle')"
    :action-label="t('organize.card.captureModalAction')"
    @saved="onEditSecretSaved"
  />
  <ConsequenceModal
    :open="pendingSecretConfirm !== null"
    tone="error"
    :title="t('organize.card.secretConfirmTitle')"
    :title-icon="icons.shieldAlert"
    :consequences="secretConfirmConsequences"
    :action="t('organize.card.secretConfirmAction')"
    :action-icon="icons.warning"
    :busy="busy"
    @confirm="confirmSecretApply"
    @close="pendingSecretConfirm = null"
  />
</template>

<style scoped>
/* ---- 全高审校台态（整理页右栏） ---- */
.workbench-shell {
  background: var(--ui-bg-bright);
}
.mobile-back-bar {
  background: var(--ui-bg);
}
.mobile-back-nav {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.mobile-back-pos {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.fullscreen-top-bar {
  flex: none;
  padding: 6px 28px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
.fullscreen-top-inner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  width: 100%;
  max-width: 1360px;
  margin-inline: auto;
}
.fullscreen-top-nav {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}
.fullscreen-pos {
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-toned);
}
.workbench-scroll {
  container-type: inline-size;
}
.workbench-inner {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
  max-width: 980px;
  margin-inline: auto;
}
.workbench-shell.is-split-diff .workbench-inner,
.workbench-shell.is-split-diff .decision-bar-inner {
  max-width: 1240px;
}
.workbench-shell.is-fullscreen .workbench-inner,
.workbench-shell.is-fullscreen .decision-bar-inner {
  max-width: 1360px;
}
.workbench-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--ui-border);
}
.workbench-head-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}
.workbench-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.workbench-head-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  flex: none;
}
.workbench-time {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.workbench-title {
  font-size: 22px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
.workbench-reason {
  font-size: 14px;
  line-height: 1.6;
  color: var(--ui-text-toned);
  overflow-wrap: anywhere;
}
.workbench-reason-label,
.card-reason-prefix {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  vertical-align: text-bottom;
  font-weight: 600;
  color: var(--ui-text-muted);
}
.pill-strong {
  font-weight: 500;
}
.pill-strong.is-card-kind {
  border-color: var(--ui-rule);
  color: var(--ui-text-highlighted);
}
.related-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  padding-top: 4px;
}
.related-bar-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-muted);
}
.related-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.related-state-text {
  padding-left: 5px;
  border-left: 1px solid var(--ui-border);
  font-size: 12px;
  color: var(--ui-text-muted);
}
.related-state-text.is-replayable {
  color: var(--ui-info);
}
.related-state-text.is-already_satisfied {
  color: var(--ui-success);
}
.related-state-text.is-conflicted {
  color: var(--ui-warning);
}
.related-state-text.is-target_deleted {
  color: var(--ui-error);
}
.impact-bar {
  align-items: flex-start;
  flex-wrap: nowrap;
  gap: 7px;
  font-size: 13px;
  line-height: 1.55;
}
.involved-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
}
.involved-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.involved-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 8px;
}
.involved-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  background: var(--ui-bg-bright);
}
.involved-card-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.involved-card-link {
  font-size: 13px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.workbench-delta {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  background: var(--ui-bg-bright);
}
.workbench-decision-bar {
  flex: none;
  padding: 10px 28px;
  border-top: 1px solid var(--ui-rule);
  background: var(--ui-bg);
}
.decision-bar-inner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  width: 100%;
  max-width: 980px;
  margin-inline: auto;
}
.decision-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.decision-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.decision-pos {
  font-weight: 500;
  color: var(--ui-text-toned);
}
.section-eyebrow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}
.eyebrow-lead {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.sub-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}

/* 启动加载前后对比 */
.boot-transition {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: stretch;
  gap: 12px;
}
.boot-state-col {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px;
}
.boot-state-col.is-target {
  border-color: var(--ui-rule);
  border-left: 3px solid var(--ui-warning);
  background: var(--ui-bg-bright);
}
.boot-state-kicker {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.boot-state-name {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 16px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.boot-state-col.is-target .boot-state-icon {
  color: var(--ui-warning);
}
.boot-state-detail {
  font-size: 14px;
  line-height: 1.55;
  color: var(--ui-text-toned);
}
.boot-arrow-mid {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ui-text-muted);
}

/* 概要对照与启动目录预览 */
.summary-change {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--ui-border);
}
.summary-diff-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.summary-row {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  gap: 10px;
  align-items: baseline;
  font-size: 14px;
  line-height: 1.6;
}
.summary-tag {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.summary-old {
  color: var(--ui-text-muted);
  overflow-wrap: anywhere;
}
.summary-new {
  padding: 6px 10px;
  border-left: 2px solid var(--ui-success);
  background: var(--ui-diff-add-bg);
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
.index-preview-line {
  padding: 9px 12px;
  font-size: 14px;
  line-height: 1.6;
  color: var(--ui-text-toned);
  overflow-wrap: anywhere;
}
.index-preview-title {
  font-weight: 600;
  color: var(--ui-text-highlighted);
}

/* 双链清单（铺在亮纸面，以细线分隔） */
.card-links-wrap,
.link-write-preview {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.link-checklist {
  border-top: 1px solid var(--ui-border);
}
.link-check-item {
  padding: 10px 0;
  border-bottom: 1px solid var(--ui-border);
}
.link-check-label {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}
.link-check-hit {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  margin-top: 2px;
  cursor: pointer;
}
.link-check-body {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
  min-width: 0;
}
.link-check-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  font-size: 14px;
}
.link-reason {
  font-size: 13px;
  line-height: 1.55;
  color: var(--ui-text-toned);
}
.link-preview-code {
  border-color: var(--ui-border-accented);
  background: var(--ui-diff-add-bg);
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--ui-text-highlighted);
}

/* 合并与标题对照 */
.structure-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--ui-border);
  font-size: 14px;
  line-height: 1.55;
}
.strip-role {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}
.compare-label {
  flex: none;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.compare-mode {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.compare-arrow {
  color: var(--ui-text-dimmed);
}

/* 规范与精简分项勾选 */
.partial-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
  padding: 6px 0 10px;
  border-bottom: 1px solid var(--ui-border);
  font-size: 13px;
}
.partial-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}
.part-check {
  display: inline-flex;
  align-items: center;
}

.summary-preview {
  padding: 8px 12px;
  border-left: 2px solid var(--ui-success);
  background: var(--ui-diff-add-bg);
  line-height: 1.6;
}
.summary-preview-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 2px;
  font-size: 12px;
  color: var(--ui-text-muted);
}

.scope-review {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 12px;
}
.scope-review-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 10px;
  font-size: 13px;
  line-height: 1.55;
}
.scope-review-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}
.scope-review-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  min-width: 0;
  flex: 1;
}
.scope-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.scope-group-name {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.scope-chip {
  background: var(--ui-bg-bright);
  color: var(--ui-text-highlighted);
}
.scope-chip-universal {
  border-style: dashed;
}
.scope-chip-device {
  max-width: 100%;
  flex-wrap: wrap;
  white-space: normal;
}
.scope-device-label {
  flex: none;
  white-space: nowrap;
}
.scope-device-value {
  min-width: 0;
  word-break: break-all;
}
.scope-disclosure-text {
  min-width: 0;
  flex: 1;
  font-size: 13px;
  color: var(--ui-text);
  overflow-wrap: anywhere;
}

.skip-content-note {
  padding: 8px 12px;
  border: 1px dashed var(--ui-border-accented);
  font-size: 12px;
  color: var(--ui-text-muted);
}
.preview-box {
  max-height: 22rem;
  overflow: auto;
  padding: 10px 12px;
  border-color: var(--ui-border-accented);
  background: var(--ui-bg);
  font-size: 13px;
  line-height: 1.65;
}

.edit-box {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.revise-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 10px;
  border-top: 1px solid var(--ui-border);
}
.revise-bar-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.revise-input {
  flex: 1 1 14rem;
  min-width: 0;
}
.revise-preview-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--ui-border-accented);
  border-left: 3px solid var(--ui-rule);
  background: var(--ui-bg);
}
.revise-preview-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.revise-preview-lead {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.revise-preview-reason {
  font-size: 13px;
  line-height: 1.55;
  color: var(--ui-text);
  overflow-wrap: anywhere;
}
.field-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.archived-summary-lead {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.archived-chevron {
  transition: transform 150ms ease;
}
.archived-notes[open] .archived-chevron {
  transform: rotate(90deg);
}
.archived-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
}
.archived-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  padding-left: 10px;
  border-left: 2px solid var(--ui-border-accented);
  line-height: 1.55;
}
.archived-date {
  flex: none;
  font-size: 12px;
  color: var(--ui-text-muted);
}

.involved-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

/* 完整性护栏 */
.guard-status {
  display: inline-flex;
  align-items: flex-start;
  gap: 5px;
  font-weight: 500;
}
.guard-strip.is-ok .guard-status {
  color: var(--ui-success);
}
.guard-meta {
  color: var(--ui-text-muted);
}
.guard-strip.is-err .guard-meta {
  color: inherit;
}
.guard-icon {
  margin-top: 2px;
}
.impact-icon {
  margin-top: 3px;
}
.impact-bar.is-ok .impact-icon {
  color: var(--ui-success);
}

/* ---- 独立卡片态 ---- */
.suggestion-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 18px;
  border-color: var(--ui-border-accented);
}
.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.card-head-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.card-target-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
.card-delta-surface {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  background: var(--ui-bg-bright);
}
.card-reason {
  font-size: 13px;
  line-height: 1.6;
  color: var(--ui-text-toned);
  overflow-wrap: anywhere;
}
.card-affected {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 8px;
  border-top: 1px solid var(--ui-border);
}
.card-affected-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
}
.card-affected-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding-top: 4px;
}

.meta-preview-open,
.meta-preview-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.meta-preview-open.is-high-risk-meta {
  padding: 10px;
  border: 1px solid var(--ui-warning);
  border-left-width: 3px;
  background: color-mix(in srgb, var(--ui-warning) 5%, var(--ui-bg-bright));
}
.meta-preview-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 34px;
  padding: 5px 10px;
  font-size: 12px;
  color: var(--ui-text-highlighted);
  text-align: left;
  cursor: pointer;
}
.meta-preview-toggle:hover {
  background: var(--ui-bg-elevated);
}
.meta-preview-lead {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  font-weight: 500;
  white-space: nowrap;
}
.meta-preview-summary {
  color: var(--ui-text-muted);
}
.meta-preview-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  background: var(--ui-bg-bright);
}
.secret-warn-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 4px;
}
.secret-warn-item {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.secret-warn-label {
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.secret-warn-loc {
  color: var(--ui-text-muted);
}

@container (max-width: 640px) {
  .boot-transition {
    grid-template-columns: 1fr;
    gap: 8px;
  }
  .boot-arrow-mid {
    justify-content: flex-start;
    transform: rotate(90deg);
    width: 20px;
    height: 20px;
  }
  .summary-row {
    grid-template-columns: 1fr;
    gap: 4px;
  }
}
@media (max-width: 1279.98px) {
  .fullscreen-top-bar {
    padding: 6px 20px;
  }
  .workbench-scroll {
    padding: 16px 20px 24px;
  }
  .workbench-decision-bar {
    padding: 10px 20px;
  }
}
@media (max-height: 760px), (max-width: 767.98px) {
  .workbench-inner {
    gap: 8px;
  }
  .workbench-head {
    gap: 5px;
    padding-bottom: 8px;
  }
  .workbench-reason {
    font-size: 13px;
    line-height: 1.45;
  }
  .related-bar {
    padding-top: 2px;
    gap: 4px 6px;
  }
  .workbench-inner :deep(.note-line) {
    padding: 4px 0;
    gap: 4px 10px;
  }
  .workbench-inner :deep(.note-title) {
    font-size: 13px;
    line-height: 1.45;
  }
  .secret-warn-list {
    flex-direction: row;
    flex-wrap: wrap;
    gap: 4px 10px;
    margin-top: 2px;
  }
  .guard-strip,
  .impact-bar {
    padding: 5px 10px;
    gap: 4px 10px;
  }
  .involved-panel {
    padding: 8px 10px;
    gap: 6px;
  }
  .involved-card {
    padding: 6px 8px;
  }
  .workbench-delta {
    gap: 8px;
    padding: 10px 12px;
  }
  .partial-row {
    gap: 6px 12px;
    padding: 4px 0 6px;
  }
  .workbench-decision-bar {
    padding: 7px 16px;
  }
}
@media (min-width: 768px) and (max-height: 760px) {
  .workbench-scroll {
    padding: 10px 16px 18px;
  }
  .workbench-title {
    font-size: 19px;
    line-height: 1.3;
  }
}
@media (max-width: 767.98px) {
  .desktop-fullscreen-btn,
  .decision-pos,
  .decision-meta {
    display: none;
  }
  .workbench-scroll {
    padding: 8px 12px 16px;
  }
  .workbench-inner {
    gap: 6px;
  }
  .workbench-head {
    gap: 4px;
    padding-bottom: 6px;
  }
  .workbench-title {
    font-size: 18px;
    line-height: 1.3;
  }
  .workbench-reason.is-clamped {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    cursor: pointer;
  }
  .workbench-decision-bar {
    padding: 8px 12px;
  }
  .decision-bar-inner {
    flex-wrap: nowrap;
    gap: 6px;
  }
  .decision-actions {
    flex: 1;
    flex-wrap: nowrap;
    gap: 6px;
    min-width: 0;
  }
}
@media (pointer: coarse) {
  .meta-preview-toggle,
  .part-check {
    min-height: 36px;
  }
  .link-target-link,
  .involved-card-link,
  .card-affected-link {
    display: inline-flex;
    align-items: center;
    min-height: 36px;
  }
  .link-check-hit {
    width: 36px;
    height: 36px;
    margin: -8px -4px -8px -8px;
  }
}
</style>
