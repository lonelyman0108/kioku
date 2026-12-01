import { CREDENTIAL_TEMPLATES, type CredentialKind } from './credentials'
import {
  DREAM_SECRET_WARNING_ANCHOR_MAX,
  DREAM_SECRET_WARNING_SNIPPET_MAX,
  type DreamSecretWarningSource,
} from './dream'
import { CREDENTIAL_PLACEHOLDER_PREFIX, CREDENTIAL_SLUG_PATTERN, extractWikiLinks } from './links'
import { findSecretMatches } from './transfer'

export type SecretReplacementMode = 'secret_only' | 'whole_block'
export type SecretFindingConfidence = 'exact' | 'approximate'

export interface SecretFieldSpan {
  field: string
  value: string
  secret: boolean
  start: number
  end: number
  line: number
}

export interface StructuredSecretFinding {
  label: string
  credentialKind: CredentialKind
  suggestedSlug: string
  suggestedFields: string[]
  primaryField: string
  location?: string
  lineStart: number
  lineEnd: number
  blockStart: number
  blockEnd: number
  anchorText?: string
  maskedSnippet: string
  fields: Record<string, string>
  secretSpans: SecretFieldSpan[]
  defaultReplacementMode: SecretReplacementMode
  source: DreamSecretWarningSource
  confidence: SecretFindingConfidence
}

export interface CharRange {
  start: number
  end: number
}

export interface LineInfo {
  line: number
  start: number
  end: number
  text: string
  h2: string | undefined
  heading: string | undefined
  inFence: boolean
}

export interface ParsedKvItem {
  rawKey: string
  field: string
  secret: boolean
  value: string
  start: number
  end: number
  line: number
  lineStart: number
  lineEnd: number
}

