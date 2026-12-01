<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'
import { isImeComposing } from '../keyboard'
import { filterProjectOptions, type ProjectComboboxOption } from './bootPreviewModel'

const props = withDefaults(
  defineProps<{
    projects?: readonly string[]
  }>(),
  { projects: () => [] },
)

const model = defineModel<string>({ required: true })

const rootRef = ref<HTMLElement | null>(null)
const anchorRef = ref<HTMLElement | null>(null)
const menuRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLInputElement | null>(null)
const open = ref(false)
const filtering = ref(false)
const composing = ref(false)
const highlightedIndex = ref(-1)
const listboxId = useId()

const options = computed<ProjectComboboxOption[]>(() =>
  filterProjectOptions(props.projects, filtering.value ? model.value : '', model.value),
)

const activeOptionId = computed(() =>
  open.value && highlightedIndex.value >= 0 && highlightedIndex.value < options.value.length
    ? `${listboxId}-opt-${highlightedIndex.value}`
    : undefined,
)

const popoverContent = {
  align: 'start' as const,
  side: 'bottom' as const,
  sideOffset: 4,
  collisionPadding: 8,
  onOpenAutoFocus: (event: Event) => event.preventDefault(),
  onCloseAutoFocus: (event: Event) => event.preventDefault(),
  onInteractOutside: (event: Event) => {
    const target = event.target as Node | null
    if (target && rootRef.value?.contains(target)) {
      event.preventDefault()
    }
  },
  onEscapeKeyDown: (event: Event) => {
    event.preventDefault()
    closeMenu()
  },
}

function openMenu(enableFilter: boolean) {
  open.value = true
  filtering.value = enableFilter
  const idx = options.value.findIndex((o) => o.selected)
  highlightedIndex.value = idx >= 0 ? idx : 0
}

function closeMenu() {
  open.value = false
  filtering.value = false
  highlightedIndex.value = -1
}

function toggleMenu() {
  if (open.value) {
    closeMenu()
    return
  }
  openMenu(false)
  inputRef.value?.focus()
}

function selectOption(option: ProjectComboboxOption) {
  model.value = option.value
  closeMenu()
}

function clearValue() {
  model.value = ''
  filtering.value = false
  highlightedIndex.value = 0
  inputRef.value?.focus()
}

function scrollHighlightedIntoView() {
  void nextTick(() => {
    const id = activeOptionId.value
    if (!id || typeof document === 'undefined') return
    document.getElementById(id)?.scrollIntoView({ block: 'nearest' })
  })
}

function onCompositionStart() {
  composing.value = true
}

function onCompositionEnd(event: CompositionEvent) {
  composing.value = false
  onInput(event)
}

function onFocusOut(event: FocusEvent) {
  if (!open.value) return
  const next = event.relatedTarget as Node | null
  if (next && (rootRef.value?.contains(next) || menuRef.value?.contains(next))) return
  closeMenu()
}

function onInput(event: Event) {
  if (composing.value) return
  model.value = (event.target as HTMLInputElement).value
  filtering.value = true
  if (!open.value) open.value = true
  highlightedIndex.value = options.value.length ? 0 : -1
}

function onKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return

  if (event.key === 'ArrowDown') {
    event.preventDefault()
    if (!open.value) {
      openMenu(false)
      scrollHighlightedIntoView()
      return
    }
    if (!options.value.length) return
    highlightedIndex.value = (highlightedIndex.value + 1) % options.value.length
    scrollHighlightedIntoView()
    return
  }

  if (event.key === 'ArrowUp') {
    event.preventDefault()
    if (!open.value) {
      openMenu(false)
      scrollHighlightedIntoView()
      return
    }
    if (!options.value.length) return
    highlightedIndex.value =
      highlightedIndex.value <= 0 ? options.value.length - 1 : highlightedIndex.value - 1
    scrollHighlightedIntoView()
    return
  }

  if (event.key === 'Enter') {
    if (!open.value) return
    event.preventDefault()
    const picked = options.value[highlightedIndex.value]
    if (picked) selectOption(picked)
    else closeMenu()
    return
  }

  if (event.key === 'Escape' && open.value) {
    event.preventDefault()
    event.stopPropagation()
    closeMenu()
  }
}

watch(open, (isOpen) => {
  if (!isOpen) {
    filtering.value = false
    highlightedIndex.value = -1
  }
})

watch(options, (list) => {
  if (!open.value) return
  if (!list.length) {
    highlightedIndex.value = -1
  } else if (highlightedIndex.value < 0 || highlightedIndex.value >= list.length) {
    highlightedIndex.value = 0
  }
})
</script>

