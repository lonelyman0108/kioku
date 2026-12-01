import {
  CREDENTIAL_TEMPLATES,
  defaultPrimaryFieldForKind,
  formatCredentialFieldPlaceholder,
  type CredentialKind,
} from './credentials'
import {
  DREAM_SECRET_WARNING_LOCATION_MAX,
  type CredentialContentReplacement,
  type DreamSecretWarning,
} from './dream'
import { extractCredentialPlaceholders } from './links'
import { analyzeSecretsInContent, findingToSafeWarning } from './secretDetectors'
import {
  buildLineIndex,
  DB_HINT_RE,
  deriveCredentialSlug,
  expandContiguousLineRange,
  extractValueSpan,
  FALLBACK_SLUG_BY_KIND,
  formatCredentialPlaceholder,
  HEADING_RE,
  isPlaceholderSecretValue,
  lineIndexAtOffset,
  maskSecretSnippet,
  normalizeHeading,
  orderFieldsForKind,
  overlapsAny,
  resolveDefaultReplacementMode,
  sanitizeSafeText,
  scanAdjacentKv,
  SSH_HINT_RE,
  trimLeadingBulletStart,
  type CharRange,
  type LineInfo,
  type SecretFieldSpan,
  type SecretFindingConfidence,
  type SecretReplacementMode,
  type StructuredSecretFinding,
} from './secretParsing'

export {
  analyzeSecretsInContent,
  deriveCredentialSlug,
  findingToSafeWarning,
  formatCredentialPlaceholder,
  maskSecretSnippet,
  type SecretFieldSpan,
  type SecretFindingConfidence,
  type SecretReplacementMode,
  type StructuredSecretFinding,
}

export interface BuildReplacementPlanOptions {
  slug: string
  kind?: CredentialKind | undefined
  primaryField?: string | undefined
  mode: SecretReplacementMode
  activeFields?: readonly string[] | undefined
  fieldNameMap?: Readonly<Record<string, string>> | undefined
  totalTargetFieldCount?: number | undefined
  wholeBlockField?: string | null | undefined
}

export interface CredentialReplacementPlan {
  replacements: CredentialContentReplacement[]
  replacedContent: string
  previewBefore: string
  previewAfter: string
  startLine: number
  endLine: number
}

interface SnippetProbe {
  prefix: string
  suffix: string
  dbHost: string
}

