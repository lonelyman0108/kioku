// 进程内全局有界短 TTL LRU：记录近期经由 save / upsert / resolve / reveal 流通的机密明文，
// 在 turn.end 落库 turn_buffer 前做精确回洗，避免明文密码随对话文本进入持久化缓冲与摘要模型。
// 不按 apiKeyId 分桶，以兼容 MCP 与 hook 使用不同访问密钥的场景。

export const SCRUB_MIN_LENGTH = 8
export const SCRUB_TTL_MS = 15 * 60 * 1000
export const SCRUB_MAX_ENTRIES = 500
export const SCRUB_REPLACEMENT = '[REDACTED_CREDENTIAL]'

const secretCache = new Map<string, number>()

function pruneExpired(nowMs: number): void {
  for (const [value, expiresAt] of secretCache) {
    if (expiresAt <= nowMs) {
      secretCache.delete(value)
    }
  }
}

function rememberOne(candidate: string, expiresAt: number): void {
  if (candidate.length < SCRUB_MIN_LENGTH) return
  secretCache.delete(candidate)
  secretCache.set(candidate, expiresAt)
}

export function recordScrubSecrets(
  values: Iterable<string | null | undefined>,
  nowMs: number = Date.now(),
): void {
  const expiresAt = nowMs + SCRUB_TTL_MS
  let added = false
  for (const raw of values) {
    if (typeof raw !== 'string') continue
    if (raw.length >= SCRUB_MIN_LENGTH) {
      rememberOne(raw, expiresAt)
      added = true
    }
    const trimmed = raw.trim()
    if (trimmed !== raw && trimmed.length >= SCRUB_MIN_LENGTH) {
      rememberOne(trimmed, expiresAt)
      added = true
    }
  }
  if (!added) return
  if (secretCache.size > SCRUB_MAX_ENTRIES) {
    pruneExpired(nowMs)
    while (secretCache.size > SCRUB_MAX_ENTRIES) {
      const oldest = secretCache.keys().next().value
      if (oldest === undefined) break
      secretCache.delete(oldest)
    }
  }
}

export function scrubTurnText(text: string, nowMs: number = Date.now()): string {
  if (!text || secretCache.size === 0) return text
  const active: string[] = []
  for (const [value, expiresAt] of secretCache) {
    if (expiresAt <= nowMs) {
      secretCache.delete(value)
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
}
