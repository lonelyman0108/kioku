<script lang="ts">
import type { ProjectScope } from '@kioku/contracts'

import { t } from '../i18n'
import { envDisplayName } from '../labels'
import { runtimeName } from '../runtimes'

export const MEMORY_FILTER_FOLD_LIMIT = 10

export const MEMORY_PROJECT_SCOPE_OPTIONS: readonly {
  readonly value: ProjectScope
  readonly label: string
}[] = [
  {
    value: 'unassigned',
    get label() {
      return t('memories.filter.scopeUnassigned')
    },
  },
  {
    value: 'assigned',
    get label() {
      return t('memories.filter.scopeAssigned')
    },
  },
]

export interface FoldableDimensionSlice {
  items: string[]
  hiddenCount: number
  canFold: boolean
}

export interface MemoryFilterView {
  projectScopes: { value: ProjectScope; label: string }[]
  topics: FoldableDimensionSlice
  projects: FoldableDimensionSlice
  runtimes: string[]
  envs: string[]
  realms: string[]
  hasAnyMatch: boolean
}

function foldList(
  all: readonly string[],
  active: string | null,
  expanded: boolean,
  searching: boolean,
): FoldableDimensionSlice {
  if (searching || all.length <= MEMORY_FILTER_FOLD_LIMIT) {
    return { items: [...all], hiddenCount: 0, canFold: false }
  }
  if (expanded) {
    return { items: [...all], hiddenCount: 0, canFold: true }
  }
  const top = all.slice(0, MEMORY_FILTER_FOLD_LIMIT)
  let visible = top
  if (active && !top.includes(active) && all.includes(active)) {
    visible = [active, ...all.filter((v) => v !== active).slice(0, MEMORY_FILTER_FOLD_LIMIT - 1)]
  }
  return {
    items: visible,
    hiddenCount: Math.max(0, all.length - visible.length),
    canFold: true,
  }
}

// 计算多维筛选弹层候选：输入关键词时同步过滤全部维度，非搜索态对超 10 项的主题与项目默认折叠
export function buildMemoryFilterView(input: {
  query: string
  topics: readonly string[]
  projects: readonly string[]
  runtimes: readonly string[]
  envs: readonly string[]
  realms: readonly string[]
  activeTopic: string | null
  activeProject: string | null
  topicsExpanded: boolean
  projectsExpanded: boolean
}): MemoryFilterView {
  const q = input.query.trim().toLowerCase()
  const searching = q.length > 0

  const projectScopes = searching
    ? MEMORY_PROJECT_SCOPE_OPTIONS.filter(
        (opt) => opt.label.toLowerCase().includes(q) || opt.value.includes(q),
      )
    : [...MEMORY_PROJECT_SCOPE_OPTIONS]

  const matchedTopics = searching
    ? input.topics.filter((t) => t.toLowerCase().includes(q))
    : input.topics
  const matchedProjects = searching
    ? input.projects.filter((p) => p.toLowerCase().includes(q))
    : input.projects
  const runtimes = searching
    ? input.runtimes.filter(
        (rt) => rt.toLowerCase().includes(q) || runtimeName(rt).toLowerCase().includes(q),
      )
    : [...input.runtimes]
  const envs = searching
    ? input.envs.filter(
        (e) => e.toLowerCase().includes(q) || envDisplayName(e).toLowerCase().includes(q),
      )
    : [...input.envs]
  const realms = searching
    ? input.realms.filter((r) => r.toLowerCase().includes(q))
    : [...input.realms]

  const topics = foldList(matchedTopics, input.activeTopic, input.topicsExpanded, searching)
  const projects = foldList(matchedProjects, input.activeProject, input.projectsExpanded, searching)

  const hasAnyMatch =
    projectScopes.length > 0 ||
    topics.items.length > 0 ||
    projects.items.length > 0 ||
    runtimes.length > 0 ||
    envs.length > 0 ||
    realms.length > 0

  return {
    projectScopes,
    topics,
    projects,
    runtimes,
    envs,
    realms,
    hasAnyMatch,
  }
}
</script>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { icons } from '../icons'
import { isImeComposing } from '../keyboard'
import RuntimeIcon from './RuntimeIcon.vue'

const props = defineProps<{
  open: boolean
  projectScope: ProjectScope | null
  topic: string | null
  project: string | null
  runtime: string | null
  env: string | null
  realm: string | null
  topics: readonly string[]
  projects: readonly string[]
  runtimes: readonly string[]
  envs: readonly string[]
  realms: readonly string[]
  hasFilters: boolean
}>()

