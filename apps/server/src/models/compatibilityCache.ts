import type { ReasoningEffort } from '@kioku/contracts'

const REASONING_CACHE_TTL_MS = 3_600_000
const REASONING_CACHE_MAX_SIZE = 128
const DEFAULT_FALLBACK_MAX_TOKENS = 32_768
const MIN_UPSTREAM_MAX_TOKENS_CAP = 256
const MAX_UPSTREAM_MAX_TOKENS_CAP = 131_072

export const STREAM_OPTIONS_EXPLICIT_RE = /stream_options|include_usage/i
export const STREAM_UNSUPPORTED_RE = /\bstream(?:ing)?\b|流式/i
export const TEMPERATURE_UNSUPPORTED_RE = /\btemperature\b/i
export const REASONING_EXPLICIT_RE =
  /reasoning[_ -]?effort|\bthinking\b|does not support .*reasoning/i
export const GENERIC_PARAM_UNSUPPORTED_RE =
  /unknown (?:field|parameter)|unrecognized request argument|unsupported (?:parameter|value|field)|extra inputs are not permitted/i
export const OTHER_PARAM_NAMED_RE =
  /\b(?:max_tokens|max_completion_tokens|response_format|messages|tools|tool_choice|top_p|presence_penalty|frequency_penalty|seed|stop|stream_options|include_usage)\b/i
const MAX_TOKENS_CONTEXT_RE =
  /\b(?:max_tokens|max_completion_tokens|max_output_tokens)\b|output\s+tokens?|completion\s+tokens?|最大输出|输出.*上限/i
export const MAX_TOKENS_REQUIRED_RE =
  /(?:\b(?:max_tokens|max_completion_tokens|max_output_tokens)\b[^.;\n]{0,40}(?:is\s+(?:a\s+)?)?(?:required|missing|must\s+be\s+(?:specified|provided|set)|cannot\s+be\s+(?:null|empty)|必填|不能为空)|(?:missing|require[ds]?|must\s+(?:specify|provide|set)|please\s+(?:specify|provide)|缺少|必须指定|需指定)[^.;\n]{0,40}\b(?:max_tokens|max_completion_tokens|max_output_tokens)\b)/i
export const MAX_COMPLETION_TOKENS_HINT_RE = /\bmax_completion_tokens\b/i
export const MAX_TOKENS_UNSUPPORTED_RE =
  /max_completion_tokens|unsupported\s+(?:parameter|field)[^.\n]*\bmax_tokens\b|\bmax_tokens\b[^.\n]*(?:is\s+)?not\s+supported|unknown\s+(?:field|parameter)[^.\n]*\bmax_tokens\b/i
