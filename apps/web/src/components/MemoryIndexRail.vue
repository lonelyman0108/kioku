<script lang="ts">
import type { ProjectRailItem } from './ProjectPickerPopover.vue'

export const MEMORY_RAIL_PROJECT_FOLD_THRESHOLD = 6
export const MEMORY_RAIL_PROJECT_TOP_LIMIT = 5

export interface RailProjectSlice {
  all: ProjectRailItem[]
  visible: ProjectRailItem[]
  hasMore: boolean
}

// 构建记忆左轨项目切片：不超过 6 项全量展示，超过 6 项展示前 5 活跃项（激活项不在前 5 时自动置顶保留）
export function buildRailProjectSlice(
  projects: readonly string[],
  projectCounts: Readonly<Record<string, number>> | undefined,
  activeProject: string | null,
): RailProjectSlice {
  const seen = new Set<string>()
  const all: ProjectRailItem[] = []
  for (const raw of projects) {
    const slug = raw.trim()
    if (!slug || seen.has(slug)) continue
    seen.add(slug)
    const count =
      projectCounts && Object.hasOwn(projectCounts, slug) ? projectCounts[slug] : undefined
    all.push(count !== undefined ? { slug, count } : { slug })
  }
  const active = activeProject?.trim() || null
  if (active && !seen.has(active)) {
    const count = projectCounts
      ? Object.hasOwn(projectCounts, active)
        ? projectCounts[active]
        : 0
      : undefined
    all.unshift(count !== undefined ? { slug: active, count } : { slug: active })
  }

  if (all.length <= MEMORY_RAIL_PROJECT_FOLD_THRESHOLD) {
    return { all, visible: all, hasMore: false }
  }

  const top = all.slice(0, MEMORY_RAIL_PROJECT_TOP_LIMIT)
  if (active && !top.some((item) => item.slug === active)) {
    const activeItem = all.find((item) => item.slug === active)
    if (activeItem) {
      const rest = all
        .filter((item) => item.slug !== active)
        .slice(0, MEMORY_RAIL_PROJECT_TOP_LIMIT - 1)
      return { all, visible: [activeItem, ...rest], hasMore: true }
    }
  }
  return { all, visible: top, hasMore: true }
}
</script>

<script setup lang="ts">
import type {
  EntryFacetsSummary,
  EntryTab,
  EntryTabCounts,
  EpisodeState,
  PinnedGroup,
} from '@kioku/contracts'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'
import { entryTabIcons, entryTabLabels } from '../labels'
import ProjectPickerPopover from './ProjectPickerPopover.vue'

const GLOBAL_FULL_CHAR_CAP = 3_500

const props = withDefaults(
  defineProps<{
    tab: EntryTab
    pinnedGroup: PinnedGroup | null
    episodeState?: EpisodeState | null
    project: string | null
    realm?: string | null
    runtime?: string | null
    facets: EntryFacetsSummary | null
    counts: EntryTabCounts | null
    pendingInboxCount?: number
  }>(),
  { episodeState: null, realm: null, runtime: null, pendingInboxCount: 0 },
)

const emit = defineEmits<{
  'update:tab': [value: EntryTab]
  'update:pinnedGroup': [value: PinnedGroup | null]
  'update:episodeState': [value: EpisodeState | null]
  'update:project': [value: string | null]
  'update:realm': [value: string | null]
  'update:runtime': [value: string | null]
  openHygiene: []
  previewBoot: []
}>()

const globalFullChars = computed(() => props.counts?.globalFullPinnedChars ?? 0)
const globalFullCount = computed(() => props.counts?.globalFullPinnedCount ?? 0)
const scopedFullCount = computed(() => props.counts?.scopedFullPinnedCount ?? 0)
const indexPinnedCount = computed(() => props.counts?.indexPinnedCount ?? 0)
const overChars = computed(() => Math.max(0, globalFullChars.value - GLOBAL_FULL_CHAR_CAP))
const budgetPct = computed(() =>
  Math.min(100, Math.round((globalFullChars.value / GLOBAL_FULL_CHAR_CAP) * 100)),
)