const emit = defineEmits<{
  'update:projectScope': [value: ProjectScope | null]
  'update:topic': [value: string | null]
  'update:project': [value: string | null]
  'update:runtime': [value: string | null]
  'update:env': [value: string | null]
  'update:realm': [value: string | null]
  clear: []
}>()

const query = ref('')
const topicsExpanded = ref(false)
const projectsExpanded = ref(false)
const inputRef = ref<HTMLInputElement | null>(null)

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) {
      query.value = ''
      topicsExpanded.value = false
      projectsExpanded.value = false
    }
  },
)

const view = computed(() =>
  buildMemoryFilterView({
    query: query.value,
    topics: props.topics,
    projects: props.projects,
    runtimes: props.runtimes,
    envs: props.envs,
    realms: props.realms,
    activeTopic: props.topic,
    activeProject: props.project,
    topicsExpanded: topicsExpanded.value,
    projectsExpanded: projectsExpanded.value,
  }),
)

function toggleValue<T extends string>(current: T | null, next: T): T | null {
  return current === next ? null : next
}

function clearQuery() {
  query.value = ''
  inputRef.value?.focus()
}

function onSearchKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  if (event.key === 'Escape' && query.value) {
    event.preventDefault()
    event.stopPropagation()
    query.value = ''
  }
}
</script>

