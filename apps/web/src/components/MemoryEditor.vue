<script setup lang="ts">
import {
  BOOT_MODES,
  CHANGE_SUMMARY_MAX,
  ChangeSummary,
  DISCLOSURE_MAX,
  effectiveBootMode,
  ENTRY_SUMMARY_MAX,
  ENTRY_TITLE_MAX,
  EntrySummary,
  EntryTitle,
  extractMarkdownOutline,
  hasDuplicateLeadingHeading,
  lintEntryHygiene,
  localizeContractMessage,
  normalizeSlugList,
  PINNED_FULL_SOFT_WARN_CHARS,
  stripDuplicateLeadingHeading,
  TOPICS_MAX,
  TopicTag,
  type BootMode,
  type EntryDetailResponse,
  type EntryFacetsSummary,
} from '@kioku/contracts'
import type { DropdownMenuItem } from '@nuxt/ui'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, useId, watch } from 'vue'
import { useRouter } from 'vue-router'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import {
  confirmDiscard,
  DISCARD_EDIT,
  hasUnsavedChanges,
  useUnsavedChangesGuard,
} from '../composables/unsavedChanges'
import { useCopy } from '../composables/useCopy'
import { useDebounced } from '../composables/useDebounced'
import { useMarkdownSyncScroll } from '../composables/useMarkdownSyncScroll'
import { useNow } from '../composables/useNow'
import { useSession } from '../composables/useSession'
import { useViewport } from '../composables/useViewport'
import { formatCredentialPlaceholder, replaceMatchAtRange } from '../credentials'
import { compactRailHistory, formatHistoryActorLabel } from '../historyTimeline'
import { activeLocale, intlLocale, t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import { isImeComposing } from '../keyboard'
import {
  bootModeDescriptions,
  bootModeIcons,
  bootModeLabels,
  credentialFieldLabel,
  envDisplayName,
  eventTypeIcons,
  eventTypeLabels,
} from '../labels'
import {
  splitWikiLinks,
  stripInlineMarkdown,
  type CredentialLinks,
  type WikiLinkTargets,
} from '../markdown'
import {
  clampRailWidth,
  computeMaxRailWidth,
  estimateElasticRailWidth,
  parseStoredRailWidth,
  RAIL_CONTAINER_MIN,
  RAIL_WIDTH_MIN,
} from '../readRail'
import { credentialRoute, entryRoute } from '../routes'
import { runtimeName } from '../runtimes'
import { findSecretMatches, type SecretMatch } from '../secretHint'
import {
  earliestValidTo,
  formatRelative,
  formatShort,
  formatTime,
  fromLocalInput,
  isExpired,
  toLocalInput,
  validToTooSoon,
} from '../time'
import { analyzeTitleHint, appendExtractedChangeNote } from '../titleHint'
import {
  readStoredBoolean,
  readStoredEnum,
  readStoredString,
  UI_STORAGE_KEYS,
  writeStoredBoolean,
  writeStoredString,
} from '../uiState'
import ConsequenceModal from './ConsequenceModal.vue'
import EntryLinksPanel from './EntryLinksPanel.vue'
import InlineCredentialCaptureModal, {
  type InlineCredentialSavedPayload,
} from './InlineCredentialCaptureModal.vue'
import MemoryContent from './MemoryContent.vue'
import MemoryHistoryDrawer from './MemoryHistoryDrawer.vue'
import QuickCaptureModal from './QuickCaptureModal.vue'
import SceneScopePicker, { type SceneScopeValue } from './SceneScopePicker.vue'
import SecretAlertBox from './SecretAlertBox.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import SingleTidyDrawer, { type SingleOrganizeMode } from './SingleTidyDrawer.vue'
import DiffViewer from './ui/DiffViewer.vue'
import NoteLine from './ui/NoteLine.vue'
import ReadFailureNote from './ui/ReadFailureNote.vue'
import SaveBar, { type SaveBarChange } from './ui/SaveBar.vue'
import WikiText from './ui/WikiText.vue'

const props = withDefaults(
  defineProps<{
    shortId: string
    facets?: EntryFacetsSummary | null
    fullscreen?: boolean
    showBack?: boolean
  }>(),
  { facets: null, fullscreen: false, showBack: false },
)

const emit = defineEmits<{
  changed: [detail: EntryDetailResponse]
  deleted: [shortId: string, permanent: boolean]
  restored: [detail: EntryDetailResponse]
  open: [shortId: string]
  toggleFullscreen: []
  back: []
}>()

const router = useRouter()
const toast = useToast()
const copy = useCopy()
const shortIdCopied = ref(false)
let shortIdCopyTimer: ReturnType<typeof setTimeout> | null = null
async function copyShortId() {
  const sid = entry.value?.shortId
  if (!sid) return
  const ok = await copy(sid)
  if (!ok) return
  shortIdCopied.value = true
  if (shortIdCopyTimer) clearTimeout(shortIdCopyTimer)
  shortIdCopyTimer = setTimeout(() => {
    shortIdCopied.value = false
    shortIdCopyTimer = null
  }, 1600)
}
const queryClient = useQueryClient()
const SAVE_SHORTCUT_KEYS = ['meta', 's'] as const

const queryKey = computed(() => ['entry', props.shortId] as const)
const detailQuery = useQuery({
  queryKey,
  queryFn: ({ queryKey: [, sid] }) => api.entry(sid),
})

type EditViewMode = 'edit' | 'split' | 'preview'
type EditorKey = {
  [K in WebMessageKey]: K extends `memories.editor.${infer S}` ? S : never
}[WebMessageKey]
type CreateKey = {
  [K in WebMessageKey]: K extends `memories.create.${infer S}` ? S : never
}[WebMessageKey]
const te = (k: EditorKey, p?: Record<string, string | number>) => t(`memories.editor.${k}`, p)
const tc = (k: CreateKey, p?: Record<string, string | number>) => t(`memories.create.${k}`, p)
const okToast = (k: EditorKey, p?: Record<string, string | number>) =>
  toast.add({ title: te(k, p), color: 'success' })
const errToast = (err: unknown, k: EditorKey) =>
  toast.add({ title: err instanceof ApiError ? err.message : te(k), color: 'error' })

const EDIT_VIEW_SPECS: readonly [EditViewMode, EditorKey, string, EditorKey][] = [
  ['edit', 'viewEdit', icons.edit, 'viewEditTitle'],
  ['split', 'viewSplit', icons.splitPane, 'viewSplitTitle'],
  ['preview', 'viewPreview', icons.reveal, 'viewPreviewTitle'],
]
const EDIT_VIEW_OPTIONS = computed(() =>
  EDIT_VIEW_SPECS.map(([value, lk, icon, tk]) => ({ value, label: te(lk), icon, title: te(tk) })),
)

const viewport = useViewport()
const isPhone = computed(() => viewport.value.width < 768)
const editorScrollWidth = ref(0)
const canSplitEdit = computed(
  () => !isPhone.value && (editorScrollWidth.value === 0 || editorScrollWidth.value >= 640),
)
const visibleEditViewOptions = computed(() =>
  canSplitEdit.value
    ? EDIT_VIEW_OPTIONS.value
    : EDIT_VIEW_OPTIONS.value.filter((opt) => opt.value !== 'split'),
)

const BOOT_MODE_OPTIONS = computed(() =>
  BOOT_MODES.map((value) => ({ value, label: bootModeLabels[value], icon: bootModeIcons[value] })),
)

const detail = ref<EntryDetailResponse | null>(null)
const entry = computed(() => detail.value?.entry ?? null)
const entryBootMode = computed<BootMode>(() =>
  entry.value ? effectiveBootMode(entry.value) : 'none',
)
const PERSISTED_EDIT_VIEWS = ['edit', 'split'] as const
const mode = ref<'read' | 'edit'>('read')
const preferredEditView = ref<EditViewMode>(
  readStoredEnum(UI_STORAGE_KEYS.editorView, PERSISTED_EDIT_VIEWS, 'edit'),
)
const editView = computed<EditViewMode>({
  get: () =>
    preferredEditView.value === 'split' && !canSplitEdit.value ? 'edit' : preferredEditView.value,
  set: (next) => {
    const resolved = next === 'split' && !canSplitEdit.value ? 'edit' : next
    preferredEditView.value = resolved
    if (resolved === 'edit' || resolved === 'split') {
      writeStoredString(UI_STORAGE_KEYS.editorView, resolved)
    }
  },
})
const syncScroll = ref(readStoredBoolean(UI_STORAGE_KEYS.editorSyncScroll, true))
const attrsOpen = ref(false)
const historyOpen = ref(false)
const focusedHistoryEventId = ref<number | null>(null)
const minValidTo = ref('')
const readContentRef = ref<InstanceType<typeof MemoryContent> | null>(null)
const previewScrollRef = ref<HTMLElement | null>(null)
const workbenchRef = ref<HTMLElement | null>(null)

watch(editView, async (next) => {
  if (next === 'split' && mode.value === 'edit') {
    await nextTick()
    workbenchRef.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }
})

watch(syncScroll, (next) => {
  writeStoredBoolean(UI_STORAGE_KEYS.editorSyncScroll, next)
})

const form = reactive({
  title: '',
  summary: '',
  content: '',
  disclosure: '',
  changeSummary: '',
  bootMode: 'none' as BootMode,
  topics: [] as string[],
  validTo: '',
})
const scope = ref<SceneScopeValue>({ envs: [], realms: [], projects: [], runtimes: [] })

const validToInput = (iso: string | null) => (iso ? toLocalInput(iso) : '')

const copyScope = (s: SceneScopeValue): SceneScopeValue => ({
  envs: [...s.envs],
  realms: [...s.realms],
  projects: [...s.projects],
  runtimes: [...s.runtimes],
})
const sameList = (a: readonly string[], b: readonly string[]) =>
  normalizeSlugList(a).join('\n') === normalizeSlugList(b).join('\n')
const sameScope = (a: SceneScopeValue, b: SceneScopeValue) =>
  sameList(a.envs, b.envs) &&
  sameList(a.realms, b.realms) &&
  sameList(a.projects, b.projects) &&
  sameList(a.runtimes, b.runtimes)
const scopeTotal = (s: SceneScopeValue) =>
  s.envs.length + s.realms.length + s.projects.length + s.runtimes.length

function loadDetail(next: EntryDetailResponse) {
  detail.value = next
  const e = next.entry
  form.title = e.title
  form.summary = e.summary ?? ''
  form.content = e.content
  form.disclosure = e.disclosure ?? ''
  form.changeSummary = ''
  form.bootMode = effectiveBootMode(e)
  form.topics = [...e.topics]
  form.validTo = validToInput(e.validTo)
  scope.value = copyScope(e)
}

function localizeIssue(issues: readonly { message: string }[], fallback: WebMessageKey): string {
  const msg = issues[0]?.message
  return msg ? localizeContractMessage(msg, activeLocale.value) : t(fallback)
}

function lintBootWarnings(
  title: string,
  content: string,
  summary: string,
  bootMode: BootMode,
  sc: SceneScopeValue,
  onlyOversized = false,
) {
  return lintEntryHygiene({ title, content, summary, bootMode, ...sc })
    .filter((w) =>
      onlyOversized
        ? w.code === 'pinned_oversized'
        : w.code === 'pinned_oversized' || w.code === 'pinned_missing_summary',
    )
    .map((w) => ({
      code: w.code,
      message:
        w.code === 'pinned_oversized'
          ? te('warnPinnedOversized', { count: content.length, limit: PINNED_FULL_SOFT_WARN_CHARS })
          : bootMode === 'index'
            ? te('warnIndexMissingSummary')
            : te('warnFullMissingSummary', { count: content.length }),
    }))
}

const dirtyChanges = computed<SaveBarChange[]>(() => {
  const e = entry.value
  if (!e || mode.value !== 'edit') return []
  const list: SaveBarChange[] = []
  const sep = te('listSep')
  const unset = te('unset')
  const cleared = te('cleared')
  const unlimited = te('unlimited')
  const push = (label: string, before: string, after: string) => list.push({ label, before, after })
  const normTitle = form.title.trim()
  if (normTitle !== e.title) {
    push(t('memories.create.fieldTitle'), e.title || unset, normTitle || cleared)
  }
  const normSummary = form.summary.replace(/[\r\n]+/g, ' ').trim()
  const baseSummary = e.summary?.trim() ?? ''
  if (normSummary !== baseSummary) {
    push(te('fieldSummary'), baseSummary || unset, normSummary || cleared)
  }
  if (form.content !== e.content) {
    push(
      te('fieldContent'),
      te('charCount', { count: e.content.length }),
      te('charCount', { count: form.content.length }),
    )
  }
  const normDisclosure = form.disclosure.trim()
  const baseDisclosure = e.disclosure?.trim() ?? ''
  if (normDisclosure !== baseDisclosure) {
    push(disclosureLabel.value, baseDisclosure || unset, normDisclosure || cleared)
  }
  const baseBootMode = effectiveBootMode(e)
  if (form.bootMode !== baseBootMode) {
    push(
      t('memories.create.fieldBootMode'),
      bootModeLabels[baseBootMode],
      bootModeLabels[form.bootMode],
    )
  }
  if (!sameList(form.topics, e.topics)) {
    push(
      t('memories.create.fieldTopics'),
      e.topics.join(sep) || unset,
      normalizeSlugList(form.topics).join(sep) || cleared,
    )
  }
  const scopePairs: [WebMessageKey, readonly string[], readonly string[], (v: string) => string][] =
    [
      ['memories.scope.env', scope.value.envs, e.envs, envDisplayName],
      ['memories.scope.realm', scope.value.realms, e.realms, (v) => v],
      ['memories.scope.project', scope.value.projects, e.projects, (v) => v],
      ['memories.scope.runtime', scope.value.runtimes, e.runtimes, runtimeName],
    ]
  for (const [lk, next, prev, fmt] of scopePairs) {
    if (!sameList(next, prev)) {
      push(
        t(lk),
        prev.map(fmt).join(sep) || unlimited,
        normalizeSlugList(next).map(fmt).join(sep) || unlimited,
      )
    }
  }
  if (form.validTo !== validToInput(e.validTo)) {
    const nextIso = form.validTo ? fromLocalInput(form.validTo) : null
    const perm = te('permanentValid')
    push(
      te('fieldValidTo'),
      e.validTo ? formatShort(e.validTo) : perm,
      nextIso ? formatShort(nextIso) : perm,
    )
  }
  return list
})

const dirtyCount = computed(() => dirtyChanges.value.length)
const dirty = computed(() => dirtyCount.value > 0)

const { leaving } = useUnsavedChangesGuard(dirty, {
  leavesOn: (to, from) => to.query.id !== from.query.id || to.name !== from.name,
})

const saveConflict = ref(false)
const conflictNoteRef = ref<HTMLElement | null>(null)
const latestServerDetail = computed<EntryDetailResponse | null>(() => {
  const remote = detailQuery.data.value
  const local = detail.value
  if (!remote || !local) return null
  if (remote.entry.shortId !== local.entry.shortId) return null
  return remote.entry.version > local.entry.version ? remote : null
})
const hasVersionConflict = computed(
  () => mode.value === 'edit' && (saveConflict.value || latestServerDetail.value !== null),
)

watch(
  () => detailQuery.data.value,
  (next) => {
    if (!next) return
    if (!detail.value || (!dirty.value && next.entry.version >= detail.value.entry.version)) {
      saveConflict.value = false
      loadDetail(next)
      if (next.entry.deletedAt && mode.value === 'edit') {
        mode.value = 'read'
      }
    }
  },
  { immediate: true },
)

const now = useNow(30_000)
const expiredNow = computed(() => Boolean(entry.value && isExpired(entry.value.validTo, now.value)))
const isDeleted = computed(() => Boolean(entry.value?.deletedAt))
const secretMatches = computed(() => (mode.value === 'edit' ? findSecretMatches(form.content) : []))
const editBootWarnings = computed(() =>
  mode.value === 'edit' && entry.value?.kind === 'entry'
    ? lintBootWarnings(form.title, form.content, form.summary, form.bootMode, scope.value)
    : [],
)
const titleHint = computed(() =>
  mode.value === 'edit'
    ? analyzeTitleHint(form.title, form.content)
    : { dirty: false, warnings: [], message: null, splittable: null },
)

function splitTitleToChangeSummary() {
  const split = titleHint.value.splittable
  if (!split) return
  form.title = split.cleanTitle
  form.changeSummary = appendExtractedChangeNote(form.changeSummary, split.extractedNote)
}

const validationProblem = computed(() => {
  if (mode.value !== 'edit') return null
  const titleCheck = EntryTitle.safeParse(form.title)
  if (!titleCheck.success)
    return localizeIssue(titleCheck.error.issues, 'memories.create.invalidTitle')
  if (form.summary.trim()) {
    const summaryCheck = EntrySummary.safeParse(form.summary)
    if (!summaryCheck.success)
      return localizeIssue(summaryCheck.error.issues, 'memories.create.invalidSummary')
  }
  if (form.changeSummary.trim()) {
    const changeCheck = ChangeSummary.safeParse(form.changeSummary)
    if (!changeCheck.success)
      return localizeIssue(changeCheck.error.issues, 'memories.editor.invalidChangeNote')
  }
  if (!form.content.trim()) return te('contentRequired')
  if (form.topics.length > TOPICS_MAX) return tc('topicsTooMany', { max: TOPICS_MAX })
  for (const tag of form.topics) {
    const parsed = TopicTag.safeParse(tag)
    if (!parsed.success) return localizeIssue(parsed.error.issues, 'memories.create.invalidTopic')
  }
  if (form.validTo && form.validTo !== validToInput(entry.value?.validTo ?? null)) {
    if (validToTooSoon(form.validTo)) return tc('validToTooSoon')
  }
  return null
})

const saveBarProblem = computed(() => {
  if (validationProblem.value) return validationProblem.value
  if (!hasVersionConflict.value) return null
  const remote = latestServerDetail.value
  if (remote?.entry.deletedAt) return te('conflictDeletedBar', { version: remote.entry.version })
  if (remote) return te('conflictNewerBar', { version: remote.entry.version })
  return te('conflictGenericBar')
})

function scrollConflictIntoView() {
  void nextTick(() => {
    conflictNoteRef.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  })
}

function startEditing() {
  if (!entry.value || isDeleted.value || quickBusy.value) return
  saveConflict.value = false
  pinPopoverOpen.value = false
  scopePopoverOpen.value = false
  organizeOpen.value = false
  minValidTo.value = earliestValidTo()
  attrsOpen.value = false
  form.changeSummary = ''
  if (preferredEditView.value === 'preview') {
    preferredEditView.value = readStoredEnum(
      UI_STORAGE_KEYS.editorView,
      PERSISTED_EDIT_VIEWS,
      'edit',
    )
  }
  mode.value = 'edit'
}

function cancelEditing() {
  const remote = detailQuery.data.value
  const latest =
    remote &&
    remote.entry.shortId === props.shortId &&
    (!detail.value || remote.entry.version >= detail.value.entry.version)
      ? remote
      : detail.value
  saveConflict.value = false
  if (latest) loadDetail(latest)
  mode.value = 'read'
  attrsOpen.value = false
  editorSelection.value = { start: 0, end: 0, text: '' }
}

async function exitEditing(): Promise<boolean> {
  if (mode.value !== 'edit' || saving.value) return false
  if (dirty.value && !(await confirmDiscard(DISCARD_EDIT))) return false
  if (mode.value !== 'edit' || saving.value) return false
  cancelEditing()
  return true
}
const requestCancelEditing = () => void exitEditing()

const saving = ref(false)
async function save(overrideExpectedVersion?: number) {
  const current = entry.value
  if (!current || saving.value || validationProblem.value) return
  if (overrideExpectedVersion === undefined) {
    if (hasVersionConflict.value) {
      scrollConflictIntoView()
      return
    }
    if (!dirty.value) return
  }
  saving.value = true
  try {
    const validTo = form.validTo ? fromLocalInput(form.validTo) : null
    const updated = await api.updateEntry(current.shortId, {
      expectedVersion: overrideExpectedVersion ?? current.version,
      title: form.title.trim(),
      summary: form.summary.trim() || null,
      content: form.content,
      disclosure: form.disclosure.trim() || null,
      ...(form.changeSummary.trim() ? { changeSummary: form.changeSummary.trim() } : {}),
      bootMode: form.bootMode,
      isPinned: form.bootMode !== 'none',
      topics: form.topics,
      envs: scope.value.envs,
      realms: scope.value.realms,
      projects: scope.value.projects,
      runtimes: scope.value.runtimes,
      validTo,
    })
    saveConflict.value = false
    queryClient.setQueryData(queryKey.value, updated)
    loadDetail(updated)
    mode.value = 'read'
    attrsOpen.value = false
    editorSelection.value = { start: 0, end: 0, text: '' }
    okToast('toastSaved')
    void queryClient.invalidateQueries({ queryKey: ['entry-history', current.shortId] })
    emit('changed', updated)
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      saveConflict.value = true
      toast.add({ title: err.message || te('toastConflict'), color: 'warning' })
      scrollConflictIntoView()
      void detailQuery.refetch()
    } else {
      errToast(err, 'toastSaveFailed')
    }
  } finally {
    saving.value = false
  }
}