function parseSnippetProbe(maskedSnippet: string | undefined): SnippetProbe {
  if (!maskedSnippet) return { prefix: '', suffix: '', dbHost: '' }
  const clean = maskedSnippet.trim()
  const db = /^[a-z0-9+.-]+:\/\/(?:[^/\s:@]*:)?\*+@([^\s/?#@]+)/i.exec(clean)
  if (db) return { prefix: '', suffix: '', dbHost: (db[1] ?? '').toLowerCase() }
  const maskIdx = clean.search(/\*{2,}|…|\.{3}|•{2,}/)
  if (maskIdx === -1) return { prefix: '', suffix: '', dbHost: '' }
  const prefix = clean
    .slice(0, maskIdx)
    .replace(/^[A-Za-z0-9_.-]+=/, '')
    .trim()
  const suffix = clean
    .slice(maskIdx)
    .replace(/^(?:\*{2,}|…|\.{3}|•{2,})/, '')
    .trim()
  return { prefix, suffix, dbHost: '' }
}

function lineMatchesWarning(lineText: string, anchor: string, probe: SnippetProbe): boolean {
  const lower = lineText.toLowerCase()
  return (
    (anchor.length > 0 && lower.includes(anchor.toLowerCase())) ||
    (probe.dbHost.length > 0 && lower.includes(probe.dbHost)) ||
    (probe.prefix.length >= 2 && lineText.includes(probe.prefix))
  )
}

function inferKindFromWarning(warning: DreamSecretWarning): CredentialKind {
  if (warning.credentialKind) return warning.credentialKind
  const hint = `${warning.label} ${warning.location ?? ''} ${warning.anchorText ?? ''} ${warning.maskedSnippet ?? ''}`
  if (DB_HINT_RE.test(hint) || /:\/\/[^/\s]*\*+@/i.test(hint)) return 'database'
  if (SSH_HINT_RE.test(hint) || /-----BEGIN /i.test(hint)) return 'ssh'
  if (/(?:api|token|jwt|bearer|github|slack|openai|anthropic|aws)|令牌|签名密钥|接口/i.test(hint)) {
    return 'api'
  }
  if (/(?:login|account|admin)|账号|登录|后台/i.test(hint)) return 'login'
  return 'secret'
}

function matchDeterministicFinding(
  findings: readonly StructuredSecretFinding[],
  lines: readonly LineInfo[],
  warning: DreamSecretWarning,
  probe: SnippetProbe,
): StructuredSecretFinding | null {
  if (!findings.length) return null
  const warnLoc = normalizeHeading(warning.location)
  const warnAnchor = warning.anchorText?.trim().toLowerCase() ?? ''
  let best: StructuredSecretFinding | null = null
  let bestScore = 0

  for (const f of findings) {
    const fLoc = normalizeHeading(f.location)
    const snippetMatches =
      (warning.maskedSnippet !== undefined &&
        warning.maskedSnippet.trim() === f.maskedSnippet.trim()) ||
      (probe.dbHost.length > 0 && (f.fields.host ?? '').toLowerCase() === probe.dbHost) ||
      (probe.prefix.length >= 2 &&
        f.secretSpans.some(
          (s) =>
            s.value.startsWith(probe.prefix) && (!probe.suffix || s.value.endsWith(probe.suffix)),
        ))

    if (warnLoc && fLoc && warnLoc !== fLoc && !snippetMatches) continue
    if (warning.lineStart !== undefined && !snippetMatches) {
      const wEnd = warning.lineEnd ?? warning.lineStart
      if (Math.max(0, f.lineStart - wEnd, warning.lineStart - f.lineEnd) > 5) continue
    }

    let score = snippetMatches ? 60 : 0
    if (warning.lineStart !== undefined) {
      const wEnd = warning.lineEnd ?? warning.lineStart
      const dist = Math.max(0, f.lineStart - wEnd, warning.lineStart - f.lineEnd)
      score += dist === 0 ? 50 : dist <= 3 ? 25 : 0
    }
    if (warnAnchor) {
      const winText = lines
        .slice(Math.max(0, f.lineStart - 1), Math.min(lines.length, f.lineEnd))
        .map((l) => l.text)
        .join('\n')
        .toLowerCase()
      if ((f.anchorText ?? '').toLowerCase() === warnAnchor || winText.includes(warnAnchor)) {
        score += 35
      }
    }
    if (warnLoc && fLoc === warnLoc) score += 20
    if (warning.credentialKind === f.credentialKind) score += 10
    if (warning.suggestedSlug && warning.suggestedSlug === f.suggestedSlug) score += 10

    const anchored =
      snippetMatches ||
      (warning.lineStart !== undefined && score >= 25) ||
      (warnAnchor.length > 0 && score >= 35) ||
      (warnLoc.length > 0 &&
        fLoc === warnLoc &&
        findings.filter((x) => normalizeHeading(x.location) === warnLoc).length === 1) ||
      (!warnLoc && !warnAnchor && warning.lineStart === undefined && findings.length === 1)

    if (anchored && score > bestScore) {
      bestScore = score
      best = f
    }
  }

  if (!best) return null
  const label =
    warning.label && warning.label !== '疑似凭据' && warning.label.length >= best.label.length
      ? warning.label
      : best.label
  return {
    ...best,
    label,
    suggestedSlug: warning.suggestedSlug ?? best.suggestedSlug,
    source: warning.source ?? best.source,
    confidence: 'exact',
  }
}

function findTargetLineWindow(
  lines: readonly LineInfo[],
  warning: DreamSecretWarning,
  anchor: string,
  probe: SnippetProbe,
): [startIdx: number, endIdx: number] | null {
  if (warning.lineStart !== undefined) {
    const startIdx = Math.max(1, Math.min(lines.length, warning.lineStart)) - 1
    const endIdx =
      Math.max(startIdx + 1, Math.min(lines.length, warning.lineEnd ?? warning.lineStart)) - 1
    const hasHint = Boolean(anchor || probe.prefix.length >= 2 || probe.dbHost)
    if (
      !hasHint ||
      lines.slice(startIdx, endIdx + 1).some((l) => lineMatchesWarning(l.text, anchor, probe))
    ) {
      return [startIdx, endIdx]
    }
    for (let d = 1; d <= 4; d++) {
      for (const cand of [startIdx - d, endIdx + d]) {
        if (
          cand >= 0 &&
          cand < lines.length &&
          lineMatchesWarning(lines[cand]!.text, anchor, probe)
        ) {
          return [cand, cand]
        }
      }
    }
    return [startIdx, endIdx]
  }
  if (warning.location) {
    const targetSec = normalizeHeading(warning.location)
    const indices: number[] = []
    for (let i = 0; i < lines.length; i++) {
      if (
        normalizeHeading(lines[i]!.heading) === targetSec ||
        normalizeHeading(lines[i]!.h2) === targetSec
      ) {
        indices.push(i)
      }
    }
    if (indices.length) {
      const hit = indices.find(
        (idx) =>
          !HEADING_RE.test(lines[idx]!.text) && lineMatchesWarning(lines[idx]!.text, anchor, probe),
      )
      if (hit !== undefined) return [hit, hit]
      const body = indices.find(
        (idx) => !HEADING_RE.test(lines[idx]!.text) && lines[idx]!.text.trim().length > 0,
      )
      const pick = body ?? indices[0]!
      return [pick, pick]
    }
  }
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]!.text
    if (
      (anchor.length > 0 && text.toLowerCase().includes(anchor.toLowerCase())) ||
      (probe.dbHost.length > 0 && text.toLowerCase().includes(probe.dbHost)) ||
      (probe.prefix.length >= 3 && text.includes(probe.prefix))
    ) {
      return [i, i]
    }
  }
  return null
}

