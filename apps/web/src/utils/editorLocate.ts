import {
  analyzeSecretsInContent,
  checkCaptureIntegrity,
  defaultPrimaryFieldForKind,
  findSecretMatches,
  locateSecretWarningInContent,
  maskSecretSnippet,
  type CredentialContentReplacement,
  type CredentialKind,
  type DreamSecretWarning,
  type SingleTidyPreviewResponse,
  type StructuredSecretFinding,
} from '@kioku/contracts'

import { suggestCapturePreset } from '../credentials'

export interface EditorLocateTarget {
  line?: number | undefined
  start?: number | undefined
  end?: number | undefined
}

export interface ResolvedEditorSelection {
  start: number
  end: number
  line: number
  matchedSecret: boolean
}

interface LineRange {
  line: number
  start: number
  end: number
  text: string
}

export function buildLineRanges(content: string): LineRange[] {
  const ranges: LineRange[] = []
  let offset = 0
  let line = 1
  const len = content.length
  while (offset <= len) {
    const nl = content.indexOf('\n', offset)
    const rawEnd = nl === -1 ? len : nl
    const end = rawEnd > offset && content[rawEnd - 1] === '\r' ? rawEnd - 1 : rawEnd
    ranges.push({
      line,
      start: offset,
      end,
      text: content.slice(offset, end),
    })
    if (nl === -1) break
    offset = nl + 1
    line++
  }
  return ranges
}

export function lineNumberAtOffset(content: string, offset: number): number {
  const clamped = Math.max(0, Math.min(offset, content.length))
  let line = 1
  for (let i = 0; i < clamped; i++) {
    if (content[i] === '\n') line++
  }
  return line
}

export function parsePositiveIntQuery(raw: unknown): number | null {
  const token = Array.isArray(raw) ? raw[0] : raw
  if (typeof token !== 'string') return null
  const trimmed = token.trim()
  if (!/^[1-9]\d*$/.test(trimmed)) return null
  const parsed = Number.parseInt(trimmed, 10)
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null
}

export function isTruthyQueryFlag(raw: unknown): boolean {
  const token = Array.isArray(raw) ? raw[0] : raw
  return token === '1' || token === 'true'
}

export function resolveEditorSelection(
  content: string,
  target: EditorLocateTarget,
): ResolvedEditorSelection | null {
  if (
    target.start !== undefined &&
    target.end !== undefined &&
    Number.isInteger(target.start) &&
    Number.isInteger(target.end) &&
    target.start >= 0 &&
    target.end > target.start &&
    target.end <= content.length
  ) {
    return {
      start: target.start,
      end: target.end,
      line: lineNumberAtOffset(content, target.start),
      matchedSecret: true,
    }
  }

  if (target.line === undefined || !Number.isInteger(target.line) || target.line < 1) {
    return null
  }
  const ranges = buildLineRanges(content)
  const lineRange = ranges[target.line - 1]
  if (!lineRange) return null

  const findings = analyzeSecretsInContent(content)
  for (const finding of findings) {
    const spanOnLine = finding.secretSpans.find((s) => s.line === target.line)
    if (spanOnLine && spanOnLine.end > spanOnLine.start && spanOnLine.end <= content.length) {
      return {
        start: spanOnLine.start,
        end: spanOnLine.end,
        line: target.line,
        matchedSecret: true,
      }
    }
    if (finding.lineStart <= target.line && finding.lineEnd >= target.line) {
      const first = finding.secretSpans[0]
      if (first && first.end > first.start && first.end <= content.length) {
        return {
          start: first.start,
          end: first.end,
          line: first.line,
          matchedSecret: true,
        }
      }
    }
  }

  return {
    start: lineRange.start,
    end: lineRange.end,
    line: lineRange.line,
    matchedSecret: false,
  }
}

