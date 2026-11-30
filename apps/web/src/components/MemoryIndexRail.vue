<script setup lang="ts">
import type { EntryFacetsSummary, EntryTab, EntryTabCounts, PinnedGroup } from '@kioku/contracts'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { icons } from '../icons'
import { entryTabIcons, entryTabLabels } from '../labels'
import { runtimeName } from '../runtimes'
import RuntimeIcon from './RuntimeIcon.vue'

const GLOBAL_FULL_CHAR_CAP = 3_500

const props = withDefaults(
  defineProps<{
    tab: EntryTab
    pinnedGroup: PinnedGroup | null
    project: string | null
    realm: string | null
    runtime: string | null
    facets: EntryFacetsSummary | null
    counts: EntryTabCounts | null
    pendingInboxCount?: number
  }>(),
  { pendingInboxCount: 0 },
)

const emit = defineEmits<{
  'update:tab': [value: EntryTab]
  'update:pinnedGroup': [value: PinnedGroup | null]
  'update:project': [value: string | null]
  'update:realm': [value: string | null]
  'update:runtime': [value: string | null]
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

const hasSceneFacets = computed(
  () =>
    Boolean(props.facets?.projects.length) ||
    Boolean(props.facets?.realms.length) ||
    Boolean(props.facets?.runtimes?.length),
)

function selectTab(next: EntryTab) {
  emit('update:tab', next)
}

function selectPinnedSub(group: PinnedGroup) {
  emit('update:pinnedGroup', props.pinnedGroup === group && props.tab === 'pinned' ? null : group)
}

function focusGlobalFull() {
  emit('update:pinnedGroup', 'global_full')
}

function toggleFacet(kind: 'project' | 'realm' | 'runtime', value: string) {
  if (kind === 'project') emit('update:project', props.project === value ? null : value)
  else if (kind === 'realm') emit('update:realm', props.realm === value ? null : value)
  else emit('update:runtime', props.runtime === value ? null : value)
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
  () => [props.facets, props.counts],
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
  <aside class="k-index-rail" aria-label="记忆目录与库状态">
    <div class="rail-scroll-wrap" :class="{ 'has-more-below': hasMoreBelow }">
      <div ref="railScrollRef" class="k-rail-scroll" @scroll="updateScrollCue">
        <nav class="tree-group" aria-label="记忆视图">
          <button
            type="button"
            class="k-tree-item"
            :class="{ 'is-active': tab === 'all' }"
            :aria-current="tab === 'all' ? 'page' : undefined"
            @click="selectTab('all')"
          >
            <span class="tree-item-lead">
              <UIcon :name="entryTabIcons.all" class="k-icon-14 k-icon-muted" aria-hidden="true" />
              <span>{{ entryTabLabels.all }}</span>
            </span>
            <span v-if="counts?.all !== undefined" class="k-count">
              {{ counts.all }}
            </span>
          </button>

          <button
            type="button"
            class="k-tree-item"
            :class="{ 'is-active': tab === 'pinned' && pinnedGroup === null }"
            :aria-current="tab === 'pinned' && pinnedGroup === null ? 'page' : undefined"
            title="会话启动时自动加载的常驻记忆"
            @click="selectTab('pinned')"
          >
            <span class="tree-item-lead">
              <span class="rail-swatch solid" aria-hidden="true" />
              <UIcon
                :name="entryTabIcons.pinned"
                class="k-icon-14 k-icon-muted"
                aria-hidden="true"
              />
              <span>{{ entryTabLabels.pinned }}</span>
            </span>
            <span v-if="counts?.pinned !== undefined" class="k-count">
              {{ counts.pinned }}
            </span>
          </button>

          <div class="tree-children" role="group" aria-label="常驻分层">
            <button
              type="button"
              class="k-tree-item tree-child"
              :class="{ 'is-active': tab === 'pinned' && pinnedGroup === 'global_full' }"
              :aria-current="tab === 'pinned' && pinnedGroup === 'global_full' ? 'page' : undefined"
              :title="
                overChars > 0
                  ? `全局全文超出预算 ${overChars.toLocaleString()} 字，按字数降序查看`
                  : '无场景限定的全局全文常驻（默认上限 3,500 字）'
              "
              @click="selectPinnedSub('global_full')"
            >
              <span>全局全文</span>
              <span class="tree-child-right">
                <span v-if="overChars > 0" class="over-chip tabular-nums">
                  超+{{ overChars.toLocaleString() }}
                </span>
                <span v-if="counts" class="k-count">{{ globalFullCount }}</span>
              </span>
            </button>

            <button
              type="button"
              class="k-tree-item tree-child"
              :class="{ 'is-active': tab === 'pinned' && pinnedGroup === 'scoped_full' }"
              :aria-current="tab === 'pinned' && pinnedGroup === 'scoped_full' ? 'page' : undefined"
              title="带项目、环境、场域或客户端限定的全文常驻记忆"
              @click="selectPinnedSub('scoped_full')"
            >
              <span>场景全文</span>
              <span v-if="counts" class="k-count">{{ scopedFullCount }}</span>
            </button>

            <button
              type="button"
              class="k-tree-item tree-child"
              :class="{ 'is-active': tab === 'pinned' && pinnedGroup === 'index' }"
              :aria-current="tab === 'pinned' && pinnedGroup === 'index' ? 'page' : undefined"
              title="仅在目录常驻区注入标题与概要的长篇记忆"
              @click="selectPinnedSub('index')"
            >
              <span>目录常驻</span>
              <span v-if="counts" class="k-count">{{ indexPinnedCount }}</span>
            </button>
          </div>

          <button
            type="button"
            class="k-tree-item"
            :class="{ 'is-active': tab === 'regular' }"
            :aria-current="tab === 'regular' ? 'page' : undefined"
            @click="selectTab('regular')"
          >
            <span class="tree-item-lead">
              <UIcon
                :name="entryTabIcons.regular"
                class="k-icon-14 k-icon-muted"
                aria-hidden="true"
              />
              <span>{{ entryTabLabels.regular }}</span>
            </span>
            <span v-if="counts?.regular !== undefined" class="k-count">
              {{ counts.regular }}
            </span>
          </button>

          <button
            type="button"
            class="k-tree-item"
            :class="{ 'is-active': tab === 'episodes' }"
            :aria-current="tab === 'episodes' ? 'page' : undefined"
            title="近期会话自动抽取的摘要"
            @click="selectTab('episodes')"
          >
            <span class="tree-item-lead">
              <span class="rail-swatch dashed" aria-hidden="true" />
              <UIcon
                :name="entryTabIcons.episodes"
                class="k-icon-14 k-icon-muted"
                aria-hidden="true"
              />
              <span>{{ entryTabLabels.episodes }}</span>
            </span>
            <span v-if="counts?.episodes !== undefined" class="k-count">
              {{ counts.episodes }}
            </span>
          </button>

          <button
            type="button"
            class="k-tree-item"
            :class="{ 'is-active': tab === 'trash' }"
            :aria-current="tab === 'trash' ? 'page' : undefined"
            @click="selectTab('trash')"
          >
            <span class="tree-item-lead">
              <UIcon
                :name="entryTabIcons.trash"
                class="k-icon-14 k-icon-muted"
                aria-hidden="true"
              />
              <span>{{ entryTabLabels.trash }}</span>
            </span>
            <span v-if="counts?.trash !== undefined" class="k-count">
              {{ counts.trash }}
            </span>
          </button>
        </nav>

        <template v-if="hasSceneFacets">
          <div class="k-rail-divider" aria-hidden="true" />
          <div class="k-rail-section-title">常用场景直达</div>

          <div class="facet-stack">
            <div v-if="facets?.projects.length" class="facet-group">
              <div class="facet-heading">
                <UIcon :name="icons.project" class="k-icon-12" aria-hidden="true" />
                <span>项目</span>
              </div>
              <div class="facet-chips">
                <button
                  v-for="p in facets.projects.slice(0, 12)"
                  :key="`p:${p}`"
                  type="button"
                  class="k-chip font-mono"
                  :class="{ 'is-active': project === p }"
                  :aria-pressed="project === p"
                  @click="toggleFacet('project', p)"
                >
                  <span class="k-truncate">{{ p }}</span>
                </button>
              </div>
            </div>

            <div v-if="facets?.realms.length" class="facet-group">
              <div class="facet-heading">
                <UIcon :name="icons.realm" class="k-icon-12" aria-hidden="true" />
                <span>场域</span>
              </div>
              <div class="facet-chips">
                <button
                  v-for="r in facets.realms.slice(0, 8)"
                  :key="`r:${r}`"
                  type="button"
                  class="k-chip"
                  :class="{ 'is-active': realm === r }"
                  :aria-pressed="realm === r"
                  @click="toggleFacet('realm', r)"
                >
                  <span class="k-truncate">{{ r }}</span>
                </button>
              </div>
            </div>

            <div v-if="facets?.runtimes?.length" class="facet-group">
              <div class="facet-heading">
                <UIcon :name="icons.terminal" class="k-icon-12" aria-hidden="true" />
                <span>客户端</span>
              </div>
              <div class="facet-chips">
                <button
                  v-for="rt in facets.runtimes.slice(0, 8)"
                  :key="`rt:${rt}`"
                  type="button"
                  class="k-chip"
                  :class="{ 'is-active': runtime === rt }"
                  :aria-pressed="runtime === rt"
                  @click="toggleFacet('runtime', rt)"
                >
                  <RuntimeIcon :family="rt" :size="12" />
                  <span class="k-truncate">{{ runtimeName(rt) }}</span>
                </button>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>

    <div class="health-strip">
      <button
        type="button"
        class="health-budget-btn"
        :title="
          overChars > 0
            ? `全局全文超出预算 ${overChars.toLocaleString()} 字，查看全局全文常驻记忆`
            : '全局全文常驻记忆（默认上限 3,500 字）'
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
            <span>全局常驻预算</span>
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
          <span>待确认建议</span>
        </span>
        <span class="health-pending tabular-nums">{{ pendingInboxCount }} 条</span>
      </RouterLink>

      <UButton
        size="xs"
        color="neutral"
        variant="outline"
        :icon="icons.terminal"
        block
        @click="emit('previewBoot')"
      >
        预览终端加载
      </UButton>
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
.tree-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tree-item-lead {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.tree-children {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 1px 0 3px 15px;
  padding-left: 8px;
  border-left: 1px solid var(--ui-border-accented);
}
.tree-child {
  min-height: 26px;
  padding: 3px 6px;
  font-size: 12px;
}
.tree-child:not(:hover):not(.is-active) {
  color: var(--ui-text-muted);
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
.rail-swatch {
  display: inline-block;
  flex: none;
  width: 3px;
  height: 11px;
}
.rail-swatch.solid {
  background: var(--ui-rule);
}
.rail-swatch.dashed {
  background: repeating-linear-gradient(to bottom, var(--ui-info) 0 3px, transparent 3px 6px);
}
.facet-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 0 6px;
}
.facet-group {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.facet-heading {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.facet-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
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
@media (pointer: coarse) {
  .tree-child {
    min-height: 36px;
    padding: 6px 8px;
  }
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
