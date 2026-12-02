<script setup lang="ts">
import { t } from '../i18n'
import { icons } from '../icons'
import EmptyState from './ui/EmptyState.vue'

defineProps<{
  shortId: string
}>()

const emit = defineEmits<{
  goPrevious: []
  openHygiene: []
}>()
</script>

<template>
  <div class="flex flex-1 items-center justify-center p-6">
    <EmptyState
      :icon="icons.brokenLink"
      :title="t('memories.editor.notFoundTitle')"
      :description="t('memories.editor.notFoundDesc', { shortId })"
    >
      <template #actions>
        <UButton size="sm" :icon="icons.back" @click="emit('goPrevious')">
          {{ t('memories.editor.backToPrevious') }}
        </UButton>
        <UButton
          size="sm"
          color="neutral"
          variant="outline"
          :icon="icons.shieldCheck"
          @click="emit('openHygiene')"
        >
          {{ t('memories.editor.openHygieneCheck') }}
        </UButton>
      </template>
    </EmptyState>
  </div>
</template>