const SELECTION_PEM_RE = /^-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----/
const SELECTION_DB_URI_RE =
  /^(?:postgres(?:ql)?|mysql2?|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/\S+$/i
const SELECTION_TOKEN_RE =
  /^(?:(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|kk_|kioku_)[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,})$/

export function buildFindingFromSelection(
  content: string,
  start: number,
  end: number,
): StructuredSecretFinding | null {
  if (start < 0 || end <= start || end > content.length) return null
  const selected = content.slice(start, end)
  const trimmed = selected.trim()
  if (!trimmed) return null

  const leading = selected.indexOf(trimmed)
  const cleanStart = start + Math.max(0, leading)
  const cleanEnd = cleanStart + trimmed.length
  const lineStart = lineNumberAtOffset(content, cleanStart)
  const lineEnd = lineNumberAtOffset(content, Math.max(cleanStart, cleanEnd - 1))

  // 手动框选严格限定在用户选定的单段文本内，仅按选区本身推导默认字段键，绝不向相邻行扩展
  const matches = findSecretMatches(trimmed)
  const exactMatch =
    matches.length === 1 && matches[0]!.start === 0 && matches[0]!.end === trimmed.length
      ? matches[0]!
      : null

  let label = ''
  let credentialKind: CredentialKind = 'secret'
  let primaryField = defaultPrimaryFieldForKind('secret')
  let suggestedSlug = ''

  if (exactMatch) {
    const preset = suggestCapturePreset(exactMatch, trimmed)
    label = exactMatch.label
    credentialKind = exactMatch.kind
    primaryField = exactMatch.suggestedField || defaultPrimaryFieldForKind(credentialKind)
    suggestedSlug = preset.slug
  } else if (SELECTION_PEM_RE.test(trimmed)) {
    credentialKind = 'ssh'
    primaryField = 'private_key'
    suggestedSlug = 'ssh-private-key'
  } else if (SELECTION_DB_URI_RE.test(trimmed)) {
    credentialKind = 'database'
    primaryField = 'url'
    suggestedSlug = 'database-url'
  } else if (SELECTION_TOKEN_RE.test(trimmed)) {
    credentialKind = 'api'
    primaryField = 'token'
  }

  return {
    label,
    credentialKind,
    suggestedSlug,
    suggestedFields: [primaryField],
    primaryField,
    lineStart,
    lineEnd,
    blockStart: cleanStart,
    blockEnd: cleanEnd,
    maskedSnippet: maskSecretSnippet(trimmed),
    fields: { [primaryField]: trimmed },
    secretSpans: [
      {
        field: primaryField,
        value: trimmed,
        secret: true,
        start: cleanStart,
        end: cleanEnd,
        line: lineStart,
      },
    ],
    defaultReplacementMode: 'secret_only',
    source: 'deterministic',
    confidence: 'exact',
  }
}

// 计算编辑态下尚未被确定性扫描覆盖且仍在正文中的告警，避免正文小改绕过明文确认守卫
export function computeRemainingLlmWarnings(params: {
  warnings: readonly DreamSecretWarning[]
  draftContent: string
  initialContent: string
  deterministicFindings: readonly StructuredSecretFinding[]
  resolvedWarnings: ReadonlySet<DreamSecretWarning>
}): DreamSecretWarning[] {
  const { warnings, draftContent, initialContent, deterministicFindings, resolvedWarnings } = params
  if (!warnings.length) return []

  const detLines = new Set<number>()
  for (const f of deterministicFindings) {
    for (let l = f.lineStart; l <= f.lineEnd; l++) detLines.add(l)
  }
  const initialLines = buildLineRanges(initialContent)
  const draftLines = buildLineRanges(draftContent)

  return warnings.filter((w) => {
    if (resolvedWarnings.has(w)) return false
    if (w.source === 'deterministic') return false

    const loc = locateSecretWarningInContent(draftContent, w)
    if (!loc) return false
    for (let l = loc.lineStart; l <= loc.lineEnd; l++) {
      if (detLines.has(l)) return false
    }
    if (loc.secretSpans.length > 0) return true
    if (draftContent === initialContent) return true

    const initialLoc = locateSecretWarningInContent(initialContent, w)
    const origLineIdx = (initialLoc?.lineStart ?? w.lineStart ?? 0) - 1
    const origText = origLineIdx >= 0 ? initialLines[origLineIdx]?.text.trim() : ''
    if (!origText) return false
    return draftLines.some((dl) => dl.text.trim() === origText && !dl.text.includes('{{cred:'))
  })
}

function measureOffsetTopInTextarea(
  textarea: HTMLTextAreaElement,
  prefixText: string,
  lineNumber: number,
  lineHeight: number,
): number {
  if (typeof document === 'undefined' || textarea.clientWidth <= 0) {
    return Math.max(0, (lineNumber - 1) * lineHeight)
  }
  try {
    const cs = getComputedStyle(textarea)
    const mirror = document.createElement('div')
    mirror.style.position = 'fixed'
    mirror.style.top = '-99999px'
    mirror.style.left = '-99999px'
    mirror.style.visibility = 'hidden'
    mirror.style.pointerEvents = 'none'
    mirror.style.whiteSpace = 'pre-wrap'
    mirror.style.overflowWrap = 'break-word'
    mirror.style.wordBreak = cs.wordBreak
    mirror.style.boxSizing = cs.boxSizing
    mirror.style.width = `${textarea.clientWidth}px`
    mirror.style.font = cs.font
    mirror.style.fontFamily = cs.fontFamily
    mirror.style.fontSize = cs.fontSize
    mirror.style.lineHeight = cs.lineHeight
    mirror.style.letterSpacing = cs.letterSpacing
    mirror.style.tabSize = cs.tabSize
    mirror.style.paddingTop = cs.paddingTop
    mirror.style.paddingRight = cs.paddingRight
    mirror.style.paddingBottom = '0px'
    mirror.style.paddingLeft = cs.paddingLeft
    mirror.textContent = prefixText
    const marker = document.createElement('span')
    marker.textContent = '\u200b'
    mirror.appendChild(marker)
    document.body.appendChild(mirror)
    const top = marker.offsetTop
    document.body.removeChild(mirror)
    if (Number.isFinite(top) && top >= 0) return top
  } catch {
    // 非标准布局环境静默回退行高估算
  }
  return Math.max(0, (lineNumber - 1) * lineHeight)
}

export function scrollTextareaToSelection(
  textarea: HTMLTextAreaElement,
  content: string,
  selection: Pick<ResolvedEditorSelection, 'start' | 'end' | 'line'>,
  outerScrollHost?: HTMLElement | null,
): void {
  const cs = typeof getComputedStyle === 'function' ? getComputedStyle(textarea) : null
  const fontSize = cs ? Number.parseFloat(cs.fontSize) || 13 : 13
  const parsedLineHeight = cs ? Number.parseFloat(cs.lineHeight) : Number.NaN
  const lineHeight =
    Number.isFinite(parsedLineHeight) && parsedLineHeight > 0 ? parsedLineHeight : fontSize * 1.75
  const offsetTop = measureOffsetTopInTextarea(
    textarea,
    content.slice(0, selection.start),
    selection.line,
    lineHeight,
  )

  try {
    textarea.focus({ preventScroll: true })
  } catch {
    textarea.focus()
  }
  textarea.setSelectionRange(selection.start, selection.end)

  if (textarea.scrollHeight > textarea.clientHeight + 1) {
    const maxScroll = Math.max(0, textarea.scrollHeight - textarea.clientHeight)
    const targetTop = Math.max(
      0,
      Math.min(maxScroll, Math.round(offsetTop - textarea.clientHeight / 2 + lineHeight / 2)),
    )
    textarea.scrollTop = targetTop
  }

  if (outerScrollHost && outerScrollHost.scrollHeight > outerScrollHost.clientHeight + 1) {
    const hostRect = outerScrollHost.getBoundingClientRect()
    const taRect = textarea.getBoundingClientRect()
    const visualLineY = taRect.top + Math.max(0, offsetTop - textarea.scrollTop)
    const maxHostScroll = Math.max(0, outerScrollHost.scrollHeight - outerScrollHost.clientHeight)
    const targetHostTop = Math.max(
      0,
      Math.min(
        maxHostScroll,
        Math.round(
          outerScrollHost.scrollTop +
            (visualLineY - hostRect.top) -
            outerScrollHost.clientHeight / 2 +
            lineHeight / 2,
        ),
      ),
    )
    if (typeof outerScrollHost.scrollTo === 'function') {
      outerScrollHost.scrollTo({ top: targetHostTop, behavior: 'smooth' })
    } else {
      outerScrollHost.scrollTop = targetHostTop
    }
  }
}

export function syncTidyPreviewAfterExtract(
  preview: SingleTidyPreviewResponse,
  params: {
    replacedContent: string
    nextVersion?: number | undefined
    replacements: readonly CredentialContentReplacement[]
    warningIndex?: number | undefined
  },
): SingleTidyPreviewResponse {
  const oldBefore = preview.before.content
  const nextBefore = params.replacedContent
  let nextProposed = preview.proposed.content

  // 将本次在原正文替换的密文片段同步映射至规范预览正文，防止应用规范时把明文写回
  const pairs = params.replacements
    .map((r) => ({ slice: oldBefore.slice(r.start, r.end), placeholder: r.placeholder }))
    .filter((p) => p.slice.length >= 4)
    .sort((a, b) => b.slice.length - a.slice.length)
  for (const pair of pairs) {
    if (nextProposed.includes(pair.slice)) {
      nextProposed = nextProposed.split(pair.slice).join(pair.placeholder)
    }
  }

  const remainingDet = analyzeSecretsInContent(nextBefore)
  const nextWarnings = (preview.secretWarnings ?? []).filter((w, idx) => {
    if (params.warningIndex !== undefined && idx === params.warningIndex) return false
    if (w.source === 'deterministic') {
      return remainingDet.some(
        (f) =>
          (w.maskedSnippet && f.maskedSnippet === w.maskedSnippet) ||
          (w.lineStart !== undefined && Math.abs(f.lineStart - w.lineStart) <= 2),
      )
    }
    return true
  })

  return {
    ...preview,
    baseVersion: params.nextVersion ?? preview.baseVersion + 1,
    before: { ...preview.before, content: nextBefore },
    proposed: { ...preview.proposed, content: nextProposed },
    integrity: checkCaptureIntegrity(nextBefore, nextProposed),
    secretWarnings: nextWarnings,
  }
}
