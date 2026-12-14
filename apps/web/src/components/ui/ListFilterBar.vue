<script lang="ts">
import { isImeComposing, isTextInputTarget } from '../../keyboard'

export interface SlashShortcutTarget {
  offsetParent: Element | null
}

export interface SlashShortcutDocument {
  querySelectorAll(selector: string): ArrayLike<{ contains(node: unknown): boolean }>
  querySelector(selector: string): unknown
}

export function shouldCaptureSlashShortcut(
  event: Pick<
    KeyboardEvent,
    | 'defaultPrevented'
    | 'key'
    | 'metaKey'
    | 'ctrlKey'
    | 'altKey'
    | 'isComposing'
    | 'keyCode'
    | 'target'
  >,
  root: SlashShortcutTarget | null,
  enabled: boolean,
  doc: SlashShortcutDocument | null = typeof document !== 'undefined' ? document : null,
): boolean {
  if (
    !enabled ||
    event.defaultPrevented ||
    event.key !== '/' ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    isImeComposing(event as KeyboardEvent) ||
    isTextInputTarget(event.target)
  ) {
    return false
  }
  if (!root || root.offsetParent === null) return false
  if (doc) {
    const dialogs = doc.querySelectorAll('[role="dialog"], [role="alertdialog"]')
    const topDialog = dialogs.length > 0 ? dialogs[dialogs.length - 1] : null
    if (topDialog && !topDialog.contains(root)) return false
    if (doc.querySelector('[data-reka-popper-content-wrapper]')) return false
  }
  return true
}

export function resolveFilterEscapeAction(
  event: Pick<KeyboardEvent, 'key' | 'isComposing' | 'keyCode'>,
  modelValue: string,
): 'clear' | 'blur' | 'ignore' {
  if (event.key !== 'Escape' || isImeComposing(event as KeyboardEvent)) return 'ignore'
  return modelValue ? 'clear' : 'blur'
}
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

import { t } from '../../i18n'
import { icons } from '../../icons'

const props = withDefaults(
  defineProps<{
    modelValue: string
    inputId?: string
    inputName?: string
    placeholder?: string
    inputAriaLabel?: string
    barAriaLabel?: string
    railToggle?: boolean
    railToggleLabel?: string
    showMetaRow?: boolean
    showClear?: boolean
    clearLabel?: string
    showPills?: boolean
    slashShortcut?: boolean
  }>(),
  {
    inputId: undefined,
    inputName: 'q',
    placeholder: undefined,
    inputAriaLabel: undefined,
    barAriaLabel: undefined,
    railToggle: false,
    railToggleLabel: undefined,
    showMetaRow: true,
    showClear: false,
    clearLabel: undefined,
    showPills: false,
    slashShortcut: true,
  },
)

const resolvedPlaceholder = computed(() => props.placeholder ?? t('ui.filter.placeholder'))
const resolvedInputAriaLabel = computed(() => props.inputAriaLabel ?? t('ui.filter.inputAria'))
const resolvedBarAriaLabel = computed(() => props.barAriaLabel ?? t('ui.filter.barAria'))
const resolvedRailToggleLabel = computed(() => props.railToggleLabel ?? t('ui.filter.railToggle'))
const resolvedClearLabel = computed(() => props.clearLabel ?? t('common.clearFilters'))

const emit = defineEmits<{
  'update:modelValue': [value: string]
  clear: []
  openRail: []
}>()

const rootRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLInputElement | null>(null)

function focusInput() {
  inputRef.value?.focus()
}

function onInput(event: Event) {
  emit('update:modelValue', (event.target as HTMLInputElement).value)
}

function clearSearch() {
  emit('update:modelValue', '')
  void nextTick(() => inputRef.value?.focus())
}

function onInputKeydown(event: KeyboardEvent) {
  const action = resolveFilterEscapeAction(event, props.modelValue)
  if (action === 'ignore') return
  event.preventDefault()
  event.stopPropagation()
  if (action === 'clear') {
    emit('update:modelValue', '')
    return
  }
  inputRef.value?.blur()
}

function onWindowKeydown(event: KeyboardEvent) {
  if (!shouldCaptureSlashShortcut(event, rootRef.value, props.slashShortcut)) return
  event.preventDefault()
  inputRef.value?.focus()
  inputRef.value?.select()
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onWindowKeydown)
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onWindowKeydown)
  }
})

defineExpose({ focus: focusInput })
</script>

