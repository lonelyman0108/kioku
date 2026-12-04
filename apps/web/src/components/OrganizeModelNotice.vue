<script setup lang="ts">
import { t } from '../i18n'
import { icons } from '../icons'
import { settingsRoute } from '../routes'
import NoteLine from './ui/NoteLine.vue'

withDefaults(
  defineProps<{
    meLoaded: boolean
    hasChatModel: boolean
    hasEmbeddingModel: boolean
    modelConfigTab?: 'models' | 'routing'
  }>(),
  { modelConfigTab: 'routing' },
)
</script>

<template>
  <NoteLine v-if="meLoaded && !hasChatModel" tone="warning" flush>
    {{ t('organize.inbox.noChatModelNote') }}
    <template #actions>
      <UButton
        size="xs"
        color="neutral"
        variant="outline"
        :icon="modelConfigTab === 'models' ? icons.models : icons.sliders"
        :to="settingsRoute(modelConfigTab)"
      >
        {{
          modelConfigTab === 'models'
            ? t('organize.actions.goToModels')
            : t('organize.actions.goToRouting')
        }}
      </UButton>
    </template>
  </NoteLine>
  <NoteLine v-else-if="meLoaded && hasChatModel && !hasEmbeddingModel" tone="neutral" flush>
    {{ t('organize.inbox.noEmbeddingModelNote') }}
    <template #actions>
      <UButton
        size="xs"
        color="neutral"
        variant="outline"
        :icon="icons.sliders"
        :to="settingsRoute('routing')"
      >
        {{ t('organize.actions.goToConfigModels') }}
      </UButton>
    </template>
  </NoteLine>
</template>
