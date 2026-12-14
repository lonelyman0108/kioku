<script lang="ts">
import {
  ENTRY_SORT_MODES,
  type EntryListSortMode,
  type EntrySortDirection,
  type EntrySortMode,
} from '@kioku/contracts'
import type { DropdownMenuItem } from '@nuxt/ui'

import { t } from '../i18n'
import { icons } from '../icons'

export function memorySortFieldLabel(mode: EntrySortMode): string {
  switch (mode) {
    case 'updated':
      return t('memories.list.sortFieldUpdated')
    case 'created':
      return t('memories.list.sortFieldCreated')
    case 'recalled':
      return t('memories.list.sortFieldRecalled')
    case 'chars':
      return t('memories.list.sortFieldChars')
  }
}

export function memorySortTriggerLabel(mode: EntryListSortMode, dir: EntrySortDirection): string {
  switch (mode) {
    case 'relevance':
      return t('memories.list.sortRelevance')
    case 'updated':
      return t(dir === 'desc' ? 'memories.list.sortUpdatedDesc' : 'memories.list.sortUpdatedAsc')
    case 'created':
      return t(dir === 'desc' ? 'memories.list.sortCreatedDesc' : 'memories.list.sortCreatedAsc')
    case 'recalled':
      return t(dir === 'desc' ? 'memories.list.sortRecalledDesc' : 'memories.list.sortRecalledAsc')
    case 'chars':
      return t(dir === 'desc' ? 'memories.list.sortCharsDesc' : 'memories.list.sortCharsAsc')
  }
}

export function memorySortIcon(mode: EntryListSortMode): string {
  switch (mode) {
    case 'relevance':
      return icons.sparkles
    case 'updated':
      return icons.clock
    case 'created':
      return icons.calendarClock
    case 'recalled':
      return icons.trigger
    case 'chars':
      return icons.plainField
  }
}

export function buildMemorySortMenuItems(
  current: EntryListSortMode,
  direction: EntrySortDirection,
  searching: boolean,
  handlers: {
    onSelectMode: (mode: EntryListSortMode) => void
    onSelectDirection: (dir: EntrySortDirection) => void
  },
): DropdownMenuItem[][] {
  const fieldOptions: DropdownMenuItem[] = ENTRY_SORT_MODES.map((mode) => ({
    type: 'checkbox',
    label: memorySortFieldLabel(mode),
    icon: memorySortIcon(mode),
    checked: current === mode,
    onSelect: () => handlers.onSelectMode(mode),
  }))

  const groups: DropdownMenuItem[][] = []

  if (searching) {
    groups.push([
      {
        type: 'checkbox',
        label: t('memories.list.sortRelevance'),
        icon: icons.sparkles,
        color: current === 'relevance' ? 'info' : undefined,
        checked: current === 'relevance',
        onSelect: () => handlers.onSelectMode('relevance'),
      },
    ])
  }

  groups.push(fieldOptions)

  if (current !== 'relevance') {
    groups.push([
      {
        type: 'checkbox',
        label: t('memories.list.sortDirDesc'),
        icon: icons.down,
        checked: direction === 'desc',
        onSelect: () => handlers.onSelectDirection('desc'),
      },
      {
        type: 'checkbox',
        label: t('memories.list.sortDirAsc'),
        icon: icons.up,
        checked: direction === 'asc',
        onSelect: () => handlers.onSelectDirection('asc'),
      },
    ])
  }

  return groups
}
</script>

<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    modelValue: EntryListSortMode
    direction: EntrySortDirection
    searching?: boolean
  }>(),
  {
    searching: false,
  },
)

const emit = defineEmits<{
  selectMode: [mode: EntryListSortMode]
  selectDirection: [dir: EntrySortDirection]
}>()

const open = defineModel<boolean>('open', { default: false })

const isRelevance = computed(() => props.modelValue === 'relevance')

const triggerIcon = computed(() => memorySortIcon(props.modelValue))

const triggerLabel = computed(() => memorySortTriggerLabel(props.modelValue, props.direction))

const menuItems = computed<DropdownMenuItem[][]>(() =>
  buildMemorySortMenuItems(props.modelValue, props.direction, props.searching, {
    onSelectMode: (mode) => emit('selectMode', mode),
    onSelectDirection: (dir) => emit('selectDirection', dir),
  }),
)
</script>

<template>
  <UDropdownMenu
    v-model:open="open"
    size="xs"
    :items="menuItems"
    :content="{ align: 'end', sideOffset: 4 }"
    :ui="{ content: 'min-w-32' }"
  >
    <UButton
      type="button"
      size="xs"
      :color="isRelevance ? 'info' : 'neutral'"
      variant="ghost"
      :icon="triggerIcon"
      :trailing-icon="icons.chevronDown"
      :label="triggerLabel"
      :aria-label="t('memories.list.sortAria')"
      class="shrink-0 whitespace-nowrap"
    />
  </UDropdownMenu>
</template>
