// 进程内全局有界短 TTL LRU：记录近期经由 save / upsert / resolve / reveal 流通的机密明文，
// 在 turn.end 落库 turn_buffer 前做回洗，避免明文密码随对话文本进入持久化缓冲与摘要模型。
// 不按 apiKeyId 分桶，以兼容 MCP 与 hook 使用不同访问密钥的场景。

export const SCRUB_MIN_LENGTH = 8
export const SCRUB_PEM_LINE_MIN_LENGTH = 16
export const SCRUB_TOKEN_LINE_MIN_LENGTH = 24
export const SCRUB_URL_ENCODE_MAX_CHARS = 2_048
export const SCRUB_TTL_MS = 15 * 60 * 1000
export const SCRUB_MAX_ENTRIES = 2_000
export const SCRUB_MAX_TOTAL_BYTES = 16 * 1024 * 1024
export const SCRUB_MAX_LINES_PER_SECRET = 128
export const SCRUB_REPLACEMENT = '[REDACTED_CREDENTIAL]'

const PEM_BEGIN_RE = /-{3,}\s*BEGIN(?:\s+[A-Z0-9-]+)*\s*-{3,}/i
const PEM_END_RE = /-{3,}\s*END(?:\s+[A-Z0-9-]+)*\s*-{3,}/i
// PEM 块内明文头行（如 Proc-Type: 4,ENCRYPTED / Version: GnuPG）
const PEM_HEADER_META_RE = /^[A-Za-z][A-Za-z0-9-]*:\s*/
// 独立无键值结构的高熵密钥/令牌行（纯 Base64/Hex/Token 字符集，中间不含 =，避免误洗 .env / JSON / YAML 普通配置行）
const PURE_KEY_BODY_LINE_RE = /^[A-Za-z0-9+/_-]+={0,2}$/

function looksLikeHighEntropyTokenLine(line: string): boolean {
  if (line.length < SCRUB_TOKEN_LINE_MIN_LENGTH || !PURE_KEY_BODY_LINE_RE.test(line)) {
    return false
  }
  let classes = 0
  if (/[a-z]/.test(line)) classes += 1
  if (/[A-Z]/.test(line)) classes += 1
  if (/[0-9]/.test(line)) classes += 1
  return classes >= 2
}

const secretCache = new Map<string, number>()
let totalBytes = 0

function bytesOf(value: string): number {
  return value.length * 2
}

function deleteEntry(value: string): void {
  if (secretCache.delete(value)) {
    totalBytes = Math.max(0, totalBytes - bytesOf(value))
  }
}

function pruneExpired(nowMs: number): void {
  for (const [value, expiresAt] of secretCache) {
    if (expiresAt <= nowMs) {
      deleteEntry(value)
    }
  }
}

function rememberOne(candidate: string, expiresAt: number): boolean {
  if (candidate.length < SCRUB_MIN_LENGTH) return false
  const candidateBytes = bytesOf(candidate)
  if (candidateBytes > SCRUB_MAX_TOTAL_BYTES) return false
  deleteEntry(candidate)
  secretCache.set(candidate, expiresAt)
  totalBytes += candidateBytes
  return true
}

function rememberWithEncodings(candidate: string, expiresAt: number): boolean {
  let added = rememberOne(candidate, expiresAt)
  const jsonEscaped = JSON.stringify(candidate).slice(1, -1)
  if (jsonEscaped !== candidate) {
    added = rememberOne(jsonEscaped, expiresAt) || added
  }
  if (candidate.length <= SCRUB_URL_ENCODE_MAX_CHARS) {
    const urlEncoded = encodeURIComponent(candidate)
    if (urlEncoded !== candidate) {
      added = rememberOne(urlEncoded, expiresAt) || added
    }
  }
  return added
}

