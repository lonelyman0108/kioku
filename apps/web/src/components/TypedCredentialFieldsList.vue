<script setup lang="ts">
import {
  CREDENTIAL_FIELD_LABEL_MAX,
  CREDENTIAL_FIELDS_MAX,
  type CredentialFieldMeta,
  type ExtractCredentialMode,
} from '@kioku/contracts'
import { computed } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'
import { buildSlotOptions, SLOT_CHOICE_NEW } from './credentialCaptureShared'
import type { CaptureAssignRow } from './typedCredentialCaptureModel'

const props = defineProps<{
  rows: CaptureAssignRow[]
  mode: ExtractCredentialMode
  existingFields: readonly CredentialFieldMeta[]
}>()

const emit = defineEmits<{
  addField: []
  removeField: [uid: string]
  toggleInclude: [uid: string, checked: boolean]
  selectSlot: [row: CaptureAssignRow, slot: string]
}>()

const activeRows = computed(() => props.rows.filter((r) => r.include))
const skippedRows = computed(() => props.rows.filter((r) => !r.include))

const existingFieldSet = computed(
  () => new Set(props.existingFields.map((f) => f.name.toLowerCase())),
)

const slotOptions = computed(() => buildSlotOptions(props.existingFields))

function isRowOverwriteSlot(row: CaptureAssignRow): boolean {
  return (
    props.mode === 'update' && props.existingFields.length > 0 && row.slotChoice !== SLOT_CHOICE_NEW
  )
}

function isRowOverwriting(row: CaptureAssignRow): boolean {
  if (props.mode !== 'update') return false
  if (isRowOverwriteSlot(row)) return true
  const clean = row.targetField.trim().toLowerCase()
  return Boolean(clean && existingFieldSet.value.has(clean))
}

function fieldAria(row: CaptureAssignRow): string {
  return t('credentials.form.fieldValueAria', {
    field: row.targetField || row.sourceField || t('credentials.form.fieldFallbackName'),
  })
}
</script>

