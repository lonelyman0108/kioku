import {
  effectiveBootMode,
  normalizeSlugList,
  stripDuplicateLeadingHeading,
  type DreamSuggestionView,
  type EntrySnapshot,
} from '@kioku/contracts'

import { t } from './i18n'
import {
  bootModeLabels,
  entryFieldLabels,
  entryKindLabels,
  entryTabLabels,
  envDisplayName,
} from './labels'
import { runtimeName } from './runtimes'
import { formatTime } from './time'

// 历史版本与整理建议的正文按行对比与词级行内高亮
export type DiffLine = { kind: 'same' | 'add' | 'remove'; text: string }
export type DiffRow = DiffLine | { kind: 'skip'; count: number }

export interface InlineDiffPart {
  kind: 'same' | 'add' | 'remove'
  text: string
}

export interface DiffHunkRange {
  index: number
  start: number
  end: number
}

export interface DiffHunkRect {
  index: number
  top: number
  bottom: number
}

export interface NumberedDiffLine extends DiffLine {
  index: number
  oldLine: number | null
  newLine: number | null
  hunkIndex: number
  parts: InlineDiffPart[]
}

export interface StructuredDiff {
  lines: NumberedDiffLine[]
  complete: boolean
  addedCount: number
  removedCount: number
  hunkStarts: number[]
  hunks: readonly DiffHunkRange[]
}

export interface DiffVisibleChunk {
  kind: 'visible'
  start: number
  end: number
}

export interface DiffGapChunk {
  kind: 'gap'
  start: number
  end: number
  count: number
  sectionHeading: string | null
}

export type DiffDisplayChunk = DiffVisibleChunk | DiffGapChunk

export interface SplitDiffPair {
  index: number
  hunkIndex: number
  left: NumberedDiffLine | null
  right: NumberedDiffLine | null
}

export interface MarkedDiffRow<T> {
  item: T
  isStart: boolean
  isEnd: boolean
}

export interface SnapshotFieldChange {
  field: string
  label: string
  before: string
  after: string
}

const MAX_CELLS = 2_000_000
const MAX_INLINE_CELLS = 40_000
const INLINE_TOKEN_RE = /[A-Za-z0-9._/:|-]+|[\u4e00-\u9fff]|[^\sA-Za-z0-9\u4e00-\u9fff]+|\s+/g

export function diffLines(before: string, after: string): DiffLine[] {
  return diffWithStatus(before, after).lines
}

const splitLines = (text: string) => text.replace(/\r\n/g, '\n').split('\n')

function mergeInlineParts(parts: InlineDiffPart[]): InlineDiffPart[] {
  const out: InlineDiffPart[] = []
  for (const part of parts) {
    if (!part.text) continue
    const last = out.at(-1)
    if (last && last.kind === part.kind) {
      last.text += part.text
    } else {
      out.push({ ...part })
    }
  }
  return out
}

// 词/字级行内对比：按英文标识符、中文单字、标点与空白切分后做 LCS，避免整行标红难以辨认
export function computeInlineDiffParts(
  before: string,
  after: string,
): { removed: InlineDiffPart[]; added: InlineDiffPart[] } {
  const a = before.match(INLINE_TOKEN_RE) ?? []
  const b = after.match(INLINE_TOKEN_RE) ?? []
  if (!a.length || !b.length || a.length * b.length > MAX_INLINE_CELLS) {
    return {
      removed: before ? [{ kind: 'same', text: before }] : [],
      added: after ? [{ kind: 'same', text: after }] : [],
    }
  }
  const n = a.length
  const m = b.length
  const width = m + 1
  const lcs = new Uint16Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] =
        a[i] === b[j]
          ? lcs[(i + 1) * width + j + 1]! + 1
          : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!)
    }
  }
  const removed: InlineDiffPart[] = []
  const added: InlineDiffPart[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      removed.push({ kind: 'same', text: a[i]! })
      added.push({ kind: 'same', text: b[j]! })
      i++
      j++
    } else if (lcs[(i + 1) * width + j]! >= lcs[i * width + j + 1]!) {
      removed.push({ kind: 'remove', text: a[i++]! })
    } else {
      added.push({ kind: 'add', text: b[j++]! })
    }
  }
  while (i < n) removed.push({ kind: 'remove', text: a[i++]! })
  while (j < m) added.push({ kind: 'add', text: b[j++]! })
  return {
    removed: mergeInlineParts(removed),
    added: mergeInlineParts(added),
  }
}