function findApproximateValueSpan(
  lineInfo: LineInfo,
  anchor: string,
  probe: SnippetProbe,
  placeholderRanges: readonly CharRange[],
): { value: string; start: number; end: number } | null {
  const text = lineInfo.text
  if (anchor) {
    const idx = text.toLowerCase().indexOf(anchor.toLowerCase())
    if (idx !== -1) {
      const after = text.slice(idx + anchor.length)
      const sep = /^\s*[*`]*\s*(?:[=:：为是]\s*)?(.*)$/.exec(after)
      if (sep?.[1]) {
        const span = extractValueSpan(
          sep[1],
          lineInfo.start + idx + anchor.length + (after.length - sep[1].length),
          true,
        )
        if (
          span &&
          !overlapsAny(span.start, span.end, placeholderRanges) &&
          !isPlaceholderSecretValue(span.value)
        ) {
          return span
        }
      }
    }
  }
  if (probe.prefix.length >= 2) {
    for (let from = 0; from < text.length;) {
      const idx = text.indexOf(probe.prefix, from)
      if (idx === -1) break
      let end = idx + probe.prefix.length
      while (end < text.length && !/[\s"'`<>|;,，；（）()[\]{}]/.test(text[end]!)) end++
      const cand = text.slice(idx, end)
      const absStart = lineInfo.start + idx
      const absEnd = lineInfo.start + end
      if (
        cand.length >= 4 &&
        (!probe.suffix || cand.endsWith(probe.suffix)) &&
        !overlapsAny(absStart, absEnd, placeholderRanges) &&
        !isPlaceholderSecretValue(cand)
      ) {
        return { value: cand, start: absStart, end: absEnd }
      }
      from = idx + 1
    }
  }
  const sep = /^[^=:：\n]{1,48}[=:：]\s*(.+)$/.exec(text)
  if (sep?.[1]) {
    const span = extractValueSpan(sep[1], lineInfo.start + text.length - sep[1].length, true)
    if (
      span &&
      !overlapsAny(span.start, span.end, placeholderRanges) &&
      !isPlaceholderSecretValue(span.value)
    ) {
      return span
    }
  }
  return null
}

