import { z } from 'zod'

import { extractCredentialPlaceholders, extractTargetShortIds } from './links'
import { createMarkdownFenceTracker } from './markdown'

export const ENTRY_CONTENT_MAX = 100_000

export const CaptureIntegrity = z.object({
  intact: z.boolean(),
  linksBefore: z.number().int(),
  linksAfter: z.number().int(),
  missingLinks: z.array(z.string()),
  credsBefore: z.number().int(),
  credsAfter: z.number().int(),
  missingCreds: z.array(z.string()),
  severeShrink: z.boolean(),
})
export type CaptureIntegrity = z.infer<typeof CaptureIntegrity>

const H2_HEADING_RE = /^ {0,3}##[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/

// 提取正文中的二级标题（跳过围栏代码块），供随手记按小节插入使用
export function extractMarkdownHeadings(content: string): string[] {
  const headings: string[] = []
  const seen = new Set<string>()
  const fence = createMarkdownFenceTracker()
  for (const raw of content.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (fence.step(line)) continue
    const heading = H2_HEADING_RE.exec(line)?.[1]?.trim()
    if (heading && !seen.has(heading)) {
      seen.add(heading)
      headings.push(heading)
    }
  }
  return headings
}

function formatAppendSnippet(note: string): string {
  const trimmed = note.replace(/\r\n/g, '\n').trim()
  if (!trimmed) return ''
  // 多行或已带列表/标题前缀时保持原结构，单行普通文本格式化为无序列表项
  if (trimmed.includes('\n') || /^([-*+]\s|\d+\.\s|#{1,6}\s|> )/.test(trimmed)) {
    return trimmed
  }
  return `- ${trimmed}`
}

function stripOuterBlankLines(lines: readonly string[]): string[] {
  let start = 0
  let end = lines.length
  while (start < end && lines[start]!.trim() === '') start++
  while (end > start && lines[end - 1]!.trim() === '') end--
  return lines.slice(start, end)
}

// 确定性将一条记录追加到指定二级小节末尾（或文档末尾），不改写任何既有段落
export function applyMarkdownAppend(
  content: string,
  note: string,
  heading?: string | null,
): { content: string; matchedHeading: string | null } {
  const snippet = formatAppendSnippet(note)
  if (!snippet) return { content, matchedHeading: null }

  const normalizedContent = content.replace(/\r\n/g, '\n')
  const want = heading
    ?.trim()
    .replace(/^#{1,6}[ \t]+/, '')
    .trim()
  if (!want) {
    const base = normalizedContent.trimEnd()
    return {
      content: base ? `${base}\n${snippet}` : snippet,
      matchedHeading: null,
    }
  }

  const lines = normalizedContent.split('\n')
  const fence = createMarkdownFenceTracker()
  let matchIndex = -1
  let matchedName: string | null = null

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (fence.step(line)) continue
    const h = H2_HEADING_RE.exec(line)?.[1]?.trim()
    if (!h) continue
    if (h === want || (matchIndex === -1 && h.toLowerCase() === want.toLowerCase())) {
      matchIndex = i
      matchedName = h
      if (h === want) break
    }
  }

  if (matchIndex === -1) {
    const base = normalizedContent.trimEnd()
    return {
      content: base ? `${base}\n${snippet}` : snippet,
      matchedHeading: null,
    }
  }

  // 找到该二级标题下直到下一个同级/更高级标题之间的最后一行非空内容
  let insertAt = lines.length
  fence.reset()
  for (let i = matchIndex + 1; i < lines.length; i++) {
    const line = lines[i]!
    if (fence.step(line)) continue
    if (/^ {0,3}#{1,2}[ \t]+/.test(line)) {
      insertAt = i
      break
    }
  }

  while (insertAt > matchIndex + 1 && lines[insertAt - 1]!.trim() === '') {
    insertAt--
  }
  lines.splice(insertAt, 0, snippet)
  return { content: lines.join('\n'), matchedHeading: matchedName }
}

export type CaptureLocalPatch =
  | { kind: 'insert_under_heading'; heading: string; text: string }
  | { kind: 'append'; text: string }
  | { kind: 'replace'; oldText: string; newText: string }

export type ApplyCapturePatchResult =
  | { ok: true; content: string; matchedHeading: string | null }
  | { ok: false; reason: string; unchanged?: boolean; overflow?: boolean }

export interface ApplyCapturePatchOptions {
  allowEmptyReplacement?: boolean | undefined
  allowEmptyResult?: boolean | undefined
  skipLengthLimit?: boolean | undefined
}

function finishPatchedContent(
  beforeNormalized: string,
  nextContent: string,
  matchedHeading: string | null,
  options?: ApplyCapturePatchOptions,
): ApplyCapturePatchResult {
  if (!options?.allowEmptyResult && !nextContent.trim()) {
    return { ok: false, reason: '修改后正文不能为空' }
  }
  if (nextContent === beforeNormalized) {
    return { ok: false, reason: '修改后正文与原文一致', unchanged: true }
  }
  if (!options?.skipLengthLimit && nextContent.length > ENTRY_CONTENT_MAX) {
    return {
      ok: false,
      reason: `归并后正文超过 ${ENTRY_CONTENT_MAX} 字符上限`,
      overflow: true,
    }
  }
  return { ok: true, content: nextContent, matchedHeading }
}

function joinAfterLineDeletion(before: string, after: string): string {
  if (!before) return after.replace(/^\n+/, '')
  if (!after) return before.replace(/\n+$/, '')
  const trailing = /\n+$/.exec(before)?.[0].length ?? 0
  const leading = /^\n+/.exec(after)?.[0].length ?? 0
  if (trailing + leading >= 3) {
    return `${before.replace(/\n+$/, '')}\n\n${after.replace(/^\n+/, '')}`
  }
  return before + after
}

function deleteUniqueSubstring(
  source: string,
  start: number,
  end: number,
  oldNorm: string,
): string {
  const prevNl = start === 0 ? -1 : source.lastIndexOf('\n', start - 1)
  const lineStart = prevNl === -1 ? 0 : prevNl + 1
  const onlyIndentBefore = /^[ \t]*$/.test(source.slice(lineStart, start))

  if (oldNorm.endsWith('\n') && onlyIndentBefore) {
    return joinAfterLineDeletion(source.slice(0, lineStart), source.slice(end))
  }

  const nextNl = source.indexOf('\n', end)
  const lineEnd = nextNl === -1 ? source.length : nextNl
  const onlySpaceAfter = /^[ \t]*$/.test(source.slice(end, lineEnd))

  if (onlyIndentBefore && onlySpaceAfter) {
    let sliceStart = lineStart
    let sliceEnd = lineEnd
    if (lineEnd < source.length && source[lineEnd] === '\n') {
      sliceEnd = lineEnd + 1
    } else if (lineStart > 0 && source[lineStart - 1] === '\n') {
      sliceStart = lineStart - 1
    }
    return joinAfterLineDeletion(source.slice(0, sliceStart), source.slice(sliceEnd))
  }

  return source.slice(0, start) + source.slice(end)
}

function replaceUniqueText(
  source: string,
  oldText: string,
  newText: string,
  scopeLabel: string,
  options?: ApplyCapturePatchOptions,
): { ok: true; content: string } | { ok: false; reason: string } {
  const oldNorm = oldText.replace(/\r\n/g, '\n')
  const newNorm = newText.replace(/\r\n/g, '\n')
  if (!oldNorm.trim()) return { ok: false, reason: '待替换片段为空' }
  const isDeleting = Boolean(options?.allowEmptyReplacement) && newNorm === ''
  if (!isDeleting && !newNorm.trim()) return { ok: false, reason: '替换内容为空' }

  const firstIdx = source.indexOf(oldNorm)
  if (firstIdx !== -1) {
    if (source.indexOf(oldNorm, firstIdx + 1) !== -1) {
      return { ok: false, reason: `待替换片段在${scopeLabel}中出现多处，无法唯一定位` }
    }
    const endIdx = firstIdx + oldNorm.length
    const next = isDeleting
      ? deleteUniqueSubstring(source, firstIdx, endIdx, oldNorm)
      : source.slice(0, firstIdx) + newNorm + source.slice(endIdx)
    return { ok: true, content: next }
  }

  // 容忍首尾空白差异的单行/多行精确行匹配
  const sourceLines = source.split('\n')
  const rawOldLines = stripOuterBlankLines(oldNorm.split('\n'))
  const oldLines = rawOldLines.map((l) => l.trim())
  if (!oldLines.length) return { ok: false, reason: '未匹配到待替换片段' }

  const matches: number[] = []
  for (let i = 0; i <= sourceLines.length - oldLines.length; i++) {
    let allEqual = true
    for (let j = 0; j < oldLines.length; j++) {
      if (sourceLines[i + j]!.trim() !== oldLines[j]) {
        allEqual = false
        break
      }
    }
    if (allEqual) matches.push(i)
  }
  if (matches.length !== 1) {
    return {
      ok: false,
      reason:
        matches.length === 0
          ? `未在${scopeLabel}中找到待替换片段`
          : `待替换片段在${scopeLabel}中存在多处匹配`,
    }
  }
  const start = matches[0]!
  const nextLines = [...sourceLines]
  if (isDeleting) {
    nextLines.splice(start, oldLines.length)
    while (start === 0 && nextLines.length > 0 && nextLines[0]!.trim() === '') {
      nextLines.shift()
    }
    while (
      start >= nextLines.length &&
      nextLines.length > 0 &&
      nextLines[nextLines.length - 1]!.trim() === ''
    ) {
      nextLines.pop()
    }
    while (
      start > 0 &&
      start < nextLines.length &&
      nextLines[start - 1]!.trim() === '' &&
      nextLines[start]!.trim() === ''
    ) {
      nextLines.splice(start, 1)
    }
    return { ok: true, content: nextLines.join('\n') }
  }
  let replacementLines = stripOuterBlankLines(newNorm.split('\n'))
  // 当待替换片段首行未带前导缩进而原文首行有缩进时，为未缩进的新内容补回原首行缩进
  const sourceIndent = /^[ \t]*/.exec(sourceLines[start]!)?.[0] ?? ''
  const oldFirstIndent = /^[ \t]*/.exec(rawOldLines[0]!)?.[0] ?? ''
  const newFirstIndent = /^[ \t]*/.exec(replacementLines[0] ?? '')?.[0] ?? ''
  if (sourceIndent && !oldFirstIndent && !newFirstIndent) {
    replacementLines = replacementLines.map((line) =>
      line.trim() ? `${sourceIndent}${line}` : line,
    )
  }
  nextLines.splice(start, oldLines.length, ...replacementLines)
  return { ok: true, content: nextLines.join('\n') }
}

// 将局部补丁确定性应用到完整正文，避免整篇重写误删无关内容
export function applyCapturePatch(
  content: string,
  patch: CaptureLocalPatch,
  options?: ApplyCapturePatchOptions,
): ApplyCapturePatchResult {
  const normalized = content.replace(/\r\n/g, '\n')

  if (patch.kind === 'append') {
    const text = patch.text.replace(/\r\n/g, '\n').trim()
    if (!text) return { ok: false, reason: '追加内容为空' }
    const res = applyMarkdownAppend(normalized, text, null)
    return finishPatchedContent(normalized, res.content, null, options)
  }

  if (patch.kind === 'insert_under_heading') {
    const text = patch.text.replace(/\r\n/g, '\n').trim()
    if (!text) return { ok: false, reason: '插入内容为空' }
    const res = applyMarkdownAppend(normalized, text, patch.heading)
    if (!res.matchedHeading) {
      return { ok: false, reason: `未找到小节「${patch.heading}」` }
    }
    return finishPatchedContent(normalized, res.content, res.matchedHeading, options)
  }

  const replaced = replaceUniqueText(normalized, patch.oldText, patch.newText, '正文', options)
  if (!replaced.ok) return replaced
  return finishPatchedContent(normalized, replaced.content, null, options)
}

export interface LinkExemptionOptions {
  liveShortIds?: ReadonlySet<string> | undefined
  deadShortIds?: ReadonlySet<string> | undefined
}

export function isExemptDeadLink(shortId: string, options?: LinkExemptionOptions): boolean {
  if (options?.liveShortIds !== undefined) {
    return !options.liveShortIds.has(shortId)
  }
  if (options?.deadShortIds !== undefined) {
    return options.deadShortIds.has(shortId)
  }
  return false
}

// 校验归并前后的双链、凭据占位符与篇幅变化，防止误删既有引用
export function checkCaptureIntegrity(
  before: string,
  after: string,
  options?: LinkExemptionOptions,
): CaptureIntegrity {
  const linksBeforeList = extractTargetShortIds(before)
  const linksAfterSet = new Set(extractTargetShortIds(after))
  const missingLinks = linksBeforeList.filter(
    (id) => !linksAfterSet.has(id) && !isExemptDeadLink(id, options),
  )

  const credKey = (p: { slug: string; field: string | null }) =>
    p.field ? `${p.slug}#${p.field}` : p.slug
  const credsBeforeSet = new Set(extractCredentialPlaceholders(before).map(credKey))
  const credsAfterSet = new Set(extractCredentialPlaceholders(after).map(credKey))
  const missingCreds = [...credsBeforeSet].filter((k) => !credsAfterSet.has(k))

  const severeShrink = before.length >= 200 && after.length < Math.floor(before.length * 0.5)
  const intact = missingLinks.length === 0 && missingCreds.length === 0 && !severeShrink

  return {
    intact,
    linksBefore: linksBeforeList.length,
    linksAfter: linksAfterSet.size,
    missingLinks,
    credsBefore: credsBeforeSet.size,
    credsAfter: credsAfterSet.size,
    missingCreds,
    severeShrink,
  }
}

export interface MergeIntegritySource {
  shortId: string
  content: string
}

// 校验合并多条记忆后的外部双链与凭据占位符并集（自动忽略被合并记忆彼此之间的引用，可选豁免已死双链）
export function checkMergeCaptureIntegrity(
  sources: readonly MergeIntegritySource[],
  baseContent: string,
  after: string,
  options?: LinkExemptionOptions,
): CaptureIntegrity {
  const mergedSelfIds = new Set(sources.map((item) => item.shortId))
  const linksBeforeSet = new Set<string>()
  const credsBeforeSet = new Set<string>()
  const credKey = (p: { slug: string; field: string | null }) =>
    p.field ? `${p.slug}#${p.field}` : p.slug

  for (const item of sources) {
    for (const sid of extractTargetShortIds(item.content)) {
      if (!mergedSelfIds.has(sid)) linksBeforeSet.add(sid)
    }
    for (const cred of extractCredentialPlaceholders(item.content)) {
      credsBeforeSet.add(credKey(cred))
    }
  }

  const linksAfterSet = new Set(extractTargetShortIds(after))
  const credsAfterSet = new Set(extractCredentialPlaceholders(after).map(credKey))
  const missingLinks = [...linksBeforeSet].filter(
    (id) => !linksAfterSet.has(id) && !isExemptDeadLink(id, options),
  )
  const missingCreds = [...credsBeforeSet].filter((k) => !credsAfterSet.has(k))
  const severeShrink =
    baseContent.length >= 200 && after.length < Math.floor(baseContent.length * 0.5)

  return {
    intact: missingLinks.length === 0 && missingCreds.length === 0 && !severeShrink,
    linksBefore: linksBeforeSet.size,
    linksAfter: linksAfterSet.size,
    missingLinks,
    credsBefore: credsBeforeSet.size,
    credsAfter: credsAfterSet.size,
    missingCreds,
    severeShrink,
  }
}

// ---- Markdown 二级小节直取与大纲提取 ----

export interface MarkdownOutlineSection {
  heading: string
  charCount: number
  preview: string
}

interface SectionSpan {
  heading: string
  startLine: number
  endLine: number
}

function scanH2Sections(lines: readonly string[]): SectionSpan[] {
  const spans: SectionSpan[] = []
  const fence = createMarkdownFenceTracker()
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (fence.step(line)) continue
    const h2 = H2_HEADING_RE.exec(line)?.[1]?.trim()
    if (h2) {
      if (spans.length && spans[spans.length - 1]!.endLine === lines.length) {
        spans[spans.length - 1]!.endLine = i
      }
      spans.push({ heading: h2, startLine: i, endLine: lines.length })
    } else if (/^ {0,3}#[ \t]+/.test(line) && spans.length) {
      if (spans[spans.length - 1]!.endLine === lines.length) {
        spans[spans.length - 1]!.endLine = i
      }
    }
  }
  return spans
}