export const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
export const HEADING_RE = /^ {0,3}(#{2,3})[ \t]+(.+?)[ \t]*#*$/
export const DB_HINT_RE =
  /\b(?:db|pg|postgres|postgresql|mysql|mariadb|redis|mongo|mongodb|amqp)\b|数据库|主库|缓存/i
export const SSH_HINT_RE = /\b(?:ssh|bastion|openssh)\b|跳板机|私钥|公钥/i

export const FALLBACK_SLUG_BY_KIND: Readonly<Record<CredentialKind, string>> = {
  database: 'database-cred',
  ssh: 'ssh-cred',
  api: 'api-token',
  login: 'login-cred',
  secret: 'service-cred',
}

const TRAILING_PUNCT_CHARS = new Set('.,;:!?。，；！？）》」】])')

const DOC_SAMPLE_HOSTS = new Set(
  'host hostname db-host db_host your-host your_host example.com example.org example.net test.com'.split(
    ' ',
  ),
)
const DOC_SAMPLE_HOST_SUFFIXES = [
  '.example.com',
  '.example.org',
  '.example.net',
  '.example',
  '.test',
  '.invalid',
] as const

const PLACEHOLDER_SECRETS = new Set(
  (
    'pass password passwd pwd secret secretkey secret_key yourpassword your_password your-password ' +
    'mypassword my_password my-password changeme change_me change-me changeit example placeholder ' +
    'replace_me replace-me redacted masked hidden todo tbd fixme test testing demo dummy sample ' +
    'root admin user postgres postgresql mysql mariadb redis mongo mongodb amqp guest kioku ' +
    '1234 12345 123456 1234567 12345678 123456789 password123 pass123 pass1234 admin123 test123 ' +
    'test1234 null none nil n/a na empty blank unset unknown default same omit omitted encrypted ' +
    'stored managed true false yes no on off enabled disabled required optional auto manual env ' +
    'file stdin stdout prompt interactive local remote public private readonly read-only write ' +
    'strict loose basic bearer oauth jwt scrypt bcrypt argon2 sha256 md5 rsa ed25519'
  ).split(' '),
)
const PLACEHOLDER_SUBSTR_RE =
  /changeme|placeholder|your[_-](?:pass|key|token|secret)|replace[_-]me|redacted|example|xxxx/i
const ZH_NON_SECRET_VALUES = new Set(
  '无 未设置 未配置 暂无 同上 默认 占位 略 留空 不限 待填 待定 待补 见上 见下 已加密 已托管 已移除 已清除 见凭据库'.split(
    ' ',
  ),
)
const TABLE_HEADER_WORDS = new Set([
  ...'项 键 字段 名称 参数 值 内容 说明 备注'.split(' '),
  ...'key field name param item value note notes description'.split(' '),
])

const ZH_SLUG_HINTS: readonly [string, string][] = [
  ['生产', 'prod'],
  ['生產', 'prod'],
  ['预发', 'staging'],
  ['預發', 'staging'],
  ['测试', 'test'],
  ['測試', 'test'],
  ['开发', 'dev'],
  ['開發', 'dev'],
  ['数据库', 'db'],
  ['資料庫', 'db'],
  ['主库', 'pg-main'],
  ['主庫', 'pg-main'],
  ['缓存', 'redis'],
  ['快取', 'redis'],
  ['网关', 'gateway'],
  ['閘道', 'gateway'],
  ['后台', 'admin'],
  ['管理', 'admin'],
  ['支付', 'pay'],
  ['令牌', 'token'],
  ['權杖', 'token'],
  ['账号', 'account'],
  ['帳號', 'account'],
  ['密码', 'pass'],
  ['密碼', 'pass'],
  ['密钥', 'key'],
  ['金鑰', 'key'],
  ['接口', 'api'],
  ['介面', 'api'],
  ['服务', 'service'],
  ['服務', 'service'],
  ['个人', 'personal'],
  ['個人', 'personal'],
  ['工作', 'work'],
  ['跳板机', 'bastion'],
  ['跳板機', 'bastion'],
]

const NEGATIVE_KEY_EN_RE =
  /(?:^|[_\s-])(?:limit|count|usage|budget|length|min|max|path|file|dir|env|var|header|name|type|format|policy|expiry|expire|ttl|timeout|prefix|hash|algorithm|mode|rotation|interval|public_?key|pubkey|device_?key|primary_?key|foreign_?key|sort_?key|cache_?key|session_?key)(?:$|[_\s-])/i
const NEGATIVE_KEY_ZH_RE =
  /路径|文件|位置|长度|限制|用量|上限|名称|类型|格式|环境变量|变量名|公钥|前缀|哈希|策略|轮换/

const SECRET_KEY_EN_RULES: readonly [field: string, pattern: RegExp][] = [
  ['passphrase', /^(?:(?:ssh|key|private_?key|cert)_?)?passphrase$|^.*_passphrase$/i],
  [
    'api_secret',
    /^(?:api_?secret|secret_?key|app_?secret|client_?secret|consumer_?secret|signing_?secret|webhook_?secret|access_key_?secret|aws_secret_?access_?key|secret_?access_?key)$|^.*_(?:api_?secret|client_?secret|app_?secret|secret_?key|signing_?secret)$/i,
  ],
  ['recovery_codes', /^(?:(?:2fa_?)?(?:recovery|backup)_?codes?)$/i],
  [
    'password',
    /^(?:(?:db|pg|postgres|postgresql|mysql|mariadb|redis|mongo|mongodb|root|admin|sudo|login|user|ssh|auth|service)_?)?(?:password|passwd|pwd|pass)$|^pgpassword$|^.*_(?:password|passwd|pwd)$/i,
  ],
  [
    'token',
    /^(?:(?:api|access|bearer|auth|bot|service|refresh|private|personal_?access|x-api)_?(?:token|key)|apikey|token|pat)$|^.*_(?:api_?key|apikey|token|pat)$/i,
  ],
]

const SECRET_KEY_ZH_RULES: readonly [field: string, pattern: RegExp][] = [
  ['passphrase', /^(?:私钥|密钥|证书)(?:口令|密码)$/],
  ['api_secret', /^(?:签名|应用|客户端)密钥$/],
  ['recovery_codes', /^(?:恢复码|备用码|应急码)$/],
  ['password', /^(?:登录|管理|管理员|数据库|初始|连接|认证|root\s*|sudo\s*)?(?:密码|口令)$/i],
  ['token', /^(?:(?:访问|接口|服务|认证|授权)?令牌|(?:接口|访问|服务)?密钥)$/],
]

const PLAIN_KEY_EN_RULES: readonly [field: string, pattern: RegExp][] = [
  ['endpoint', /^(?:endpoint|base_?url|api_?url|api_?base|api_?endpoint|gateway(?:_?url)?)$/i],
  ['url', /^(?:url|login_?url|admin_?url|console_?url|panel_?url|web_?url|site|website)$/i],
  [
    'host',
    /^(?:(?:db|pg|postgres|mysql|redis|ssh|server)_?)?(?:host|hostname|ip|server)$|^pghost$/i,
  ],
  ['port', /^(?:(?:db|pg|mysql|redis|ssh)_?)?port$|^pgport$/i],
  ['database', /^(?:database|dbname|db_?name|db|pgdatabase|mysql_?database)$/i],
  [
    'username',
    /^(?:(?:db|pg|mysql|ssh|admin|login)_?)?(?:username|user|account|login|email)$|^pguser$/i,
  ],
  ['public_key', /^(?:ssh_?)?(?:public_?key|pubkey)$/i],
]

const PLAIN_KEY_ZH_RULES: readonly [field: string, pattern: RegExp][] = [
  ['endpoint', /^(?:接口|网关|服务)地址$/],
  ['url', /^(?:地址|网址|登录地址|管理地址|后台地址|访问地址|面板地址)$/],
  ['host', /^(?:主机|服务器|主机地址|服务器地址|内网地址|数据库主机)$/],
  ['port', /^(?:端口|端口号)$/],
  ['database', /^(?:数据库|数据库名|库名)$/],
  ['username', /^(?:账号|用户名|用户|邮箱|登录名|管理员账号)$/],
  ['public_key', /^公钥$/],
]

const API_SLUG_BY_LABEL: Readonly<Record<string, string>> = {
  'GitHub 令牌': 'github-token',
  'AWS 访问凭证': 'aws-access',
  'Slack 令牌': 'slack-token',
  'Anthropic 密钥': 'anthropic-api',
  'Kioku 访问密钥': 'kioku-access',
}

export function deriveCredentialSlug(label: string): string {
  const trimmed = label.trim()
  if (!trimmed) return ''
  const ascii = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+|[-._]+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 48)
  if (ascii && CREDENTIAL_SLUG_PATTERN.test(ascii)) return ascii
  const parts: string[] = []
  for (const [zh, en] of ZH_SLUG_HINTS) {
    if (trimmed.includes(zh) && !parts.includes(en)) {
      parts.push(en)
      if (parts.length >= 3) break
    }
  }
  const joined = parts.join('-').slice(0, 48)
  return joined && CREDENTIAL_SLUG_PATTERN.test(joined) ? joined : ''
}

