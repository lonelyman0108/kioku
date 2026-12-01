import {
  analyzeSecretsInContent,
  CREDENTIAL_KINDS,
  CREDENTIAL_PLACEHOLDER_PREFIX,
  CREDENTIAL_SLUG_PATTERN,
  CREDENTIAL_TEMPLATES,
  CredentialFieldName,
  CredentialSlug,
  DEFAULT_LOCALE,
  deriveCredentialSlug,
  DREAM_SECRET_WARNING_ANCHOR_MAX,
  DREAM_SECRET_WARNING_LABEL_MAX,
  DREAM_SECRET_WARNING_LOCATION_MAX,
  DREAM_SECRET_WARNING_SNIPPET_MAX,
  DREAM_SECRET_WARNINGS_MAX,
  findingToSafeWarning,
  findSecretMatches,
  getCredentialFieldLabel,
  getCredentialKindLabel,
  localizeContractMessage,
  locateSecretWarningInContent,
  type CredentialKind,
  type DreamSecretWarning,
  type DreamSecretWarningSource,
  type Locale,
  type StructuredSecretFinding,
} from '@kioku/contracts'
import { and, eq, inArray, sql } from 'drizzle-orm'

import type { Db, Tx } from '../db/client'
import { dreamSuggestions, type entries } from '../db/schema'
import { t } from '../i18n'
import { clipChars, inlineText } from '../recall/text'
import type { ParsedDreamProposal } from './dreamPrompt'

type EntryRow = typeof entries.$inferSelect

const CREDENTIAL_KIND_SET: ReadonlySet<string> = new Set(CREDENTIAL_KINDS)

