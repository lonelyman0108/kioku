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
</script>

<script setup lang="ts">
import { computed, ref } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'

interface ProjectMenuItem extends ProjectRailItem {
  label: string
  onSelect: (event: Event) => void
}

const props = defineProps<{
  projects: readonly ProjectRailItem[]
  selected: string | null
}>()

const emit = defineEmits<{
  select: [slug: string | null]
}>()

const open = ref(false)
const searchTerm = ref('')

function pickProject(slug: string) {
  emit('select', props.selected === slug ? null : slug)
  searchTerm.value = ''
  open.value = false
}

const menuItems = computed<ProjectMenuItem[]>(() =>
  filterProjectPickerItems(props.projects, searchTerm.value).map((item) => ({
    ...item,
    label: item.slug,
    onSelect: (event: Event) => {
      event.preventDefault()
      pickProject(item.slug)
    },
  })),
)

const searchInputProps = computed(() => ({
  placeholder: t('memories.projectPicker.searchPlaceholder'),
  icon: icons.search,
  'aria-label': t('memories.projectPicker.searchAria'),
  ui: { base: 'max-sm:text-base/5' },
}))

const contentProps = {
  side: 'right' as const,
  align: 'end' as const,
  sideOffset: 6,
  collisionPadding: 8,
}
</script>

<template>
  <USelectMenu
    v-model:open="open"
    v-model:search-term="searchTerm"
    :model-value="selected ?? undefined"
    :items="menuItems"
    value-key="slug"
    label-key="label"
    ignore-filter
    loop
    variant="none"
    size="sm"
    :trailing="false"
    :selected-icon="icons.check"
    :search-input="searchInputProps"
    :content="contentProps"
    :ui="{
      base: 'k-tree-item text-muted hover:text-highlighted w-full justify-start px-2 py-1 text-[13px]/[1.4]',
      content: 'w-[min(17.5rem,calc(100vw-2rem))]',
    }"
  >
    <template #default>
      <span class="k-tree-lead">
        <UIcon :name="icons.search" class="k-icon-14 k-icon-muted" aria-hidden="true" />
        <span class="k-truncate">
          {{ t('memories.projectPicker.moreButton', { count: projects.length }) }}
        </span>
      </span>
    </template>

    <template #item-leading>
      <UIcon :name="icons.project" class="k-icon-13 k-icon-muted" aria-hidden="true" />
    </template>

    <template #item-label="{ item }">
      <span class="k-truncate font-mono picker-slug">{{ item.slug }}</span>
    </template>

    <template #item-trailing="{ item }">
      <span v-if="item.count !== undefined" class="k-count">{{ item.count }}</span>
    </template>

    <template #empty>
      {{ t('memories.projectPicker.empty') }}
    </template>
  </USelectMenu>
</template>

<style scoped>
.picker-slug {
  font-size: 12.5px;
}
</style>
