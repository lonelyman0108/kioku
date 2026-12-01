<script lang="ts">
export const DIFF_LAYOUT_SESSION_KEY = 'kioku:diff:layout'

export type DiffLayoutMode = 'unified' | 'split'
export type DiffContextMode = 'folded' | 'full'

export function readSessionDiffLayout(fallback: DiffLayoutMode = 'unified'): DiffLayoutMode {
  try {
    const raw = window.sessionStorage.getItem(DIFF_LAYOUT_SESSION_KEY)
    if (raw === 'unified' || raw === 'split') return raw
  } catch {
    // 隐私模式或存储受限时静默回退默认值
  }
  return fallback
}

export function writeSessionDiffLayout(mode: DiffLayoutMode): void {
  try {
    window.sessionStorage.setItem(DIFF_LAYOUT_SESSION_KEY, mode)
  } catch {
    // 忽略存储写入异常
  }
}

export function computeDiffScrollTargetTop(params: {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  rowTop: number
  rowHeight: number
  containerTop: number
}): number {
  const maxScroll = Math.max(0, params.scrollHeight - params.clientHeight)
  const rawTop =
    params.scrollTop +
    (params.rowTop - params.containerTop) -
    Math.max(0, (params.clientHeight - params.rowHeight) / 2)
  return Math.max(0, Math.min(maxScroll, Math.round(rawTop)))
}
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import {
  buildDiffDisplayChunks,
  buildDiffVisibilityMask,
  buildSplitDiffPairs,
  computeStructuredDiff,
  expandDiffGap,
  markHunkBoundaries,
  type DiffGapChunk,
  type InlineDiffPart,
  type MarkedDiffRow,
  type NumberedDiffLine,
  type SplitDiffPair,
} from '../../diff'
import {
  prefersReducedMotion,
  resolveDiffScrollHost,
  useDiffHunkSync,
} from '../../composables/useDiffHunkSync'
import { t } from '../../i18n'
import { icons } from '../../icons'
import SegmentedChoice from '../SegmentedChoice.vue'

const props = withDefaults(
  defineProps<{
    before: string | null
    after: string
    context?: number
    expandStep?: number
    defaultLayout?: DiffLayoutMode
    showToolbar?: boolean
    allowSplit?: boolean
    maxHeight?: string
    emptyText?: string
    syncFocusOnScroll?: boolean
  }>(),
  {
    context: 3,
    expandStep: 10,
    defaultLayout: 'unified',
    showToolbar: true,
    allowSplit: true,
    maxHeight: undefined,
    emptyText: undefined,
    syncFocusOnScroll: true,
  },
)

const resolvedEmptyText = computed(() => props.emptyText ?? t('ui.diff.emptyBody'))

const layout = defineModel<DiffLayoutMode>('layout')
const contextMode = defineModel<DiffContextMode>('contextMode')

const internalLayout = ref<DiffLayoutMode>(readSessionDiffLayout(props.defaultLayout))
const internalContext = ref<DiffContextMode>('folded')

const activeLayout = computed<DiffLayoutMode>({
  get: () => layout.value ?? internalLayout.value,
  set: (v: DiffLayoutMode) => {
    internalLayout.value = v
    if (layout.value !== undefined) layout.value = v
    else writeSessionDiffLayout(v)
  },
})

const activeContext = computed<DiffContextMode>({
  get: () => contextMode.value ?? internalContext.value,
  set: (v: DiffContextMode) => {
    internalContext.value = v
    if (contextMode.value !== undefined) contextMode.value = v
  },
})

const LAYOUT_OPTIONS = computed(() => [
  {
    value: 'unified' as const,
    label: t('ui.diff.layoutUnified'),
    icon: icons.unifiedDiff,
    title: t('ui.diff.layoutUnifiedTitle'),
  },
  {
    value: 'split' as const,
    label: t('ui.diff.layoutSplit'),
    icon: icons.splitPane,
    title: t('ui.diff.layoutSplitTitle'),
  },
])

