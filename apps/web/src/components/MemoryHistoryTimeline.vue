<script setup lang="ts">
import type { EntryHistoryItem } from '@kioku/contracts'
import { computed, ref } from 'vue'

import {
  formatHistoryActorLabel,
  HISTORY_CHANGE_TYPE_META,
  HISTORY_SOURCE_OPTIONS,
  historyItemTimestamp,
  historyItemVersion,
  historySummaryText,
  type ComputedHistoryItemMeta,
  type HistoryChangeType,
  type HistoryChangeTypeFilter,
  type HistoryChangeTypeOption,
  type HistoryNatureFilter,
  type HistorySourceFilter,
} from '../historyTimeline'
import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import { eventTypeIcons } from '../labels'
import { formatRelative, formatTime } from '../time'
import ListFilterBar from './ui/ListFilterBar.vue'
import WikiText from './ui/WikiText.vue'

const props = defineProps<{
  items: readonly EntryHistoryItem[]
  totalCount: number
  versionCount: number
  archiveCount: number
  metaMap: ReadonlyMap<number, ComputedHistoryItemMeta>
  linkedTitles: Record<string, string> | null
  currentVersion: number
  isDeleted: boolean
  focusEventId: number | null
  activeItemId: number | null
  activePreviousItemId: number | null
  activeHasSnapshot: boolean
  customBaseItemId: number | null
  availableChangeTypes: readonly HistoryChangeTypeOption[]
}>()

const search = defineModel<string>('search', { required: true })
const nature = defineModel<HistoryNatureFilter>('nature', { required: true })
const source = defineModel<HistorySourceFilter>('source', { required: true })
const changeType = defineModel<HistoryChangeTypeFilter>('changeType', { required: true })

const emit = defineEmits<{
  select: [item: EntryHistoryItem]
  togglePinBase: [item: EntryHistoryItem]
  clearFilters: []
}>()

const filterOpen = ref(false)
const listRef = ref<HTMLElement | null>(null)

const popoverFilterCount = computed(
  () => (source.value !== 'all' ? 1 : 0) + (changeType.value !== 'all' ? 1 : 0),
)

const showPillsRow = computed(() => search.value.trim().length > 0 || popoverFilterCount.value > 0)

const SOURCE_LABEL_KEYS: Record<HistorySourceFilter, WebMessageKey> = {
  all: 'memories.history.all',
  self: 'memories.history.sourceSelf',
  agent: 'memories.history.sourceAgent',
  dream: 'memories.history.sourceOrganize',
}

const CHANGE_TYPE_LABEL_KEYS: Record<HistoryChangeType, WebMessageKey> = {
  content_update: 'memories.history.typeContentUpdate',
  meta_only: 'memories.history.typeMetaOnly',
  create: 'memories.history.typeCreate',
  restore: 'memories.history.typeRestore',
  lifecycle: 'memories.history.typeLifecycle',
  archive: 'memories.history.typeArchive',
}

const sourceOptions = computed(() =>
  HISTORY_SOURCE_OPTIONS.map((opt) => ({ ...opt, label: t(SOURCE_LABEL_KEYS[opt.value]) })),
)
const changeTypeLabel = (kind: HistoryChangeType) => t(CHANGE_TYPE_LABEL_KEYS[kind])

const activeSourceMeta = computed(() =>
  source.value === 'all'
    ? null
    : (sourceOptions.value.find((opt) => opt.value === source.value) ?? null),
)

const activeChangeTypeMeta = computed(() =>
  changeType.value === 'all'
    ? null
    : {
        icon: HISTORY_CHANGE_TYPE_META[changeType.value].icon,
        label: changeTypeLabel(changeType.value),
      },
)

function selectNature(next: HistoryNatureFilter) {
  nature.value = next
  if (next === 'version' && changeType.value === 'archive') {
    changeType.value = 'all'
  } else if (next === 'archive' && changeType.value !== 'all' && changeType.value !== 'archive') {
    changeType.value = 'all'
  }
}

function selectSource(next: HistorySourceFilter) {
  source.value = next !== 'all' && source.value === next ? 'all' : next
}

function selectChangeType(next: 'all' | HistoryChangeType) {
  if (next === 'all' || changeType.value === next) {
    changeType.value = 'all'
    return
  }
  changeType.value = next
  if (next === 'archive' && nature.value === 'version') {
    nature.value = 'all'
  } else if (next !== 'archive' && nature.value === 'archive') {
    nature.value = 'all'
  }
}

