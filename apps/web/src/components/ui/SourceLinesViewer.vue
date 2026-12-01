<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'

import { prefersReducedMotion, resolveDiffScrollHost } from '../../composables/useDiffHunkSync'
import { computeDiffScrollTargetTop } from './DiffViewer.vue'

const props = withDefaults(
  defineProps<{
    content: string
    maxHeight?: string
  }>(),
  {
    maxHeight: '22rem',
  },
)

const rootRef = ref<HTMLElement | null>(null)
const scrollRef = ref<HTMLElement | null>(null)
const highlightedLine = ref<number | null>(null)
let highlightTimer: ReturnType<typeof setTimeout> | null = null

const lines = computed(() => props.content.replace(/\r\n/g, '\n').split('\n'))

function clearHighlight() {
  highlightedLine.value = null
  if (highlightTimer) {
    clearTimeout(highlightTimer)
    highlightTimer = null
  }
}

watch(
  () => props.content,
  () => clearHighlight(),
)
onBeforeUnmount(clearHighlight)

function scrollToLine(line: number): boolean {
  if (!Number.isInteger(line) || line < 1 || line > lines.value.length) return false
  clearHighlight()
  highlightedLine.value = line
  highlightTimer = setTimeout(clearHighlight, 2600)

  void nextTick(() => {
    const rowEl = rootRef.value?.querySelector<HTMLElement>(`tr[data-source-line="${line}"]`)
    if (!rowEl) return
    const scroller = resolveDiffScrollHost(scrollRef.value, Boolean(props.maxHeight))
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 1) return
    const scrollerRect = scroller.getBoundingClientRect()
    const rowRect = rowEl.getBoundingClientRect()
    const targetTop = computeDiffScrollTargetTop({
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      rowTop: rowRect.top,
      rowHeight: rowRect.height,
      containerTop: scrollerRect.top,
    })
    const behavior = prefersReducedMotion() ? ('auto' as const) : ('smooth' as const)
    if (typeof scroller.scrollTo === 'function') scroller.scrollTo({ top: targetTop, behavior })
    else scroller.scrollTop = targetTop
  })
  return true
}

defineExpose({
  scrollToLine,
  highlightedLine: computed(() => highlightedLine.value),
})
</script>

<template>
  <div ref="rootRef" class="source-root">
    <div ref="scrollRef" class="source-scroll" :style="maxHeight ? { maxHeight } : undefined">
      <table class="source-table">
        <colgroup>
          <col class="col-w-ln" />
          <col />
        </colgroup>
        <tbody>
          <tr
            v-for="(text, idx) in lines"
            :key="idx"
            :data-source-line="idx + 1"
            :class="{ 'is-line-locate': highlightedLine === idx + 1 }"
          >
            <td class="cell-ln tabular-nums">{{ idx + 1 }}</td>
            <td class="cell-code">{{ text || ' ' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.source-root {
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg);
}
.source-scroll {
  overflow: auto;
}
.source-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: 12.5px;
  line-height: 1.65;
}
.col-w-ln {
  width: 44px;
}
.cell-ln {
  padding: 0 8px 0 6px;
  border-right: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
  font-family: var(--font-sans);
  font-size: 12px;
  color: var(--ui-text-dimmed);
  text-align: right;
  vertical-align: top;
  user-select: none;
}
.cell-code {
  padding: 0 12px;
  font-family: var(--font-mono);
  color: var(--ui-text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  vertical-align: top;
}
tr.is-line-locate td {
  background: color-mix(in srgb, var(--ui-warning) 18%, var(--ui-bg-bright));
}
tr.is-line-locate .cell-ln {
  border-left: 3px solid var(--ui-warning);
  padding-left: 3px;
  font-weight: 600;
  color: var(--ui-warning);
}
</style>