export function extractMarkdownOutline(content: string): MarkdownOutlineSection[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const spans = scanH2Sections(lines)
  return spans.map((span) => {
    const bodyLines = lines.slice(span.startLine + 1, span.endLine)
    const bodyText = bodyLines.join('\n').trim()
    let firstNonEmpty = ''
    const fence = createMarkdownFenceTracker()
    for (const raw of bodyLines) {
      if (fence.step(raw)) continue
      const trimmed = raw.trim()
      if (trimmed) {
        firstNonEmpty = trimmed
        break
      }
    }
    const preview = firstNonEmpty.replace(/^(?:[-*+]|\d+\.|#{1,6}|>)\s+/, '').slice(0, 80)
    return {
      heading: span.heading,
      charCount: bodyText.length,
      preview,
    }
  })
}

function normalizeHeadingText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
}

type FindH2SectionResult =
  | { status: 'matched'; span: SectionSpan }
  | { status: 'missing' }
  | { status: 'ambiguous'; count: number }

function findH2SectionSpan(spans: readonly SectionSpan[], query: string): FindH2SectionResult {
  const want = normalizeHeadingText(query.trim().replace(/^#{1,6}[ \t]+/, ''))
  if (!want || !spans.length) return { status: 'missing' }

  const exact = spans.filter((s) => normalizeHeadingText(s.heading) === want)
  if (exact.length === 1) return { status: 'matched', span: exact[0]! }
  if (exact.length > 1) return { status: 'ambiguous', count: exact.length }

  const lowerWant = want.toLowerCase()
  const ci = spans.filter((s) => normalizeHeadingText(s.heading).toLowerCase() === lowerWant)
  if (ci.length === 1) return { status: 'matched', span: ci[0]! }
  if (ci.length > 1) return { status: 'ambiguous', count: ci.length }

  const partial = spans.filter((s) =>
    normalizeHeadingText(s.heading).toLowerCase().includes(lowerWant),
  )
  if (partial.length === 1) return { status: 'matched', span: partial[0]! }
  if (partial.length > 1) return { status: 'ambiguous', count: partial.length }

  return { status: 'missing' }
}

export function extractMarkdownSection(
  content: string,
  query: string,
): { heading: string; content: string } | null {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const spans = scanH2Sections(lines)
  const found = findH2SectionSpan(spans, query)
  if (found.status !== 'matched') return null

  return {
    heading: found.span.heading,
    content: lines.slice(found.span.startLine, found.span.endLine).join('\n').trim(),
  }
}

// 仅在命中的单个二级小节范围内执行唯一文本替换；正文无二级小节且未指定标题时回退整篇局部替换
export function applyMarkdownSectionPatch(
  content: string,
  sectionHeading: string | null | undefined,
  patch: { oldText: string; newText: string },
): ApplyCapturePatchResult {
  const normalized = content.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const spans = scanH2Sections(lines)
  const rawHeading = sectionHeading?.trim() ?? ''

  if (!rawHeading) {
    if (spans.length === 0) {
      return applyCapturePatch(normalized, {
        kind: 'replace',
        oldText: patch.oldText,
        newText: patch.newText,
      })
    }
    return { ok: false, reason: '正文包含二级小节，必须指定目标小节标题' }
  }

  const found = findH2SectionSpan(spans, rawHeading)
  if (found.status === 'ambiguous') {
    return {
      ok: false,
      reason: `小节「${rawHeading}」存在 ${found.count} 处歧义匹配，无法唯一定位`,
    }
  }
  if (found.status === 'missing') {
    return { ok: false, reason: `未找到小节「${rawHeading}」` }
  }
  const matched = found.span

  const sectionText = lines.slice(matched.startLine, matched.endLine).join('\n')
  const replaced = replaceUniqueText(
    sectionText,
    patch.oldText,
    patch.newText,
    `小节「${matched.heading}」`,
  )
  if (!replaced.ok) return replaced

  const firstLineAfter = replaced.content.split('\n', 1)[0] ?? ''
  const headingAfter = H2_HEADING_RE.exec(firstLineAfter)?.[1]
  if (
    !headingAfter ||
    normalizeHeadingText(headingAfter) !== normalizeHeadingText(matched.heading)
  ) {
    return {
      ok: false,
      reason: `补丁破坏或移除了小节「${matched.heading}」的二级标题行`,
    }
  }

  const nextContent = [
    ...lines.slice(0, matched.startLine),
    replaced.content,
    ...lines.slice(matched.endLine),
  ].join('\n')
  return finishPatchedContent(normalized, nextContent, matched.heading)
}
