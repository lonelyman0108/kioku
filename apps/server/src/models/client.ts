import {
  DEFAULT_LOCALE,
  type Locale,
  type ModelCallPurpose,
  type ModelCallStatus,
  type ModelCallSubStage,
  type ModelCallTriggerSource,
  type ModelErrorCategory as ContractModelErrorCategory,
  type ModelKind,
  type ModelRetryAttempt,
  type ModelUsageStatus,
  type ReasoningEffort,
  type TestModelResponse,
} from '@kioku/contracts'

import { EMBEDDING_DIMENSIONS } from '../db/schema'
import { t } from '../i18n'
import {
  CONTEXT_LENGTH_RE,
  extractUpstreamMaxTokensCap,
  GENERIC_PARAM_UNSUPPORTED_RE,
  getCachedUpstreamMaxTokensCap,
  isMaxCompletionTokensCached,
  isMaxTokensRequiredCached,
  isReasoningCachedUnsupported,
  isReasoningUnsupportedError,
  isStreamOptionsCachedUnsupported,
  markMaxTokensRequired,
  markReasoningUnsupported,
  markStreamOptionsUnsupported,
  markUpstreamMaxTokensCap,
  markUsesMaxCompletionTokens,
  MAX_COMPLETION_TOKENS_HINT_RE,
  MAX_TOKENS_REQUIRED_RE,
  MAX_TOKENS_UNSUPPORTED_RE,
  OTHER_PARAM_NAMED_RE,
  QUOTA_ERROR_RE,
  REASONING_EXPLICIT_RE,
  resolveFallbackMaxTokens,
  RETRYABLE_HTTP_STATUS,
  STREAM_OPTIONS_EXPLICIT_RE,
  STREAM_UNSUPPORTED_RE,
  stripThinkTags,
  TEMPERATURE_UNSUPPORTED_RE,
  TRANSIENT_PAYLOAD_ERROR_RE,
} from './compatibilityCache'

export {
  clearModelCompatibilityCaches,
  clearReasoningFallbackCache,
  stripThinkTags,
} from './compatibilityCache'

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
  locale?: Locale | undefined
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
  locale?: Locale | undefined
}

const DEFAULT_EMBED_TIMEOUT_MS = 30_000
const DEFAULT_CHAT_TIMEOUT_MS = 60_000
const DEFAULT_SSE_IDLE_TIMEOUT_MS = 45_000
const DEFAULT_RETRY_BASE_MS = 1_000
const DEFAULT_RETRY_MAX_MS = 30_000
const RETRY_AFTER_MAX_MS = 60_000
const SILENT_SMALL_DEFAULT_MAX_TOKENS = 4_096
const SILENT_SMALL_DEFAULT_MAX_OUTPUT_CHARS = 4_000