function registerSafeMultilineSublines(lfText: string, expiresAt: number): boolean {
  let added = false
  let inPemBlock = false
  let recordedLines = 0

  for (const part of lfText.split('\n')) {
    const line = part.trim()
    if (!line) continue
    if (PEM_BEGIN_RE.test(line)) {
      inPemBlock = true
      continue
    }
    if (PEM_END_RE.test(line)) {
      inPemBlock = false
      continue
    }
    if (inPemBlock) {
      if (PEM_HEADER_META_RE.test(line)) continue
      if (line.length < SCRUB_PEM_LINE_MIN_LENGTH) continue
      added = rememberWithEncodings(line, expiresAt) || added
      recordedLines += 1
    } else if (looksLikeHighEntropyTokenLine(line)) {
      // 非 PEM 块内只登记无键值结构的纯高熵密钥/令牌行，绝不登记 DATABASE_HOST=localhost 或 JSON 字段行
      added = rememberWithEncodings(line, expiresAt) || added
      recordedLines += 1
    }
    if (recordedLines >= SCRUB_MAX_LINES_PER_SECRET) break
  }
  return added
}

function expandSecretVariants(raw: string, expiresAt: number): boolean {
  const bases = new Set<string>()
  if (raw.length >= SCRUB_MIN_LENGTH) bases.add(raw)
  const trimmed = raw.trim()
  if (trimmed.length >= SCRUB_MIN_LENGTH) bases.add(trimmed)

  let added = false
  for (const base of bases) {
    added = rememberWithEncodings(base, expiresAt) || added

    if (base.includes('\r') || base.includes('\n')) {
      const lf = base.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      if (lf !== base) {
        added = rememberWithEncodings(lf, expiresAt) || added
      }
      const crlf = lf.replace(/\n/g, '\r\n')
      if (crlf !== base && crlf !== lf) {
        added = rememberWithEncodings(crlf, expiresAt) || added
      }
      added = registerSafeMultilineSublines(lf, expiresAt) || added
    }

    // JSON 服务账号等内嵌字面量 \n 的 PEM 私钥块：提取其中 PEM 主体行一并登记
    if (base.includes('\\n') && /-{3,}\s*BEGIN\b/i.test(base)) {
      const unescapedNewlines = base.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n')
      added = registerSafeMultilineSublines(unescapedNewlines, expiresAt) || added
    }
  }
  return added
}

function enforceCacheBudget(nowMs: number): void {
  if (secretCache.size <= SCRUB_MAX_ENTRIES && totalBytes <= SCRUB_MAX_TOTAL_BYTES) {
    return
  }
  pruneExpired(nowMs)
  while (secretCache.size > SCRUB_MAX_ENTRIES || totalBytes > SCRUB_MAX_TOTAL_BYTES) {
    const oldest = secretCache.keys().next().value
    if (oldest === undefined) break
    deleteEntry(oldest)
  }
}

export function recordScrubSecrets(
  values: Iterable<string | null | undefined>,
  nowMs: number = Date.now(),
): void {
  const expiresAt = nowMs + SCRUB_TTL_MS
  for (const raw of values) {
    if (typeof raw !== 'string') continue
    if (expandSecretVariants(raw, expiresAt)) {
      enforceCacheBudget(nowMs)
    }
  }
}

export function scrubTurnText(text: string, nowMs: number = Date.now()): string {
  if (!text || secretCache.size === 0) return text
  const active: string[] = []
  for (const [value, expiresAt] of secretCache) {
    if (expiresAt <= nowMs) {
      deleteEntry(value)
      continue
    }
    active.push(value)
  }
  if (!active.length) return text
  // 长串优先替换，避免短子串抢先破坏完整连接串或令牌的精确匹配
  active.sort((a, b) => b.length - a.length)
  let out = text
  for (const secret of active) {
    if (out.includes(secret)) {
      out = out.replaceAll(secret, SCRUB_REPLACEMENT)
    }
  }
  return out
}

export function resetSecretScrubberForTest(): void {
  secretCache.clear()
  totalBytes = 0
}

export function getSecretScrubberStatsForTest(): { entries: number; totalBytes: number } {
  return { entries: secretCache.size, totalBytes }
}
