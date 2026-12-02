<script setup lang="ts">
import type { DreamSuggestionView } from '@kioku/contracts'

import { t } from '../i18n'
import { icons } from '../icons'
import { entryRoute } from '../routes'
import NoteLine from './ui/NoteLine.vue'

type SecretWarning = NonNullable<DreamSuggestionView['secretWarnings']>[number]

withDefaults(
  defineProps<{
    warnings: readonly SecretWarning[]
    summaryText: string
    baseShortId?: string | null
    isDistillEpisode: boolean
    canOpenEditor: boolean
    collapsible?: boolean
    toggleLabel?: string
  }>(),
  {
    baseShortId: null,
    collapsible: false,
    toggleLabel: '',
  },
)

const expanded = defineModel<boolean>('expanded', { default: false })
const emit = defineEmits<{ openEditor: [] }>()
</script>

<template>
  <NoteLine v-if="warnings.length" tone="warning" flush :icon="icons.shieldAlert">
    {{ summaryText }}
    <template v-if="!collapsible || expanded" #detail>
      <span class="secret-warn-list">
        <span v-for="(w, idx) in warnings" :key="idx" class="secret-warn-item">
          <span class="secret-warn-label">{{ w.label }}</span>
          <span v-if="w.location" class="secret-warn-loc">{{ w.location }}</span>
          <code
            v-if="w.maskedSnippet"
            class="k-tag secret-warn-snippet font-mono"
            :title="w.maskedSnippet"
          >
            {{ w.maskedSnippet }}
          </code>
        </span>
      </span>
    </template>
    <template #actions>
      <UButton
        v-if="collapsible"
        size="xs"
        color="neutral"
        variant="ghost"
        :icon="expanded ? icons.chevronUp : icons.chevronDown"
        @click="expanded = !expanded"
      >
        {{ toggleLabel }}
      </UButton>
      <UButton
        v-if="canOpenEditor"
        size="xs"
        color="neutral"
        variant="outline"
        :icon="icons.edit"
        @click="emit('openEditor')"
      >
        {{
          t(isDistillEpisode ? 'organize.card.editAndReplace' : 'organize.card.editAndSaveSecret')
        }}
      </UButton>
      <UButton
        v-else-if="baseShortId && !isDistillEpisode"
        size="xs"
        color="neutral"
        variant="outline"
        :icon="icons.promote"
        :to="entryRoute(baseShortId)"
      >
        {{ t('organize.card.viewOriginal') }}
      </UButton>
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
        :icon="icons.credentials"
        :to="{ name: 'credentials', query: { new: '1' } }"
      >
        {{ t('organize.card.newCredential') }}
      </UButton>
    </template>
  </NoteLine>
</template>

<style scoped>
.secret-warn-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 4px;
}
.secret-warn-item {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  font-size: 12px;
}
.secret-warn-label {
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.secret-warn-loc {
  color: var(--ui-text-muted);
}
.secret-warn-snippet {
  max-width: 100%;
  overflow-wrap: anywhere;
  white-space: normal;
}
@media (max-height: 760px), (max-width: 767.98px) {
  .secret-warn-list {
    flex-direction: row;
    flex-wrap: wrap;
    gap: 4px 10px;
    margin-top: 2px;
  }
}
</style>
