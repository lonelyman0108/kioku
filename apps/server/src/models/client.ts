import type {
  ModelCallPurpose,
  ModelCallStatus,
  ModelCallSubStage,
  ModelCallTriggerSource,
  ModelErrorCategory as ContractModelErrorCategory,
  ModelKind,
  ModelRetryAttempt,
  ModelUsageStatus,
  ReasoningEffort,
  TaskReasoningEffort,
  TestModelResponse,
} from '@kioku/contracts'

import { EMBEDDING_DIMENSIONS } from '../db/schema'

export interface ModelCallContext {
  purpose: ModelCallPurpose
  subStage?: ModelCallSubStage | undefined
  triggerSource: ModelCallTriggerSource
  entryIds?: readonly string[] | undefined
  entryShortIds?: readonly string[] | undefined
  dreamRunId?: string | undefined
  jobId?: string | undefined
  apiKeyId?: string | undefined
}

export interface NormalizedModelUsage {
  usageStatus: ModelUsageStatus
  promptTokens: number | null
  completionTokens: number | null
  totalTokens: number | null
  cachedPromptTokens: number | null
  cacheWriteTokens: number | null
  reasoningTokens: number | null
}

export interface ModelCallTelemetryEvent {
  modelKind: ModelKind
  context?: ModelCallContext | undefined
  taskKind: ChatTaskKind | null
  baseUrl: string
  requestedModel: string
  responseModel: string | null
  upstreamRequestId: string | null
  reasoningEffort: ReasoningEffort | null
  reasoningFallback: boolean
  isStream: boolean
  status: ModelCallStatus
  httpStatus: number | null
  errorCategory: ModelErrorCategory | null
  errorMessage: string | null
  attemptCount: number
  retryAttempts: ModelRetryAttempt[] | null
  durationMs: number
  ttftMs: number | null
  finishReason: string | null
  usageStatus: ModelUsageStatus
  promptTokens: number | null
  completionTokens: number | null
  totalTokens: number | null
  cachedPromptTokens: number | null
  cacheWriteTokens: number | null
  reasoningTokens: number | null
  inputCount: number
  inputChars: number
  outputChars: number
  buildPreview?: (() => { input: string; output: string | null }) | undefined
}

export interface ModelConnection {
  baseUrl: string
  model: string
  apiKey: string | null
  reasoningEffort?: ReasoningEffort | undefined
  taskReasoningEffort?: TaskReasoningEffort | undefined
  onCallRecord?: ((event: ModelCallTelemetryEvent) => void) | undefined
}

export type ChatTaskKind = 'fast' | 'organize'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ChatResult {
  content: string
  promptTokens: number
  completionTokens: number
  finishReason?: string | null | undefined
}

export type ModelErrorCategory = ContractModelErrorCategory

export class ModelClientError extends Error {
  readonly category: ModelErrorCategory
  readonly status: number | null
  readonly retryAfterMs: number | null
  readonly retryable: boolean
  readonly rawDetail: string
  readonly outputChars?: number | undefined

  constructor(
    message: string,
    opts: {
      category: ModelErrorCategory
      status?: number | null | undefined
      retryAfterMs?: number | null | undefined
      retryable: boolean
      rawDetail?: string | undefined
      outputChars?: number | undefined
      cause?: unknown
    },
  ) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined)
    this.name = 'ModelClientError'
    this.category = opts.category
    this.status = opts.status ?? null
    this.retryAfterMs = opts.retryAfterMs ?? null
    this.retryable = opts.retryable
    this.rawDetail = opts.rawDetail ?? message
    if (opts.outputChars !== undefined) {
      this.outputChars = opts.outputChars
    }
  }
}

export interface RetryCallbackInfo {
  attempt: number
  delayMs: number
  error: ModelClientError
}

export interface EmbedTextsOptions {
  signal?: AbortSignal | undefined
  timeoutMs?: number | undefined
  maxRetries?: number | undefined
  retryBaseMs?: number | undefined
  retryMaxMs?: number | undefined
  onRetry?: ((info: RetryCallbackInfo) => void) | undefined
  callContext?: ModelCallContext | undefined
}

export interface ChatCompleteOptions {
  temperature?: number | undefined
  maxTokens?: number | undefined
  jsonMode?: boolean | undefined
  stream?: boolean | undefined
  signal?: AbortSignal | undefined
  timeoutMs?: number | undefined
  idleTimeoutMs?: number | undefined
  taskKind?: ChatTaskKind | undefined
  reasoningEffort?: ReasoningEffort | undefined
  allowReasoningFallback?: boolean | undefined
  maxRetries?: number | undefined
  retryBaseMs?: number | undefined
  retryMaxMs?: number | undefined
  onRetry?: ((info: RetryCallbackInfo) => void) | undefined
  callContext?: ModelCallContext | undefined
}

const DEFAULT_EMBED_TIMEOUT_MS = 30_000
const DEFAULT_CHAT_TIMEOUT_MS = 60_000
const DEFAULT_SSE_IDLE_TIMEOUT_MS = 45_000
const DEFAULT_RETRY_BASE_MS = 1_000
const DEFAULT_RETRY_MAX_MS = 30_000
const RETRY_AFTER_MAX_MS = 60_000
const REASONING_CACHE_TTL_MS = 3_600_000
const REASONING_CACHE_MAX_SIZE = 128
const DEFAULT_FALLBACK_MAX_TOKENS = 32_768
const SILENT_SMALL_DEFAULT_MAX_TOKENS = 4_096
const SILENT_SMALL_DEFAULT_MAX_OUTPUT_CHARS = 4_000
const MIN_UPSTREAM_MAX_TOKENS_CAP = 256
const MAX_UPSTREAM_MAX_TOKENS_CAP = 131_072

const STREAM_OPTIONS_EXPLICIT_RE = /stream_options|include_usage/i
const STREAM_UNSUPPORTED_RE = /\bstream(?:ing)?\b|流式/i
const TEMPERATURE_UNSUPPORTED_RE = /\btemperature\b/i
const REASONING_EXPLICIT_RE = /reasoning[_ -]?effort|\bthinking\b|does not support .*reasoning/i
const GENERIC_PARAM_UNSUPPORTED_RE =
  /unknown (?:field|parameter)|unrecognized request argument|unsupported (?:parameter|value|field)|extra inputs are not permitted/i
const OTHER_PARAM_NAMED_RE =
  /\b(?:max_tokens|max_completion_tokens|response_format|messages|tools|tool_choice|top_p|presence_penalty|frequency_penalty|seed|stop|stream_options|include_usage)\b/i
const MAX_TOKENS_CONTEXT_RE =
  /\b(?:max_tokens|max_completion_tokens|max_output_tokens)\b|output\s+tokens?|completion\s+tokens?|最大输出|输出.*上限/i
const MAX_TOKENS_REQUIRED_RE =
  /(?:\b(?:max_tokens|max_completion_tokens|max_output_tokens)\b[^.;\n]{0,40}(?:is\s+(?:a\s+)?)?(?:required|missing|must\s+be\s+(?:specified|provided|set)|cannot\s+be\s+(?:null|empty)|必填|不能为空)|(?:missing|require[ds]?|must\s+(?:specify|provide|set)|please\s+(?:specify|provide)|缺少|必须指定|需指定)[^.;\n]{0,40}\b(?:max_tokens|max_completion_tokens|max_output_tokens)\b)/i
const MAX_COMPLETION_TOKENS_HINT_RE = /\bmax_completion_tokens\b/i
const MAX_TOKENS_UNSUPPORTED_RE =
  /max_completion_tokens|unsupported\s+(?:parameter|field)[^.\n]*\bmax_tokens\b|\bmax_tokens\b[^.\n]*(?:is\s+)?not\s+supported|unknown\s+(?:field|parameter)[^.\n]*\bmax_tokens\b/i
