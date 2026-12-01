import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'

import {
  clampRailWidth,
  computeMaxRailWidth,
  estimateElasticRailWidth,
  parseStoredRailWidth,
  RAIL_CONTAINER_MIN,
} from '../readRail'
import { readStoredString, UI_STORAGE_KEYS, writeStoredString } from '../uiState'

function measureContentBox(el: HTMLElement): { width: number; height: number } {
  const cs = getComputedStyle(el)
  const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
  const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
  return {
    width: Math.max(0, Math.round(el.clientWidth - padX)),
    height: Math.max(0, Math.round(el.clientHeight - padY)),
  }
}

// 阅读态右侧弹性辅助轨：容器尺寸观测、指针拖拽持久化与键盘微调
export function useReadRailResize(options: {
  containerRef: Ref<HTMLElement | null>
  containerWidth: Ref<number>
  mode: Ref<'read' | 'edit'>
  hasSideRail: Ref<boolean>
}) {
  const readRailRef = ref<HTMLElement | null>(null)
  const containerHeight = ref(0)
  const storedRailWidth = ref<number | null>(
    parseStoredRailWidth(readStoredString(UI_STORAGE_KEYS.readRailWidth)),
  )
  const railResizing = ref(false)
  const railDragged = ref(false)
  let observer: ResizeObserver | null = null
  let dragStartX = 0
  let dragStartWidth = 320

  const maxRailWidth = computed(() => computeMaxRailWidth(options.containerWidth.value))
  const effectiveRailWidth = computed<number | null>(() =>
    storedRailWidth.value === null
      ? null
      : clampRailWidth(storedRailWidth.value, maxRailWidth.value),
  )
  const ariaRailWidth = computed(
    () => effectiveRailWidth.value ?? estimateElasticRailWidth(options.containerWidth.value),
  )
  const readLayoutStyle = computed<Record<string, string> | undefined>(() => {
    const style: Record<string, string> = {}
    if (effectiveRailWidth.value !== null) {
      style['--rail-width'] = `${effectiveRailWidth.value}px`
    }
    if (containerHeight.value > 0) {
      style['--rail-max-height'] = `${containerHeight.value}px`
    }
    return Object.keys(style).length ? style : undefined
  })

  function currentRailWidthPx(): number {
    if (effectiveRailWidth.value !== null) return effectiveRailWidth.value
    const measured = readRailRef.value?.getBoundingClientRect().width ?? 0
    if (measured > 0) return clampRailWidth(measured, maxRailWidth.value)
    return estimateElasticRailWidth(options.containerWidth.value)
  }

  function onPointerMove(event: PointerEvent) {
    if (!railResizing.value) return
    const deltaX = event.clientX - dragStartX
    if (!railDragged.value && Math.abs(deltaX) < 2) return
    railDragged.value = true
    storedRailWidth.value = clampRailWidth(dragStartWidth - deltaX, maxRailWidth.value)
  }

  function stopRailResize() {
    if (!railResizing.value) return
    const dragged = railDragged.value
    railResizing.value = false
    railDragged.value = false
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', stopRailResize)
    window.removeEventListener('pointercancel', stopRailResize)
    window.removeEventListener('blur', stopRailResize)
    if (dragged && storedRailWidth.value !== null) {
      writeStoredString(UI_STORAGE_KEYS.readRailWidth, String(storedRailWidth.value))
    }
  }

  function startRailResize(event: PointerEvent) {
    if (
      railResizing.value ||
      event.button !== 0 ||
      options.mode.value !== 'read' ||
      (options.containerWidth.value > 0 && options.containerWidth.value < RAIL_CONTAINER_MIN)
    ) {
      return
    }
    event.preventDefault()
    dragStartX = event.clientX
    dragStartWidth = currentRailWidthPx()
    railDragged.value = false
    railResizing.value = true
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', stopRailResize)
    window.addEventListener('pointercancel', stopRailResize)
    window.addEventListener('blur', stopRailResize)
  }

  function resetRailWidth() {
    stopRailResize()
    storedRailWidth.value = null
    writeStoredString(UI_STORAGE_KEYS.readRailWidth, null)
  }

  function onRailSplitterKeydown(event: KeyboardEvent) {
    if (
      options.mode.value !== 'read' ||
      (options.containerWidth.value > 0 && options.containerWidth.value < RAIL_CONTAINER_MIN)
    ) {
      return
    }
    const step = event.shiftKey ? 40 : 16
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      const next = clampRailWidth(currentRailWidthPx() + step, maxRailWidth.value)
      storedRailWidth.value = next
      writeStoredString(UI_STORAGE_KEYS.readRailWidth, String(next))
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      const next = clampRailWidth(currentRailWidthPx() - step, maxRailWidth.value)
      storedRailWidth.value = next
      writeStoredString(UI_STORAGE_KEYS.readRailWidth, String(next))
    } else if (event.key === 'Home') {
      event.preventDefault()
      resetRailWidth()
    }
  }

  watch([options.mode, options.hasSideRail], ([nextMode, hasRail]) => {
    if (nextMode !== 'read' || !hasRail) stopRailResize()
  })

  watch(
    options.containerRef,
    (el) => {
      observer?.disconnect()
      observer = null
      if (!el) {
        stopRailResize()
        options.containerWidth.value = 0
        containerHeight.value = 0
        return
      }
      const box = measureContentBox(el)
      options.containerWidth.value = box.width
      containerHeight.value = box.height
      if (typeof ResizeObserver === 'undefined') return
      observer = new ResizeObserver((entries) => {
        const rect = entries[0]?.contentRect
        if (!rect) return
        const w = Math.max(0, Math.round(rect.width))
        const h = Math.max(0, Math.round(rect.height))
        options.containerWidth.value = w
        containerHeight.value = h
        if (w < RAIL_CONTAINER_MIN) stopRailResize()
      })
      observer.observe(el)
    },
    { flush: 'post' },
  )

  onBeforeUnmount(() => {
    stopRailResize()
    observer?.disconnect()
    observer = null
  })

  return {
    readRailRef,
    railResizing,
    railDragged,
    maxRailWidth,
    effectiveRailWidth,
    ariaRailWidth,
    readLayoutStyle,
    startRailResize,
    resetRailWidth,
    onRailSplitterKeydown,
  }
}