const projectSlice = computed(() => {
  const f = props.facets
  const scopedCounts =
    f?.viewProjectCounts ?? (props.tab === 'episodes' ? f?.episodeProjectCounts : f?.projectCounts)
  let baseProjects: readonly string[]
  if (
    f?.viewProjectCounts !== undefined ||
    (props.tab === 'episodes' && f?.episodeProjectCounts !== undefined)
  ) {
    const countMap = f.viewProjectCounts ?? f.episodeProjectCounts ?? {}
    const fallbackOrder = new Map((f.projects ?? []).map((slug, idx) => [slug, idx]))
    baseProjects = Object.keys(countMap).sort((a, b) => {
      const diff = (countMap[b] ?? 0) - (countMap[a] ?? 0)
      if (diff !== 0) return diff
      return (
        (fallbackOrder.get(a) ?? Number.MAX_SAFE_INTEGER) -
          (fallbackOrder.get(b) ?? Number.MAX_SAFE_INTEGER) || a.localeCompare(b)
      )
    })
  } else {
    baseProjects = f?.projects ?? []
  }
  return buildRailProjectSlice(baseProjects, scopedCounts, props.project)
})

function selectTab(next: EntryTab) {
  emit('update:tab', next)
}

function selectPinnedSub(group: PinnedGroup) {
  emit('update:pinnedGroup', props.pinnedGroup === group && props.tab === 'pinned' ? null : group)
}

function selectEpisodeSub(state: EpisodeState) {
  emit(
    'update:episodeState',
    props.episodeState === state && props.tab === 'episodes' ? null : state,
  )
}

function focusGlobalFull() {
  emit('update:pinnedGroup', 'global_full')
}

function toggleProject(slug: string) {
  emit('update:project', props.project === slug ? null : slug)
}

const railScrollRef = ref<HTMLElement | null>(null)
const hasMoreBelow = ref(false)
let railObserver: ResizeObserver | null = null

function updateScrollCue() {
  const el = railScrollRef.value
  if (!el) {
    hasMoreBelow.value = false
    return
  }
  hasMoreBelow.value = el.scrollHeight - el.clientHeight - el.scrollTop > 4
}

onMounted(() => {
  updateScrollCue()
  if (railScrollRef.value && typeof ResizeObserver !== 'undefined') {
    railObserver = new ResizeObserver(updateScrollCue)
    railObserver.observe(railScrollRef.value)
  }
})

watch(
  () => [props.facets, props.counts, props.project],
  () => {
    requestAnimationFrame(updateScrollCue)
  },
  { deep: true },
)

onBeforeUnmount(() => {
  railObserver?.disconnect()
  railObserver = null
})
</script>