export function computeStructuredDiff(before: string | null, after: string): StructuredDiff {
  let rawLines: DiffLine[]
  let complete = true
  if (before === null) {
    rawLines = splitLines(after).map((text): DiffLine => ({ kind: 'add', text }))
  } else {
    const res = diffWithStatus(before, after)
    rawLines = res.lines
    complete = res.complete
  }

  let oldLine = 1
  let newLine = 1
  let addedCount = 0
  let removedCount = 0
  const hunkStarts: number[] = []
  const hunks: DiffHunkRange[] = []
  let activeHunk: DiffHunkRange | null = null

  const lines: NumberedDiffLine[] = rawLines.map((line, index) => {
    const isChange = line.kind !== 'same'
    let hunkIndex = -1
    if (isChange) {
      if (!activeHunk) {
        hunkStarts.push(index)
        activeHunk = { index: hunks.length, start: index, end: index + 1 }
        hunks.push(activeHunk)
      } else {
        activeHunk.end = index + 1
      }
      hunkIndex = activeHunk.index
    } else {
      activeHunk = null
    }
    if (line.kind === 'add') addedCount++
    else if (line.kind === 'remove') removedCount++

    const oldLn = line.kind === 'add' ? null : oldLine++
    const newLn = line.kind === 'remove' ? null : newLine++
    return {
      ...line,
      index,
      oldLine: oldLn,
      newLine: newLn,
      hunkIndex,
      parts: line.text ? [{ kind: 'same', text: line.text }] : [],
    }
  })

  // 为相邻的成对删/增块补算行内词级差异
  let cursor = 0
  while (cursor < lines.length) {
    if (lines[cursor]!.kind !== 'remove') {
      cursor++
      continue
    }
    const delStart = cursor
    while (cursor < lines.length && lines[cursor]!.kind === 'remove') cursor++
    const addStart = cursor
    while (cursor < lines.length && lines[cursor]!.kind === 'add') cursor++
    const pairs = Math.min(addStart - delStart, cursor - addStart)
    for (let k = 0; k < pairs; k++) {
      const delLine = lines[delStart + k]!
      const addLine = lines[addStart + k]!
      const inline = computeInlineDiffParts(delLine.text, addLine.text)
      delLine.parts = inline.removed
      addLine.parts = inline.added
    }
  }

  return { lines, complete, addedCount, removedCount, hunkStarts, hunks }
}