const MAX_TOKENS_RANGE_RE = /range[^[\](){}.\n"]*[[(]\s*\d+\s*,\s*(\d{3,6})\s*[\])]/gi
const MAX_TOKENS_COMPARISON_RE =
  /(?:(?:must|should)\s+be\s*(?:<=|≤|at\s+most|less\s+than\s+or\s+equal\s+to)|<=|≤|cannot\s+exceed|exceeds?\s+(?:the\s+)?(?:model(?:'s)?\s+)?(?:maximum|limit)(?:\s+of)?|at\s+most|less\s+than\s+or\s+equal\s+to|不超过|不能超过|上限为?)\s*[:=]?\s*(\d{3,6})\b/gi
const MAX_TOKENS_GREATER_THAN_RE =
  /\b(?:max_tokens|max_completion_tokens|max_output_tokens)\b[^.\n"{}]{0,24}>\s*(\d{3,6})\b/gi
const MAX_TOKENS_MAXIMUM_RE =
  /(?:\bmaximum\b|\bmax(?:\s+allowed)?)\s*(?:allowed\s+)?(?:(?:output|completion)\s+tokens?|tokens?|value|limit)?\s*(?:(?:for\s+(?:this\s+model|max_tokens|max_completion_tokens|max_output_tokens)\s+)?(?:is|of)|:|=|\()\s*(\d{3,6})\b/gi
const QUOTA_ERROR_RE =
  /insufficient_quota|exceeded your current quota|quota exceeded|billing|credit balance|余额不足|额度(?:不足|已用尽|耗尽)/i
const CONTEXT_LENGTH_RE =
  /context_length_exceeded|maximum context length|too many tokens|prompt is too long|input.*too long|上下文.*超/i

function isReasoningUnsupportedError(detail: string): boolean {
  if (REASONING_EXPLICIT_RE.test(detail)) return true
  return GENERIC_PARAM_UNSUPPORTED_RE.test(detail) && !OTHER_PARAM_NAMED_RE.test(detail)
}

// 若错误详情是 JSON 错误体，优先提取可读 message 文本，避免外层 code/status 数值干扰上限解析
function extractErrorMessageText(raw: string): string {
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

function extractUpstreamMaxTokensCap(detail: string, sentMaxTokens: number): number | null {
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

const TRANSIENT_PAYLOAD_ERROR_RE =
  /rate.?limit|too many requests|overloaded|gateway timeout|temporarily unavailable|try again|service unavailable|bad gateway/i
const RETRYABLE_HTTP_STATUS = new Set([408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524])
const LEADING_THINK_BLOCK_RE = /^\s*(?:<think\b[^>]*>[\s\S]*?<\/think>\s*)+/i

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

function isReasoningCachedUnsupported(
  baseUrl: string,
  model: string,
  effort: ReasoningEffort,
): boolean {
  return isTimedFlagCached(reasoningUnsupportedCache, reasoningCacheKey(baseUrl, model, effort))
}

function markReasoningUnsupported(baseUrl: string, model: string, effort: ReasoningEffort): void {
  markTimedFlagCached(reasoningUnsupportedCache, reasoningCacheKey(baseUrl, model, effort))
}

function isMaxCompletionTokensCached(baseUrl: string, model: string): boolean {
  return isTimedFlagCached(maxCompletionTokensCache, modelEndpointCacheKey(baseUrl, model))
}

function markUsesMaxCompletionTokens(baseUrl: string, model: string): void {
  markTimedFlagCached(maxCompletionTokensCache, modelEndpointCacheKey(baseUrl, model))
}

function isMaxTokensRequiredCached(baseUrl: string, model: string): boolean {
  return isTimedFlagCached(maxTokensRequiredCache, modelEndpointCacheKey(baseUrl, model))
}

function markMaxTokensRequired(baseUrl: string, model: string): void {
  markTimedFlagCached(maxTokensRequiredCache, modelEndpointCacheKey(baseUrl, model))
}

function getCachedUpstreamMaxTokensCap(baseUrl: string, model: string): number | null {
  const key = modelEndpointCacheKey(baseUrl, model)
  const entry = upstreamMaxTokensCapCache.get(key)
  if (!entry) return null
  if (entry.expiresAt <= Date.now()) {
    upstreamMaxTokensCapCache.delete(key)
    return null
  }
  return entry.cap
}

function markUpstreamMaxTokensCap(baseUrl: string, model: string, cap: number): void {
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

function resolveFallbackMaxTokens(baseUrl: string, model: string): number {
  const cachedCap = getCachedUpstreamMaxTokensCap(baseUrl, model)
  return cachedCap !== null
    ? Math.min(cachedCap, DEFAULT_FALLBACK_MAX_TOKENS)
    : DEFAULT_FALLBACK_MAX_TOKENS
}

function isStreamOptionsCachedUnsupported(baseUrl: string, model: string): boolean {
  return isTimedFlagCached(streamOptionsUnsupportedCache, modelEndpointCacheKey(baseUrl, model))
}

function markStreamOptionsUnsupported(baseUrl: string, model: string): void {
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

export function resolveEffectiveReasoningEffort(
  conn: Pick<ModelConnection, 'reasoningEffort' | 'taskReasoningEffort'>,
  options: Pick<ChatCompleteOptions, 'reasoningEffort' | 'taskKind'>,
): ReasoningEffort {
  if (options.reasoningEffort !== undefined) return options.reasoningEffort
  if (options.taskKind && conn.taskReasoningEffort?.[options.taskKind] !== undefined) {
    return conn.taskReasoningEffort[options.taskKind]!
  }
  return conn.reasoningEffort ?? 'default'
}

function joinEndpoint(baseUrl: string, suffix: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '')
  return trimmed.endsWith(suffix) ? trimmed : `${trimmed}${suffix}`
}

function authHeaders(apiKey: string | null): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  return headers
}

function combineSignals(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null
  const trimmed = headerValue.trim()
  if (!trimmed) return null
  const seconds = Number(trimmed)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(RETRY_AFTER_MAX_MS, Math.round(seconds * 1000))
  }
  const ts = Date.parse(trimmed)
  if (!Number.isNaN(ts)) {
    const delta = ts - Date.now()
    if (delta > 0) return Math.min(RETRY_AFTER_MAX_MS, delta)
  }
  return null
}

function classifyFetchError(err: unknown, callerSignal: AbortSignal | undefined): ModelClientError {
  if (err instanceof ModelClientError) return err
  if (callerSignal?.aborted) {
    return new ModelClientError('请求已取消', {
      category: 'cancelled',
      retryable: false,
      cause: err,
    })
  }
  if (err instanceof Error) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      return new ModelClientError('请求超时', {
        category: 'timeout',
        retryable: true,
        cause: err,
      })
    }
    const cause = err.cause as { code?: unknown; message?: unknown } | undefined
    if (typeof cause?.code === 'string') {
      return new ModelClientError(`无法连接模型服务（${cause.code}）`, {
        category: 'network',
        retryable: true,
        rawDetail: cause.code,
        cause: err,
      })
    }
    return new ModelClientError(err.message, {
      category: 'network',
      retryable: true,
      rawDetail: err.message,
      cause: err,
    })
  }
  return new ModelClientError(String(err), {
    category: 'network',
    retryable: true,
    rawDetail: String(err),
  })
}

async function readErrorDetail(res: Response): Promise<{ detail: string; rawBody: string }> {
  try {
    const rawBody = (await res.text()).slice(0, 1000).trim()
    const detail = rawBody ? `HTTP ${res.status}: ${rawBody.slice(0, 300)}` : `HTTP ${res.status}`
    return { detail, rawBody }
  } catch {
    return { detail: `HTTP ${res.status}`, rawBody: '' }
  }
}

function classifyHttpError(
  prefix: string,
  res: Response,
  detail: string,
  rawBody: string,
): ModelClientError {
  const status = res.status
  const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'))
  const message = `${prefix}：${detail}`

  if (status === 401 || status === 403) {
    return new ModelClientError(message, {
      category: 'auth',
      status,
      retryable: false,
      rawDetail: rawBody || detail,
    })
  }
  if (status === 402 || ((status === 400 || status === 422) && QUOTA_ERROR_RE.test(rawBody))) {
    return new ModelClientError(message, {
      category: 'quota',
      status,
      retryable: false,
      rawDetail: rawBody || detail,
    })
  }
  if (status === 404) {
    return new ModelClientError(message, {
      category: 'not_found',
      status,
      retryable: false,
      rawDetail: rawBody || detail,
    })
  }
  if (status === 413 || ((status === 400 || status === 422) && CONTEXT_LENGTH_RE.test(rawBody))) {
    return new ModelClientError(message, {
      category: 'context_length',
      status,
      retryable: false,
      rawDetail: rawBody || detail,
    })
  }
  if (status === 429) {
    if (QUOTA_ERROR_RE.test(rawBody)) {
      return new ModelClientError(message, {
        category: 'quota',
        status,
        retryable: false,
        rawDetail: rawBody || detail,
      })
    }
    return new ModelClientError(message, {
      category: 'rate_limit',
      status,
      retryAfterMs,
      retryable: true,
      rawDetail: rawBody || detail,
    })
  }
  if (status === 408) {
    return new ModelClientError(message, {
      category: 'timeout',
      status,
      retryable: true,
      rawDetail: rawBody || detail,
    })
  }
  if (RETRYABLE_HTTP_STATUS.has(status)) {
    return new ModelClientError(message, {
      category: 'server',
      status,
      retryAfterMs,
      retryable: true,
      rawDetail: rawBody || detail,
    })
  }
  if (status === 400 || status === 422) {
    return new ModelClientError(message, {
      category: 'bad_request',
      status,
      retryable: false,
      rawDetail: rawBody || detail,
    })
  }
  return new ModelClientError(message, {
    category: 'unknown',
    status,
    retryable: false,
    rawDetail: rawBody || detail,
  })
}

function classifyPayloadError(prefix: string, errMsg: string): ModelClientError {
  const message = `${prefix}：${errMsg}`
  if (QUOTA_ERROR_RE.test(errMsg)) {
    return new ModelClientError(message, {
      category: 'quota',
      status: 200,
      retryable: false,
      rawDetail: errMsg,
    })
  }
  if (CONTEXT_LENGTH_RE.test(errMsg)) {
    return new ModelClientError(message, {
      category: 'context_length',
      status: 200,
      retryable: false,
      rawDetail: errMsg,
    })
  }
  if (TRANSIENT_PAYLOAD_ERROR_RE.test(errMsg)) {
    return new ModelClientError(message, {
      category: /rate.?limit|too many requests/i.test(errMsg) ? 'rate_limit' : 'server',
      status: 200,
      retryable: true,
      rawDetail: errMsg,
    })
  }
  return new ModelClientError(message, {
    category: 'unknown',
    status: 200,
    retryable: false,
    rawDetail: errMsg,
  })
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal?.aborted) {
      return Promise.reject(
        new ModelClientError('请求已取消', { category: 'cancelled', retryable: false }),
      )
    }
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ModelClientError('请求已取消', { category: 'cancelled', retryable: false }))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new ModelClientError('请求已取消', { category: 'cancelled', retryable: false }))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function computeRetryDelayMs(
  err: ModelClientError,
  attempt: number,
  retryBaseMs: number,
  retryMaxMs: number,
): number {
  if (err.retryAfterMs !== null) {
    const minWait = Math.min(1_000, retryBaseMs)
    return Math.min(RETRY_AFTER_MAX_MS, Math.max(minWait, err.retryAfterMs))
  }
  const cap = Math.min(retryMaxMs, retryBaseMs * 2 ** (attempt - 1))
  // Full Jitter：在 [0, cap] 内均匀抖动，至少保留极短间隔防同步热重试
  return Math.max(Math.min(cap, 10), Math.floor(Math.random() * (cap + 1)))
}

async function withRetries<T>(
  run: () => Promise<T>,
  options: {
    maxRetries?: number | undefined
    retryBaseMs?: number | undefined
    retryMaxMs?: number | undefined
    signal?: AbortSignal | undefined
    onRetry?: ((info: RetryCallbackInfo) => void) | undefined
    onBeforeRetry?: ((info: RetryCallbackInfo) => void) | undefined
  },
): Promise<T> {
  const maxRetries = Math.max(0, options.maxRetries ?? 0)
  const retryBaseMs = Math.max(1, options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS)
  const retryMaxMs = Math.max(retryBaseMs, options.retryMaxMs ?? DEFAULT_RETRY_MAX_MS)

  let attempt = 0
  for (;;) {
    try {
      return await run()
    } catch (err) {
      const classified = classifyFetchError(err, options.signal)
      if (!classified.retryable || attempt >= maxRetries || options.signal?.aborted) {
        throw classified
      }
      attempt++
      const delayMs = computeRetryDelayMs(classified, attempt, retryBaseMs, retryMaxMs)
      options.onBeforeRetry?.({ attempt, delayMs, error: classified })
      options.onRetry?.({ attempt, delayMs, error: classified })
      await abortableSleep(delayMs, options.signal)
    }
  }
}

const EMPTY_USAGE: NormalizedModelUsage = {
  usageStatus: 'missing',
  promptTokens: null,
  completionTokens: null,
  totalTokens: null,
  cachedPromptTokens: null,
  cacheWriteTokens: null,
  reasoningTokens: null,
}

function nonNegInt(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return null
  return Math.round(raw)
}

function asObject(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null
}

function nonEmptyString(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null
}

function extractRequestIdFromResponse(res: Response): string | null {
  return (
    nonEmptyString(res.headers.get('x-request-id')) ??
    nonEmptyString(res.headers.get('request-id')) ??
    nonEmptyString(res.headers.get('openai-request-id'))
  )
}

function finalizeNormalizedUsage(
  fields: Omit<NormalizedModelUsage, 'usageStatus'>,
  modelKind: ModelKind,
): NormalizedModelUsage {
  const promptTokens = fields.promptTokens
  const completionTokens = modelKind === 'embedding' ? null : fields.completionTokens
  const cachedPromptTokens = fields.cachedPromptTokens
  const cacheWriteTokens = fields.cacheWriteTokens
  const reasoningTokens = modelKind === 'embedding' ? null : fields.reasoningTokens
  let totalTokens = fields.totalTokens

  if (modelKind === 'embedding') {
    if (totalTokens === null && promptTokens !== null) totalTokens = promptTokens
    const usageStatus: ModelUsageStatus =
      promptTokens !== null || totalTokens !== null ? 'reported' : 'missing'
    return {
      usageStatus,
      promptTokens,
      completionTokens: null,
      totalTokens,
      cachedPromptTokens,
      cacheWriteTokens,
      reasoningTokens: null,
    }
  }

  if (totalTokens === null && promptTokens !== null && completionTokens !== null) {
    totalTokens = promptTokens + completionTokens
  }
  const hasAny =
    promptTokens !== null ||
    completionTokens !== null ||
    totalTokens !== null ||
    cachedPromptTokens !== null ||
    cacheWriteTokens !== null ||
    reasoningTokens !== null
  const usageStatus: ModelUsageStatus =
    promptTokens !== null && completionTokens !== null ? 'reported' : hasAny ? 'partial' : 'missing'
  return {
    usageStatus,
    promptTokens,
    completionTokens,
    totalTokens,
    cachedPromptTokens,
    cacheWriteTokens,
    reasoningTokens,
  }
}

// 归一化 OpenAI / DeepSeek / Anthropic 兼容格式的上游 usage，未知字段保持 null 不伪造 0
export function normalizeUsage(raw: unknown, modelKind: ModelKind): NormalizedModelUsage {
  const rec = asObject(raw)
  if (!rec) return { ...EMPTY_USAGE }
  const promptDetails = asObject(rec.prompt_tokens_details)
  const completionDetails = asObject(rec.completion_tokens_details)
  const outputDetails = asObject(rec.output_tokens_details)

  const rawPromptTokens = nonNegInt(rec.prompt_tokens)
  const rawInputTokens = nonNegInt(rec.input_tokens)
  const anthropicCacheRead = nonNegInt(rec.cache_read_input_tokens)
  const anthropicCacheWrite = nonNegInt(rec.cache_creation_input_tokens)
  const completionTokens =
    modelKind === 'embedding'
      ? null
      : (nonNegInt(rec.completion_tokens) ?? nonNegInt(rec.output_tokens))
  const totalTokens = nonNegInt(rec.total_tokens)
  const cachedPromptTokens =
    nonNegInt(promptDetails?.cached_tokens) ??
    nonNegInt(rec.prompt_cache_hit_tokens) ??
    anthropicCacheRead
  const cacheWriteTokens = anthropicCacheWrite ?? nonNegInt(promptDetails?.cache_creation_tokens)
  // Anthropic 协议中 input_tokens 仅含非缓存输入，不含 cache_read / cache_creation；统一折算为总输入 token 保证命中率与计费口径一致
  const promptTokens =
    rawPromptTokens !== null
      ? rawPromptTokens
      : rawInputTokens !== null
        ? anthropicCacheRead !== null || anthropicCacheWrite !== null
          ? rawInputTokens + (anthropicCacheRead ?? 0) + (anthropicCacheWrite ?? 0)
          : rawInputTokens
        : null
  const reasoningTokens =
    modelKind === 'embedding'
      ? null
      : (nonNegInt(completionDetails?.reasoning_tokens) ??
        nonNegInt(outputDetails?.reasoning_tokens) ??
        nonNegInt(rec.reasoning_tokens))

  return finalizeNormalizedUsage(
    {
      promptTokens,
      completionTokens,
      totalTokens,
      cachedPromptTokens,
      cacheWriteTokens,
      reasoningTokens,
    },
    modelKind,
  )
}

function mergeStreamUsage(
  prev: NormalizedModelUsage,
  next: NormalizedModelUsage,
): NormalizedModelUsage {
  const promptTokens = next.promptTokens ?? prev.promptTokens
  const completionTokens = next.completionTokens ?? prev.completionTokens
  const cachedPromptTokens = next.cachedPromptTokens ?? prev.cachedPromptTokens
  const cacheWriteTokens = next.cacheWriteTokens ?? prev.cacheWriteTokens
  const reasoningTokens = next.reasoningTokens ?? prev.reasoningTokens
  const totalTokens = next.totalTokens ?? prev.totalTokens
  return finalizeNormalizedUsage(
    {
      promptTokens,
      completionTokens,
      totalTokens,
      cachedPromptTokens,
      cacheWriteTokens,
      reasoningTokens,
    },
    'chat_llm',
  )
}

function addNullableInt(acc: number | null, delta: number | null): number | null {
  if (delta === null) return acc
  return (acc ?? 0) + delta
}

class UsageAccumulator {
  private billedAttempts = 0
  private fullReportedAttempts = 0
  private anyUsageReported = false
  private promptTokens: number | null = null
  private completionTokens: number | null = null
  private totalTokens: number | null = null
  private cachedPromptTokens: number | null = null
  private cacheWriteTokens: number | null = null
  private reasoningTokens: number | null = null

  constructor(private readonly modelKind: ModelKind) {}

  addAttempt(usage: NormalizedModelUsage, billed: boolean): void {
    const hasUsage = usage.usageStatus !== 'missing'
    if (billed || hasUsage) {
      this.billedAttempts++
    }
    if (usage.usageStatus === 'reported') {
      this.fullReportedAttempts++
    }
    if (!hasUsage) return
    this.anyUsageReported = true
    this.promptTokens = addNullableInt(this.promptTokens, usage.promptTokens)
    this.completionTokens = addNullableInt(this.completionTokens, usage.completionTokens)
    this.totalTokens = addNullableInt(this.totalTokens, usage.totalTokens)
    this.cachedPromptTokens = addNullableInt(this.cachedPromptTokens, usage.cachedPromptTokens)
    this.cacheWriteTokens = addNullableInt(this.cacheWriteTokens, usage.cacheWriteTokens)
    this.reasoningTokens = addNullableInt(this.reasoningTokens, usage.reasoningTokens)
  }

  snapshot(): NormalizedModelUsage {
    if (!this.anyUsageReported) return { ...EMPTY_USAGE }
    let totalTokens = this.totalTokens
    if (
      totalTokens === null &&
      this.modelKind === 'chat_llm' &&
      this.promptTokens !== null &&
      this.completionTokens !== null
    ) {
      totalTokens = this.promptTokens + this.completionTokens
    } else if (
      totalTokens === null &&
      this.modelKind === 'embedding' &&
      this.promptTokens !== null
    ) {
      totalTokens = this.promptTokens
    }
    const usageStatus: ModelUsageStatus =
      this.billedAttempts > 0 && this.fullReportedAttempts === this.billedAttempts
        ? 'reported'
        : 'partial'
    return {
      usageStatus,
      promptTokens: this.promptTokens,
      completionTokens: this.modelKind === 'embedding' ? null : this.completionTokens,
      totalTokens,
      cachedPromptTokens: this.cachedPromptTokens,
      cacheWriteTokens: this.cacheWriteTokens,
      reasoningTokens: this.modelKind === 'embedding' ? null : this.reasoningTokens,
    }
  }
}

function emitCallTelemetry(conn: ModelConnection, event: ModelCallTelemetryEvent): void {
  if (!conn.onCallRecord) return
  try {
    conn.onCallRecord(event)
  } catch {
    // 遥测上报异常绝不阻断外部模型主流程
  }
}

function buildEmbedPreview(texts: readonly string[]): { input: string; output: string | null } {
  const sample = texts
    .slice(0, 8)
    .map((t, idx) => (texts.length > 1 ? `[#${idx + 1}] ${t}` : t))
    .join('\n---\n')
    .slice(0, 3_500)
  return { input: sample, output: null }
}

function buildChatPreview(
  messages: readonly ChatMessage[],
  outputContent: string | null,
): { input: string; output: string | null } {
  const input = messages
    .map((m) => `[${m.role}] ${m.content}`)
    .join('\n\n')
    .slice(0, 3_500)
  return {
    input,
    output: outputContent ? outputContent.slice(0, 2_500) : null,
  }
}

// 调用 OpenAI 兼容 /embeddings 接口，校验返回向量数量与维度（1024 维）
export async function embedTexts(
  conn: ModelConnection,
  texts: readonly string[],
  options: EmbedTextsOptions = {},
): Promise<number[][]> {
  if (!texts.length) return []
  const url = joinEndpoint(conn.baseUrl, '/embeddings')
  const timeoutMs = options.timeoutMs ?? DEFAULT_EMBED_TIMEOUT_MS
  const callStartedAt = Date.now()
  const inputChars = texts.reduce((sum, text) => sum + text.length, 0)
  const usageAcc = new UsageAccumulator('embedding')
  const retryAttempts: ModelRetryAttempt[] = []
  let attemptCount = 0
  let lastAttemptStart = callStartedAt
  let lastHttpStatus: number | null = null
  let lastResponseModel: string | null = null
  let lastRequestId: string | null = null
  let lastAttemptUsage: NormalizedModelUsage = { ...EMPTY_USAGE }

  const recordOutcome = (err: ModelClientError | null): void => {
    const usage = usageAcc.snapshot()
    const status: ModelCallStatus =
      err === null
        ? 'ok'
        : err.category === 'cancelled' || options.signal?.aborted
          ? 'cancelled'
          : 'error'
    emitCallTelemetry(conn, {
      modelKind: 'embedding',
      context: options.callContext,
      taskKind: null,
      baseUrl: conn.baseUrl,
      requestedModel: conn.model,
      responseModel: lastResponseModel,
      upstreamRequestId: lastRequestId,
      reasoningEffort: null,
      reasoningFallback: false,
      isStream: false,
      status,
      httpStatus: err?.status ?? lastHttpStatus,
      errorCategory: err?.category ?? null,
      errorMessage: err ? err.rawDetail || err.message : null,
      attemptCount: Math.max(1, attemptCount),
      retryAttempts: attemptCount > 1 && retryAttempts.length ? retryAttempts : null,
      durationMs: Math.max(0, Date.now() - callStartedAt),
      ttftMs: null,
      finishReason: null,
      ...usage,
      inputCount: texts.length,
      inputChars,
      outputChars: 0,
      buildPreview: () => buildEmbedPreview(texts),
    })
  }

  try {
    const vectors = await withRetries(
      async () => {
        attemptCount++
        lastAttemptStart = Date.now()
        lastHttpStatus = null
        lastAttemptUsage = { ...EMPTY_USAGE }
        const signal = combineSignals(options.signal, timeoutMs)

        let res: Response
        try {
          res = await fetch(url, {
            method: 'POST',
            headers: authHeaders(conn.apiKey),
            body: JSON.stringify({
              model: conn.model,
              input: texts,
              dimensions: EMBEDDING_DIMENSIONS,
            }),
            signal,
          })
        } catch (err) {
          throw classifyFetchError(err, options.signal)
        }

        lastHttpStatus = res.status
        const headerRequestId = extractRequestIdFromResponse(res)
        if (headerRequestId) lastRequestId = headerRequestId

        if (!res.ok) {
          const { detail, rawBody } = await readErrorDetail(res)
          throw classifyHttpError('嵌入接口失败', res, detail, rawBody)
        }

        let payload: {
          id?: unknown
          model?: unknown
          usage?: unknown
          data?: { index?: number; embedding?: unknown }[]
        }
        try {
          payload = (await res.json()) as {
            id?: unknown
            model?: unknown
            usage?: unknown
            data?: { index?: number; embedding?: unknown }[]
          }
        } catch (err) {
          throw classifyFetchError(err, options.signal)
        }

        const payloadModel = nonEmptyString(payload.model)
        if (payloadModel) lastResponseModel = payloadModel
        const payloadId = nonEmptyString(payload.id)
        if (payloadId) lastRequestId = payloadId

        lastAttemptUsage = normalizeUsage(payload.usage, 'embedding')
        usageAcc.addAttempt(lastAttemptUsage, true)

        if (!Array.isArray(payload.data) || payload.data.length !== texts.length) {
          throw new ModelClientError(
            `嵌入接口返回条数不匹配：期望 ${texts.length}，实际 ${payload.data?.length ?? 0}`,
            { category: 'unknown', status: res.status, retryable: false },
          )
        }

        const ordered = [...payload.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
        const parsedVectors: number[][] = []
        for (const item of ordered) {
          if (!Array.isArray(item.embedding) || item.embedding.length !== EMBEDDING_DIMENSIONS) {
            const actual = Array.isArray(item.embedding) ? item.embedding.length : 0
            throw new ModelClientError(
              `嵌入向量维度不匹配：需要 ${EMBEDDING_DIMENSIONS} 维，模型返回了 ${actual} 维`,
              { category: 'bad_request', status: res.status, retryable: false },
            )
          }
          parsedVectors.push(item.embedding.map(Number))
        }
        return parsedVectors
      },
      {
        ...options,
        onBeforeRetry: ({ delayMs, error }) => {
          retryAttempts.push({
            attempt: attemptCount,
            kind: 'retry',
            httpStatus: error.status ?? lastHttpStatus,
            errorCategory: error.category,
            durationMs: Math.max(0, Date.now() - lastAttemptStart),
            promptTokens: lastAttemptUsage.promptTokens,
            completionTokens: null,
            note: `重试前等待 ${delayMs}ms`,
          })
        },
      },
    )
    recordOutcome(null)
    return vectors
  } catch (err) {
    const classified = classifyFetchError(err, options.signal)
    recordOutcome(classified)
    throw classified
  }
}

function extractMessageText(rawContent: unknown): string {
  if (typeof rawContent === 'string') return rawContent
  if (Array.isArray(rawContent)) {
    return rawContent
      .map((part) =>
        part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
          ? (part as { text: string }).text
          : '',
      )
      .join('')
  }
  return ''
}

interface ChatCompletionPayload {
  id?: unknown
  model?: unknown
  choices?: {
    message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown } | null
    delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown } | null
    finish_reason?: unknown
  }[]
  usage?: unknown
  error?: { message?: unknown } | string | null
}

interface ChatAttemptObservation {
  usage: NormalizedModelUsage
  billed: boolean
  responseModel: string | null
  upstreamRequestId: string | null
  ttftMs: number | null
  finishReason: string | null
  outputChars: number
  outputText: string
}

function extractPayloadError(rawError: unknown): string | null {
  if (!rawError) return null
  if (typeof rawError === 'string') return rawError.trim() || '上游返回错误'
  if (typeof rawError === 'object') {
    const msg = (rawError as { message?: unknown }).message
    if (typeof msg === 'string' && msg.trim()) return msg.trim()
  }
  return '上游返回错误'
}

function finalizeChatResult(
  rawContent: string,
  usage: NormalizedModelUsage,
  finishReason: string | null,
  jsonMode: boolean,
  diagnostic?: {
    sentMaxTokens?: number | undefined
    httpStatus?: number | undefined
  },
): ChatResult {
  const content = stripThinkTags(rawContent)
  if (finishReason === 'length' && (jsonMode || !content)) {
    const reportedTokens = usage.completionTokens
    const sentMaxTokens = diagnostic?.sentMaxTokens
    const hasUsageInfo = reportedTokens !== null || sentMaxTokens !== undefined
    const usageSuffix = hasUsageInfo
      ? `（已输出 ${reportedTokens ?? '未知'} token，请求上限 ${sentMaxTokens ?? '未指定'}）`
      : ''
    const message = !content
      ? `对话模型思考耗尽输出上限且未产出正文${usageSuffix}，建议调低该功能的思考等级`
      : `对话模型输出达到长度上限被截断${usageSuffix}`
    const rawDetail = !content
      ? `finish_reason=length output_chars=0 completion_tokens=${reportedTokens ?? 'unknown'} max_tokens=${sentMaxTokens ?? 'unset'}`
      : `finish_reason=length completion_tokens=${reportedTokens ?? 'unknown'} max_tokens=${sentMaxTokens ?? 'unset'}`
    throw new ModelClientError(message, {
      category: 'length_limit',
      status: diagnostic?.httpStatus ?? 200,
      retryable: false,
      rawDetail,
      outputChars: content.length,
    })
  }
  return {
    content,
    promptTokens: usage.promptTokens ?? 0,
    completionTokens: usage.completionTokens ?? 0,
    finishReason,
  }
}

function parseChatPayload(
  payload: unknown,
  jsonMode: boolean,
  options: {
    sentMaxTokens?: number | undefined
    httpStatus?: number | undefined
    headerRequestId?: string | null | undefined
    onObserved?: ((obs: ChatAttemptObservation) => void) | undefined
  } = {},
): ChatResult {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ModelClientError('对话模型接口返回空或非对象响应', {
      category: 'unknown',
      status: options.httpStatus ?? 200,
      retryable: false,
    })
  }
  const rec = payload as ChatCompletionPayload
  const responseModel = nonEmptyString(rec.model)
  const upstreamRequestId = nonEmptyString(rec.id) ?? options.headerRequestId ?? null
  const errMsg = extractPayloadError(rec.error)
  if (errMsg) {
    const usage = normalizeUsage(rec.usage, 'chat_llm')
    options.onObserved?.({
      usage,
      billed: usage.usageStatus !== 'missing',
      responseModel,
      upstreamRequestId,
      ttftMs: null,
      finishReason: null,
      outputChars: 0,
      outputText: '',
    })
    throw classifyPayloadError('对话模型接口失败', errMsg)
  }

  const usage = normalizeUsage(rec.usage, 'chat_llm')
  const choice = rec.choices?.[0]
  const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : null
  const rawText = extractMessageText(choice?.message?.content)
  const stripped = stripThinkTags(rawText)
  options.onObserved?.({
    usage,
    billed: true,
    responseModel,
    upstreamRequestId,
    ttftMs: null,
    finishReason,
    outputChars: stripped.length,
    outputText: stripped,
  })
  return finalizeChatResult(rawText, usage, finishReason, jsonMode, {
    sentMaxTokens: options.sentMaxTokens,
    httpStatus: options.httpStatus,
  })
}

async function readChatJson(
  res: Response,
  jsonMode: boolean,
  callerSignal: AbortSignal | undefined,
  options: {
    sentMaxTokens?: number | undefined
    headerRequestId?: string | null | undefined
    onObserved?: ((obs: ChatAttemptObservation) => void) | undefined
  } = {},
): Promise<ChatResult> {
  let payload: unknown
  try {
    payload = await res.json()
  } catch (err) {
    throw classifyFetchError(err, callerSignal)
  }
  return parseChatPayload(payload, jsonMode, {
    sentMaxTokens: options.sentMaxTokens,
    httpStatus: res.status,
    headerRequestId: options.headerRequestId,
    onObserved: options.onObserved,
  })
}

interface ChunkReader {
  read(): Promise<{ done: boolean; value?: Uint8Array | undefined }>
}

async function readChunkWithIdleTimeout(
  reader: ChunkReader,
  idleTimeoutMs: number,
): Promise<{ done: boolean; value?: Uint8Array | undefined }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(
            new ModelClientError('请求超时（流式输出长时间无响应）', {
              category: 'timeout',
              retryable: true,
              rawDetail: `sse_idle_timeout_${idleTimeoutMs}ms`,
            }),
          )
        }, idleTimeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

