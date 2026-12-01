<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useSlots, watch } from 'vue'

import { useViewport } from '../composables/useViewport'
import { t } from '../i18n'

const INDEX_RAIL_WIDTH = 216

const props = withDefaults(
  defineProps<{
    storageKey?: string
    listWidth?: number
    defaultWidth?: number
    minWidth?: number
    compactMinWidth?: number
    maxWidth?: number
    mainMinWidth?: number
    compactMainMinWidth?: number
    fullscreen?: boolean
    mobilePane?: 'list' | 'main'
    railTitle?: string
    splitterLabel?: string
    listLabel?: string
    mainLabel?: string
    mainSurface?: 'default' | 'bright'
  }>(),
  {
    storageKey: undefined,
    listWidth: undefined,
    defaultWidth: 336,
    minWidth: 280,
    compactMinWidth: 256,
    maxWidth: 520,
    mainMinWidth: 520,
    compactMainMinWidth: 480,
    fullscreen: false,
    mobilePane: 'list',
    railTitle: undefined,
    splitterLabel: undefined,
    listLabel: undefined,
    mainLabel: undefined,
    mainSurface: 'default',
  },
)

const resolvedRailTitle = computed(() => props.railTitle ?? t('ui.workbench.railTitle'))
const resolvedSplitterLabel = computed(() => props.splitterLabel ?? t('ui.workbench.splitterLabel'))
const resolvedMainLabel = computed(() => props.mainLabel ?? t('ui.workbench.mainLabel'))

const emit = defineEmits<{
  'update:listWidth': [width: number]
}>()

const railOpen = defineModel<boolean>('railOpen', { default: false })
const slots = useSlots()
const viewport = useViewport()
const isPhone = computed(() => viewport.value.width < 768)
const compactRail = computed(() => viewport.value.width < 1280)
const isFullscreen = computed(() => props.fullscreen && !isPhone.value)

function readInitialWidth(): number {
  if (props.listWidth !== undefined && Number.isFinite(props.listWidth)) {
    return Math.round(props.listWidth)
  }
  if (!props.storageKey) return props.defaultWidth
  try {
    const raw = Number(window.localStorage.getItem(props.storageKey))
    if (Number.isFinite(raw) && raw >= props.compactMinWidth && raw <= props.maxWidth) {
      return Math.round(raw)
    }
  } catch {
    // 隐私模式或存储受限时退回默认宽度
  }
  return props.defaultWidth
}

function persistWidth(width: number) {
  const rounded = Math.round(width)
  emit('update:listWidth', rounded)
  if (!props.storageKey) return
  try {
    window.localStorage.setItem(props.storageKey, String(rounded))
  } catch {
    // 忽略存储写入异常
  }
}

const layoutRef = ref<HTMLElement | null>(null)
const storedListWidth = ref<number>(readInitialWidth())
const containerWidth = ref<number>(0)
const resizing = ref(false)
let layoutObserver: ResizeObserver | null = null

watch(
  () => props.listWidth,
  (val) => {
    if (val !== undefined && Number.isFinite(val)) {
      storedListWidth.value = Math.round(val)
    }
  },
)

const activeRailWidth = computed(() => (compactRail.value ? 0 : INDEX_RAIL_WIDTH))
const listMinWidth = computed(() =>
  viewport.value.width < 1024 ? props.compactMinWidth : props.minWidth,
)
const detailMinWidth = computed(() =>
  viewport.value.width < 1024 ? props.compactMainMinWidth : props.mainMinWidth,
)

const maxAllowedWidth = computed(() => {
  const viewportFallback = Math.min(viewport.value.width, 1840)
  const effectiveContainer = containerWidth.value > 0 ? containerWidth.value : viewportFallback
  return Math.max(
    listMinWidth.value,
    Math.min(props.maxWidth, effectiveContainer - activeRailWidth.value - detailMinWidth.value),
  )
})

const effectiveListWidth = computed(() =>
  Math.max(listMinWidth.value, Math.min(storedListWidth.value, maxAllowedWidth.value)),
)

let dragStartX = 0
let dragStartWidth = props.defaultWidth

function onPointerMove(event: PointerEvent) {
  if (!resizing.value) return
  storedListWidth.value = Math.round(
    Math.max(
      listMinWidth.value,
      Math.min(maxAllowedWidth.value, dragStartWidth + (event.clientX - dragStartX)),
    ),
  )
}

function stopResize() {
  if (!resizing.value) return
  resizing.value = false
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', stopResize)
  window.removeEventListener('pointercancel', stopResize)
  window.removeEventListener('blur', stopResize)
  persistWidth(storedListWidth.value)
}