export function findNearestMarkdownHeading(
  lines: readonly NumberedDiffLine[],
  atIndex: number,
): string | null {
  const start = Math.min(atIndex, lines.length - 1)
  for (let i = start; i >= 0; i--) {
    const text = lines[i]!.text.trim()
    if (/^#{1,3}\s+\S/.test(text)) return text
  }
  return null
}

// 计算默认折叠态可见行掩码：仅展开每处改动及其上下 context 行；无改动时全部可见
export function buildDiffVisibilityMask(
  lines: readonly NumberedDiffLine[],
  hunkStarts: readonly number[],
  context = 3,
): boolean[] {
  const total = lines.length
  const mask = new Array<boolean>(total).fill(false)
  if (!hunkStarts.length) {
    mask.fill(true)
    return mask
  }
  const safeContext = Math.max(0, Math.floor(context))
  for (let i = 0; i < total; i++) {
    if (lines[i]!.kind !== 'same') {
      const from = Math.max(0, i - safeContext)
      const to = Math.min(total - 1, i + safeContext)
      for (let k = from; k <= to; k++) mask[k] = true
    }
  }
  return mask
}

// 对指定省略区间按方向展开上下文（up 从底部向上、down 从顶部向下、all 全部展开）
export function expandDiffGap(
  visibleMask: readonly boolean[],
  start: number,
  end: number,
  direction: 'up' | 'down' | 'all',
  expandStep: number,
): boolean[] {
  const next = [...visibleMask]
  const clampedStart = Math.max(0, start)
  const clampedEnd = Math.min(next.length, end)
  const safeStep = Math.max(1, Math.floor(expandStep))
  if (direction === 'all') {
    for (let i = clampedStart; i < clampedEnd; i++) next[i] = true
  } else if (direction === 'up') {
    const from = Math.max(clampedStart, clampedEnd - safeStep)
    for (let i = from; i < clampedEnd; i++) next[i] = true
  } else {
    const to = Math.min(clampedEnd, clampedStart + safeStep)
    for (let i = clampedStart; i < to; i++) next[i] = true
  }
  return next
}

// 按可见行掩码计算可交互折叠分段，支持在任意省略段向上/向下按需展开上下文
export function buildDiffDisplayChunks(
  lines: readonly NumberedDiffLine[],
  visibleMask: readonly boolean[],
  fullMode = false,
): DiffDisplayChunk[] {
  const total = lines.length
  const chunks: DiffDisplayChunk[] = []
  let i = 0
  while (i < total) {
    if (fullMode || visibleMask[i]) {
      const start = i
      while (i < total && (fullMode || visibleMask[i])) i++
      chunks.push({ kind: 'visible', start, end: i })
    } else {
      const start = i
      while (i < total && !visibleMask[i]) i++
      chunks.push({
        kind: 'gap',
        start,
        end: i,
        count: i - start,
        sectionHeading: findNearestMarkdownHeading(lines, i - 1),
      })
    }
  }
  return chunks
}

// 将可见区间内的连续删/增行配对为左右双栏行
export function buildSplitDiffPairs(
  lines: readonly NumberedDiffLine[],
  start: number,
  end: number,
): SplitDiffPair[] {
  const out: SplitDiffPair[] = []
  let i = start
  while (i < end) {
    const line = lines[i]!
    if (line.kind === 'same') {
      out.push({ index: line.index, hunkIndex: -1, left: line, right: line })
      i++
      continue
    }
    const dels: NumberedDiffLine[] = []
    const adds: NumberedDiffLine[] = []
    const firstIdx = line.index
    while (i < end && lines[i]!.kind === 'remove') dels.push(lines[i++]!)
    while (i < end && lines[i]!.kind === 'add') adds.push(lines[i++]!)
    const rows = Math.max(dels.length, adds.length)
    for (let r = 0; r < rows; r++) {
      out.push({
        index: r === 0 ? firstIdx : (dels[r]?.index ?? adds[r]?.index ?? firstIdx),
        hunkIndex: dels[r]?.hunkIndex ?? adds[r]?.hunkIndex ?? line.hunkIndex,
        left: dels[r] ?? null,
        right: adds[r] ?? null,
      })
    }
  }
  return out
}

const SCROLL_EDGE_EPSILON = 2
const FOCUS_LINE_RATIO = 0.3

function distanceToFocusLine(rect: DiffHunkRect, anchorY: number): number {
  if (anchorY < rect.top) return rect.top - anchorY
  if (anchorY > rect.bottom) return anchorY - rect.bottom
  return 0
}

// 按视口几何位置解析当前应聚焦的变更块下标：触顶锁首块、触底且末块可见锁可见最末块，常规按上部焦线判定
export function resolveActiveHunkFromGeometry(
  hunkRects: readonly DiffHunkRect[],
  viewportTop: number,
  viewportHeight: number,
  scrollTop: number,
  maxScroll: number,
): number {
  if (!hunkRects.length) return -1
  if (scrollTop <= SCROLL_EDGE_EPSILON) {
    return hunkRects[0]!.index
  }

  const safeHeight = Math.max(0, viewportHeight)
  const viewportBottom = viewportTop + safeHeight
  const isVisible = (rect: DiffHunkRect) => rect.bottom > viewportTop && rect.top < viewportBottom

  if (maxScroll > 0 && maxScroll - scrollTop <= SCROLL_EDGE_EPSILON) {
    const last = hunkRects[hunkRects.length - 1]!
    if (isVisible(last)) {
      return last.index
    }
  }

  const anchorY = viewportTop + safeHeight * FOCUS_LINE_RATIO
  const covering = hunkRects.find((rect) => rect.top <= anchorY && rect.bottom >= anchorY)
  if (covering) return covering.index

  let bestVisible: DiffHunkRect | null = null
  let bestVisibleDist = Number.POSITIVE_INFINITY
  for (const rect of hunkRects) {
    if (!isVisible(rect)) continue
    const dist = distanceToFocusLine(rect, anchorY)
    if (dist < bestVisibleDist) {
      bestVisibleDist = dist
      bestVisible = rect
    }
  }
  if (bestVisible) return bestVisible.index

  let latestPassed: DiffHunkRect | null = null
  for (const rect of hunkRects) {
    if (rect.bottom <= anchorY) {
      if (!latestPassed || rect.bottom > latestPassed.bottom) {
        latestPassed = rect
      }
    }
  }
  if (latestPassed) return latestPassed.index

  return hunkRects[0]!.index
}

// 为连续变更行标注块首与块尾，单栏与双栏统一据此绘制整块上下边界
export function markHunkBoundaries<T extends { hunkIndex: number }>(
  rows: readonly T[],
): MarkedDiffRow<T>[] {
  return rows.map((item, idx) => ({
    item,
    isStart: item.hunkIndex >= 0 && rows[idx - 1]?.hunkIndex !== item.hunkIndex,
    isEnd: item.hunkIndex >= 0 && rows[idx + 1]?.hunkIndex !== item.hunkIndex,
  }))
}

export function formatHunkJumpAnnouncement(
  prev: number,
  next: number,
  total: number,
  delta: number,
): string {
  if (delta > 0 && next < prev) {
    return t('diff.jumpWrappedFirst', { index: next + 1, total })
  }
  if (delta < 0 && next > prev) {
    return t('diff.jumpWrappedLast', { index: next + 1, total })
  }
  return t('diff.jumpCurrent', { index: next + 1, total })
}

export function diffWithStatus(
  before: string,
  after: string,
): { lines: DiffLine[]; complete: boolean } {
  const a = splitLines(before)
  const b = splitLines(after)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const head = a.slice(0, start).map((text): DiffLine => ({ kind: 'same', text }))
  const tail = a.slice(endA).map((text): DiffLine => ({ kind: 'same', text }))
  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  return {
    lines: [...head, ...diffMiddle(midA, midB), ...tail],
    complete: midA.length * midB.length <= MAX_CELLS,
  }
}

function diffMiddle(a: string[], b: string[]): DiffLine[] {
  const removed = a.map((text): DiffLine => ({ kind: 'remove', text }))
  const added = b.map((text): DiffLine => ({ kind: 'add', text }))
  if (!a.length || !b.length || a.length * b.length > MAX_CELLS) return [...removed, ...added]
  const n = a.length
  const m = b.length
  const width = m + 1
  const lcs = new Uint32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] =
        a[i] === b[j]
          ? lcs[(i + 1) * width + j + 1]! + 1
          : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!)
    }
  }
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i]! })
      i++
      j++
    } else if (lcs[(i + 1) * width + j]! >= lcs[i * width + j + 1]!) {
      out.push({ kind: 'remove', text: a[i++]! })
    } else {
      out.push({ kind: 'add', text: b[j++]! })
    }
  }
  while (i < n) out.push({ kind: 'remove', text: a[i++]! })
  while (j < m) out.push({ kind: 'add', text: b[j++]! })
  return out
}