const CONTEXT_OPTIONS = computed(() => [
  {
    value: 'folded' as const,
    label: t('ui.diff.contextFolded'),
    icon: icons.foldVertical,
    title: t('ui.diff.contextFoldedTitle'),
  },
  {
    value: 'full' as const,
    label: t('ui.diff.contextFull'),
    icon: icons.unfoldVertical,
    title: t('ui.diff.contextFullTitle'),
  },
])

const structured = computed(() => computeStructuredDiff(props.before, props.after))
const hasChanges = computed(
  () => structured.value.addedCount > 0 || structured.value.removedCount > 0,
)
const defaultMask = computed(() =>
  buildDiffVisibilityMask(structured.value.lines, structured.value.hunkStarts, props.context),
)
const hasFoldableGaps = computed(() => defaultMask.value.some((visible) => !visible))

// 每行是否处于已展开可见态（支持就地向上/向下按需加载上下文）
const visibleMask = ref<boolean[]>([])
const manualExpanded = ref(false)
const focusedHunk = ref(0)
const highlightedLineIdx = ref<number | null>(null)
let highlightTimer: ReturnType<typeof setTimeout> | null = null
const rootRef = ref<HTMLElement | null>(null)
const scrollRef = ref<HTMLElement | null>(null)
const tableRef = ref<HTMLElement | null>(null)
const containerWidth = ref<number>(1024)
const tableHeight = ref<number>(0)
const resolvedMaxHeightPx = ref<number | null>(null)
let rootObserver: ResizeObserver | null = null
let tableObserver: ResizeObserver | null = null

const canSplit = computed(() => props.allowSplit && containerWidth.value >= 740)
const isSplit = computed(() => canSplit.value && activeLayout.value === 'split')
// 极窄容器下合并旧/新行号列为单列，释放更多正文可读宽度
const isCompactUnified = computed(() => !isSplit.value && containerWidth.value < 480)

const isHeightClamped = computed(() => activeContext.value === 'folded' && Boolean(props.maxHeight))
const syncEnabled = computed(
  () => props.syncFocusOnScroll && hasChanges.value && structured.value.hunks.length > 0,
)

const hunkSync = useDiffHunkSync({
  enabled: syncEnabled,
  isHeightClamped,
  focusedHunk,
  getRootEl: () => rootRef.value,
  getScrollEl: () => scrollRef.value,
  getTableEl: () => tableRef.value,
  rebindSources: [
    scrollRef,
    tableRef,
    activeContext,
    isSplit,
    () => props.before,
    () => props.after,
    () => props.maxHeight,
    visibleMask,
    tableHeight,
  ],
})
const { pulsingHunk, liveAnnouncement } = hunkSync

function measureMaxHeightPx() {
  if (!props.maxHeight) {
    resolvedMaxHeightPx.value = null
    return
  }
  const el = scrollRef.value
  if (!el || typeof window === 'undefined') return
  if (isHeightClamped.value) {
    const computedPx = Number.parseFloat(getComputedStyle(el).maxHeight)
    if (Number.isFinite(computedPx) && computedPx > 0) {
      resolvedMaxHeightPx.value = computedPx
    }
  }
}

const overflowsMaxHeight = computed(
  () =>
    Boolean(props.maxHeight) &&
    resolvedMaxHeightPx.value !== null &&
    tableHeight.value > resolvedMaxHeightPx.value + 4,
)

// 处于全文态且启用了 maxHeight 时保留收起入口，避免宽屏/双栏或滚动条消失引起按钮瞬隐而卡在全文态
const canToggleContext = computed(
  () =>
    hasFoldableGaps.value ||
    overflowsMaxHeight.value ||
    (activeContext.value === 'full' && Boolean(props.maxHeight)),
)
const showBottomToggle = computed(
  () =>
    Boolean(props.maxHeight) &&
    (overflowsMaxHeight.value || hasFoldableGaps.value || activeContext.value === 'full'),
)

