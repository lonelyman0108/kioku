<script lang="ts">
import type { EditableCredentialFieldRow } from '../credentials'

export interface CredentialFormFieldRow extends EditableCredentialFieldRow {
  uid: string
  isMultiline: boolean
  showPlain: boolean
}
</script>

<script setup lang="ts">
import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import CredentialSecretValueInput from './CredentialSecretValueInput.vue'

type CredKey = WebMessageKey extends infer K
  ? K extends `credentials.${infer S}`
    ? S
    : never
  : never
const ct = (key: CredKey, params?: Record<string, string | number>) =>
  t(`credentials.${key}` as WebMessageKey, params)

withDefaults(
  defineProps<{
    rows: CredentialFormFieldRow[]
    isPrimaryRow: (row: CredentialFormFieldRow) => boolean
    isRowEligiblePrimary: (row: CredentialFormFieldRow) => boolean
    allowRemoveLast?: boolean
    showPrimaryAction?: boolean
  }>(),
  {
    allowRemoveLast: false,
    showPrimaryAction: true,
  },
)

const emit = defineEmits<{
  touch: []
  setPrimary: [row: CredentialFormFieldRow]
  remove: [uid: string]
}>()

function fieldValuePlaceholder(row: CredentialFormFieldRow): string {
  if (row.existingUnloaded) return ct('form.fieldKeepExistingPlaceholder')
  return row.existingKey
    ? ct('form.fieldClearRemovesPlaceholder')
    : ct('form.fieldValuePlaceholder')
}

function fieldValueAria(row: CredentialFormFieldRow): string {
  return ct('form.fieldValueAria', { field: row.name.trim() || ct('form.fieldFallbackName') })
}
</script>

<template>
  <div
    class="edit-field-list"
    :class="{ 'is-single-field': rows.length === 1 && !allowRemoveLast }"
  >
    <div v-for="row in rows" :key="row.uid" class="edit-field-row">
      <div class="edit-field-key-col">
        <div v-if="row.existingKey" class="field-label-col">
          <span class="field-label-top">
            <code class="field-key font-mono">{{ row.name }}</code>
            <span v-if="isPrimaryRow(row)" class="k-tag">{{ ct('field.defaultTag') }}</span>
          </span>
        </div>
        <div v-else class="field-label-col">
          <UInput
            v-model="row.name"
            size="sm"
            maxlength="64"
            :placeholder="ct('form.fieldKeyPlaceholder')"
            :aria-label="ct('form.fieldKeyAria')"
            class="w-full font-mono"
            autocomplete="off"
            spellcheck="false"
            @update:model-value="emit('touch')"
            @blur="emit('touch')"
          />
          <span v-if="isPrimaryRow(row)" class="k-tag mt-1 self-start">{{
            ct('field.defaultTag')
          }}</span>
        </div>
      </div>

      <div class="edit-field-val-col">
        <CredentialSecretValueInput
          v-model="row.value"
          v-model:is-multiline="row.isMultiline"
          v-model:show-plain="row.showPlain"
          :placeholder="fieldValuePlaceholder(row)"
          :input-aria-label="fieldValueAria(row)"
          :unloaded="row.existingUnloaded"
          @touch="emit('touch')"
          @blur="emit('touch')"
        />
      </div>

      <div v-if="rows.length > 1 || allowRemoveLast" class="edit-field-ops-col">
        <UButton
          v-if="showPrimaryAction && !isPrimaryRow(row)"
          type="button"
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="icons.check"
          :disabled="!isRowEligiblePrimary(row)"
          class="shrink-0 whitespace-nowrap"
          @click="emit('setPrimary', row)"
        >
          {{ ct('action.setDefault') }}
        </UButton>
        <UButton
          type="button"
          size="xs"
          color="error"
          variant="ghost"
          :icon="icons.remove"
          class="shrink-0 whitespace-nowrap"
          @click="emit('remove', row.uid)"
        >
          {{ ct('action.removeField') }}
        </UButton>
      </div>
    </div>
  </div>
</template>

<style scoped>
.edit-field-list {
  display: grid;
  grid-template-columns: 152px minmax(0, 1fr) auto;
  column-gap: 12px;
}
.edit-field-list:where(.is-single-field) {
  grid-template-columns: 152px minmax(0, 1fr);
}
.edit-field-row {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
  align-items: start;
  padding: 10px 0;
  border-bottom: 1px solid var(--ui-border);
}
.edit-field-row:last-child {
  border-bottom: 0;
}
.field-label-col,
.edit-field-key-col,
.edit-field-val-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.field-label-top {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.field-key {
  font-size: 13px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
.edit-field-ops-col {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  flex: none;
}
@container (max-width: 560px) {
  .edit-field-list {
    grid-template-columns: minmax(0, 1fr);
  }
  .edit-field-row {
    row-gap: 6px;
  }
  .edit-field-ops-col {
    justify-content: flex-start;
  }
}
@media (pointer: coarse) {
  .edit-field-ops-col {
    gap: 6px;
  }
}
</style>
