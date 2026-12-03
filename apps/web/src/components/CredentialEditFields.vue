<script lang="ts">
import type { EditableCredentialFieldRow } from '../credentials'

export interface CredentialFormFieldRow extends EditableCredentialFieldRow {
  uid: string
  isMultiline: boolean
  showPlain: boolean
}
</script>

<script setup lang="ts">
import { nextTick, onBeforeUnmount } from 'vue'

import { countTextLines } from '../credentials'
import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import PasswordInput from './ui/PasswordInput.vue'

type CredKey = WebMessageKey extends infer K
  ? K extends `credentials.${infer S}`
    ? S
    : never
  : never
const ct = (key: CredKey, params?: Record<string, string | number>) =>
  t(`credentials.${key}` as WebMessageKey, params)

defineProps<{
  rows: CredentialFormFieldRow[]
  isPrimaryRow: (row: CredentialFormFieldRow) => boolean
  isRowEligiblePrimary: (row: CredentialFormFieldRow) => boolean
}>()

const emit = defineEmits<{
  touch: []
  setPrimary: [row: CredentialFormFieldRow]
  remove: [uid: string]
}>()

const multilineTextareas = new Map<string, HTMLTextAreaElement>()
const multilineMasks = new Map<string, HTMLButtonElement>()
const setMultilineRef = (uid: string, el: unknown) => {
  const ta = (el as { textareaRef?: HTMLTextAreaElement } | null)?.textareaRef
  if (ta) multilineTextareas.set(uid, ta)
  else multilineTextareas.delete(uid)
}
const setMaskRef = (uid: string, el: unknown) => {
  if (el instanceof HTMLButtonElement) multilineMasks.set(uid, el)
  else multilineMasks.delete(uid)
}

onBeforeUnmount(() => {
  multilineTextareas.clear()
  multilineMasks.clear()
})

function fieldValuePlaceholder(row: CredentialFormFieldRow): string {
  if (row.existingUnloaded) return ct('form.fieldKeepExistingPlaceholder')
  return row.existingKey
    ? ct('form.fieldClearRemovesPlaceholder')
    : ct('form.fieldValuePlaceholder')
}

function fieldValueAria(row: CredentialFormFieldRow): string {
  return ct('form.fieldValueAria', { field: row.name.trim() || ct('form.fieldFallbackName') })
}

async function revealMultilineRow(row: CredentialFormFieldRow) {
  row.showPlain = true
  await nextTick()
  multilineTextareas.get(row.uid)?.focus()
}

async function hideMultilineRow(row: CredentialFormFieldRow) {
  row.showPlain = false
  await nextTick()
  multilineMasks.get(row.uid)?.focus()
}

const isMultilineMasked = (row: CredentialFormFieldRow) =>
  row.isMultiline && !row.showPlain && row.value.length > 0

const canToggleRowVisibility = (row: CredentialFormFieldRow) =>
  !(row.existingUnloaded && !row.value) && !(row.isMultiline && !row.value)

const rowVisibilityTitle = (row: CredentialFormFieldRow) =>
  row.isMultiline && !row.value
    ? ct('form.multilineEmptyHideTitle')
    : row.existingUnloaded && !row.value
      ? ct('form.unloadedSecretRevealTitle')
      : undefined

const multilineMaskedLabel = (val: string) => {
  const lines = countTextLines(val)
  return lines <= 1 ? ct('form.multilineMaskedMetaOne') : ct('form.multilineMaskedMeta', { lines })
}

function onEditFieldValueInput(row: CredentialFormFieldRow) {
  emit('touch')
  if (row.value.includes('\n')) row.isMultiline = true
  if (row.isMultiline && row.value.length > 0 && !row.showPlain) row.showPlain = true
  if (row.existingUnloaded && !row.value) row.showPlain = false
}

