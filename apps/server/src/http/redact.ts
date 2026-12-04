const MAX_ERROR_MESSAGE_CHARS = 500
const DEFAULT_AUDIT_PURPOSE_MAX_CHARS = 200
const MAX_SANITIZE_DEPTH = 4

// 仅提取协议后的 host（含非常规端口），剥离认证信息、路径与查询参数，避免网关 URL 中带密钥泄露
export function extractBaseUrlHost(baseUrl: string): string {
  const trimmed = baseUrl.trim()
  if (!trimmed) return ''
  try {
    return new URL(trimmed).host.slice(0, 255)
  } catch {
    const noScheme = trimmed.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '')
    const hostPort = (noScheme.split(/[/?#]/)[0] ?? '').replace(/^.*@/, '')
    return hostPort.slice(0, 255)
  }
}

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi
const BEARER_AUTH_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi
const URL_CREDENTIALS_RE = /\b([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^:\s/@"'<>]+):([^@\s/"'<>]+)@/g
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g
const PROVIDER_KEY_RE =
  /\b(?:sk-(?:(?:proj|ant|or-v1|live|test|svcacct)-[A-Za-z0-9_-]{12,}|(?=[A-Za-z0-9_-]*[0-9A-Z])[A-Za-z0-9_-]{12,}|[a-z0-9]{20,})|kioku_[A-Za-z0-9]{12}_[A-Za-z0-9]{16,}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,})\b/g // lint-comments: allow
const HEADER_SECRET_RE =
  /(?<![a-z0-9_])((?:x-api-key|api[_-]?key|authorization|(?:[a-z]+[_-])?token|client[_-]?secret|password|passwd|pwd|passphrase|secret|set-cookie|cookie|setup[_-]?code|device[_-]?code|user[_-]?code|master[_-]?key|kioku_session|kioku_device)["']?\s*[:=]\s*["']?)(?!Bearer\b|Basic\b|\[REDACTED)([^\s"',;}{&]{6,})/gi

const FORBIDDEN_LOG_KEY_RE =
  /^(?:values?|[a-z0-9_-]*password(?:[_-]?hash)?|passwd|pwd|passphrase|[a-z0-9_-]*token|(?:client[_-]?)?secret(?:[_-]?hash)?|(?:x[_-])?api[_-]?key|setup[_-]?code|device[_-]?(?:code|hash)|user[_-]?(?:code|hash)|(?:set[_-]?)?cookie|kioku[_-](?:session|device)|authorization|master[_-]?key|content|patch(?:es)?|prompt|query)$/i

export function redactSecrets(text: string): string {
  return text
    .replace(PEM_PRIVATE_KEY_RE, '[REDACTED_PRIVATE_KEY]')
    .replace(URL_CREDENTIALS_RE, '$1[REDACTED]:[REDACTED]@')
    .replace(BEARER_AUTH_RE, '$1 [REDACTED]')
    .replace(JWT_RE, '[REDACTED_JWT]')
    .replace(PROVIDER_KEY_RE, '[REDACTED_KEY]')
    .replace(HEADER_SECRET_RE, '$1[REDACTED]')
}

export function stripControlChars(text: string): string {
  let out = ''
  for (const ch of text) {
    const cp = ch.codePointAt(0)!
    if (
      cp <= 0x1f ||
      (cp >= 0x7f && cp <= 0x9f) ||
      (cp >= 0x202a && cp <= 0x202e) ||
      (cp >= 0x2066 && cp <= 0x2069)
    ) {
      out += ' '
    } else {
      out += ch
    }
  }
  return out
}

export function clipCodePoints(text: string, maxChars: number): string {
  const chars = [...text]
  if (chars.length <= maxChars) return text
  return `${chars.slice(0, Math.max(0, maxChars - 1)).join('')}…`
}

export function sanitizeErrorMessage(
  raw: string | null | undefined,
  maxChars = MAX_ERROR_MESSAGE_CHARS,
): string | null {
  if (!raw) return null
  const cleaned = redactSecrets(stripControlChars(raw)).replace(/\s+/g, ' ').trim()
  if (!cleaned) return null
  return clipCodePoints(cleaned, maxChars)
}

// 清洗自由文本用途说明：剥离控制与双向覆盖字符、脱敏潜在密钥，并按码点安全截断
export function sanitizeAuditPurpose(
  raw: string | null | undefined,
  maxChars = DEFAULT_AUDIT_PURPOSE_MAX_CHARS,
): string | null {
  if (typeof raw !== 'string') return null
  const normalized = stripControlChars(raw).replace(/\s+/g, ' ').trim()
  if (!normalized) return null
  const redacted = redactSecrets(normalized)
  return clipCodePoints(redacted, maxChars)
}

export function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') {
    return redactSecrets(stripControlChars(value))
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString()
  }
  if (value instanceof Error) {
    const code = (value as { code?: unknown }).code
    return {
      name: redactSecrets(stripControlChars(value.name || 'Error')),
      message: sanitizeErrorMessage(value.message) ?? '',
      ...(typeof code === 'string' ? { code: redactSecrets(stripControlChars(code)) } : {}),
    }
  }
  if (depth >= MAX_SANITIZE_DEPTH) return '[TRUNCATED]'
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeLogValue(item, depth + 1))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue
      if (FORBIDDEN_LOG_KEY_RE.test(k)) {
        out[k] = '[REDACTED]'
      } else {
        out[k] = sanitizeLogValue(v, depth + 1)
      }
    }
    return out
  }
  return String(value)
}
