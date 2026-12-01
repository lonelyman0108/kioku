<script setup lang="ts">
import {
  effectiveBootMode,
  type EntryFacetsSummary,
  type EntryListItem,
  type EntryTab,
  type EntryTabCounts,
  type PinnedGroup,
  type ProjectScope,
} from '@kioku/contracts'
import { computed, nextTick, ref, watch } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'
import { bootModeLabels, entryTabIcons, entryTabLabels, envDisplayName } from '../labels'
import { splitWikiLinks } from '../markdown'
import type { ReadState } from '../query'
import { runtimeName } from '../runtimes'
import { formatRelative, formatTime, isExpired } from '../time'
import MemoryFilterPopover from './MemoryFilterPopover.vue'
import RuntimeIcon from './RuntimeIcon.vue'
import EmptyState from './ui/EmptyState.vue'
import ListFilterBar from './ui/ListFilterBar.vue'
import ReadFailureNote from './ui/ReadFailureNote.vue'
import WikiText from './ui/WikiText.vue'

const GLOBAL_FULL_CHAR_CAP = 3_500
const SINGLE_GLOBAL_FULL_WARN_CHARS = 1_200

const props = withDefaults(
  defineProps<{
    tab: EntryTab
    pinnedGroup?: PinnedGroup | null
    search: string
    env: string | null
    realm: string | null
    project: string | null
    runtime: string | null
    topic: string | null
    projectScope: ProjectScope | null
    selectedId: string | null
    items: readonly EntryListItem[]
    linkedTitles?: Readonly<Record<string, string>> | null
    facets: EntryFacetsSummary | null
    counts: EntryTabCounts | null
    query: ReadState & {
      isError: { readonly value: boolean }
      isPending: { readonly value: boolean }
    }
    hasNextPage: boolean
    fetchingNextPage: boolean
    hasChatModel?: boolean
    batchBusy?: boolean
  }>(),
  { hasChatModel: false, batchBusy: false, pinnedGroup: null, linkedTitles: null },
)

const emit = defineEmits<{
  'update:pinnedGroup': [value: PinnedGroup | null]
  'update:search': [value: string]
  'update:env': [value: string | null]
  'update:realm': [value: string | null]
  'update:project': [value: string | null]
  'update:runtime': [value: string | null]
  'update:topic': [value: string | null]
  'update:projectScope': [value: ProjectScope | null]
  select: [shortId: string]
  capture: []
  create: []
  openRail: []
  loadMore: []
  clearFilters: []
  resetFilters: []
  batchOrganize: [mode: 'tidy' | 'cross_memory', shortIds: string[]]
}>()

const filterOpen = ref(false)
const listScrollRef = ref<HTMLElement | null>(null)
const batchMode = ref(false)
const selectedBatchIds = ref<string[]>([])
const BATCH_MAX = 20

const canUseBatch = computed(
  () => props.hasChatModel && props.tab !== 'episodes' && props.tab !== 'trash',
)

const isBatchIneligible = (item: EntryListItem) => batchMode.value && item.kind !== 'entry'
const toggleBatchMode = () => ((batchMode.value = !batchMode.value), (selectedBatchIds.value = []))
const exitBatchMode = () => ((batchMode.value = false), (selectedBatchIds.value = []))
watch(canUseBatch, (allowed) => {
  if (!allowed) exitBatchMode()
})

function toggleBatchItem(item: EntryListItem) {
  if (item.kind !== 'entry') return
  const sid = item.shortId
  if (selectedBatchIds.value.includes(sid)) {
    selectedBatchIds.value = selectedBatchIds.value.filter((id) => id !== sid)
    return
  }
  if (selectedBatchIds.value.length < BATCH_MAX) {
    selectedBatchIds.value = [...selectedBatchIds.value, sid]
  }
}

function onRowClick(item: EntryListItem) {
  if (!batchMode.value) return emit('select', item.shortId)
  if (item.kind === 'entry') toggleBatchItem(item)
}

function submitBatch(mode: 'tidy' | 'cross_memory') {
  if (selectedBatchIds.value.length >= 2 && !props.batchBusy) {
    emit('batchOrganize', mode, [...selectedBatchIds.value])
  }
}

interface ActiveFilterPill {
  key: 'projectScope' | 'topic' | 'project' | 'runtime' | 'env' | 'realm'
  label: string
  icon: string
}