async function loadLatestAndDiscardDraft() {
  if (saving.value) return
  const existing = latestServerDetail.value ?? detailQuery.data.value
  let target =
    existing &&
    existing.entry.shortId === props.shortId &&
    (!detail.value || existing.entry.version > detail.value.entry.version)
      ? existing
      : null
  if (!target) {
    const refetched = await detailQuery.refetch()
    target = refetched.data ?? null
  }
  if (!target) {
    toast.add({ title: te('toastFetchLatestFailed'), color: 'error' })
    return
  }
  saveConflict.value = false
  loadDetail(target)
  attrsOpen.value = false
  editorSelection.value = { start: 0, end: 0, text: '' }
  if (target.entry.deletedAt) mode.value = 'read'
  toast.add({ title: te('toastLoadedLatest', { version: target.entry.version }), color: 'neutral' })
}

async function overwriteWithLatestVersion() {
  if (saving.value || validationProblem.value) return
  let target = latestServerDetail.value
  if (!target) {
    const refetched = await detailQuery.refetch()
    const remote = refetched.data
    if (remote && detail.value && remote.entry.version > detail.value.entry.version) {
      target = remote
    }
  }
  if (!target) {
    toast.add({ title: te('toastNoLatestVersion'), color: 'warning' })
    return
  }
  if (target.entry.deletedAt) {
    toast.add({ title: te('toastConflictDeleted'), color: 'error' })
    return
  }
  await save(target.entry.version)
}

// 阅读态常驻分层 Popover 与将「会话摘要」一键提炼为正式记忆
const quickBusy = ref(false)
const pinPopoverOpen = ref(false)
const pinBaseVersion = ref<number | null>(null)
const pinDraft = reactive({
  bootMode: 'none' as BootMode,
  summary: '',
  scope: { envs: [], realms: [], projects: [], runtimes: [] } as SceneScopeValue,
  scopeExpanded: false,
  recommendedIndex: false,
})

watch(pinPopoverOpen, (visible) => {
  const current = entry.value
  if (!visible || !current) return
  scopePopoverOpen.value = false
  pinBaseVersion.value = current.version
  const currentMode = effectiveBootMode(current)
  pinDraft.recommendedIndex =
    currentMode === 'none' && current.content.length > PINNED_FULL_SOFT_WARN_CHARS
  pinDraft.bootMode = pinDraft.recommendedIndex ? 'index' : currentMode
  pinDraft.summary = current.summary ?? ''
  pinDraft.scope = copyScope(current)
  pinDraft.scopeExpanded = scopeTotal(current) > 0
})

const pinDraftWarnings = computed(() =>
  pinPopoverOpen.value && entry.value
    ? lintBootWarnings(
        entry.value.title,
        entry.value.content,
        pinDraft.summary,
        pinDraft.bootMode,
        pinDraft.scope,
      )
    : [],
)

const pinDraftDirty = computed(() => {
  const current = entry.value
  if (!current) return false
  if (pinDraft.bootMode !== effectiveBootMode(current)) return true
  if (
    pinDraft.bootMode === 'index' &&
    (pinDraft.summary.trim() || '') !== (current.summary?.trim() || '')
  ) {
    return true
  }
  return pinDraft.bootMode !== 'none' && !sameScope(pinDraft.scope, current)
})

async function applyPinDraft() {
  const current = entry.value
  if (!current || quickBusy.value || isDeleted.value || current.kind === 'episode') return
  const editingSummary = pinDraft.bootMode === 'index'
  if (editingSummary && pinDraft.summary.trim()) {
    const parsed = EntrySummary.safeParse(pinDraft.summary)
    if (!parsed.success) {
      toast.add({
        title: localizeIssue(parsed.error.issues, 'memories.create.invalidSummary'),
        color: 'error',
      })
      return
    }
  }
  quickBusy.value = true
  try {
    const summaryChanged =
      editingSummary && (pinDraft.summary.trim() || '') !== (current.summary?.trim() || '')
    const updated = await api.updateEntry(current.shortId, {
      expectedVersion: pinBaseVersion.value ?? current.version,
      bootMode: pinDraft.bootMode,
      isPinned: pinDraft.bootMode !== 'none',
      ...(pinDraft.bootMode !== 'none' ? pinDraft.scope : {}),
      ...(summaryChanged ? { summary: pinDraft.summary.trim() || null } : {}),
    })
    queryClient.setQueryData(queryKey.value, updated)
    loadDetail(updated)
    pinPopoverOpen.value = false
    okToast('toastBootModeUpdated', { mode: bootModeLabels[effectiveBootMode(updated.entry)] })
    void queryClient.invalidateQueries({ queryKey: ['entry-history', current.shortId] })
    emit('changed', updated)
  } catch (err) {
    errToast(err, 'toastUpdateFailed')
    if (err instanceof ApiError && err.status === 409) {
      pinPopoverOpen.value = false
      void detailQuery.refetch()
    }
  } finally {
    quickBusy.value = false
  }
}

// 阅读态适用场景行内直改 Popover
const scopePopoverOpen = ref(false)
const scopeBaseVersion = ref<number | null>(null)
const scopeDraft = ref<SceneScopeValue>({ envs: [], realms: [], projects: [], runtimes: [] })

watch(scopePopoverOpen, (visible) => {
  const current = entry.value
  if (!visible || !current) return
  pinPopoverOpen.value = false
  scopeBaseVersion.value = current.version
  scopeDraft.value = copyScope(current)
})

const scopeDraftCount = computed(() => scopeTotal(scopeDraft.value))

const scopeDraftWarnings = computed(() =>
  scopePopoverOpen.value && entry.value
    ? lintBootWarnings(
        entry.value.title,
        entry.value.content,
        entry.value.summary ?? '',
        effectiveBootMode(entry.value),
        scopeDraft.value,
        true,
      )
    : [],
)

const scopeDraftDirty = computed(() =>
  Boolean(entry.value && !sameScope(scopeDraft.value, entry.value)),
)

const inlineScopeText = computed(() => {
  const e = entry.value
  if (!e) return t('memories.scope.global')
  const parts = [
    ...e.projects,
    ...e.runtimes.map(runtimeName),
    ...e.envs.map(envDisplayName),
    ...e.realms,
  ]
  if (!parts.length) return t('memories.scope.global')
  return parts.length <= 3
    ? parts.join(' · ')
    : `${parts.slice(0, 3).join(' · ')} +${parts.length - 3}`
})

async function applyScopeDraft() {
  const current = entry.value
  if (!current || quickBusy.value || isDeleted.value || !scopeDraftDirty.value) return
  quickBusy.value = true
  try {
    const updated = await api.updateEntry(current.shortId, {
      expectedVersion: scopeBaseVersion.value ?? current.version,
      ...scopeDraft.value,
    })
    queryClient.setQueryData(queryKey.value, updated)
    loadDetail(updated)
    scopePopoverOpen.value = false
    okToast('toastScopeUpdated')
    void queryClient.invalidateQueries({ queryKey: ['entry-history', current.shortId] })
    emit('changed', updated)
  } catch (err) {
    errToast(err, 'toastScopeFailed')
    if (err instanceof ApiError && err.status === 409) {
      scopePopoverOpen.value = false
      void detailQuery.refetch()
    }
  } finally {
    quickBusy.value = false
  }
}

async function promoteEpisode() {
  const current = entry.value
  if (!current || quickBusy.value || current.kind !== 'episode' || isDeleted.value) return
  quickBusy.value = true
  try {
    const updated = await api.updateEntry(current.shortId, {
      expectedVersion: current.version,
      promoteToEntry: true,
    })
    queryClient.setQueryData(queryKey.value, updated)
    loadDetail(updated)
    okToast('toastPromoted')
    void queryClient.invalidateQueries({ queryKey: ['entry-history', current.shortId] })
    emit('changed', updated)
  } catch (err) {
    errToast(err, 'toastPromoteFailed')
  } finally {
    quickBusy.value = false
  }
}

// 软删、恢复与彻底删除
const deleteModal = ref<'soft' | 'permanent' | null>(null)
const deleteBusy = ref(false)
const deleteError = ref<string | null>(null)

async function confirmDelete() {
  const current = entry.value
  const kind = deleteModal.value
  if (!current || !kind || deleteBusy.value) return
  deleteBusy.value = true
  deleteError.value = null
  try {
    await api.deleteEntry(current.shortId, kind === 'permanent')
    deleteModal.value = null
    leaving.value = true
    hasUnsavedChanges.value = false
    okToast(kind === 'permanent' ? 'toastDeletedPermanent' : 'toastMovedToTrash')
    emit('deleted', current.shortId, kind === 'permanent')
  } catch (err) {
    deleteError.value = err instanceof ApiError ? err.message : te('toastDeleteFailed')
  } finally {
    deleteBusy.value = false
  }
}

const restoring = ref(false)
async function restoreFromTrash() {
  const current = entry.value
  if (!current || restoring.value) return
  organizeOpen.value = false
  restoring.value = true
  try {
    const updated = await api.restoreEntry(current.shortId, {})
    queryClient.setQueryData(queryKey.value, updated)
    loadDetail(updated)
    okToast('toastRecovered')
    void queryClient.invalidateQueries({ queryKey: ['entry-history', current.shortId] })
    emit('restored', updated)
  } catch (err) {
    errToast(err, 'toastRecoverFailed')
  } finally {
    restoring.value = false
  }
}

function openHistory(eventId: number | null = null) {
  focusedHistoryEventId.value = eventId
  historyOpen.value = true
}

watch(historyOpen, (visible) => {
  if (!visible) focusedHistoryEventId.value = null
})

function onHistoryRestored(updated: EntryDetailResponse) {
  queryClient.setQueryData(queryKey.value, updated)
  loadDetail(updated)
  mode.value = 'read'
  attrsOpen.value = false
  emit('changed', updated)
}