<template>
  <div ref="rootRef" class="project-combo" :class="{ 'is-open': open }" @focusout="onFocusOut">
    <div ref="anchorRef" class="combo-box">
      <span class="combo-lead" aria-hidden="true">
        <UIcon :name="icons.project" class="k-icon-14 k-icon-muted" />
      </span>
      <input
        ref="inputRef"
        type="text"
        class="combo-input"
        :value="model"
        maxlength="128"
        :placeholder="t('memories.boot.projectPlaceholder')"
        autocomplete="off"
        spellcheck="false"
        role="combobox"
        :aria-label="t('memories.boot.fieldProject')"
        aria-autocomplete="list"
        :aria-expanded="open"
        :aria-controls="listboxId"
        :aria-activedescendant="activeOptionId"
        @focus="openMenu(false)"
        @compositionstart="onCompositionStart"
        @compositionend="onCompositionEnd"
        @input="onInput"
        @keydown="onKeydown"
      />
      <button
        v-if="model.trim()"
        type="button"
        class="combo-btn"
        :aria-label="t('memories.boot.clearProjectAria')"
        @mousedown.prevent
        @click="clearValue"
      >
        <UIcon :name="icons.cancel" class="k-icon-13" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="combo-btn combo-toggle"
        :aria-label="
          t(open ? 'memories.boot.collapseProjectsAria' : 'memories.boot.expandProjectsAria')
        "
        :aria-expanded="open"
        @mousedown.prevent
        @click="toggleMenu"
      >
        <UIcon
          :name="open ? icons.chevronUp : icons.chevronDown"
          class="k-icon-13"
          aria-hidden="true"
        />
      </button>
    </div>

    <UPopover
      v-model:open="open"
      :reference="anchorRef ?? undefined"
      :content="popoverContent"
      :ui="{
        content:
          'p-0 w-auto min-w-(--reka-popover-trigger-width) max-w-[min(24rem,calc(100vw-1rem))]',
      }"
    >
      <template #content>
        <div
          :id="listboxId"
          ref="menuRef"
          class="combo-menu"
          role="listbox"
          :aria-label="t('memories.boot.projectOptionsAria')"
        >
          <button
            v-for="(option, index) in options"
            :id="`${listboxId}-opt-${index}`"
            :key="`${option.kind}:${option.value}`"
            type="button"
            role="option"
            class="combo-opt"
            :class="{
              'is-selected': option.selected,
              'is-highlighted': index === highlightedIndex && !option.selected,
            }"
            :aria-selected="option.selected"
            @mouseenter="highlightedIndex = index"
            @mousedown.prevent
            @click="selectOption(option)"
          >
            <span class="combo-opt-label" :class="{ 'font-mono': option.kind !== 'none' }">
              <template v-if="option.kind === 'custom'">
                {{ t('memories.boot.useCustomProject', { name: option.label }) }}
              </template>
              <template v-else>{{ option.label }}</template>
            </span>
            <span class="combo-opt-meta">{{ option.meta }}</span>
          </button>
        </div>
      </template>
    </UPopover>
  </div>
</template>

<style scoped>
.project-combo {
  position: relative;
  width: 100%;
}
.combo-box {
  display: flex;
  align-items: center;
  height: 30px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-bright);
}
.combo-box:hover,
.project-combo.is-open .combo-box {
  border-color: var(--ui-rule);
}
.combo-box:focus-within {
  border-color: var(--ui-rule);
  outline: 2px solid var(--ui-rule);
  outline-offset: -2px;
}
.combo-lead {
  display: inline-flex;
  align-items: center;
  padding-left: 8px;
  flex: none;
  pointer-events: none;
}
.combo-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0 6px;
  border: 0;
  background: transparent;
  color: var(--ui-text-highlighted);
  font-family: var(--font-mono);
  font-size: 13px;
}
.combo-input::placeholder {
  font-family: var(--font-sans);
  color: var(--ui-text-dimmed);
}
.combo-input:focus {
  outline: none;
}
.combo-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 100%;
  flex: none;
  border: 0;
  background: transparent;
  color: var(--ui-text-muted);
  cursor: pointer;
}
.combo-btn:hover {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
}
.combo-toggle {
  border-left: 1px solid var(--ui-border-muted);
}
.combo-menu {
  max-height: min(15rem, calc(var(--reka-popover-content-available-height, 15rem) - 8px));
  overflow-y: auto;
  background: var(--ui-bg-bright);
}
.combo-opt {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  border-bottom: 1px solid var(--ui-border-muted);
  background: transparent;
  color: var(--ui-text);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.combo-opt:last-child {
  border-bottom: 0;
}
.combo-opt.is-highlighted,
.combo-opt:hover {
  background: var(--ui-bg-elevated);
}
.combo-opt.is-selected {
  background: var(--ui-selected);
  color: var(--ui-on-selected);
}
.combo-opt-label {
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 1.4;
}
.combo-opt-meta {
  flex: none;
  font-size: 12px;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.combo-opt.is-selected .combo-opt-meta {
  color: var(--ui-on-selected-muted);
}
@media (max-width: 767.98px) {
  .combo-input {
    font-size: 16px;
  }
}
@media (pointer: coarse) {
  .combo-box {
    min-height: 36px;
  }
  .combo-btn {
    width: 34px;
  }
  .combo-opt {
    min-height: 40px;
  }
}
</style>
