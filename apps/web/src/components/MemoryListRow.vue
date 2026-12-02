<script setup lang="ts">
import {
  effectiveBootMode,
  type EntryListItem,
  type EntryTab,
  type EpisodeState,
} from '@kioku/contracts'
import { computed } from 'vue'

import { useNow } from '../composables/useNow'
import { t } from '../i18n'
import { icons } from '../icons'
import { bootModeLabels, envDisplayName } from '../labels'
import { splitWikiLinks } from '../markdown'
import { runtimeName } from '../runtimes'
import { formatRelative, formatTime, isExpired } from '../time'
import WikiText from './ui/WikiText.vue'

const SINGLE_GLOBAL_FULL_WARN_CHARS = 1_200

const props = withDefaults(
  defineProps<{
    item: EntryListItem
    tab: EntryTab
    episodeState?: EpisodeState | null
    selectedId: string | null
    linkedTitles?: Readonly<Record<string, string>> | null
    now?: Date
    batchMode: boolean
    batchEligible: boolean
    batchSelected: boolean
    batchAtMax: boolean
  }>(),
  { episodeState: null, linkedTitles: null, now: undefined },
)

const emit = defineEmits<{
  rowClick: [item: EntryListItem]
  selectLink: [shortId: string]
}>()

interface RowTag {
  key: string
  label: string
  kind: 'proj' | 'scope' | 'topic'
}

const isGlobalEntry = computed(
  () =>
    !props.item.envs.length &&
    !props.item.realms.length &&
    !props.item.projects.length &&
    !props.item.runtimes.length,
)

const fallbackNow = useNow(
  30_000,
  computed(() => props.now === undefined),
)
const currentNow = computed(() => props.now ?? fallbackNow.value)

const entryBootChars = computed(() => (props.item.charCount ?? 0) + props.item.title.length)
const bootMode = computed(() => effectiveBootMode(props.item))
const batchIneligible = computed(() => props.batchMode && !props.batchEligible)
const expired = computed(() => isExpired(props.item.validTo, currentNow.value))
const relativeUpdatedAt = computed(() => formatRelative(props.item.updatedAt, currentNow.value))

const showEpisodeDreamState = computed(
  () =>
    props.item.kind === 'episode' &&
    !props.item.isPinned &&
    props.episodeState === null &&
    props.item.dreamChecked !== undefined,
)

const isOversizedGlobalPinned = computed(
  () =>
    props.tab === 'pinned' &&
    bootMode.value === 'full' &&
    isGlobalEntry.value &&
    entryBootChars.value > SINGLE_GLOBAL_FULL_WARN_CHARS,
)

const rowBootStatusLabel = computed(() => {
  const mode = bootMode.value
  if (props.tab !== 'pinned') return bootModeLabels[mode]
  if (mode === 'index') return t('memories.list.pinnedIndex')
  if (mode === 'full') {
    return t(
      isGlobalEntry.value ? 'memories.list.pinnedGlobalFull' : 'memories.list.pinnedScopedFull',
    )
  }
  return bootModeLabels[mode]
})

const rowSubtitle = computed<{ isChange: boolean; text: string } | null>(() => {
  const lastChange = props.item.lastChangeSummary?.trim()
  if (lastChange) return { isChange: true, text: lastChange }
  const fallback =
    props.item.snippet?.trim() || props.item.summary?.trim() || props.item.disclosure?.trim()
  return fallback ? { isChange: false, text: fallback } : null
})

const hasRowLeadingMeta = computed(() => props.item.isPinned || props.item.kind === 'episode')
const hasRowSub = computed(
  () => hasRowLeadingMeta.value || expired.value || rowSubtitle.value !== null,
)

function resolveWikiPlainText(text: string): string {
  const titles = props.linkedTitles
  return splitWikiLinks(text)
    .map((seg) => {
      if (!seg.link) return seg.text
      const { shortId, alias } = seg.link
      const resolved = titles && Object.hasOwn(titles, shortId) ? titles[shortId] : null
      return alias ?? resolved ?? shortId
    })
    .join('')
}

const subtitleTitle = computed(() => {
  const sub = rowSubtitle.value
  if (!sub) return undefined
  const resolved = resolveWikiPlainText(sub.text)
  return sub.isChange ? t('memories.list.lastChangeTitle', { summary: resolved }) : resolved
})

const rowTags = computed<RowTag[]>(() => {
  const tags: RowTag[] = []
  for (const p of props.item.projects) tags.push({ key: `p:${p}`, label: p, kind: 'proj' })
  for (const rt of props.item.runtimes) {
    tags.push({ key: `rt:${rt}`, label: runtimeName(rt), kind: 'scope' })
  }
  for (const e of props.item.envs) {
    tags.push({ key: `e:${e}`, label: envDisplayName(e), kind: 'scope' })
  }
  for (const r of props.item.realms) tags.push({ key: `r:${r}`, label: r, kind: 'scope' })
  if (tags.length > 0) return tags.slice(0, 3)
  return props.item.topics
    .slice(0, 2)
    .map((topic) => ({ key: `t:${topic}`, label: topic, kind: 'topic' as const }))
})