// 消费 OpenAI 兼容 SSE 流：按事件块聚合多行 data，只收集 delta.content（推理段保活并计入首字延迟），检测空闲僵死、提前截断与长度上限
async function readChatEventStream(
  res: Response,
  options: {
    jsonMode: boolean
    idleTimeoutMs: number
    callerSignal: AbortSignal | undefined
    sentMaxTokens?: number | undefined
    requestStartedAt: number
    headerRequestId?: string | null | undefined
    onObserved?: ((obs: ChatAttemptObservation) => void) | undefined
  },
): Promise<ChatResult> {
  if (!res.body) {
    throw new ModelClientError('对话模型流式响应为空', {
      category: 'stream_truncated',
      status: res.status,
      retryable: true,
      rawDetail: 'sse_empty_body',
    })
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const parts: string[] = []
  let usage: NormalizedModelUsage = { ...EMPTY_USAGE }
  let responseModel: string | null = null
  let upstreamRequestId: string | null = options.headerRequestId ?? null
  let ttftMs: number | null = null
  let finishReason: string | null = null
  let buffer = ''
  let done = false
  let eventType = ''
  let dataLines: string[] = []
  let sawSsePrefix = false
  let sawAnyChunk = false
  let observed = false
  const nonSseLines: string[] = []

  const reportObserved = (billed: boolean) => {
    if (observed) return
    observed = true
    const stripped = stripThinkTags(parts.join(''))
    options.onObserved?.({
      usage,
      billed,
      responseModel,
      upstreamRequestId,
      ttftMs,
      finishReason,
      outputChars: stripped.length,
      outputText: stripped,
    })
  }

  const flushEvent = () => {
    const currentEvent = eventType
    const rawData = dataLines.join('\n').trim()
    eventType = ''
    dataLines = []

    if (!rawData) {
      if (currentEvent === 'error') {
        throw classifyPayloadError('对话模型接口失败', '上游返回流式错误')
      }
      return
    }
    if (rawData === '[DONE]') {
      done = true
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(rawData)
    } catch {
      if (currentEvent === 'error') {
        throw classifyPayloadError('对话模型接口失败', rawData.slice(0, 300))
      }
      return
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    const chunk = parsed as ChatCompletionPayload
    const chunkModel = nonEmptyString(chunk.model)
    if (chunkModel) responseModel = chunkModel
    const chunkId = nonEmptyString(chunk.id)
    if (chunkId) upstreamRequestId = chunkId

    const errMsg = extractPayloadError(chunk.error)
    if (errMsg || currentEvent === 'error') {
      if (chunk.usage) {
        usage = mergeStreamUsage(usage, normalizeUsage(chunk.usage, 'chat_llm'))
      }
      throw classifyPayloadError('对话模型接口失败', errMsg ?? rawData.slice(0, 300))
    }
    if (chunk.usage && typeof chunk.usage === 'object') {
      usage = mergeStreamUsage(usage, normalizeUsage(chunk.usage, 'chat_llm'))
    }
    const choice = chunk.choices?.[0]
    if (!choice || typeof choice !== 'object') return
    sawAnyChunk = true
    if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
      finishReason = choice.finish_reason
    }
    const piece =
      choice.delta != null
        ? extractMessageText(choice.delta.content)
        : choice.message != null
          ? extractMessageText(choice.message.content)
          : ''
    const reasoningPiece =
      choice.delta != null
        ? extractMessageText(choice.delta.reasoning_content) ||
          extractMessageText(choice.delta.reasoning)
        : choice.message != null
          ? extractMessageText(choice.message.reasoning_content) ||
            extractMessageText(choice.message.reasoning)
          : ''
    if (ttftMs === null && (piece.length > 0 || reasoningPiece.length > 0)) {
      ttftMs = Math.max(0, Date.now() - options.requestStartedAt)
    }
    if (piece) parts.push(piece)
  }

  const handleLine = (rawLine: string) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (line === '') {
      flushEvent()
      return
    }
    if (line.startsWith(':')) {
      sawSsePrefix = true
      return
    }
    if (line.startsWith('event:')) {
      sawSsePrefix = true
      eventType = line.slice(6).trim().toLowerCase()
      return
    }
    if (line.startsWith('data:')) {
      sawSsePrefix = true
      const value = line.slice(5)
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value)
      return
    }
    if (!sawSsePrefix && nonSseLines.length < 200) {
      nonSseLines.push(line)
    }
  }

  try {
    while (!done) {
      const step = await readChunkWithIdleTimeout(reader, options.idleTimeoutMs)
      if (step.done) break
      buffer += decoder.decode(step.value, { stream: true })
      let newlineIdx = buffer.indexOf('\n')
      while (newlineIdx >= 0) {
        const line = buffer.slice(0, newlineIdx)
        buffer = buffer.slice(newlineIdx + 1)
        handleLine(line)
        if (done) break
        newlineIdx = buffer.indexOf('\n')
      }
    }
    if (!done) {
      buffer += decoder.decode()
      if (buffer.length > 0) {
        for (const line of buffer.split('\n')) {
          handleLine(line)
          if (done) break
        }
      }
      if (!done) flushEvent()
    }
  } catch (err) {
    reportObserved(sawAnyChunk || usage.usageStatus !== 'missing')
    if (err instanceof ModelClientError) throw err
    throw classifyFetchError(err, options.callerSignal)
  } finally {
    await reader.cancel().catch(() => undefined)
  }

  // 上游未按 SSE 返回（例如 text/plain JSON 或反代 200 错误页）时显式回退解析或报错，避免静默返回空串
  if (!sawSsePrefix && parts.length === 0) {
    const raw = nonSseLines.join('\n').trim()
    if (raw.startsWith('{')) {
      try {
        return parseChatPayload(JSON.parse(raw), options.jsonMode, {
          sentMaxTokens: options.sentMaxTokens,
          httpStatus: res.status,
          headerRequestId: options.headerRequestId,
          onObserved: (obs) => {
            observed = true
            options.onObserved?.(obs)
          },
        })
      } catch (err) {
        if (err instanceof ModelClientError) throw err
      }
    }
    reportObserved(false)
    if (raw) {
      throw new ModelClientError(`对话模型接口返回异常内容：${raw.slice(0, 120)}`, {
        category: 'unknown',
        status: res.status,
        retryable: false,
      })
    }
    throw new ModelClientError('对话模型流式响应为空', {
      category: 'stream_truncated',
      status: res.status,
      retryable: true,
      rawDetail: 'sse_empty_body',
    })
  }

  if (sawSsePrefix && !done && !finishReason) {
    reportObserved(sawAnyChunk || usage.usageStatus !== 'missing')
    throw new ModelClientError('对话模型流式输出意外中断（未收到结束标记）', {
      category: 'stream_truncated',
      status: res.status,
      retryable: true,
      rawDetail: 'sse_missing_done',
    })
  }

  reportObserved(true)
  return finalizeChatResult(parts.join(''), usage, finishReason, options.jsonMode, {
    sentMaxTokens: options.sentMaxTokens,
    httpStatus: res.status,
  })
}

