<script lang="ts">
export interface ProjectRailItem {
  slug: string
  count?: number
}

// 按关键词大小写不敏感过滤项目列表，保留后端传入的活跃度顺序
export function filterProjectPickerItems(
  projects: readonly ProjectRailItem[],
  query: string,
): ProjectRailItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...projects]
  return projects.filter((item) => item.slug.toLowerCase().includes(q))
}

// 键盘上下循环移动高亮索引
export function stepPickerHighlight(current: number, delta: 1 | -1, length: number): number {
  if (length <= 0) return -1
  if (current < 0 || current >= length) return delta > 0 ? 0 : length - 1
  return (current + delta + length) % length
}

// 计算弹层打开或关键词变化时的默认高亮索引：输入搜索词时始终落到首个匹配项，空词时定位当前选中项
export function resolvePickerHighlight(
  items: readonly ProjectRailItem[],
  query: string,
  selected: string | null,
): number {
  if (!items.length) return -1
  if (query.trim()) return 0
  if (selected) {
    const idx = items.findIndex((item) => item.slug === selected)
    if (idx >= 0) return idx
  }
  return 0
}
</script>

<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'
import { isImeComposing } from '../keyboard'

const props = defineProps<{
  projects: readonly ProjectRailItem[]
  selected: string | null
}>()

const emit = defineEmits<{
  select: [slug: string | null]
}>()

const open = ref(false)
const query = ref('')
const highlightedIndex = ref(0)
const inputRef = ref<HTMLInputElement | null>(null)
const listboxId = useId()

const filteredItems = computed(() => filterProjectPickerItems(props.projects, query.value))

const activeOptionId = computed(() =>
  open.value && highlightedIndex.value >= 0 && highlightedIndex.value < filteredItems.value.length
    ? `${listboxId}-opt-${highlightedIndex.value}`
    : undefined,
)

const popoverContent = {
  side: 'right' as const,
  align: 'end' as const,
  sideOffset: 6,
  collisionPadding: 8,
  onOpenAutoFocus: (event: Event) => {
    event.preventDefault()
    inputRef.value?.focus()
  },
}

function scrollHighlightedIntoView() {
  void nextTick(() => {
    const id = activeOptionId.value
    if (!id || typeof document === 'undefined') return
    document.getElementById(id)?.scrollIntoView({ block: 'nearest' })
  })
}

function pickProject(slug: string) {
  emit('select', props.selected === slug ? null : slug)
  open.value = false
}

function clearQuery() {
  query.value = ''
  inputRef.value?.focus()
}

function onKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return

  if (event.key === 'ArrowDown') {
    event.preventDefault()
    highlightedIndex.value = stepPickerHighlight(
      highlightedIndex.value,
      1,
      filteredItems.value.length,
    )
    scrollHighlightedIntoView()
    return
  }

  if (event.key === 'ArrowUp') {
    event.preventDefault()
    highlightedIndex.value = stepPickerHighlight(
      highlightedIndex.value,
      -1,
      filteredItems.value.length,
    )
    scrollHighlightedIntoView()
    return
  }

  if (event.key === 'Enter') {
    const picked = filteredItems.value[highlightedIndex.value]
    if (!picked) return
    event.preventDefault()
    pickProject(picked.slug)
    return
  }

  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    open.value = false
  }
}

watch(open, async (isOpen) => {
  if (!isOpen) {
    query.value = ''
    highlightedIndex.value = -1
    return
  }
  query.value = ''
  highlightedIndex.value = resolvePickerHighlight(props.projects, '', props.selected)
  await nextTick()
  inputRef.value?.focus()
  scrollHighlightedIntoView()
})

watch(query, (nextQuery) => {
  if (!open.value) return
  highlightedIndex.value = resolvePickerHighlight(filteredItems.value, nextQuery, props.selected)
  scrollHighlightedIntoView()
})

watch(filteredItems, (list) => {
  if (!open.value) return
  if (!list.length) {
    highlightedIndex.value = -1
  } else if (highlightedIndex.value < 0 || highlightedIndex.value >= list.length) {
    highlightedIndex.value = 0
  }
})
</script>