<template>
  <div class="k-popover">
    <div class="k-popover-head">
      <span class="k-popover-title">
        <UIcon :name="icons.filter" class="k-icon-14 k-icon-muted" aria-hidden="true" />
        <span>{{ t('memories.filter.title') }}</span>
      </span>
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
        :icon="icons.filterX"
        :disabled="!hasFilters"
        @click="emit('clear')"
      >
        {{ t('common.clearFilters') }}
      </UButton>
    </div>

    <div class="mfp-search-row">
      <UIcon :name="icons.search" class="k-icon-13 k-icon-muted" aria-hidden="true" />
      <input
        ref="inputRef"
        v-model="query"
        type="text"
        class="mfp-search-input"
        :placeholder="t('memories.filter.searchPlaceholder')"
        autocomplete="off"
        spellcheck="false"
        :aria-label="t('memories.filter.searchAria')"
        @keydown="onSearchKeydown"
      />
      <button
        v-if="query"
        type="button"
        class="mfp-search-clear"
        :aria-label="t('memories.filter.clearSearchAria')"
        @mousedown.prevent
        @click="clearQuery"
      >
        <UIcon :name="icons.cancel" class="k-icon-12" aria-hidden="true" />
      </button>
    </div>

    <div class="k-popover-body">
      <template v-if="view.hasAnyMatch">
        <div v-if="view.projectScopes.length" class="k-facet-group">
          <span class="k-facet-label">
            <UIcon :name="icons.projectScope" class="k-icon-13" aria-hidden="true" />
            <span>{{ t('memories.filter.groupScope') }}</span>
          </span>
          <div class="k-facet-chips">
            <button
              v-for="opt in view.projectScopes"
              :key="opt.value"
              type="button"
              class="k-chip"
              :class="{ 'is-active': projectScope === opt.value }"
              :aria-pressed="projectScope === opt.value"
              :title="opt.label"
              @click="emit('update:projectScope', toggleValue(projectScope, opt.value))"
            >
              <span class="k-truncate">{{ opt.label }}</span>
            </button>
          </div>
        </div>

        <div v-if="view.topics.items.length" class="k-facet-group">
          <span class="k-facet-label">
            <UIcon :name="icons.topic" class="k-icon-13" aria-hidden="true" />
            <span>{{ t('memories.filter.groupTopic') }}</span>
          </span>
          <div class="k-facet-chips">
            <button
              v-for="topicItem in view.topics.items"
              :key="`t:${topicItem}`"
              type="button"
              class="k-chip"
              :class="{ 'is-active': topic === topicItem }"
              :aria-pressed="topic === topicItem"
              :title="topicItem"
              @click="emit('update:topic', toggleValue(topic, topicItem))"
            >
              <span class="k-truncate">{{ topicItem }}</span>
            </button>
            <button
              v-if="view.topics.canFold"
              type="button"
              class="k-chip mfp-fold-btn"
              :aria-expanded="topicsExpanded"
              @click="topicsExpanded = !topicsExpanded"
            >
              {{
                topicsExpanded
                  ? t('memories.filter.collapse')
                  : t('memories.filter.expandRest', { count: view.topics.hiddenCount })
              }}
            </button>
          </div>
        </div>

        <div v-if="view.projects.items.length" class="k-facet-group">
          <span class="k-facet-label">
            <UIcon :name="icons.project" class="k-icon-13" aria-hidden="true" />
            <span>{{ t('memories.filter.groupProject') }}</span>
          </span>
          <div class="k-facet-chips">
            <button
              v-for="p in view.projects.items"
              :key="`p:${p}`"
              type="button"
              class="k-chip font-mono"
              :class="{ 'is-active': project === p }"
              :aria-pressed="project === p"
              :title="p"
              @click="emit('update:project', toggleValue(project, p))"
            >
              <span class="k-truncate">{{ p }}</span>
            </button>
            <button
              v-if="view.projects.canFold"
              type="button"
              class="k-chip mfp-fold-btn"
              :aria-expanded="projectsExpanded"
              @click="projectsExpanded = !projectsExpanded"
            >
              {{
                projectsExpanded
                  ? t('memories.filter.collapse')
                  : t('memories.filter.expandRest', { count: view.projects.hiddenCount })
              }}
            </button>
          </div>
        </div>

        <div v-if="view.runtimes.length" class="k-facet-group">
          <span class="k-facet-label">
            <UIcon :name="icons.terminal" class="k-icon-13" aria-hidden="true" />
            <span>{{ t('memories.filter.groupRuntime') }}</span>
          </span>
          <div class="k-facet-chips">
            <button
              v-for="rt in view.runtimes"
              :key="`rt:${rt}`"
              type="button"
              class="k-chip"
              :class="{ 'is-active': runtime === rt }"
              :aria-pressed="runtime === rt"
              :title="runtimeName(rt)"
              @click="emit('update:runtime', toggleValue(runtime, rt))"
            >
              <RuntimeIcon :family="rt" :size="12" />
              <span class="k-truncate">{{ runtimeName(rt) }}</span>
            </button>
          </div>
        </div>

        <div v-if="view.envs.length" class="k-facet-group">
          <span class="k-facet-label">
            <UIcon :name="icons.env" class="k-icon-13" aria-hidden="true" />
            <span>{{ t('memories.filter.groupEnv') }}</span>
          </span>
          <div class="k-facet-chips">
            <button
              v-for="e in view.envs"
              :key="`e:${e}`"
              type="button"
              class="k-chip"
              :class="{ 'is-active': env === e }"
              :aria-pressed="env === e"
              :title="envDisplayName(e)"
              @click="emit('update:env', toggleValue(env, e))"
            >
              <span class="k-truncate">{{ envDisplayName(e) }}</span>
            </button>
          </div>
        </div>

        <div v-if="view.realms.length" class="k-facet-group">
          <span class="k-facet-label">
            <UIcon :name="icons.realm" class="k-icon-13" aria-hidden="true" />
            <span>{{ t('memories.filter.groupRealm') }}</span>
          </span>
          <div class="k-facet-chips">
            <button
              v-for="r in view.realms"
              :key="`r:${r}`"
              type="button"
              class="k-chip"
              :class="{ 'is-active': realm === r }"
              :aria-pressed="realm === r"
              :title="r"
              @click="emit('update:realm', toggleValue(realm, r))"
            >
              <span class="k-truncate">{{ r }}</span>
            </button>
          </div>
        </div>
      </template>

      <p v-else class="mfp-empty">{{ t('memories.filter.empty') }}</p>
    </div>
  </div>
</template>

<style scoped>
.mfp-search-row {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  padding: 0 12px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-bright);
}
.mfp-search-row:focus-within {
  border-bottom-color: var(--ui-rule);
}
.mfp-search-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 32px;
  border: 0;
  background: transparent;
  font-size: 13px;
  color: var(--ui-text-highlighted);
}
.mfp-search-input::placeholder {
  color: var(--ui-text-dimmed);
}
.mfp-search-input:focus {
  outline: none;
}
.mfp-search-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 22px;
  height: 22px;
  color: var(--ui-text-muted);
  cursor: pointer;
}
.mfp-search-clear:hover {
  color: var(--ui-text-highlighted);
}
.mfp-fold-btn {
  border-style: dashed;
  color: var(--ui-text-muted);
}
.mfp-empty {
  margin: 0;
  padding: 12px 0;
  text-align: center;
  font-size: 12px;
  color: var(--ui-text-dimmed);
}
@media (max-width: 767.98px) {
  .mfp-search-input {
    font-size: 16px;
  }
}
@media (pointer: coarse) {
  .mfp-search-clear {
    width: 36px;
    height: 36px;
  }
}
</style>
