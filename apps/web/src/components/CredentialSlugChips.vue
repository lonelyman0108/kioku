<script setup lang="ts">
import {
  localizeContractMessage,
  normalizeSlugList,
  SCENE_TAGS_MAX,
  SceneSlug,
} from '@kioku/contracts'
import { computed, ref, watch } from 'vue'

import { activeLocale } from '../i18n'
import { icons } from '../icons'
import { isImeComposing } from '../keyboard'

const props = withDefaults(
  defineProps<{
    modelValue: readonly string[]
    knownChoices: readonly string[]
    icon: string
    placeholder: string
    inputAriaLabel: string
    addLabel: string
    invalidFallback: string
    maxErrorMessage: string
    max?: number
    disabled?: boolean
  }>(),
  { max: SCENE_TAGS_MAX, disabled: false },
)

const emit = defineEmits<{
  'update:modelValue': [value: string[]]
  touch: []
}>()

const slugBtnUi = { label: 'truncate' }
const customInput = ref('')
const inputError = ref<string | null>(null)

watch(customInput, () => {
  inputError.value = null
})

const choices = computed(() => normalizeSlugList([...props.knownChoices, ...props.modelValue]))

function toggle(slug: string) {
  emit('touch')
  inputError.value = null
  if (props.modelValue.includes(slug)) {
    emit(
      'update:modelValue',
      props.modelValue.filter((item) => item !== slug),
    )
    return
  }
  if (props.modelValue.length >= props.max) {
    inputError.value = props.maxErrorMessage
    return
  }
  emit('update:modelValue', normalizeSlugList([...props.modelValue, slug]))
}

function commitCustom(): boolean {
  const raw = customInput.value.trim()
  if (!raw) {
    inputError.value = null
    return true
  }
  emit('touch')
  const parsed = SceneSlug.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]?.message
    inputError.value = issue
      ? localizeContractMessage(issue, activeLocale.value)
      : props.invalidFallback
    return false
  }
  if (!props.modelValue.includes(parsed.data)) {
    if (props.modelValue.length >= props.max) {
      inputError.value = props.maxErrorMessage
      return false
    }
    emit('update:modelValue', normalizeSlugList([...props.modelValue, parsed.data]))
  }
  customInput.value = ''
  inputError.value = null
  return true
}

function onEnter(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  event.preventDefault()
  commitCustom()
}

function reset() {
  customInput.value = ''
  inputError.value = null
}

defineExpose({
  commitPending: commitCustom,
  error: inputError,
  reset,
})
</script>

<template>
  <div class="slug-chips-field">
    <div class="slug-chip-row">
      <UButton
        v-for="item in choices"
        :key="item"
        type="button"
        size="xs"
        :color="modelValue.includes(item) ? 'primary' : 'neutral'"
        :variant="modelValue.includes(item) ? 'solid' : 'outline'"
        :icon="modelValue.includes(item) ? icons.check : icon"
        :aria-pressed="modelValue.includes(item)"
        :disabled="disabled"
        :label="item"
        :title="item"
        :ui="slugBtnUi"
        class="max-w-full font-mono"
        @click="toggle(item)"
      />
      <div class="k-slug-add">
        <UInput
          v-model="customInput"
          size="xs"
          :placeholder="placeholder"
          :aria-label="inputAriaLabel"
          :color="inputError ? 'error' : undefined"
          :disabled="disabled"
          class="custom-slug-input font-mono"
          autocomplete="off"
          spellcheck="false"
          @keydown.enter="onEnter"
          @blur="customInput.trim() && commitCustom()"
        />
        <UButton
          type="button"
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.add"
          :disabled="disabled || !customInput.trim()"
          class="shrink-0 whitespace-nowrap"
          @click="commitCustom"
        >
          {{ addLabel }}
        </UButton>
      </div>
    </div>

    <p v-if="inputError" class="text-xs text-error" role="alert">
      {{ inputError }}
    </p>
  </div>
</template>

<style scoped>
.slug-chips-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.slug-chip-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.custom-slug-input {
  width: 9rem;
  min-width: 0;
  max-width: 100%;
  flex: 1 1 9rem;
}
</style>