interface ChatSendFlags {
  useStream: boolean
  includeStreamUsage: boolean
  includeReasoning: boolean
  includeTemperature: boolean
  useMaxCompletionTokens: boolean
  overrideMaxTokens?: number | undefined
}

interface AcceptedCallback {
  fn: () => void
  speculativeStreamOptions?: boolean | undefined
}

// 调用 OpenAI 兼容 /chat/completions 接口；支持思考等级透传与降级、流式用量请求降级、输出上限按需兜底与流式保活
export async function chatComplete(
  conn: ModelConnection,
  messages: readonly ChatMessage[],
  options: ChatCompleteOptions = {},
): Promise<ChatResult> {
  const url = joinEndpoint(conn.baseUrl, '/chat/completions')
  const timeoutMs = options.timeoutMs ?? DEFAULT_CHAT_TIMEOUT_MS
  const idleTimeoutMs = Math.min(options.idleTimeoutMs ?? DEFAULT_SSE_IDLE_TIMEOUT_MS, timeoutMs)
  const effectiveEffort = resolveEffectiveReasoningEffort(conn, options)
  const allowReasoningFallback = options.allowReasoningFallback !== false
  const jsonMode = Boolean(options.jsonMode)
  const callStartedAt = Date.now()
  const inputChars = messages.reduce((sum, m) => sum + m.content.length, 0)
  const usageAcc = new UsageAccumulator('chat_llm')
  const retryAttempts: ModelRetryAttempt[] = []

  let attemptCount = 0
  let lastAttemptStart = callStartedAt
  let lastHttpStatus: number | null = null
  let lastResponseModel: string | null = null
  let lastRequestId: string | null = null
  let lastTtftMs: number | null = null
  let lastFinishReason: string | null = null
  let lastOutputChars = 0
  let lastOutputText: string | null = null
  let lastAttemptUsage: NormalizedModelUsage = { ...EMPTY_USAGE }
  let lastAttemptIsStream = Boolean(options.stream)
  let lastAttemptIncludedReasoning = effectiveEffort !== 'default'

  let hasRetriedMissingMaxTokens = false

  const recordOutcome = (err: ModelClientError | null): void => {
    const usage = usageAcc.snapshot()
    const status: ModelCallStatus =
      err === null
        ? 'ok'
        : err.category === 'cancelled' || options.signal?.aborted
          ? 'cancelled'
          : 'error'
    const reasoningFallback = effectiveEffort !== 'default' && !lastAttemptIncludedReasoning
    emitCallTelemetry(conn, {
      modelKind: 'chat_llm',
      context: options.callContext,
      taskKind: options.taskKind ?? null,
      baseUrl: conn.baseUrl,
      requestedModel: conn.model,
      responseModel: lastResponseModel,
      upstreamRequestId: lastRequestId,
      reasoningEffort: effectiveEffort,
      reasoningFallback,
      isStream: lastAttemptIsStream,
      status,
      httpStatus: err?.status ?? lastHttpStatus,
      errorCategory: err?.category ?? null,
      errorMessage: err ? err.rawDetail || err.message : null,
      attemptCount: Math.max(1, attemptCount),
      retryAttempts: attemptCount > 1 && retryAttempts.length ? retryAttempts : null,
      durationMs: Math.max(0, Date.now() - callStartedAt),
      ttftMs: lastTtftMs,
      finishReason: lastFinishReason,
      ...usage,
      inputCount: messages.length,
      inputChars,
      outputChars: lastOutputChars,
      buildPreview: () => buildChatPreview(messages, lastOutputText),
    })
  }

  try {
    const result = await withRetries(
      async () => {
        const initialIncludeReasoning =
          effectiveEffort !== 'default' &&
          (!allowReasoningFallback ||
            !isReasoningCachedUnsupported(conn.baseUrl, conn.model, effectiveEffort))
        const initialUseMaxCompletionTokens = isMaxCompletionTokensCached(conn.baseUrl, conn.model)
        const initialIncludeStreamUsage =
          Boolean(options.stream) && !isStreamOptionsCachedUnsupported(conn.baseUrl, conn.model)

        let lastAcceptedFlags: ChatSendFlags | null = null
        let lastSentMaxTokens: number | undefined

        const send = async (
          flags: ChatSendFlags,
          downgradesLeft = 5,
          onAccepted: readonly AcceptedCallback[] = [],
        ): Promise<ChatResult> => {
          if (options.signal?.aborted) {
            throw new ModelClientError('请求已取消', {
              category: 'cancelled',
              retryable: false,
            })
          }
          attemptCount++
          const thisAttempt = attemptCount
          lastAttemptStart = Date.now()
          lastHttpStatus = null
          lastTtftMs = null
          lastFinishReason = null
          lastOutputChars = 0
          lastOutputText = null
          lastAttemptUsage = { ...EMPTY_USAGE }
          lastAttemptIsStream = flags.useStream
          lastAttemptIncludedReasoning = flags.includeReasoning

          const signal = combineSignals(options.signal, timeoutMs)
          const body: Record<string, unknown> = {
            model: conn.model,
            messages,
          }
          if (flags.includeTemperature) {
            body.temperature = options.temperature ?? 0.2
          }
          if (flags.includeReasoning && effectiveEffort !== 'default') {
            body.reasoning_effort = effectiveEffort === 'off' ? 'none' : effectiveEffort
          }

          let sentMaxTokens = flags.overrideMaxTokens ?? options.maxTokens
          if (sentMaxTokens !== undefined) {
            const cachedCap = getCachedUpstreamMaxTokensCap(conn.baseUrl, conn.model)
            if (cachedCap !== null) {
              sentMaxTokens = Math.min(sentMaxTokens, cachedCap)
            }
            if (flags.useMaxCompletionTokens) {
              body.max_completion_tokens = sentMaxTokens
            } else {
              body.max_tokens = sentMaxTokens
            }
          }

          if (jsonMode) body.response_format = { type: 'json_object' }
          if (flags.useStream) {
            body.stream = true
            if (flags.includeStreamUsage) {
              body.stream_options = { include_usage: true }
            }
          }

          let res: Response
          try {
            res = await fetch(url, {
              method: 'POST',
              headers: authHeaders(conn.apiKey),
              body: JSON.stringify(body),
              signal,
            })
          } catch (err) {
            throw classifyFetchError(err, options.signal)
          }

          lastHttpStatus = res.status
          const headerRequestId = extractRequestIdFromResponse(res)
          if (headerRequestId) lastRequestId = headerRequestId

          if (!res.ok) {
            const { detail, rawBody } = await readErrorDetail(res)
            const errorText = rawBody || detail
            const recordDowngrade = (note: string) => {
              retryAttempts.push({
                attempt: thisAttempt,
                kind: 'downgrade',
                httpStatus: res.status,
                errorCategory: 'bad_request',
                durationMs: Math.max(0, Date.now() - lastAttemptStart),
                promptTokens: null,
                completionTokens: null,
                note,
              })
            }

            if (
              (res.status === 400 || res.status === 422) &&
              downgradesLeft > 0 &&
              !CONTEXT_LENGTH_RE.test(errorText) &&
              !QUOTA_ERROR_RE.test(errorText)
            ) {
              if (
                flags.useStream &&
                flags.includeStreamUsage &&
                STREAM_OPTIONS_EXPLICIT_RE.test(errorText)
              ) {
                recordDowngrade('移除 stream_options 降级重试')
                return send({ ...flags, includeStreamUsage: false }, downgradesLeft - 1, [
                  ...onAccepted,
                  { fn: () => markStreamOptionsUnsupported(conn.baseUrl, conn.model) },
                ])
              }
              if (flags.useStream && STREAM_UNSUPPORTED_RE.test(errorText)) {
                recordDowngrade('降级非流式重试')
                return send(
                  { ...flags, useStream: false, includeStreamUsage: false },
                  downgradesLeft - 1,
                  onAccepted,
                )
              }
              if (flags.includeTemperature && TEMPERATURE_UNSUPPORTED_RE.test(errorText)) {
                recordDowngrade('移除 temperature 降级重试')
                return send({ ...flags, includeTemperature: false }, downgradesLeft - 1, onAccepted)
              }
              if (sentMaxTokens === undefined && MAX_TOKENS_REQUIRED_RE.test(errorText)) {
                const fallbackCap = resolveFallbackMaxTokens(conn.baseUrl, conn.model)
                const wantsMct =
                  !flags.useMaxCompletionTokens && MAX_COMPLETION_TOKENS_HINT_RE.test(errorText)
                const nextAccepted: AcceptedCallback[] = [
                  ...onAccepted,
                  { fn: () => markMaxTokensRequired(conn.baseUrl, conn.model) },
                  ...(wantsMct
                    ? [{ fn: () => markUsesMaxCompletionTokens(conn.baseUrl, conn.model) }]
                    : []),
                ]
                recordDowngrade(
                  wantsMct
                    ? `上游要求输出上限，补发 max_completion_tokens=${fallbackCap} 重试`
                    : `上游要求输出上限，补发 ${fallbackCap} 重试`,
                )
                return send(
                  {
                    ...flags,
                    overrideMaxTokens: fallbackCap,
                    ...(wantsMct ? { useMaxCompletionTokens: true } : {}),
                  },
                  downgradesLeft - 1,
                  nextAccepted,
                )
              }
              const parsedCap =
                sentMaxTokens !== undefined
                  ? extractUpstreamMaxTokensCap(errorText, sentMaxTokens)
                  : null
              const needsMaxCompletionTokens =
                sentMaxTokens !== undefined &&
                !flags.useMaxCompletionTokens &&
                (MAX_COMPLETION_TOKENS_HINT_RE.test(errorText) ||
                  (parsedCap === null && MAX_TOKENS_UNSUPPORTED_RE.test(errorText)))
              if (needsMaxCompletionTokens) {
                const nextAccepted: AcceptedCallback[] = [
                  ...onAccepted,
                  { fn: () => markUsesMaxCompletionTokens(conn.baseUrl, conn.model) },
                  ...(parsedCap !== null
                    ? [{ fn: () => markUpstreamMaxTokensCap(conn.baseUrl, conn.model, parsedCap) }]
                    : []),
                ]
                recordDowngrade(
                  parsedCap !== null
                    ? `改用 max_completion_tokens 并夹紧至 ${parsedCap}`
                    : '改用 max_completion_tokens 降级重试',
                )
                return send(
                  {
                    ...flags,
                    useMaxCompletionTokens: true,
                    ...(parsedCap !== null ? { overrideMaxTokens: parsedCap } : {}),
                  },
                  downgradesLeft - 1,
                  nextAccepted,
                )
              }
              if (parsedCap !== null) {
                recordDowngrade(`输出上限夹紧至 ${parsedCap} 重试`)
                return send({ ...flags, overrideMaxTokens: parsedCap }, downgradesLeft - 1, [
                  ...onAccepted,
                  { fn: () => markUpstreamMaxTokensCap(conn.baseUrl, conn.model, parsedCap) },
                ])
              }
              if (
                flags.includeReasoning &&
                allowReasoningFallback &&
                effectiveEffort !== 'default' &&
                REASONING_EXPLICIT_RE.test(errorText)
              ) {
                recordDowngrade('移除 reasoning_effort 降级重试')
                return send({ ...flags, includeReasoning: false }, downgradesLeft - 1, [
                  ...onAccepted,
                  { fn: () => markReasoningUnsupported(conn.baseUrl, conn.model, effectiveEffort) },
                ])
              }
              const isGenericUnknownParam =
                GENERIC_PARAM_UNSUPPORTED_RE.test(errorText) &&
                !OTHER_PARAM_NAMED_RE.test(errorText)
              if (flags.useStream && flags.includeStreamUsage && isGenericUnknownParam) {
                recordDowngrade('未知参数报错，尝试移除 stream_options 重试')
                return send({ ...flags, includeStreamUsage: false }, downgradesLeft - 1, [
                  ...onAccepted,
                  {
                    speculativeStreamOptions: true,
                    fn: () => markStreamOptionsUnsupported(conn.baseUrl, conn.model),
                  },
                ])
              }
              if (
                flags.includeReasoning &&
                allowReasoningFallback &&
                effectiveEffort !== 'default' &&
                isReasoningUnsupportedError(errorText)
              ) {
                // 若此前曾试探剥离 stream_options 仍触发泛化未知参数报错，丢弃该试探缓存避免误拉黑
                const filteredAccepted = onAccepted.filter((cb) => !cb.speculativeStreamOptions)
                recordDowngrade('未知参数报错，移除 reasoning_effort 降级重试')
                return send({ ...flags, includeReasoning: false }, downgradesLeft - 1, [
                  ...filteredAccepted,
                  { fn: () => markReasoningUnsupported(conn.baseUrl, conn.model, effectiveEffort) },
                ])
              }
            }
            throw classifyHttpError('对话模型接口失败', res, detail, rawBody)
          }

          for (const callback of onAccepted) callback.fn()
          lastAcceptedFlags = flags
          lastSentMaxTokens = sentMaxTokens

          const onObserved = (obs: ChatAttemptObservation) => {
            lastAttemptUsage = obs.usage
            usageAcc.addAttempt(obs.usage, obs.billed)
            if (obs.responseModel) lastResponseModel = obs.responseModel
            if (obs.upstreamRequestId) lastRequestId = obs.upstreamRequestId
            if (obs.ttftMs !== null) lastTtftMs = obs.ttftMs
            if (obs.finishReason !== null) lastFinishReason = obs.finishReason
            lastOutputChars = obs.outputChars
            lastOutputText = obs.outputText || null
          }

          const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
          if (flags.useStream && !contentType.includes('application/json')) {
            return readChatEventStream(res, {
              jsonMode,
              idleTimeoutMs,
              callerSignal: options.signal,
              sentMaxTokens,
              requestStartedAt: lastAttemptStart,
              headerRequestId,
              onObserved,
            })
          }
          return readChatJson(res, jsonMode, options.signal, {
            sentMaxTokens,
            headerRequestId,
            onObserved,
          })
        }

        const initialOverrideMaxTokens =
          options.maxTokens === undefined && isMaxTokensRequiredCached(conn.baseUrl, conn.model)
            ? resolveFallbackMaxTokens(conn.baseUrl, conn.model)
            : undefined
        const initialFlags: ChatSendFlags = {
          useStream: Boolean(options.stream),
          includeStreamUsage: initialIncludeStreamUsage,
          includeReasoning: initialIncludeReasoning,
          includeTemperature: true,
          useMaxCompletionTokens: initialUseMaxCompletionTokens,
          overrideMaxTokens: initialOverrideMaxTokens,
        }

        try {
          return await send(initialFlags, 5, [])
        } catch (err) {
          if (
            err instanceof ModelClientError &&
            err.category === 'length_limit' &&
            !hasRetriedMissingMaxTokens &&
            !options.signal?.aborted &&
            options.maxTokens === undefined &&
            lastSentMaxTokens === undefined
          ) {
            const fallbackCap = resolveFallbackMaxTokens(conn.baseUrl, conn.model)
            const priorCompletionTokens = lastAttemptUsage.completionTokens
            const priorOutputChars = lastOutputChars
            const looksLikeSilentSmallDefault =
              priorCompletionTokens !== null
                ? priorCompletionTokens <= SILENT_SMALL_DEFAULT_MAX_TOKENS &&
                  priorCompletionTokens < fallbackCap
                : priorOutputChars <= SILENT_SMALL_DEFAULT_MAX_OUTPUT_CHARS
            if (looksLikeSilentSmallDefault) {
              hasRetriedMissingMaxTokens = true
              retryAttempts.push({
                attempt: attemptCount,
                kind: 'expand',
                httpStatus: err.status ?? lastHttpStatus,
                errorCategory: err.category,
                durationMs: Math.max(0, Date.now() - lastAttemptStart),
                promptTokens: lastAttemptUsage.promptTokens,
                completionTokens: priorCompletionTokens,
                note: `未传输出上限但触发小默认截断，补发 ${fallbackCap} 重试`,
              })
              options.onRetry?.({ attempt: 1, delayMs: 0, error: err })
              const baseRetryFlags = lastAcceptedFlags ?? initialFlags
              try {
                const retryResult = await send(
                  { ...baseRetryFlags, overrideMaxTokens: fallbackCap },
                  5,
                  [],
                )
                markMaxTokensRequired(conn.baseUrl, conn.model)
                return retryResult
              } catch (retryErr) {
                const expandedTokens =
                  priorCompletionTokens !== null &&
                  lastAttemptUsage.completionTokens !== null &&
                  lastAttemptUsage.completionTokens > priorCompletionTokens
                const expandedChars =
                  priorCompletionTokens === null && lastOutputChars > priorOutputChars
                if (expandedTokens || expandedChars) {
                  markMaxTokensRequired(conn.baseUrl, conn.model)
                }
                throw retryErr
              }
            }
          }
          throw err
        }
      },
      {
        ...options,
        onBeforeRetry: ({ delayMs, error }) => {
          retryAttempts.push({
            attempt: attemptCount,
            kind: 'retry',
            httpStatus: error.status ?? lastHttpStatus,
            errorCategory: error.category,
            durationMs: Math.max(0, Date.now() - lastAttemptStart),
            promptTokens: lastAttemptUsage.promptTokens,
            completionTokens: lastAttemptUsage.completionTokens,
            note: `重试前等待 ${delayMs}ms`,
          })
        },
      },
    )
    recordOutcome(null)
    return result
  } catch (err) {
    const classified = classifyFetchError(err, options.signal)
    recordOutcome(classified)
    throw classified
  }
}

