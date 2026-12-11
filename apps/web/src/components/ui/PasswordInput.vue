<script setup lang="ts">
import { formFieldInjectionKey, formOptionsInjectionKey } from '@nuxt/ui/composables/useFormField'
import { computed, inject, ref, useAttrs, type StyleValue } from 'vue'

import { t } from '../../i18n'
import { icons } from '../../icons'

defineOptions({ inheritAttrs: false })

type InputSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl'

const props = withDefaults(
  defineProps<{
    modelValue?: string
    visible?: boolean
    size?: InputSize
    id?: string
    name?: string
    placeholder?: string
    autocomplete?: string
    disabled?: boolean
    required?: boolean
    mono?: boolean
    toggleDisabled?: boolean
    toggleLoading?: boolean
    showLabel?: string
    hideLabel?: string
    toggleTitle?: string
    ui?: { root?: string; base?: string }
  }>(),
  {
    modelValue: '',
    visible: undefined,
    size: undefined,
    id: undefined,
    name: undefined,
    placeholder: undefined,
    autocomplete: 'off',
    disabled: false,
    required: false,
    mono: false,
    toggleDisabled: false,
    toggleLoading: false,
    showLabel: undefined,
    hideLabel: undefined,
    toggleTitle: undefined,
    ui: undefined,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  'update:visible': [value: boolean]
  blur: [event: FocusEvent]
  change: [event: Event]
}>()

const attrs = useAttrs()
const formField = inject(formFieldInjectionKey, undefined)
const formOptions = inject(formOptionsInjectionKey, undefined)
const internalVisible = ref(false)
const uInputRef = ref<{ inputRef?: HTMLInputElement | null } | null>(null)

const isVisible = computed(() => props.visible ?? internalVisible.value)
const isToggleDisabled = computed(
  () =>
    Boolean(formOptions?.value?.disabled) ||
    props.disabled ||
    props.toggleDisabled ||
    props.toggleLoading,
)
const toggleAriaLabel = computed(() =>
  isVisible.value ? (props.hideLabel ?? t('common.hide')) : (props.showLabel ?? t('common.show')),
)
const resolvedToggleTitle = computed(() => props.toggleTitle ?? toggleAriaLabel.value)

const rootClass = computed(() => attrs.class)
const rootStyle = computed(() => attrs.style as StyleValue | undefined)
const inputAttrs = computed(() =>
  Object.fromEntries(Object.entries(attrs).filter(([k]) => k !== 'class' && k !== 'style')),
)

const inputUi = computed(() => {
  const baseParts = ['ring-0', 'pe-1', 'disabled:opacity-100']
  if (props.mono) baseParts.push('font-mono')
  if (props.ui?.base) baseParts.push(props.ui.base)
  return {
    ...(props.ui?.root ? { root: props.ui.root } : {}),
    base: baseParts.join(' '),
  }
})

const effectiveSize = computed<InputSize>(() => props.size ?? formField?.value?.size ?? 'md')

const iconSizeClass = computed(() => {
  if (effectiveSize.value === 'xs' || effectiveSize.value === 'sm') return 'k-icon-14'
  if (effectiveSize.value === 'lg' || effectiveSize.value === 'xl') return 'k-icon-16'
  return 'k-icon-15'
})

function onUpdateModelValue(val: string | number | null | undefined) {
  emit('update:modelValue', String(val ?? ''))
}

function toggleVisibility() {
  if (isToggleDisabled.value) return
  const next = !isVisible.value
  if (props.visible === undefined) internalVisible.value = next
  emit('update:visible', next)
}

const inputRef = computed(() => uInputRef.value?.inputRef ?? null)

defineExpose({
  inputRef,
  focus: () => uInputRef.value?.inputRef?.focus(),
})
</script>

<template>
  <div
    class="k-password-field bg-transparent ring ring-inset ring-accented transition-colors has-[input:focus]:ring-2 has-[input:focus]:ring-primary has-[input[aria-invalid=true]]:ring-error has-[input[aria-invalid=true]:focus]:ring-error has-[input:disabled]:cursor-not-allowed has-[input:disabled]:bg-muted has-[input:disabled]:ring-default has-[input:disabled]:text-muted has-[input:disabled]:opacity-75"
    :class="rootClass"
    :style="rootStyle"
  >
    <UInput
      :id="id"
      ref="uInputRef"
      v-bind="inputAttrs"
      :name="name"
      :model-value="modelValue"
      :size="size"
      :type="isVisible ? 'text' : 'password'"
      :placeholder="placeholder"
      :autocomplete="autocomplete"
      :disabled="disabled"
      :required="required"
      variant="none"
      class="min-w-0 flex-1"
      :ui="inputUi"
      @update:model-value="onUpdateModelValue"
      @blur="emit('blur', $event)"
      @change="emit('change', $event)"
    />
    <button
      type="button"
      class="k-password-toggle"
      :class="`is-size-${effectiveSize}`"
      :disabled="isToggleDisabled"
      :aria-pressed="isVisible"
      :aria-label="toggleAriaLabel"
      :title="resolvedToggleTitle"
      @mousedown.prevent
      @click="toggleVisibility"
    >
      <UIcon
        :name="toggleLoading ? icons.loader : isVisible ? icons.hide : icons.reveal"
        :class="[iconSizeClass, toggleLoading && 'animate-spin']"
        aria-hidden="true"
      />
    </button>
  </div>
</template>
