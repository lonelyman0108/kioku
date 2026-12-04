<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'
import { settingsRoute } from '../routes'
import {
  readStoredBoolean,
  subscribeStoredString,
  UI_STORAGE_KEYS,
  writeStoredBoolean,
  writeStoredString,
} from '../uiState'
import NoteLine from './ui/NoteLine.vue'

const props = defineProps<{
  meLoaded: boolean
  hasChatModel: boolean
  hasEmbeddingModel: boolean
}>()

const dismissed = ref(readStoredBoolean(UI_STORAGE_KEYS.modelsNoticeDismissed, false))
const stopSync = subscribeStoredString(UI_STORAGE_KEYS.modelsNoticeDismissed, () => {
  dismissed.value = readStoredBoolean(UI_STORAGE_KEYS.modelsNoticeDismissed, false)
})
onBeforeUnmount(stopSync)

watch(
  () => props.meLoaded && (props.hasChatModel || props.hasEmbeddingModel),
  (hasAnyModel) => {
    if (hasAnyModel) {
      dismissed.value = false
      writeStoredString(UI_STORAGE_KEYS.modelsNoticeDismissed, null)
    }
  },
  { immediate: true },
)

const visible = computed(
  () => props.meLoaded && !props.hasChatModel && !props.hasEmbeddingModel && !dismissed.value,
)

function dismiss() {
  dismissed.value = true
  writeStoredBoolean(UI_STORAGE_KEYS.modelsNoticeDismissed, true)
}
</script>

<template>
  <div v-if="visible" class="k-frame-1840 shrink-0 border-b border-default bg-muted px-4 py-1.5">
    <NoteLine tone="warning" flush>
      {{ t('memories.page.noModelsNotice') }}
      <template #actions>
        <UButton
          size="xs"
          color="primary"
          variant="outline"
          :icon="icons.models"
          :to="settingsRoute('models')"
        >
          {{ t('memories.page.goConfigModels') }}
        </UButton>
        <UButton size="xs" color="neutral" variant="ghost" :icon="icons.cancel" @click="dismiss">
          {{ t('memories.page.dismissModelsNotice') }}
        </UButton>
      </template>
    </NoteLine>
  </div>
</template>