export function collapseUnchanged(lines: DiffLine[], context = 3): DiffRow[] {
  const keep = lines.map(() => false)
  lines.forEach((line, index) => {
    if (line.kind === 'same') return
    for (
      let k = Math.max(0, index - context);
      k <= Math.min(lines.length - 1, index + context);
      k++
    ) {
      keep[k] = true
    }
  })
  const rows: DiffRow[] = []
  let skipped = 0
  lines.forEach((line, index) => {
    if (keep[index]) {
      if (skipped) rows.push({ kind: 'skip', count: skipped })
      skipped = 0
      rows.push(line)
    } else {
      skipped++
    }
  })
  if (skipped) rows.push({ kind: 'skip', count: skipped })
  return rows
}

function formatList(
  values: readonly string[],
  emptyText: string,
  mapper?: (item: string) => string,
): string {
  const list = normalizeSlugList(values)
  if (!list.length) return emptyText
  return (mapper ? list.map(mapper) : list).join(t('common.listSep'))
}

// 对比两个历史快照的元数据属性变动（不含正文），用于修复纯元数据变动无对比内容的问题
export function diffEntrySnapshots(
  prev: EntrySnapshot | null | undefined,
  curr: EntrySnapshot,
): SnapshotFieldChange[] {
  if (!prev) return []
  const changes: SnapshotFieldChange[] = []
  const unset = t('diff.unset')
  const cleared = t('diff.cleared')
  const unlimited = t('diff.unlimited')
  const permanent = t('diff.permanent')
  const push = (field: string, before: string, after: string) => {
    changes.push({
      field,
      label: entryFieldLabels[field] ?? field,
      before,
      after,
    })
  }

  if (prev.title !== curr.title) {
    push('title', prev.title || unset, curr.title || cleared)
  }
  const prevSummary = prev.summary?.trim() ?? ''
  const currSummary = curr.summary?.trim() ?? ''
  if (prevSummary !== currSummary) {
    push('summary', prevSummary || unset, currSummary || cleared)
  }
  if (prev.bootMode !== undefined || curr.bootMode !== undefined) {
    const prevMode = effectiveBootMode(prev)
    const currMode = effectiveBootMode(curr)
    if (prevMode !== currMode) {
      push('bootMode', bootModeLabels[prevMode], bootModeLabels[currMode])
    }
  } else if (prev.isPinned !== curr.isPinned) {
    push(
      'isPinned',
      prev.isPinned ? entryTabLabels.pinned : entryTabLabels.regular,
      curr.isPinned ? entryTabLabels.pinned : entryTabLabels.regular,
    )
  }
  const prevDisclosure = prev.disclosure?.trim() ?? ''
  const currDisclosure = curr.disclosure?.trim() ?? ''
  if (prevDisclosure !== currDisclosure) {
    push('disclosure', prevDisclosure || unset, currDisclosure || cleared)
  }
  if (prev.kind !== curr.kind) {
    push('kind', entryKindLabels[prev.kind], entryKindLabels[curr.kind])
  }

  const prevTopics = normalizeSlugList(prev.topics)
  const currTopics = normalizeSlugList(curr.topics)
  if (prevTopics.join('\n') !== currTopics.join('\n')) {
    push('topics', formatList(prevTopics, unset), formatList(currTopics, cleared))
  }

  const prevEnvs = normalizeSlugList(prev.envs)
  const currEnvs = normalizeSlugList(curr.envs)
  if (prevEnvs.join('\n') !== currEnvs.join('\n')) {
    push(
      'envs',
      formatList(prevEnvs, unlimited, envDisplayName),
      formatList(currEnvs, unlimited, envDisplayName),
    )
  }

  const prevRealms = normalizeSlugList(prev.realms)
  const currRealms = normalizeSlugList(curr.realms)
  if (prevRealms.join('\n') !== currRealms.join('\n')) {
    push('realms', formatList(prevRealms, unlimited), formatList(currRealms, unlimited))
  }

  const prevProjects = normalizeSlugList(prev.projects)
  const currProjects = normalizeSlugList(curr.projects)
  if (prevProjects.join('\n') !== currProjects.join('\n')) {
    push('projects', formatList(prevProjects, unlimited), formatList(currProjects, unlimited))
  }

  const prevRuntimes = normalizeSlugList(prev.runtimes)
  const currRuntimes = normalizeSlugList(curr.runtimes)
  if (prevRuntimes.join('\n') !== currRuntimes.join('\n')) {
    push(
      'runtimes',
      formatList(prevRuntimes, unlimited, runtimeName),
      formatList(currRuntimes, unlimited, runtimeName),
    )
  }

  if (prev.validTo !== curr.validTo) {
    push(
      'validTo',
      prev.validTo ? formatTime(prev.validTo) : permanent,
      curr.validTo ? formatTime(curr.validTo) : permanent,
    )
  }

  return changes
}