const activeFilters = computed<ActiveFilterPill[]>(() => {
  const pills: ActiveFilterPill[] = []
  const add = (key: ActiveFilterPill['key'], label: string, icon: string) =>
    pills.push({ key, label, icon })
  if (props.projectScope) {
    const k =
      props.projectScope === 'unassigned'
        ? 'memories.list.pillScopeUnassigned'
        : 'memories.list.pillScopeAssigned'
    add('projectScope', t(k), icons.projectScope)
  }
  if (props.topic) add('topic', t('memories.list.pillTopic', { value: props.topic }), icons.topic)
  if (props.project)
    add('project', t('memories.list.pillProject', { value: props.project }), icons.project)
  if (props.runtime)
    add('runtime', t('memories.list.pillRuntime', { value: runtimeName(props.runtime) }), '')
  if (props.env)
    add('env', t('memories.list.pillEnv', { value: envDisplayName(props.env) }), icons.env)
  if (props.realm) add('realm', t('memories.list.pillRealm', { value: props.realm }), icons.realm)
  return pills
})

const hasFilters = computed(() => activeFilters.value.length > 0)

function removeFilter(key: ActiveFilterPill['key']) {
  if (key === 'projectScope') emit('update:projectScope', null)
  else if (key === 'topic') emit('update:topic', null)
  else if (key === 'project') emit('update:project', null)
  else if (key === 'runtime') emit('update:runtime', null)
  else if (key === 'env') emit('update:env', null)
  else emit('update:realm', null)
}

interface RowTag {
  key: string
  label: string
  kind: 'proj' | 'scope' | 'topic'
}

function rowTags(item: EntryListItem): RowTag[] {
  const tags: RowTag[] = []
  for (const p of item.projects) tags.push({ key: `p:${p}`, label: p, kind: 'proj' })
  for (const rt of item.runtimes)
    tags.push({ key: `rt:${rt}`, label: runtimeName(rt), kind: 'scope' })
  for (const e of item.envs) tags.push({ key: `e:${e}`, label: envDisplayName(e), kind: 'scope' })
  for (const r of item.realms) tags.push({ key: `r:${r}`, label: r, kind: 'scope' })
  if (tags.length > 0) return tags.slice(0, 3)
  return item.topics.slice(0, 2).map((t) => ({ key: `t:${t}`, label: t, kind: 'topic' as const }))
}

const isGlobalEntry = (item: EntryListItem) =>
  !item.envs.length && !item.realms.length && !item.projects.length && !item.runtimes.length

const entryBootChars = (item: EntryListItem) => (item.charCount ?? 0) + item.title.length

const displayItems = computed<readonly EntryListItem[]>(() => {
  if (props.tab === 'pinned' && props.pinnedGroup === 'global_full' && !props.search.trim()) {
    return [...props.items].sort((a, b) => entryBootChars(b) - entryBootChars(a))
  }
  return props.items
})

const batchEligibleCount = computed(
  () => displayItems.value.filter((item) => item.kind === 'entry').length,
)

function rowBootStatusLabel(item: EntryListItem): string {
  const mode = effectiveBootMode(item)
  if (props.tab !== 'pinned') return bootModeLabels[mode]
  if (mode === 'index') return t('memories.list.pinnedIndex')
  if (mode === 'full')
    return t(
      isGlobalEntry(item) ? 'memories.list.pinnedGlobalFull' : 'memories.list.pinnedScopedFull',
    )
  return bootModeLabels[mode]
}

function isOversizedGlobalPinned(item: EntryListItem): boolean {
  return (
    props.tab === 'pinned' &&
    effectiveBootMode(item) === 'full' &&
    isGlobalEntry(item) &&
    entryBootChars(item) > SINGLE_GLOBAL_FULL_WARN_CHARS
  )
}

function rowSubtitle(item: EntryListItem): { isChange: boolean; text: string } | null {
  const lastChange = item.lastChangeSummary?.trim()
  if (lastChange) return { isChange: true, text: lastChange }
  const fallback = item.snippet?.trim() || item.summary?.trim() || item.disclosure?.trim()
  if (fallback) return { isChange: false, text: fallback }
  return null
}

const hasRowLeadingMeta = (item: EntryListItem) => item.isPinned || item.kind === 'episode'
const hasRowSub = (item: EntryListItem) =>
  hasRowLeadingMeta(item) || isExpired(item.validTo) || rowSubtitle(item) !== null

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