<template>
  <div class="fields-block">
    <div class="sec-head">
      <span class="sec-title">
        {{
          mode === 'create'
            ? t('credentials.typedCapture.fieldsHeading')
            : t('organize.extract.pendingFieldsHeading')
        }}
      </span>
      <UButton
        type="button"
        size="xs"
        color="neutral"
        variant="outline"
        :icon="icons.add"
        :disabled="rows.length >= CREDENTIAL_FIELDS_MAX"
        @click="emit('addField')"
      >
        {{ t('credentials.form.addField') }}
      </UButton>
    </div>

    <div class="kv-list">
      <div
        v-for="row in activeRows"
        :key="row.uid"
        class="kv-card"
        :class="{ 'is-overwrite': isRowOverwriting(row) }"
      >
        <div v-if="mode === 'update'" class="kv-card-bar">
          <span class="kv-card-bar-label">{{ t('organize.extract.assignToLabel') }}</span>
          <USelect
            :model-value="row.slotChoice"
            :items="slotOptions"
            value-key="value"
            size="xs"
            :aria-label="t('organize.extract.assignToLabel')"
            class="kv-slot-select font-mono"
            @update:model-value="(v) => emit('selectSlot', row, String(v ?? SLOT_CHOICE_NEW))"
          />
          <span v-if="isRowOverwriting(row)" class="k-tag is-warn">
            <UIcon :name="icons.warning" class="k-icon-12" aria-hidden="true" />
            <span>{{ t('organize.extract.statusOverwrite') }}</span>
          </span>
          <span v-else class="k-tag is-ok">
            <UIcon :name="icons.add" class="k-icon-12" aria-hidden="true" />
            <span>{{ t('organize.extract.statusNewField') }}</span>
          </span>
          <UButton
            v-if="rows.length > 1 && row.sourceField !== null"
            type="button"
            size="xs"
            color="neutral"
            variant="ghost"
            class="shrink-0 whitespace-nowrap"
            @click="emit('toggleInclude', row.uid, false)"
          >
            {{ t('organize.extract.skipField') }}
          </UButton>
          <UButton
            v-else-if="rows.length > 1 && row.sourceField === null"
            type="button"
            size="xs"
            color="error"
            variant="ghost"
            :icon="icons.remove"
            class="shrink-0 whitespace-nowrap"
            @click="emit('removeField', row.uid)"
          >
            {{ t('credentials.typedCapture.removeField') }}
          </UButton>
        </div>

        <div class="kv-card-body">
          <div v-if="!isRowOverwriteSlot(row)" class="kv-meta-grid">
            <UFormField
              :label="
                mode === 'update'
                  ? t('organize.extract.newFieldKeyLabel')
                  : t('organize.extract.fieldKeyLabel')
              "
              required
            >
              <UInput
                v-model="row.targetField"
                size="xs"
                maxlength="64"
                :placeholder="t('organize.extract.fieldKeyPlaceholder')"
                class="w-full font-mono"
                autocomplete="off"
                spellcheck="false"
              />
            </UFormField>

            <UFormField :label="t('organize.extract.displayLabelOptional')">
              <UInput
                v-model="row.displayLabel"
                size="xs"
                :maxlength="CREDENTIAL_FIELD_LABEL_MAX"
                :placeholder="t('organize.extract.displayLabelPlaceholder')"
                class="w-full"
              />
            </UFormField>

            <div class="kv-inline-actions">
              <UButton
                type="button"
                size="xs"
                color="neutral"
                variant="outline"
                :icon="row.secret ? icons.lock : icons.reveal"
                :title="t('organize.extract.toggleSecretTitle')"
                class="shrink-0 whitespace-nowrap"
                @click="row.secret = !row.secret"
              >
                {{
                  row.secret
                    ? t('credentials.typedCapture.secretBadge')
                    : t('credentials.typedCapture.plainBadge')
                }}
              </UButton>
              <UButton
                v-if="mode === 'create' && rows.length > 1 && row.sourceField !== null"
                type="button"
                size="xs"
                color="neutral"
                variant="ghost"
                class="shrink-0 whitespace-nowrap"
                @click="emit('toggleInclude', row.uid, false)"
              >
                {{ t('organize.extract.skipField') }}
              </UButton>
              <UButton
                v-else-if="mode === 'create' && rows.length > 1 && row.sourceField === null"
                type="button"
                size="xs"
                color="error"
                variant="ghost"
                :icon="icons.remove"
                class="shrink-0 whitespace-nowrap"
                @click="emit('removeField', row.uid)"
              >
                {{ t('credentials.typedCapture.removeField') }}
              </UButton>
            </div>
          </div>

          <UFormField
            :label="
              mode === 'update'
                ? t('organize.extract.writeValueLabel')
                : t('organize.extract.fieldValueLabel')
            "
            required
          >
            <UTextarea
              v-if="row.multiline"
              v-model="row.value"
              :rows="3"
              :placeholder="t('credentials.form.fieldValuePlaceholder')"
              :aria-label="fieldAria(row)"
              class="w-full font-mono"
              autocomplete="off"
              spellcheck="false"
            />
            <div v-else class="k-input-row">
              <UInput
                v-model="row.value"
                size="xs"
                :type="row.secret && !row.revealed ? 'password' : 'text'"
                :placeholder="t('credentials.form.fieldValuePlaceholder')"
                :aria-label="fieldAria(row)"
                class="flex-1 font-mono"
                autocomplete="off"
                spellcheck="false"
              />
              <UButton
                v-if="row.secret"
                type="button"
                size="xs"
                color="neutral"
                variant="outline"
                :icon="row.revealed ? icons.hide : icons.reveal"
                class="shrink-0 whitespace-nowrap"
                @click="row.revealed = !row.revealed"
              >
                {{ row.revealed ? t('credentials.action.hide') : t('credentials.action.show') }}
              </UButton>
            </div>
          </UFormField>
        </div>
      </div>
    </div>

    <div v-if="skippedRows.length > 0" class="skip-box">
      <div class="skip-box-head">
        <span>
          {{
            mode === 'update'
              ? t('organize.extract.skippedHeadingUpdate')
              : t('organize.extract.skippedHeadingCreate')
          }}
        </span>
        <span class="tabular-nums">{{
          t('organize.extract.skippedCount', { count: skippedRows.length })
        }}</span>
      </div>
      <div class="skip-list">
        <div v-for="row in skippedRows" :key="row.uid" class="skip-item">
          <div class="skip-item-main">
            <UCheckbox
              :model-value="false"
              :aria-label="
                t('organize.extract.includeFieldAria', {
                  field:
                    row.targetField || row.sourceField || t('credentials.form.fieldFallbackName'),
                })
              "
              @update:model-value="() => emit('toggleInclude', row.uid, true)"
            />
            <span class="skip-key font-mono">{{ row.targetField || row.sourceField }}</span>
            <span class="skip-val font-mono k-truncate" :title="row.secret ? undefined : row.value">
              {{ row.secret ? '••••••••' : row.value }}
            </span>
          </div>
          <span class="k-tag is-neutral">
            {{
              mode === 'update'
                ? t('organize.extract.checkToOverwrite')
                : t('organize.extract.checkToWrite')
            }}
          </span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fields-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sec-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sec-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-toned);
  letter-spacing: 0.01em;
}
.kv-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.kv-card {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
}
.kv-card.is-overwrite {
  border-color: color-mix(in srgb, var(--ui-warning) 45%, var(--ui-border));
  background: color-mix(in srgb, var(--ui-warning) 8%, var(--ui-bg));
}
.kv-card-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--ui-border-muted);
  background: var(--ui-bg-bright);
}
.kv-card.is-overwrite .kv-card-bar {
  background: transparent;
  border-bottom-color: color-mix(in srgb, var(--ui-warning) 45%, var(--ui-border));
}
.kv-card-bar-label {
  font-size: 12px;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.kv-slot-select {
  flex: 1 1 11rem;
  min-width: 0;
}
.kv-card-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px 12px;
}
.kv-meta-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr) auto;
  gap: 8px;
  align-items: end;
}
@media (max-width: 560px) {
  .kv-meta-grid {
    grid-template-columns: 1fr;
  }
}
.kv-inline-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 26px;
}
.skip-box {
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
.skip-box-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--ui-border-muted);
  font-size: 12px;
  color: var(--ui-text-muted);
}
.skip-list {
  display: flex;
  flex-direction: column;
}
.skip-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 10px;
  border-bottom: 1px solid var(--ui-border-muted);
  font-size: 12px;
}
.skip-item:last-child {
  border-bottom: 0;
}
.skip-item-main {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.skip-key {
  flex: none;
  color: var(--ui-text-highlighted);
}
.skip-val {
  color: var(--ui-text-dimmed);
}
</style>