export function resolveEffectiveReasoningEffort(
  conn: Pick<ModelConnection, 'reasoningEffort'>,
  options: Pick<ChatCompleteOptions, 'reasoningEffort'>,
): ReasoningEffort {
  if (options.reasoningEffort !== undefined) return options.reasoningEffort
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

function classifyFetchError(
  err: unknown,
  callerSignal: AbortSignal | undefined,
  locale: Locale = DEFAULT_LOCALE,
): ModelClientError {
  if (err instanceof ModelClientError) return err
  if (callerSignal?.aborted) {
    return new ModelClientError(t(locale, 'models.requestCancelled'), {
      category: 'cancelled',
      retryable: false,
      cause: err,
    })
  }
  if (err instanceof Error) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      return new ModelClientError(t(locale, 'models.requestTimeout'), {
        category: 'timeout',
        retryable: true,
        cause: err,
      })
    }
    const cause = err.cause as { code?: unknown; message?: unknown } | undefined
    if (typeof cause?.code === 'string') {
      return new ModelClientError(t(locale, 'models.connectFailed', { code: cause.code }), {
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
  locale: Locale = DEFAULT_LOCALE,
): ModelClientError {
  const status = res.status
  const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'))
  const message = t(locale, 'models.errorWithDetail', { prefix, detail })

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

function classifyPayloadError(
  prefix: string,
  errMsg: string,
  locale: Locale = DEFAULT_LOCALE,
): ModelClientError {
  const message = t(locale, 'models.errorWithDetail', { prefix, detail: errMsg })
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

export function abortableSleep(
  ms: number,
  signal?: AbortSignal,
  locale: Locale = DEFAULT_LOCALE,
): Promise<void> {
  const cancelledErr = () =>
    new ModelClientError(t(locale, 'models.requestCancelled'), {
      category: 'cancelled',
      retryable: false,
    })
  if (ms <= 0) {
    return signal?.aborted ? Promise.reject(cancelledErr()) : Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelledErr())
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(cancelledErr())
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
    locale?: Locale | undefined
    onRetry?: ((info: RetryCallbackInfo) => void) | undefined
    onBeforeRetry?: ((info: RetryCallbackInfo) => void) | undefined
  },
): Promise<T> {
  const locale = options.locale ?? DEFAULT_LOCALE
  const maxRetries = Math.max(0, options.maxRetries ?? 0)
  const retryBaseMs = Math.max(1, options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS)
  const retryMaxMs = Math.max(retryBaseMs, options.retryMaxMs ?? DEFAULT_RETRY_MAX_MS)

  let attempt = 0
  for (;;) {
    try {
      return await run()
    } catch (err) {
      const classified = classifyFetchError(err, options.signal, locale)
      if (!classified.retryable || attempt >= maxRetries || options.signal?.aborted) {
        throw classified
      }
      attempt++
      const delayMs = computeRetryDelayMs(classified, attempt, retryBaseMs, retryMaxMs)
      options.onBeforeRetry?.({ attempt, delayMs, error: classified })
      options.onRetry?.({ attempt, delayMs, error: classified })
      await abortableSleep(delayMs, options.signal, locale)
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
  const locale = options.locale ?? DEFAULT_LOCALE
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
          throw classifyFetchError(err, options.signal, locale)
        }

        lastHttpStatus = res.status
        const headerRequestId = extractRequestIdFromResponse(res)
        if (headerRequestId) lastRequestId = headerRequestId

        if (!res.ok) {
          const { detail, rawBody } = await readErrorDetail(res)
          throw classifyHttpError(
            t(locale, 'models.embedFailedPrefix'),
            res,
            detail,
            rawBody,
            locale,
          )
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
          throw classifyFetchError(err, options.signal, locale)
        }

        const payloadModel = nonEmptyString(payload.model)
        if (payloadModel) lastResponseModel = payloadModel
        const payloadId = nonEmptyString(payload.id)
        if (payloadId) lastRequestId = payloadId

        lastAttemptUsage = normalizeUsage(payload.usage, 'embedding')
        usageAcc.addAttempt(lastAttemptUsage, true)

        if (!Array.isArray(payload.data) || payload.data.length !== texts.length) {
          throw new ModelClientError(
            t(locale, 'models.embedCountMismatch', {
              expected: texts.length,
              actual: payload.data?.length ?? 0,
            }),
            { category: 'unknown', status: res.status, retryable: false },
          )
        }

        const ordered = [...payload.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
        const parsedVectors: number[][] = []
        for (const item of ordered) {
          if (!Array.isArray(item.embedding) || item.embedding.length !== EMBEDDING_DIMENSIONS) {
            const actual = Array.isArray(item.embedding) ? item.embedding.length : 0
            throw new ModelClientError(
              t(locale, 'models.embedDimMismatch', { expected: EMBEDDING_DIMENSIONS, actual }),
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
            note: t(locale, 'models.retryWaitNote', { delayMs }),
          })
        },
      },
    )
    recordOutcome(null)
    return vectors
  } catch (err) {
    const classified = classifyFetchError(err, options.signal, locale)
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

function extractPayloadError(rawError: unknown, locale: Locale = DEFAULT_LOCALE): string | null {
  if (!rawError) return null
  if (typeof rawError === 'string') return rawError.trim() || t(locale, 'models.upstreamError')
  if (typeof rawError === 'object') {
    const msg = (rawError as { message?: unknown }).message
    if (typeof msg === 'string' && msg.trim()) return msg.trim()
  }
  return t(locale, 'models.upstreamError')
}

function finalizeChatResult(
  rawContent: string,
  usage: NormalizedModelUsage,
  finishReason: string | null,
  jsonMode: boolean,
  diagnostic?: {
    sentMaxTokens?: number | undefined
    httpStatus?: number | undefined
    locale?: Locale | undefined
  },
): ChatResult {
  const locale = diagnostic?.locale ?? DEFAULT_LOCALE
  const content = stripThinkTags(rawContent)
  if (finishReason === 'length' && (jsonMode || !content)) {
    const reportedTokens = usage.completionTokens
    const sentMaxTokens = diagnostic?.sentMaxTokens
    const hasUsageInfo = reportedTokens !== null || sentMaxTokens !== undefined
    const usageSuffix = hasUsageInfo
      ? t(locale, 'models.usageSuffix', {
          reported: reportedTokens ?? t(locale, 'models.unknownValue'),
          max: sentMaxTokens ?? t(locale, 'models.unspecifiedValue'),
        })
      : ''
    const message = !content
      ? t(locale, 'models.reasoningExhausted', { usageSuffix })
      : t(locale, 'models.lengthTruncated', { usageSuffix })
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
    locale?: Locale | undefined
    onObserved?: ((obs: ChatAttemptObservation) => void) | undefined
  } = {},
): ChatResult {
  const locale = options.locale ?? DEFAULT_LOCALE
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ModelClientError(t(locale, 'models.emptyOrNonObjectResponse'), {
      category: 'unknown',
      status: options.httpStatus ?? 200,
      retryable: false,
    })
  }
  const rec = payload as ChatCompletionPayload
  const responseModel = nonEmptyString(rec.model)
  const upstreamRequestId = nonEmptyString(rec.id) ?? options.headerRequestId ?? null
  const errMsg = extractPayloadError(rec.error, locale)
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
    throw classifyPayloadError(t(locale, 'models.chatFailedPrefix'), errMsg, locale)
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
    locale,
  })
}

async function readChatJson(
  res: Response,
  jsonMode: boolean,
  callerSignal: AbortSignal | undefined,
  options: {
    sentMaxTokens?: number | undefined
    headerRequestId?: string | null | undefined
    locale?: Locale | undefined
    onObserved?: ((obs: ChatAttemptObservation) => void) | undefined
  } = {},
): Promise<ChatResult> {
  const locale = options.locale ?? DEFAULT_LOCALE
  let payload: unknown
  try {
    payload = await res.json()
  } catch (err) {
    throw classifyFetchError(err, callerSignal, locale)
  }
  return parseChatPayload(payload, jsonMode, {
    sentMaxTokens: options.sentMaxTokens,
    httpStatus: res.status,
    headerRequestId: options.headerRequestId,
    locale,
    onObserved: options.onObserved,
  })
}

interface ChunkReader {
  read(): Promise<{ done: boolean; value?: Uint8Array | undefined }>
}

async function readChunkWithIdleTimeout(
  reader: ChunkReader,
  idleTimeoutMs: number,
  locale: Locale = DEFAULT_LOCALE,
): Promise<{ done: boolean; value?: Uint8Array | undefined }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(
            new ModelClientError(t(locale, 'models.streamIdleTimeout'), {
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
    locale?: Locale | undefined
    onObserved?: ((obs: ChatAttemptObservation) => void) | undefined
  },
): Promise<ChatResult> {
  const locale = options.locale ?? DEFAULT_LOCALE
  if (!res.body) {
    throw new ModelClientError(t(locale, 'models.emptyStreamResponse'), {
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
        throw classifyPayloadError(
          t(locale, 'models.chatFailedPrefix'),
          t(locale, 'models.upstreamStreamError'),
          locale,
        )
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
        throw classifyPayloadError(
          t(locale, 'models.chatFailedPrefix'),
          rawData.slice(0, 300),
          locale,
        )
      }
      return
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    const chunk = parsed as ChatCompletionPayload
    const chunkModel = nonEmptyString(chunk.model)
    if (chunkModel) responseModel = chunkModel
    const chunkId = nonEmptyString(chunk.id)
    if (chunkId) upstreamRequestId = chunkId

    const errMsg = extractPayloadError(chunk.error, locale)
    if (errMsg || currentEvent === 'error') {
      if (chunk.usage) {
        usage = mergeStreamUsage(usage, normalizeUsage(chunk.usage, 'chat_llm'))
      }
      throw classifyPayloadError(
        t(locale, 'models.chatFailedPrefix'),
        errMsg ?? rawData.slice(0, 300),
        locale,
      )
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
      const step = await readChunkWithIdleTimeout(reader, options.idleTimeoutMs, locale)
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
    throw classifyFetchError(err, options.callerSignal, locale)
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
          locale,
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
      throw new ModelClientError(
        t(locale, 'models.unexpectedResponseContent', { snippet: raw.slice(0, 120) }),
        {
          category: 'unknown',
          status: res.status,
          retryable: false,
        },
      )
    }
    throw new ModelClientError(t(locale, 'models.emptyStreamResponse'), {
      category: 'stream_truncated',
      status: res.status,
      retryable: true,
      rawDetail: 'sse_empty_body',
    })
  }

  if (sawSsePrefix && !done && !finishReason) {
    reportObserved(sawAnyChunk || usage.usageStatus !== 'missing')
    throw new ModelClientError(t(locale, 'models.streamInterrupted'), {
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
    locale,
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
  const locale = options.locale ?? DEFAULT_LOCALE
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
            throw new ModelClientError(t(locale, 'models.requestCancelled'), {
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
            throw classifyFetchError(err, options.signal, locale)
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
                recordDowngrade(t(locale, 'models.downgradeRemoveStreamOptions'))
                return send({ ...flags, includeStreamUsage: false }, downgradesLeft - 1, [
                  ...onAccepted,
                  { fn: () => markStreamOptionsUnsupported(conn.baseUrl, conn.model) },
                ])
              }
              if (flags.useStream && STREAM_UNSUPPORTED_RE.test(errorText)) {
                recordDowngrade(t(locale, 'models.downgradeNonStream'))
                return send(
                  { ...flags, useStream: false, includeStreamUsage: false },
                  downgradesLeft - 1,
                  onAccepted,
                )
              }
              if (flags.includeTemperature && TEMPERATURE_UNSUPPORTED_RE.test(errorText)) {
                recordDowngrade(t(locale, 'models.downgradeRemoveTemperature'))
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
                  t(
                    locale,
                    wantsMct ? 'models.downgradeRequireMct' : 'models.downgradeRequireMaxTokens',
                    {
                      cap: fallbackCap,
                    },
                  ),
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
                    ? t(locale, 'models.downgradeUseMctClamped', { cap: parsedCap })
                    : t(locale, 'models.downgradeUseMct'),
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
                recordDowngrade(t(locale, 'models.downgradeClampMaxTokens', { cap: parsedCap }))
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
                recordDowngrade(t(locale, 'models.downgradeRemoveReasoning'))
                return send({ ...flags, includeReasoning: false }, downgradesLeft - 1, [
                  ...onAccepted,
                  { fn: () => markReasoningUnsupported(conn.baseUrl, conn.model, effectiveEffort) },
                ])
              }
              const isGenericUnknownParam =
                GENERIC_PARAM_UNSUPPORTED_RE.test(errorText) &&
                !OTHER_PARAM_NAMED_RE.test(errorText)
              if (flags.useStream && flags.includeStreamUsage && isGenericUnknownParam) {
                recordDowngrade(t(locale, 'models.downgradeUnknownStreamOptions'))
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
                recordDowngrade(t(locale, 'models.downgradeUnknownReasoning'))
                return send({ ...flags, includeReasoning: false }, downgradesLeft - 1, [
                  ...filteredAccepted,
                  { fn: () => markReasoningUnsupported(conn.baseUrl, conn.model, effectiveEffort) },
                ])
              }
            }
            throw classifyHttpError(
              t(locale, 'models.chatFailedPrefix'),
              res,
              detail,
              rawBody,
              locale,
            )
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
              locale,
              onObserved,
            })
          }
          return readChatJson(res, jsonMode, options.signal, {
            sentMaxTokens,
            headerRequestId,
            locale,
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
                note: t(locale, 'models.expandSmallDefault', { cap: fallbackCap }),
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
            note: t(locale, 'models.retryWaitNote', { delayMs }),
          })
        },
      },
    )
    recordOutcome(null)
    return result
  } catch (err) {
    const classified = classifyFetchError(err, options.signal, locale)
    recordOutcome(classified)
    throw classified
  }
}

export async function testModelConnection(
  kind: 'embedding' | 'chat_llm',
  conn: ModelConnection,
  locale: Locale = DEFAULT_LOCALE,
): Promise<TestModelResponse> {
  const start = Date.now()
  try {
    if (kind === 'embedding') {
      const [vec] = await embedTexts(conn, ['kioku connectivity probe'], {
        timeoutMs: 15_000,
        maxRetries: 0,
        callContext: { purpose: 'model_test', triggerSource: 'console' },
        locale,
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
      locale,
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
          { ...conn, reasoningEffort: 'default' },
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
            locale,
          },
        )
        return {
          ok: false,
          latencyMs: Date.now() - start,
          error: t(locale, 'models.reasoningNotSupported'),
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