function clearPopoverFilters() {
  source.value = 'all'
  changeType.value = 'all'
}

function canPinBase(item: EntryHistoryItem): boolean {
  return Boolean(
    item.snapshot &&
    props.activeHasSnapshot &&
    item.id !== props.activeItemId &&
    item.id !== props.activePreviousItemId,
  )
}

function scrollToEvent(eventId: number) {
  const rowEl = listRef.value?.querySelector<HTMLElement>(`[data-history-id="${eventId}"]`)
  rowEl?.scrollIntoView({ block: 'nearest' })
}

defineExpose({ scrollToEvent })
</script>

<template>
  <aside class="ws-rail" :aria-label="t('memories.history.timelineAria')">
    <ListFilterBar
      v-model="search"
      :placeholder="t('memories.history.filterPlaceholder')"
      :input-aria-label="t('memories.history.filterAria')"
      :bar-aria-label="t('memories.history.filterAria')"
      :show-pills="showPillsRow"
      @clear="emit('clearFilters')"
    >
      <template #actions>
        <UPopover v-model:open="filterOpen" :content="{ align: 'end', sideOffset: 6 }">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            :icon="icons.filter"
            :aria-expanded="filterOpen"
            class="lfb-action-btn shrink-0"
          >
            <span>{{ t('memories.history.filterButton') }}</span>
            <span v-if="popoverFilterCount > 0" class="k-filter-badge">
              {{ popoverFilterCount }}
            </span>
          </UButton>

          <template #content>
            <div class="k-popover tl-filter-popover">
              <div class="k-popover-head">
                <span class="k-popover-title">
                  <UIcon :name="icons.filter" class="k-icon-14 k-icon-muted" aria-hidden="true" />
                  <span>{{ t('memories.history.filterTitle') }}</span>
                </span>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :icon="icons.filterX"
                  :disabled="popoverFilterCount === 0"
                  @click="clearPopoverFilters"
                >
                  {{ t('common.clearFilters') }}
                </UButton>
              </div>

              <div class="k-popover-body">
                <div class="k-facet-group">
                  <span class="k-facet-label">
                    <UIcon :name="icons.account" class="k-icon-13" aria-hidden="true" />
                    <span>{{ t('memories.history.filterSource') }}</span>
                  </span>
                  <div class="k-facet-chips">
                    <button
                      v-for="opt in sourceOptions"
                      :key="opt.value"
                      type="button"
                      class="k-chip"
                      :class="{ 'is-active': source === opt.value }"
                      @click="selectSource(opt.value)"
                    >
                      <UIcon :name="opt.icon" class="k-icon-12" aria-hidden="true" />
                      <span>{{ opt.label }}</span>
                    </button>
                  </div>
                </div>

                <div v-if="availableChangeTypes.length > 0" class="k-facet-group">
                  <span class="k-facet-label">
                    <UIcon :name="icons.sliders" class="k-icon-13" aria-hidden="true" />
                    <span>{{ t('memories.history.filterType') }}</span>
                  </span>
                  <div class="k-facet-chips">
                    <button
                      type="button"
                      class="k-chip"
                      :class="{ 'is-active': changeType === 'all' }"
                      @click="selectChangeType('all')"
                    >
                      <span>{{ t('memories.history.all') }}</span>
                    </button>
                    <button
                      v-for="opt in availableChangeTypes"
                      :key="opt.value"
                      type="button"
                      class="k-chip"
                      :class="{ 'is-active': changeType === opt.value }"
                      @click="selectChangeType(opt.value)"
                    >
                      <UIcon :name="opt.icon" class="k-icon-12" aria-hidden="true" />
                      <span>{{ changeTypeLabel(opt.value) }}</span>
                      <span class="k-count">{{ opt.count }}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </template>
        </UPopover>
      </template>

      <template #meta>
        <div
          v-if="archiveCount > 0"
          class="k-micro-tabs"
          role="tablist"
          :aria-label="t('memories.history.natureAria')"
        >
          <button
            type="button"
            role="tab"
            class="k-micro-tab"
            :class="{ 'is-active': nature === 'all' }"
            :aria-selected="nature === 'all'"
            @click="selectNature('all')"
          >
            <span>{{ t('memories.history.all') }}</span>
            <span class="k-count">{{ totalCount }}</span>
          </button>
          <button
            type="button"
            role="tab"
            class="k-micro-tab"
            :class="{ 'is-active': nature === 'version' }"
            :aria-selected="nature === 'version'"
            @click="selectNature('version')"
          >
            <span>{{ t('memories.history.natureVersion') }}</span>
            <span class="k-count">{{ versionCount }}</span>
          </button>
          <button
            type="button"
            role="tab"
            class="k-micro-tab"
            :class="{ 'is-active': nature === 'archive' }"
            :aria-selected="nature === 'archive'"
            @click="selectNature('archive')"
          >
            <span>{{ t('memories.history.natureArchive') }}</span>
            <span class="k-count">{{ archiveCount }}</span>
          </button>
        </div>
        <span v-else class="k-truncate tabular-nums">
          {{ t('memories.history.totalRecords', { count: totalCount }) }}
        </span>
      </template>

      <template #pills>
        <span v-if="activeSourceMeta" class="k-filter-pill">
          <UIcon :name="activeSourceMeta.icon" class="k-icon-12 k-icon-muted" aria-hidden="true" />
          <span class="k-truncate k-filter-pill-text">
            {{ t('memories.history.pillSource', { label: activeSourceMeta.label }) }}
          </span>
          <button
            type="button"
            class="k-filter-pill-remove"
            :aria-label="
              t('memories.history.removeSourceFilter', { label: activeSourceMeta.label })
            "
            @click="source = 'all'"
          >
            <UIcon :name="icons.cancel" class="k-icon-12" aria-hidden="true" />
          </button>
        </span>

        <span v-if="activeChangeTypeMeta" class="k-filter-pill">
          <UIcon
            :name="activeChangeTypeMeta.icon"
            class="k-icon-12 k-icon-muted"
            aria-hidden="true"
          />
          <span class="k-truncate k-filter-pill-text">
            {{ t('memories.history.pillType', { label: activeChangeTypeMeta.label }) }}
          </span>
          <button
            type="button"
            class="k-filter-pill-remove"
            :aria-label="
              t('memories.history.removeTypeFilter', { label: activeChangeTypeMeta.label })
            "
            @click="changeType = 'all'"
          >
            <UIcon :name="icons.cancel" class="k-icon-12" aria-hidden="true" />
          </button>
        </span>

        <div class="ml-auto inline-flex flex-none items-center gap-1">
          <span class="text-xs whitespace-nowrap text-muted tabular-nums">
            {{ t('memories.history.matchCount', { matched: items.length, total: totalCount }) }}
          </span>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            :icon="icons.filterX"
            class="shrink-0 whitespace-nowrap"
            @click="emit('clearFilters')"
          >
            {{ t('common.clearFilters') }}
          </UButton>
        </div>
      </template>
    </ListFilterBar>

    <div v-if="!items.length" class="flex flex-col items-center gap-2 px-3.5 py-6">
      <p class="text-xs text-muted">{{ t('memories.history.emptyFiltered') }}</p>
      <UButton
        size="xs"
        color="neutral"
        variant="outline"
        :icon="icons.filterX"
        @click="emit('clearFilters')"
      >
        {{ t('common.clearFilters') }}
      </UButton>
    </div>

    <ol v-else ref="listRef" class="timeline-list">
      <li
        v-for="item in items"
        :key="item.id"
        :data-history-id="item.id"
        class="timeline-item"
        :class="{
          active: activeItemId === item.id,
          'is-base': customBaseItemId === item.id,
          'is-archive': item.eventType === 'archive_note',
          'is-focused': focusEventId === item.id,
        }"
      >
        <button type="button" class="timeline-select k-touch-44" @click="emit('select', item)">
          <div class="tl-top">
            <span class="tl-badges">
              <UIcon
                :name="eventTypeIcons[item.eventType]"
                class="k-icon-12 k-icon-muted tl-event-icon"
                aria-hidden="true"
              />
              <span v-if="historyItemVersion(item) !== null" class="tl-ver font-mono">
                {{ t('memories.history.versionTag', { version: historyItemVersion(item)! }) }}
              </span>
              <span v-else class="k-tag is-neutral tl-archive-tag">
                {{ t('memories.history.archiveBadge') }}
              </span>
              <span
                v-if="historyItemVersion(item) === currentVersion && !isDeleted"
                class="k-tag tl-curr"
              >
                {{ t('memories.history.currentTag') }}
              </span>
              <span v-if="customBaseItemId === item.id" class="k-tag is-info">
                {{ t('memories.history.baseTag') }}
              </span>
            </span>
            <span class="tl-top-tail">
              <time
                class="tl-time"
                :datetime="historyItemTimestamp(item)"
                :title="formatTime(historyItemTimestamp(item))"
              >
                {{ formatRelative(historyItemTimestamp(item)) }}
              </time>
              <UIcon
                :name="icons.chevronRight"
                class="k-icon-14 k-icon-muted tl-mobile-chevron"
                aria-hidden="true"
              />
            </span>
          </div>

          <p class="tl-summary">
            <WikiText
              :text="historySummaryText(item)"
              :titles="linkedTitles"
              :interactive="false"
              compact
            />
          </p>
        </button>

        <div class="tl-footer-bar" @click="emit('select', item)">
          <span
            class="k-truncate tl-actor"
            :title="formatHistoryActorLabel(item.actor, item.actorMeta)"
          >
            {{ formatHistoryActorLabel(item.actor, item.actorMeta) }}
          </span>

          <div
            class="tl-foot-tail"
            :class="{ 'has-pin': canPinBase(item), 'is-pinned': customBaseItemId === item.id }"
          >
            <span v-if="metaMap.get(item.id)?.hasContentDiff" class="tl-diff-stat tabular-nums">
              <span v-if="metaMap.get(item.id)!.diff.addedCount" class="stat-add">
                +{{ metaMap.get(item.id)!.diff.addedCount }}
              </span>
              <span v-if="metaMap.get(item.id)!.diff.removedCount" class="stat-del">
                −{{ metaMap.get(item.id)!.diff.removedCount }}
              </span>
            </span>
            <span v-else-if="metaMap.get(item.id)?.fieldChanges.length" class="tl-meta-only">
              {{
                t('memories.history.metaFieldsCount', {
                  count: metaMap.get(item.id)!.fieldChanges.length,
                })
              }}
            </span>

            <button
              v-if="canPinBase(item)"
              type="button"
              class="tl-pin-base"
              :class="{ 'is-pinned': customBaseItemId === item.id }"
              :aria-label="
                customBaseItemId === item.id
                  ? t('memories.history.unpinBaseAria', { version: item.snapshot!.version })
                  : t('memories.history.pinBaseAria', { version: item.snapshot!.version })
              "
              @click.stop="emit('togglePinBase', item)"
            >
              <UIcon
                :name="customBaseItemId === item.id ? icons.cancel : icons.compare"
                class="k-icon-11"
                aria-hidden="true"
              />
              <span>
                {{
                  customBaseItemId === item.id
                    ? t('memories.history.unpinBase')
                    : t('memories.history.pinBase')
                }}
              </span>
            </button>
          </div>
        </div>
      </li>
    </ol>
  </aside>