// 粘贴含换行的私钥/多行凭据时自动切为多行输入，并维持当前遮蔽状态防肩窥
async function onSinglelinePaste(event: ClipboardEvent, row: CredentialFormFieldRow) {
  const pasted = event.clipboardData?.getData('text/plain')
  if (!pasted || !/[\r\n]/.test(pasted)) return
  event.preventDefault()
  const input = event.target as HTMLInputElement | null
  const start = input?.selectionStart ?? row.value.length
  const end = input?.selectionEnd ?? row.value.length
  row.value = row.value.slice(0, start) + pasted + row.value.slice(end)
  row.isMultiline = true
  emit('touch')
  await nextTick()
  if (row.showPlain) multilineTextareas.get(row.uid)?.focus()
  else multilineMasks.get(row.uid)?.focus()
}
</script>

<template>
  <div class="edit-field-list" :class="{ 'is-single-field': rows.length === 1 }">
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
        <button
          v-if="isMultilineMasked(row)"
          :ref="(el) => setMaskRef(row.uid, el)"
          type="button"
          class="edit-multiline-mask"
          :aria-label="`${fieldValueAria(row)} · ${ct('action.show')}`"
          :title="ct('action.show')"
          @click="revealMultilineRow(row)"
        >
          <span class="field-val-mask" aria-hidden="true">••••••••••••</span>
          <span class="edit-multiline-meta inline-flex items-center gap-1.5 tabular-nums">
            <span>{{ multilineMaskedLabel(row.value) }}</span>
            <UIcon :name="icons.reveal" class="k-icon-14" aria-hidden="true" />
          </span>
        </button>
        <div
          v-else-if="row.isMultiline"
          class="k-secret-textarea-frame bg-transparent ring ring-inset ring-accented transition-colors has-[textarea:focus]:ring-2 has-[textarea:focus]:ring-primary"
        >
          <UTextarea
            :ref="(el) => setMultilineRef(row.uid, el)"
            v-model="row.value"
            :rows="3"
            autoresize
            :maxrows="10"
            :placeholder="fieldValuePlaceholder(row)"
            :aria-label="fieldValueAria(row)"
            variant="none"
            class="min-w-0 flex-1"
            :ui="{ base: 'pe-1 font-mono' }"
            autocomplete="off"
            spellcheck="false"
            @update:model-value="onEditFieldValueInput(row)"
            @blur="emit('touch')"
          />
          <button
            type="button"
            class="k-password-toggle"
            :disabled="!canToggleRowVisibility(row)"
            :aria-pressed="canToggleRowVisibility(row) ? row.showPlain : false"
            :aria-label="ct('action.hide')"
            :title="rowVisibilityTitle(row) ?? ct('action.hide')"
            @click="hideMultilineRow(row)"
          >
            <UIcon :name="icons.hide" class="k-icon-14" aria-hidden="true" />
          </button>
        </div>
        <PasswordInput
          v-else
          v-model="row.value"
          v-model:visible="row.showPlain"
          size="sm"
          mono
          :placeholder="fieldValuePlaceholder(row)"
          :aria-label="fieldValueAria(row)"
          :toggle-disabled="!canToggleRowVisibility(row)"
          :toggle-title="rowVisibilityTitle(row)"
          :show-label="ct('action.show')"
          :hide-label="ct('action.hide')"
          autocomplete="off"
          spellcheck="false"
          @paste="onSinglelinePaste($event, row)"
          @update:model-value="onEditFieldValueInput(row)"
          @blur="emit('touch')"
        />
      </div>

      <div v-if="rows.length > 1" class="edit-field-ops-col">
        <UButton
          v-if="!isPrimaryRow(row)"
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
.field-val-mask {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  letter-spacing: 0.16em;
  color: var(--ui-text-dimmed);
  user-select: none;
}
.edit-field-ops-col {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  flex: none;
}
.edit-multiline-mask {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  min-height: 4.5rem;
  padding: 8px 10px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-muted);
  text-align: left;
  cursor: pointer;
}
.edit-multiline-mask:hover {
  border-color: var(--ui-rule);
}
.edit-multiline-meta {
  flex: none;
  font-size: 12px;
  color: var(--ui-text-muted);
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
