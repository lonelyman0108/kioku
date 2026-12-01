<script setup lang="ts">
import type { ReorganizeSuggestionsResponse } from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQueryClient } from '@tanstack/vue-query'
import { ref } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { t } from '../i18n'
import { icons } from '../icons'
import { formatReorganizeToast } from '../organizeTriggers'
import ConsequenceModal from './ConsequenceModal.vue'

const props = withDefaults(
  defineProps<{
    pendingCount: number
    hasChatModel: boolean
    disabled?: boolean
    beforeOpen?: () => Promise<boolean>
  }>(),
  {
    disabled: false,
    beforeOpen: undefined,
  },
)

const emit = defineEmits<{
  reorganized: [res: ReorganizeSuggestionsResponse]
}>()

const toast = useToast()
const queryClient = useQueryClient()

const confirmOpen = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)

async function openConfirm() {
  if (props.pendingCount <= 0 || !props.hasChatModel || props.disabled || busy.value) return
  if (props.beforeOpen && !(await props.beforeOpen())) return
  error.value = null
  confirmOpen.value = true
}

async function confirmReorganizeAll() {
  if (busy.value || props.pendingCount <= 0 || !props.hasChatModel) return
  busy.value = true
  error.value = null
  try {
    const res = await api.reorganizeSuggestions({ all: true })
    confirmOpen.value = false
    emit('reorganized', res)
    await queryClient.invalidateQueries({ queryKey: ['inbox'] })
    toast.add(formatReorganizeToast(res, false))
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : t('organize.inbox.toastReorganizeFailed')
  } finally {
    busy.value = false
  }
}

defineExpose({ openConfirm, confirmReorganizeAll, isConfirmOpen: () => confirmOpen.value })
</script>

<template>
  <UButton
    v-if="pendingCount > 0 && hasChatModel"
    size="xs"
    color="neutral"
    variant="ghost"
    :icon="icons.refresh"
    :loading="busy"
    :disabled="disabled || busy"
    class="shrink-0 whitespace-nowrap"
    @click="openConfirm"
  >
    {{ t('organize.inbox.reorganizeAll') }}
  </UButton>

  <ConsequenceModal
    :open="confirmOpen"
    tone="primary"
    :title="t('organize.inbox.confirmReorganizeAllTitle', { count: pendingCount })"
    :title-icon="icons.refresh"
    :consequences="[
      t('organize.inbox.confirmReorganizeAllConsequence1', { count: pendingCount }),
      t('organize.inbox.confirmReorganizeAllConsequence2'),
    ]"
    :action="t('organize.inbox.actionStartReorganize')"
    :action-icon="icons.refresh"
    :busy="busy"
    :error="error"
    @confirm="confirmReorganizeAll"
    @close="((confirmOpen = false), (error = null))"
  />
</template>