const MAX_TOKENS_RANGE_RE = /range[^[\](){}.\n"]*[[(]\s*\d+\s*,\s*(\d{3,6})\s*[\])]/gi
const MAX_TOKENS_COMPARISON_RE =
  /(?:(?:must|should)\s+be\s*(?:<=|≤|at\s+most|less\s+than\s+or\s+equal\s+to)|<=|≤|cannot\s+exceed|exceeds?\s+(?:the\s+)?(?:model(?:'s)?\s+)?(?:maximum|limit)(?:\s+of)?|at\s+most|less\s+than\s+or\s+equal\s+to|不超过|不能超过|上限为?)\s*[:=]?\s*(\d{3,6})\b/gi
const MAX_TOKENS_GREATER_THAN_RE =
  /\b(?:max_tokens|max_completion_tokens|max_output_tokens)\b[^.\n"{}]{0,24}>\s*(\d{3,6})\b/gi
const MAX_TOKENS_MAXIMUM_RE =
  /(?:\bmaximum\b|\bmax(?:\s+allowed)?)\s*(?:allowed\s+)?(?:(?:output|completion)\s+tokens?|tokens?|value|limit)?\s*(?:(?:for\s+(?:this\s+model|max_tokens|max_completion_tokens|max_output_tokens)\s+)?(?:is|of)|:|=|\()\s*(\d{3,6})\b/gi
export const QUOTA_ERROR_RE =
  /insufficient_quota|exceeded your current quota|quota exceeded|billing|credit balance|余额不足|额度(?:不足|已用尽|耗尽)/i
export const CONTEXT_LENGTH_RE =
  /context_length_exceeded|maximum context length|too many tokens|prompt is too long|input.*too long|上下文.*超/i

export const TRANSIENT_PAYLOAD_ERROR_RE =
  /rate.?limit|too many requests|overloaded|gateway timeout|temporarily unavailable|try again|service unavailable|bad gateway/i
export const RETRYABLE_HTTP_STATUS = new Set([
  408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524,
])
const LEADING_THINK_BLOCK_RE = /^\s*(?:<think\b[^>]*>[\s\S]*?<\/think>\s*)+/i

export function isReasoningUnsupportedError(detail: string): boolean {
  if (REASONING_EXPLICIT_RE.test(detail)) return true
  return GENERIC_PARAM_UNSUPPORTED_RE.test(detail) && !OTHER_PARAM_NAMED_RE.test(detail)
}

// 若错误详情是 JSON 错误体，优先提取可读 message 文本，避免外层 code/status 数值干扰上限解析
export function extractErrorMessageText(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{')) return raw
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    const errField = parsed.error
    if (typeof errField === 'string' && errField.trim()) return errField.trim()
    if (errField && typeof errField === 'object' && !Array.isArray(errField)) {
      const msg = (errField as { message?: unknown }).message
      if (typeof msg === 'string' && msg.trim()) return msg.trim()
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim()
    if (typeof parsed.detail === 'string' && parsed.detail.trim()) return parsed.detail.trim()
  } catch {
    // 非合法 JSON 时回退原始文本匹配
  }
  return raw
}

export function extractUpstreamMaxTokensCap(detail: string, sentMaxTokens: number): number | null {
  const text = extractErrorMessageText(detail)
  if (!MAX_TOKENS_CONTEXT_RE.test(text) || CONTEXT_LENGTH_RE.test(text)) return null
  for (const pattern of [
    MAX_TOKENS_RANGE_RE,
    MAX_TOKENS_COMPARISON_RE,
    MAX_TOKENS_GREATER_THAN_RE,
    MAX_TOKENS_MAXIMUM_RE,
  ]) {
    const re = new RegExp(pattern.source, pattern.flags)
    let match: RegExpExecArray | null
    while ((match = re.exec(text)) !== null) {
      const parsed = Number(match[1])
      if (
        Number.isInteger(parsed) &&
        parsed >= MIN_UPSTREAM_MAX_TOKENS_CAP &&
        parsed <= MAX_UPSTREAM_MAX_TOKENS_CAP &&
        parsed < sentMaxTokens
      ) {
        return parsed
      }
    }
  }
  return null
}

// 进程内缓存上游参数兼容性探测结果，避免批处理逐条撞 400 或反复触发静默小上限截断
const reasoningUnsupportedCache = new Map<string, number>()
const maxCompletionTokensCache = new Map<string, number>()
const maxTokensRequiredCache = new Map<string, number>()
const upstreamMaxTokensCapCache = new Map<string, { cap: number; expiresAt: number }>()
const streamOptionsUnsupportedCache = new Map<string, number>()

function modelEndpointCacheKey(baseUrl: string, model: string): string {
  return `${baseUrl.replace(/\/+$/, '')}\0${model}`
}

function reasoningCacheKey(baseUrl: string, model: string, effort: ReasoningEffort): string {
  return `${modelEndpointCacheKey(baseUrl, model)}\0${effort}`
}

function isTimedFlagCached(cache: Map<string, number>, key: string): boolean {
  const expiresAt = cache.get(key)
  if (expiresAt === undefined) return false
  if (expiresAt <= Date.now()) {
    cache.delete(key)
    return false
  }
  return true
}

function markTimedFlagCached(cache: Map<string, number>, key: string): void {
  if (!cache.has(key) && cache.size >= REASONING_CACHE_MAX_SIZE) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, Date.now() + REASONING_CACHE_TTL_MS)
}

export function isReasoningCachedUnsupported(
  baseUrl: string,
  model: string,
  effort: ReasoningEffort,
): boolean {
  return isTimedFlagCached(reasoningUnsupportedCache, reasoningCacheKey(baseUrl, model, effort))
}

export function markReasoningUnsupported(
  baseUrl: string,
  model: string,
  effort: ReasoningEffort,
): void {
  markTimedFlagCached(reasoningUnsupportedCache, reasoningCacheKey(baseUrl, model, effort))
}

export function isMaxCompletionTokensCached(baseUrl: string, model: string): boolean {
  return isTimedFlagCached(maxCompletionTokensCache, modelEndpointCacheKey(baseUrl, model))
}

export function markUsesMaxCompletionTokens(baseUrl: string, model: string): void {
  markTimedFlagCached(maxCompletionTokensCache, modelEndpointCacheKey(baseUrl, model))
}

export function isMaxTokensRequiredCached(baseUrl: string, model: string): boolean {
  return isTimedFlagCached(maxTokensRequiredCache, modelEndpointCacheKey(baseUrl, model))
}

export function markMaxTokensRequired(baseUrl: string, model: string): void {
  markTimedFlagCached(maxTokensRequiredCache, modelEndpointCacheKey(baseUrl, model))
}

export function getCachedUpstreamMaxTokensCap(baseUrl: string, model: string): number | null {
  const key = modelEndpointCacheKey(baseUrl, model)
  const entry = upstreamMaxTokensCapCache.get(key)
  if (!entry) return null
  if (entry.expiresAt <= Date.now()) {
    upstreamMaxTokensCapCache.delete(key)
    return null
  }
  return entry.cap
}

export function markUpstreamMaxTokensCap(baseUrl: string, model: string, cap: number): void {
  const key = modelEndpointCacheKey(baseUrl, model)
  if (
    !upstreamMaxTokensCapCache.has(key) &&
    upstreamMaxTokensCapCache.size >= REASONING_CACHE_MAX_SIZE
  ) {
    const oldest = upstreamMaxTokensCapCache.keys().next().value
    if (oldest !== undefined) upstreamMaxTokensCapCache.delete(oldest)
  }
  upstreamMaxTokensCapCache.set(key, { cap, expiresAt: Date.now() + REASONING_CACHE_TTL_MS })
}

export function resolveFallbackMaxTokens(baseUrl: string, model: string): number {
  const cachedCap = getCachedUpstreamMaxTokensCap(baseUrl, model)
  return cachedCap !== null
    ? Math.min(cachedCap, DEFAULT_FALLBACK_MAX_TOKENS)
    : DEFAULT_FALLBACK_MAX_TOKENS
}

export function isStreamOptionsCachedUnsupported(baseUrl: string, model: string): boolean {
  return isTimedFlagCached(streamOptionsUnsupportedCache, modelEndpointCacheKey(baseUrl, model))
}

export function markStreamOptionsUnsupported(baseUrl: string, model: string): void {
  markTimedFlagCached(streamOptionsUnsupportedCache, modelEndpointCacheKey(baseUrl, model))
}

export function clearModelCompatibilityCaches(): void {
  reasoningUnsupportedCache.clear()
  maxCompletionTokensCache.clear()
  maxTokensRequiredCache.clear()
  upstreamMaxTokensCapCache.clear()
  streamOptionsUnsupportedCache.clear()
}

export function clearReasoningFallbackCache(): void {
  clearModelCompatibilityCaches()
}

// 剥离网关 thinking_to_content 拼在正文开头的 <think>...</think> 块，不改动 JSON 正文内部的字面文本
export function stripThinkTags(text: string): string {
  return text.replace(LEADING_THINK_BLOCK_RE, '').trim()
}
