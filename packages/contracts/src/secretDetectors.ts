import { CREDENTIAL_KINDS, type CredentialKind } from './credentials'
import {
  DREAM_SECRET_WARNING_ANCHOR_MAX,
  DREAM_SECRET_WARNING_LABEL_MAX,
  DREAM_SECRET_WARNING_LOCATION_MAX,
  DREAM_SECRET_WARNING_SNIPPET_MAX,
  type DreamSecretWarning,
} from './dream'
import {
  CREDENTIAL_FIELD_PATTERN,
  CREDENTIAL_PLACEHOLDER_PREFIX,
  CREDENTIAL_SLUG_PATTERN,
  extractCredentialPlaceholders,
} from './links'
import {
  buildLineIndex,
  clipText,
  DB_HINT_RE,
  deriveCredentialSlug,
  expandContiguousLineRange,
  extractAnchorPrefix,
  FENCE_RE,
  findSoleEnclosingFence,
  HEADING_RE,
  hostLeadLabel,
  isDocSampleHost,
  isPlaceholderSecretValue,
  isSafeBlockLine,
  lineIndexAtOffset,
  maskSecretSnippet,
  normalizeHeading,
  orderFieldsForKind,
  overlapsAny,
  parseLineKvItems,
  parseUrlParts,
  resolveDefaultReplacementMode,
  safeDecodeUriPart,
  sanitizeSafeText,
  scanAdjacentKv,
  SSH_HINT_RE,
  suggestApiSlug,
  suggestDatabaseSlug,
  suggestKvSlug,
  trimLeadingBulletStart,
  trimTrailingPunctuation,
  type CharRange,
  type LineInfo,
  type ParsedKvItem,
  type SecretFieldSpan,
  type StructuredSecretFinding,
} from './secretParsing'
import { findSecretMatches, type SecretMatch } from './transfer'

const DB_CONN_RE =
  /\b(postgres(?:ql)?|mysql2?|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/([^/\s:@"'`<>]*):([^/\s@"'`<>]+)@(\[[0-9a-fA-F:]+\]|[^/\s:?#"'`<>()[\]{},;，。；！？、（）《》「」【】]+)(?:[^\s"'`<>)\]}，。；！？、（）《》「」【】]*)/gi