function subtitleTitle(item: EntryListItem): string | undefined {
  const sub = rowSubtitle(item)
  if (!sub) return undefined
  const resolved = resolveWikiPlainText(sub.text)
  return sub.isChange ? t('memories.list.lastChangeTitle', { summary: resolved }) : resolved
}

const pinnedWatermark = computed(() => {
  if (props.tab !== 'pinned' || !props.counts) return null
  const globalCount = props.counts.globalFullPinnedCount ?? 0
  const globalChars = props.counts.globalFullPinnedChars ?? 0
  const overChars = Math.max(0, globalChars - GLOBAL_FULL_CHAR_CAP)
  return {
    globalCount,
    globalOverCap: globalChars > GLOBAL_FULL_CHAR_CAP,
    title: t('memories.list.overcapTitle', {
      cap: GLOBAL_FULL_CHAR_CAP.toLocaleString(),
      chars: globalChars.toLocaleString(),
    }),
    banner: t('memories.list.overcapBanner', { over: overChars.toLocaleString() }),
  }
})

const pinnedGroupText = (group: PinnedGroup) =>
  t(
    group === 'global_full'
      ? 'memories.list.pinnedGlobalFull'
      : group === 'scoped_full'
        ? 'memories.list.pinnedScopedFull'
        : 'memories.list.pinnedIndex',
  )

const viewContextLabel = computed(() => {
  const suffix = props.hasNextPage ? '+' : ''
  if (props.tab === 'pinned' && props.pinnedGroup) {
    return t('memories.list.contextCount', {
      label: pinnedGroupText(props.pinnedGroup),
      count: `${props.items.length}${suffix}`,
    })
  }
  const label = entryTabLabels[props.tab]
  const total = props.counts?.[props.tab]
  if (!props.search.trim() && !hasFilters.value && total !== undefined) {
    return t('memories.list.contextCount', { label, count: total })
  }
  return t('memories.list.contextMatched', { label, count: `${props.items.length}${suffix}` })
})

const emptyState = computed(() => {
  if (props.search.trim() || hasFilters.value) {
    return {
      title: t('memories.list.emptyMatchedTitle'),
      desc: t('memories.list.emptyMatchedDesc'),
    }
  }
  if (props.tab === 'pinned' && props.pinnedGroup) {
    return {
      title: t('memories.list.emptyPinnedGroupTitle'),
      desc: t('memories.list.emptyPinnedGroupDesc'),
    }
  }
  const key =
    props.tab === 'trash'
      ? 'memories.list.emptyTrashTitle'
      : props.tab === 'episodes'
        ? 'memories.list.emptyEpisodesTitle'
        : props.tab === 'pinned'
          ? 'memories.list.emptyPinnedTitle'
          : props.tab === 'regular'
            ? 'memories.list.emptyRegularTitle'
            : 'memories.list.emptyAllTitle'
  return { title: t(key), desc: props.tab === 'all' ? t('memories.list.emptyAllDesc') : null }
})

const rowTitle = (item: EntryListItem) =>
  isBatchIneligible(item)
    ? t('memories.list.batchEpisodeDisabled')
    : t('memories.list.itemTitleWithId', { title: item.title, id: item.shortId })

const rowAriaSelected = (item: EntryListItem) =>
  !batchMode.value
    ? item.shortId === props.selectedId
    : item.kind === 'entry'
      ? selectedBatchIds.value.includes(item.shortId)
      : undefined

const charsTitle = (item: EntryListItem) =>
  t(
    isOversizedGlobalPinned(item)
      ? 'memories.list.oversizedTitle'
      : 'memories.list.totalCharsTitle',
  )

const rowCharsLabel = (item: EntryListItem) =>
  t('memories.list.charCount', { count: entryBootChars(item).toLocaleString() })

watch(
  () => props.selectedId,
  async (sid) => {
    if (!sid) return
    await nextTick()
    const rows = listScrollRef.value?.querySelectorAll<HTMLElement>('.entry-row[data-short-id]')
    for (const row of rows ?? []) {
      if (row.dataset.shortId === sid) return row.scrollIntoView({ block: 'nearest' })
    }
  },
)

defineExpose({ filterOpen, exitBatchMode, displayItems })
</script>