const rowTitle = computed(() =>
  batchIneligible.value
    ? t('memories.list.batchEpisodeDisabled')
    : t('memories.list.itemTitleWithId', { title: props.item.title, id: props.item.shortId }),
)

const rowAriaSelected = computed(() =>
  !props.batchMode
    ? props.item.shortId === props.selectedId
    : props.batchEligible
      ? props.batchSelected
      : undefined,
)

const charsTitle = computed(() =>
  t(
    isOversizedGlobalPinned.value
      ? 'memories.list.oversizedTitle'
      : 'memories.list.totalCharsTitle',
  ),
)

const rowCharsLabel = computed(() =>
  t('memories.list.charCount', { count: entryBootChars.value.toLocaleString() }),
)
</script>

<template>
  <div
    role="option"
    :tabindex="batchIneligible ? -1 : 0"
    class="entry-row"
    :class="{
      'is-selected': !batchMode && item.shortId === selectedId,
      'is-batch-selected': batchMode && batchEligible && batchSelected,
      'has-batch-check': batchMode && batchEligible,
      'is-batch-disabled': batchIneligible,
      'is-pinned': bootMode === 'full',
      'is-pinned-index': bootMode === 'index',
      'is-episode': item.kind === 'episode' && !item.isPinned,
    }"
    :data-short-id="item.shortId"
    :title="rowTitle"
    :aria-disabled="batchIneligible ? 'true' : undefined"
    :aria-selected="rowAriaSelected"
    :aria-current="!batchMode && item.shortId === selectedId ? 'true' : undefined"
    @click="emit('rowClick', item)"
    @keydown.enter.self="emit('rowClick', item)"
    @keydown.space.prevent.self="emit('rowClick', item)"
  >
    <span v-if="batchMode && batchEligible" class="batch-check" aria-hidden="true">
      <UCheckbox
        tabindex="-1"
        :model-value="batchSelected"
        :disabled="!batchSelected && batchAtMax"
      />
    </span>

    <span class="row-main">
      <span class="row-head">
        <span class="row-title">{{ item.title }}</span>
        <time
          class="row-time tabular-nums"
          :datetime="item.updatedAt"
          :title="formatTime(item.updatedAt)"
        >
          {{ relativeUpdatedAt }}
        </time>
      </span>

      <span v-if="hasRowSub" class="row-sub">
        <template v-if="item.isPinned">
          <span class="sub-status" :class="{ 'is-index': bootMode === 'index' }">
            <UIcon
              :name="bootMode === 'index' ? icons.bookmark : icons.pin"
              class="k-icon-11"
              aria-hidden="true"
            />
            <span>{{ rowBootStatusLabel }}</span>
          </span>
          <span
            v-if="tab === 'pinned'"
            class="sub-chars tabular-nums"
            :class="{ 'is-warn': isOversizedGlobalPinned }"
            :title="charsTitle"
          >
            {{ rowCharsLabel }}
          </span>
        </template>
        <template v-else-if="item.kind === 'episode'">
          <span class="sub-status is-episode">
            <UIcon :name="icons.messageSquare" class="k-icon-11" aria-hidden="true" />
            <span>{{
              t(batchIneligible ? 'memories.list.episodeIneligible' : 'memories.list.episodeTag')
            }}</span>
          </span>
          <template v-if="showEpisodeDreamState">
            <span class="sub-dot" aria-hidden="true">·</span>
            <span class="sub-status" :class="item.dreamChecked ? 'is-ok' : 'is-warn'">
              <UIcon
                :name="item.dreamChecked ? icons.checkCircle : icons.tasksIdle"
                class="k-icon-11"
                aria-hidden="true"
              />
              <span>{{
                t(
                  item.dreamChecked
                    ? 'memories.list.episodeChecked'
                    : 'memories.list.episodeUnchecked',
                )
              }}</span>
            </span>
          </template>
        </template>
        <template v-if="expired">
          <span v-if="hasRowLeadingMeta" class="sub-dot" aria-hidden="true">·</span>
          <span class="sub-status is-warn">
            <UIcon :name="icons.clock" class="k-icon-11" aria-hidden="true" />
            <span>{{ t('memories.list.expired') }}</span>
          </span>
        </template>
        <template v-if="rowSubtitle">
          <span v-if="hasRowLeadingMeta || expired" class="sub-dot" aria-hidden="true">·</span>
          <span class="row-disclosure" :title="subtitleTitle">
            <span v-if="rowSubtitle.isChange" class="sub-change-prefix">{{
              t('memories.list.lastChangePrefix')
            }}</span
            ><WikiText
              :text="rowSubtitle.text"
              :titles="linkedTitles"
              :interactive="!batchMode"
              compact
              @open="emit('selectLink', $event)"
            />
          </span>
        </template>
      </span>

      <span v-if="rowTags.length" class="row-tags">
        <span
          v-for="tag in rowTags"
          :key="tag.key"
          class="row-tag"
          :class="`is-${tag.kind}`"
          :title="
            tag.kind === 'topic'
              ? t('memories.list.topicTagTitle', { label: tag.label })
              : tag.label
          "
        >
          {{ tag.kind === 'topic' ? `#${tag.label}` : tag.label }}
        </span>
      </span>
    </span>
  </div>