// 正文插入双链与凭据占位符
const contentRef = ref<{ textareaRef?: HTMLTextAreaElement } | null>(null)
function insertAtCursor(snippet: string) {
  editorSelection.value = { start: 0, end: 0, text: '' }
  const el = contentRef.value?.textareaRef
  if (!el) {
    form.content = form.content ? `${form.content}\n${snippet}` : snippet
    return
  }
  const start = el.selectionStart ?? form.content.length
  const end = el.selectionEnd ?? start
  form.content = `${form.content.slice(0, start)}${snippet}${form.content.slice(end)}`
  void nextTick(() => {
    el.focus()
    const pos = start + snippet.length
    el.setSelectionRange(pos, pos)
  })
}

const linkPickerOpen = ref(false)
const linkQueryInput = ref('')
const linkQuery = useDebounced(linkQueryInput, 200)
const linkMatches = useQuery({
  queryKey: computed(() => ['entry-link-lookup', linkQuery.value] as const),
  queryFn: ({ queryKey: [, q] }) => api.entries({ q: q || undefined, mode: 'lookup', limit: 10 }),
  enabled: linkPickerOpen,
})

function insertWikiLink(shortId: string) {
  insertAtCursor(`[[${shortId}]]`)
  linkPickerOpen.value = false
  linkQueryInput.value = ''
}

const credPickerOpen = ref(false)
const credQuery = ref('')
const credentialsList = useQuery({
  queryKey: ['credentials'] as const,
  queryFn: () => api.credentials(),
  enabled: credPickerOpen,
})

const filteredCredentials = computed(() => {
  const items = credentialsList.data.value?.items ?? []
  const q = credQuery.value.trim().toLowerCase()
  if (!q) return items
  return items.filter(
    (c) =>
      c.label.toLowerCase().includes(q) ||
      c.slug.toLowerCase().includes(q) ||
      (c.description ?? '').toLowerCase().includes(q) ||
      c.fieldMeta.some(
        (f) => f.name.toLowerCase().includes(q) || (f.label ?? '').toLowerCase().includes(q),
      ),
  )
})

function insertCredentialPlaceholder(snippet: string) {
  insertAtCursor(snippet)
  credPickerOpen.value = false
  credQuery.value = ''
}

const editorSelection = ref<{ start: number; end: number; text: string }>({
  start: 0,
  end: 0,
  text: '',
})
function syncEditorSelection(preserveOnCollapsed = false) {
  const el = contentRef.value?.textareaRef
  if (!el) return
  const start = el.selectionStart ?? 0
  const end = el.selectionEnd ?? start
  if (end > start) {
    const text = form.content.slice(start, end)
    if (text.trim()) {
      editorSelection.value = { start, end, text }
      return
    }
  }
  if (!preserveOnCollapsed) {
    editorSelection.value = { start: 0, end: 0, text: '' }
  }
}
function onDocumentSelectionChange() {
  if (mode.value !== 'edit') return
  const el = contentRef.value?.textareaRef
  if (!el || document.activeElement !== el) return
  // 触屏拖动选区手柄时可能仅触发 selectionchange；仅缓存非空选区，防止失焦瞬间折叠选区冲掉缓存
  syncEditorSelection(true)
}
watch(
  () => form.content,
  (next) => {
    const sel = editorSelection.value
    if (sel.end > sel.start && next.slice(sel.start, sel.end) !== sel.text) {
      editorSelection.value = { start: 0, end: 0, text: '' }
    }
  },
)
const hasSelectedText = computed(() => editorSelection.value.text.trim().length > 0)

interface InlineCaptureContext {
  purpose: 'match' | 'selection' | 'insert' | 'missing'
  match: SecretMatch | null
  selectionRange: { start: number; end: number } | null
  initialValue: string
  initialSlug: string
  initialField: string | null
  initialMode: 'new' | 'append'
  targetCredentialId: string | null
  lockTarget: boolean
  preserveDefaultRef: boolean
}

function createEmptyInlineCapture(): InlineCaptureContext {
  return {
    purpose: 'insert',
    match: null,
    selectionRange: null,
    initialValue: '',
    initialSlug: '',
    initialField: null,
    initialMode: 'new',
    targetCredentialId: null,
    lockTarget: false,
    preserveDefaultRef: false,
  }
}

const inlineCaptureOpen = ref(false)
const inlineCapture = ref<InlineCaptureContext>(createEmptyInlineCapture())

const inlineCaptureUi = computed(() => {
  const ctx = inlineCapture.value
  if (ctx.purpose === 'match') {
    return { title: tc('captureReplaceTitle'), action: tc('captureReplaceAction') }
  }
  if (ctx.purpose === 'selection') {
    return { title: te('captureSelectionTitle'), action: te('captureSelectionAction') }
  }
  if (ctx.purpose === 'missing') {
    const ref = ctx.initialField ? `${ctx.initialSlug}#${ctx.initialField}` : ctx.initialSlug
    const key =
      ctx.initialMode === 'append' && ctx.initialField
        ? 'captureMissingFieldTitle'
        : 'captureMissingCredTitle'
    return { title: te(key, { ref }), action: te('captureMissingAction') }
  }
  return { title: te('captureInsertTitle'), action: tc('captureInsertAction') }
})

function clearInlineCaptureContext() {
  inlineCapture.value = createEmptyInlineCapture()
}

watch(inlineCaptureOpen, (visible) => {
  if (!visible) clearInlineCaptureContext()
})

function openCaptureForMatch(match: SecretMatch) {
  inlineCapture.value = {
    ...createEmptyInlineCapture(),
    purpose: 'match',
    match,
    initialValue: match.match,
  }
  inlineCaptureOpen.value = true
}

function openCaptureForSelection() {
  // 仅当编辑框当前存在非折叠选区时刷新缓存，避免触屏点击按钮导致选区折叠后覆写已缓存选区
  syncEditorSelection(true)
  const sel = editorSelection.value
  const validCached = sel.end > sel.start && form.content.slice(sel.start, sel.end) === sel.text
  const trimmed = validCached ? sel.text.trim() : ''
  if (!trimmed) {
    editorSelection.value = { start: 0, end: 0, text: '' }
    toast.add({ title: te('toastSelectSensitive'), color: 'neutral' })
    return
  }
  const leading = sel.text.indexOf(trimmed)
  const start = sel.start + Math.max(0, leading)
  const end = start + trimmed.length
  inlineCapture.value = {
    ...createEmptyInlineCapture(),
    purpose: 'selection',
    match: findSecretMatches(trimmed)[0] ?? null,
    selectionRange: { start, end },
    initialValue: trimmed,
  }
  inlineCaptureOpen.value = true
}

function openCaptureToInsert() {
  credPickerOpen.value = false
  credQuery.value = ''
  inlineCapture.value = createEmptyInlineCapture()
  inlineCaptureOpen.value = true
}

async function openMissingCredentialCapture(refItem: { slug: string; field: string | null }) {
  if (isDeleted.value) return
  let items = credentialsList.data.value?.items ?? []
  try {
    const res = await queryClient.fetchQuery({
      queryKey: ['credentials'] as const,
      queryFn: () => api.credentials(),
      staleTime: 5_000,
    })
    items = res.items
  } catch {
    // 拉取失败时回退本地已有列表
  }
  const existing = items.find((c) => c.slug === refItem.slug) ?? null
  if (existing && refItem.field) {
    inlineCapture.value = {
      ...createEmptyInlineCapture(),
      purpose: 'missing',
      initialSlug: existing.slug,
      initialField: refItem.field,
      initialMode: 'append',
      targetCredentialId: existing.id,
      lockTarget: true,
    }
  } else {
    inlineCapture.value = {
      ...createEmptyInlineCapture(),
      purpose: 'missing',
      initialSlug: refItem.slug,
      initialField: refItem.field,
      lockTarget: true,
      preserveDefaultRef: refItem.field === null,
    }
  }
  inlineCaptureOpen.value = true
}

function onInlineCredentialSaved(payload: InlineCredentialSavedPayload) {
  const ctx = inlineCapture.value
  if (ctx.purpose === 'match' && ctx.match) {
    form.content = replaceMatchAtRange(form.content, ctx.match, payload.placeholder)
    toast.add({
      title: tc('toastReplaced', { placeholder: payload.placeholder }),
      color: 'success',
    })
  } else if (ctx.purpose === 'selection' && ctx.selectionRange) {
    const { start, end } = ctx.selectionRange
    form.content = `${form.content.slice(0, start)}${payload.placeholder}${form.content.slice(end)}`
    editorSelection.value = { start: 0, end: 0, text: '' }
    okToast('toastReplacedSelection', { placeholder: payload.placeholder })
  } else if (ctx.purpose === 'insert') {
    insertAtCursor(payload.placeholder)
    okToast('toastInsertedCred', { placeholder: payload.placeholder })
  } else if (ctx.purpose === 'missing') {
    void queryClient.invalidateQueries({ queryKey: ['entry'] })
    okToast('toastCreatedMissingCred', { slug: payload.slug })
  }
  clearInlineCaptureContext()
}

// 渲染正文的链接目标映射与展示归一化
const displayContent = computed(() =>
  entry.value ? stripDuplicateLeadingHeading(entry.value.title, entry.value.content) : '',
)
const previewContent = computed(() => stripDuplicateLeadingHeading(form.title, form.content))
const sourceLineCount = computed(() => form.content.replace(/\r\n/g, '\n').split('\n').length)
const duplicateLeadingHeadingHidden = computed(() =>
  hasDuplicateLeadingHeading(form.title, form.content),
)
const contentChanged = computed(() => Boolean(entry.value && form.content !== entry.value.content))

useMarkdownSyncScroll({
  enabled: syncScroll,
  active: computed(() => mode.value === 'edit' && editView.value === 'split'),
  content: computed(() => form.content),
  title: computed(() => form.title),
  getSourceEl: () => contentRef.value?.textareaRef ?? null,
  getPreviewEl: () => previewScrollRef.value,
})
const outline = computed(() =>
  extractMarkdownOutline(displayContent.value).map((sec) => ({
    ...sec,
    displayHeading: stripInlineMarkdown(sec.heading) || sec.heading,
  })),
)
const recentHistory = computed(() => detail.value?.recentHistory ?? [])
const railHistory = computed(() => compactRailHistory(recentHistory.value, 3))
const latestActorLabel = computed(() => {
  const latest = recentHistory.value[0]
  return latest ? formatHistoryActorLabel(latest.actor, latest.actorMeta) : null
})
const latestChangeText = computed(() => {
  const explicit = entry.value?.lastChangeSummary?.trim()
  if (explicit) return explicit
  return recentHistory.value[0]?.changeSummary?.trim() || null
})
const hasLinks = computed(
  () => Boolean(detail.value?.outboundLinks.length) || Boolean(detail.value?.backlinks.length),
)
const hasSideRail = computed(
  () => outline.value.length > 0 || recentHistory.value.length > 0 || hasLinks.value,
)
const isRailActive = computed(
  () => mode.value === 'read' && hasSideRail.value && editorScrollWidth.value >= RAIL_CONTAINER_MIN,
)
const hasReadMetaStrip = computed(() => {
  const e = entry.value
  if (!e) return false
  return Boolean(e.topics.length || e.disclosure || e.validTo || e.verifiedAt)
})
const mobileMetaExpanded = ref(false)
const hasMobileFoldableMeta = computed(() => {
  const e = entry.value
  if (!e) return false
  return Boolean(
    e.topics.length > 3 ||
    e.disclosure ||
    latestChangeText.value ||
    e.validTo ||
    e.verifiedAt ||
    ((e.kind === 'episode' || isDeleted.value) && scopeTags.value.length > 0),
  )
})
const mobileMetaFoldHint = computed(() => {
  const e = entry.value
  if (!e) return ''
  const parts: string[] = []
  if (e.topics.length > 3) parts.push(te('moreTopics', { count: e.topics.length - 3 }))
  if (e.disclosure) parts.push(disclosureLabel.value)
  if (latestChangeText.value) parts.push(te('latestChange'))
  if (e.validTo) parts.push(te('fieldValidTo'))
  if (e.verifiedAt) parts.push(te('verified'))
  if ((e.kind === 'episode' || isDeleted.value) && scopeTags.value.length > 0)
    parts.push(tc('fieldScope'))
  return parts.join(' · ')
})
const railHistoryOnly = computed(() => outline.value.length === 0 && !hasLinks.value)
const railHistoryExpanded = ref(false)
const railHistoryListId = useId()

watch(
  () => props.shortId,
  () => {
    saveConflict.value = false
    mobileMetaExpanded.value = false
    railHistoryExpanded.value = false
    inlineCaptureOpen.value = false
    clearInlineCaptureContext()
    editorSelection.value = { start: 0, end: 0, text: '' }
  },
)

// 右侧辅助轨默认按容器弹性自适应，拖拽后持久化像素宽度，双击分隔线恢复自适应
const editorScrollRef = ref<HTMLElement | null>(null)
const readRailRef = ref<HTMLElement | null>(null)
const editorScrollHeight = ref(0)
const storedRailWidth = ref<number | null>(
  parseStoredRailWidth(readStoredString(UI_STORAGE_KEYS.readRailWidth)),
)
const railResizing = ref(false)
const railDragged = ref(false)
let editorScrollObserver: ResizeObserver | null = null
let railDragStartX = 0
let railDragStartWidth = 320

function measureContentBox(el: HTMLElement): { width: number; height: number } {
  const cs = getComputedStyle(el)
  const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
  const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
  return {
    width: Math.max(0, Math.round(el.clientWidth - padX)),
    height: Math.max(0, Math.round(el.clientHeight - padY)),
  }
}

const maxRailWidth = computed(() => computeMaxRailWidth(editorScrollWidth.value))

const effectiveRailWidth = computed<number | null>(() => {
  if (storedRailWidth.value === null) return null
  return clampRailWidth(storedRailWidth.value, maxRailWidth.value)
})

const ariaRailWidth = computed(
  () => effectiveRailWidth.value ?? estimateElasticRailWidth(editorScrollWidth.value),
)

const readLayoutStyle = computed<Record<string, string> | undefined>(() => {
  const style: Record<string, string> = {}
  if (effectiveRailWidth.value !== null) {
    style['--rail-width'] = `${effectiveRailWidth.value}px`
  }
  if (editorScrollHeight.value > 0) {
    style['--rail-max-height'] = `${editorScrollHeight.value}px`
  }
  return Object.keys(style).length ? style : undefined
})

function currentRailWidthPx(): number {
  if (effectiveRailWidth.value !== null) return effectiveRailWidth.value
  const measured = readRailRef.value?.getBoundingClientRect().width ?? 0
  if (measured > 0) return clampRailWidth(measured, maxRailWidth.value)
  return estimateElasticRailWidth(editorScrollWidth.value)
}

function onRailPointerMove(event: PointerEvent) {
  if (!railResizing.value) return
  const deltaX = event.clientX - railDragStartX
  if (!railDragged.value && Math.abs(deltaX) < 2) return
  railDragged.value = true
  storedRailWidth.value = clampRailWidth(railDragStartWidth - deltaX, maxRailWidth.value)
}