const MASKED_DB_URI_RE = /^[a-z0-9+.-]+:\/\/(?:[^/\s:@]*:)?\*{3}@[^\s/?#@]+$/i
const EXTRA_KK_TOKEN_RE = /\bkk_[A-Za-z0-9_-]{16,}\b/g
const SSH_CMD_RE = /\bssh\b[^\n]*?\b([a-zA-Z0-9._-]+)@(\[[0-9a-fA-F:]+\]|[a-zA-Z0-9.-]+)/
const SSH_PUBKEY_RE =
  /\bssh-(?:ed25519|rsa|ecdsa-sha2-nistp(?:256|384|521))\s+[A-Za-z0-9+/=]{20,}(?:\s+\S+)?/
const CREDENTIAL_KIND_SET: ReadonlySet<string> = new Set(CREDENTIAL_KINDS)

function parseDatabaseFindings(
  content: string,
  lines: readonly LineInfo[],
  placeholderRanges: readonly CharRange[],
  claimedRanges: CharRange[],
): StructuredSecretFinding[] {
  const findings: StructuredSecretFinding[] = []
  const re = new RegExp(DB_CONN_RE.source, 'gi')
  let hit: RegExpExecArray | null
  while ((hit = re.exec(content)) !== null) {
    const scheme = (hit[1] ?? 'postgres').toLowerCase()
    const rawUser = hit[2] ?? ''
    const rawPassword = hit[3] ?? ''
    const rawHost = trimTrailingPunctuation(hit[4] ?? '')
    const trimmed = trimTrailingPunctuation(hit[0])
    const start = hit.index
    const end = start + trimmed.length
    const authSegment = `${rawUser}:${rawPassword}@${rawHost}`
    if (authSegment.includes(CREDENTIAL_PLACEHOLDER_PREFIX) || authSegment.includes('${')) continue
    if (overlapsAny(start, end, placeholderRanges) || overlapsAny(start, end, claimedRanges)) {
      continue
    }
    if (isDocSampleHost(rawHost) || isPlaceholderSecretValue(rawPassword, rawUser, 'password')) {
      continue
    }

    const pwdStart = start + trimmed.indexOf('://') + 3 + rawUser.length + 1
    const pwdEnd = pwdStart + rawPassword.length
    const lineInfo = lines[lineIndexAtOffset(lines, start)]!
    const fields: Record<string, string> = { url: trimmed }
    let host = rawHost.replace(/^\[|\]$/g, '')
    let database = ''
    const parsedUrl = parseUrlParts(trimmed)
    if (parsedUrl) {
      if (parsedUrl.host) host = parsedUrl.host
      if (host) fields.host = host
      if (parsedUrl.port) fields.port = parsedUrl.port
      const dbPath = parsedUrl.pathname.replace(/^\/+/, '').split('/')[0] ?? ''
      if (dbPath && !dbPath.includes('${') && !dbPath.includes('{{')) {
        database = safeDecodeUriPart(dbPath)
        fields.database = database
      }
    } else if (host) {
      fields.host = host
    }
    const decodedUser = safeDecodeUriPart(rawUser)
    const decodedPassword = safeDecodeUriPart(rawPassword)
    if (decodedUser) fields.username = decodedUser
    fields.password = decodedPassword

    const anchor =
      extractAnchorPrefix(lineInfo.text, start - lineInfo.start) ??
      sanitizeSafeText(`${scheme}://${host}`, DREAM_SECRET_WARNING_ANCHOR_MAX)
    const loc = sanitizeSafeText(lineInfo.heading, DREAM_SECRET_WARNING_LOCATION_MAX)
    findings.push({
      label: '数据库连接串',
      credentialKind: 'database',
      suggestedSlug: suggestDatabaseSlug(scheme, database, host, lineInfo.heading),
      suggestedFields: orderFieldsForKind('database', fields),
      primaryField: 'url',
      ...(loc ? { location: loc } : {}),
      lineStart: lineInfo.line,
      lineEnd: lineInfo.line,
      blockStart: start,
      blockEnd: end,
      ...(anchor ? { anchorText: anchor } : {}),
      maskedSnippet: maskSecretSnippet(trimmed),
      fields,
      secretSpans: [
        {
          field: 'password',
          value: decodedPassword,
          secret: true,
          start: pwdStart,
          end: pwdEnd,
          line: lineInfo.line,
        },
      ],
      defaultReplacementMode: resolveDefaultReplacementMode('database', fields),
      source: 'deterministic',
      confidence: 'exact',
    })
    claimedRanges.push({ start, end })
  }
  return findings
}

function parsePemFindings(
  lines: readonly LineInfo[],
  matches: readonly SecretMatch[],
  placeholderRanges: readonly CharRange[],
  claimedRanges: CharRange[],
): StructuredSecretFinding[] {
  const findings: StructuredSecretFinding[] = []
  for (const m of matches) {
    if (m.kind !== 'ssh') continue
    if (
      overlapsAny(m.start, m.end, placeholderRanges) ||
      overlapsAny(m.start, m.end, claimedRanges)
    ) {
      continue
    }
    const startIdx = lineIndexAtOffset(lines, m.start)
    const endIdx = lineIndexAtOffset(lines, Math.max(m.start, m.end - 1))
    const startLine = lines[startIdx]!
    const endLine = lines[endIdx]!
    const soleFence = findSoleEnclosingFence(lines, startIdx, endIdx, m.start, m.end)
    const coreStartIdx = soleFence ? soleFence.openIdx : startIdx
    const coreEndIdx = soleFence ? soleFence.closeIdx : endIdx
    const fields: Record<string, string> = { private_key: m.match }
    const secretSpans: SecretFieldSpan[] = [
      {
        field: 'private_key',
        value: m.match,
        secret: true,
        start: m.start,
        end: m.end,
        line: startLine.line,
      },
    ]
    claimedRanges.push({ start: m.start, end: m.end })

    const matchedLineIndices = new Set<number>()
    let headers: readonly string[] | null = null
    for (
      let i = Math.max(0, coreStartIdx - 5);
      i <= Math.min(lines.length - 1, coreEndIdx + 5);
      i++
    ) {
      const info = lines[i]!
      if (
        (startLine.heading ?? '') !== (info.heading ?? '') ||
        (i >= coreStartIdx && i <= coreEndIdx)
      ) {
        continue
      }
      let lineMatched = false
      const sshCmd = SSH_CMD_RE.exec(info.text)
      if (sshCmd) {
        if (!fields.username && sshCmd[1]) {
          fields.username = sshCmd[1]
          lineMatched = true
        }
        if (!fields.host && sshCmd[2]) {
          fields.host = sshCmd[2].replace(/^\[|\]$/g, '')
          lineMatched = true
        }
      }
      const pubHit = SSH_PUBKEY_RE.exec(info.text)
      if (pubHit && !fields.public_key) {
        fields.public_key = pubHit[0].trim()
        lineMatched = true
      }
      const parsed = parseLineKvItems(info, headers, lines[i + 1])
      headers = parsed.nextTableHeaders
      for (const kv of parsed.items) {
        if (
          overlapsAny(kv.start, kv.end, placeholderRanges) ||
          overlapsAny(kv.start, kv.end, claimedRanges)
        ) {
          continue
        }
        if (
          (kv.field === 'host' || kv.field === 'username' || kv.field === 'public_key') &&
          !fields[kv.field]
        ) {
          fields[kv.field] = kv.value
          lineMatched = true
        } else if (kv.field === 'passphrase' && !fields.passphrase) {
          fields.passphrase = kv.value
          secretSpans.push({
            field: 'passphrase',
            value: kv.value,
            secret: true,
            start: kv.start,
            end: kv.end,
            line: kv.line,
          })
          claimedRanges.push({ start: kv.start, end: kv.end })
          lineMatched = true
        }
      }
      if (lineMatched) matchedLineIndices.add(i)
    }

    secretSpans.sort((a, b) => a.start - b.start)
    let blockStart = m.start
    let blockEnd = m.end
    if (!startLine.inFence || soleFence !== null) {
      const expanded = expandContiguousLineRange(
        lines,
        coreStartIdx,
        coreEndIdx,
        matchedLineIndices,
        false,
        placeholderRanges,
      )
      const rawStart = expanded.startIdx < startIdx ? lines[expanded.startIdx]!.start : m.start
      const rawEnd = expanded.endIdx > endIdx ? lines[expanded.endIdx]!.end : m.end
      blockStart = trimLeadingBulletStart(lines[expanded.startIdx]!, rawStart, rawEnd)
      blockEnd = rawEnd
    }

    const slugBase =
      hostLeadLabel(fields.host) ||
      (startLine.heading ? deriveCredentialSlug(normalizeHeading(startLine.heading)) : '')
    const suggestedSlug = slugBase
      ? slugBase.includes('ssh')
        ? slugBase.slice(0, 48)
        : `${slugBase.slice(0, 42)}-ssh`
      : 'ssh-private-key'
    const loc = sanitizeSafeText(startLine.heading, DREAM_SECRET_WARNING_LOCATION_MAX)
    const anchor = sanitizeSafeText(m.match.split(/\r?\n/, 1)[0], DREAM_SECRET_WARNING_ANCHOR_MAX)
    findings.push({
      label: m.label,
      credentialKind: 'ssh',
      suggestedSlug,
      suggestedFields: orderFieldsForKind('ssh', fields),
      primaryField: 'private_key',
      ...(loc ? { location: loc } : {}),
      lineStart: Math.min(startLine.line, ...secretSpans.map((s) => s.line)),
      lineEnd: Math.max(endLine.line, ...secretSpans.map((s) => s.line)),
      blockStart,
      blockEnd,
      ...(anchor ? { anchorText: anchor } : {}),
      maskedSnippet: maskSecretSnippet(m.match),
      fields,
      secretSpans,
      defaultReplacementMode: resolveDefaultReplacementMode('ssh', fields),
      source: 'deterministic',
      confidence: 'exact',
    })
  }
  return findings
}

function parseApiTokenFindings(
  content: string,
  lines: readonly LineInfo[],
  matches: readonly SecretMatch[],
  placeholderRanges: readonly CharRange[],
  claimedRanges: CharRange[],
): StructuredSecretFinding[] {
  const apiMatches: SecretMatch[] = matches.filter((m) => m.kind === 'api')
  const kkRe = new RegExp(EXTRA_KK_TOKEN_RE.source, 'g')
  let kkHit: RegExpExecArray | null
  while ((kkHit = kkRe.exec(content)) !== null) {
    const start = kkHit.index
    const end = start + kkHit[0].length
    if (
      !overlapsAny(start, end, placeholderRanges) &&
      !overlapsAny(start, end, claimedRanges) &&
      !apiMatches.some((m) => start < m.end && end > m.start)
    ) {
      apiMatches.push({
        label: 'Kioku 访问密钥',
        kind: 'api',
        start,
        end,
        match: kkHit[0],
        suggestedField: 'token',
      })
    }
  }
  apiMatches.sort((a, b) => a.start - b.start)

  const findings: StructuredSecretFinding[] = []
  for (const m of apiMatches) {
    if (
      overlapsAny(m.start, m.end, placeholderRanges) ||
      overlapsAny(m.start, m.end, claimedRanges)
    ) {
      continue
    }
    if (/^(?:sk-|ghp_|xox[baprs]-|kioku_|kk_)([a-zA-Z0-9])\1{9,}$/.test(m.match)) continue

    const lineIdx = lineIndexAtOffset(lines, m.start)
    const lineInfo = lines[lineIdx]!
    const fields: Record<string, string> = { token: m.match }
    const secretSpans: SecretFieldSpan[] = [
      {
        field: 'token',
        value: m.match,
        secret: true,
        start: m.start,
        end: m.end,
        line: lineInfo.line,
      },
    ]
    claimedRanges.push({ start: m.start, end: m.end })

    const matchedLineIndices = new Set<number>([lineIdx])
    let sameLineExtraField = false
    for (const kv of scanAdjacentKv(lines, lineIdx, 4, placeholderRanges, claimedRanges)) {
      if ((kv.field === 'endpoint' || kv.field === 'url') && !fields.endpoint) {
        fields.endpoint = kv.value
        matchedLineIndices.add(kv.line - 1)
        if (kv.line === lineInfo.line) sameLineExtraField = true
      } else if (kv.field === 'api_secret' && !fields.api_secret) {
        fields.api_secret = kv.value
        secretSpans.push({
          field: 'api_secret',
          value: kv.value,
          secret: true,
          start: kv.start,
          end: kv.end,
          line: kv.line,
        })
        claimedRanges.push({ start: kv.start, end: kv.end })
        matchedLineIndices.add(kv.line - 1)
        if (kv.line === lineInfo.line) sameLineExtraField = true
      }
    }

    secretSpans.sort((a, b) => a.start - b.start)
    let blockStart = secretSpans[0]!.start
    let blockEnd = secretSpans[secretSpans.length - 1]!.end
    if (Object.keys(fields).length >= 2 && isSafeBlockLine(lineInfo, placeholderRanges)) {
      const expanded = expandContiguousLineRange(
        lines,
        lineIdx,
        lineIdx,
        matchedLineIndices,
        lineInfo.inFence,
        placeholderRanges,
      )
      if (expanded.startIdx < expanded.endIdx || sameLineExtraField) {
        const firstBlockLine = lines[expanded.startIdx]!
        const lastBlockLine = lines[expanded.endIdx]!
        blockEnd = lastBlockLine.end
        blockStart = trimLeadingBulletStart(firstBlockLine, firstBlockLine.start, blockEnd)
      }
    }

    const anchor = extractAnchorPrefix(lineInfo.text, m.start - lineInfo.start)
    const loc = sanitizeSafeText(lineInfo.heading, DREAM_SECRET_WARNING_LOCATION_MAX)
    findings.push({
      label: m.label,
      credentialKind: 'api',
      suggestedSlug: suggestApiSlug(m.label, fields.endpoint, lineInfo.heading),
      suggestedFields: orderFieldsForKind('api', fields),
      primaryField: 'token',
      ...(loc ? { location: loc } : {}),
      lineStart: Math.min(...secretSpans.map((s) => s.line)),
      lineEnd: Math.max(...secretSpans.map((s) => s.line)),
      blockStart,
      blockEnd,
      ...(anchor ? { anchorText: anchor } : {}),
      maskedSnippet: maskSecretSnippet(m.match),
      fields,
      secretSpans,
      defaultReplacementMode: resolveDefaultReplacementMode('api', fields),
      source: 'deterministic',
      confidence: 'exact',
    })
  }
  return findings
}

function classifyKvGroup(
  items: readonly ParsedKvItem[],
  heading?: string,
): { kind: CredentialKind; primaryField: string; label: string } {
  const fieldSet = new Set(items.map((i) => i.field))
  const keyText = `${items.map((i) => i.rawKey).join(' ')} ${heading ?? ''}`
  if (
    fieldSet.has('database') ||
    (fieldSet.has('port') && (fieldSet.has('password') || DB_HINT_RE.test(keyText))) ||
    (DB_HINT_RE.test(keyText) && (fieldSet.has('password') || fieldSet.has('host')))
  ) {
    return {
      kind: 'database',
      primaryField: fieldSet.has('url') ? 'url' : 'password',
      label: fieldSet.has('database') || fieldSet.has('host') ? '数据库连接凭据' : '数据库密码',
    }
  }
  if (fieldSet.has('passphrase') || fieldSet.has('public_key') || SSH_HINT_RE.test(keyText)) {
    return {
      kind: 'ssh',
      primaryField: fieldSet.has('private_key') ? 'private_key' : 'passphrase',
      label: fieldSet.has('passphrase') ? 'SSH 密钥口令' : 'SSH 密钥',
    }
  }
  if (fieldSet.has('token') || fieldSet.has('api_secret') || fieldSet.has('endpoint')) {
    const primary = fieldSet.has('token') ? 'token' : 'api_secret'
    return {
      kind: 'api',
      primaryField: primary,
      label: primary === 'api_secret' ? 'API 签名密钥' : 'API 访问令牌',
    }
  }
  if (
    (fieldSet.has('username') || fieldSet.has('url') || fieldSet.has('host')) &&
    (fieldSet.has('password') || fieldSet.has('recovery_codes'))
  ) {
    return {
      kind: 'login',
      primaryField: fieldSet.has('password') ? 'password' : 'recovery_codes',
      label: '账号与密码',
    }
  }
  return { kind: 'secret', primaryField: 'value', label: '凭据值' }
}

function flushKvGroup(
  group: ParsedKvItem[],
  lines: readonly LineInfo[],
  claimedRanges: CharRange[],
  out: StructuredSecretFinding[],
): void {
  const secrets = group.filter((item) => item.secret)
  if (!secrets.length) return
  const minSecLine = Math.min(...secrets.map((s) => s.line))
  const maxSecLine = Math.max(...secrets.map((s) => s.line))
  const scoped = group.filter(
    (i) => i.secret || (i.line >= minSecLine - 5 && i.line <= maxSecLine + 5),
  )
  const firstLine = lines[scoped[0]!.line - 1]!
  const { kind, primaryField, label } = classifyKvGroup(scoped, firstLine.heading)

  const fields: Record<string, string> = {}
  const secretSpans: SecretFieldSpan[] = []
  for (const item of scoped) {
    const mapped = kind === 'secret' && item.secret && secrets.length === 1 ? 'value' : item.field
    if (!(mapped in fields)) fields[mapped] = item.value
    if (item.secret) {
      secretSpans.push({
        field: mapped,
        value: item.value,
        secret: true,
        start: item.start,
        end: item.end,
        line: item.line,
      })
      claimedRanges.push({ start: item.start, end: item.end })
    }
  }
  if (!secretSpans.length) return
  secretSpans.sort((a, b) => a.start - b.start)
  const primarySpan = secretSpans.find((s) => s.field === primaryField) ?? secretSpans[0]!
  const primaryItem = scoped.find((i) => i.start === primarySpan.start) ?? secrets[0]!
  const loc = sanitizeSafeText(firstLine.heading, DREAM_SECRET_WARNING_LOCATION_MAX)
  const anchor = sanitizeSafeText(primaryItem.rawKey, DREAM_SECRET_WARNING_ANCHOR_MAX)

  const minLine = Math.min(...scoped.map((i) => i.line))
  const maxLine = Math.max(...scoped.map((i) => i.line))
  const firstBlockLine = lines[minLine - 1]!
  const lastBlockLine = lines[maxLine - 1]!
  const blockEnd = lastBlockLine.end
  const blockStart = trimLeadingBulletStart(firstBlockLine, firstBlockLine.start, blockEnd)

  out.push({
    label,
    credentialKind: kind,
    suggestedSlug: suggestKvSlug(
      kind,
      fields,
      scoped.map((i) => i.rawKey),
      firstLine.heading,
    ),
    suggestedFields: orderFieldsForKind(kind, fields),
    primaryField: primarySpan.field,
    ...(loc ? { location: loc } : {}),
    lineStart: minLine,
    lineEnd: maxLine,
    blockStart,
    blockEnd,
    ...(anchor ? { anchorText: anchor } : {}),
    maskedSnippet: maskSecretSnippet(primarySpan.value),
    fields,
    secretSpans,
    defaultReplacementMode: resolveDefaultReplacementMode(kind, fields),
    source: 'deterministic',
    confidence: 'exact',
  })
}

function parseKvFindings(
  lines: readonly LineInfo[],
  placeholderRanges: readonly CharRange[],
  claimedRanges: CharRange[],
): StructuredSecretFinding[] {
  const findings: StructuredSecretFinding[] = []
  let group: ParsedKvItem[] = []
  let groupHeading: string | undefined
  let groupInFence = false
  let tableHeaders: readonly string[] | null = null
  const flush = () => {
    if (group.length) {
      flushKvGroup(group, lines, claimedRanges, findings)
      group = []
    }
  }

  for (let idx = 0; idx < lines.length; idx++) {
    const info = lines[idx]!
    if (
      !info.text.trim() ||
      (!info.inFence && HEADING_RE.test(info.text)) ||
      FENCE_RE.test(info.text)
    ) {
      flush()
      tableHeaders = null
      continue
    }
    if (group.length && (groupHeading !== info.heading || groupInFence !== info.inFence)) flush()

    const parsed = parseLineKvItems(info, tableHeaders, lines[idx + 1])
    tableHeaders = parsed.nextTableHeaders
    const fresh = parsed.items.filter(
      (i) =>
        !overlapsAny(i.start, i.end, placeholderRanges) &&
        !overlapsAny(i.start, i.end, claimedRanges),
    )
    if (!fresh.length) {
      if (group.length && info.line - group[group.length - 1]!.line > 2) flush()
      continue
    }
    const existingFields = new Set(group.map((g) => g.field))
    if (
      group.length &&
      group.some((g) => g.secret) &&
      fresh.some((f) => existingFields.has(f.field))
    ) {
      flush()
    }
    if (!group.length) {
      groupHeading = info.heading
      groupInFence = info.inFence
    }
    group.push(...fresh)
  }
  flush()
  return findings
}

export function analyzeSecretsInContent(content: string): StructuredSecretFinding[] {
  if (!content) return []
  const placeholderRanges: CharRange[] = extractCredentialPlaceholders(content).map((p) => ({
    start: p.start,
    end: p.end,
  }))
  const lines = buildLineIndex(content)
  const claimedRanges: CharRange[] = []
  const baseMatches = findSecretMatches(content)

  const all = [
    ...parseDatabaseFindings(content, lines, placeholderRanges, claimedRanges),
    ...parsePemFindings(lines, baseMatches, placeholderRanges, claimedRanges),
    ...parseApiTokenFindings(content, lines, baseMatches, placeholderRanges, claimedRanges),
    ...parseKvFindings(lines, placeholderRanges, claimedRanges),
  ].sort((a, b) => a.blockStart - b.blockStart || a.lineStart - b.lineStart)

  const resolved: StructuredSecretFinding[] = []
  const emitted: CharRange[] = []
  for (const item of all) {
    if (item.secretSpans.some((s) => overlapsAny(s.start, s.end, emitted))) continue
    resolved.push(item)
    for (const s of item.secretSpans) emitted.push({ start: s.start, end: s.end })
  }
  return resolved
}

function scrubKnownSecrets(
  text: string | undefined,
  secrets: readonly string[],
): string | undefined {
  if (!text) return undefined
  let out = text
  for (const raw of secrets) {
    if (raw.length >= 4 && out.includes(raw)) out = out.split(raw).join('***')
  }
  return out.trim() || undefined
}

export function findingToSafeWarning(finding: StructuredSecretFinding): DreamSecretWarning {
  const secretValues = finding.secretSpans.map((s) => s.value)
  const safeLabel =
    clipText(
      scrubKnownSecrets(
        sanitizeSafeText(finding.label, DREAM_SECRET_WARNING_LABEL_MAX),
        secretValues,
      ) ?? '疑似凭据',
      DREAM_SECRET_WARNING_LABEL_MAX,
    ) || '疑似凭据'
  const safeLocation = scrubKnownSecrets(
    sanitizeSafeText(finding.location, DREAM_SECRET_WARNING_LOCATION_MAX),
    secretValues,
  )
  const safeAnchor = scrubKnownSecrets(
    sanitizeSafeText(finding.anchorText, DREAM_SECRET_WARNING_ANCHOR_MAX),
    secretValues,
  )
  const dbUriMasked =
    finding.credentialKind === 'database' && finding.primaryField === 'url'
      ? finding.fields[finding.primaryField]
        ? maskSecretSnippet(finding.fields[finding.primaryField]!)
        : finding.maskedSnippet.trim()
      : ''
  const primaryValue =
    finding.secretSpans.find((s) => s.field === finding.primaryField)?.value ??
    finding.secretSpans[0]?.value
  const rawSnippet =
    dbUriMasked && MASKED_DB_URI_RE.test(dbUriMasked)
      ? dbUriMasked
      : maskSecretSnippet(primaryValue ?? finding.maskedSnippet)
  const safeSnippet = clipText(
    scrubKnownSecrets(rawSnippet, secretValues) ?? '***',
    DREAM_SECRET_WARNING_SNIPPET_MAX,
  )
  const slug = finding.suggestedSlug.trim().toLowerCase()
  const safeFields = [
    ...new Set(
      finding.suggestedFields
        .map((f) => f.trim().toLowerCase())
        .filter((f) => CREDENTIAL_FIELD_PATTERN.test(f)),
    ),
  ].slice(0, 12)
  const lineStart =
    Number.isInteger(finding.lineStart) && finding.lineStart >= 1 ? finding.lineStart : undefined
  const lineEnd =
    lineStart !== undefined && Number.isInteger(finding.lineEnd) && finding.lineEnd >= lineStart
      ? finding.lineEnd
      : lineStart

  return {
    label: safeLabel,
    ...(CREDENTIAL_KIND_SET.has(finding.credentialKind)
      ? { credentialKind: finding.credentialKind }
      : {}),
    ...(CREDENTIAL_SLUG_PATTERN.test(slug) ? { suggestedSlug: slug } : {}),
    ...(safeFields.length ? { suggestedFields: safeFields } : {}),
    ...(safeLocation ? { location: safeLocation } : {}),
    ...(lineStart !== undefined ? { lineStart } : {}),
    ...(lineEnd !== undefined ? { lineEnd } : {}),
    ...(safeAnchor ? { anchorText: safeAnchor } : {}),
    ...(safeSnippet ? { maskedSnippet: safeSnippet } : {}),
    source: finding.source,
  }
}
