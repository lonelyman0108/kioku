<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'

import { countTextLines } from '../credentials'
import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import PasswordInput from './ui/PasswordInput.vue'

type CredKey = {
  [K in WebMessageKey]: K extends `credentials.${infer S}` ? S : never
}[WebMessageKey]
const ct = (key: CredKey, params?: Record<string, string | number>) =>
  t(`credentials.${key}` as WebMessageKey, params)

const props = withDefaults(
  defineProps<{
    modelValue: string
    isMultiline: boolean
    showPlain: boolean
    placeholder?: string
    inputAriaLabel: string
    unloaded?: boolean
    canLoadUnloaded?: boolean
    loadingUnloaded?: boolean
    size?: 'sm' | 'md'
  }>(),
  {
    placeholder: undefined,
    unloaded: false,
    canLoadUnloaded: false,
    loadingUnloaded: false,
    size: 'sm',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  'update:isMultiline': [value: boolean]
  'update:showPlain': [value: boolean]
  requestLoad: []
  touch: []
  blur: []
}>()

const textareaCompRef = ref<{ textareaRef?: HTMLTextAreaElement } | null>(null)
const maskBtnRef = ref<HTMLButtonElement | null>(null)

const isUnloadedEmpty = computed(() => props.unloaded && !props.modelValue)
const canTriggerLoad = computed(() => isUnloadedEmpty.value && props.canLoadUnloaded)
const isMasked = computed(
  () => props.isMultiline && !props.showPlain && props.modelValue.length > 0,
)
const canToggleVisibility = computed(() => {
  if (props.loadingUnloaded) return false
  if (canTriggerLoad.value) return true
  return !isUnloadedEmpty.value && !(props.isMultiline && !props.modelValue)
})
const visibilityTitle = computed(() => {
  if (canTriggerLoad.value) return ct('form.loadFieldRevealTitle')
  if (props.isMultiline && !props.modelValue) return ct('form.multilineEmptyHideTitle')
  if (isUnloadedEmpty.value) return ct('form.unloadedSecretRevealTitle')
  return undefined
})
const maskedMetaLabel = computed(() => {
  const lines = countTextLines(props.modelValue)
  return lines <= 1 ? ct('form.multilineMaskedMetaOne') : ct('form.multilineMaskedMeta', { lines })
})

async function revealMultiline() {
  emit('update:showPlain', true)
  await nextTick()
  textareaCompRef.value?.textareaRef?.focus()
}

async function hideMultiline() {
  emit('update:showPlain', false)
  await nextTick()
  maskBtnRef.value?.focus()
}

function onMultilineToggle() {
  if (canTriggerLoad.value) {
    emit('requestLoad')
    return
  }
  void hideMultiline()
}

function onPasswordVisibleUpdate(next: boolean) {
  if (canTriggerLoad.value) {
    emit('requestLoad')
    return
  }
  emit('update:showPlain', next)
}

function onValueUpdate(nextVal: string) {
  emit('update:modelValue', nextVal)
  emit('touch')
  const multiline = props.isMultiline || nextVal.includes('\n')
  if (multiline !== props.isMultiline) emit('update:isMultiline', multiline)
  if (multiline && nextVal.length > 0 && !props.showPlain) emit('update:showPlain', true)
  if (props.unloaded && !nextVal) emit('update:showPlain', false)
}

// 粘贴含换行的私钥或多行配置时自动切换为多行输入，并保留原样换行且维持遮蔽状态
async function onSinglelinePaste(event: ClipboardEvent) {
  const pasted = event.clipboardData?.getData('text/plain')
  if (!pasted || !/[\r\n]/.test(pasted)) return
  event.preventDefault()
  const input = event.target as HTMLInputElement | null
  const start = input?.selectionStart ?? props.modelValue.length
  const end = input?.selectionEnd ?? props.modelValue.length
  const nextVal = props.modelValue.slice(0, start) + pasted + props.modelValue.slice(end)
  emit('update:modelValue', nextVal)
  emit('update:isMultiline', true)
  emit('touch')
  await nextTick()
  if (props.showPlain) textareaCompRef.value?.textareaRef?.focus()
  else maskBtnRef.value?.focus()
}
</script>

<template>
  <button
    v-if="isMasked"
    ref="maskBtnRef"
    type="button"
    class="edit-multiline-mask"
    :aria-label="`${inputAriaLabel} · ${ct('action.show')}`"
    :title="ct('action.show')"
    @click="revealMultiline"
  >
    <span class="secret-val-mask" aria-hidden="true">••••••••••••</span>
    <span class="edit-multiline-meta inline-flex items-center gap-1.5 tabular-nums">
      <span>{{ maskedMetaLabel }}</span>
      <UIcon :name="icons.reveal" class="k-icon-14" aria-hidden="true" />
    </span>
  </button>

  <div
    v-else-if="isMultiline"
    class="k-secret-textarea-frame bg-transparent ring ring-inset ring-accented transition-colors has-[textarea:focus]:ring-2 has-[textarea:focus]:ring-primary"
  >
    <UTextarea
      ref="textareaCompRef"
      :model-value="modelValue"
      :rows="3"
      autoresize
      :maxrows="10"
      :placeholder="placeholder"
      :aria-label="inputAriaLabel"
      variant="none"
      class="min-w-0 flex-1"
      :ui="{ base: 'pe-1 font-mono' }"
      autocomplete="off"
      spellcheck="false"
      @update:model-value="(v) => onValueUpdate(String(v ?? ''))"
      @blur="emit('blur')"
    />
    <button
      type="button"
      class="k-password-toggle"
      :disabled="!canToggleVisibility"
      :aria-pressed="canTriggerLoad ? false : canToggleVisibility ? showPlain : false"
      :aria-label="canTriggerLoad ? ct('form.loadFieldRevealTitle') : ct('action.hide')"
      :title="visibilityTitle ?? ct('action.hide')"
      @click="onMultilineToggle"
    >
      <UIcon
        :name="loadingUnloaded ? icons.loader : canTriggerLoad ? icons.reveal : icons.hide"
        :class="['k-icon-14', loadingUnloaded && 'animate-spin']"
        aria-hidden="true"
      />
    </button>
  </div>

  <PasswordInput
    v-else
    :model-value="modelValue"
    :visible="showPlain"
    :size="size"
    mono
    :placeholder="placeholder"
    :aria-label="inputAriaLabel"
    :toggle-disabled="!canToggleVisibility"
    :toggle-loading="loadingUnloaded"
    :toggle-title="visibilityTitle"
    :show-label="canTriggerLoad ? ct('form.loadFieldRevealTitle') : ct('action.show')"
    :hide-label="ct('action.hide')"
    autocomplete="off"
    spellcheck="false"
    @paste="onSinglelinePaste"
    @update:model-value="onValueUpdate"
    @update:visible="onPasswordVisibleUpdate"
    @blur="emit('blur')"
  />
</template>

<style scoped>
.secret-val-mask {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  letter-spacing: 0.16em;
  color: var(--ui-text-dimmed);
  user-select: none;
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
</style>