onMounted(() => {
  if (typeof window !== 'undefined') window.addEventListener('resize', measureMaxHeightPx)
  if (rootRef.value && typeof ResizeObserver !== 'undefined') {
    containerWidth.value = rootRef.value.clientWidth || 1024
    rootObserver = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w !== undefined && w > 0) containerWidth.value = w
    })
    rootObserver.observe(rootRef.value)
  }
  measureMaxHeightPx()
  hunkSync.rebind()
})

watch([scrollRef, () => props.maxHeight, isHeightClamped], measureMaxHeightPx, { flush: 'post' })

watch(
  tableRef,
  (el) => {
    tableObserver?.disconnect()
    tableObserver = null
    if (!el) {
      tableHeight.value = 0
      return
    }
    tableHeight.value = el.scrollHeight || el.getBoundingClientRect().height
    if (typeof ResizeObserver !== 'undefined') {
      tableObserver = new ResizeObserver((entries) => {
        const h = entries[0]?.contentRect.height
        if (h !== undefined) tableHeight.value = h
      })
      tableObserver.observe(el)
    }
  },
  { flush: 'post' },
)

function clearLineHighlight() {
  highlightedLineIdx.value = null
  if (highlightTimer) {
    clearTimeout(highlightTimer)
    highlightTimer = null
  }
}

onBeforeUnmount(() => {
  clearLineHighlight()
  if (typeof window !== 'undefined') window.removeEventListener('resize', measureMaxHeightPx)
  rootObserver?.disconnect()
  rootObserver = null
  tableObserver?.disconnect()
  tableObserver = null
})

function gapRangeText(start: number, end: number): string {
  const first = structured.value.lines[start]
  const last = structured.value.lines[end - 1]
  const from = first?.newLine ?? first?.oldLine ?? start + 1
  const to = last?.newLine ?? last?.oldLine ?? end
  return from === to
    ? t('ui.diff.gapSingleLine', { line: from })
    : t('ui.diff.gapLineRange', { from, to })
}

function resetVisibility(resetFocus = true) {
  visibleMask.value = [...defaultMask.value]
  manualExpanded.value = false
  if (resetFocus) {
    focusedHunk.value = 0
    hunkSync.clearFeedback()
    clearLineHighlight()
  }
}

watch([() => props.before, () => props.after, () => props.context], () => resetVisibility(true), {
  immediate: true,
})

watch(activeContext, (mode) => {
  if (mode === 'folded') resetVisibility(false)
})

const chunks = computed(() =>
  buildDiffDisplayChunks(structured.value.lines, visibleMask.value, activeContext.value === 'full'),
)

type DisplayChunk =
  | DiffGapChunk
  | {
      kind: 'visible'
      start: number
      end: number
      splitRows: MarkedDiffRow<SplitDiffPair>[]
      unifiedRows: MarkedDiffRow<NumberedDiffLine>[]
    }

const displayChunks = computed<DisplayChunk[]>(() =>
  chunks.value.map((chunk) => {
    if (chunk.kind === 'gap') return chunk
    if (isSplit.value) {
      return {
        ...chunk,
        splitRows: markHunkBoundaries(
          buildSplitDiffPairs(structured.value.lines, chunk.start, chunk.end),
        ),
        unifiedRows: [],
      }
    }
    return {
      ...chunk,
      splitRows: [],
      unifiedRows: markHunkBoundaries(structured.value.lines.slice(chunk.start, chunk.end)),
    }
  }),
)

