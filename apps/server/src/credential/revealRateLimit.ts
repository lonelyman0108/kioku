// MCP kioku_reveal_credential 按访问密钥进程内滑动窗口限频：每密钥 10 分钟最多 20 次

export const REVEAL_RATE_WINDOW_MS = 10 * 60 * 1000
export const REVEAL_RATE_MAX_CALLS = 20
const MAX_TRACKED_KEYS = 2_000

const hitsByKey = new Map<string, number[]>()

export type RevealRateLimitOutcome =
  { allowed: true; remaining: number } | { allowed: false; retryAfterSeconds: number }

export function checkAndConsumeRevealRateLimit(
  keyId: string,
  nowMs: number = Date.now(),
): RevealRateLimitOutcome {
  const cutoff = nowMs - REVEAL_RATE_WINDOW_MS
  const prev = hitsByKey.get(keyId) ?? []
  const recent = prev.filter((ts) => ts > cutoff)

  if (recent.length >= REVEAL_RATE_MAX_CALLS) {
    hitsByKey.set(keyId, recent)
    const oldest = recent[0]!
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((oldest + REVEAL_RATE_WINDOW_MS - nowMs) / 1000),
    )
    return { allowed: false, retryAfterSeconds }
  }

  recent.push(nowMs)
  hitsByKey.delete(keyId)
  hitsByKey.set(keyId, recent)

  if (hitsByKey.size > MAX_TRACKED_KEYS) {
    for (const [id, list] of hitsByKey) {
      if (!list.some((ts) => ts > cutoff)) hitsByKey.delete(id)
    }
    while (hitsByKey.size > MAX_TRACKED_KEYS) {
      const oldestKey = hitsByKey.keys().next().value
      if (oldestKey === undefined) break
      hitsByKey.delete(oldestKey)
    }
  }

  return { allowed: true, remaining: REVEAL_RATE_MAX_CALLS - recent.length }
}

export function resetRevealRateLimitForTest(): void {
  hitsByKey.clear()
}