<template>
  <UPopover v-model:open="open" :content="popoverContent" :ui="{ content: 'p-0' }">
    <button
      type="button"
      class="k-tree-item project-more-btn"
      :aria-expanded="open"
      aria-haspopup="listbox"
    >
      <span class="k-tree-lead">
        <UIcon :name="icons.search" class="k-icon-14 k-icon-muted" aria-hidden="true" />
        <span class="k-truncate">
          {{ t('memories.projectPicker.moreButton', { count: projects.length }) }}
        </span>
      </span>
    </button>

    <template #content>
      <div class="k-popover project-picker-popover">
        <div class="picker-search-bar">
          <UIcon :name="icons.search" class="k-icon-13 k-icon-muted" aria-hidden="true" />
          <input
            ref="inputRef"
            v-model="query"
            type="text"
            class="picker-search-input"
            :placeholder="t('memories.projectPicker.searchPlaceholder')"
            autocomplete="off"
            spellcheck="false"
            role="combobox"
            :aria-label="t('memories.projectPicker.searchAria')"
            aria-autocomplete="list"
            :aria-expanded="open"
            :aria-controls="listboxId"
            :aria-activedescendant="activeOptionId"
            @keydown="onKeydown"
          />
          <button
            v-if="query"
            type="button"
            class="picker-clear-btn"
            :aria-label="t('memories.filter.clearSearchAria')"
            @mousedown.prevent
            @click="clearQuery"
          >
            <UIcon :name="icons.cancel" class="k-icon-12" aria-hidden="true" />
          </button>
        </div>

        <div
          v-if="filteredItems.length > 0"
          :id="listboxId"
          class="picker-list"
          role="listbox"
          :aria-label="t('memories.projectPicker.listAria')"
        >
          <button
            v-for="(item, idx) in filteredItems"
            :id="`${listboxId}-opt-${idx}`"
            :key="item.slug"
            type="button"
            role="option"
            class="picker-option"
            :class="{
              'is-selected': item.slug === selected,
              'is-highlighted': idx === highlightedIndex && item.slug !== selected,
            }"
            :aria-selected="item.slug === selected"
            @mouseenter="highlightedIndex = idx"
            @mousedown.prevent
            @click="pickProject(item.slug)"
          >
            <span class="k-tree-lead">
              <UIcon :name="icons.project" class="k-icon-13 k-icon-muted" aria-hidden="true" />
              <span class="k-truncate font-mono picker-slug">{{ item.slug }}</span>
            </span>
            <span v-if="item.count !== undefined" class="k-count">{{ item.count }}</span>
          </button>
        </div>

        <div v-else class="picker-empty">{{ t('memories.projectPicker.empty') }}</div>
      </div>
    </template>
  </UPopover>
</template>

<style scoped>
.project-more-btn {
  color: var(--ui-text-muted);
}
.project-picker-popover {
  width: min(17.5rem, calc(100vw - 2rem));
  padding: 6px;
  gap: 6px;
}
.picker-search-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 0 8px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-bright);
}
.picker-search-bar:focus-within {
  border-bottom-color: var(--ui-rule);
}
.picker-search-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 30px;
  border: 0;
  background: transparent;
  font-size: 13px;
  color: var(--ui-text-highlighted);
}
.picker-search-input::placeholder {
  color: var(--ui-text-dimmed);
}
.picker-search-input:focus {
  outline: none;
}
.picker-clear-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 22px;
  height: 22px;
  color: var(--ui-text-muted);
  cursor: pointer;
}
.picker-clear-btn:hover {
  color: var(--ui-text-highlighted);
}
.picker-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  max-height: 260px;
  overflow-y: auto;
}
.picker-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 30px;
  padding: 4px 8px;
  font-size: 12.5px;
  color: var(--ui-text-toned);
  text-align: left;
  cursor: pointer;
}
.picker-option:hover,
.picker-option.is-highlighted {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
}
.picker-option.is-selected {
  background: var(--ui-selected);
  color: var(--ui-on-selected);
  font-weight: 600;
}
.picker-option.is-selected .k-icon-muted {
  color: var(--ui-on-selected);
}
.picker-option.is-selected .k-count {
  color: var(--ui-on-selected-muted);
}
.picker-slug {
  font-size: 12.5px;
}
.picker-empty {
  padding: 14px 8px;
  text-align: center;
  font-size: 12px;
  color: var(--ui-text-dimmed);
}
@media (max-width: 767.98px) {
  .picker-search-input {
    font-size: 16px;
  }
}
@media (pointer: coarse) {
  .picker-option {
    min-height: 36px;
    padding: 6px 8px;
  }
  .picker-clear-btn {
    width: 36px;
    height: 36px;
  }
}
</style>