<template>
  <section class="list-pane" :aria-label="t('memories.list.ariaLabel')">
    <ListFilterBar
      :model-value="search"
      input-id="memories-search"
      :placeholder="t('memories.list.searchPlaceholder')"
      :input-aria-label="t('memories.list.searchAria')"
      :bar-aria-label="t('memories.list.barAria')"
      rail-toggle
      :show-clear="hasFilters || Boolean(search.trim()) || pinnedGroup !== null"
      :show-pills="activeFilters.length > 0"
      @update:model-value="(v) => emit('update:search', v)"
      @open-rail="emit('openRail')"
      @clear="emit('resetFilters')"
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
            <span>{{ t('memories.list.filterBtn') }}</span>
            <span v-if="activeFilters.length" class="k-filter-badge">{{
              activeFilters.length
            }}</span>
          </UButton>

          <template #content>
            <MemoryFilterPopover
              :open="filterOpen"
              :project-scope="projectScope"
              :topic="topic"
              :project="project"
              :runtime="runtime"
              :env="env"
              :realm="realm"
              :topics="facets?.topics ?? []"
              :projects="facets?.projects ?? []"
              :runtimes="facets?.runtimes ?? []"
              :envs="facets?.envs ?? []"
              :realms="facets?.realms ?? []"
              :has-filters="hasFilters"
              @update:project-scope="(v) => emit('update:projectScope', v)"
              @update:topic="(v) => emit('update:topic', v)"
              @update:project="(v) => emit('update:project', v)"
              @update:runtime="(v) => emit('update:runtime', v)"
              @update:env="(v) => emit('update:env', v)"
              @update:realm="(v) => emit('update:realm', v)"
              @clear="emit('clearFilters')"
            />
          </template>
        </UPopover>

        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="icons.add"
          :title="t('memories.list.createTitle')"
          class="lfb-action-btn shrink-0"
          @click="emit('create')"
        >
          {{ t('memories.list.createShort') }}
        </UButton>
      </template>

      <template #meta>
        <span class="k-truncate tabular-nums" :title="viewContextLabel">{{
          viewContextLabel
        }}</span>
      </template>

      <template #meta-actions>
        <UButton
          v-if="canUseBatch && (batchMode || batchEligibleCount >= 2)"
          size="xs"
          :color="batchMode ? 'primary' : 'neutral'"
          :variant="batchMode ? 'solid' : 'ghost'"
          :icon="batchMode ? icons.cancel : icons.listChecks"
          class="shrink-0 whitespace-nowrap"
          @click="toggleBatchMode"
        >
          {{ t(batchMode ? 'memories.list.exitBatch' : 'memories.list.enterBatch') }}
        </UButton>
      </template>

      <template #pills>
        <span
          v-for="pill in activeFilters"
          :key="pill.key"
          class="k-filter-pill"
          :title="pill.label"
        >
          <RuntimeIcon
            v-if="pill.key === 'runtime' && runtime"
            :family="runtime"
            :size="12"
            class="k-icon-muted"
          />
          <UIcon v-else :name="pill.icon" class="k-icon-12 k-icon-muted" aria-hidden="true" />
          <span class="k-truncate k-filter-pill-text">{{ pill.label }}</span>
          <button
            type="button"
            class="k-filter-pill-remove"
            :aria-label="t('memories.list.removeFilter', { label: pill.label })"
            @click="removeFilter(pill.key)"
          >
            <UIcon :name="icons.cancel" class="k-icon-12" aria-hidden="true" />
          </button>
        </span>
      </template>
    </ListFilterBar>

    <!-- 全局全文超预算紧凑提示 -->
    <div v-if="pinnedWatermark?.globalOverCap" class="pinned-overcap-wrap">
      <div class="pinned-overcap-banner" role="status">
        <div class="overcap-body">
          <UIcon :name="icons.warning" class="k-icon-13 text-warning" aria-hidden="true" />
          <p class="overcap-text tabular-nums" :title="pinnedWatermark.title">
            {{ pinnedWatermark.banner }}
          </p>
        </div>
        <UButton
          size="xs"
          color="neutral"
          variant="link"
          class="shrink-0 whitespace-nowrap p-0"
          @click="emit('update:pinnedGroup', pinnedGroup !== 'global_full' ? 'global_full' : null)"
        >
          {{
            pinnedGroup !== 'global_full'
              ? t('memories.list.viewOvercapItems', { count: pinnedWatermark.globalCount })
              : t('memories.list.allPinned')
          }}
        </UButton>
      </div>
    </div>

    <!-- 列表滚动区 -->
    <div ref="listScrollRef" class="list-scroll">
      <div v-if="query.isError.value" class="p-4">
        <ReadFailureNote :query="query" />
      </div>
      <div v-if="query.isPending.value" class="space-y-2 p-3">
        <USkeleton v-for="n in 7" :key="n" class="h-16 w-full" />
      </div>
      <template v-else-if="displayItems.length">
        <ul role="listbox" :aria-label="t('memories.list.listboxAria')">
          <li v-for="item in displayItems" :key="item.shortId" role="none">
            <div
              role="option"
              :tabindex="isBatchIneligible(item) ? -1 : 0"
              class="entry-row"
              :class="{
                'is-selected': !isBatchIneligible(item) && item.shortId === selectedId,
                'has-batch-check': batchMode && item.kind === 'entry',
                'is-batch-disabled': isBatchIneligible(item),
                'is-pinned': effectiveBootMode(item) === 'full',
                'is-pinned-index': effectiveBootMode(item) === 'index',
                'is-episode': item.kind === 'episode' && !item.isPinned,
              }"
              :data-short-id="item.shortId"
              :title="rowTitle(item)"
              :aria-disabled="isBatchIneligible(item) ? 'true' : undefined"
              :aria-selected="rowAriaSelected(item)"
              :aria-current="!batchMode && item.shortId === selectedId ? 'true' : undefined"
              @click="onRowClick(item)"
              @keydown.enter.self="onRowClick(item)"
              @keydown.space.prevent.self="onRowClick(item)"
            >
              <span
                v-if="batchMode && item.kind === 'entry'"
                class="batch-check"
                aria-hidden="true"
              >
                <UCheckbox
                  tabindex="-1"
                  :model-value="selectedBatchIds.includes(item.shortId)"
                  :disabled="
                    !selectedBatchIds.includes(item.shortId) && selectedBatchIds.length >= BATCH_MAX
                  "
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
                    {{ formatRelative(item.updatedAt) }}
                  </time>
                </span>

                <span v-if="hasRowSub(item)" class="row-sub">
                  <template v-if="item.isPinned">
                    <span
                      class="sub-status"
                      :class="{ 'is-index': effectiveBootMode(item) === 'index' }"
                    >
                      <UIcon
                        :name="effectiveBootMode(item) === 'index' ? icons.bookmark : icons.pin"
                        class="k-icon-11"
                        aria-hidden="true"
                      />
                      <span>{{ rowBootStatusLabel(item) }}</span>
                    </span>
                    <span
                      v-if="tab === 'pinned'"
                      class="sub-chars tabular-nums"
                      :class="{ 'is-warn': isOversizedGlobalPinned(item) }"
                      :title="charsTitle(item)"
                    >
                      {{ rowCharsLabel(item) }}
                    </span>
                  </template>
                  <span v-else-if="item.kind === 'episode'" class="sub-status is-episode">
                    <UIcon :name="icons.messageSquare" class="k-icon-11" aria-hidden="true" />
                    <span>{{
                      t(batchMode ? 'memories.list.episodeIneligible' : 'memories.list.episodeTag')
                    }}</span>
                  </span>
                  <template v-if="isExpired(item.validTo)">
                    <span v-if="hasRowLeadingMeta(item)" class="sub-dot" aria-hidden="true">·</span>
                    <span class="sub-status is-warn">
                      <UIcon :name="icons.clock" class="k-icon-11" aria-hidden="true" />
                      <span>{{ t('memories.list.expired') }}</span>
                    </span>
                  </template>
                  <template v-if="rowSubtitle(item)">
                    <span
                      v-if="hasRowLeadingMeta(item) || isExpired(item.validTo)"
                      class="sub-dot"
                      aria-hidden="true"
                      >·</span
                    >
                    <span class="row-disclosure" :title="subtitleTitle(item)">
                      <span v-if="rowSubtitle(item)!.isChange" class="sub-change-prefix">{{
                        t('memories.list.lastChangePrefix')
                      }}</span
                      ><WikiText
                        :text="rowSubtitle(item)!.text"
                        :titles="linkedTitles"
                        :interactive="!batchMode"
                        compact
                        @open="emit('select', $event)"
                      />
                    </span>
                  </template>
                </span>

                <span v-if="rowTags(item).length" class="row-tags">
                  <span
                    v-for="tag in rowTags(item)"
                    :key="tag.key"
                    class="row-tag"
                    :class="`is-${tag.kind}`"
                    :title="
                      tag.kind === 'topic'
                        ? t('memories.list.topicTagTitle', { label: tag.label })
                        : undefined
                    "
                  >
                    {{ tag.kind === 'topic' ? `#${tag.label}` : tag.label }}
                  </span>
                </span>
              </span>
            </div>
          </li>
        </ul>

        <div v-if="hasNextPage" class="flex justify-center py-3">
          <UButton
            size="sm"
            color="neutral"
            variant="outline"
            :icon="icons.chevronsDown"
            :loading="fetchingNextPage"
            @click="emit('loadMore')"
          >
            {{ t('memories.list.loadMore') }}
          </UButton>
        </div>
      </template>

      <EmptyState
        v-else-if="!query.isError.value"
        :icon="search.trim() || hasFilters ? icons.search : entryTabIcons[tab]"
        :title="emptyState.title"
        :description="emptyState.desc"
      >
        <template v-if="search.trim() || hasFilters" #actions>
          <UButton
            size="sm"
            color="neutral"
            variant="outline"
            :icon="icons.filterX"
            @click="emit('resetFilters')"
          >
            {{ t('common.clearFilters') }}
          </UButton>
          <UButton size="sm" :icon="icons.capture" @click="emit('capture')">
            {{ t('memories.page.quickCapture') }}
          </UButton>
        </template>
        <template v-else-if="tab === 'pinned' && pinnedGroup" #actions>
          <UButton
            size="sm"
            color="neutral"
            variant="outline"
            :icon="icons.restore"
            @click="emit('update:pinnedGroup', null)"
          >
            {{ t('memories.list.viewAllPinned') }}
          </UButton>
        </template>
        <template v-else-if="tab === 'all'" #actions>
          <UButton size="sm" :icon="icons.capture" @click="emit('capture')">
            {{ t('memories.page.quickCapture') }}
          </UButton>
          <UButton
            size="sm"
            color="neutral"
            variant="outline"
            :icon="icons.add"
            @click="emit('create')"
          >
            {{ t('memories.page.createMemory') }}
          </UButton>
        </template>
      </EmptyState>
    </div>

    <div
      v-if="batchMode"
      class="batch-bar"
      role="region"
      :aria-label="t('memories.list.batchBarAria')"
    >
      <span class="batch-status tabular-nums">
        {{ t('memories.list.batchSelected', { count: selectedBatchIds.length, max: BATCH_MAX }) }}
      </span>
      <div class="batch-actions">
        <UButton
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.tidy"
          :loading="batchBusy"
          :disabled="selectedBatchIds.length < 2"
          @click="submitBatch('tidy')"
        >
          {{ t('memories.list.batchTidyBtn') }}
        </UButton>
        <UButton
          size="xs"
          :icon="icons.links"
          :loading="batchBusy"
          :disabled="selectedBatchIds.length < 2"
          @click="submitBatch('cross_memory')"
        >
          {{ t('memories.list.batchCrossBtn') }}
        </UButton>
      </div>
    </div>
  </section>