async function expandGap(start: number, end: number, direction: 'up' | 'down' | 'all') {
  const next = expandDiffGap(visibleMask.value, start, end, direction, props.expandStep)
  visibleMask.value = next
  manualExpanded.value = true
  if (!next.every(Boolean)) return
  if (!props.maxHeight) {
    activeContext.value = 'full'
    return
  }
  // 带高度上限的卡片手动展开完所有省略段后，若此时并未超出高度，则同步到完整态避免出现无效点击
  await nextTick()
  measureMaxHeightPx()
  const actualHeight = tableRef.value?.scrollHeight ?? tableHeight.value
  const limit = resolvedMaxHeightPx.value
  if (visibleMask.value.every(Boolean) && (limit === null || actualHeight <= limit + 4)) {
    activeContext.value = 'full'
  }
}

const resetExpansion = () => resetVisibility(false)
const onHunkRowClick = (hunkIndex: number) => hunkSync.selectHunkOnClick(hunkIndex)
const cellClass = (line: NumberedDiffLine | null) => (line ? `cell-${line.kind}` : 'cell-pad')
const jumpHunk = (delta: number) =>
  hunkSync.jumpToHunk(delta, structured.value.hunks.length, computeDiffScrollTargetTop)
const partClass = (part: InlineDiffPart) =>
  part.kind === 'add' ? 'diff-mark-add' : part.kind === 'remove' ? 'diff-mark-del' : undefined

function hunkRowClass(hunkIndex: number, isStart: boolean, isEnd: boolean) {
  if (hunkIndex < 0 || hunkIndex !== focusedHunk.value) return undefined
  return {
    'is-hunk-active': true,
    'is-hunk-start': isStart,
    'is-hunk-end': isEnd,
    'is-hunk-pulse': pulsingHunk.value === hunkIndex,
  }
}

function isSplitRowHighlighted(pair: SplitDiffPair): boolean {
  const idx = highlightedLineIdx.value
  return (
    idx !== null && (pair.index === idx || pair.left?.index === idx || pair.right?.index === idx)
  )
}