function stopRailResize() {
  if (!railResizing.value) return
  const dragged = railDragged.value
  railResizing.value = false
  railDragged.value = false
  window.removeEventListener('pointermove', onRailPointerMove)
  window.removeEventListener('pointerup', stopRailResize)
  window.removeEventListener('pointercancel', stopRailResize)
  window.removeEventListener('blur', stopRailResize)
  if (dragged && storedRailWidth.value !== null) {
    writeStoredString(UI_STORAGE_KEYS.readRailWidth, String(storedRailWidth.value))
  }
}

function startRailResize(event: PointerEvent) {
  if (
    railResizing.value ||
    event.button !== 0 ||
    mode.value !== 'read' ||
    (editorScrollWidth.value > 0 && editorScrollWidth.value < RAIL_CONTAINER_MIN)
  ) {
    return
  }
  event.preventDefault()
  railDragStartX = event.clientX
  railDragStartWidth = currentRailWidthPx()
  railDragged.value = false
  railResizing.value = true
  window.addEventListener('pointermove', onRailPointerMove)
  window.addEventListener('pointerup', stopRailResize)
  window.addEventListener('pointercancel', stopRailResize)
  window.addEventListener('blur', stopRailResize)
}

function resetRailWidth() {
  stopRailResize()
  storedRailWidth.value = null
  writeStoredString(UI_STORAGE_KEYS.readRailWidth, null)
}

function onRailSplitterKeydown(event: KeyboardEvent) {
  if (
    mode.value !== 'read' ||
    (editorScrollWidth.value > 0 && editorScrollWidth.value < RAIL_CONTAINER_MIN)
  ) {
    return
  }
  const step = event.shiftKey ? 40 : 16
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    const next = clampRailWidth(currentRailWidthPx() + step, maxRailWidth.value)
    storedRailWidth.value = next
    writeStoredString(UI_STORAGE_KEYS.readRailWidth, String(next))
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    const next = clampRailWidth(currentRailWidthPx() - step, maxRailWidth.value)
    storedRailWidth.value = next
    writeStoredString(UI_STORAGE_KEYS.readRailWidth, String(next))
  } else if (event.key === 'Home') {
    event.preventDefault()
    resetRailWidth()
  }
}

watch([mode, hasSideRail], ([nextMode, hasRail]) => {
  if (nextMode !== 'read' || !hasRail) stopRailResize()
})

watch(
  editorScrollRef,
  (el) => {
    editorScrollObserver?.disconnect()
    editorScrollObserver = null
    if (!el) {
      stopRailResize()
      editorScrollWidth.value = 0
      editorScrollHeight.value = 0
      return
    }
    const box = measureContentBox(el)
    editorScrollWidth.value = box.width
    editorScrollHeight.value = box.height
    if (typeof ResizeObserver === 'undefined') return
    editorScrollObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (!rect) return
      const w = Math.max(0, Math.round(rect.width))
      const h = Math.max(0, Math.round(rect.height))
      editorScrollWidth.value = w
      editorScrollHeight.value = h
      if (w < RAIL_CONTAINER_MIN) stopRailResize()
    })
    editorScrollObserver.observe(el)
  },
  { flush: 'post' },
)

const { me } = useSession()
const hasChatModel = computed(() => Boolean(me.data.value?.hasChatModel))
const pendingSuggestionCount = computed(() => detail.value?.pendingSuggestionCount ?? 0)
const organizeOpen = ref(false)
const organizeMode = ref<SingleOrganizeMode>('tidy')
const refineOpen = ref(false)

watch(isDeleted, (deleted) => {
  if (deleted) {
    organizeOpen.value = false
    refineOpen.value = false
  }
})

function openOrganize(targetMode: SingleOrganizeMode) {
  if (!hasChatModel.value || !entry.value || isDeleted.value || entry.value.kind !== 'entry') return
  organizeMode.value = targetMode
  organizeOpen.value = true
}

function openRefine() {
  if (!hasChatModel.value || !entry.value || isDeleted.value || entry.value.kind !== 'entry') return
  refineOpen.value = true
}

const organizeMenuItems = computed<DropdownMenuItem[][]>(() =>
  !hasChatModel.value
    ? [[{ type: 'label', label: te('needChatModel') }]]
    : [
        [
          { label: te('actionRevise'), icon: icons.sparkles, onSelect: () => openRefine() },
          { label: te('actionTidy'), icon: icons.tidy, onSelect: () => openOrganize('tidy') },
          {
            label: te('actionCrossCheck'),
            icon: icons.links,
            onSelect: () => openOrganize('cross_check'),
          },
        ],
      ],
)

// 手机端阅读态顶栏「更多」菜单，将次级操作收拢释放首屏空间
const mobileMoreMenuItems = computed<DropdownMenuItem[][]>(() => {
  const e = entry.value
  if (!e) return []
  const primaryGroup: DropdownMenuItem[] = []
  if (!isDeleted.value && e.kind === 'episode') {
    primaryGroup.push({
      label: te('promoteEpisode'),
      icon: icons.promote,
      disabled: quickBusy.value,
      onSelect: () => void promoteEpisode(),
    })
  }
  primaryGroup.push({ label: te('history'), icon: icons.history, onSelect: () => openHistory() })
  if (isDeleted.value) {
    primaryGroup.push({
      label: te('recover'),
      icon: icons.undelete,
      disabled: restoring.value,
      onSelect: () => void restoreFromTrash(),
    })
  }
  const dangerGroup: DropdownMenuItem[] = [
    {
      label: isDeleted.value ? te('deletePermanent') : t('common.delete'),
      icon: icons.remove,
      color: 'error',
      disabled: quickBusy.value,
      onSelect: () => {
        deleteModal.value = isDeleted.value ? 'permanent' : 'soft'
        deleteError.value = null
      },
    },
  ]
  return [primaryGroup, dangerGroup]
})

function onSingleTidyApplied(updated: EntryDetailResponse) {
  queryClient.setQueryData(queryKey.value, updated)
  loadDetail(updated)
  emit('changed', updated)
}

function onSingleTidyStaged() {
  void detailQuery.refetch()
}

function jumpToSection(heading: string, index: number) {
  readContentRef.value?.scrollToHeading(heading, index)
}

const resolvedTitles = computed(() => {
  const byShortId = new Map<string, { title: string }>()
  for (const [sid, title] of Object.entries(detail.value?.linkedTitles ?? {})) {
    if (title) byShortId.set(sid, { title })
  }
  for (const link of detail.value?.outboundLinks ?? []) {
    byShortId.set(link.shortId, { title: link.title })
  }
  for (const link of detail.value?.backlinks ?? []) {
    byShortId.set(link.shortId, { title: link.title })
  }
  return byShortId
})

const latestChangePlainText = computed(() => {
  const raw = latestChangeText.value
  if (!raw) return ''
  return splitWikiLinks(raw)
    .map((seg) => {
      if (!seg.link) return seg.text
      const { shortId, alias } = seg.link
      return alias ?? resolvedTitles.value.get(shortId)?.title ?? shortId
    })
    .join('')
})

const wikiLinks = computed<WikiLinkTargets>(() => ({
  byShortId: resolvedTitles.value,
  href: (sid) => router.resolve(entryRoute(sid)).href,
}))

const credentialLinks = computed<CredentialLinks>(() => {
  const bySlug = new Map<string, { slug: string; label: string | null; available: boolean }>()
  const byRef = new Map<
    string,
    { slug: string; field: string | null; label: string | null; available: boolean }
  >()
  for (const refItem of detail.value?.credentialRefs ?? []) {
    const field = refItem.field ?? null
    byRef.set(`${refItem.slug}#${field ?? ''}`, {
      slug: refItem.slug,
      field,
      label: refItem.label,
      available: refItem.available,
    })
    const existing = bySlug.get(refItem.slug)
    if (!existing || !refItem.available) {
      bySlug.set(refItem.slug, {
        slug: refItem.slug,
        label: refItem.label,
        available: refItem.available,
      })
    }
  }
  return {
    bySlug,
    byRef,
    href: (slug) => router.resolve(credentialRoute(slug)).href,
  }
})

const missingCredentialRefs = computed(() =>
  (detail.value?.credentialRefs ?? []).filter((r) => !r.available),
)

function openCredential(slug: string) {
  void router.push(credentialRoute(slug))
}

const scopeTags = computed(() => {
  const e = entry.value
  if (!e) return []
  return [
    ...e.envs.map((v) => te('scopeTagEnv', { value: envDisplayName(v) })),
    ...e.realms.map((v) => te('scopeTagRealm', { value: v })),
    ...e.projects.map((v) => te('scopeTagProject', { value: v })),
    ...e.runtimes.map((v) => te('scopeTagRuntime', { value: runtimeName(v) })),
  ]
})

const editAttrsSummary = computed(() => {
  const parts: string[] = []
  if (entry.value?.kind === 'entry') parts.push(bootModeLabels[form.bootMode])
  if (form.topics.length) parts.push(te('topicCount', { count: form.topics.length }))
  const scopeCount = scopeTotal(scope.value)
  parts.push(scopeCount > 0 ? tc('scopeCount', { count: scopeCount }) : t('memories.scope.global'))
  if (form.disclosure.trim()) {
    parts.push(entry.value?.kind === 'episode' ? te('signalsSet') : tc('recallCueSet'))
  }
  if (form.validTo) parts.push(tc('validToSet'))
  return parts.join(' · ')
})

function onEditorKeydown(event: KeyboardEvent) {
  if (mode.value !== 'edit' || isImeComposing(event)) return
  if (
    historyOpen.value ||
    deleteModal.value !== null ||
    inlineCaptureOpen.value ||
    document.querySelector('[role="dialog"]')
  ) {
    return
  }
  if (
    (event.metaKey || event.ctrlKey) &&
    !event.shiftKey &&
    !event.altKey &&
    event.key.toLowerCase() === 's'
  ) {
    event.preventDefault()
    void save()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onEditorKeydown)
  document.addEventListener('selectionchange', onDocumentSelectionChange)
})
onBeforeUnmount(() => {
  stopRailResize()
  clearInlineCaptureContext()
  editorSelection.value = { start: 0, end: 0, text: '' }
  editorScrollObserver?.disconnect()
  editorScrollObserver = null
  window.removeEventListener('keydown', onEditorKeydown)
  document.removeEventListener('selectionchange', onDocumentSelectionChange)
  if (shortIdCopyTimer) {
    clearTimeout(shortIdCopyTimer)
    shortIdCopyTimer = null
  }
})

const disclosureLabel = computed(() =>
  entry.value?.kind === 'episode' ? te('fieldSignals') : te('fieldRecallCue'),
)
const disclosureOptionalLabel = computed(() =>
  entry.value?.kind === 'episode' ? te('fieldSignalsOptional') : tc('fieldRecallCueOptional'),
)
const organizeTitle = computed(() =>
  hasChatModel.value ? te('organizeTitle') : te('needChatModel'),
)
const fullscreenLabel = computed(() => (props.fullscreen ? te('exitFullscreen') : te('fullscreen')))
const versionText = computed(() =>
  entry.value ? te('version', { version: entry.value.version }) : '',
)
const shortIdTitle = computed(() =>
  entry.value ? te('copyShortIdTitle', { id: entry.value.shortId }) : '',
)
const shortIdAria = computed(() =>
  entry.value ? te('copyShortIdAria', { id: entry.value.shortId }) : '',
)
const approxChars = (n: number) => te('approxChars', { count: n.toLocaleString(intlLocale.value) })
const joinWarn = (list: readonly { message: string }[]) =>
  list.map((w) => w.message).join(te('semicolonSep'))
const scopeTooltip = computed(() =>
  scopeTags.value.length
    ? te('scopeTooltip', { scope: scopeTags.value.join(te('listSep')) })
    : te('scopeTooltipGlobal'),
)
const updatedText = computed(() => {
  const e = entry.value
  if (!e) return ''
  const time = formatRelative(e.updatedAt)
  return latestActorLabel.value
    ? te('updatedBy', { time, actor: latestActorLabel.value })
    : te('updatedAt', { time })
})
const sourceStatsText = computed(() =>
  te('sourceStats', {
    lines: sourceLineCount.value,
    chars: form.content.length.toLocaleString(intlLocale.value),
  }),
)
const conflictNoticeText = computed(() => {
  const e = entry.value
  if (!e) return ''
  const remote = latestServerDetail.value
  if (remote?.entry.deletedAt) return te('conflictDeletedNotice', { version: remote.entry.version })
  if (remote) return te('conflictNewerNotice', { latest: remote.entry.version, base: e.version })
  return te('conflictGenericNotice', { base: e.version })
})
const selectionCaptureTitle = computed(() =>
  hasSelectedText.value ? te('captureSelectionTooltip') : te('captureSelectionDisabledTooltip'),
)
const deleteModalCopy = computed(() =>
  deleteModal.value === 'permanent'
    ? {
        title: te('deletePermanentTitle'),
        consequence: te('deletePermanentConsequence'),
        action: te('deletePermanent'),
      }
    : {
        title: te('deleteSoftTitle'),
        consequence: te('deleteSoftConsequence'),
        action: te('moveToTrash'),
      },
)

const titleEl = ref<HTMLElement | null>(null)
defineExpose({
  focusTitle: () => titleEl.value?.focus(),
  isEditing: () => mode.value === 'edit',
  exitEditing,
})
</script>

