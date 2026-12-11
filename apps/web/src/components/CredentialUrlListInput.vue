<script setup lang="ts">
import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'

type CredSubKey = {
  [K in WebMessageKey]: K extends `credentials.${infer R}` ? R : never
}[WebMessageKey]
const ct = (k: CredSubKey, p?: Record<string, string | number>) => t(`credentials.${k}`, p)

const props = withDefaults(
  defineProps<{
    modelValue: string[]
    placeholder?: string
    disabled?: boolean
    max?: number
  }>(),
  { placeholder: undefined, disabled: false, max: 8 },
)

const emit = defineEmits<{
  'update:modelValue': [value: string[]]
  touch: []
}>()

function updateAt(index: number, raw: string | number | null | undefined) {
  const next = [...props.modelValue]
  next[index] = String(raw ?? '')
  emit('update:modelValue', next)
  emit('touch')
}

function addUrl() {
  if (props.disabled || props.modelValue.length >= props.max) return
  emit('update:modelValue', [...props.modelValue, ''])
  emit('touch')
}

function removeAt(index: number) {
  if (props.disabled || props.modelValue.length <= 1) return
  const next = props.modelValue.filter((_, idx) => idx !== index)
  emit('update:modelValue', next.length ? next : [''])
  emit('touch')
}
</script>

<template>
  <div class="url-list-field">
    <div class="url-list-head">
      <span class="url-list-label">{{ ct('form.urlLabel') }}</span>
      <UButton
        type="button"
        size="xs"
        color="neutral"
        variant="ghost"
        :icon="icons.add"
        :disabled="disabled || modelValue.length >= max"
        @click="addUrl"
      >
        {{ ct('form.addUrl') }}
      </UButton>
    </div>

    <div class="url-list-rows">
      <div v-for="(uri, index) in modelValue" :key="index" class="k-input-row">
        <UInput
          :model-value="uri"
          size="md"
          :disabled="disabled"
          :placeholder="placeholder ?? ct('form.urlPlaceholder')"
          :aria-label="
            modelValue.length > 1 ? `${ct('form.urlLabel')} ${index + 1}` : ct('form.urlLabel')
          "
          class="min-w-0 flex-1 font-mono"
          autocomplete="off"
          spellcheck="false"
          @update:model-value="(v) => updateAt(index, v)"
        />
        <UButton
          v-if="modelValue.length > 1"
          type="button"
          size="md"
          color="error"
          variant="ghost"
          :icon="icons.remove"
          :disabled="disabled"
          :aria-label="ct('form.removeUrlAria')"
          :title="ct('form.removeUrlAria')"
          class="shrink-0 whitespace-nowrap"
          @click="removeAt(index)"
        >
          {{ ct('action.removeField') }}
        </UButton>
      </div>
    </div>
  </div>
</template>

<style scoped>
.url-list-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.url-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.url-list-label {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.4;
  color: var(--ui-text-highlighted);
}
.url-list-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
</style>
