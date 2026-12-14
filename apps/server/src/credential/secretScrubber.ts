import { findSecretMatches } from '@kioku/contracts'

// 进程内全局有界短 TTL LRU：记录近期经由 save / upsert / resolve / reveal 流通的机密明文，
// 在自动捕获（turn_buffer / 会话摘要）与查询嵌入出站前做回洗，避免明文密码随对话或检索文本外发与落盘。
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
export const SECRET_PATTERN_REPLACEMENT = '[REDACTED_SECRET]'
export const QUERY_SCRUB_SCAN_MAX_CHARS = 32_768
const PEM_UNCLOSED_EXTEND_MAX_CHARS = 16_384

const PEM_META_HEADER_RE =
  /^(?:Proc-Type|DEK-Info|Version|Comment|MessageID|Hash):[^\r\n"\\]{1,120}/i
const PEM_BASE64_RUN_RE = /^[A-Za-z0-9+/=]+/
const PEM_BASE64_VALID_RE = /^[A-Za-z0-9+/]+={0,2}$/
const PEM_CONT_BLOCKED_NEXT_RE = /^[_:.-]/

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

function scrubWithLru(
  text: string,
  replacement: string,
  nowMs: number = Date.now(),
): { text: string; matched: boolean } {
  if (!text || secretCache.size === 0) return { text, matched: false }
  const active: string[] = []
  for (const [value, expiresAt] of secretCache) {
    if (expiresAt <= nowMs) {
      deleteEntry(value)
      continue
    }
    active.push(value)
  }
  if (!active.length) return { text, matched: false }
  // 长串优先替换，避免短子串抢先破坏完整连接串或令牌的精确匹配
  active.sort((a, b) => b.length - a.length)
  let out = text
  let matched = false
  for (const secret of active) {
    if (out.includes(secret)) {
      out = out.replaceAll(secret, replacement)
      matched = true
    }
  }
  return { text: out, matched }
}

function isUnclosedPemBodyChunk(token: string, hasBody: boolean): boolean {
  if (!PEM_BASE64_VALID_RE.test(token)) return false
  if (token.length >= SCRUB_PEM_LINE_MIN_LENGTH) return true
  if (!hasBody || token.length < 4) return false
  return (
    token.endsWith('=') ||
    (/[A-Z]/.test(token) && /[a-z0-9+/]/.test(token)) ||
    /[0-9+/]/.test(token)
  )
}

// 仅在缺失 END 尾标的截断 PEM 上延伸覆盖后续连续 PEM 头与 Base64 主体（含 JSON 字面 \n 换行）
function extendUnclosedPemEnd(text: string, headerEnd: number): number {
  const limit = Math.min(text.length, headerEnd + PEM_UNCLOSED_EXTEND_MAX_CHARS)
  let cursor = headerEnd
  let lastEnd = headerEnd
  let hasBody = false

  while (cursor < limit) {
    const sepStart = cursor
    let crossedNewline = false
    while (cursor < limit) {
      const ch = text[cursor]
      if (ch === '\n' || ch === '\r') {
        crossedNewline = true
        cursor += 1
      } else if (ch === ' ' || ch === '\t') {
        cursor += 1
      } else if (text.startsWith('\\r\\n', cursor)) {
        crossedNewline = true
        cursor += 4
      } else if (text.startsWith('\\n', cursor)) {
        crossedNewline = true
        cursor += 2
      } else {
        break
      }
    }
    if (cursor === sepStart || cursor >= limit) break

    const rest = text.slice(cursor, limit)
    if (!hasBody && crossedNewline) {
      const meta = PEM_META_HEADER_RE.exec(rest)
      if (meta) {
        cursor += meta[0].length
        lastEnd = cursor
        continue
      }
    }

    const run = PEM_BASE64_RUN_RE.exec(rest)
    if (!run) break
    const token = run[0]
    const nextChar = text[cursor + token.length]
    if (nextChar && PEM_CONT_BLOCKED_NEXT_RE.test(nextChar)) break
    if (!isUnclosedPemBodyChunk(token, hasBody)) break
    cursor += token.length
    lastEnd = cursor
    hasBody = true
  }
  return lastEnd
}

function replaceSecretPatternSpans(
  text: string,
  replacement: string,
): { text: string; matched: boolean } {
  const hits = findSecretMatches(text)
  if (!hits.length) return { text, matched: false }

  const spans: Array<{ start: number; end: number }> = []
  for (const hit of hits) {
    const end =
      hit.label === '私钥块' && !hit.match.includes('-----END ')
        ? extendUnclosedPemEnd(text, hit.end)
        : hit.end
    const prev = spans.at(-1)
    if (prev && hit.start <= prev.end) {
      if (end > prev.end) prev.end = end
    } else {
      spans.push({ start: hit.start, end })
    }
  }

  const chunks: string[] = []
  let cursor = 0
  for (const span of spans) {
    chunks.push(text.slice(cursor, span.start))
    chunks.push(replacement)
    cursor = span.end
  }
  chunks.push(text.slice(cursor))
  return { text: chunks.join(''), matched: true }
}

export function scrubTurnText(text: string, nowMs: number = Date.now()): string {
  return scrubWithLru(text, SCRUB_REPLACEMENT, nowMs).text
}

// 自动捕获链路双层脱敏：先按托管凭据短 TTL LRU 精确回洗，再对高置信密钥模式做确定性替换
export function scrubAutoCaptureText(text: string, nowMs: number = Date.now()): string {
  if (!text) return text
  const afterLru = scrubWithLru(text, SCRUB_REPLACEMENT, nowMs).text
  return replaceSecretPatternSpans(afterLru, SECRET_PATTERN_REPLACEMENT).text
}

// 查询嵌入出站前清洗：在有界扫描窗口内先剥离托管凭据与高置信密钥再截断，未命中时原样截断不改普通查询
export function prepareEmbeddingQuery(
  rawQuery: string,
  maxChars: number,
  nowMs: number = Date.now(),
): { query: string; redacted: boolean } {
  const trimmed = rawQuery.trim()
  if (!trimmed) return { query: '', redacted: false }
  const scanWindow = trimmed.slice(0, QUERY_SCRUB_SCAN_MAX_CHARS)
  const afterLru = scrubWithLru(scanWindow, ' ', nowMs)
  const afterPatterns = replaceSecretPatternSpans(afterLru.text, ' ')
  if (!afterLru.matched && !afterPatterns.matched) {
    return { query: trimmed.slice(0, maxChars), redacted: false }
  }
  const cleaned = afterPatterns.text
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxChars)
    .trim()
  return { query: cleaned, redacted: true }
}

export function resetSecretScrubberForTest(): void {
  secretCache.clear()
  totalBytes = 0
}

export function getSecretScrubberStatsForTest(): { entries: number; totalBytes: number } {
  return { entries: secretCache.size, totalBytes }
}