// 贪婪匹配 authority 中最后一个 @，避免密码自身含 @ 时泄露后半段
const URI_AUTH_REDACT_RE = /([a-z][a-z0-9+.-]*:\/\/)[^/\s]+@/gi
const URI_AUTH_WITH_HOST_RE =
  /([a-z][a-z0-9+.-]*:\/\/)[^/\s]+@(\[[0-9a-fA-F:]+\]|[^/\s:?#]+)[^\s]*/gi
const SAFE_HOST_URI_RE = /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+$/i
const PEM_HEADER_EXTRACT_RE = /-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----/i
const PEM_CLOSED_REDACT_RE =
  /-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]{0,32}PRIVATE KEY-----/gi
const PEM_UNCLOSED_REDACT_RE =
  /-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----(?:\s+[A-Za-z0-9+/=]{6,})*/gi
const BARE_JWT_REDACT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{12,}\b/g
const HEX_SECRET_REDACT_RE = /\b[0-9a-fA-F]{16,}\b/g
const BASE64_SECRET_REDACT_RE =
  /\b(?=[A-Za-z0-9+/_-]*[A-Za-z])(?=[A-Za-z0-9+/_-]*[0-9])[A-Za-z0-9+/_-]{16,}={0,2}\b/g
const STRICT_MASKED_TOKEN_RE =
  /^(?:[A-Za-z_][A-Za-z0-9_.-]{0,24}=)?[A-Za-z0-9_-]{1,4}(?:\*{3,}|…|•{3,})$/
const STRICT_MASKED_VALUE_RE = /^[A-Za-z0-9_-]{1,4}(?:\*{3,}|…|•{3,})$/
const ASSIGN_PAIR_RE = /^([A-Za-z_][A-Za-z0-9_.-]{0,24})=(.+)$/
const SAFE_SHORT_CJK_TOKEN_RE = /^[\u4e00-\u9fff]{1,12}[:：]?$/
const SAFE_LABEL_COLON_RE =
  /^(?:password|passwd|pwd|pass|passphrase|secret|token|key|apikey|api[_-]key|auth|authorization|bearer|cred(?:ential)?|url|uri|dsn|host|user(?:name)?)[:：]$/i
const PEM_MASKED_TOKEN_RE = /^(?:私钥|私鑰|PEM)\*{3}$/
const SECRET_LIKE_META_TOKEN_RE =
  /^(?:(?=.*[A-Za-z])(?=.*[0-9])(?=.*[^A-Za-z0-9\u4e00-\u9fff]).{6,}|(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9]).{8,}|(?=.*[*!@#$%^&":])(?=.*[A-Za-z0-9]).{6,}|[A-Za-z0-9+/=_-]{20,})$/
const SHORT_ID_TOKEN_RE = /^m-[23456789abcdefghjkmnpqrstuvwxyz]{6,8}$/i
const HARMLESS_TECH_TOKEN_RE =
  /^(?:oauth2(?:\.0)?|http[23]|tls1\.[23]|sslv[23]|ipv[46]|utf-?8(?:mb4)?|base(?:32|58|64)|sha(?:1|224|256|384|512)|md5|aes(?:128|192|256)|rsa(?:2048|4096)|ed25519|ecdsa|x25519|x509|pkcs(?:7|8|12)|k8s|i18n|l10n|a11y|e2e|p2p|b2b|c2c|s3|ec2|r2|v\d+(?:\.\d+){0,3}|(?:node|vue|nuxt|pg|postgres|postgresql|mysql|mariadb|redis|mongo|python|ruby|java|go|rust|php|ubuntu|debian|alpine|macos|win|windows|es)\d{1,4})$/i
const ALNUM_DIGIT_SECRET_RE = /^(?=.*[A-Za-z])(?=.*[0-9])[A-Za-z0-9]{6,15}$/
const HEX_MIX_SEG_RE = /^(?=.*[a-fA-F])(?=.*[0-9])[0-9a-fA-F]{6,}$/
const INTERLEAVED_ALNUM_SEG_RE = /(?:[a-z][0-9][a-z]|[0-9][a-z][0-9])/i
const SECRET_PREFIX_TOKEN_RE =
  /^(?:sk|ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[baprs]|akia|asia|kioku|kk|aiza)[_-][a-z0-9_-]{8,}$/i
const MIXED_CASE_DIGIT_SEG_RE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])[A-Za-z0-9]{8,}$/
const LONG_HEX_SEG_RE = /^[0-9a-fA-F]{16,}$/
const LONG_ALNUM_MIX_SEG_RE = /^(?=.*[A-Za-z])(?=.*[0-9])[A-Za-z0-9]{12,}$/
const SAFE_IDENT_RE = /^(?:[A-Z][A-Z0-9_]{1,47}|[a-z][a-z0-9_.-]{1,47})[=:：]?$/
const SAFE_ALPHA_KEY_RE = /^[A-Za-z][A-Za-z_-]{0,47}[=:：]?$/
const SECRET_KEY_HINT_RE =
  /(?:pass(?:word|wd|phrase)?|pwd|secret|token|api[_-]?key|apikey|auth|bearer|private[_-]?key|recovery|signing)|密码|密碼|口令|密钥|金鑰|令牌|權杖|恢复码|還原碼/i
const GENERIC_FALLBACK_SLUGS = new Set(
  'database-cred database-db database-redis database-mongo database-amqp ssh-cred ssh-private-key api-token service-jwt login-cred service-cred'.split(
    ' ',
  ),
)
const GENERIC_WARNING_LABELS = new Set(
  '疑似凭据|疑似憑證|Suspected credential|凭据值|憑證值|Secret value'.split('|'),
)

export interface ParseSecretWarningsOptions {
  defaultSource?: DreamSecretWarningSource | undefined
}

export interface ExtractCredentialProposal extends ParsedDreamProposal {
  kind: 'extract_credential'
  entryVersions: number[]
  fingerprint: string
  secretWarnings: DreamSecretWarning[]
}

// 净化模型产出的非正文单行文本：移除凭据占位符与全部控制字符，保证落库后可安全通过契约校验
export function sanitizeDreamPlainField(raw: unknown, maxChars: number): string {
  if (typeof raw !== 'string') return ''
  const normalized = inlineText(
    raw
      .replace(/\{\{cred:[^}]*\}\}/gi, '')
      .replace(/\{\{cred:/gi, '')
      .replace(/\p{Cc}+/gu, ' '),
  )
  return normalized && !normalized.includes(CREDENTIAL_PLACEHOLDER_PREFIX)
    ? clipChars(normalized, maxChars).trim()
    : ''
}

const visiblePrefix = (token: string): string =>
  token.length <= 4 ? '' : (/^[A-Za-z0-9_-]{1,3}/.exec(token)?.[0] ?? '')

function shannonEntropy(input: string): number {
  if (!input.length) return 0
  const counts = new Map<string, number>()
  for (const ch of input) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let entropy = 0
  for (const count of counts.values()) {
    const p = count / input.length
    entropy -= p * Math.log2(p)
  }
  return entropy
}

function matchesRawSecretPattern(text: string): boolean {
  return (
    findSecretMatches(text).length > 0 ||
    new RegExp(URI_AUTH_REDACT_RE.source, 'i').test(text) ||
    new RegExp(BARE_JWT_REDACT_RE.source).test(text)
  )
}

function hasHighRiskSecretSegments(raw: string): boolean {
  const bare = raw.replace(/[=:：]$/, '')
  if (!bare || SHORT_ID_TOKEN_RE.test(bare) || HARMLESS_TECH_TOKEN_RE.test(bare)) return false
  if (SECRET_PREFIX_TOKEN_RE.test(bare) && /[0-9]/.test(bare)) return true
  const segs = bare.split(/[\s._-]+/).filter(Boolean)
  let hexMixCount = 0
  let alnumMixCount = 0
  for (const seg of segs) {
    if (HARMLESS_TECH_TOKEN_RE.test(seg)) continue
    if (
      LONG_HEX_SEG_RE.test(seg) ||
      LONG_ALNUM_MIX_SEG_RE.test(seg) ||
      MIXED_CASE_DIGIT_SEG_RE.test(seg)
    ) {
      return true
    }
    if (HEX_MIX_SEG_RE.test(seg)) {
      hexMixCount++
      if (seg.length >= 8) return true
    }
    if (/[A-Za-z]/.test(seg) && /[0-9]/.test(seg)) {
      if (seg.length >= 6 && INTERLEAVED_ALNUM_SEG_RE.test(seg)) return true
      if (seg.length >= 10 && shannonEntropy(seg) >= 3.2) return true
      if (seg.length >= 6) alnumMixCount++
    }
  }
  if (hexMixCount >= 2 || alnumMixCount >= 2) return true
  const alnum = bare.replace(/[^A-Za-z0-9]/g, '')
  if (segs.length >= 2 && alnum.length >= 16) {
    const digits = (alnum.match(/[0-9]/g) ?? []).length
    if (digits >= 4 && alnum.length - digits >= 4 && shannonEntropy(alnum) >= 3.3) return true
  }
  return false
}

function looksLikeSecretIdentifier(raw: string): boolean {
  if (
    matchesRawSecretPattern(raw) ||
    analyzeSecretsInContent(raw).length > 0 ||
    new RegExp(PEM_HEADER_EXTRACT_RE.source, 'i').test(raw) ||
    /[@!$%^&*+=/:;?#'"`\\]/.test(raw) ||
    hasHighRiskSecretSegments(raw)
  ) {
    return true
  }
  return (
    ALNUM_DIGIT_SECRET_RE.test(raw) &&
    !HARMLESS_TECH_TOKEN_RE.test(raw) &&
    raw.length >= 8 &&
    (raw.match(/[0-9]/g)?.length ?? 0) >= 2
  )
}

function maskAssignToken(token: string): string | null {
  const assign = ASSIGN_PAIR_RE.exec(token)
  if (!assign) return null
  return STRICT_MASKED_VALUE_RE.test(assign[2]!)
    ? token
    : `${assign[1]!}=${visiblePrefix(assign[2]!)}***`
}

function redactSecretLikeToken(token: string): string {
  if (
    !token ||
    STRICT_MASKED_TOKEN_RE.test(token) ||
    PEM_MASKED_TOKEN_RE.test(token) ||
    SAFE_LABEL_COLON_RE.test(token) ||
    SHORT_ID_TOKEN_RE.test(token) ||
    HARMLESS_TECH_TOKEN_RE.test(token)
  ) {
    return token
  }
  const maskedAssign = maskAssignToken(token)
  if (maskedAssign !== null) return maskedAssign
  return SECRET_LIKE_META_TOKEN_RE.test(token) ||
    ALNUM_DIGIT_SECRET_RE.test(token) ||
    hasHighRiskSecretSegments(token)
    ? `${visiblePrefix(token)}***`
    : token
}

const pemMaskedToken = (locale: Locale): string =>
  locale === 'en' ? 'PEM***' : locale === 'zh-TW' ? '私鑰***' : '私钥***'

export function redactMatchedSecrets(text: string, locale: Locale = DEFAULT_LOCALE): string {
  if (!text) return ''
  const pemMask = pemMaskedToken(locale)
  let out = text.replace(PEM_CLOSED_REDACT_RE, pemMask).replace(PEM_UNCLOSED_REDACT_RE, pemMask)
  const hits = findSecretMatches(out)
  if (hits.length) {
    const chunks: string[] = []
    let cursor = 0
    for (const hit of hits) {
      chunks.push(
        out.slice(cursor, hit.start),
        hit.label === '私钥块' ? pemMask : `${visiblePrefix(hit.match)}***`,
      )
      cursor = hit.end
    }
    chunks.push(out.slice(cursor))
    out = chunks.join('')
  }
  out = out
    .replace(URI_AUTH_REDACT_RE, '$1***@')
    .replace(BARE_JWT_REDACT_RE, 'eyJ***')
    .replace(HEX_SECRET_REDACT_RE, (m) => `${visiblePrefix(m)}***`)
    .replace(BASE64_SECRET_REDACT_RE, (m) => `${visiblePrefix(m)}***`)
  return out.replace(/[^\s\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+/g, redactSecretLikeToken)
}

function sanitizeWarningSnippet(raw: unknown, locale: Locale = DEFAULT_LOCALE): string | undefined {
  const plain = sanitizeDreamPlainField(raw, 200)
  if (!plain) return undefined
  // 严格白名单优先：仅保留带冒号的已知短标签词与严格已打码形态，其余一律截断至最多前 3 字符加 ***
  const joined = redactMatchedSecrets(plain, locale)
    .split(/\s+/)
    .map((token) => {
      if (
        !token ||
        STRICT_MASKED_TOKEN_RE.test(token) ||
        PEM_MASKED_TOKEN_RE.test(token) ||
        SAFE_SHORT_CJK_TOKEN_RE.test(token) ||
        SAFE_LABEL_COLON_RE.test(token)
      ) {
        return token
      }
      return maskAssignToken(token) ?? `${visiblePrefix(token)}***`
    })
    .filter(Boolean)
    .join(' ')
    .trim()
  return joined
    ? clipChars(joined, DREAM_SECRET_WARNING_SNIPPET_MAX).trim() || undefined
    : undefined
}

function sanitizeSuggestedSlug(raw: unknown): string | undefined {
  const cleaned = typeof raw === 'string' ? sanitizeDreamPlainField(raw, 128) : ''
  if (!cleaned || looksLikeSecretIdentifier(cleaned)) return undefined
  const derived = deriveCredentialSlug(cleaned)
  if (!derived || looksLikeSecretIdentifier(derived)) return undefined
  const checked = CredentialSlug.safeParse(derived)
  return checked.success ? checked.data : undefined
}

function sanitizeSuggestedFields(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out = new Set<string>()
  for (const item of raw) {
    if (out.size >= 12) break
    const trimmed = typeof item === 'string' ? item.trim() : ''
    if (!trimmed || looksLikeSecretIdentifier(trimmed)) continue
    const checked = CredentialFieldName.safeParse(trimmed)
    if (checked.success) out.add(checked.data)
  }
  return out.size ? [...out] : undefined
}

function parsePositiveLine(raw: unknown): number | undefined {
  const num =
    typeof raw === 'number' && Number.isInteger(raw)
      ? raw
      : typeof raw === 'string' && /^[1-9]\d{0,5}$/.test(raw.trim())
        ? Number(raw.trim())
        : null
  return num !== null && num >= 1 && num <= 100_000 ? num : undefined
}

function hasSecretTokenShape(token: string): boolean {
  if (!token) return false
  const bare = token.replace(/[=:：]$/, '')
  if (SHORT_ID_TOKEN_RE.test(bare) || HARMLESS_TECH_TOKEN_RE.test(bare)) return false
  if (
    matchesRawSecretPattern(token) ||
    new RegExp(HEX_SECRET_REDACT_RE.source).test(token) ||
    new RegExp(BASE64_SECRET_REDACT_RE.source).test(token)
  ) {
    return true
  }
  if (SAFE_HOST_URI_RE.test(token)) {
    return hasHighRiskSecretSegments(token.slice(token.indexOf('://') + 3))
  }
  if (
    hasHighRiskSecretSegments(bare) ||
    ALNUM_DIGIT_SECRET_RE.test(bare) ||
    MIXED_CASE_DIGIT_SEG_RE.test(bare) ||
    (bare.length >= 14 &&
      /[A-Za-z]/.test(bare) &&
      /[0-9]/.test(bare) &&
      shannonEntropy(bare) >= 3.5)
  ) {
    return true
  }
  if (SAFE_ALPHA_KEY_RE.test(token) && !SECRET_PREFIX_TOKEN_RE.test(bare)) return false
  if (SAFE_IDENT_RE.test(token)) return false
  return SECRET_LIKE_META_TOKEN_RE.test(token)
}

// 严格清洗锚点文本：仅保留不含任何密文的键名、前缀、协议主机或标准 PEM 头，绝不泄露明文片段
export function sanitizeAnchorText(raw: unknown): string | undefined {
  const cleaned = sanitizeDreamPlainField(raw, DREAM_SECRET_WARNING_ANCHOR_MAX * 2)
  if (!cleaned) return undefined
  const pemHeader = PEM_HEADER_EXTRACT_RE.exec(cleaned)
  if (pemHeader) {
    const header = pemHeader[0].toUpperCase()
    return /^-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----$/i.test(header)
      ? clipChars(header, DREAM_SECRET_WARNING_ANCHOR_MAX)
      : undefined
  }
  let out = cleaned
    .replace(
      new RegExp(URI_AUTH_WITH_HOST_RE.source, 'gi'),
      (_full, scheme: string, host: string) => `${scheme}${host}`,
    )
    .replace(URI_AUTH_REDACT_RE, '')

  const kvMatch = /^([^=:：\n]{1,48}[=:：])\s*(.+)$/.exec(out)
  if (kvMatch && !(kvMatch[1]!.endsWith(':') && kvMatch[2]!.startsWith('//'))) {
    const lhs = kvMatch[1]!.trim()
    if (
      lhs.endsWith('=') ||
      SECRET_KEY_HINT_RE.test(lhs) ||
      hasSecretTokenShape(kvMatch[2]!.trim()) ||
      analyzeSecretsInContent(out).length > 0
    ) {
      out = lhs
    }
  }

  for (const hit of [...findSecretMatches(out)].reverse()) {
    out = `${out.slice(0, hit.start)} ${out.slice(hit.end)}`
  }
  for (const span of analyzeSecretsInContent(out)
    .flatMap((f) => f.secretSpans)
    .sort((a, b) => b.start - a.start)) {
    out = `${out.slice(0, span.start)} ${out.slice(span.end)}`
  }
  out = out.replace(/[^\s\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+/g, (token) => {
    const assign = ASSIGN_PAIR_RE.exec(token)
    if (assign) return hasSecretTokenShape(assign[1]!) ? '' : `${assign[1]!}=`
    if (STRICT_MASKED_TOKEN_RE.test(token) || PEM_MASKED_TOKEN_RE.test(token)) return ''
    return hasSecretTokenShape(token) ? '' : token
  })
  const normalized = clipChars(inlineText(out), DREAM_SECRET_WARNING_ANCHOR_MAX).trim()
  return normalized &&
    !normalized.includes('***') &&
    findSecretMatches(normalized).length === 0 &&
    analyzeSecretsInContent(normalized).length === 0
    ? normalized
    : undefined
}

type WarningDraft = { [K in keyof DreamSecretWarning]?: DreamSecretWarning[K] | undefined } & {
  label: string
}

function compactWarning(f: WarningDraft): DreamSecretWarning {
  return Object.fromEntries(
    Object.entries(f).filter(([, v]) => v !== undefined && (!Array.isArray(v) || v.length > 0)),
  ) as DreamSecretWarning
}

// 严格清洗并脱敏整理阶段返回的疑似明文告警，支持全量结构化字段并防止模型违规回显完整密码或长密钥
export function parseSecretWarnings(
  raw: unknown,
  locale: Locale = DEFAULT_LOCALE,
  options?: ParseSecretWarningsOptions,
): DreamSecretWarning[] {
  if (!Array.isArray(raw)) return []
  const warnings: DreamSecretWarning[] = []
  const seen = new Set<string>()
  const cleanText = (val: unknown, max: number) =>
    clipChars(redactMatchedSecrets(sanitizeDreamPlainField(val, max * 2), locale), max).trim()
  for (const item of raw) {
    if (warnings.length >= DREAM_SECRET_WARNINGS_MAX) break
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const label = cleanText(rec.label, DREAM_SECRET_WARNING_LABEL_MAX)
    if (!label) continue
    const location =
      cleanText(rec.location ?? rec.section, DREAM_SECRET_WARNING_LOCATION_MAX) || undefined
    const lineStart = parsePositiveLine(rec.line_start ?? rec.lineStart)
    const rawLineEnd = parsePositiveLine(rec.line_end ?? rec.lineEnd)
    const lineEnd =
      lineStart !== undefined && rawLineEnd !== undefined
        ? Math.max(lineStart, rawLineEnd)
        : undefined
    const anchorText = sanitizeAnchorText(rec.anchor_text ?? rec.anchorText)
    const maskedSnippet = sanitizeWarningSnippet(
      rec.masked_snippet ?? rec.maskedSnippet ?? rec.snippet,
      locale,
    )
    const key =
      `${label}\0${location ?? ''}\0${lineStart ?? ''}\0${lineEnd ?? ''}\0${anchorText ?? ''}\0${maskedSnippet ?? ''}`.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const rawKind = rec.credential_kind ?? rec.credentialKind
    const normKind = typeof rawKind === 'string' ? rawKind.trim().toLowerCase() : ''
    warnings.push(
      compactWarning({
        label,
        credentialKind: CREDENTIAL_KIND_SET.has(normKind)
          ? (normKind as CredentialKind)
          : undefined,
        suggestedSlug: sanitizeSuggestedSlug(rec.suggested_slug ?? rec.suggestedSlug),
        suggestedFields: sanitizeSuggestedFields(rec.suggested_fields ?? rec.suggestedFields),
        location,
        lineStart,
        lineEnd,
        anchorText,
        maskedSnippet,
        source:
          rec.source === 'deterministic' || rec.source === 'llm'
            ? rec.source
            : options?.defaultSource,
      }),
    )
  }
  return warnings
}

export function findingToLocalizedWarning(
  finding: StructuredSecretFinding,
  locale: Locale = DEFAULT_LOCALE,
): DreamSecretWarning {
  const warning = findingToSafeWarning(finding)
  if (locale === 'zh-CN') return warning
  const localized =
    warning.label === '凭据值'
      ? getCredentialFieldLabel('secret', 'value', locale)
      : localizeContractMessage(warning.label, locale)
  return localized === warning.label
    ? warning
    : { ...warning, label: clipChars(localized, DREAM_SECRET_WARNING_LABEL_MAX) }
}

export function scanDeterministicWarnings(
  content: string,
  locale: Locale = DEFAULT_LOCALE,
): DreamSecretWarning[] {
  if (!content) return []
  return analyzeSecretsInContent(content)
    .slice(0, DREAM_SECRET_WARNINGS_MAX)
    .map((finding) => findingToLocalizedWarning(finding, locale))
}

const normalizeSection = (raw: string | undefined): string =>
  raw
    ? raw
        .replace(/^#+\s*/, '')
        .trim()
        .toLowerCase()
    : ''

function extractMaskedPrefix(maskedSnippet: string | undefined): string {
  if (!maskedSnippet) return ''
  const clean = maskedSnippet.trim()
  const idx = clean.search(/\*{2,}|…|\.{3}|•{2,}/)
  return (idx === -1 ? clean : clean.slice(0, idx))
    .replace(/^[A-Za-z0-9_.-]+=/, '')
    .trim()
    .toLowerCase()
}

function warningsOverlap(existing: DreamSecretWarning, incoming: DreamSecretWarning): boolean {
  const aPrefix = extractMaskedPrefix(existing.maskedSnippet)
  const bPrefix = extractMaskedPrefix(incoming.maskedSnippet)
  const samePrefix =
    aPrefix.length >= 2 &&
    bPrefix.length >= 2 &&
    (aPrefix.startsWith(bPrefix) || bPrefix.startsWith(aPrefix))
  const na = existing.anchorText?.trim().toLowerCase() ?? ''
  const nb = incoming.anchorText?.trim().toLowerCase() ?? ''
  const sameAnchor = Boolean(na && nb) && (na === nb || na.includes(nb) || nb.includes(na))
  const sameLoc = normalizeSection(existing.location) === normalizeSection(incoming.location)
  const sameSlug = Boolean(
    existing.suggestedSlug && existing.suggestedSlug === incoming.suggestedSlug,
  )
  const sharedIdentity = samePrefix || sameAnchor || sameSlug

  if (existing.lineStart !== undefined && incoming.lineStart !== undefined) {
    const gap = Math.max(
      0,
      existing.lineStart - (incoming.lineEnd ?? incoming.lineStart),
      incoming.lineStart - (existing.lineEnd ?? existing.lineStart),
    )
    if (gap === 0) {
      return !(na && nb && !sameAnchor && aPrefix.length >= 3 && bPrefix.length >= 3 && !samePrefix)
    }
    if (gap === 1) {
      const sameOrOpenKind =
        !existing.credentialKind ||
        !incoming.credentialKind ||
        existing.credentialKind === incoming.credentialKind
      return sharedIdentity || (sameOrOpenKind && sameLoc && !incoming.anchorText)
    }
    return false
  }
  return (
    sameLoc &&
    (sharedIdentity || existing.label.trim().toLowerCase() === incoming.label.trim().toLowerCase())
  )
}

function findDirectAnchorLine(
  content: string,
  warning: DreamSecretWarning,
): { line: number; heading?: string } | null {
  const anchor = warning.anchorText?.trim().toLowerCase() ?? ''
  if (anchor.length < 2) return null
  const targetSec = normalizeSection(warning.location)
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  let heading: string | undefined
  let fallback: { line: number; heading?: string } | null = null
  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i]!
    const hMatch = /^ {0,3}(#{2,3})[ \t]+(.+?)[ \t]*#*$/.exec(lineText)
    if (hMatch) {
      heading = `${hMatch[1]!} ${hMatch[2]!.trim()}`
      continue
    }
    if (!lineText.toLowerCase().includes(anchor)) continue
    const hit = heading ? { line: i + 1, heading } : { line: i + 1 }
    if (!targetSec || normalizeSection(heading) === targetSec) return hit
    fallback ??= hit
  }
  return fallback
}

function backfillWarningFromContent(
  warning: DreamSecretWarning,
  content: string,
): DreamSecretWarning {
  if (
    warning.lineStart !== undefined &&
    warning.credentialKind &&
    warning.location &&
    warning.suggestedSlug &&
    warning.suggestedFields?.length
  ) {
    return warning
  }
  const located = locateSecretWarningInContent(content, warning)
  const directAnchor =
    warning.lineStart === undefined ? findDirectAnchorLine(content, warning) : null
  const anchorLower = warning.anchorText?.trim().toLowerCase() ?? ''
  const locatedHasAnchor =
    located !== null &&
    anchorLower.length >= 2 &&
    content
      .replace(/\r\n/g, '\n')
      .split('\n')
      .slice(Math.max(0, located.lineStart - 1), located.lineEnd)
      .some((l) => l.toLowerCase().includes(anchorLower))

  if (directAnchor && (!located || (anchorLower.length >= 2 && !locatedHasAnchor))) {
    return compactWarning({
      ...warning,
      location: warning.location ?? directAnchor.heading,
      lineStart: directAnchor.line,
      lineEnd: directAnchor.line,
    })
  }
  if (!located) return warning
  return compactWarning({
    ...warning,
    credentialKind: warning.credentialKind ?? located.credentialKind,
    suggestedSlug:
      warning.suggestedSlug ??
      (CREDENTIAL_SLUG_PATTERN.test(located.suggestedSlug) ? located.suggestedSlug : undefined),
    suggestedFields: warning.suggestedFields?.length
      ? warning.suggestedFields
      : located.suggestedFields.slice(0, 12),
    location: warning.location ?? located.location,
    lineStart: warning.lineStart ?? located.lineStart,
    lineEnd:
      warning.lineEnd ??
      (warning.lineStart !== undefined
        ? Math.max(warning.lineStart, located.lineEnd)
        : located.lineEnd),
    anchorText: warning.anchorText ?? sanitizeAnchorText(located.anchorText),
    maskedSnippet: warning.maskedSnippet ?? (located.maskedSnippet || undefined),
  })
}

function extractContentSecrets(content: string): string[] {
  const found = new Set<string>()
  const add = (val: string, minLen = 4) => {
    const trimmed = val.trim()
    if (trimmed.length >= minLen) found.add(trimmed)
  }
  for (const f of analyzeSecretsInContent(content)) {
    const secretKeys = new Set(
      CREDENTIAL_TEMPLATES[f.credentialKind].fields.filter((x) => x.secret).map((x) => x.name),
    )
    for (const s of f.secretSpans) {
      secretKeys.add(s.field)
      add(s.value)
      add(content.slice(s.start, s.end))
    }
    for (const [k, v] of Object.entries(f.fields)) {
      if (!secretKeys.has(k)) continue
      add(v)
      if (k === 'private_key') {
        for (const line of v.split(/\r?\n/)) if (!line.trim().startsWith('-----')) add(line, 8)
      }
    }
  }
  return [...found].sort((a, b) => b.length - a.length)
}

function scrubWarningWithSecrets(
  warning: DreamSecretWarning,
  secrets: readonly string[],
): DreamSecretWarning {
  if (!secrets.length) return warning
  const scrubClip = (raw: string | undefined, max: number, mask: (secret: string) => string) => {
    if (!raw) return undefined
    let out = raw
    for (const s of secrets) if (out.includes(s)) out = out.split(s).join(mask(s))
    return clipChars(inlineText(out), max).trim() || undefined
  }
  const rawAnchor = scrubClip(warning.anchorText, DREAM_SECRET_WARNING_ANCHOR_MAX, () => ' ')
  const slug = warning.suggestedSlug
  return compactWarning({
    ...warning,
    label: scrubClip(warning.label, DREAM_SECRET_WARNING_LABEL_MAX, () => '***') ?? '疑似凭据',
    location: scrubClip(warning.location, DREAM_SECRET_WARNING_LOCATION_MAX, () => '***'),
    anchorText: rawAnchor && !rawAnchor.includes('***') ? rawAnchor : undefined,
    maskedSnippet: scrubClip(
      warning.maskedSnippet,
      DREAM_SECRET_WARNING_SNIPPET_MAX,
      (s) => `${visiblePrefix(s)}***`,
    ),
    suggestedSlug:
      slug &&
      !secrets.some(
        (s) => slug.includes(s) || (s.length >= 6 && slug.toLowerCase().includes(s.toLowerCase())),
      )
        ? slug
        : undefined,
    suggestedFields: warning.suggestedFields?.filter((f) => !secrets.some((s) => f.includes(s))),
  })
}

export function mergeSecretWarnings(
  deterministic: readonly DreamSecretWarning[],
  llm: readonly DreamSecretWarning[],
  content?: string,
): DreamSecretWarning[] {
  const merged: DreamSecretWarning[] = deterministic
    .slice(0, DREAM_SECRET_WARNINGS_MAX)
    .map((w) => ({ ...w, source: w.source ?? 'deterministic' }))
  const contentSecrets = content ? extractContentSecrets(content) : []

  for (const rawLlm of llm) {
    const preScrubbed = scrubWarningWithSecrets(rawLlm, contentSecrets)
    const backfilled = content ? backfillWarningFromContent(preScrubbed, content) : preScrubbed
    const candidate = scrubWarningWithSecrets(backfilled, contentSecrets)
    const overlapIdx = merged.findIndex((existing) => warningsOverlap(existing, candidate))
    if (overlapIdx !== -1) {
      const target = merged[overlapIdx]!
      if (target.source === 'deterministic') {
        if (
          candidate.suggestedSlug &&
          !GENERIC_FALLBACK_SLUGS.has(candidate.suggestedSlug) &&
          (!target.suggestedSlug || GENERIC_FALLBACK_SLUGS.has(target.suggestedSlug))
        ) {
          target.suggestedSlug = candidate.suggestedSlug
        }
        if (
          GENERIC_WARNING_LABELS.has(target.label) &&
          candidate.label &&
          !GENERIC_WARNING_LABELS.has(candidate.label)
        ) {
          target.label = candidate.label
        }
      }
      continue
    }
    if (merged.length >= DREAM_SECRET_WARNINGS_MAX) break
    merged.push({ ...candidate, source: candidate.source ?? 'llm' })
  }
  return merged.slice(0, DREAM_SECRET_WARNINGS_MAX)
}

export const formatNumberedContent = (content: string): string =>
  content
    ? content
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map((line, i) => `${i + 1}| ${line}`)
        .join('\n')
    : ''

export const extractCredentialFingerprint = (entryId: string, version?: number): string =>
  `extract_credential:${entryId}${version === undefined ? '' : `:v${version}`}`

export function formatExtractCredentialReason(
  warnings: readonly DreamSecretWarning[],
  locale: Locale = DEFAULT_LOCALE,
): string {
  const kinds = [...new Set(warnings.map((w) => w.credentialKind ?? 'secret'))]
  const list = (kinds.length ? kinds : (['secret'] as const))
    .map((k) => getCredentialKindLabel(k, locale))
    .join(t(locale, 'agent.dream.listSep'))
  return clipChars(
    t(locale, 'agent.dream.extractCredentialReason', { count: warnings.length, kinds: list }),
    300,
  )
}

const EMPTY_EXTRACT_FIELDS = {
  keepId: null,
  proposedTitle: null,
  proposedSummary: null,
  proposedContent: null,
  proposedDisclosure: null,
  proposedChangeSummary: null,
  archivedNotes: null,
  proposedTopics: null,
  proposedEnvs: null,
  proposedRealms: null,
  proposedProjects: null,
  proposedRuntimes: null,
  proposedLinks: null,
  proposedBootMode: null,
} as const

const CONTENT_MODIFYING_KINDS = new Set(
  'update merge_duplicates distill_episode tidy extract_credential'.split(' '),
)

export function buildExtractCredentialProposal(
  entry: Pick<EntryRow, 'id' | 'version'>,
  warnings: readonly DreamSecretWarning[],
  locale: Locale = DEFAULT_LOCALE,
): ExtractCredentialProposal {
  const secretWarnings = warnings.slice(0, DREAM_SECRET_WARNINGS_MAX)
  return {
    ...EMPTY_EXTRACT_FIELDS,
    kind: 'extract_credential',
    entryIds: [entry.id],
    entryVersions: [entry.version],
    secretWarnings,
    fingerprint: extractCredentialFingerprint(entry.id),
    reason: formatExtractCredentialReason(secretWarnings, locale),
  }
}

export function enrichProposalSecretWarnings(
  prop: ParsedDreamProposal,
  rowById: ReadonlyMap<string, { content: string }>,
  locale: Locale = DEFAULT_LOCALE,
): ParsedDreamProposal {
  const targetContent =
    prop.proposedContent ?? (prop.entryIds[0] ? rowById.get(prop.entryIds[0])?.content : undefined)
  if (!targetContent) return prop
  const det = scanDeterministicWarnings(targetContent, locale)
  const llm = prop.secretWarnings ?? []
  if (!det.length && !llm.length) return prop
  const merged = mergeSecretWarnings(det, llm, targetContent)
  return { ...prop, secretWarnings: merged.length ? merged : null }
}

export function markSecretCoverage(
  prop: ParsedDreamProposal,
  coveredIds: Set<string>,
  contentModifyingOnly = false,
): void {
  if (!prop.secretWarnings?.length) return
  if (contentModifyingOnly && !CONTENT_MODIFYING_KINDS.has(prop.kind)) return
  for (const id of prop.entryIds) coveredIds.add(id)
}

export function buildStandaloneExtractProposals(
  entriesToCheck: readonly Pick<EntryRow, 'id' | 'kind' | 'version' | 'content'>[],
  coveredEntryIds: ReadonlySet<string>,
  locale: Locale = DEFAULT_LOCALE,
): ExtractCredentialProposal[] {
  const out: ExtractCredentialProposal[] = []
  const seen = new Set<string>()
  for (const row of entriesToCheck) {
    if (row.kind !== 'entry' || coveredEntryIds.has(row.id) || seen.has(row.id)) continue
    seen.add(row.id)
    const warnings = scanDeterministicWarnings(row.content, locale)
    if (warnings.length) out.push(buildExtractCredentialProposal(row, warnings, locale))
  }
  return out
}

export async function emitStandaloneExtractSuggestions<
  T extends Pick<EntryRow, 'id' | 'kind' | 'version' | 'content'>,
>(
  entriesToCheck: readonly T[],
  coveredEntryIds: ReadonlySet<string>,
  locale: Locale,
  insertProposal: (prop: ExtractCredentialProposal) => Promise<string | null>,
): Promise<string[]> {
  const ids: string[] = []
  for (const prop of buildStandaloneExtractProposals(entriesToCheck, coveredEntryIds, locale)) {
    const id = await insertProposal(prop)
    if (id) ids.push(id)
  }
  return ids
}

export function recomputeRevisedSecretWarnings(
  proposedContent: string,
  existingWarnings: readonly DreamSecretWarning[] | null | undefined,
  locale: Locale = DEFAULT_LOCALE,
): DreamSecretWarning[] {
  const stillRelevantLlm = (existingWarnings ?? []).filter(
    (w) =>
      w.source !== 'deterministic' &&
      (locateSecretWarningInContent(proposedContent, w)?.secretSpans.length ?? 0) > 0,
  )
  return mergeSecretWarnings(
    scanDeterministicWarnings(proposedContent, locale),
    stillRelevantLlm,
    proposedContent,
  )
}

export function isExtractCredentialSatisfied(
  content: string,
  warnings: readonly DreamSecretWarning[] | null | undefined,
): boolean {
  if (scanDeterministicWarnings(content).length > 0) return false
  return (warnings ?? []).every(
    (w) =>
      w.source === 'deterministic' ||
      (locateSecretWarningInContent(content, w)?.secretSpans.length ?? 0) === 0,
  )
}

export async function loadTidyExclusionSets(db: Db): Promise<{
  seenFingerprints: Set<string>
  seenExtractKeys: Set<string>
}> {
  const rows = await db
    .select({
      kind: dreamSuggestions.kind,
      status: dreamSuggestions.status,
      fingerprint: dreamSuggestions.fingerprint,
      entryIds: dreamSuggestions.entryIds,
      entryVersions: dreamSuggestions.entryVersions,
    })
    .from(dreamSuggestions)
    .where(inArray(dreamSuggestions.kind, ['tidy', 'extract_credential']))
  const seenFingerprints = new Set<string>()
  const seenExtractKeys = new Set<string>()
  for (const row of rows) {
    if (row.kind !== 'extract_credential') {
      seenFingerprints.add(row.fingerprint)
      continue
    }
    const entryId = row.entryIds?.[0]
    if (!entryId) continue
    if (row.status === 'pending') seenExtractKeys.add(entryId)
    if (row.entryVersions?.[0] !== undefined) {
      seenExtractKeys.add(`${entryId}:${row.entryVersions[0]}`)
    }
  }
  return { seenFingerprints, seenExtractKeys }
}

const singleExtractWhere = (status: 'pending' | 'rejected', targetId: string) =>
  and(
    eq(dreamSuggestions.status, status),
    eq(dreamSuggestions.kind, 'extract_credential'),
    sql`array_length(${dreamSuggestions.entryIds}, 1) = 1`,
    sql`${dreamSuggestions.entryIds}[1] = ${targetId}::uuid`,
  )

export async function upsertExtractCredentialSuggestion(
  tx: Tx,
  now: Date,
  lockedTarget: { id: string; version: number; content?: string | undefined },
  prop: ParsedDreamProposal,
): Promise<string | null> {
  const incoming = prop.secretWarnings ?? []
  if (!incoming.length) return null

  const { id: targetId, version } = lockedTarget
  const reason = clipChars(prop.reason.trim(), 300)
  const [existingPending] = await tx
    .select()
    .from(dreamSuggestions)
    .where(singleExtractWhere('pending', targetId))
    .for('update')
    .limit(1)

  if (existingPending) {
    let nextWarnings = incoming
    if (existingPending.entryVersions[0] === version) {
      const prev = existingPending.secretWarnings ?? []
      const incomingDet = incoming.filter((w) => w.source === 'deterministic')
      nextWarnings = mergeSecretWarnings(
        incomingDet.length ? incomingDet : prev.filter((w) => w.source === 'deterministic'),
        [...incoming, ...prev].filter((w) => w.source !== 'deterministic'),
        lockedTarget.content,
      )
    }
    if (
      existingPending.entryVersions[0] === version &&
      existingPending.reason === reason &&
      JSON.stringify(existingPending.secretWarnings ?? []) === JSON.stringify(nextWarnings)
    ) {
      return null
    }
    await tx
      .update(dreamSuggestions)
      .set({ entryVersions: [version], secretWarnings: nextWarnings, reason, createdAt: now })
      .where(eq(dreamSuggestions.id, existingPending.id))
    return existingPending.id
  }

  // 若用户在当前版本已驳回同类凭据提取建议，同版本不再重复打扰
  const [rejectedSameVersion] = await tx
    .select({ id: dreamSuggestions.id })
    .from(dreamSuggestions)
    .where(
      and(
        singleExtractWhere('rejected', targetId),
        sql`${dreamSuggestions.entryVersions}[1] = ${version}`,
      ),
    )
    .limit(1)
  if (rejectedSameVersion) return null

  const baseFp = extractCredentialFingerprint(targetId)
  const [fpTaken] = await tx
    .select({ id: dreamSuggestions.id })
    .from(dreamSuggestions)
    .where(eq(dreamSuggestions.fingerprint, baseFp))
    .limit(1)
  const [inserted] = await tx
    .insert(dreamSuggestions)
    .values({
      ...EMPTY_EXTRACT_FIELDS,
      kind: 'extract_credential',
      entryIds: [targetId],
      entryVersions: [version],
      proposedPatch: null,
      secretWarnings: incoming,
      reason,
      fingerprint: fpTaken ? extractCredentialFingerprint(targetId, version) : baseFp,
      status: 'pending',
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: dreamSuggestions.id })
  return inserted?.id ?? null
}