function scrollToLine(line: number, preferredSide: 'new' | 'old' = 'new'): boolean {
  if (!hasChanges.value || !Number.isInteger(line) || line < 1) return false
  const lines = structured.value.lines
  const target =
    preferredSide === 'old'
      ? (lines.find((l) => l.oldLine === line) ?? lines.find((l) => l.newLine === line))
      : (lines.find((l) => l.newLine === line) ?? lines.find((l) => l.oldLine === line))
  if (!target) return false
  const rowIdx = target.index
  if (activeContext.value === 'folded' && !visibleMask.value[rowIdx]) {
    const next = [...visibleMask.value]
    let start = rowIdx
    let end = rowIdx + 1
    while (start > 0 && !next[start - 1]) start--
    while (end < next.length && !next[end]) end++
    for (let i = start; i < end; i++) next[i] = true
    visibleMask.value = next
    manualExpanded.value = true
  }
  clearLineHighlight()
  highlightedLineIdx.value = rowIdx
  highlightTimer = setTimeout(clearLineHighlight, 2600)
  void nextTick(() => {
    const rowEl = rootRef.value?.querySelector<HTMLElement>(
      `tr[data-line-idx="${rowIdx}"], tr[data-right-line-idx="${rowIdx}"]`,
    )
    if (!rowEl) return
    const scroller = resolveDiffScrollHost(scrollRef.value, isHeightClamped.value)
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
  jumpHunk,
  resetExpansion,
  scrollToLine,
  highlightedLineIdx: computed(() => highlightedLineIdx.value),
  hunkCount: computed(() => structured.value.hunks.length),
  addedCount: computed(() => structured.value.addedCount),
  removedCount: computed(() => structured.value.removedCount),
  focusedHunk: computed(() => focusedHunk.value),
  hasFoldableGaps,
  canSplit,
  canToggleContext,
  manualExpanded: computed(() => manualExpanded.value),
})
</script>

<template>
  <div ref="rootRef" class="diff-root">
    <span class="sr-only" aria-live="polite" aria-atomic="true">{{ liveAnnouncement }}</span>
    <div v-if="showToolbar && hasChanges" class="diff-toolbar">
      <div class="toolbar-group">
        <SegmentedChoice
          v-if="allowSplit"
          v-model="activeLayout"
          :items="LAYOUT_OPTIONS"
          :label="t('ui.diff.layoutAria')"
          compact
          class="layout-switch"
        />
        <SegmentedChoice
          v-if="canToggleContext"
          v-model="activeContext"
          :items="CONTEXT_OPTIONS"
          :label="t('ui.diff.contextAria')"
          compact
        />
        <UButton
          v-if="activeContext === 'folded' && manualExpanded"
          type="button"
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="icons.foldVertical"
          @click="resetExpansion"
        >
          {{ t('ui.diff.refold') }}
        </UButton>
      </div>

      <div class="toolbar-group">
        <span class="diff-stats tabular-nums">
          <span class="stat-add">+{{ structured.addedCount }}</span>
          <span class="stat-del">−{{ structured.removedCount }}</span>
          <span v-if="structured.hunkStarts.length" class="stat-hunks">
            {{
              t('ui.diff.hunkProgress', {
                current: focusedHunk + 1,
                total: structured.hunkStarts.length,
              })
            }}
          </span>
        </span>
        <template v-if="structured.hunkStarts.length > 1">
          <UButton
            type="button"
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.up"
            @click="jumpHunk(-1)"
          >
            {{ t('ui.diff.prevHunk') }}
          </UButton>
          <UButton
            type="button"
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.down"
            @click="jumpHunk(1)"
          >
            {{ t('ui.diff.nextHunk') }}
          </UButton>
        </template>
      </div>
    </div>

    <p v-if="!structured.complete" class="diff-incomplete-note">
      <UIcon :name="icons.warning" class="k-icon-14" aria-hidden="true" />
      <span>{{ t('ui.diff.incompleteNote') }}</span>
    </p>

    <p v-if="!hasChanges" class="diff-empty">{{ resolvedEmptyText }}</p>

    <div
      v-else
      ref="scrollRef"
      class="diff-scroll"
      :class="{ 'is-split': isSplit }"
      :style="isHeightClamped ? { maxHeight } : undefined"
    >
      <table ref="tableRef" class="diff-table">
        <colgroup v-if="isSplit">
          <col class="col-w-ln" />
          <col class="col-w-sign" />
          <col />
          <col class="col-w-ln" />
          <col class="col-w-sign" />
          <col />
        </colgroup>
        <colgroup v-else-if="isCompactUnified">
          <col class="col-w-ln-compact" />
          <col class="col-w-sign-compact" />
          <col />
        </colgroup>
        <colgroup v-else>
          <col class="col-w-ln" />
          <col class="col-w-ln" />
          <col class="col-w-sign" />
          <col />
        </colgroup>

        <tbody>
          <template
            v-for="(chunk, chunkIdx) in displayChunks"
            :key="`${chunk.kind}-${chunk.start}-${chunkIdx}`"
          >
            <!-- 可交互折叠区间：支持向上/向下按需多看上下文，无需离开对比视图 -->
            <tr v-if="chunk.kind === 'gap'" class="row-gap">
              <td :colspan="isSplit ? 6 : isCompactUnified ? 3 : 4">
                <div class="gap-bar">
                  <div class="gap-actions">
                    <button
                      v-if="chunk.start > 0 && chunk.count > expandStep"
                      type="button"
                      class="gap-btn"
                      @click="expandGap(chunk.start, chunk.end, 'down')"
                    >
                      <UIcon :name="icons.chevronsDown" class="k-icon-13" aria-hidden="true" />
                      <span>{{ t('ui.diff.expandDown', { count: expandStep }) }}</span>
                    </button>
                    <button
                      type="button"
                      class="gap-btn"
                      @click="expandGap(chunk.start, chunk.end, 'all')"
                    >
                      <UIcon :name="icons.unfoldVertical" class="k-icon-13" aria-hidden="true" />
                      <span>{{ t('ui.diff.expandAll', { count: chunk.count }) }}</span>
                    </button>
                    <button
                      v-if="chunk.end < structured.lines.length && chunk.count > expandStep"
                      type="button"
                      class="gap-btn"
                      @click="expandGap(chunk.start, chunk.end, 'up')"
                    >
                      <UIcon :name="icons.chevronsUp" class="k-icon-13" aria-hidden="true" />
                      <span>{{ t('ui.diff.expandUp', { count: expandStep }) }}</span>
                    </button>
                  </div>
                  <span class="gap-context">
                    <template v-if="chunk.sectionHeading">
                      <span class="gap-anchor">{{ chunk.sectionHeading }}</span>
                    </template>
                    <template v-else>{{ gapRangeText(chunk.start, chunk.end) }}</template>
                  </span>
                </div>
              </td>
            </tr>

            <!-- 左右双栏 Split -->
            <template v-else-if="isSplit">
              <tr
                v-for="row in chunk.splitRows"
                :key="`${row.item.index}-${row.item.left?.oldLine ?? 'n'}-${row.item.right?.newLine ?? 'n'}`"
                :data-line-idx="row.item.index"
                :data-right-line-idx="row.item.right?.index"
                :data-hunk-idx="row.item.hunkIndex >= 0 ? row.item.hunkIndex : undefined"
                :class="[
                  hunkRowClass(row.item.hunkIndex, row.isStart, row.isEnd),
                  { 'is-line-locate': isSplitRowHighlighted(row.item) },
                ]"
                @click="onHunkRowClick(row.item.hunkIndex)"
              >
                <td class="cell-ln tabular-nums" :class="cellClass(row.item.left)">
                  {{ row.item.left?.oldLine ?? '' }}
                </td>
                <td class="cell-sign" :class="cellClass(row.item.left)">
                  {{ row.item.left?.kind === 'remove' ? '−' : '' }}
                </td>
                <td class="cell-code" :class="cellClass(row.item.left)">
                  <template v-if="row.item.left && row.item.left.parts.length">
                    <template v-for="(part, pIdx) in row.item.left.parts" :key="pIdx">
                      <mark v-if="partClass(part)" :class="partClass(part)">{{ part.text }}</mark>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </template>
                  <template v-else>&nbsp;</template>
                </td>
                <td class="cell-ln split-mid tabular-nums" :class="cellClass(row.item.right)">
                  {{ row.item.right?.newLine ?? '' }}
                </td>
                <td class="cell-sign" :class="cellClass(row.item.right)">
                  {{ row.item.right?.kind === 'add' ? '+' : '' }}
                </td>
                <td class="cell-code" :class="cellClass(row.item.right)">
                  <template v-if="row.item.right && row.item.right.parts.length">
                    <template v-for="(part, pIdx) in row.item.right.parts" :key="pIdx">
                      <mark v-if="partClass(part)" :class="partClass(part)">{{ part.text }}</mark>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </template>
                  <template v-else>&nbsp;</template>
                </td>
              </tr>
            </template>

            <!-- 单栏 Unified -->
            <template v-else>
              <tr
                v-for="row in chunk.unifiedRows"
                :key="row.item.index"
                :data-line-idx="row.item.index"
                :data-hunk-idx="row.item.hunkIndex >= 0 ? row.item.hunkIndex : undefined"
                :class="[
                  `row-${row.item.kind}`,
                  hunkRowClass(row.item.hunkIndex, row.isStart, row.isEnd),
                  { 'is-line-locate': highlightedLineIdx === row.item.index },
                ]"
                @click="onHunkRowClick(row.item.hunkIndex)"
              >
                <template v-if="isCompactUnified">
                  <td class="cell-ln cell-ln-compact tabular-nums">
                    {{ row.item.newLine ?? row.item.oldLine ?? '' }}
                  </td>
                </template>
                <template v-else>
                  <td class="cell-ln tabular-nums">{{ row.item.oldLine ?? '' }}</td>
                  <td class="cell-ln tabular-nums">{{ row.item.newLine ?? '' }}</td>
                </template>
                <td class="cell-sign">
                  {{ row.item.kind === 'add' ? '+' : row.item.kind === 'remove' ? '−' : '' }}
                </td>
                <td class="cell-code">
                  <template v-if="row.item.parts.length">
                    <template v-for="(part, pIdx) in row.item.parts" :key="pIdx">
                      <mark v-if="partClass(part)" :class="partClass(part)">{{ part.text }}</mark>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </template>
                  <template v-else>&nbsp;</template>
                </td>
              </tr>
            </template>
          </template>
        </tbody>
      </table>
    </div>

    <button
      v-if="hasChanges && showBottomToggle"
      type="button"
      class="diff-expand-footer"
      :aria-expanded="activeContext === 'full'"
      @click="activeContext = activeContext === 'folded' ? 'full' : 'folded'"
    >
      <UIcon
        :name="activeContext === 'folded' ? icons.unfoldVertical : icons.foldVertical"
        class="k-icon-13"
        aria-hidden="true"
      />
      <span v-if="activeContext === 'folded'" class="tabular-nums">
        {{ t('ui.diff.expandFull', { count: structured.lines.length }) }}
      </span>
      <span v-else>{{ t('ui.diff.collapseView') }}</span>
    </button>
  </div>
