<script lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'

import {
  CREDENTIAL_SORT_MODES,
  type CredentialSortDirection,
  type CredentialSortMode,
  type EffectiveCredentialSortMode,
} from '../credentials'
import { t } from '../i18n'
import { icons } from '../icons'

export function credentialSortFieldLabel(mode: CredentialSortMode): string {
  switch (mode) {
    case 'updated':
      return t('credentials.sort.fieldUpdated')
    case 'used':
      return t('credentials.sort.fieldUsed')
    case 'slug':
      return t('credentials.sort.fieldSlug')
  }
}

export function credentialSortTriggerLabel(
  mode: EffectiveCredentialSortMode,
  dir: CredentialSortDirection,
): string {
  switch (mode) {
    case 'relevance':
      return t('credentials.sort.relevance')
    case 'updated':
      return t(dir === 'desc' ? 'credentials.sort.updatedDesc' : 'credentials.sort.updatedAsc')
    case 'used':
      return t(dir === 'desc' ? 'credentials.sort.usedDesc' : 'credentials.sort.usedAsc')
    case 'slug':
      return t(dir === 'asc' ? 'credentials.sort.slugAsc' : 'credentials.sort.slugDesc')
  }
}

export function credentialSortTriggerIcon(
  mode: EffectiveCredentialSortMode,
  dir: CredentialSortDirection,
): string {
  switch (mode) {
    case 'relevance':
      return icons.sparkles
    case 'updated':
      return icons.clock
    case 'used':
      return icons.history
    case 'slug':
      return dir === 'desc' ? icons.sortZA : icons.sortAZ
  }
}

export function buildCredentialSortMenuItems(
  current: EffectiveCredentialSortMode,
  direction: CredentialSortDirection,
  searching: boolean,
  handlers: {
    onSelectMode: (mode: EffectiveCredentialSortMode) => void
    onSelectDirection: (dir: CredentialSortDirection) => void
  },
): DropdownMenuItem[][] {
  const fieldOptions: DropdownMenuItem[] = CREDENTIAL_SORT_MODES.map((mode) => ({
    type: 'checkbox',
    label: credentialSortFieldLabel(mode),
    icon:
      mode === 'slug' && current === 'slug' && direction === 'desc'
        ? icons.sortZA
        : credentialSortTriggerIcon(mode, 'asc'),
    checked: current === mode,
    onSelect: () => handlers.onSelectMode(mode),
  }))

  const groups: DropdownMenuItem[][] = []

  if (searching) {
    groups.push([
      {
        type: 'checkbox',
        label: t('credentials.sort.relevance'),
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
        label: t('credentials.sort.dirDesc'),
        icon: icons.down,
        checked: direction === 'desc',
        onSelect: () => handlers.onSelectDirection('desc'),
      },
      {
        type: 'checkbox',
        label: t('credentials.sort.dirAsc'),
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
    modelValue: EffectiveCredentialSortMode
    direction: CredentialSortDirection
    searching?: boolean
  }>(),
  {
    searching: false,
  },
)

const emit = defineEmits<{
  selectMode: [mode: EffectiveCredentialSortMode]
  selectDirection: [dir: CredentialSortDirection]
}>()

const open = defineModel<boolean>('open', { default: false })

const isRelevance = computed(() => props.modelValue === 'relevance')

const triggerIcon = computed(() => credentialSortTriggerIcon(props.modelValue, props.direction))

const triggerLabel = computed(() => credentialSortTriggerLabel(props.modelValue, props.direction))

const menuItems = computed<DropdownMenuItem[][]>(() =>
  buildCredentialSortMenuItems(props.modelValue, props.direction, props.searching, {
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
      :aria-label="t('credentials.sort.aria', { current: triggerLabel })"
      class="shrink-0 whitespace-nowrap"
    />
  </UDropdownMenu>
</template>