export function locateSecretWarningInContent(
  content: string,
  warning: DreamSecretWarning,
): StructuredSecretFinding | null {
  if (!content.trim()) return null
  const lines = buildLineIndex(content)
  if (!lines.length) return null
  const placeholderRanges: CharRange[] = extractCredentialPlaceholders(content).map((p) => ({
    start: p.start,
    end: p.end,
  }))
  const probe = parseSnippetProbe(warning.maskedSnippet)
  const anchor = warning.anchorText?.trim() ?? ''

  const exactMatch = matchDeterministicFinding(
    analyzeSecretsInContent(content),
    lines,
    warning,
    probe,
  )
  if (exactMatch) return exactMatch

  const window = findTargetLineWindow(lines, warning, anchor, probe)
  if (!window) return null
  const [targetStartIdx, targetEndIdx] = window

  const kind = inferKindFromWarning(warning)
  const secretFieldNames = new Set(
    CREDENTIAL_TEMPLATES[kind].fields.filter((f) => f.secret).map((f) => f.name),
  )
  const primaryField =
    warning.suggestedFields?.find((f) => secretFieldNames.has(f)) ??
    defaultPrimaryFieldForKind(kind)
  const fields: Record<string, string> = {}
  const adjacentMatchedLines = new Set<number>()
  for (const kv of scanAdjacentKv(lines, targetStartIdx, 4, placeholderRanges, [])) {
    if (!kv.secret && !(kv.field in fields)) {
      fields[kv.field] = kv.value
      adjacentMatchedLines.add(kv.line - 1)
    }
  }

  const secretSpans: SecretFieldSpan[] = []
  for (let i = targetStartIdx; i <= targetEndIdx; i++) {
    const span = findApproximateValueSpan(lines[i]!, anchor, probe, placeholderRanges)
    if (span) {
      fields[primaryField] = span.value
      secretSpans.push({
        field: primaryField,
        value: span.value,
        secret: true,
        start: span.start,
        end: span.end,
        line: lines[i]!.line,
      })
      break
    }
  }

  const startInfo = lines[targetStartIdx]!
  const endInfo = lines[targetEndIdx]!
  const expanded =
    Object.keys(fields).length >= 2 && adjacentMatchedLines.size > 0
      ? expandContiguousLineRange(
          lines,
          targetStartIdx,
          targetEndIdx,
          adjacentMatchedLines,
          startInfo.inFence,
          placeholderRanges,
        )
      : { startIdx: targetStartIdx, endIdx: targetEndIdx }
  const blockFirstLine = lines[expanded.startIdx]!
  const blockLastLine = lines[expanded.endIdx]!
  const blockEnd = blockLastLine.end
  const blockStart = trimLeadingBulletStart(blockFirstLine, blockFirstLine.start, blockEnd)
  const loc = sanitizeSafeText(
    startInfo.heading ?? warning.location,
    DREAM_SECRET_WARNING_LOCATION_MAX,
  )
  const suggestedSlug =
    warning.suggestedSlug ??
    (deriveCredentialSlug(warning.label) ||
      (startInfo.heading ? deriveCredentialSlug(normalizeHeading(startInfo.heading)) : '') ||
      FALLBACK_SLUG_BY_KIND[kind])
  const suggestedFields = [
    ...new Set([...orderFieldsForKind(kind, fields), ...(warning.suggestedFields ?? [])]),
  ]

  return {
    label: warning.label,
    credentialKind: kind,
    suggestedSlug,
    suggestedFields: suggestedFields.length ? suggestedFields : [primaryField],
    primaryField,
    ...(loc ? { location: loc } : {}),
    lineStart: startInfo.line,
    lineEnd: endInfo.line,
    blockStart,
    blockEnd,
    ...(anchor ? { anchorText: anchor } : {}),
    maskedSnippet: secretSpans[0]
      ? maskSecretSnippet(secretSpans[0].value)
      : (warning.maskedSnippet ?? ''),
    fields,
    secretSpans,
    defaultReplacementMode: resolveDefaultReplacementMode(kind, fields),
    source: warning.source ?? 'llm',
    confidence: secretSpans.length > 0 ? 'exact' : 'approximate',
  }
}

export function applyContentReplacements(
  content: string,
  replacements: readonly CredentialContentReplacement[],
): string {
  if (!replacements.length) return content
  const sorted = [...replacements].sort((a, b) => a.start - b.start || a.end - b.end)
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i]!
    if (
      !Number.isInteger(cur.start) ||
      !Number.isInteger(cur.end) ||
      cur.start < 0 ||
      cur.end <= cur.start ||
      cur.end > content.length
    ) {
      throw new RangeError(`Invalid replacement range [${cur.start}, ${cur.end})`)
    }
    if (i > 0 && cur.start < sorted[i - 1]!.end) {
      throw new RangeError('Overlapping replacement ranges')
    }
  }
  let out = content
  for (let i = sorted.length - 1; i >= 0; i--) {
    const cur = sorted[i]!
    out = out.slice(0, cur.start) + cur.placeholder + out.slice(cur.end)
  }
  return out
}