export function formatCredentialPlaceholder(
  slug: string,
  field?: string | null,
  primaryField?: string | null,
): string {
  const cleanSlug = slug.trim().toLowerCase()
  const cleanField = field?.trim().toLowerCase() ?? ''
  const cleanPrimary = primaryField?.trim().toLowerCase() ?? ''
  if (!cleanField || (cleanPrimary && cleanField === cleanPrimary)) {
    return `${CREDENTIAL_PLACEHOLDER_PREFIX}${cleanSlug}}}`
  }
  return `${CREDENTIAL_PLACEHOLDER_PREFIX}${cleanSlug}#${cleanField}}}`
}

export function clipText(raw: string, max: number): string {
  if (raw.length <= max) return raw
  let out = ''
  for (const ch of raw) {
    if (out.length + ch.length > max) break
    out += ch
  }
  return out.trim()
}

export function maskSecretSnippet(raw: string): string {
  const clean = raw.trim()
  if (!clean) return ''
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? ''
  if (firstLine.startsWith('-----BEGIN ')) return clipText(firstLine, 36)
  const dbMatch = /^([a-z0-9+.-]+:\/\/)([^/\s:@]*):([^\s/?#]+)@([^\s/?#@]+)/i.exec(firstLine)
  if (dbMatch) {
    const user = dbMatch[2] ? `${dbMatch[2]}:` : ''
    return clipText(`${dbMatch[1]!}${user}***@${dbMatch[4]!}`, DREAM_SECRET_WARNING_SNIPPET_MAX)
  }
  if (firstLine.length <= 4) return '***'
  if (firstLine.length <= 8) return `${firstLine.slice(0, 2)}***`
  if (firstLine.length <= 15) return `${firstLine.slice(0, 3)}***`
  if (firstLine.length <= 23) return `${firstLine.slice(0, 4)}…${firstLine.slice(-2)}`
  return clipText(
    `${firstLine.slice(0, 6)}…${firstLine.slice(-4)}`,
    DREAM_SECRET_WARNING_SNIPPET_MAX,
  )
}

export function safeDecodeUriPart(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

export function trimTrailingPunctuation(raw: string): string {
  let end = raw.length
  while (end > 0 && TRAILING_PUNCT_CHARS.has(raw[end - 1]!)) end--
  return end === raw.length ? raw : raw.slice(0, end)
}

export function isDocSampleHost(rawHost: string): boolean {
  const host = rawHost
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
    .toLowerCase()
  return (
    !host ||
    DOC_SAMPLE_HOSTS.has(host) ||
    DOC_SAMPLE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  )
}

export function isPlaceholderSecretValue(raw: string, rawUser = '', field = 'password'): boolean {
  const decoded = safeDecodeUriPart(raw).trim()
  const lower = decoded.toLowerCase()
  if (decoded.length < 4 || decoded.includes('{{') || decoded.includes('}}')) return true
  if (/^(?:<.*>|\$\{.*\}|\$[A-Z_][A-Z0-9_]*|%[A-Z_][A-Z0-9_]*%|\[.*\])$/.test(decoded)) {
    return true
  }
  if (
    /\*{3}|••|···|…/.test(decoded) ||
    /^[*.xX_\-?•·#]+$/.test(decoded) ||
    /^(.)\1{3,}$/.test(decoded)
  ) {
    return true
  }
  if (
    PLACEHOLDER_SECRETS.has(lower) ||
    ZH_NON_SECRET_VALUES.has(decoded) ||
    PLACEHOLDER_SUBSTR_RE.test(lower) ||
    /^(?:见|详见|参考|参见|使用|通过|从|在|已)/.test(decoded)
  ) {
    return true
  }
  const cjkCount = (decoded.match(/[\u4e00-\u9fff]/g) ?? []).length
  if (cjkCount >= 3 || /[。，；！？、]/.test(decoded) || (cjkCount > 0 && /\s/.test(decoded))) {
    return true
  }
  if (/^(?:https?:\/\/|\/|~\/|\.\.?\/)/i.test(decoded)) return true
  if (/^[a-z]+$/.test(decoded) && decoded.length < 6) return true
  if ((field === 'token' || field === 'api_secret') && /\s/.test(decoded)) return true
  if (field === 'password' && /\s/.test(decoded)) {
    if (decoded.split(/\s+/).length >= 3 && /^[A-Za-z0-9\s.,'-]+$/.test(decoded)) return true
  }
  const userLower = safeDecodeUriPart(rawUser).trim().toLowerCase()
  return Boolean(userLower && userLower === lower && lower.length <= 12)
}

export function overlapsAny(start: number, end: number, ranges: readonly CharRange[]): boolean {
  return ranges.some((r) => start < r.end && end > r.start)
}

export function buildLineIndex(content: string): LineInfo[] {
  const lines: LineInfo[] = []
  let fence: string | null = null
  let currentH2: string | undefined
  let currentHeading: string | undefined
  let pos = 0
  let lineNo = 1
  while (pos <= content.length) {
    const nl = content.indexOf('\n', pos)
    const rawEnd = nl === -1 ? content.length : nl
    const end = rawEnd > pos && content[rawEnd - 1] === '\r' ? rawEnd - 1 : rawEnd
    const text = content.slice(pos, end)
    const [, marker, info = ''] = FENCE_RE.exec(text) ?? []
    let inFence = fence !== null
    if (fence !== null) {
      if (
        marker &&
        marker[0] === fence[0] &&
        marker.length >= fence.length &&
        /^[ \t]*$/.test(info)
      ) {
        fence = null
      }
    } else if (marker && !(marker[0] === '`' && info.includes('`'))) {
      fence = marker
      inFence = true
    } else {
      const heading = HEADING_RE.exec(text)
      if (heading) {
        const headingText = `${heading[1]!} ${heading[2]!.trim()}`
        if (heading[1] === '##') currentH2 = headingText
        currentHeading = headingText
      }
    }
    lines.push({
      line: lineNo,
      start: pos,
      end,
      text,
      h2: currentH2,
      heading: currentHeading,
      inFence,
    })
    if (nl === -1) break
    pos = nl + 1
    lineNo++
  }
  return lines
}

export function lineIndexAtOffset(lines: readonly LineInfo[], offset: number): number {
  let lo = 0
  let hi = lines.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const item = lines[mid]!
    const nextStart = mid + 1 < lines.length ? lines[mid + 1]!.start : item.end + 1
    if (offset < item.start) hi = mid - 1
    else if (offset >= nextStart) lo = mid + 1
    else return mid
  }
  return Math.max(0, Math.min(lines.length - 1, lo))
}

export function normalizeHeading(raw: string | undefined): string {
  return raw
    ? raw
        .replace(/^#+\s*/, '')
        .trim()
        .toLowerCase()
    : ''
}

export function sanitizeSafeText(raw: string | undefined, max: number): string | undefined {
  if (!raw) return undefined
  let out = raw.replace(/\s+/g, ' ').trim()
  const hits = findSecretMatches(out)
  for (let i = hits.length - 1; i >= 0; i--) {
    const hit = hits[i]!
    out = out.slice(0, hit.start) + maskSecretSnippet(hit.match) + out.slice(hit.end)
  }
  return clipText(out, max) || undefined
}

export function extractAnchorPrefix(
  lineText: string,
  matchOffsetInLine: number,
): string | undefined {
  const before = lineText
    .slice(0, Math.max(0, matchOffsetInLine))
    .replace(/^\s*(?:[-*+]|\d+\.|>|\|)\s*/, '')
    .replace(/^(?:export|set)\s+/i, '')
    .replace(/[*`]/g, '')
    .replace(/[:：=\s|]+$/, '')
    .trim()
  return sanitizeSafeText(before, DREAM_SECRET_WARNING_ANCHOR_MAX)
}

export function classifyKey(rawKey: string): { field: string; secret: boolean } | null {
  const cleaned = rawKey
    .replace(/^\s*(?:[-*+]|\d+\.|>)\s*/, '')
    .replace(/^(?:export|set)\s+/i, '')
    .replace(/^[*`_]+|[*`_]+$/g, '')
    .trim()
  if (!cleaned || cleaned.length > 48) return null
  for (const [field, pattern] of PLAIN_KEY_EN_RULES) {
    if (pattern.test(cleaned)) return { field, secret: false }
  }
  for (const [field, pattern] of PLAIN_KEY_ZH_RULES) {
    if (pattern.test(cleaned)) return { field, secret: false }
  }
  if (NEGATIVE_KEY_EN_RE.test(cleaned) || NEGATIVE_KEY_ZH_RE.test(cleaned)) {
    return null
  }
  for (const [field, pattern] of SECRET_KEY_EN_RULES) {
    if (pattern.test(cleaned)) return { field, secret: true }
  }
  for (const [field, pattern] of SECRET_KEY_ZH_RULES) {
    if (pattern.test(cleaned)) return { field, secret: true }
  }
  return null
}

export function extractValueSpan(
  rawSegment: string,
  segStartOffset: number,
  isSecret: boolean,
): { value: string; start: number; end: number } | null {
  let left = 0
  let right = rawSegment.length
  while (left < right && /\s/.test(rawSegment[left]!)) left++
  while (right > left && /\s/.test(rawSegment[right - 1]!)) right--
  if (left >= right) return null

  const first = rawSegment[left]!
  if (first === '`' || first === '"' || first === "'") {
    const close = rawSegment.indexOf(first, left + 1)
    if (close > left + 1) {
      const slice = rawSegment.slice(left + 1, close)
      const inner = slice.trim()
      if (!inner) return null
      const start = segStartOffset + left + 1 + Math.max(0, slice.indexOf(inner))
      return { value: inner, start, end: start + inner.length }
    }
  }

  let body = rawSegment.slice(left, right)
  const hashComment = body.search(/\s+#(?:\s|$)/)
  if (hashComment > 0) body = body.slice(0, hashComment)
  if (isSecret) {
    const noteIdx = body.search(/(?:\s*（[^）]*）|\s+\([^)]*\))$/)
    if (noteIdx > 0) body = body.slice(0, noteIdx)
  }
  body = body.replace(/[;；,，。]+$/, '').trimEnd()
  if (!body) return null
  const start = segStartOffset + left
  return { value: body, start, end: start + body.length }
}

function splitTableCells(
  lineText: string,
  lineStart: number,
): { text: string; start: number; end: number }[] | null {
  if (!lineText.trim().startsWith('|')) return null
  const cells: { text: string; start: number; end: number }[] = []
  let i = lineText.indexOf('|') + 1
  while (i < lineText.length) {
    const next = lineText.indexOf('|', i)
    if (next === -1) break
    const raw = lineText.slice(i, next)
    const trimmed = raw.trim()
    const start = lineStart + i + Math.max(0, raw.indexOf(trimmed))
    cells.push({ text: trimmed, start, end: start + trimmed.length })
    i = next + 1
  }
  return cells.length >= 2 ? cells : null
}

function isTableSeparatorRow(cells: readonly { text: string }[]): boolean {
  return cells.every((c) => /^:?-{2,}:?$/.test(c.text))
}

function pushKvItem(
  out: ParsedKvItem[],
  rawKey: string,
  classified: { field: string; secret: boolean },
  rawVal: string,
  valOffset: number,
  lineInfo: LineInfo,
): void {
  const span = extractValueSpan(rawVal, valOffset, classified.secret)
  if (!span) return
  if (classified.secret && isPlaceholderSecretValue(span.value, '', classified.field)) return
  out.push({
    rawKey: rawKey.replace(/^[*`_]+|[*`_]+$/g, '').trim(),
    field: classified.field,
    secret: classified.secret,
    value: span.value,
    start: span.start,
    end: span.end,
    line: lineInfo.line,
    lineStart: lineInfo.start,
    lineEnd: lineInfo.end,
  })
}

export function parseLineKvItems(
  lineInfo: LineInfo,
  tableHeaders: readonly string[] | null,
  nextLineInfo?: LineInfo,
): { items: ParsedKvItem[]; nextTableHeaders: readonly string[] | null } {
  const items: ParsedKvItem[] = []
  const cells = splitTableCells(lineInfo.text, lineInfo.start)
  if (cells) {
    if (isTableSeparatorRow(cells)) return { items, nextTableHeaders: tableHeaders }
    const nextCells = nextLineInfo ? splitTableCells(nextLineInfo.text, nextLineInfo.start) : null
    const headerLike =
      (nextCells !== null && isTableSeparatorRow(nextCells)) ||
      cells.every(
        (c) => TABLE_HEADER_WORDS.has(c.text.toLowerCase()) || classifyKey(c.text) !== null,
      )
    if (
      cells.length >= 3 &&
      headerLike &&
      !tableHeaders &&
      cells.some((c) => classifyKey(c.text) !== null)
    ) {
      return { items, nextTableHeaders: cells.map((c) => c.text) }
    }
    const firstClass = classifyKey(cells[0]!.text)
    if (firstClass && cells[1]?.text) {
      pushKvItem(items, cells[0]!.text, firstClass, cells[1].text, cells[1].start, lineInfo)
      return { items, nextTableHeaders: tableHeaders }
    }
    if (tableHeaders && tableHeaders.length >= 2) {
      for (let col = 0; col < Math.min(cells.length, tableHeaders.length); col++) {
        const cls = classifyKey(tableHeaders[col]!)
        const cell = cells[col]!
        if (cls && cell.text) {
          pushKvItem(items, tableHeaders[col]!, cls, cell.text, cell.start, lineInfo)
        }
      }
    }
    return { items, nextTableHeaders: tableHeaders }
  }

  // 支持单行多对键值（例如「用户名：admin，密码：P@ss!99」或「user: admin / password: P@ss!99」）
  const multiSplitRe = /\s*(?:[，,;；]|\s+\/\s+)\s*/g
  const parts: { text: string; offset: number }[] = []
  let cursor = 0
  let m: RegExpExecArray | null
  while ((m = multiSplitRe.exec(lineInfo.text)) !== null) {
    if (/^[^=:：\n]{1,32}[=:：]/.test(lineInfo.text.slice(m.index + m[0].length))) {
      parts.push({ text: lineInfo.text.slice(cursor, m.index), offset: lineInfo.start + cursor })
      cursor = m.index + m[0].length
    }
  }
  parts.push({ text: lineInfo.text.slice(cursor), offset: lineInfo.start + cursor })

  for (const part of parts) {
    const stripped = part.text.replace(/^\s*(?:[-*+]|\d+\.|>)\s*/, '')
    const lead = part.text.length - stripped.length
    const sep = /^([^=:：\n]{1,48}?)(?:\*{0,2})\s*([=:：])\s*(?:\*{1,2}\s*)?(.*)$/.exec(stripped)
    if (!sep) continue
    if (sep[2] === ':' && sep[3]!.startsWith('//')) continue
    const rawKey = sep[1]!.replace(/[*`]+$/g, '').trim()
    const cls = classifyKey(rawKey)
    if (!cls) continue
    const valOffset = part.offset + lead + sep[0].length - sep[3]!.length
    pushKvItem(items, rawKey, cls, sep[3]!, valOffset, lineInfo)
  }
  return { items, nextTableHeaders: null }
}

export function orderFieldsForKind(kind: CredentialKind, fields: Record<string, string>): string[] {
  const ordered = CREDENTIAL_TEMPLATES[kind].fields.map((f) => f.name).filter((n) => n in fields)
  for (const key of Object.keys(fields)) {
    if (!ordered.includes(key)) ordered.push(key)
  }
  return ordered
}

export function parseUrlParts(
  rawUrl: string,
): { host: string; port: string; pathname: string } | null {
  const m =
    /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?(\[[0-9a-fA-F:]+\]|[^/:?#]+)(?::(\d{1,5}))?(\/[^?#]*)?/i.exec(
      rawUrl.trim(),
    )
  if (!m) return null
  return {
    host: (m[1] ?? '').replace(/^\[|\]$/g, ''),
    port: m[2] ?? '',
    pathname: m[3] ?? '',
  }
}

export function hostLeadLabel(rawUrlOrHost: string | undefined, isUrl = false): string {
  if (!rawUrlOrHost) return ''
  const host = isUrl ? (parseUrlParts(rawUrlOrHost)?.host ?? '') : rawUrlOrHost
  if (!host || host === 'localhost' || /^\d+(?:\.\d+){3}$/.test(host)) return ''
  return deriveCredentialSlug(host.split('.')[0] ?? '')
}

export function suggestDatabaseSlug(
  scheme: string,
  database: string,
  host: string,
  heading?: string,
): string {
  const suffix = scheme.startsWith('redis')
    ? 'redis'
    : scheme.startsWith('mongo')
      ? 'mongo'
      : scheme.startsWith('amqp')
        ? 'amqp'
        : 'db'
  const cleanDb =
    database && !/^(?:0|1|2|db|default|postgres|mysql|admin)$/i.test(database)
      ? deriveCredentialSlug(database)
      : ''
  const base =
    cleanDb ||
    hostLeadLabel(host) ||
    (heading ? deriveCredentialSlug(normalizeHeading(heading)) : '')
  if (!base) return `database-${suffix}`
  return base.endsWith(`-${suffix}`) || base === suffix
    ? base.slice(0, 48)
    : `${base.slice(0, 40)}-${suffix}`
}

export function suggestApiSlug(label: string, endpoint?: string, heading?: string): string {
  if (API_SLUG_BY_LABEL[label]) return API_SLUG_BY_LABEL[label]!
  const ep = hostLeadLabel(endpoint, true)
  if (ep) return `${ep.slice(0, 40)}-api`
  const head = heading ? deriveCredentialSlug(normalizeHeading(heading)) : ''
  if (head) return `${head.slice(0, 40)}-api`
  if (label === 'OpenAI / 服务密钥') return 'openai-api'
  if (label === 'Bearer JWT 令牌') return 'service-jwt'
  return 'api-token'
}

export function suggestKvSlug(
  kind: CredentialKind,
  fields: Record<string, string>,
  rawKeys: readonly string[],
  heading?: string,
): string {
  if (kind === 'database') {
    return suggestDatabaseSlug('postgres', fields.database ?? '', fields.host ?? '', heading)
  }
  const base =
    hostLeadLabel(fields.url ?? fields.endpoint, true) ||
    hostLeadLabel(fields.host) ||
    (heading ? deriveCredentialSlug(normalizeHeading(heading)) : '') ||
    rawKeys.map(deriveCredentialSlug).find(Boolean) ||
    ''
  if (!base) return FALLBACK_SLUG_BY_KIND[kind]
  return kind === 'ssh' && !base.includes('ssh') ? `${base.slice(0, 42)}-ssh` : base.slice(0, 48)
}

const MARKDOWN_BULLET_PREFIX_RE = /^[ \t]*[-*+][ \t]+/

export function resolveDefaultReplacementMode(
  kind: CredentialKind,
  fields: Readonly<Record<string, string>>,
): SecretReplacementMode {
  return kind !== 'secret' && Object.keys(fields).length >= 2 ? 'whole_block' : 'secret_only'
}

export function trimLeadingBulletStart(
  firstLine: LineInfo,
  blockStart: number,
  blockEnd: number,
): number {
  if (blockStart !== firstLine.start || firstLine.inFence) return blockStart
  const bullet = MARKDOWN_BULLET_PREFIX_RE.exec(firstLine.text)
  if (!bullet) return blockStart
  const nextStart = blockStart + bullet[0].length
  return nextStart < blockEnd ? nextStart : blockStart
}

export function isSafeBlockLine(line: LineInfo, placeholderRanges: readonly CharRange[]): boolean {
  if (overlapsAny(line.start, line.end, placeholderRanges)) return false
  return extractWikiLinks(line.text).length === 0
}

export function expandContiguousLineRange(
  lines: readonly LineInfo[],
  coreStartIdx: number,
  coreEndIdx: number,
  matchedIndices: ReadonlySet<number>,
  expectedInFence: boolean,
  placeholderRanges: readonly CharRange[],
): { startIdx: number; endIdx: number } {
  let startIdx = coreStartIdx
  let endIdx = coreEndIdx

  for (let i = coreStartIdx - 1; i >= 0; i--) {
    const info = lines[i]!
    if (info.inFence !== expectedInFence) break
    if (matchedIndices.has(i) && isSafeBlockLine(info, placeholderRanges)) {
      startIdx = i
      continue
    }
    if (info.text.trim().length === 0) continue
    break
  }

  for (let i = coreEndIdx + 1; i < lines.length; i++) {
    const info = lines[i]!
    if (info.inFence !== expectedInFence) break
    if (matchedIndices.has(i) && isSafeBlockLine(info, placeholderRanges)) {
      endIdx = i
      continue
    }
    if (info.text.trim().length === 0) continue
    break
  }

  return { startIdx, endIdx }
}

export function findSoleEnclosingFence(
  lines: readonly LineInfo[],
  startIdx: number,
  endIdx: number,
  matchStart: number,
  matchEnd: number,
): { openIdx: number; closeIdx: number } | null {
  let openFence: { marker: string; openIdx: number } | null = null
  let enclosing: { openIdx: number; closeIdx: number } | null = null
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]!.text
    const [, marker, info = ''] = FENCE_RE.exec(text) ?? []
    if (openFence !== null) {
      if (
        marker &&
        marker[0] === openFence.marker[0] &&
        marker.length >= openFence.marker.length &&
        /^[ \t]*$/.test(info)
      ) {
        if (startIdx > openFence.openIdx && endIdx < i) {
          enclosing = { openIdx: openFence.openIdx, closeIdx: i }
          break
        }
        openFence = null
      }
    } else if (marker && !(marker[0] === '`' && info.includes('`'))) {
      openFence = { marker, openIdx: i }
    }
  }
  if (!enclosing) return null
  for (let i = enclosing.openIdx + 1; i < enclosing.closeIdx; i++) {
    if ((i < startIdx || i > endIdx) && lines[i]!.text.trim().length > 0) return null
  }
  const startLine = lines[startIdx]!
  const endLine = lines[endIdx]!
  const beforeOnStart = startLine.text.slice(0, Math.max(0, matchStart - startLine.start)).trim()
  const afterOnEnd = endLine.text.slice(Math.max(0, matchEnd - endLine.start)).trim()
  if (beforeOnStart.length > 0 || afterOnEnd.length > 0) return null
  return enclosing
}

export function scanAdjacentKv(
  lines: readonly LineInfo[],
  centerIdx: number,
  radius: number,
  placeholderRanges: readonly CharRange[],
  claimedRanges: readonly CharRange[],
): ParsedKvItem[] {
  const center = lines[centerIdx]!
  const collected: ParsedKvItem[] = []
  let headers: readonly string[] | null = null
  for (
    let i = Math.max(0, centerIdx - radius);
    i <= Math.min(lines.length - 1, centerIdx + radius);
    i++
  ) {
    const info = lines[i]!
    if ((center.heading ?? '') !== (info.heading ?? '')) continue
    const parsed = parseLineKvItems(info, headers, lines[i + 1])
    headers = parsed.nextTableHeaders
    for (const item of parsed.items) {
      if (
        !overlapsAny(item.start, item.end, placeholderRanges) &&
        !overlapsAny(item.start, item.end, claimedRanges)
      ) {
        collected.push(item)
      }
    }
  }
  return collected
}
