<script lang="ts">
import type { EditableCredentialFieldRow } from '../credentials'

export interface CredentialFormFieldRow extends EditableCredentialFieldRow {
  uid: string
  isMultiline: boolean
  showPlain: boolean
  nameTouched?: boolean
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
    canLoadField?: boolean
    loadingFields?: Readonly<Record<string, boolean>>
  }>(),
  {
    allowRemoveLast: false,
    showPrimaryAction: true,
    canLoadField: false,
    loadingFields: () => ({}),
  },
)

const emit = defineEmits<{
  touch: []
  setPrimary: [row: CredentialFormFieldRow]
  remove: [uid: string]
  loadField: [row: CredentialFormFieldRow]
}>()

function isRowSecret(row: CredentialFormFieldRow): boolean {
  return (row.secret ?? row.existingSecret ?? true) !== false
}

function toggleRowSecret(row: CredentialFormFieldRow) {
  const nextSecret = !isRowSecret(row)
  row.secret = nextSecret
  row.showPlain = !nextSecret && (!row.existingUnloaded || row.value.length > 0)
  emit('touch')
}

function onSecretValueUpdate(row: CredentialFormFieldRow, val: string) {
  row.value = val
  if (!isRowSecret(row) && val.length > 0 && !row.showPlain) {
    row.showPlain = true
  }
}

function onNameUpdate(row: CredentialFormFieldRow, raw: string | number | null | undefined) {
  row.name = String(raw ?? '')
  row.nameTouched = true
  emit('touch')
}

function onPlainValueUpdate(row: CredentialFormFieldRow, raw: string | number | null | undefined) {
  const nextVal = String(raw ?? '')
  row.value = nextVal
  if (nextVal.includes('\n') && !row.isMultiline) row.isMultiline = true
  emit('touch')
}

function fieldValuePlaceholder(row: CredentialFormFieldRow): string {
  if (row.existingUnloaded) return ct('form.fieldKeepExistingPlaceholder')
  return row.existingKey
    ? ct('form.fieldClearRemovesPlaceholder')
    : ct('form.fieldValuePlaceholder')
}

function fieldValueAria(row: CredentialFormFieldRow): string {
  return ct('form.fieldValueAria', { field: row.name.trim() || ct('form.fieldFallbackName') })
}

function secretToggleLabel(row: CredentialFormFieldRow): string {
  return isRowSecret(row)
    ? ct('form.toggleSecretToPlainTitle')
    : ct('form.togglePlainToSecretTitle')
}
</script>

<template>
  <div class="edit-field-list">
    <div class="edit-field-head" aria-hidden="true">
      <span>{{ ct('form.fieldColKey') }}</span>
      <span>{{ ct('form.fieldColValue') }}</span>
      <span class="text-right">{{ ct('form.fieldColActions') }}</span>
    </div>

    <div v-for="row in rows" :key="row.uid" class="edit-field-row">
      <div class="edit-field-key-col">
        <UInput
          :model-value="row.name"
          size="md"
          maxlength="64"
          :placeholder="ct('form.fieldKeyPlaceholder')"
          :aria-label="ct('form.fieldKeyAria')"
          class="w-full font-mono"
          autocomplete="off"
          spellcheck="false"
          @update:model-value="(v) => onNameUpdate(row, v)"
          @blur="emit('touch')"
        />
      </div>

      <div class="edit-field-val-col">
        <template v-if="!isRowSecret(row) && !row.existingUnloaded">
          <UTextarea
            v-if="row.isMultiline || row.value.includes('\n')"
            :model-value="row.value"
            :rows="2"
            autoresize
            :maxrows="8"
            size="md"
            :placeholder="fieldValuePlaceholder(row)"
            :aria-label="fieldValueAria(row)"
            class="w-full font-mono"
            autocomplete="off"
            spellcheck="false"
            @update:model-value="(v) => onPlainValueUpdate(row, v)"
            @blur="emit('touch')"
          />
          <UInput
            v-else
            :model-value="row.value"
            size="md"
            :placeholder="fieldValuePlaceholder(row)"
            :aria-label="fieldValueAria(row)"
            class="w-full font-mono"
            autocomplete="off"
            spellcheck="false"
            @update:model-value="(v) => onPlainValueUpdate(row, v)"
            @blur="emit('touch')"
          />
        </template>

        <CredentialSecretValueInput
          v-else
          :model-value="row.value"
          v-model:is-multiline="row.isMultiline"
          v-model:show-plain="row.showPlain"
          size="md"
          :placeholder="fieldValuePlaceholder(row)"
          :input-aria-label="fieldValueAria(row)"
          :unloaded="row.existingUnloaded"
          :can-load-unloaded="Boolean(canLoadField && row.existingKey && row.existingUnloaded)"
          :loading-unloaded="Boolean(row.existingKey && loadingFields[row.existingKey])"
          @update:model-value="(v) => onSecretValueUpdate(row, v)"
          @request-load="emit('loadField', row)"
          @touch="emit('touch')"
          @blur="emit('touch')"
        />
      </div>

      <div class="edit-field-ops-col">
        <UButton
          type="button"
          size="md"
          square
          color="neutral"
          variant="outline"
          :icon="isRowSecret(row) ? icons.secretField : icons.plainField"
          :aria-pressed="isRowSecret(row)"
          :aria-label="secretToggleLabel(row)"
          :title="secretToggleLabel(row)"
          class="shrink-0"
          :class="{ 'is-plain-toggle': !isRowSecret(row) }"
          @click="toggleRowSecret(row)"
        />
        <UButton
          v-if="showPrimaryAction && isPrimaryRow(row)"
          type="button"
          size="md"
          color="primary"
          variant="solid"
          :icon="icons.check"
          aria-current="true"
          tabindex="-1"
          class="default-slot-btn pointer-events-none shrink-0 justify-center whitespace-nowrap"
        >
          {{ ct('field.defaultTag') }}
        </UButton>
        <UButton
          v-else-if="showPrimaryAction"
          type="button"
          size="md"
          color="neutral"
          variant="outline"
          :disabled="!isRowEligiblePrimary(row)"
          class="default-slot-btn shrink-0 justify-center whitespace-nowrap"
          @click="emit('setPrimary', row)"
        >
          {{ ct('action.setDefault') }}
        </UButton>
        <UButton
          type="button"
          size="md"
          color="error"
          variant="ghost"
          :icon="icons.remove"
          :disabled="rows.length <= 1 && !allowRemoveLast"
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
  grid-template-columns: minmax(132px, 168px) minmax(0, 1fr) auto;
  column-gap: 10px;
}
.edit-field-head,
.edit-field-row {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
  align-items: start;
}
.edit-field-head {
  padding-bottom: 6px;
  border-bottom: 1px solid var(--ui-border);
  font-size: 12px;
  color: var(--ui-text-dimmed);
}
.edit-field-row {
  padding: 10px 0;
  border-bottom: 1px solid var(--ui-border-muted);
}
.edit-field-row:last-child {
  border-bottom: 0;
}
.edit-field-key-col,
.edit-field-val-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.edit-field-ops-col {
  display: inline-flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  flex: none;
}
.default-slot-btn {
  min-width: 5rem;
}
.is-plain-toggle {
  color: var(--ui-text-muted);
}
@container (max-width: 600px) {
  .edit-field-list {
    grid-template-columns: minmax(0, 1fr);
  }
  .edit-field-head {
    display: none;
  }
  .edit-field-row {
    row-gap: 8px;
  }
  .edit-field-ops-col {
    flex-wrap: wrap;
    justify-content: flex-start;
  }
}
</style>