</template>

<style scoped>
.ws-rail {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  border-right: 1px solid var(--ui-rule);
  background: var(--ui-bg-muted);
}
.tl-filter-popover {
  width: min(21rem, calc(100vw - 1.5rem));
}
.timeline-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.timeline-item {
  position: relative;
  border-bottom: 1px solid var(--ui-border);
  border-left: 3px solid transparent;
}
.timeline-item:not(.active):hover {
  background: var(--ui-bg-elevated);
}
.timeline-item.is-archive {
  border-left-color: var(--ui-border-accented);
}
.timeline-item.is-focused {
  border-left-color: var(--ui-warning);
}
.timeline-item.is-base {
  border-left-color: var(--ui-info);
  background: color-mix(in srgb, var(--ui-info) 6%, var(--ui-bg-muted));
}
.timeline-item.active {
  background: var(--ui-selected);
  color: var(--ui-on-selected);
  border-left-color: var(--ui-on-selected);
  border-bottom-color: var(--ui-selected);
  --wiki-chip-bg: transparent;
  --wiki-chip-fg: var(--ui-on-selected);
  --wiki-chip-border: var(--ui-on-selected-muted);
  --wiki-chip-icon: var(--ui-on-selected-muted);
  --wiki-chip-hover-border: var(--ui-on-selected);
  --wiki-chip-hover-bg: transparent;
  --wiki-chip-hover-icon: var(--ui-on-selected);
  --wiki-chip-missing-fg: var(--ui-on-selected-muted);
}
.timeline-select {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  padding: 10px 12px 4px;
  text-align: left;
  cursor: pointer;
}
.tl-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
}
.tl-badges {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.tl-ver {
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.tl-curr {
  border-color: var(--ui-rule);
  background: transparent;
  color: var(--ui-text-highlighted);
}
.tl-top-tail {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.tl-time {
  flex: none;
  font-size: 12px;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.tl-mobile-chevron {
  display: none;
}
.tl-summary {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 13px;
  line-height: 1.55;
  color: var(--ui-text-highlighted);
}
.tl-footer-bar {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 12px 9px;
  font-size: 12px;
  color: var(--ui-text-muted);
  cursor: pointer;
}
.tl-actor {
  flex: 1 1 0;
  min-width: 0;
}
.tl-foot-tail {
  position: relative;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  min-height: 20px;
}
.tl-diff-stat {
  display: inline-flex;
  gap: 4px;
  flex: none;
  font-size: 12px;
}
.tl-meta-only {
  flex: none;
  font-size: 12px;
  color: var(--ui-text-dimmed);
}
.stat-add {
  color: var(--ui-success);
  font-weight: 600;
}
.stat-del {
  color: var(--ui-error);
  font-weight: 600;
}
.timeline-item.active .tl-ver,
.timeline-item.active .tl-summary,
.timeline-item.active .tl-curr,
.timeline-item.active .stat-add,
.timeline-item.active .stat-del {
  color: var(--ui-on-selected);
}
.timeline-item.active .tl-curr {
  border-color: var(--ui-on-selected);
}
.timeline-item.active .tl-event-icon,
.timeline-item.active .tl-time,
.timeline-item.active .tl-footer-bar,
.timeline-item.active .tl-meta-only,
.timeline-item.active .tl-archive-tag {
  color: var(--ui-on-selected-muted);
}
.timeline-item.active .tl-archive-tag {
  border-color: color-mix(in srgb, var(--ui-on-selected) 40%, transparent);
}
.tl-pin-base {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-bright);
  font-size: 12px;
  line-height: 1.45;
  color: var(--ui-text-toned);
  white-space: nowrap;
  cursor: pointer;
}
.tl-pin-base:hover {
  border-color: var(--ui-rule);
  color: var(--ui-text-highlighted);
}
.tl-pin-base.is-pinned {
  border-color: var(--ui-info);
  color: var(--ui-info);
}
@media (hover: hover) and (pointer: fine) {
  .tl-pin-base {
    position: absolute;
    right: 0;
    top: 50%;
    transform: translateY(-50%);
    z-index: 1;
    background: var(--ui-bg-elevated);
    opacity: 0;
    pointer-events: none;
    transition: opacity 120ms ease;
  }
  .tl-foot-tail.is-pinned .tl-diff-stat,
  .tl-foot-tail.is-pinned .tl-meta-only {
    display: none;
  }
  .tl-pin-base.is-pinned {
    position: static;
    transform: none;
    background: color-mix(in srgb, var(--ui-info) 6%, var(--ui-bg-muted));
    opacity: 1;
    pointer-events: auto;
  }
  .timeline-item:hover .tl-foot-tail.has-pin .tl-diff-stat,
  .timeline-item:hover .tl-foot-tail.has-pin .tl-meta-only,
  .timeline-item:focus-within .tl-foot-tail.has-pin .tl-diff-stat,
  .timeline-item:focus-within .tl-foot-tail.has-pin .tl-meta-only {
    opacity: 0;
  }
  .timeline-item:hover .tl-pin-base,
  .timeline-item:focus-within .tl-pin-base {
    opacity: 1;
    pointer-events: auto;
  }
}
@media (hover: none), (pointer: coarse) {
  .tl-pin-base:not(.is-pinned) {
    display: none;
  }
  .tl-foot-tail.is-pinned .tl-diff-stat,
  .tl-foot-tail.is-pinned .tl-meta-only {
    display: none;
  }
}
@media (max-width: 767.98px) {
  .tl-mobile-chevron {
    display: inline-block;
  }
}
@media (pointer: coarse) {
  .tl-pin-base.is-pinned {
    min-height: 36px;
    padding: 4px 10px;
  }
}
</style>