</template>

<style scoped>
.entry-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  padding: 10px 12px 10px 14px;
  border-bottom: 1px solid var(--ui-border-muted);
  background: var(--ui-bg);
  text-align: left;
  cursor: pointer;
}
.entry-row:focus-visible {
  outline-offset: -2px;
}
.entry-row.is-pinned::before,
.entry-row.is-pinned-index::before,
.entry-row.is-episode::before,
.entry-row.is-batch-selected::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
}
.entry-row.is-pinned::before {
  background: var(--ui-rule);
}
.entry-row.is-pinned-index::before {
  background: repeating-linear-gradient(to bottom, var(--ui-rule) 0 4px, transparent 4px 7px);
}
.entry-row.is-episode::before {
  background: repeating-linear-gradient(to bottom, var(--ui-info) 0 5px, transparent 5px 9px);
}
.entry-row:hover {
  background: var(--ui-bg-muted);
}
.entry-row.is-batch-selected {
  background: var(--ui-bg-elevated);
  border-bottom-color: var(--ui-border);
}
.entry-row.is-batch-selected:hover {
  background: var(--ui-bg-accented);
}
.entry-row.is-batch-selected::before {
  width: 2px;
  background: var(--ui-rule);
}
.entry-row.is-batch-selected :is(.row-time, .sub-chars:not(.is-warn)) {
  color: var(--ui-text-muted);
}
.entry-row.is-batch-disabled,
.entry-row.is-batch-disabled:hover {
  background: var(--ui-bg-muted);
  opacity: 0.52;
  cursor: not-allowed;
}
.entry-row.is-selected,
.entry-row.is-selected:hover {
  background: var(--ui-selected);
  color: var(--ui-on-selected);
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
.entry-row.is-selected.is-pinned::before {
  background: var(--ui-on-selected);
}
.entry-row.is-selected.is-pinned-index::before {
  background: repeating-linear-gradient(
    to bottom,
    var(--ui-on-selected-muted) 0 4px,
    transparent 4px 7px
  );
}
.entry-row.is-selected.is-episode::before {
  background: repeating-linear-gradient(
    to bottom,
    var(--ui-on-selected-muted) 0 5px,
    transparent 5px 9px
  );
}
.batch-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-top: 2px;
  flex: none;
  pointer-events: none;
}
.row-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
  min-width: 0;
}
.row-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.row-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.45;
  color: var(--ui-text-highlighted);
}
.entry-row.is-selected .row-title {
  color: var(--ui-on-selected);
}
.row-time {
  flex: none;
  font-size: 12px;
  color: var(--ui-text-dimmed);
  white-space: nowrap;
}
.row-sub {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}
.sub-chars {
  flex: none;
  font-size: 12px;
  color: var(--ui-text-dimmed);
}
.sub-chars.is-warn {
  color: var(--ui-warning);
  font-weight: 500;
}
.entry-row.is-selected :is(.row-time, .row-sub, .sub-chars, .sub-dot) {
  color: var(--ui-on-selected-muted);
}
.entry-row.is-selected .sub-chars.is-warn {
  color: var(--ui-on-selected);
}
.sub-dot {
  flex: none;
  color: var(--ui-border-accented);
}
.sub-status {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.sub-status.is-index {
  color: var(--ui-text-toned);
}
.sub-status.is-episode {
  color: var(--ui-info);
}
.sub-status.is-ok {
  color: var(--ui-success);
}
.sub-status.is-warn {
  color: var(--ui-warning);
}
.entry-row.is-selected .sub-status,
.entry-row.is-selected .sub-status.is-index,
.entry-row.is-selected .sub-status.is-episode,
.entry-row.is-selected .sub-status.is-ok,
.entry-row.is-selected .sub-status.is-warn {
  color: var(--ui-on-selected);
}
.row-disclosure {
  flex: 1 1 auto;
  min-width: 0;
  overflow: clip;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row-disclosure :deep(.wiki-chip.is-compact) {
  font-size: 12px;
  line-height: 1.3;
  vertical-align: 0;
}
.sub-change-prefix {
  color: var(--ui-text-toned);
  font-weight: 500;
}
.entry-row.is-selected .sub-change-prefix {
  color: var(--ui-on-selected);
}
.row-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 2px;
}
.row-tag {
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 5px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
  font-size: 12px;
  line-height: 1.45;
  color: var(--ui-text-muted);
}
.row-tag.is-proj {
  font-family: var(--font-mono);
  color: var(--ui-text-toned);
}
.entry-row.is-selected .row-tag {
  border-color: color-mix(in srgb, var(--ui-on-selected) 35%, transparent);
  background: transparent;
  color: var(--ui-on-selected-muted);
}
@media (max-width: 767.98px), (pointer: coarse) {
  .batch-check {
    width: 36px;
    height: 36px;
    margin: -8px -4px -8px -8px;
  }
}
</style>