<template>
  <article
    class="k-pane editor-pane"
    :class="{
      'is-editing': mode === 'edit',
      'is-split': mode === 'edit' && editView === 'split',
      'is-single-col': mode === 'read' && !isRailActive,
    }"
  >
    <div v-if="showBack" class="k-mobile-back mobile-back-bar">
      <UButton
        v-if="mode === 'edit' && isPhone"
        size="sm"
        color="neutral"
        variant="ghost"
        :icon="icons.cancel"
        :disabled="saving"
        class="shrink-0 whitespace-nowrap"
        @click="requestCancelEditing"
      >
        {{ te('exitEditing') }}
      </UButton>
      <UButton
        v-else
        size="sm"
        color="neutral"
        variant="ghost"
        :icon="icons.back"
        class="shrink-0 whitespace-nowrap"
        @click="emit('back')"
      >
        {{ te('backToList') }}
      </UButton>

      <div v-if="entry" class="mobile-bar-actions">
        <template v-if="mode === 'read'">
          <UButton
            v-if="!isDeleted"
            size="xs"
            :variant="entry.kind === 'episode' ? 'outline' : 'solid'"
            :icon="icons.edit"
            :disabled="quickBusy"
            class="shrink-0 whitespace-nowrap"
            @click="startEditing"
          >
            {{ te('viewEdit') }}
          </UButton>
          <UDropdownMenu
            v-if="!isDeleted && entry.kind === 'entry'"
            :items="organizeMenuItems"
            :content="{ align: 'end' }"
            :ui="{ content: 'min-w-44' }"
          >
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.tidy"
              :trailing-icon="icons.chevronDown"
              :disabled="!hasChatModel || quickBusy"
              :title="organizeTitle"
              class="shrink-0 whitespace-nowrap"
            >
              {{ te('organize') }}
            </UButton>
          </UDropdownMenu>
          <UDropdownMenu
            :items="mobileMoreMenuItems"
            :content="{ align: 'end' }"
            :ui="{ content: 'min-w-40' }"
          >
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              :trailing-icon="icons.chevronDown"
              :aria-label="te('moreActionsAria')"
              class="shrink-0 whitespace-nowrap"
            >
              {{ te('more') }}
            </UButton>
          </UDropdownMenu>
        </template>
        <SegmentedChoice
          v-else
          v-model="editView"
          :items="visibleEditViewOptions"
          :label="te('viewModeAria')"
          compact
        />
      </div>
    </div>
    <div v-if="detailQuery.isPending.value && !entry" class="p-6 space-y-4">
      <USkeleton class="h-7 w-1/2" />
      <USkeleton class="h-48 w-full" />
    </div>
    <div v-else-if="!entry" class="p-6">
      <ReadFailureNote :query="detailQuery" />
    </div>
    <template v-else>
      <header class="k-pane-head editor-head" :class="{ 'is-edit-bar': mode === 'edit' }">
        <div v-if="mode === 'edit'" class="head-main is-edit-main">
          <div class="edit-head-status">
            <span class="edit-head-badge">
              <UIcon :name="icons.edit" class="k-icon-13" aria-hidden="true" />
              <span>{{ te('editingBadge') }}</span>
            </span>
            <span class="edit-head-dot" aria-hidden="true">·</span>
            <button
              type="button"
              class="status-copy-id"
              :title="shortIdTitle"
              :aria-label="shortIdAria"
              @click="copyShortId"
            >
              <code class="status-id-code font-mono">{{ entry.shortId }}</code>
              <UIcon
                :name="shortIdCopied ? icons.check : icons.copy"
                class="k-icon-12"
                :class="{ 'text-success': shortIdCopied }"
                aria-hidden="true"
              />
            </button>
            <span class="edit-head-dot" aria-hidden="true">·</span>
            <span class="tabular-nums">{{ versionText }}</span>
            <span v-if="entry.kind === 'episode'" class="k-tag is-info">
              <span class="rail-swatch dashed" aria-hidden="true" />
              {{ te('episodeTag') }}
            </span>
            <span v-if="isDeleted" class="k-tag is-err">
              <UIcon :name="icons.remove" class="k-icon-12" aria-hidden="true" />
              <span>{{ te('inTrashTag') }}</span>
            </span>
          </div>
          <div class="head-actions">
            <UButton
              v-if="!showBack"
              size="sm"
              color="neutral"
              variant="ghost"
              :icon="fullscreen ? icons.minimize : icons.maximize"
              class="desktop-fullscreen-btn"
              @click="emit('toggleFullscreen')"
            >
              {{ fullscreenLabel }}
            </UButton>
            <UButton
              size="sm"
              color="neutral"
              variant="outline"
              :icon="icons.cancel"
              :disabled="saving"
              @click="requestCancelEditing"
            >
              {{ te('exitEditing') }}
            </UButton>
          </div>
        </div>
        <div v-else class="head-main">
          <div class="head-identity">
            <div class="head-title-row">
              <h1 ref="titleEl" tabindex="-1">{{ entry.title }}</h1>
              <span v-if="entry.kind === 'episode'" class="k-tag is-info">
                <span class="rail-swatch dashed" aria-hidden="true" />
                {{ te('episodeTag') }}
              </span>
              <span v-if="isDeleted" class="k-tag is-err">
                <UIcon :name="icons.remove" class="k-icon-12" aria-hidden="true" />
                <span>{{ te('inTrashTag') }}</span>
              </span>
            </div>

            <!-- 行内常驻/场景直改 + 轻量动态元信息与低调短 ID 复制入口 -->
            <div class="head-status-line">
              <template v-if="mode === 'read' && !isDeleted && entry.kind === 'entry'">
                <UPopover
                  v-model:open="pinPopoverOpen"
                  :dismissible="!quickBusy"
                  :content="{ align: 'start', sideOffset: 6 }"
                >
                  <button
                    type="button"
                    class="inline-chip"
                    :class="{
                      'is-pinned': entryBootMode === 'full',
                      'is-index': entryBootMode === 'index',
                    }"
                    :disabled="quickBusy"
                    :aria-expanded="pinPopoverOpen"
                    :title="te('adjustBootModeTitle')"
                  >
                    <span
                      v-if="entryBootMode === 'full'"
                      class="rail-swatch solid"
                      aria-hidden="true"
                    />
                    <span
                      v-else-if="entryBootMode === 'index'"
                      class="rail-swatch index"
                      aria-hidden="true"
                    />
                    <UIcon
                      v-else
                      :name="icons.bookOpen"
                      class="k-icon-12 k-icon-muted"
                      aria-hidden="true"
                    />
                    <span>{{ bootModeLabels[entryBootMode] }}</span>
                    <UIcon
                      :name="icons.chevronDown"
                      class="k-icon-12 inline-chip-caret"
                      aria-hidden="true"
                    />
                  </button>
                  <template #content>
                    <div class="k-popover">
                      <div class="k-popover-head">
                        <span class="pin-popover-title">
                          <UIcon
                            :name="icons.pin"
                            class="k-icon-14 k-icon-muted"
                            aria-hidden="true"
                          />
                          <span>{{ t('memories.create.bootModeAria') }}</span>
                        </span>
                        <span class="text-xs text-muted tabular-nums">
                          {{ approxChars(entry.content.length) }}
                        </span>
                      </div>

                      <div class="k-popover-body">
                        <div
                          class="pin-mode-list"
                          role="radiogroup"
                          :aria-label="t('memories.create.bootModeAria')"
                        >
                          <button
                            v-for="modeOpt in BOOT_MODES"
                            :key="modeOpt"
                            type="button"
                            role="radio"
                            class="k-mode-card"
                            :class="{ 'is-active': pinDraft.bootMode === modeOpt }"
                            :aria-checked="pinDraft.bootMode === modeOpt"
                            :disabled="quickBusy"
                            @click="pinDraft.bootMode = modeOpt"
                          >
                            <span class="pin-mode-head">
                              <span class="pin-mode-name">
                                <UIcon
                                  :name="bootModeIcons[modeOpt]"
                                  class="k-icon-14"
                                  aria-hidden="true"
                                />
                                <span>{{ bootModeLabels[modeOpt] }}</span>
                              </span>
                              <UIcon
                                v-if="pinDraft.bootMode === modeOpt"
                                :name="icons.check"
                                class="k-icon-14"
                                aria-hidden="true"
                              />
                            </span>
                            <span class="pin-mode-desc">{{ bootModeDescriptions[modeOpt] }}</span>
                          </button>
                        </div>

                        <p v-if="pinDraft.recommendedIndex" class="text-xs text-muted">
                          {{ te('recommendIndexHint') }}
                        </p>

                        <NoteLine v-if="pinDraftWarnings.length" tone="warning" flush>
                          {{ joinWarn(pinDraftWarnings) }}
                        </NoteLine>

                        <div v-if="pinDraft.bootMode === 'index'" class="space-y-1">
                          <label for="pin-summary-input" class="pin-field-label">
                            <UIcon
                              :name="icons.summary"
                              class="k-icon-13 k-icon-muted"
                              aria-hidden="true"
                            />
                            <span>{{ te('fieldSummary') }}</span>
                          </label>
                          <UTextarea
                            id="pin-summary-input"
                            v-model="pinDraft.summary"
                            :rows="2"
                            autoresize
                            :maxrows="3"
                            :maxlength="ENTRY_SUMMARY_MAX"
                            :disabled="quickBusy"
                            :placeholder="te('pinSummaryPlaceholder')"
                            class="w-full"
                          />
                        </div>

                        <div v-if="pinDraft.bootMode !== 'none'" class="k-disclosure">
                          <button
                            type="button"
                            class="pin-scope-toggle"
                            :aria-expanded="pinDraft.scopeExpanded"
                            @click="pinDraft.scopeExpanded = !pinDraft.scopeExpanded"
                          >
                            <span class="pin-scope-lead">
                              <UIcon
                                :name="icons.sliders"
                                class="k-icon-13 k-icon-muted"
                                aria-hidden="true"
                              />
                              <span>{{ te('confirmScope') }}</span>
                            </span>
                            <UIcon
                              :name="
                                pinDraft.scopeExpanded ? icons.chevronDown : icons.chevronRight
                              "
                              class="k-icon-14 k-icon-muted"
                              aria-hidden="true"
                            />
                          </button>
                          <div
                            v-if="pinDraft.scopeExpanded"
                            class="k-disclosure-body pin-scope-body"
                          >
                            <SceneScopePicker
                              v-model="pinDraft.scope"
                              :facets="facets"
                              :disabled="quickBusy"
                            />
                          </div>
                        </div>
                      </div>

                      <div class="k-popover-foot">
                        <UButton
                          size="xs"
                          color="neutral"
                          variant="ghost"
                          :disabled="quickBusy"
                          @click="pinPopoverOpen = false"
                        >
                          {{ t('common.cancel') }}
                        </UButton>
                        <UButton
                          size="xs"
                          :icon="icons.check"
                          :loading="quickBusy"
                          :disabled="!pinDraftDirty"
                          @click="applyPinDraft"
                        >
                          {{ te('saveSettings') }}
                        </UButton>
                      </div>
                    </div>
                  </template>
                </UPopover>

                <UPopover
                  v-model:open="scopePopoverOpen"
                  :dismissible="!quickBusy"
                  :content="{ align: 'start', sideOffset: 6 }"
                >
                  <button
                    type="button"
                    class="inline-chip"
                    :disabled="quickBusy"
                    :aria-expanded="scopePopoverOpen"
                    :title="scopeTooltip"
                  >
                    <UIcon
                      :name="scopeTags.length ? icons.sliders : icons.globe"
                      class="k-icon-12 k-icon-muted"
                      aria-hidden="true"
                    />
                    <span class="k-truncate">{{ inlineScopeText }}</span>
                    <UIcon
                      :name="icons.chevronDown"
                      class="k-icon-12 inline-chip-caret"
                      aria-hidden="true"
                    />
                  </button>
                  <template #content>
                    <div class="k-popover">
                      <div class="k-popover-head">
                        <span class="pin-popover-title">
                          <UIcon
                            :name="icons.sliders"
                            class="k-icon-14 k-icon-muted"
                            aria-hidden="true"
                          />
                          <span>{{ t('memories.create.fieldScope') }}</span>
                        </span>
                        <span class="text-xs text-muted">
                          {{ scopeDraftCount ? te('scopeScoped') : t('memories.scope.global') }}
                        </span>
                      </div>
                      <div class="k-popover-body">
                        <SceneScopePicker
                          v-model="scopeDraft"
                          :facets="facets"
                          :disabled="quickBusy"
                        />
                        <NoteLine v-if="scopeDraftWarnings.length" tone="warning" flush>
                          {{ joinWarn(scopeDraftWarnings) }}
                        </NoteLine>
                      </div>
                      <div class="k-popover-foot">
                        <UButton
                          size="xs"
                          color="neutral"
                          variant="ghost"
                          :disabled="quickBusy"
                          @click="scopePopoverOpen = false"
                        >
                          {{ t('common.cancel') }}
                        </UButton>
                        <UButton
                          size="xs"
                          :icon="icons.check"
                          :loading="quickBusy"
                          :disabled="!scopeDraftDirty"
                          @click="applyScopeDraft"
                        >
                          {{ te('saveScope') }}
                        </UButton>
                      </div>
                    </div>
                  </template>
                </UPopover>

                <span class="status-sep" aria-hidden="true">·</span>
              </template>

              <span class="tabular-nums">{{ versionText }}</span>
              <span class="status-sep" aria-hidden="true">·</span>
              <time :datetime="entry.updatedAt" :title="formatTime(entry.updatedAt)">
                {{ updatedText }}
              </time>
              <template v-if="entry.isPinned">
                <span class="status-sep" aria-hidden="true">·</span>
                <span class="tabular-nums">{{
                  approxChars(entry.content.length + entry.title.length)
                }}</span>
              </template>
              <template v-if="mode === 'read' && pendingSuggestionCount > 0">
                <span class="status-sep" aria-hidden="true">·</span>
                <RouterLink :to="{ name: 'organize' }" class="text-primary status-history-link">
                  <UIcon :name="icons.listChecks" class="k-icon-12" aria-hidden="true" />
                  <span>{{ te('pendingSuggestions', { count: pendingSuggestionCount }) }}</span>
                </RouterLink>
              </template>
              <span class="status-sep" aria-hidden="true">·</span>
              <button
                type="button"
                class="status-copy-id"
                :title="shortIdTitle"
                :aria-label="shortIdAria"
                @click="copyShortId"
              >
                <span class="status-id-prefix">{{ te('idPrefix') }}</span>
                <code class="status-id-code font-mono">{{ entry.shortId }}</code>
                <UIcon
                  :name="shortIdCopied ? icons.check : icons.copy"
                  class="k-icon-12"
                  :class="{ 'text-success': shortIdCopied }"
                  aria-hidden="true"
                />
              </button>
            </div>
            <div
              v-if="latestChangeText && !isPhone"
              class="head-change-line"
              :title="latestChangePlainText"
            >
              <span class="status-change-label">{{ te('latestChangePrefix') }}</span>
              <WikiText
                :text="latestChangeText"
                :titles="resolvedTitles"
                compact
                @open="emit('open', $event)"
              />
            </div>
          </div>

          <div class="head-actions">
            <UButton
              v-if="!isDeleted && entry.kind === 'episode'"
              size="sm"
              :icon="icons.promote"
              :loading="quickBusy"
              @click="promoteEpisode"
            >
              {{ te('promoteEpisode') }}
            </UButton>
            <UButton
              v-if="!isDeleted"
              size="sm"
              :variant="entry.kind === 'episode' ? 'outline' : 'solid'"
              :icon="icons.edit"
              :disabled="quickBusy"
              @click="startEditing"
            >
              {{ te('viewEdit') }}
            </UButton>
            <UDropdownMenu
              v-if="!isDeleted && entry.kind === 'entry'"
              :items="organizeMenuItems"
              :content="{ align: 'end' }"
              :ui="{ content: 'min-w-44' }"
            >
              <UButton
                size="sm"
                color="neutral"
                variant="outline"
                :icon="icons.tidy"
                :trailing-icon="icons.chevronDown"
                :disabled="!hasChatModel || quickBusy"
                :title="organizeTitle"
              >
                {{ te('organize') }}
              </UButton>
            </UDropdownMenu>
            <UButton
              size="sm"
              color="neutral"
              variant="outline"
              :icon="icons.history"
              @click="openHistory()"
            >
              {{ te('history') }}
            </UButton>
            <UButton
              v-if="!showBack"
              size="sm"
              color="neutral"
              variant="outline"
              :icon="fullscreen ? icons.minimize : icons.maximize"
              class="desktop-fullscreen-btn"
              @click="emit('toggleFullscreen')"
            >
              {{ fullscreenLabel }}
            </UButton>
            <UButton
              v-if="isDeleted"
              size="sm"
              :icon="icons.undelete"
              :loading="restoring"
              @click="restoreFromTrash"
            >
              {{ te('recover') }}
            </UButton>
            <UButton
              size="sm"
              color="error"
              variant="outline"
              :icon="icons.remove"
              :disabled="quickBusy"
              @click="((deleteModal = isDeleted ? 'permanent' : 'soft'), (deleteError = null))"
            >
              {{ isDeleted ? te('deletePermanent') : t('common.delete') }}
            </UButton>
          </div>
        </div>
      </header>

      <div
        ref="editorScrollRef"
        class="k-pane-scroll editor-scroll"
        :class="{ 'is-editing': mode === 'edit' }"
      >
        <ReadFailureNote v-if="detailQuery.isError.value" :query="detailQuery" />

        <NoteLine v-if="expiredNow" tone="warning">
          {{ te('expiredNotice', { time: formatShort(entry.validTo!) }) }}
        </NoteLine>

        <!-- 编辑模式 -->
        <template v-if="mode === 'edit'">
          <div class="edit-stack">
            <div v-if="hasVersionConflict" ref="conflictNoteRef">
              <NoteLine :tone="saveConflict ? 'error' : 'warning'" flush>
                {{ conflictNoticeText }}
                <template #actions>
                  <UButton
                    v-if="!latestServerDetail"
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :icon="icons.refresh"
                    :loading="detailQuery.isFetching.value"
                    :disabled="saving"
                    @click="detailQuery.refetch()"
                  >
                    {{ te('refreshLatest') }}
                  </UButton>
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :icon="icons.refresh"
                    :loading="detailQuery.isFetching.value"
                    :disabled="saving"
                    @click="loadLatestAndDiscardDraft"
                  >
                    {{ te('discardAndLoadLatest') }}
                  </UButton>
                  <UButton
                    v-if="!latestServerDetail?.entry.deletedAt"
                    size="xs"
                    color="primary"
                    :icon="icons.save"
                    :loading="saving"
                    :disabled="
                      detailQuery.isFetching.value ||
                      Boolean(validationProblem) ||
                      !latestServerDetail
                    "
                    @click="overwriteWithLatestVersion"
                  >
                    {{ te('overwriteWithLatest') }}
                  </UButton>
                </template>
              </NoteLine>
            </div>

            <div class="edit-meta-grid">
              <UFormField :label="t('memories.create.fieldTitle')">
                <template #label>
                  <span class="field-label">
                    <UIcon
                      :name="icons.heading"
                      class="k-icon-13 k-icon-muted"
                      aria-hidden="true"
                    />
                    <span>{{ t('memories.create.fieldTitle') }}</span>
                  </span>
                </template>
                <UInput v-model="form.title" :maxlength="ENTRY_TITLE_MAX" class="w-full" />
                <template v-if="titleHint.message" #help>
                  <div class="title-hint-row">
                    <span class="title-hint-text">{{ titleHint.message }}</span>
                    <UButton
                      v-if="titleHint.splittable"
                      type="button"
                      size="xs"
                      color="warning"
                      variant="outline"
                      :icon="icons.split"
                      @click="splitTitleToChangeSummary"
                    >
                      {{ te('splitTitleToNote') }}
                    </UButton>
                  </div>
                </template>
              </UFormField>

              <UFormField :label="t('memories.create.fieldSummaryOptional')">
                <template #label>
                  <span class="field-label">
                    <UIcon
                      :name="icons.summary"
                      class="k-icon-13 k-icon-muted"
                      aria-hidden="true"
                    />
                    <span>{{ t('memories.create.fieldSummaryOptional') }}</span>
                  </span>
                </template>
                <UTextarea
                  v-model="form.summary"
                  :rows="1"
                  autoresize
                  :maxrows="3"
                  :maxlength="ENTRY_SUMMARY_MAX"
                  :ui="{ base: 'py-[5px] text-sm/5 resize-none' }"
                  :placeholder="t('memories.create.summaryHelp')"
                  class="edit-summary-input w-full"
                />
              </UFormField>
            </div>

            <!-- 可折叠属性与场景区：默认收起以释放首屏正文空间 -->
            <div class="k-disclosure">
              <button
                type="button"
                class="attrs-toggle"
                :aria-expanded="attrsOpen"
                @click="attrsOpen = !attrsOpen"
              >
                <span class="attrs-toggle-lead">
                  <UIcon
                    :name="attrsOpen ? icons.chevronDown : icons.chevronRight"
                    class="k-icon-14 k-icon-muted"
                    aria-hidden="true"
                  />
                  <UIcon :name="icons.sliders" class="k-icon-14 k-icon-muted" aria-hidden="true" />
                  <span>{{ te('attrsToggle') }}</span>
                </span>
                <span class="attrs-summary">{{ editAttrsSummary }}</span>
              </button>

              <div v-if="attrsOpen" class="k-disclosure-body attrs-body space-y-4">
                <div class="grid gap-3 sm:grid-cols-2">
                  <UFormField :label="t('memories.create.fieldTopics')">
                    <template #label>
                      <span class="field-label">
                        <UIcon
                          :name="icons.topic"
                          class="k-icon-13 k-icon-muted"
                          aria-hidden="true"
                        />
                        <span>{{ t('memories.create.fieldTopics') }}</span>
                      </span>
                    </template>
                    <UInputTags
                      v-model="form.topics"
                      add-on-blur
                      :placeholder="t('memories.create.topicsPlaceholder')"
                      class="w-full"
                    />
                  </UFormField>
                  <UFormField :label="t('memories.create.bootModeAria')">
                    <template #label>
                      <span class="field-label">
                        <UIcon
                          :name="icons.pin"
                          class="k-icon-13 k-icon-muted"
                          aria-hidden="true"
                        />
                        <span>{{ t('memories.create.bootModeAria') }}</span>
                      </span>
                    </template>
                    <SegmentedChoice
                      v-if="entry.kind === 'entry'"
                      v-model="form.bootMode"
                      :items="BOOT_MODE_OPTIONS"
                      :label="t('memories.create.bootModeAria')"
                    />
                    <span v-else class="text-xs text-muted">{{ te('episodeNoBootMode') }}</span>
                    <template v-if="entry.kind === 'entry'" #help>
                      <span>{{ bootModeDescriptions[form.bootMode] }}</span>
                    </template>
                  </UFormField>
                </div>

                <UFormField :label="t('memories.create.fieldScope')">
                  <SceneScopePicker v-model="scope" :facets="facets" />
                </UFormField>

                <div class="grid gap-3 sm:grid-cols-2">
                  <UFormField :label="disclosureOptionalLabel">
                    <UInput v-model="form.disclosure" :maxlength="DISCLOSURE_MAX" class="w-full" />
                  </UFormField>
                  <UFormField :label="t('memories.create.fieldValidToOptional')">
                    <UInput
                      v-model="form.validTo"
                      type="datetime-local"
                      :min="minValidTo"
                      class="w-full"
                      @focus="minValidTo = earliestValidTo()"
                    />
                  </UFormField>
                </div>
              </div>
            </div>

            <NoteLine v-if="editBootWarnings.length" tone="warning">
              {{ joinWarn(editBootWarnings) }}
              <template v-if="editBootWarnings.some((w) => w.code === 'pinned_oversized')" #actions>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.bookmark"
                  @click="form.bootMode = 'index'"
                >
                  {{ t('memories.create.switchToIndex') }}
                </UButton>
              </template>
            </NoteLine>

            <SecretAlertBox :matches="secretMatches" @capture="openCaptureForMatch" />

            <div class="edit-toolbar">
              <UPopover v-model:open="linkPickerOpen">
                <UButton
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.links"
                >
                  {{ te('insertLink') }}
                </UButton>
                <template #content>
                  <div class="k-popover picker-pop">
                    <div class="k-popover-head picker-pop-head">
                      <UInput
                        v-model="linkQueryInput"
                        size="xs"
                        :icon="icons.search"
                        :placeholder="te('linkSearchPlaceholder')"
                        class="w-full"
                      />
                    </div>
                    <ul class="k-popover-body picker-pop-list divide-y divide-default text-sm">
                      <li
                        v-for="item in (linkMatches.data.value?.items ?? []).filter(
                          (x) => x.shortId !== entry?.shortId,
                        )"
                        :key="item.shortId"
                      >
                        <button
                          type="button"
                          class="link-picker-item flex w-full items-center gap-2 px-1.5 py-1.5 text-left hover:bg-elevated"
                          :title="
                            t('memories.links.itemTitle', {
                              title: item.title,
                              shortId: item.shortId,
                            })
                          "
                          @click="insertWikiLink(item.shortId)"
                        >
                          <span class="truncate">{{ item.title }}</span>
                        </button>
                      </li>
                      <li
                        v-if="!linkMatches.isPending.value && !linkMatches.data.value?.items.length"
                        class="py-3 text-center text-xs text-muted"
                      >
                        {{ te('noMatchingMemories') }}
                      </li>
                    </ul>
                  </div>
                </template>
              </UPopover>

              <UPopover v-model:open="credPickerOpen">
                <UButton
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.credentials"
                >
                  {{ te('insertCred') }}
                </UButton>
                <template #content>
                  <div class="k-popover picker-pop">
                    <div class="k-popover-head picker-pop-head">
                      <UInput
                        v-model="credQuery"
                        size="xs"
                        :icon="icons.search"
                        :placeholder="te('credSearchPlaceholder')"
                        class="w-full"
                      />
                    </div>
                    <ul class="k-popover-body picker-pop-list">
                      <li
                        v-for="cred in filteredCredentials"
                        :key="cred.id"
                        class="cred-picker-item"
                      >
                        <button
                          type="button"
                          class="cred-picker-main"
                          @click="insertCredentialPlaceholder(formatCredentialPlaceholder(cred))"
                        >
                          <span class="truncate font-medium">{{ cred.label }}</span>
                          <span class="shrink-0 font-mono text-xs text-muted">{{ cred.slug }}</span>
                        </button>
                        <div v-if="cred.fieldMeta.length > 1" class="cred-picker-fields">
                          <button
                            v-for="field in cred.fieldMeta"
                            :key="field.name"
                            type="button"
                            class="cred-field-chip"
                            :title="
                              te('insertCredFieldTitle', {
                                placeholder: formatCredentialPlaceholder(cred, field.name),
                              })
                            "
                            @click="
                              insertCredentialPlaceholder(
                                formatCredentialPlaceholder(cred, field.name),
                              )
                            "
                          >
                            <span>{{
                              credentialFieldLabel(cred.kind, field.name, field.label)
                            }}</span>
                            <span
                              v-if="field.name !== cred.primaryField"
                              class="font-mono text-dimmed"
                            >
                              #{{ field.name }}
                            </span>
                          </button>
                        </div>
                      </li>
                      <li
                        v-if="!credentialsList.isPending.value && !filteredCredentials.length"
                        class="py-3 text-center text-xs text-muted"
                      >
                        {{ credQuery.trim() ? te('noMatchingCreds') : te('noCreds') }}
                      </li>
                    </ul>
                    <div class="k-popover-foot picker-pop-foot">
                      <UButton
                        type="button"
                        size="xs"
                        color="neutral"
                        variant="outline"
                        :icon="icons.add"
                        class="w-full justify-center"
                        @click="openCaptureToInsert"
                      >
                        {{ t('memories.create.insertNewCred') }}
                      </UButton>
                    </div>
                  </div>
                </template>
              </UPopover>

              <UButton
                v-if="editView !== 'preview'"
                type="button"
                size="xs"
                :color="hasSelectedText ? 'primary' : 'neutral'"
                variant="outline"
                :icon="icons.lock"
                :disabled="!hasSelectedText"
                :title="selectionCaptureTitle"
                @mousedown.prevent
                @click="openCaptureForSelection"
              >
                {{ te('captureSelection') }}
              </UButton>

              <div class="toolbar-right">
                <UButton
                  v-if="editView === 'split'"
                  type="button"
                  size="xs"
                  :color="syncScroll ? 'primary' : 'neutral'"
                  :variant="syncScroll ? 'solid' : 'outline'"
                  :icon="syncScroll ? icons.syncScroll : icons.unsyncScroll"
                  :aria-pressed="syncScroll"
                  @click="syncScroll = !syncScroll"
                >
                  {{ te('syncScroll') }}
                </UButton>
                <SegmentedChoice
                  v-model="editView"
                  :items="visibleEditViewOptions"
                  :label="te('viewModeAria')"
                  compact
                />
              </div>
            </div>

            <div ref="workbenchRef" class="editor-workbench" :class="`mode-${editView}`">
              <div v-show="editView !== 'preview'" class="workbench-pane pane-source">
                <div class="pane-head">
                  <span class="pane-head-lead">
                    <UIcon :name="icons.code" class="k-icon-13" aria-hidden="true" />
                    <span>{{ te('markdownSource') }}</span>
                  </span>
                  <span class="pane-head-meta tabular-nums">{{ sourceStatsText }}</span>
                </div>
                <UTextarea
                  ref="contentRef"
                  v-model="form.content"
                  variant="none"
                  :rows="editView === 'split' ? undefined : 18"
                  :autoresize="editView === 'edit'"
                  :maxrows="editView === 'edit' ? 36 : undefined"
                  class="source-input w-full font-mono"
                  :aria-label="te('fieldContent')"
                  @select="syncEditorSelection(true)"
                  @mouseup="syncEditorSelection()"
                  @keyup="syncEditorSelection()"
                  @input="syncEditorSelection()"
                  @touchend="syncEditorSelection()"
                />
              </div>

              <div v-if="editView !== 'edit'" class="workbench-pane pane-preview">
                <div class="pane-head">
                  <span class="pane-head-lead">
                    <UIcon :name="icons.reveal" class="k-icon-13" aria-hidden="true" />
                    <span>{{ te('viewPreviewTitle') }}</span>
                  </span>
                  <span v-if="duplicateLeadingHeadingHidden" class="k-truncate pane-h1-hint">
                    {{ te('duplicateH1Hidden') }}
                  </span>
                </div>
                <div ref="previewScrollRef" class="preview-scroll">
                  <MemoryContent
                    :content="previewContent"
                    :width="editView === 'split' ? 'full' : 'reading'"
                    :class="{ 'preview-centered': editView === 'preview' }"
                    :wiki-links="wikiLinks"
                    :credentials="credentialLinks"
                    @open="(sid) => emit('open', sid)"
                    @credential="openCredential"
                    @missing-credential="openMissingCredentialCapture"
                  />
                </div>
              </div>
            </div>

            <UFormField
              v-if="isPhone"
              :label="te('changeNoteOptional')"
              class="mobile-change-note-field"
            >
              <UInput
                id="entry-change-summary"
                v-model="form.changeSummary"
                size="sm"
                :maxlength="CHANGE_SUMMARY_MAX"
                :placeholder="te('changeNotePlaceholder')"
                class="w-full"
              />
            </UFormField>

            <SaveBar
              :count="dirtyCount"
              :saving="saving"
              :problem="saveBarProblem"
              :changes="dirtyChanges"
              always-show
              submit-type="button"
              :discard-label="te('discard')"
              :save-shortcut="SAVE_SHORTCUT_KEYS"
              @discard="requestCancelEditing"
              @save="save()"
            >
              <template v-if="!isPhone" #extra>
                <div class="change-note-bar">
                  <label for="entry-change-summary" class="change-note-label">{{
                    te('changeNote')
                  }}</label>
                  <UInput
                    id="entry-change-summary"
                    v-model="form.changeSummary"
                    size="sm"
                    :maxlength="CHANGE_SUMMARY_MAX"
                    :placeholder="te('changeNotePlaceholderOptional')"
                    class="flex-1"
                  />
                </div>
              </template>
              <template v-if="contentChanged && entry" #diff>
                <DiffViewer
                  :before="entry.content"
                  :after="form.content"
                  :context="2"
                  :expand-step="10"
                  max-height="min(26dvh, 13rem)"
                />
              </template>
            </SaveBar>
          </div>
        </template>

        <!-- 阅读模式 -->
        <template v-else>
          <div
            class="k-read-layout"
            :class="{ 'has-rail': hasSideRail, 'is-resizing': railResizing }"
            :style="hasSideRail ? readLayoutStyle : undefined"
          >
            <div class="read-main">
              <template v-if="isPhone">
                <div
                  v-if="entry.topics.length > 0 && !mobileMetaExpanded"
                  class="mobile-topics-inline"
                >
                  <UIcon :name="icons.topic" class="k-icon-12 k-icon-muted" aria-hidden="true" />
                  <span class="tag-row">
                    <span v-for="topic in entry.topics.slice(0, 3)" :key="topic" class="k-tag">
                      {{ topic }}
                    </span>
                  </span>
                </div>

                <div v-if="hasMobileFoldableMeta" class="k-disclosure mobile-meta-fold">
                  <button
                    type="button"
                    class="mobile-meta-toggle"
                    :aria-expanded="mobileMetaExpanded"
                    @click="mobileMetaExpanded = !mobileMetaExpanded"
                  >
                    <span class="mobile-meta-lead">
                      <UIcon
                        :name="mobileMetaExpanded ? icons.chevronDown : icons.chevronRight"
                        class="k-icon-14 k-icon-muted"
                        aria-hidden="true"
                      />
                      <span>{{ te('metaDetails') }}</span>
                    </span>
                    <span class="k-truncate mobile-meta-hint">{{ mobileMetaFoldHint }}</span>
                  </button>
                  <dl v-if="mobileMetaExpanded" class="meta-strip is-mobile-panel">
                    <div v-if="entry.kind === 'episode' || isDeleted">
                      <dt>
                        <UIcon :name="icons.sliders" class="k-icon-12" aria-hidden="true" />
                        <span>{{ te('metaScope') }}</span>
                      </dt>
                      <dd>
                        <span v-if="!scopeTags.length" class="text-muted">{{
                          t('memories.scope.global')
                        }}</span>
                        <span v-else class="tag-row">
                          <span v-for="tag in scopeTags" :key="tag" class="k-tag">{{ tag }}</span>
                        </span>
                      </dd>
                    </div>
                    <div v-if="entry.topics.length">
                      <dt>
                        <UIcon :name="icons.topic" class="k-icon-12" aria-hidden="true" />
                        <span>{{ t('memories.create.fieldTopics') }}</span>
                      </dt>
                      <dd class="tag-row">
                        <span v-for="topic in entry.topics" :key="topic" class="k-tag">{{
                          topic
                        }}</span>
                      </dd>
                    </div>
                    <div v-if="entry.disclosure">
                      <dt>
                        <UIcon :name="icons.trigger" class="k-icon-12" aria-hidden="true" />
                        <span>{{ disclosureLabel }}</span>
                      </dt>
                      <dd>{{ entry.disclosure }}</dd>
                    </div>
                    <div v-if="latestChangeText">
                      <dt>
                        <UIcon :name="icons.history" class="k-icon-12" aria-hidden="true" />
                        <span>{{ te('latestChange') }}</span>
                      </dt>
                      <dd>
                        <WikiText
                          :text="latestChangeText"
                          :titles="resolvedTitles"
                          compact
                          @open="emit('open', $event)"
                        />
                      </dd>
                    </div>
                    <div v-if="entry.validTo">
                      <dt>
                        <UIcon :name="icons.clock" class="k-icon-12" aria-hidden="true" />
                        <span>{{ te('fieldValidTo') }}</span>
                      </dt>
                      <dd :class="{ 'text-warning': expiredNow }">
                        {{ formatTime(entry.validTo) }}
                      </dd>
                    </div>
                    <div v-if="entry.verifiedAt">
                      <dt>
                        <UIcon :name="icons.shieldCheck" class="k-icon-12" aria-hidden="true" />
                        <span>{{ te('verified') }}</span>
                      </dt>
                      <dd :title="formatTime(entry.verifiedAt)">
                        {{ formatRelative(entry.verifiedAt) }}
                      </dd>
                    </div>
                  </dl>
                </div>
              </template>
              <dl
                v-else-if="hasReadMetaStrip || entry.kind === 'episode' || isDeleted"
                class="meta-strip"
              >
                <div v-if="entry.kind === 'episode' || isDeleted">
                  <dt>
                    <UIcon :name="icons.sliders" class="k-icon-12" aria-hidden="true" />
                    <span>{{ te('metaScope') }}</span>
                  </dt>
                  <dd>
                    <span v-if="!scopeTags.length" class="text-muted">{{
                      t('memories.scope.global')
                    }}</span>
                    <span v-else class="tag-row">
                      <span v-for="tag in scopeTags" :key="tag" class="k-tag">{{ tag }}</span>
                    </span>
                  </dd>
                </div>
                <div v-if="entry.topics.length">
                  <dt>
                    <UIcon :name="icons.topic" class="k-icon-12" aria-hidden="true" />
                    <span>{{ t('memories.create.fieldTopics') }}</span>
                  </dt>
                  <dd class="tag-row">
                    <span v-for="topic in entry.topics" :key="topic" class="k-tag">{{
                      topic
                    }}</span>
                  </dd>
                </div>
                <div v-if="entry.disclosure">
                  <dt>
                    <UIcon :name="icons.trigger" class="k-icon-12" aria-hidden="true" />
                    <span>{{ disclosureLabel }}</span>
                  </dt>
                  <dd>{{ entry.disclosure }}</dd>
                </div>
                <div v-if="entry.validTo">
                  <dt>
                    <UIcon :name="icons.clock" class="k-icon-12" aria-hidden="true" />
                    <span>{{ te('fieldValidTo') }}</span>
                  </dt>
                  <dd :class="{ 'text-warning': expiredNow }">{{ formatTime(entry.validTo) }}</dd>
                </div>
                <div v-if="entry.verifiedAt">
                  <dt>
                    <UIcon :name="icons.shieldCheck" class="k-icon-12" aria-hidden="true" />
                    <span>{{ te('verified') }}</span>
                  </dt>
                  <dd :title="formatTime(entry.verifiedAt)">
                    {{ formatRelative(entry.verifiedAt) }}
                  </dd>
                </div>
              </dl>

              <section
                v-if="entry.summary?.trim()"
                class="k-callout summary-block"
                :aria-label="te('fieldSummary')"
              >
                <span class="summary-label">
                  <UIcon :name="icons.summary" class="k-icon-13" aria-hidden="true" />
                  <span>{{ te('fieldSummary') }}</span>
                </span>
                <p>
                  <WikiText
                    :text="entry.summary ?? ''"
                    :titles="resolvedTitles"
                    @open="emit('open', $event)"
                  />
                </p>
              </section>

              <NoteLine v-if="!isDeleted && missingCredentialRefs.length" tone="warning">
                {{ te('missingCredsNotice', { count: missingCredentialRefs.length }) }}
                <template #actions>
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :icon="icons.credentials"
                    @click="
                      openMissingCredentialCapture({
                        slug: missingCredentialRefs[0]!.slug,
                        field: missingCredentialRefs[0]!.field ?? null,
                      })
                    "
                  >
                    {{ te('createMissingCred') }}
                  </UButton>
                </template>
              </NoteLine>

              <MemoryContent
                ref="readContentRef"
                :content="displayContent"
                width="full"
                :wiki-links="wikiLinks"
                :credentials="credentialLinks"
                @open="(sid) => emit('open', sid)"
                @credential="openCredential"
                @missing-credential="openMissingCredentialCapture"
              />

              <!-- 窄容器下在正文下方纵向呈现近期演进与双链 -->
              <div class="read-below-only">
                <details v-if="recentHistory.length" class="k-disclosure recent-evolution">
                  <summary class="evolution-summary">
                    <span class="evolution-title">
                      <UIcon
                        :name="icons.chevronRight"
                        class="k-icon-14 k-icon-muted evolution-chevron"
                        aria-hidden="true"
                      />
                      <UIcon
                        :name="icons.history"
                        class="k-icon-14 k-icon-muted"
                        aria-hidden="true"
                      />
                      <span>{{ te('recentEvolutionCount', { count: recentHistory.length }) }}</span>
                    </span>
                  </summary>
                  <ol class="evolution-list">
                    <li v-for="ev in recentHistory" :key="ev.id">
                      <div
                        role="button"
                        tabindex="0"
                        class="evolution-row"
                        @click="openHistory(ev.id)"
                        @keydown.enter.self="openHistory(ev.id)"
                        @keydown.space.prevent.self="openHistory(ev.id)"
                      >
                        <span class="evolution-meta">
                          <span v-if="ev.version !== null" class="font-mono">
                            {{ te('version', { version: ev.version }) }}
                          </span>
                          <span v-else>{{ eventTypeLabels[ev.eventType] }}</span>
                          <span>{{ formatHistoryActorLabel(ev.actor, ev.actorMeta) }}</span>
                          <time
                            :datetime="ev.occurredAt ?? ev.createdAt"
                            :title="formatTime(ev.occurredAt ?? ev.createdAt)"
                          >
                            {{ formatRelative(ev.occurredAt ?? ev.createdAt) }}
                          </time>
                        </span>
                        <span class="evolution-body">
                          <UIcon
                            :name="eventTypeIcons[ev.eventType]"
                            class="k-icon-13 k-icon-muted evolution-event-icon"
                            aria-hidden="true"
                          />
                          <span class="evolution-text">
                            <WikiText
                              :text="ev.changeSummary?.trim() || eventTypeLabels[ev.eventType]"
                              :titles="resolvedTitles"
                              compact
                              @open="emit('open', $event)"
                            />
                          </span>
                        </span>
                      </div>
                    </li>
                  </ol>
                </details>

                <EntryLinksPanel
                  :outbound-links="detail?.outboundLinks ?? []"
                  :backlinks="detail?.backlinks ?? []"
                  :titles="resolvedTitles"
                  @open="(sid) => emit('open', sid)"
                />
              </div>
            </div>

            <!-- 宽屏右侧弹性可拖拽辅助轨（@container >= 960px 显示） -->
            <aside
              v-if="hasSideRail"
              ref="readRailRef"
              class="k-read-rail"
              :aria-label="te('sideRailAria')"
            >
              <div
                class="k-splitter rail-splitter"
                :class="{ 'is-resizing': railResizing }"
                role="separator"
                aria-orientation="vertical"
                :aria-label="te('railSplitterAria')"
                :aria-valuenow="ariaRailWidth"
                :aria-valuemin="RAIL_WIDTH_MIN"
                :aria-valuemax="maxRailWidth"
                tabindex="0"
                :title="te('railSplitterTitle')"
                @pointerdown="startRailResize"
                @dblclick="resetRailWidth"
                @keydown="onRailSplitterKeydown"
              />
              <span
                v-if="railResizing && railDragged && effectiveRailWidth !== null"
                class="rail-width-badge tabular-nums"
                aria-hidden="true"
              >
                {{ effectiveRailWidth }}px
              </span>
              <div class="rail-scroll">
                <section v-if="outline.length" class="rail-section">
                  <h2 class="k-rail-heading">
                    <UIcon
                      :name="icons.bookOpen"
                      class="k-icon-13 k-icon-muted"
                      aria-hidden="true"
                    />
                    <span>{{ te('outlineHeading') }}</span>
                    <span class="k-count">{{ outline.length }}</span>
                  </h2>
                  <ol class="outline-list">
                    <li v-for="(sec, idx) in outline" :key="`${idx}-${sec.heading}`">
                      <button
                        type="button"
                        class="outline-btn"
                        :title="sec.preview || sec.heading"
                        @click="jumpToSection(sec.heading, idx)"
                      >
                        <span class="k-truncate">{{ sec.displayHeading }}</span>
                        <span class="k-count">{{ sec.charCount }}</span>
                      </button>
                    </li>
                  </ol>
                </section>

                <EntryLinksPanel
                  v-if="hasLinks"
                  compact
                  :outbound-links="detail?.outboundLinks ?? []"
                  :backlinks="detail?.backlinks ?? []"
                  :titles="resolvedTitles"
                  @open="(sid) => emit('open', sid)"
                />

                <section
                  v-if="railHistory.length"
                  :class="railHistoryOnly ? 'rail-section' : 'k-disclosure rail-history-disclosure'"
                >
                  <div v-if="railHistoryOnly" class="rail-heading-row">
                    <h2 class="k-rail-heading">
                      <UIcon
                        :name="icons.history"
                        class="k-icon-13 k-icon-muted"
                        aria-hidden="true"
                      />
                      <span>{{ te('recentEvolution') }}</span>
                      <span class="k-count">{{ railHistory.length }}</span>
                    </h2>
                    <button
                      type="button"
                      class="text-primary rail-more-link"
                      @click="openHistory()"
                    >
                      {{ te('allHistory') }}
                    </button>
                  </div>
                  <div v-else class="rail-disclosure-head">
                    <button
                      type="button"
                      class="rail-disclosure-toggle"
                      :aria-expanded="railHistoryExpanded"
                      :aria-controls="railHistoryListId"
                      @click="railHistoryExpanded = !railHistoryExpanded"
                    >
                      <UIcon
                        :name="icons.chevronRight"
                        class="k-icon-13 k-icon-muted rail-disclosure-chevron"
                        :class="{ 'is-open': railHistoryExpanded }"
                        aria-hidden="true"
                      />
                      <UIcon
                        :name="icons.history"
                        class="k-icon-13 k-icon-muted"
                        aria-hidden="true"
                      />
                      <span>{{ te('recentEvolution') }}</span>
                      <span class="k-count">{{ railHistory.length }}</span>
                    </button>
                    <button
                      type="button"
                      class="text-primary rail-more-link"
                      @click="openHistory()"
                    >
                      {{ te('allHistory') }}
                    </button>
                  </div>
                  <div
                    v-if="railHistoryOnly || railHistoryExpanded"
                    :class="{ 'k-disclosure-body rail-disclosure-body': !railHistoryOnly }"
                  >
                    <ol :id="railHistoryListId" class="rail-history-list">
                      <li v-for="ev in railHistory" :key="ev.id">
                        <div
                          role="button"
                          tabindex="0"
                          class="rail-history-btn"
                          @click="openHistory(ev.id)"
                          @keydown.enter.self="openHistory(ev.id)"
                          @keydown.space.prevent.self="openHistory(ev.id)"
                        >
                          <span class="rail-history-meta">
                            <span v-if="ev.version !== null" class="font-mono">
                              {{ te('version', { version: ev.version }) }}
                            </span>
                            <span v-else>{{ eventTypeLabels[ev.eventType] }}</span>
                            <time :datetime="ev.occurredAt ?? ev.createdAt">
                              {{ formatRelative(ev.occurredAt ?? ev.createdAt) }}
                            </time>
                          </span>
                          <span class="rail-history-body">
                            <UIcon
                              :name="eventTypeIcons[ev.eventType]"
                              class="k-icon-12 k-icon-muted rail-history-icon"
                              aria-hidden="true"
                            />
                            <span class="rail-history-text">
                              <WikiText
                                :text="ev.changeSummary?.trim() || eventTypeLabels[ev.eventType]"
                                :titles="resolvedTitles"
                                compact
                                @open="emit('open', $event)"
                              />
                            </span>
                          </span>
                        </div>
                      </li>
                    </ol>
                  </div>
                </section>
              </div>
            </aside>
          </div>
        </template>
      </div>

      <MemoryHistoryDrawer
        v-model:open="historyOpen"
        :short-id="entry.shortId"
        :entry-title="entry.title"
        :current-version="entry.version"
        :is-deleted="isDeleted"
        :focus-event-id="focusedHistoryEventId"
        @restored="onHistoryRestored"
        @open="(sid) => emit('open', sid)"
      />

      <SingleTidyDrawer
        v-if="!isDeleted && entry.kind === 'entry'"
        v-model:open="organizeOpen"
        :short-id="entry.shortId"
        :entry-title="entry.title"
        :mode="organizeMode"
        @applied="onSingleTidyApplied"
        @staged="onSingleTidyStaged"
        @edit="startEditing"
      />

      <QuickCaptureModal
        v-if="!isDeleted && entry.kind === 'entry'"
        v-model:open="refineOpen"
        :target-entry="{ shortId: entry.shortId, title: entry.title }"
        @applied="onSingleTidyApplied"
      />

      <ConsequenceModal
        :open="deleteModal !== null"
        :title="deleteModalCopy.title"
        :consequences="[deleteModalCopy.consequence]"
        :action="deleteModalCopy.action"
        :action-icon="icons.remove"
        :busy="deleteBusy"
        :error="deleteError"
        @confirm="confirmDelete"
        @close="deleteModal = null"
      />

      <InlineCredentialCaptureModal
        v-model:open="inlineCaptureOpen"
        :initial-value="inlineCapture.initialValue"
        :initial-match="inlineCapture.match"
        :initial-slug="inlineCapture.initialSlug"
        :initial-field="inlineCapture.initialField"
        :initial-mode="inlineCapture.initialMode"
        :target-credential-id="inlineCapture.targetCredentialId"
        :lock-target="inlineCapture.lockTarget"
        :preserve-default-ref="inlineCapture.preserveDefaultRef"
        :default-realms="mode === 'edit' ? scope.realms : (entry.realms ?? [])"
        silent-success-toast
        :title="inlineCaptureUi.title"
        :action-label="inlineCaptureUi.action"
        @saved="onInlineCredentialSaved"
      />
    </template>
  </article>