</template>

<style scoped>
.diff-root {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-bright);
}
:is(.diff-toolbar, .toolbar-group, .gap-bar) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
}
.diff-toolbar {
  justify-content: space-between;
  gap: 6px 10px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
}
.toolbar-group {
  gap: 6px;
}
.diff-stats {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
}
:is(.stat-add, .stat-del, .is-hunk-active .cell-ln, .gap-anchor) {
  font-weight: 600;
}
.stat-hunks {
  font-family: var(--font-sans);
  color: var(--ui-text-muted);
}
.diff-incomplete-note {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
  font-size: 12px;
  color: var(--ui-warning);
}
.diff-empty {
  padding: 12px;
  font-size: 13px;
  color: var(--ui-text-muted);
}
.diff-scroll {
  overflow: auto;
}
.diff-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.65;
}
.diff-table tbody td {
  vertical-align: top;
}
.col-w-ln {
  width: 44px;
}
.col-w-ln-compact {
  width: 36px;
}
.col-w-sign {
  width: 22px;
}
.col-w-sign-compact {
  width: 16px;
}
:is(.cell-ln, .cell-sign) {
  user-select: none;
}
.cell-ln {
  --diff-cell-bg: var(--ui-bg-muted);
  padding: 1px 8px 1px 4px;
  border-right: 1px solid var(--ui-border-muted);
  text-align: right;
  font-size: 12px;
  color: var(--ui-text-dimmed);
}
.cell-ln-compact {
  padding-inline: 2px 4px;
}
.cell-sign {
  padding: 1px 0;
  text-align: center;
  font-weight: 700;
}
.cell-code {
  padding: 1px 10px 1px 6px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--ui-text-toned);
}
.split-mid {
  border-left: 1px solid var(--ui-border-accented);
}
:is(.cell-ln, .cell-pad, .cell-add, .cell-remove),
:is(.row-add, .row-remove) td {
  background: var(--diff-cell-bg);
}
:is(.row-add td, .cell-add) {
  --diff-cell-bg: var(--ui-diff-add-bg);
}
:is(.row-add .cell-ln, .cell-ln.cell-add) {
  --diff-cell-bg: var(--ui-diff-add-gutter);
  border-right-color: var(--ui-diff-add-mark);
}
:is(.stat-add, .row-add .cell-ln, .cell-ln.cell-add, .row-add .cell-sign, .cell-sign.cell-add) {
  color: var(--ui-success);
}
:is(.row-add .cell-code, .cell-code.cell-add) {
  color: var(--ui-text-highlighted);
}
:is(.row-remove td, .cell-remove) {
  --diff-cell-bg: var(--ui-diff-del-bg);
}
:is(.row-remove .cell-ln, .cell-ln.cell-remove) {
  --diff-cell-bg: var(--ui-diff-del-gutter);
  border-right-color: var(--ui-diff-del-mark);
}
:is(
  .stat-del,
  .row-remove .cell-ln,
  .cell-ln.cell-remove,
  .row-remove .cell-sign,
  .cell-sign.cell-remove
) {
  color: var(--ui-error);
}
:is(.row-remove .cell-code, .cell-code.cell-remove) {
  color: var(--ui-text);
}
.cell-pad {
  --diff-cell-bg: var(--ui-bg-muted);
}
:is(.diff-mark-add, .diff-mark-del) {
  padding: 0 1px;
  color: var(--ui-text-highlighted);
}
.diff-mark-add {
  background: var(--ui-diff-add-mark);
  font-weight: 600;
}
.diff-mark-del {
  background: var(--ui-diff-del-mark);
}
:where(.diff-table tbody tr:not(.row-gap)) > td:first-child {
  border-left: 3px solid transparent;
}
.is-hunk-active > td:first-child {
  border-left-color: var(--ui-info);
}
.is-hunk-start > td {
  border-top: 1px solid var(--ui-info);
}
.is-hunk-end > td {
  border-bottom: 1px solid var(--ui-info);
}
.is-line-locate > td {
  --diff-cell-bg: color-mix(in srgb, var(--ui-warning) 18%, var(--ui-bg-bright));
  background: var(--diff-cell-bg);
}
.is-line-locate > td:first-child {
  border-left-color: var(--ui-warning);
}
.is-hunk-pulse > td {
  animation: diff-hunk-arrive 650ms ease-out;
}
@keyframes diff-hunk-arrive {
  0% {
    background-color: color-mix(
      in srgb,
      var(--ui-info) 22%,
      var(--diff-cell-bg, var(--ui-bg-bright))
    );
  }
  100% {
    background-color: var(--diff-cell-bg, var(--ui-bg-bright));
  }
}
@media (prefers-reduced-motion: reduce) {
  .is-hunk-pulse > td {
    animation: none;
  }
}
.row-gap td {
  padding: 0;
  border-top: 1px solid var(--ui-border);
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-diff-hunk-bg);
}
.gap-bar {
  justify-content: space-between;
  gap: 6px 12px;
  padding: 4px 10px;
  font-family: var(--font-sans);
  font-size: 12px;
  color: var(--ui-diff-hunk-fg);
}
.gap-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.gap-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border: 1px solid var(--ui-diff-hunk-fg);
  background: var(--ui-bg);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.45;
  color: var(--ui-diff-hunk-fg);
  cursor: pointer;
}
.gap-btn:hover {
  border-color: var(--ui-selected);
  background: var(--ui-selected);
  color: var(--ui-on-selected);
}
.gap-context {
  font-size: 12px;
  color: var(--ui-text-muted);
  overflow-wrap: anywhere;
}
.gap-anchor {
  color: var(--ui-diff-hunk-fg);
}
.diff-expand-footer {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  padding: 6px 12px;
  border-top: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-toned);
  cursor: pointer;
}
.diff-expand-footer:hover {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
}

/* 窄容器下隐藏双栏切换，避免过窄断行 */
@container (max-width: 739.98px) {
  .layout-switch {
    display: none;
  }
}
@media (pointer: coarse) {
  :is(.gap-btn, .diff-expand-footer) {
    min-height: 36px;
  }
}
</style>