<template>
  <header ref="rootRef" class="list-filter-bar" :aria-label="resolvedBarAriaLabel">
    <div class="lfb-search-row">
      <div class="lfb-input-wrap">
        <UIcon :name="icons.search" class="k-icon-14 k-icon-muted" aria-hidden="true" />
        <input
          :id="inputId"
          ref="inputRef"
          type="text"
          :name="inputName"
          :value="modelValue"
          :placeholder="resolvedPlaceholder"
          :aria-label="resolvedInputAriaLabel"
          autocomplete="off"
          spellcheck="false"
          class="lfb-input"
          @input="onInput"
          @keydown="onInputKeydown"
        />
        <button
          v-if="modelValue"
          type="button"
          class="lfb-clear-input"
          :aria-label="t('ui.filter.clearSearch')"
          @click="clearSearch"
        >
          <UIcon :name="icons.cancel" class="k-icon-13" aria-hidden="true" />
        </button>
      </div>

      <div v-if="$slots.actions" class="lfb-actions">
        <slot name="actions" />
      </div>
    </div>

    <div v-if="showMetaRow" class="lfb-meta-row">
      <div class="lfb-meta-left">
        <UButton
          v-if="railToggle"
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.menu"
          class="lfb-rail-toggle shrink-0 whitespace-nowrap"
          @click="emit('openRail')"
        >
          {{ resolvedRailToggleLabel }}
        </UButton>
        <slot name="meta" />
      </div>

      <div v-if="showClear || $slots['meta-actions']" class="lfb-meta-right">
        <UButton
          v-if="showClear"
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="icons.filterX"
          class="shrink-0 whitespace-nowrap"
          @click="emit('clear')"
        >
          {{ resolvedClearLabel }}
        </UButton>
        <slot name="meta-actions" />
      </div>
    </div>

    <div v-if="showPills && $slots.pills" class="lfb-pills-row">
      <slot name="pills" />
    </div>
  </header>
</template>

<style scoped>
.list-filter-bar {
  flex: none;
  container-type: inline-size;
  background: var(--ui-bg);
}
.lfb-search-row {
  position: relative;
  display: flex;
  align-items: stretch;
  min-height: 40px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-bright);
}
.lfb-search-row:focus-within::after {
  content: '';
  position: absolute;
  inset-inline: 0;
  bottom: -1px;
  height: 2px;
  background: var(--ui-rule);
  pointer-events: none;
  z-index: 1;
}
.lfb-input-wrap {
  flex: 1 1 140px;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 4px 0 10px;
}
.lfb-input {
  flex: 1 1 0;
  min-width: 0;
  height: 100%;
  border: 0;
  background: transparent;
  color: var(--ui-text-highlighted);
  font-size: 13px;
  line-height: 1.5;
  outline: none;
}
.lfb-input::placeholder {
  color: var(--ui-text-dimmed);
}
.lfb-clear-input {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 24px;
  height: 24px;
  border: 0;
  background: transparent;
  color: var(--ui-text-muted);
  cursor: pointer;
}
.lfb-clear-input:hover {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
}
.lfb-actions {
  display: flex;
  align-items: stretch;
  flex: none;
  border-left: 1px solid var(--ui-border);
}
.lfb-actions :deep(> * + *) {
  border-left: 1px solid var(--ui-border);
}
.lfb-actions :deep(.lfb-action-btn) {
  height: 100%;
  padding-inline: 8px;
  white-space: nowrap;
}
.lfb-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 8px;
  min-height: 30px;
  padding: 2px 10px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
  font-size: 12px;
  color: var(--ui-text-muted);
}
.lfb-meta-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 112px;
}
.lfb-meta-right {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  flex: 0 1 auto;
  max-width: 100%;
  margin-left: auto;
}
.lfb-rail-toggle {
  display: none;
}
.lfb-pills-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
@container (max-width: 280px) {
  .lfb-input-wrap {
    gap: 4px;
    padding: 0 2px 0 8px;
  }
  .lfb-actions :deep(.lfb-action-btn) {
    gap: 2px;
    padding-inline: 4px;
  }
}
@media (max-width: 1279.98px) {
  .lfb-rail-toggle {
    display: inline-flex;
  }
  .lfb-meta-row {
    min-height: 36px;
    padding-block: 4px;
  }
}
@media (max-width: 767.98px) {
  .lfb-input {
    font-size: 16px;
  }
}
@media (max-width: 767.98px), (pointer: coarse) {
  .lfb-meta-row {
    min-height: 44px;
  }
}
@media (pointer: coarse) {
  .lfb-search-row {
    min-height: 44px;
  }
  .lfb-clear-input {
    min-width: 36px;
    min-height: 36px;
  }
}
</style>