</template>

<style scoped>
.list-pane {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  background: var(--ui-bg);
}
.pinned-overcap-wrap {
  flex: none;
  padding: 6px 10px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
.pinned-overcap-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid var(--ui-border);
  border-left: 3px solid var(--ui-warning);
  background: var(--ui-bg-bright);
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-toned);
}
.overcap-body {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.overcap-text {
  margin: 0;
  min-width: 0;
}
.list-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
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
.entry-row.is-episode::before {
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
.entry-row.is-selected .row-time {
  color: var(--ui-on-selected-muted);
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
.entry-row.is-selected .row-sub {
  color: var(--ui-on-selected-muted);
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
.entry-row.is-selected .sub-chars {
  color: var(--ui-on-selected-muted);
}
.entry-row.is-selected .sub-chars.is-warn {
  color: var(--ui-on-selected);
}
.sub-dot {
  flex: none;
  color: var(--ui-border-accented);
}
.entry-row.is-selected .sub-dot {
  color: var(--ui-on-selected-muted);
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
.sub-status.is-warn {
  color: var(--ui-warning);
}
.entry-row.is-selected .sub-status,
.entry-row.is-selected .sub-status.is-index,
.entry-row.is-selected .sub-status.is-episode,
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
.batch-bar {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
  padding: 8px 12px;
  border-top: 1px solid var(--ui-rule);
  background: var(--ui-bg-muted);
}
.batch-status {
  font-size: 12px;
  color: var(--ui-text-toned);
}
.batch-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
@media (max-width: 767.98px), (pointer: coarse) {
  .batch-check {
    width: 36px;
    height: 36px;
    margin: -8px -4px -8px -8px;
  }
}
</style>