<template>
  <aside class="k-index-rail" :aria-label="t('memories.rail.ariaLabel')">
    <div class="rail-scroll-wrap" :class="{ 'has-more-below': hasMoreBelow }">
      <div ref="railScrollRef" class="k-rail-scroll" @scroll="updateScrollCue">
        <nav class="k-tree-group" :aria-label="t('memories.rail.viewsAria')">
          <button
            type="button"
            class="k-tree-item"
            :class="{ 'is-active': tab === 'all' }"
            :aria-current="tab === 'all' ? 'page' : undefined"
            @click="selectTab('all')"
          >
            <span class="k-tree-lead">
              <UIcon :name="entryTabIcons.all" class="k-icon-14 k-icon-muted" aria-hidden="true" />
              <span class="k-truncate">{{ entryTabLabels.all }}</span>
            </span>
            <span v-if="counts?.all !== undefined" class="k-count">
              {{ counts.all }}
            </span>
          </button>

          <div class="k-tree-branch" role="group" :aria-label="t('memories.rail.formalGroupAria')">
            <button
              type="button"
              class="k-tree-item k-tree-l1 k-edge-mark is-edge-solid"
              :class="{ 'is-active': tab === 'pinned' && pinnedGroup === null }"
              :aria-current="tab === 'pinned' && pinnedGroup === null ? 'page' : undefined"
              :title="t('memories.rail.pinnedTooltip')"
              @click="selectTab('pinned')"
            >
              <span class="k-tree-lead">
                <UIcon
                  :name="entryTabIcons.pinned"
                  class="k-icon-13 k-icon-muted"
                  aria-hidden="true"
                />
                <span class="k-truncate">{{ entryTabLabels.pinned }}</span>
              </span>
              <span v-if="counts?.pinned !== undefined" class="k-count">
                {{ counts.pinned }}
              </span>
            </button>

            <div
              class="k-tree-l2-group"
              role="group"
              :aria-label="t('memories.rail.pinnedTiersAria')"
            >
              <button
                type="button"
                class="k-tree-item k-tree-l2"
                :class="{ 'is-active': tab === 'pinned' && pinnedGroup === 'global_full' }"
                :aria-current="
                  tab === 'pinned' && pinnedGroup === 'global_full' ? 'page' : undefined
                "
                :title="
                  overChars > 0
                    ? t('memories.rail.globalFullOverTooltip', {
                        over: overChars.toLocaleString(),
                      })
                    : t('memories.rail.globalFullTooltip')
                "
                @click="selectPinnedSub('global_full')"
              >
                <span>{{ t('memories.list.pinnedGlobalFull') }}</span>
                <span class="tree-child-right">
                  <span v-if="overChars > 0" class="over-chip tabular-nums">
                    {{ t('memories.rail.overChip', { over: overChars.toLocaleString() }) }}
                  </span>
                  <span v-if="counts" class="k-count">{{ globalFullCount }}</span>
                </span>
              </button>

              <button
                type="button"
                class="k-tree-item k-tree-l2"
                :class="{ 'is-active': tab === 'pinned' && pinnedGroup === 'scoped_full' }"
                :aria-current="
                  tab === 'pinned' && pinnedGroup === 'scoped_full' ? 'page' : undefined
                "
                :title="t('memories.rail.scopedFullTooltip')"
                @click="selectPinnedSub('scoped_full')"
              >
                <span>{{ t('memories.list.pinnedScopedFull') }}</span>
                <span v-if="counts" class="k-count">{{ scopedFullCount }}</span>
              </button>

              <button
                type="button"
                class="k-tree-item k-tree-l2 k-edge-mark is-edge-index"
                :class="{ 'is-active': tab === 'pinned' && pinnedGroup === 'index' }"
                :aria-current="tab === 'pinned' && pinnedGroup === 'index' ? 'page' : undefined"
                :title="t('memories.rail.indexTooltip')"
                @click="selectPinnedSub('index')"
              >
                <span>{{ t('memories.list.pinnedIndex') }}</span>
                <span v-if="counts" class="k-count">{{ indexPinnedCount }}</span>
              </button>
            </div>

            <button
              type="button"
              class="k-tree-item k-tree-l1"
              :class="{ 'is-active': tab === 'regular' }"
              :aria-current="tab === 'regular' ? 'page' : undefined"
              @click="selectTab('regular')"
            >
              <span class="k-tree-lead">
                <UIcon
                  :name="entryTabIcons.regular"
                  class="k-icon-13 k-icon-muted"
                  aria-hidden="true"
                />
                <span class="k-truncate">{{ entryTabLabels.regular }}</span>
              </span>
              <span v-if="counts?.regular !== undefined" class="k-count">
                {{ counts.regular }}
              </span>
            </button>
          </div>

          <button
            type="button"
            class="k-tree-item k-edge-mark is-edge-episode"
            :class="{ 'is-active': tab === 'episodes' && episodeState === null }"
            :aria-current="tab === 'episodes' && episodeState === null ? 'page' : undefined"
            :title="t('memories.rail.episodesTooltip')"
            @click="selectTab('episodes')"
          >
            <span class="k-tree-lead">
              <UIcon
                :name="entryTabIcons.episodes"
                class="k-icon-14 k-icon-muted"
                aria-hidden="true"
              />
              <span class="k-truncate">{{ entryTabLabels.episodes }}</span>
            </span>
            <span v-if="counts?.episodes !== undefined" class="k-count">
              {{ counts.episodes }}
            </span>
          </button>

          <div
            class="k-tree-branch"
            role="group"
            :aria-label="t('memories.rail.episodeStatesAria')"
          >
            <button
              type="button"
              class="k-tree-item k-tree-l1"
              :class="{ 'is-active': tab === 'episodes' && episodeState === 'unchecked' }"
              :aria-current="
                tab === 'episodes' && episodeState === 'unchecked' ? 'page' : undefined
              "
              :title="t('memories.rail.episodeUncheckedTooltip')"
              @click="selectEpisodeSub('unchecked')"
            >
              <span class="k-tree-lead">
                <UIcon :name="icons.tasksIdle" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                <span class="k-truncate">{{ t('memories.rail.episodeUnchecked') }}</span>
              </span>
              <span v-if="counts?.episodesUnchecked !== undefined" class="k-count">
                {{ counts.episodesUnchecked }}
              </span>
            </button>

            <button
              type="button"
              class="k-tree-item k-tree-l1"
              :class="{ 'is-active': tab === 'episodes' && episodeState === 'checked' }"
              :aria-current="tab === 'episodes' && episodeState === 'checked' ? 'page' : undefined"
              :title="t('memories.rail.episodeCheckedTooltip')"
              @click="selectEpisodeSub('checked')"
            >
              <span class="k-tree-lead">
                <UIcon
                  :name="icons.checkCircle"
                  class="k-icon-13 k-icon-muted"
                  aria-hidden="true"
                />
                <span class="k-truncate">{{ t('memories.rail.episodeChecked') }}</span>
              </span>
              <span v-if="counts?.episodesChecked !== undefined" class="k-count">
                {{ counts.episodesChecked }}
              </span>
            </button>
          </div>

          <button
            type="button"
            class="k-tree-item"
            :class="{ 'is-active': tab === 'trash' }"
            :aria-current="tab === 'trash' ? 'page' : undefined"
            @click="selectTab('trash')"
          >
            <span class="k-tree-lead">
              <UIcon
                :name="entryTabIcons.trash"
                class="k-icon-14 k-icon-muted"
                aria-hidden="true"
              />
              <span class="k-truncate">{{ entryTabLabels.trash }}</span>
            </span>
            <span v-if="counts?.trash !== undefined" class="k-count">
              {{ counts.trash }}
            </span>
          </button>
        </nav>

        <template v-if="projectSlice.all.length > 0">
          <div class="k-rail-divider" aria-hidden="true" />
          <div class="k-rail-section-title">
            <span>{{ t('memories.rail.projectsHeading') }}</span>
            <span class="k-count">{{ projectSlice.all.length }}</span>
          </div>
          <nav class="k-tree-group" :aria-label="t('memories.rail.projectsAria')">
            <button
              v-for="item in projectSlice.visible"
              :key="`p:${item.slug}`"
              type="button"
              class="k-tree-item"
              :class="{ 'is-active': project === item.slug }"
              :aria-pressed="project === item.slug"
              @click="toggleProject(item.slug)"
            >
              <span class="k-tree-lead">
                <UIcon :name="icons.project" class="k-icon-14 k-icon-muted" aria-hidden="true" />
                <span class="k-truncate font-mono project-slug">{{ item.slug }}</span>
              </span>
              <span v-if="item.count !== undefined" class="k-count">{{ item.count }}</span>
            </button>

            <ProjectPickerPopover
              v-if="projectSlice.hasMore"
              :projects="projectSlice.all"
              :selected="project"
              @select="(slug) => emit('update:project', slug)"
            />
          </nav>
        </template>
      </div>
    </div>

    <div class="health-strip">
      <button
        type="button"
        class="health-budget-btn"
        :title="
          overChars > 0
            ? t('memories.rail.budgetOverTooltip', { over: overChars.toLocaleString() })
            : t('memories.rail.budgetTooltip')
        "
        @click="focusGlobalFull"
      >
        <div class="health-line">
          <span class="health-label">
            <UIcon
              :name="overChars > 0 ? icons.warning : icons.gauge"
              class="k-icon-13 k-icon-muted health-icon"
              :class="{ 'is-warn': overChars > 0 }"
              aria-hidden="true"
            />
            <span>{{ t('memories.rail.globalBudgetLabel') }}</span>
          </span>
          <span class="health-val tabular-nums" :class="{ 'is-warn': overChars > 0 }">
            {{
              counts
                ? `${globalFullChars.toLocaleString()} / ${GLOBAL_FULL_CHAR_CAP.toLocaleString()}`
                : '—'
            }}
          </span>
        </div>
        <div class="meter-track" aria-hidden="true">
          <div
            class="meter-fill"
            :class="{ 'is-warn': overChars > 0 }"
            :style="{ width: `${budgetPct}%` }"
          />
        </div>
      </button>

      <RouterLink v-if="pendingInboxCount > 0" :to="{ name: 'organize' }" class="health-link-row">
        <span class="health-label">
          <UIcon :name="icons.listChecks" class="k-icon-13 k-icon-muted" aria-hidden="true" />
          <span>{{ t('memories.rail.pendingSuggestions') }}</span>
        </span>
        <span class="health-pending tabular-nums">
          {{ t('memories.rail.pendingCount', { count: pendingInboxCount }) }}
        </span>
      </RouterLink>

      <div class="health-actions">
        <UButton
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.shieldCheck"
          :title="t('memories.rail.hygieneCheckTooltip')"
          block
          class="justify-start gap-1.5 px-2 py-1"
          @click="emit('openHygiene')"
        >
          {{ t('memories.rail.hygieneCheck') }}
        </UButton>
        <UButton
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.terminal"
          block
          class="justify-start gap-1.5 px-2 py-1"
          @click="emit('previewBoot')"
        >
          {{ t('memories.rail.previewBoot') }}
        </UButton>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.rail-scroll-wrap {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
.rail-scroll-wrap.has-more-below::after {
  content: '';
  position: absolute;
  inset: auto 0 0 0;
  height: 18px;
  border-bottom: 1px solid var(--ui-rule);
  background: linear-gradient(to bottom, transparent, var(--ui-bg-muted));
  pointer-events: none;
}
.tree-child-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
}
.over-chip {
  padding: 0 4px;
  border: 1px solid var(--ui-warning);
  background: var(--ui-bg-bright);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.3;
  color: var(--ui-warning);
}
.k-tree-item.is-active .over-chip {
  background: transparent;
  border-color: var(--ui-warning);
  color: var(--ui-warning);
}
.project-slug {
  font-size: 12.5px;
}
.health-strip {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 10px 12px;
  border-top: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-elevated);
}
.health-budget-btn {
  display: flex;
  flex-direction: column;
  gap: 5px;
  width: 100%;
  padding: 2px 0;
  text-align: left;
  cursor: pointer;
}
.health-budget-btn:hover .health-label {
  color: var(--ui-text-highlighted);
}
.health-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
}
.health-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--ui-text-muted);
}
.health-icon.is-warn {
  color: var(--ui-warning);
}
.health-val {
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-toned);
}
.health-val.is-warn {
  color: var(--ui-warning);
}
.meter-track {
  height: 4px;
  width: 100%;
  background: var(--ui-bg);
  border: 1px solid var(--ui-border);
}
.meter-fill {
  height: 100%;
  background: var(--ui-rule);
}
.meter-fill.is-warn {
  background: var(--ui-warning);
}
.health-link-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 3px 0;
  border-top: 1px solid var(--ui-border);
  font-size: 12px;
  color: var(--ui-text-toned);
}
.health-link-row:hover {
  color: var(--ui-text-highlighted);
}
.health-pending {
  font-weight: 600;
  color: var(--ui-error);
}
.health-actions {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
@media (pointer: coarse) {
  .health-budget-btn {
    min-height: 36px;
    justify-content: center;
    padding: 6px 0;
  }
  .health-link-row {
    min-height: 36px;
    padding: 6px 0;
  }
}
</style>