// 判断一条规范整理建议是否仅涉及改标题或现行概要，不改写大段正文（用于待处理页纯标题速审表）
export function isTitleOnlyTidy(suggestion: DreamSuggestionView): boolean {
  if (suggestion.kind !== 'tidy') return false
  const base =
    (suggestion.keepId
      ? suggestion.entries.find((e) => e.id === suggestion.keepId)
      : suggestion.entries[0]) ?? suggestion.entries[0]
  if (!base) return false

  const proposedTitle = suggestion.proposedTitle?.trim() ?? ''
  const titleChanged = Boolean(proposedTitle && proposedTitle !== base.title)
  const summaryChanged = Boolean(
    suggestion.proposedSummary !== undefined &&
    suggestion.proposedSummary !== null &&
    suggestion.proposedSummary.trim() !== (base.summary?.trim() ?? ''),
  )
  if (!titleChanged && !summaryChanged) return false
  if (suggestion.archivedNotes && suggestion.archivedNotes.length > 0) return false
  if (!suggestion.proposedContent) return true

  const beforeRaw = base.content.trim()
  const afterRaw = suggestion.proposedContent.trim()
  if (beforeRaw === afterRaw) return true

  const beforeClean = stripDuplicateLeadingHeading(base.title, base.content).trim()
  const afterClean = stripDuplicateLeadingHeading(
    proposedTitle || base.title,
    suggestion.proposedContent,
  ).trim()
  return beforeClean === afterClean
}