function startResize(event: PointerEvent) {
  if (isPhone.value || isFullscreen.value || event.button !== 0) return
  event.preventDefault()
  dragStartX = event.clientX
  dragStartWidth = effectiveListWidth.value
  resizing.value = true
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', stopResize)
  window.addEventListener('pointercancel', stopResize)
  window.addEventListener('blur', stopResize)
}

function resetListWidth() {
  storedListWidth.value = props.defaultWidth
  persistWidth(props.defaultWidth)
}

function onSplitterKeydown(event: KeyboardEvent) {
  if (isPhone.value || isFullscreen.value) return
  const step = event.shiftKey ? 40 : 16
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    storedListWidth.value = Math.max(listMinWidth.value, effectiveListWidth.value - step)
    persistWidth(storedListWidth.value)
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    storedListWidth.value = Math.min(maxAllowedWidth.value, effectiveListWidth.value + step)
    persistWidth(storedListWidth.value)
  } else if (event.key === 'Home') {
    event.preventDefault()
    resetListWidth()
  }
}

function openRail() {
  railOpen.value = true
}

function closeRail() {
  railOpen.value = false
}

watch([isPhone, isFullscreen], ([phone, fs]) => {
  if (phone || fs) stopResize()
})

watch(compactRail, (compact) => {
  if (!compact) railOpen.value = false
})

onMounted(() => {
  if (layoutRef.value && typeof ResizeObserver !== 'undefined') {
    containerWidth.value = layoutRef.value.clientWidth
    layoutObserver = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w !== undefined) containerWidth.value = Math.round(w)
    })
    layoutObserver.observe(layoutRef.value)
  }
})

onBeforeUnmount(() => {
  stopResize()
  layoutObserver?.disconnect()
  layoutObserver = null
})

defineExpose({ effectiveListWidth, isPhone, compactRail })
</script>

<template>
  <div
    ref="layoutRef"
    class="k-workbench-3col"
    :class="{
      'has-selection': mobilePane === 'main',
      'is-fullscreen': isFullscreen,
      'is-resizing': resizing,
    }"
    :style="!isFullscreen && !isPhone ? { '--list-width': `${effectiveListWidth}px` } : undefined"
  >
    <div class="wb-rail-col">
      <slot name="rail" :in-drawer="false" :close-rail="closeRail" />
    </div>

    <component
      :is="listLabel ? 'section' : 'div'"
      class="wb-list-col"
      :aria-label="listLabel || undefined"
    >
      <slot name="list" :open-rail="openRail" />
    </component>

    <section
      class="wb-main-col"
      :class="{ 'is-bright': mainSurface === 'bright' }"
      :aria-label="resolvedMainLabel"
    >
      <div
        v-if="!isFullscreen && !isPhone"
        class="k-splitter"
        :class="{ 'is-resizing': resizing }"
        role="separator"
        aria-orientation="vertical"
        :aria-label="resolvedSplitterLabel"
        :aria-valuenow="effectiveListWidth"
        :aria-valuemin="listMinWidth"
        :aria-valuemax="maxAllowedWidth"
        tabindex="0"
        :title="t('ui.workbench.splitterTitle')"
        @pointerdown="startResize"
        @dblclick="resetListWidth"
        @keydown="onSplitterKeydown"
      />
      <slot name="main" />
    </section>

    <USlideover
      v-model:open="railOpen"
      side="left"
      :title="resolvedRailTitle"
      :ui="{
        content: 'max-w-72 sm:max-w-72',
        body: 'p-0 sm:p-0 flex flex-col min-h-0 overflow-hidden',
      }"
    >
      <template #body>
        <slot v-if="slots['rail-drawer']" name="rail-drawer" :close-rail="closeRail" />
        <slot v-else name="rail" :in-drawer="true" :close-rail="closeRail" />
      </template>
    </USlideover>

    <slot />
  </div>
</template>

<style scoped>
.wb-rail-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border-right: 1px solid var(--ui-border-accented);
}
.wb-list-col {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border-right: 1px solid var(--ui-border-accented);
  background: var(--ui-bg);
}
.wb-main-col {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--ui-bg);
}
.wb-main-col.is-bright {
  background: var(--ui-bg-bright);
}
.k-workbench-3col.is-fullscreen .wb-rail-col,
.k-workbench-3col.is-fullscreen .wb-list-col {
  display: none;
}
@media (max-width: 1279.98px) {
  .wb-rail-col {
    display: none;
  }
}
@media (max-width: 767.98px) {
  .wb-list-col {
    border-right: 0;
  }
  .k-workbench-3col.has-selection .wb-list-col {
    display: none;
  }
  .k-workbench-3col:not(.has-selection) .wb-main-col {
    display: none;
  }
}
</style>
