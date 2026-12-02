<script setup lang="ts">
import {
  effectiveBootMode,
  stripDuplicateLeadingHeading,
  type EntryDetailResponse,
  type EntryHistoryItem,
  type EntrySnapshot,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { useViewport } from '../composables/useViewport'
import {
  availableHistoryChangeTypes,
  buildCompareBaseOptions,
  computeHistoryMetaMap,
  countHistoryNatures,
  filterHistoryItems,
  formatHistoryActorLabel,
  historyEventTypeLabel,
  historyItemTimestamp,
  historyItemVersion,
  historySummaryText,
  plainHistoryWikiText,
  resolveHistoryInspector,
  type HistoryFilterState,
  type HistoryInspectTab,
} from '../historyTimeline'
import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import { bootModeLabels, eventTypeIcons } from '../labels'
import type { WikiLinkTargets } from '../markdown'
import { entryRoute } from '../routes'
import { formatRelative, formatShort, formatTime } from '../time'
import { readStoredEnum, UI_STORAGE_KEYS, writeStoredString } from '../uiState'
import ConsequenceModal from './ConsequenceModal.vue'
import MemoryContent from './MemoryContent.vue'
import MemoryHistoryTimeline from './MemoryHistoryTimeline.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import DiffViewer, { type DiffContextMode, type DiffLayoutMode } from './ui/DiffViewer.vue'
import EmptyState from './ui/EmptyState.vue'
import ReadFailureNote from './ui/ReadFailureNote.vue'
import WikiText from './ui/WikiText.vue'

const props = withDefaults(
  defineProps<{
    shortId: string
    entryTitle?: string
    currentVersion: number
    isDeleted: boolean
    focusEventId?: number | null
  }>(),
  { entryTitle: '', focusEventId: null },
)
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{
  restored: [detail: EntryDetailResponse]
  open: [shortId: string]
}>()

const openLinkedEntry = (shortId: string) => ((open.value = false), emit('open', shortId))

const router = useRouter()
const toast = useToast()
const queryClient = useQueryClient()

const history = useQuery({
  queryKey: computed(() => ['entry-history', props.shortId] as const),
  queryFn: ({ queryKey: [, sid] }) => api.entryHistory(sid, { includeSnapshots: true }),
  enabled: open,
})

const DIFF_LAYOUT_MODES: readonly DiffLayoutMode[] = ['unified', 'split']
const DIFF_CONTEXT_MODES: readonly DiffContextMode[] = ['folded', 'full']

const choice = <T extends string>(value: T, key: WebMessageKey, icon: string) => ({
  value,
  label: t(key),
  icon,
})
const toolbarChoices = computed(() => ({
  tabs: [
    choice('diff', 'memories.history.tabDiff', icons.compare),
    choice('snapshot', 'memories.history.tabContent', icons.file),
  ],
  layouts: [
    choice('unified', 'memories.history.layoutUnified', icons.unifiedDiff),
    choice('split', 'memories.history.layoutSplit', icons.splitPane),
  ],
  contexts: [
    choice('folded', 'memories.history.contextCompact', icons.foldVertical),
    choice('full', 'memories.history.contextFull', icons.unfoldVertical),
  ],
}))

const items = computed(() => history.data.value?.items ?? [])
const linkedTitles = computed(() =>
  history.data.value ? (history.data.value.linkedTitles ?? {}) : null,
)
const snapshotWikiLinks = computed<WikiLinkTargets>(() => {
  const byShortId = new Map<string, { title: string }>()
  for (const [sid, title] of Object.entries(linkedTitles.value ?? {})) {
    if (title) byShortId.set(sid, { title })
  }
  return { byShortId, href: (sid) => router.resolve(entryRoute(sid)).href }
})

const filter = reactive<HistoryFilterState>({
  query: '',
  nature: 'all',
  source: 'all',
  changeType: 'all',
})
const activeItemId = ref<number | null>(null)
const baseItemId = ref<number | null>(null)
const inspectTab = ref<HistoryInspectTab>('diff')
const diffLayout = ref<DiffLayoutMode>(
  readStoredEnum(UI_STORAGE_KEYS.historyDiffLayout, DIFF_LAYOUT_MODES, 'unified'),
)
const diffContext = ref<DiffContextMode>(
  readStoredEnum(UI_STORAGE_KEYS.historyDiffContext, DIFF_CONTEXT_MODES, 'folded'),
)
const mobileDetailOpen = ref(false)

watch(diffLayout, (next) => writeStoredString(UI_STORAGE_KEYS.historyDiffLayout, next))
watch(diffContext, (next) => writeStoredString(UI_STORAGE_KEYS.historyDiffContext, next))

const timelineRef = ref<InstanceType<typeof MemoryHistoryTimeline> | null>(null)
const diffViewerRef = ref<InstanceType<typeof DiffViewer> | null>(null)
const viewport = useViewport()
const isNarrowHistory = computed(() => viewport.value.width < 768)
const attrExpanded = ref(false)

const restoringItem = ref<EntryHistoryItem | null>(null)
const restoring = ref(false)
const restoreError = ref<string | null>(null)
const restoringVersion = computed(() =>
  restoringItem.value ? historyItemVersion(restoringItem.value) : null,
)

const metaMap = computed(() => computeHistoryMetaMap(items.value))
const natureCounts = computed(() => countHistoryNatures(items.value))
const availableChangeTypes = computed(() => availableHistoryChangeTypes(items.value, metaMap.value))

watch(
  () => natureCounts.value.archiveCount,
  (count) => {
    if (count === 0 && filter.nature !== 'all') filter.nature = 'all'
  },
)
watch(availableChangeTypes, (list) => {
  if (filter.changeType !== 'all' && !list.some((opt) => opt.value === filter.changeType)) {
    filter.changeType = 'all'
  }
})

const resolveText = (text: string) => plainHistoryWikiText(text, linkedTitles.value)
const filteredItems = computed(() =>
  filterHistoryItems(items.value, metaMap.value, filter, resolveText),
)
const snapshotItems = computed(() =>
  items.value.filter(
    (item): item is EntryHistoryItem & { snapshot: EntrySnapshot } => item.snapshot != null,
  ),
)
const hasActiveHistoryFilter = computed(
  () =>
    filter.query.trim().length > 0 ||
    filter.nature !== 'all' ||
    filter.source !== 'all' ||
    filter.changeType !== 'all',
)

function clearAllFilters() {
  Object.assign(filter, { query: '', nature: 'all', source: 'all', changeType: 'all' })
}

const activeItem = computed<EntryHistoryItem | null>(() => {
  const pool = hasActiveHistoryFilter.value ? filteredItems.value : items.value
  if (activeItemId.value !== null) {
    const found = pool.find((x) => x.id === activeItemId.value)
    if (found) return found
  }
  return pool[0] ?? null
})
const activeMeta = computed(() =>
  activeItem.value ? metaMap.value.get(activeItem.value.id) : null,
)
const customBaseItem = computed<(EntryHistoryItem & { snapshot: EntrySnapshot }) | null>(() => {
  if (baseItemId.value === null || !activeItem.value?.snapshot) return null
  if (baseItemId.value === activeItem.value.id) return null
  if (activeMeta.value?.previousItemId === baseItemId.value) return null
  return snapshotItems.value.find((item) => item.id === baseItemId.value) ?? null
})

function selectItem(item: EntryHistoryItem) {
  const nextPrevId = metaMap.value.get(item.id)?.previousItemId ?? null
  if (baseItemId.value === item.id || (nextPrevId !== null && baseItemId.value === nextPrevId)) {
    baseItemId.value = null
  }
  activeItemId.value = item.id
  attrExpanded.value = false
  mobileDetailOpen.value = true
  if (!item.snapshot) {
    baseItemId.value = null
    inspectTab.value = 'diff'
  }
}

function togglePinBase(item: EntryHistoryItem) {
  if (!item.snapshot) return
  if (baseItemId.value === item.id || activeMeta.value?.previousItemId === item.id) {
    baseItemId.value = null
    return
  }
  if (activeItem.value?.id === item.id) return
  baseItemId.value = item.id
  inspectTab.value = 'diff'
  mobileDetailOpen.value = true
}

const compareBaseOptions = computed(() =>
  buildCompareBaseOptions(
    activeItem.value,
    activeMeta.value,
    snapshotItems.value,
    formatRelative,
    resolveText,
  ),
)
const selectedBaseValue = computed(() =>
  customBaseItem.value ? String(customBaseItem.value.id) : 'prev',
)

function onSelectCompareBase(raw: string | number | null | undefined) {
  const val = String(raw ?? 'prev')
  if (val === 'prev') {
    baseItemId.value = null
    return
  }
  const num = Number(val)
  if (Number.isFinite(num)) {
    baseItemId.value = num === activeMeta.value?.previousItemId ? null : num
    inspectTab.value = 'diff'
  }
}

const inspector = computed(() =>
  resolveHistoryInspector(activeItem.value, activeMeta.value, customBaseItem.value),
)
const inspectorCanShowDiff = computed(
  () => inspectTab.value === 'diff' && inspector.value.after !== null,
)
const collapseAttrCard = computed(
  () =>
    isNarrowHistory.value &&
    inspector.value.hasContentDiff &&
    inspector.value.fieldChanges.length > 0,
)
const inspectorSnapshot = computed<EntrySnapshot | null>(() => activeItem.value?.snapshot ?? null)

const uiCopy = computed(() => {
  const item = activeItem.value
  const ver = item ? historyItemVersion(item) : null
  const snap = inspectorSnapshot.value
  const viewer = diffViewerRef.value
  const sep = t('memories.history.listSep')
  return {
    modalTitle: props.entryTitle
      ? t('memories.history.drawerTitleWithEntry', { title: props.entryTitle })
      : t('memories.history.drawerTitle'),
    crossVersion:
      customBaseItem.value && item?.snapshot
        ? t('memories.history.crossVersionTitle', {
            from: customBaseItem.value.snapshot.version,
            to: item.snapshot.version,
          })
        : '',
    attrTitle: t('memories.history.attrChangesTitle', {
      count: inspector.value.fieldChanges.length,
    }),
    attrSummary: inspector.value.fieldChanges.map((fc) => fc.label).join(sep),
    hunkProgress: t('memories.history.hunkProgress', {
      current: (viewer?.focusedHunk ?? 0) + 1,
      total: viewer?.hunkCount ?? 0,
    }),
    charCount: snap
      ? t('memories.history.charCount', { count: snap.content.length.toLocaleString() })
      : '',
    activeVersion: ver !== null ? t('memories.history.versionTag', { version: ver }) : null,
    occurredAt:
      item?.occurredAt && item.occurredAt !== item.createdAt
        ? t('memories.history.occurredAt', { time: formatShort(item.occurredAt) })
        : null,
  }
})

const appliedFocusId = ref<number | null>(null)

watch(
  [open, () => props.focusEventId, items],
  async ([isOpen, targetId, list]) => {
    if (!isOpen || !list.length) return
    if (targetId && appliedFocusId.value !== targetId) {
      const target = list.find((item) => item.id === targetId)
      if (target) {
        appliedFocusId.value = targetId
        clearAllFilters()
        baseItemId.value = null
        activeItemId.value = target.id
        mobileDetailOpen.value = true
        await nextTick()
        timelineRef.value?.scrollToEvent(target.id)
        return
      }
    }
    if (activeItemId.value === null && list[0]) activeItemId.value = list[0].id
  },
  { immediate: true },
)

watch(open, (visible) => {
  if (visible) return
  baseItemId.value = activeItemId.value = appliedFocusId.value = null
  inspectTab.value = 'diff'
  mobileDetailOpen.value = attrExpanded.value = false
  restoringItem.value = restoreError.value = null
  clearAllFilters()
})

async function confirmRestore() {
  const target = restoringItem.value
  const version = target ? historyItemVersion(target) : null
  if (!target || version === null || restoring.value) return
  restoring.value = true
  restoreError.value = null
  try {
    const detail = await api.restoreEntry(props.shortId, {
      version,
      expectedVersion: props.currentVersion,
    })
    restoringItem.value = null
    toast.add({ title: t('memories.history.restoredToast', { version }), color: 'success' })
    void queryClient.invalidateQueries({ queryKey: ['entry-history', props.shortId] })
    emit('restored', detail)
    open.value = false
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      void queryClient.invalidateQueries({ queryKey: ['entry', props.shortId] })
      void queryClient.invalidateQueries({ queryKey: ['entry-history', props.shortId] })
    }
    restoreError.value = err instanceof ApiError ? err.message : t('memories.history.restoreFailed')
  } finally {
    restoring.value = false
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="uiCopy.modalTitle"
    :ui="{
      content: 'w-[95vw] max-w-[1640px] sm:max-w-[1640px] h-[90dvh] max-h-[90dvh]',
      header: 'shrink-0',
      body: 'p-0 sm:p-0 flex-1 min-h-0 overflow-hidden flex flex-col',
    }"
  >
    <template #body>
      <div
        v-if="history.isError.value"
        :class="['shrink-0 px-6 pt-6', !history.data.value && 'pb-6']"
      >
        <ReadFailureNote :query="history" />
      </div>
      <div v-if="history.isPending.value" class="space-y-3 p-6">
        <USkeleton v-for="n in 4" :key="n" class="h-14 w-full" />
      </div>
      <div v-else-if="history.data.value && !items.length" class="p-6">
        <EmptyState :title="t('memories.history.empty')" />
      </div>
      <div
        v-else-if="history.data.value"
        class="history-workspace"
        :class="{ 'mobile-detail': mobileDetailOpen }"
      >
        <MemoryHistoryTimeline
          ref="timelineRef"
          v-model:search="filter.query"
          v-model:nature="filter.nature"
          v-model:source="filter.source"
          v-model:change-type="filter.changeType"
          class="ws-rail-pane"
          :items="filteredItems"
          :total-count="natureCounts.total"
          :version-count="natureCounts.versionCount"
          :archive-count="natureCounts.archiveCount"
          :meta-map="metaMap"
          :linked-titles="linkedTitles"
          :current-version="currentVersion"
          :is-deleted="isDeleted"
          :focus-event-id="focusEventId"
          :active-item-id="
            viewport.width < 768 && !mobileDetailOpen ? null : (activeItem?.id ?? null)
          "
          :active-previous-item-id="activeMeta?.previousItemId ?? null"
          :active-has-snapshot="Boolean(activeItem?.snapshot)"
          :custom-base-item-id="customBaseItem?.id ?? null"
          :available-change-types="availableChangeTypes"
          @select="selectItem"
          @toggle-pin-base="togglePinBase"
          @clear-filters="clearAllFilters"
        />

        <section class="ws-main" :aria-label="t('memories.history.detailAria')">
          <div v-if="!activeItem" class="p-6">
            <EmptyState :title="t('memories.history.selectPrompt')" />
          </div>

          <template v-else>
            <header class="ws-commit-bar">
              <div class="commit-top">
                <div class="commit-title-wrap">
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    :icon="icons.back"
                    class="mobile-back shrink-0 whitespace-nowrap"
                    @click="mobileDetailOpen = false"
                  >
                    {{ t('memories.history.backToTimeline') }}
                  </UButton>
                  <h3 class="commit-title">
                    <template v-if="uiCopy.crossVersion">{{ uiCopy.crossVersion }}</template>
                    <WikiText
                      v-else
                      :text="historySummaryText(activeItem)"
                      :titles="linkedTitles"
                      @open="openLinkedEntry"
                    />
                  </h3>
                </div>

                <div class="commit-actions">
                  <div
                    v-if="activeItem.snapshot && compareBaseOptions.length > 1"
                    class="compare-picker"
                  >
                    <span
                      class="inline-flex flex-none items-center gap-1 text-xs whitespace-nowrap text-muted"
                    >
                      <UIcon :name="icons.compare" class="k-icon-13" aria-hidden="true" />
                      <span>{{ t('memories.history.compareBaseLabel') }}</span>
                    </span>
                    <USelect
                      :model-value="selectedBaseValue"
                      :items="compareBaseOptions"
                      value-key="value"
                      size="xs"
                      :aria-label="t('memories.history.compareBaseAria')"
                      :content="{ align: 'end', sideOffset: 6 }"
                      class="compare-select"
                      @update:model-value="onSelectCompareBase"
                    />
                    <UButton
                      v-if="customBaseItem"
                      size="xs"
                      color="neutral"
                      variant="ghost"
                      :icon="icons.cancel"
                      class="shrink-0 whitespace-nowrap"
                      @click="baseItemId = null"
                    >
                      {{ t('memories.history.resetBase') }}
                    </UButton>
                  </div>

                  <UButton
                    v-if="
                      activeItem.snapshot &&
                      !isDeleted &&
                      activeItem.snapshot.version !== currentVersion
                    "
                    size="xs"
                    :icon="icons.restore"
                    class="shrink-0 whitespace-nowrap"
                    @click="((restoringItem = activeItem), (restoreError = null))"
                  >
                    {{ t('memories.history.restoreAction') }}
                  </UButton>
                </div>
              </div>

              <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                <template v-if="customBaseItem && activeItem.snapshot">
                  <span class="font-medium">{{ t('memories.history.crossVersionBadge') }}</span>
                  <span>·</span>
                  <span>
                    {{ t('memories.history.targetChangePrefix')
                    }}<WikiText
                      :text="historySummaryText(activeItem)"
                      :titles="linkedTitles"
                      compact
                      @open="openLinkedEntry"
                    />
                  </span>
                </template>
                <template v-else>
                  <span v-if="uiCopy.activeVersion" class="font-mono font-medium">
                    {{ uiCopy.activeVersion }}
                  </span>
                  <span v-else class="k-tag is-neutral">
                    <UIcon
                      v-if="activeItem.eventType === 'archive_note'"
                      :name="eventTypeIcons[activeItem.eventType]"
                      class="k-icon-12"
                      aria-hidden="true"
                    />
                    <span>{{ t('memories.history.archiveBadge') }}</span>
                  </span>
                  <span
                    v-if="activeItem.eventType !== 'archive_note'"
                    class="inline-flex items-center gap-1"
                  >
                    <UIcon
                      :name="eventTypeIcons[activeItem.eventType]"
                      class="k-icon-12"
                      aria-hidden="true"
                    />
                    <span>{{ historyEventTypeLabel(activeItem.eventType) }}</span>
                  </span>
                  <span>·</span>
                  <span>{{ formatHistoryActorLabel(activeItem.actor, activeItem.actorMeta) }}</span>
                  <span>·</span>
                  <time
                    :datetime="historyItemTimestamp(activeItem)"
                    :title="formatTime(historyItemTimestamp(activeItem))"
                  >
                    {{ formatTime(historyItemTimestamp(activeItem)) }}
                  </time>
                  <template v-if="uiCopy.occurredAt">
                    <span>·</span>
                    <span>{{ uiCopy.occurredAt }}</span>
                  </template>
                </template>
              </div>
            </header>

            <div v-if="inspector.after !== null" class="ws-toolbar">
              <div class="flex flex-wrap items-center gap-2">
                <SegmentedChoice
                  v-model="inspectTab"
                  :items="toolbarChoices.tabs"
                  :label="t('memories.history.inspectViewLabel')"
                  compact
                />
                <template v-if="inspectorCanShowDiff && inspector.hasContentDiff">
                  <SegmentedChoice
                    v-if="diffViewerRef?.canSplit"
                    v-model="diffLayout"
                    :items="toolbarChoices.layouts"
                    :label="t('memories.history.diffLayoutLabel')"
                    compact
                    class="split-toggle"
                  />
                  <SegmentedChoice
                    v-if="diffViewerRef?.canToggleContext"
                    v-model="diffContext"
                    :items="toolbarChoices.contexts"
                    :label="t('memories.history.diffContextLabel')"
                    compact
                  />
                  <UButton
                    v-if="diffContext === 'folded' && diffViewerRef?.manualExpanded"
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    :icon="icons.foldVertical"
                    @click="diffViewerRef?.resetExpansion()"
                  >
                    {{ t('memories.history.refoldContext') }}
                  </UButton>
                </template>
              </div>

              <div
                v-if="
                  inspectorCanShowDiff &&
                  inspector.hasContentDiff &&
                  (diffViewerRef?.hunkCount ?? 0) > 0
                "
                class="flex flex-wrap items-center gap-2"
              >
                <span class="toolbar-stat inline-flex items-center gap-1.5 text-xs tabular-nums">
                  <span class="font-semibold text-success">
                    +{{ diffViewerRef?.addedCount ?? 0 }}
                  </span>
                  <span class="font-semibold text-error">
                    −{{ diffViewerRef?.removedCount ?? 0 }}
                  </span>
                  <span class="text-muted">· {{ uiCopy.hunkProgress }}</span>
                </span>
                <template v-if="(diffViewerRef?.hunkCount ?? 0) > 1">
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :icon="icons.up"
                    @click="diffViewerRef?.jumpHunk(-1)"
                  >
                    {{ t('memories.history.prevHunk') }}
                  </UButton>
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :icon="icons.down"
                    @click="diffViewerRef?.jumpHunk(1)"
                  >
                    {{ t('memories.history.nextHunk') }}
                  </UButton>
                </template>
              </div>
            </div>

            <div class="ws-body">
              <div
                v-if="inspector.after === null && activeItem"
                class="k-callout flex flex-col gap-2 border border-accented border-l-[3px] border-l-rule px-4 py-3.5"
              >
                <div
                  class="inline-flex items-center gap-1.5 text-[13px] font-semibold text-highlighted"
                >
                  <UIcon :name="icons.history" class="k-icon-14" aria-hidden="true" />
                  <span>{{ t('memories.history.archiveCardTitle') }}</span>
                </div>
                <p>
                  <WikiText
                    :text="historySummaryText(activeItem)"
                    :titles="linkedTitles"
                    @open="openLinkedEntry"
                  />
                </p>
                <p class="text-xs text-muted">{{ t('memories.history.archiveCardDesc') }}</p>
              </div>

              <template v-else-if="inspectTab === 'diff' && inspector.after !== null">
                <div v-if="inspector.fieldChanges.length" class="k-card detail-card">
                  <button
                    v-if="collapseAttrCard"
                    type="button"
                    class="flex min-h-9 w-full cursor-pointer items-center justify-between gap-2 bg-muted px-3 py-1.5 text-left text-xs text-toned"
                    :aria-expanded="attrExpanded"
                    @click="attrExpanded = !attrExpanded"
                  >
                    <span class="inline-flex flex-none items-center gap-1.5 font-semibold">
                      <UIcon
                        :name="attrExpanded ? icons.chevronDown : icons.chevronRight"
                        class="k-icon-13 k-icon-muted"
                        aria-hidden="true"
                      />
                      <UIcon
                        :name="icons.sliders"
                        class="k-icon-13 k-icon-muted"
                        aria-hidden="true"
                      />
                      <span>{{ uiCopy.attrTitle }}</span>
                    </span>
                    <span class="k-truncate text-muted">{{ uiCopy.attrSummary }}</span>
                  </button>
                  <div
                    v-else
                    class="flex items-center gap-1.5 border-b border-default bg-muted px-3 py-1.5 text-xs font-semibold text-toned"
                  >
                    <UIcon
                      :name="icons.sliders"
                      class="k-icon-13 k-icon-muted"
                      aria-hidden="true"
                    />
                    <span>{{ uiCopy.attrTitle }}</span>
                  </div>
                  <table v-if="!collapseAttrCard || attrExpanded" class="attr-table">
                    <thead>
                      <tr>
                        <th class="attr-col-name">{{ t('memories.history.attrColField') }}</th>
                        <th>{{ t('memories.history.attrColBefore') }}</th>
                        <th>{{ t('memories.history.attrColAfter') }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="fc in inspector.fieldChanges" :key="fc.field">
                        <td class="attr-name">{{ fc.label }}</td>
                        <td>
                          <span class="attr-del">{{ fc.before }}</span>
                        </td>
                        <td>
                          <span class="attr-add">{{ fc.after }}</span>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <DiffViewer
                  v-if="inspector.hasContentDiff"
                  ref="diffViewerRef"
                  v-model:layout="diffLayout"
                  v-model:context-mode="diffContext"
                  :before="inspector.before"
                  :after="inspector.after"
                  :show-toolbar="false"
                  :context="3"
                  :expand-step="10"
                />
                <p v-else class="border border-default bg-muted px-3.5 py-3 text-[13px] text-muted">
                  {{ inspector.emptyNote }}
                </p>
              </template>

              <div v-else-if="inspectorSnapshot" class="k-card detail-card">
                <div class="k-card-head items-baseline text-sm font-normal">
                  <span class="font-medium">{{ inspectorSnapshot.title }}</span>
                  <span
                    class="inline-flex flex-none items-center gap-1.5 text-xs text-muted tabular-nums"
                  >
                    <span class="font-mono">
                      {{ t('memories.history.versionTag', { version: inspectorSnapshot.version }) }}
                    </span>
                    <span>·</span>
                    <span>{{ bootModeLabels[effectiveBootMode(inspectorSnapshot)] }}</span>
                    <span>·</span>
                    <span>{{ uiCopy.charCount }}</span>
                  </span>
                </div>
                <div
                  v-if="inspectorSnapshot.summary?.trim()"
                  class="k-callout mx-3.5 mt-3 px-3 py-2 text-[13px] leading-relaxed"
                >
                  <span class="mb-0.5 flex items-center gap-1.5 text-xs text-muted">
                    <UIcon :name="icons.summary" class="k-icon-13" aria-hidden="true" />
                    <span>{{ t('memories.history.summaryHeading') }}</span>
                  </span>
                  <p>
                    <WikiText
                      :text="inspectorSnapshot.summary"
                      :titles="linkedTitles"
                      @open="openLinkedEntry"
                    />
                  </p>
                </div>
                <div class="px-4.5 py-3.5">
                  <MemoryContent
                    width="full"
                    :content="
                      stripDuplicateLeadingHeading(
                        inspectorSnapshot.title,
                        inspectorSnapshot.content,
                      )
                    "
                    :wiki-links="snapshotWikiLinks"
                    @open="openLinkedEntry"
                  />
                </div>
              </div>
            </div>
          </template>
        </section>
      </div>
    </template>
  </UModal>

  <ConsequenceModal
    :open="restoringItem !== null"
    tone="primary"
    :title="t('memories.history.restoreConfirmTitle', { version: restoringVersion ?? '' })"
    :consequences="[
      t('memories.history.restoreConfirmOverwrite', { version: restoringVersion ?? '' }),
      t('memories.history.restoreConfirmNewVersion'),
    ]"
    :action="t('memories.history.restoreAction')"
    :action-icon="icons.restore"
    :busy="restoring"
    :error="restoreError"
    @confirm="confirmRestore"
    @close="restoringItem = null"
  />
</template>

<style scoped>
.history-workspace {
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: var(--ui-bg);
}
.ws-main {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--ui-bg);
}
.ws-commit-bar {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 18px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-bright);
}
.commit-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}
.commit-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 14rem;
}
.commit-title {
  font-size: 15px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
.commit-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 0 1 auto;
}
.compare-picker {
  display: inline-flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
}
.compare-select {
  width: clamp(10.5rem, 20cqi, 16rem);
  min-width: 10.5rem;
  max-width: 100%;
  flex: 0 1 auto;
}
.ws-toolbar {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 8px 18px;
  border-bottom: 1px solid var(--ui-rule);
  background: var(--ui-bg-muted);
}
.ws-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 18px 24px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.ws-body > * {
  flex-shrink: 0;
}
.detail-card {
  border-color: var(--ui-border-accented);
  background: var(--ui-bg-bright);
}
.attr-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  line-height: 1.55;
}
.attr-table th,
.attr-table td {
  padding: 6px 12px;
  border-bottom: 1px solid var(--ui-border-muted);
  text-align: left;
  vertical-align: top;
  overflow-wrap: anywhere;
}
.attr-table th {
  border-bottom-color: var(--ui-border);
  background: var(--ui-bg);
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.attr-table tr:last-child td {
  border-bottom: 0;
}
.attr-col-name,
.attr-name {
  width: 5.5rem;
  white-space: nowrap;
  color: var(--ui-text-muted);
}
.attr-del {
  padding: 1px 4px;
  background: var(--ui-diff-del-bg);
  color: var(--ui-error);
}
.attr-add {
  padding: 1px 4px;
  background: var(--ui-diff-add-bg);
  color: var(--ui-success);
  font-weight: 500;
}
.mobile-back {
  display: none;
}
@container (max-width: 739.98px) {
  .split-toggle {
    display: none;
  }
}
@media (max-width: 767.98px) {
  .history-workspace {
    grid-template-columns: minmax(0, 1fr);
  }
  .ws-main,
  .history-workspace.mobile-detail .ws-rail-pane {
    display: none;
  }
  .history-workspace.mobile-detail .ws-main {
    display: flex;
  }
  .mobile-back {
    display: inline-flex;
  }
  .ws-commit-bar {
    gap: 4px;
    padding: 8px 12px;
  }
  .commit-top {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }
  .commit-title-wrap {
    flex: none;
    flex-wrap: wrap;
  }
  .commit-title {
    font-size: 14px;
    line-height: 1.4;
  }
  .commit-actions {
    width: 100%;
  }
  .compare-picker {
    display: flex;
    flex-wrap: wrap;
    flex: 1 1 100%;
    width: 100%;
  }
  .compare-select {
    flex: 1 1 10rem;
    width: auto;
    min-width: 10rem;
  }
  .ws-toolbar {
    padding: 5px 12px;
    gap: 6px;
  }
  .ws-body {
    padding: 10px 12px 16px;
    gap: 10px;
  }
}
@media (pointer: coarse) {
  .ws-toolbar :deep(.segment) {
    min-height: 36px;
  }
}
</style>
