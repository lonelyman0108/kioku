<script setup lang="ts">
import type { ImportPreviewResponse } from '@kioku/contracts'

import { t } from '../i18n'
import { icons } from '../icons'

type TransferPreviewCredential = ImportPreviewResponse['credentials'][number]

defineProps<{
  credentials: readonly TransferPreviewCredential[]
  busy: boolean
  isChecked: (slug: string) => boolean
}>()

const emit = defineEmits<{
  toggle: [slug: string]
}>()
</script>

<template>
  <div v-if="credentials.length" class="space-y-2 border-t border-default pt-3">
    <div class="space-y-0.5">
      <p class="cred-preview-heading">
        <UIcon :name="icons.credentials" class="k-icon-13" aria-hidden="true" />
        <span>{{ t('settings.transfer.credPreviewHeading') }}</span>
      </p>
      <p class="text-xs text-muted">{{ t('settings.transfer.credPreviewLead') }}</p>
    </div>
    <ul class="cred-preview-list">
      <li
        v-for="cred in credentials"
        :key="cred.slug"
        class="cred-preview-row"
        :class="{ muted: cred.exists }"
      >
        <label class="cred-row-check">
          <UCheckbox
            :model-value="!cred.exists && isChecked(cred.slug)"
            :disabled="cred.exists || busy"
            :aria-label="t('settings.transfer.importCredAria', { slug: cred.slug })"
            class="cred-row-box"
            @click.stop
            @update:model-value="emit('toggle', cred.slug)"
          />
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <code class="min-w-0 font-mono text-xs font-medium wrap-anywhere" :title="cred.slug">
                {{ cred.slug }}
              </code>
              <span class="min-w-0 text-sm wrap-anywhere" :title="cred.label">{{
                cred.label
              }}</span>
              <span v-if="cred.exists" class="k-tag is-warn">
                <UIcon :name="icons.revoked" class="k-icon-11" aria-hidden="true" />
                <span>{{ t('settings.transfer.credExistsTag') }}</span>
              </span>
              <span v-else class="k-tag is-ok">
                <UIcon :name="icons.lock" class="k-icon-11" aria-hidden="true" />
                <span>{{ t('settings.transfer.credWillImportTag') }}</span>
              </span>
              <span
                v-for="r in cred.allowedRealms ?? []"
                :key="r"
                class="k-meta-kv text-muted"
                :title="t('settings.transfer.tagRealm', { name: r })"
              >
                {{ t('settings.transfer.tagRealm', { name: r }) }}
              </span>
            </div>
            <p v-if="cred.description" class="text-xs text-muted wrap-anywhere">
              {{ cred.description }}
            </p>
          </div>
        </label>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.cred-preview-heading {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.cred-preview-list {
  max-height: 460px;
  overflow-y: auto;
  border-top: 1px solid var(--ui-border);
  border-bottom: 1px solid var(--ui-border);
}
.cred-preview-row {
  border-bottom: 1px solid var(--ui-border);
}
.cred-preview-row:last-child {
  border-bottom: none;
}
.cred-preview-row.muted {
  opacity: 0.6;
}
.cred-row-check {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 4px;
  cursor: pointer;
}
.cred-row-box {
  margin-top: 2px;
  flex: none;
}
@media (pointer: coarse) {
  .cred-row-check {
    min-height: 44px;
  }
}
</style>