</template>

<style scoped>
.editor-pane {
  --canvas-max: 1320px;
}
.editor-pane.is-single-col {
  --canvas-max: 880px;
}
.editor-pane.is-editing {
  --canvas-max: 840px;
}
.editor-pane.is-editing.is-split {
  --canvas-max: 1560px;
}
.mobile-bar-actions {
  display: none;
  align-items: center;
  gap: 6px;
}
.inline-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 15rem;
  height: 22px;
  padding: 0 7px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-bright);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  color: var(--ui-text-toned);
  cursor: pointer;
}
.inline-chip:hover:not(:disabled) {
  border-color: var(--ui-rule);
  background: var(--ui-bg-muted);
  color: var(--ui-text-highlighted);
}
.inline-chip.is-pinned {
  border-color: var(--ui-rule);
  color: var(--ui-text-highlighted);
}
.inline-chip.is-index {
  border-color: var(--ui-border-accented);
  color: var(--ui-text-highlighted);
}
.inline-chip-caret {
  color: var(--ui-text-dimmed);
}
.editor-head.is-edit-bar {
  padding: 6px 28px;
  background: var(--ui-bg-muted);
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
.head-main.is-edit-main {
  align-items: center;
  gap: 8px 16px;
}
.edit-head-status {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  min-width: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--ui-text-muted);
}
.edit-head-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.edit-head-dot {
  color: var(--ui-border-accented);
}
.head-identity {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1 1 20rem;
}
.head-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.head-title-row h1 {
  font-size: 22px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
.head-title-row h1:focus {
  outline: 0;
}
.head-status-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}
.status-sep {
  display: none;
}
.head-change-line {
  font-size: 12px;
  line-height: 1.55;
  color: var(--ui-text-toned);
  overflow-wrap: anywhere;
}
.status-change-label {
  color: var(--ui-text-muted);
}
.status-history-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  cursor: pointer;
}
.status-copy-id {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 5px;
  border: 1px solid transparent;
  background: transparent;
  font-size: 12px;
  line-height: 1.45;
  color: var(--ui-text-dimmed);
  cursor: pointer;
}
.status-copy-id:hover {
  border-color: var(--ui-border-accented);
  background: var(--ui-bg-muted);
  color: var(--ui-text-highlighted);
}
.status-id-prefix {
  color: var(--ui-text-dimmed);
}
.status-id-code {
  font-size: 12px;
  letter-spacing: 0.01em;
}
.rail-swatch {
  display: inline-block;
  flex: none;
  width: 3px;
  height: 10px;
}
.rail-swatch.solid {
  background: var(--ui-rule);
}
.rail-swatch.index {
  background: repeating-linear-gradient(to bottom, var(--ui-rule) 0 3px, transparent 3px 6px);
}
.rail-swatch.dashed {
  background: repeating-linear-gradient(to bottom, var(--ui-info) 0 3px, transparent 3px 6px);
}
.pin-popover-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.pin-mode-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.pin-mode-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.pin-mode-name {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
}
.pin-mode-desc {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.k-mode-card.is-active .pin-mode-desc {
  color: var(--ui-on-selected-muted);
}
.pin-field-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-muted);
}
.field-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.pin-scope-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 7px 10px;
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
  cursor: pointer;
}
.pin-scope-lead {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.pin-scope-body {
  padding: 10px;
}
.head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.editor-scroll {
  container-type: inline-size;
}
.editor-scroll.is-editing {
  padding-bottom: 0;
}
.edit-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  max-width: var(--canvas-max);
  margin-inline: auto;
}
.edit-meta-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
}
@container (min-width: 620px) {
  .edit-meta-grid {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr);
    gap: 14px;
    align-items: start;
  }
}
.title-hint-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
}
.title-hint-text {
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-warning);
}
.attrs-toggle {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  width: 100%;
  padding: 8px 12px;
  text-align: left;
  font-size: 13px;
  color: var(--ui-text-highlighted);
  cursor: pointer;
}
.attrs-toggle:hover {
  background: var(--ui-bg-elevated);
}
.attrs-toggle-lead {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 500;
}
.attrs-summary {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.attrs-body {
  padding: 12px;
}
.change-note-bar {
  display: flex;
  align-items: center;
  gap: 10px;
}
.change-note-label {
  flex: none;
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.toolbar-right {
  margin-left: auto;
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.editor-workbench {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg);
}
.workbench-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.pane-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 32px;
  padding: 0 12px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
  font-size: 12px;
  color: var(--ui-text-muted);
}
.pane-head-lead {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: 500;
  color: var(--ui-text-toned);
}
.pane-head-meta {
  font-size: 12px;
  color: var(--ui-text-dimmed);
}
.pane-h1-hint {
  font-size: 12px;
  color: var(--ui-warning);
}
.source-input {
  display: flex;
  flex: 1;
  align-items: stretch;
  width: 100%;
  min-height: 0;
}
.source-input :deep(textarea) {
  width: 100%;
  padding: 14px 16px;
  border: 0;
  background: var(--ui-bg-bright);
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 1.75;
}
.source-input :deep(textarea:focus),
.source-input :deep(textarea:focus-visible) {
  outline: 0;
}
.editor-workbench.mode-split .pane-source {
  height: 280px;
  border-bottom: 1px solid var(--ui-border-accented);
}
.editor-workbench.mode-split .pane-preview {
  height: 300px;
}
.editor-workbench.mode-split .source-input :deep(textarea) {
  height: 100%;
  min-height: 0;
  resize: none;
  overflow-y: auto;
}
.editor-workbench.mode-preview .preview-scroll {
  min-height: 24rem;
}
.preview-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 20px;
  background: var(--ui-bg);
}
.preview-centered {
  margin-inline: auto;
}
@container (min-width: 640px) {
  .editor-workbench.mode-split {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    height: clamp(420px, calc(100vh - 20rem), 760px);
  }
  .editor-workbench.mode-split .pane-source {
    height: 100%;
    border-bottom: 0;
    border-right: 1px solid var(--ui-border-accented);
  }
  .editor-workbench.mode-split .pane-preview {
    height: 100%;
  }
}
.read-main {
  min-width: 0;
}
@container (min-width: 960px) {
  .k-read-layout.has-rail .read-below-only {
    display: none;
  }
}
.rail-width-badge {
  position: absolute;
  top: 2px;
  left: 8px;
  z-index: 20;
  padding: 1px 6px;
  border: 1px solid var(--ui-rule);
  background: var(--ui-selected);
  color: var(--ui-on-selected);
  font-size: 12px;
  line-height: 1.4;
  pointer-events: none;
}
.rail-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding-left: 20px;
  padding-right: 4px;
}
.rail-scroll > * {
  flex-shrink: 0;
}
.rail-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.rail-disclosure-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
}
.rail-disclosure-toggle {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
  text-align: left;
  cursor: pointer;
}
.rail-disclosure-chevron {
  transition: transform 0.12s ease;
}
.rail-disclosure-chevron.is-open {
  transform: rotate(90deg);
}
.rail-disclosure-body {
  padding: 2px 10px 6px;
}
.rail-heading-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 4px;
  border-bottom: 1px solid var(--ui-rule);
}
.rail-heading-row .k-rail-heading {
  width: auto;
  padding-bottom: 0;
  border-bottom: 0;
}
.rail-more-link {
  flex: none;
  white-space: nowrap;
  font-size: 12px;
  cursor: pointer;
}
.outline-list,
.rail-history-list {
  display: flex;
  flex-direction: column;
}
.outline-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 4px 2px;
  border-bottom: 1px solid var(--ui-border-muted);
  text-align: left;
  font-size: 13px;
  line-height: 1.45;
  color: var(--ui-text-toned);
  cursor: pointer;
}
.outline-btn:hover {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
}
.outline-btn:hover .k-count {
  color: var(--ui-text-muted);
}
.rail-history-btn {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  padding: 6px 2px;
  border-bottom: 1px solid var(--ui-border-muted);
  text-align: left;
  cursor: pointer;
}
.rail-history-btn:hover {
  background: var(--ui-bg-elevated);
}
.rail-history-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.rail-history-body {
  display: flex;
  align-items: flex-start;
  gap: 5px;
}
.rail-history-icon {
  margin-top: 3px;
}
.rail-history-text {
  min-width: 0;
  flex: 1;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 12px;
  line-height: 1.6;
  color: var(--ui-text);
}
.meta-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 24px;
  margin-bottom: 18px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--ui-border);
  font-size: 13px;
}
.mobile-topics-inline {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
.mobile-meta-fold {
  margin-bottom: 10px;
}
.mobile-meta-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  font-size: 12px;
  color: var(--ui-text-highlighted);
  text-align: left;
  cursor: pointer;
}
.mobile-meta-toggle:hover {
  background: var(--ui-bg-elevated);
}
.mobile-meta-lead {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  font-weight: 500;
  white-space: nowrap;
}
.mobile-meta-hint {
  color: var(--ui-text-muted);
}
.meta-strip.is-mobile-panel {
  margin-bottom: 0;
  padding: 10px;
  border-top: 1px solid var(--ui-border);
  border-bottom: 0;
  background: var(--ui-bg);
}
.meta-strip > div {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.meta-strip dt {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 20px;
  font-size: 12px;
  line-height: 20px;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.meta-strip dd {
  line-height: 20px;
}
.tag-row {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
}
.summary-block {
  margin-bottom: 18px;
}
.summary-label {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}
.recent-evolution {
  margin-top: 24px;
}
.evolution-summary {
  font-size: 13px;
}
.evolution-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.evolution-chevron {
  transition: transform 0.12s ease;
}
.recent-evolution[open] .evolution-chevron {
  transform: rotate(90deg);
}
.evolution-list {
  border-top: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
.evolution-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  padding: 8px 12px;
  border-bottom: 1px solid var(--ui-border-muted);
  text-align: left;
  cursor: pointer;
}
.evolution-row:hover {
  background: var(--ui-bg-elevated);
}
.evolution-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.evolution-body {
  display: flex;
  align-items: flex-start;
  gap: 6px;
}
.evolution-event-icon {
  margin-top: 3px;
}
.evolution-text {
  min-width: 0;
  flex: 1;
  font-size: 13px;
  line-height: 1.6;
  color: var(--ui-text);
}
.edit-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding-bottom: 4px;
}
.picker-pop {
  width: min(21rem, calc(100vw - 2rem));
}
.picker-pop-head,
.picker-pop-foot {
  padding: 10px;
}
.picker-pop-list {
  gap: 0;
  padding: 6px 10px;
}
.cred-picker-item {
  padding: 6px 2px;
  border-bottom: 1px solid var(--ui-border-muted);
}
.cred-picker-main {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 3px 4px;
  text-align: left;
  font-size: 13px;
  cursor: pointer;
}
.cred-picker-main:hover {
  background: var(--ui-bg-elevated);
}
.cred-picker-fields {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 4px;
  padding-left: 4px;
}
.cred-field-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-muted);
  font-size: 12px;
  color: var(--ui-text-toned);
  cursor: pointer;
}
.cred-field-chip:hover {
  border-color: var(--ui-rule);
  color: var(--ui-text-highlighted);
}
@media (max-height: 760px) {
  .editor-scroll.is-editing {
    padding-top: 10px;
  }
  .edit-stack {
    gap: 8px;
  }
  .attrs-toggle {
    padding: 6px 12px;
  }
}
@media (min-width: 768px) and (max-height: 760px) {
  .edit-summary-input :deep(textarea) {
    max-height: 46px;
  }
}
@media (min-width: 768px) and (max-width: 1279.98px) {
  .editor-head {
    padding: 12px 16px;
  }
  .editor-head.is-edit-bar {
    padding: 6px 16px;
  }
  .head-status-line {
    gap: 6px 12px;
  }
  .editor-scroll {
    padding: 14px 16px 24px;
  }
  .editor-scroll.is-editing {
    padding-bottom: 0;
  }
  .change-note-bar {
    flex-direction: column;
    align-items: stretch;
    gap: 4px;
  }
}
@media (max-width: 767.98px) {
  .desktop-fullscreen-btn {
    display: none;
  }
  /* 手机端由详情面板整体滚动，只吸顶单行操作条，避免大头栏与底栏锁死正文高度 */
  .editor-pane {
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
  }
  .mobile-back-bar {
    position: sticky;
    top: 0;
    z-index: 20;
  }
  .mobile-bar-actions {
    display: inline-flex;
  }
  .head-identity {
    gap: 4px;
  }
  .head-title-row h1 {
    font-size: 19px;
    line-height: 1.35;
  }
  .head-status-line {
    gap: 4px 8px;
  }
  .editor-head .head-actions {
    display: none;
  }
  .editor-head.is-edit-bar {
    padding: 4px 14px;
  }
  .editor-scroll {
    flex: none;
    overflow: visible;
    padding: 8px 14px 20px;
  }
  .editor-scroll :deep(.note-line) {
    margin-bottom: 10px;
    padding: 4px 0;
  }
  .editor-scroll.is-editing {
    padding-bottom: 0;
  }
  .summary-block {
    margin-bottom: 10px;
    padding: 8px 10px;
  }
  .edit-toolbar .toolbar-right {
    display: none;
  }
  .source-input :deep(textarea) {
    font-size: 16px;
  }
  .inline-chip {
    max-width: 11.5rem;
    height: auto;
    min-height: 32px;
    padding: 4px 8px;
  }
  .status-copy-id,
  .status-history-link {
    min-height: 28px;
  }
}
@media (pointer: coarse) {
  .inline-chip {
    height: auto;
    min-height: 36px;
    padding: 4px 9px;
  }
  .status-copy-id,
  .status-history-link,
  .attrs-toggle,
  .mobile-meta-toggle,
  .outline-btn,
  .pin-scope-toggle,
  .cred-field-chip,
  .cred-picker-main,
  .link-picker-item,
  .evolution-summary,
  .rail-disclosure-toggle {
    min-height: 36px;
  }
  .cred-picker-main {
    align-items: center;
  }
  .rail-more-link {
    display: inline-flex;
    align-items: center;
    min-height: 36px;
    padding-inline: 4px;
  }
}
</style>
