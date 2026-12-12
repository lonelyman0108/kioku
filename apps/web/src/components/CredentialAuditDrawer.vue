<script setup lang="ts">
import type { CredentialMeta } from '@kioku/contracts'
import { computed } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'
import CredentialAuditSection from './CredentialAuditSection.vue'

const props = defineProps<{
  credential: CredentialMeta | null
}>()

const emit = defineEmits<{
  openAllLogs: []
}>()

const open = defineModel<boolean>('open', { required: true })

const drawerDescription = computed(() =>
  props.credential ? `${props.credential.label} · ${props.credential.slug}` : '',
)

function goAllLogs() {
  open.value = false
  emit('openAllLogs')
}
</script>

<template>
  <USlideover
    v-model:open="open"
    side="right"
    :title="t('settings.audit.credentialTitle')"
    :description="drawerDescription"
    :ui="{
      content: 'w-[min(94vw,640px)] max-w-[94vw] sm:max-w-[640px]',
      header: 'shrink-0',
      footer: 'border-t border-default bg-muted',
    }"
  >
    <template #body>
      <CredentialAuditSection v-if="open && credential" :slug="credential.slug" />
    </template>

    <template #footer>
      <UButton
        size="xs"
        color="neutral"
        variant="link"
        :trailing-icon="icons.arrowRight"
        class="px-0"
        @click="goAllLogs"
      >
        {{ t('settings.audit.viewAllCredentialLogs') }}
      </UButton>
    </template>
  </USlideover>
</template>