export async function testModelConnection(
  kind: 'embedding' | 'chat_llm',
  conn: ModelConnection,
): Promise<TestModelResponse> {
  const start = Date.now()
  try {
    if (kind === 'embedding') {
      const [vec] = await embedTexts(conn, ['kioku connectivity probe'], {
        timeoutMs: 15_000,
        maxRetries: 0,
        callContext: { purpose: 'model_test', triggerSource: 'console' },
      })
      return {
        ok: true,
        latencyMs: Date.now() - start,
        dimensions: vec?.length ?? EMBEDDING_DIMENSIONS,
      }
    }
    await chatComplete(conn, [{ role: 'user', content: 'Reply with OK.' }], {
      temperature: 0,
      timeoutMs: 25_000,
      maxRetries: 0,
      allowReasoningFallback: false,
      callContext: { purpose: 'model_test', triggerSource: 'console' },
    })
    return { ok: true, latencyMs: Date.now() - start }
  } catch (err) {
    const effort = kind === 'chat_llm' ? resolveEffectiveReasoningEffort(conn, {}) : 'default'
    if (
      kind === 'chat_llm' &&
      effort !== 'default' &&
      err instanceof ModelClientError &&
      (err.status === 400 || err.status === 422) &&
      isReasoningUnsupportedError(err.rawDetail)
    ) {
      try {
        await chatComplete(
          { ...conn, reasoningEffort: 'default', taskReasoningEffort: undefined },
          [{ role: 'user', content: 'Reply with OK.' }],
          {
            temperature: 0,
            timeoutMs: 15_000,
            maxRetries: 0,
            allowReasoningFallback: false,
            callContext: {
              purpose: 'model_test',
              subStage: 'fallback_probe',
              triggerSource: 'console',
            },
          },
        )
        return {
          ok: false,
          latencyMs: Date.now() - start,
          error: '模型可连通，但该接口不支持当前思考等级，建议改选「跟随默认」',
        }
      } catch {
        // 回退探测同样失败时返回原始错误
      }
    }
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}