export function buildCredentialReplacementPlan(
  content: string,
  finding: StructuredSecretFinding,
  opts: BuildReplacementPlanOptions,
): CredentialReplacementPlan {
  const cleanSlug = opts.slug.trim().toLowerCase()
  const replacements: CredentialContentReplacement[] = []

  if (opts.mode === 'whole_block') {
    if (
      finding.blockStart >= 0 &&
      finding.blockEnd > finding.blockStart &&
      finding.blockEnd <= content.length
    ) {
      const cleanWholeField = opts.wholeBlockField?.trim().toLowerCase() ?? ''
      const targetFieldCount = opts.totalTargetFieldCount ?? 1
      const placeholder = cleanWholeField
        ? formatCredentialFieldPlaceholder(cleanSlug, cleanWholeField, targetFieldCount)
        : formatCredentialFieldPlaceholder(cleanSlug, '', 1)
      replacements.push({
        start: finding.blockStart,
        end: finding.blockEnd,
        placeholder,
      })
    }
  } else {
    const activeSet = opts.activeFields
      ? new Set(opts.activeFields.map((f) => f.trim().toLowerCase()))
      : null
    const resolveTargetField = (sourceField: string): string => {
      const lower = sourceField.trim().toLowerCase()
      const map = opts.fieldNameMap
      let rawMapped: string | undefined
      if (map) {
        if (Object.hasOwn(map, sourceField)) rawMapped = map[sourceField]
        else if (Object.hasOwn(map, lower)) rawMapped = map[lower]
      }
      const mapped = rawMapped?.trim()
      return mapped ? mapped.toLowerCase() : lower
    }
    const spans = finding.secretSpans
      .filter((s) => {
        if (s.start < 0 || s.end <= s.start || s.end > content.length) return false
        if (!activeSet) return true
        const srcLower = s.field.trim().toLowerCase()
        const targetLower = resolveTargetField(s.field)
        return activeSet.has(srcLower) || activeSet.has(targetLower)
      })
      .sort((a, b) => a.start - b.start || a.end - b.end)
    const legacyPrimary = opts.primaryField?.trim().toLowerCase() ?? ''
    let lastEnd = -1
    for (const span of spans) {
      if (span.start < lastEnd) continue
      const targetField = resolveTargetField(span.field)
      const targetFieldCount =
        opts.totalTargetFieldCount ??
        (opts.kind === 'secret' ? (legacyPrimary && legacyPrimary !== targetField ? 2 : 1) : 2)
      const placeholder = formatCredentialFieldPlaceholder(cleanSlug, targetField, targetFieldCount)
      replacements.push({
        start: span.start,
        end: span.end,
        placeholder,
      })
      lastEnd = span.end
    }
  }

  const lines = buildLineIndex(content)
  let startLine = Math.max(1, Math.min(lines.length, finding.lineStart))
  let endLine = Math.max(startLine, Math.min(lines.length, finding.lineEnd))
  if (replacements.length) {
    const minStart = replacements[0]!.start
    const maxEnd = Math.max(minStart, replacements[replacements.length - 1]!.end - 1)
    startLine = lines[lineIndexAtOffset(lines, minStart)]!.line
    endLine = lines[lineIndexAtOffset(lines, maxEnd)]!.line
  }

  const blockOrigin = lines[startLine - 1]?.start ?? 0
  const blockLimit = lines[endLine - 1]?.end ?? content.length
  const previewBefore = content.slice(blockOrigin, blockLimit)
  const replacedContent = replacements.length
    ? applyContentReplacements(content, replacements)
    : content
  const relative = replacements.map((r) => ({
    start: r.start - blockOrigin,
    end: r.end - blockOrigin,
    placeholder: r.placeholder,
  }))

  return {
    replacements,
    replacedContent,
    previewBefore,
    previewAfter: relative.length
      ? applyContentReplacements(previewBefore, relative)
      : previewBefore,
    startLine,
    endLine,
  }
}
