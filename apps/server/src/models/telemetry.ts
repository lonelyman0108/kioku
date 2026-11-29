import {
  MODEL_COST_CURRENCIES,
  MODEL_KINDS,
  ModelPricingRule,
  type ModelCallPurpose,
  type ModelCostCurrency,
  type ModelKind,
  type ModelPayloadPreview,
  type ModelUsageConfigResponse,
  type ModelUsageRetentionDays,
  type UpdateModelUsageConfigRequest,
} from '@kioku/contracts'
import { eq, sql } from 'drizzle-orm'

import { databaseNow, loggableError, withTx, type Db, type Tx } from '../db/client'
import { modelCallLogs, modelUsageDaily, settings } from '../db/schema'
import type { ModelCallTelemetryEvent } from './client'

export const MODEL_USAGE_CONFIG_SETTING_KEY = 'model_usage_config'
export const DEFAULT_MODEL_USAGE_RETENTION_DAYS: ModelUsageRetentionDays = 30
export const MODEL_USAGE_DAILY_RETENTION_DAYS = 365

const MAX_ERROR_MESSAGE_CHARS = 500
const MAX_PREVIEW_JSON_BYTES = 2_048
const DEFAULT_MAX_BUFFER = 500
const DEFAULT_BATCH_SIZE = 20
const DEFAULT_FLUSH_INTERVAL_MS = 2_000
const DEFAULT_CONFIG_CACHE_TTL_MS = 15_000
const ERROR_LOG_THROTTLE_MS = 30_000
const MAX_TX_BATCH = 100
const COST_RATE_SCALE = 1_000_000n
const COST_HALF_ROUND = 500_000n

export interface StoredModelUsageConfig {
  retentionDays: ModelUsageRetentionDays
  capturePreview: boolean
  previewExpiresAt: string | null
  pricing: ModelPricingRule[]
}

const DEFAULT_CONFIG: StoredModelUsageConfig = {
  retentionDays: DEFAULT_MODEL_USAGE_RETENTION_DAYS,
  capturePreview: false,
  previewExpiresAt: null,
  pricing: [],
}

const MODEL_KIND_SET: ReadonlySet<string> = new Set(MODEL_KINDS)
const CURRENCY_SET: ReadonlySet<string> = new Set(MODEL_COST_CURRENCIES)

function parseRetentionDays(raw: unknown): ModelUsageRetentionDays {
  if (raw === 7 || raw === 30 || raw === 90) return raw
  return DEFAULT_MODEL_USAGE_RETENTION_DAYS
}

function normalizePricingRules(raw: unknown): ModelPricingRule[] {
  if (!Array.isArray(raw)) return []
  const byKey = new Map<string, ModelPricingRule>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const parsed = ModelPricingRule.safeParse(item)
    if (!parsed.success) continue
    const rule = parsed.data
    if (!MODEL_KIND_SET.has(rule.modelKind) || !CURRENCY_SET.has(rule.currency)) continue
    const key = `${rule.modelKind}\0${rule.model}`
    byKey.set(key, {
      modelKind: rule.modelKind,
      model: rule.model,
      currency: rule.currency,
      inputPerMillion: rule.inputPerMillion,
      ...(rule.cachedInputPerMillion !== undefined && rule.cachedInputPerMillion !== null
        ? { cachedInputPerMillion: rule.cachedInputPerMillion }
        : {}),
      ...(rule.outputPerMillion !== undefined && rule.outputPerMillion !== null
        ? { outputPerMillion: rule.outputPerMillion }
        : {}),
    })
  }
  return [...byKey.values()]
}

export function parseStoredModelUsageConfig(raw: unknown): StoredModelUsageConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_CONFIG, pricing: [] }
  }
  const rec = raw as Record<string, unknown>
  const capturePreview = typeof rec.capturePreview === 'boolean' ? rec.capturePreview : false
  const previewExpiresAt =
    capturePreview &&
    typeof rec.previewExpiresAt === 'string' &&
    !Number.isNaN(Date.parse(rec.previewExpiresAt))
      ? rec.previewExpiresAt
      : null
  return {
    retentionDays: parseRetentionDays(rec.retentionDays),
    capturePreview,
    previewExpiresAt,
    pricing: normalizePricingRules(rec.pricing),
  }
}

export function isPreviewCaptureActive(
  config: StoredModelUsageConfig,
  nowMs: number = Date.now(),
): boolean {
  if (!config.capturePreview) return false
  if (!config.previewExpiresAt) return true
  const expiresMs = Date.parse(config.previewExpiresAt)
  return Number.isFinite(expiresMs) && expiresMs > nowMs
}

export function toPublicModelUsageConfig(
  config: StoredModelUsageConfig,
  nowMs: number = Date.now(),
): ModelUsageConfigResponse {
  const active = isPreviewCaptureActive(config, nowMs)
  return {
    retentionDays: config.retentionDays,
    capturePreview: active,
    previewExpiresAt: active ? config.previewExpiresAt : null,
    pricing: config.pricing,
  }
}

export async function loadModelUsageConfig(db: Db | Tx): Promise<StoredModelUsageConfig> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, MODEL_USAGE_CONFIG_SETTING_KEY))
    .limit(1)
  return parseStoredModelUsageConfig(row?.value)
}

export async function saveModelUsageConfig(
  db: Db,
  patch: UpdateModelUsageConfigRequest,
): Promise<ModelUsageConfigResponse> {
  const now = await databaseNow(db)
  const current = await loadModelUsageConfig(db)

  const retentionDays = patch.retentionDays ?? current.retentionDays
  const capturePreview =
    patch.capturePreview !== undefined
      ? patch.capturePreview
      : isPreviewCaptureActive(current, now.getTime())
  let previewExpiresAt: string | null = capturePreview ? current.previewExpiresAt : null

  if (!capturePreview) {
    previewExpiresAt = null
  } else if (patch.previewHours !== undefined) {
    previewExpiresAt =
      patch.previewHours === null
        ? null
        : new Date(now.getTime() + patch.previewHours * 3_600_000).toISOString()
  } else if (previewExpiresAt !== null) {
    const prevExpMs = Date.parse(previewExpiresAt)
    if (!Number.isFinite(prevExpMs) || prevExpMs <= now.getTime()) {
      previewExpiresAt = null
    }
  }

  const pricing =
    patch.pricing !== undefined ? normalizePricingRules(patch.pricing) : current.pricing

  const next: StoredModelUsageConfig = {
    retentionDays,
    capturePreview,
    previewExpiresAt,
    pricing,
  }

  await db
    .insert(settings)
    .values({ key: MODEL_USAGE_CONFIG_SETTING_KEY, value: next, updatedAt: sql`now()` })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: next, updatedAt: sql`now()` },
    })

  return toPublicModelUsageConfig(next, now.getTime())
}

// 仅提取协议后的 host（含非常规端口），剥离认证信息、路径与查询参数，避免网关 URL 中带密钥泄露
export function extractBaseUrlHost(baseUrl: string): string {
  const trimmed = baseUrl.trim()
  if (!trimmed) return ''
  try {
    return new URL(trimmed).host.slice(0, 255)
  } catch {
    const noScheme = trimmed.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '')
    const hostPort = (noScheme.split(/[/?#]/)[0] ?? '').replace(/^[^@]*@/, '')
    return hostPort.slice(0, 255)
  }
}

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi
const BEARER_AUTH_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi
const URL_CREDENTIALS_RE = /\b([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^:\s/@"'<>]+):([^@\s/"'<>]+)@/g
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g
const PROVIDER_KEY_RE =
  /\b(?:sk-(?:proj-|ant-|or-v1-|live-|test-)?[A-Za-z0-9_-]{12,}|kioku_[A-Za-z0-9_-]{8,}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,})\b/g // lint-comments: allow
const HEADER_SECRET_RE =
  /(?<![a-z0-9_])((?:x-api-key|api[_-]?key|authorization|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret|set-cookie|cookie)["']?\s*[:=]\s*["']?)(?!Bearer\b|Basic\b|\[REDACTED)([^\s"',;}{&]{6,})/gi

export function redactSecrets(text: string): string {
  return text
    .replace(PEM_PRIVATE_KEY_RE, '[REDACTED_PRIVATE_KEY]')
    .replace(URL_CREDENTIALS_RE, '$1[REDACTED]:[REDACTED]@')
    .replace(BEARER_AUTH_RE, '$1 [REDACTED]')
    .replace(JWT_RE, '[REDACTED_JWT]')
    .replace(PROVIDER_KEY_RE, '[REDACTED_KEY]')
    .replace(HEADER_SECRET_RE, '$1[REDACTED]')
}

function clipCodePoints(text: string, maxChars: number): string {
  const chars = [...text]
  if (chars.length <= maxChars) return text
  return `${chars.slice(0, Math.max(0, maxChars - 1)).join('')}…`
}

export function sanitizeErrorMessage(raw: string | null | undefined): string | null {
  if (!raw) return null
  const cleaned = redactSecrets(raw).replace(/\s+/g, ' ').trim()
  if (!cleaned) return null
  return clipCodePoints(cleaned, MAX_ERROR_MESSAGE_CHARS)
}

function clipUtf8Bytes(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return { text, truncated: false }
  }
  const ellipsis = '…'
  const ellipsisBytes = Buffer.byteLength(ellipsis, 'utf8')
  const limit = Math.max(0, maxBytes - ellipsisBytes)
  let used = 0
  const out: string[] = []
  for (const ch of text) {
    const size = Buffer.byteLength(ch, 'utf8')
    if (used + size > limit) break
    out.push(ch)
    used += size
  }
  return { text: out.join('') + (limit > 0 ? ellipsis : ''), truncated: true }
}

export function buildSanitizedPreview(raw: {
  input: string
  output: string | null
}): ModelPayloadPreview {
  const cleanInput = redactSecrets(raw.input).trim()
  const cleanOutput = raw.output !== null ? redactSecrets(raw.output).trim() : null

  const jsonOverhead = 96
  const totalBudget = MAX_PREVIEW_JSON_BYTES - jsonOverhead
  const inputBudget = cleanOutput !== null ? Math.floor(totalBudget * 0.6) : totalBudget
  const outputBudget = cleanOutput !== null ? totalBudget - inputBudget : 0

  let inClipped = clipUtf8Bytes(cleanInput, inputBudget)
  let outClipped =
    cleanOutput !== null
      ? clipUtf8Bytes(cleanOutput, outputBudget)
      : { text: null, truncated: false }

  let preview: ModelPayloadPreview = {
    inputPreview: inClipped.text,
    outputPreview: outClipped.text,
    truncated: inClipped.truncated || outClipped.truncated,
  }

  // 考虑 JSON 转义可能放大字节数，二次收敛确保最终 JSON 体积严格不超过 2KB
  let shrinkBudget = totalBudget
  while (
    Buffer.byteLength(JSON.stringify(preview), 'utf8') > MAX_PREVIEW_JSON_BYTES &&
    shrinkBudget > 128
  ) {
    shrinkBudget = Math.floor(shrinkBudget * 0.8)
    const nextIn = cleanOutput !== null ? Math.floor(shrinkBudget * 0.6) : shrinkBudget
    const nextOut = cleanOutput !== null ? shrinkBudget - nextIn : 0
    inClipped = clipUtf8Bytes(cleanInput, nextIn)
    outClipped =
      cleanOutput !== null ? clipUtf8Bytes(cleanOutput, nextOut) : { text: null, truncated: false }
    preview = {
      inputPreview: inClipped.text,
      outputPreview: outClipped.text,
      truncated: true,
    }
  }
  return preview
}

// 将十进制「每百万 token 单价」无浮点漂移地转换为 BigInt 定点数（精度 10^-6）
export function decimalRateToScaledBigInt(rate: number): bigint {
  if (!Number.isFinite(rate) || rate <= 0) return 0n
  const fixed = rate.toFixed(6)
  const dot = fixed.indexOf('.')
  const intPart = dot >= 0 ? fixed.slice(0, dot) : fixed
  const fracPart =
    dot >= 0
      ? fixed
          .slice(dot + 1)
          .padEnd(6, '0')
          .slice(0, 6)
      : '000000'
  return BigInt(intPart) * COST_RATE_SCALE + BigInt(fracPart)
}

export function findPricingRule(
  pricing: readonly ModelPricingRule[],
  modelKind: ModelKind,
  requestedModel: string,
  responseModel: string | null,
): ModelPricingRule | null {
  for (const rule of pricing) {
    if (rule.modelKind === modelKind && rule.model === requestedModel) return rule
  }
  if (responseModel && responseModel !== requestedModel) {
    for (const rule of pricing) {
      if (rule.modelKind === modelKind && rule.model === responseModel) return rule
    }
  }
  return null
}

// 以 BigInt 定点运算按调用时点单价快照计算微元费用（10^-6 币种单位），避免浮点累计误差
export function estimateCallCostMicros(
  pricing: readonly ModelPricingRule[],
  input: {
    modelKind: ModelKind
    requestedModel: string
    responseModel: string | null
    promptTokens: number | null
    completionTokens: number | null
    totalTokens: number | null
    cachedPromptTokens: number | null
  },
): { estimatedCostMicros: number | null; costCurrency: ModelCostCurrency | null } {
  const rule = findPricingRule(pricing, input.modelKind, input.requestedModel, input.responseModel)
  if (!rule) return { estimatedCostMicros: null, costCurrency: null }

  const inputRate = decimalRateToScaledBigInt(rule.inputPerMillion)

  if (input.modelKind === 'embedding') {
    const tokens = input.promptTokens ?? input.totalTokens
    if (tokens === null) return { estimatedCostMicros: null, costCurrency: null }
    const scaled = BigInt(Math.max(0, tokens)) * inputRate
    const micros = (scaled + COST_HALF_ROUND) / COST_RATE_SCALE
    const clamped =
      micros > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(micros)
    return { estimatedCostMicros: clamped, costCurrency: rule.currency }
  }

  const cachedRate = decimalRateToScaledBigInt(rule.cachedInputPerMillion ?? rule.inputPerMillion)
  const outputRate = decimalRateToScaledBigInt(rule.outputPerMillion ?? 0)

  if (input.promptTokens === null && input.completionTokens === null) {
    return { estimatedCostMicros: null, costCurrency: null }
  }
  if (input.promptTokens === null && (inputRate > 0n || cachedRate > 0n)) {
    return { estimatedCostMicros: null, costCurrency: null }
  }
  if (input.completionTokens === null && outputRate > 0n) {
    return { estimatedCostMicros: null, costCurrency: null }
  }

  const prompt = Math.max(0, input.promptTokens ?? 0)
  const cached = Math.min(prompt, Math.max(0, input.cachedPromptTokens ?? 0))
  const nonCached = Math.max(0, prompt - cached)
  const completion = Math.max(0, input.completionTokens ?? 0)

  const scaled =
    BigInt(nonCached) * inputRate + BigInt(cached) * cachedRate + BigInt(completion) * outputRate
  const micros = (scaled + COST_HALF_ROUND) / COST_RATE_SCALE
  const clamped =
    micros > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(micros)
  return { estimatedCostMicros: clamped, costCurrency: rule.currency }
}

interface BufferedCallRecord {
  event: ModelCallTelemetryEvent
  rawPreview: { input: string; output: string | null } | null
}

interface DailyDelta {
  dayUtc: string
  modelKind: ModelKind
  requestedModel: string
  purpose: ModelCallPurpose
  costCurrency: string
  callCount: number
  okCount: number
  errorCount: number
  cancelledCount: number
  usageReportedCount: number
  promptTokens: number
  completionTokens: number
  cachedPromptTokens: number
  cacheWriteTokens: number
  reasoningTokens: number
  totalTokens: number
  totalDurationMs: number
  estimatedCostMicros: number
}

export interface ModelCallRecorderOptions {
  maxBuffer?: number | undefined
  batchSize?: number | undefined
  flushIntervalMs?: number | undefined
  configCacheTtlMs?: number | undefined
  attach?: boolean | undefined
  onError?: ((err: unknown) => void) | undefined
}

// 按 Db 实例关联记录器，严禁进程级全局单例，确保并行多库集成测试与服务生命周期完全隔离
const dbRecorders = new WeakMap<object, ModelCallRecorder>()

export function attachModelCallRecorder(db: Db, recorder: ModelCallRecorder): void {
  dbRecorders.set(db, recorder)
}

export function detachModelCallRecorder(db: Db, recorder?: ModelCallRecorder): void {
  if (!recorder || dbRecorders.get(db) === recorder) {
    dbRecorders.delete(db)
  }
}

export function getModelCallRecorder(db: Db | Tx): ModelCallRecorder | undefined {
  return dbRecorders.get(db)
}

export class ModelCallRecorder {
  private readonly db: Db
  private readonly maxBuffer: number
  private readonly batchSize: number
  private readonly flushIntervalMs: number
  private readonly configCacheTtlMs: number
  private readonly onError: ((err: unknown) => void) | undefined
  private readonly buffer: BufferedCallRecord[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private inflightFlush: Promise<void> | null = null
  private cachedConfig: { value: StoredModelUsageConfig; expiresAt: number } | null = null
  private lastErrorLogAt = 0
  private stopped = false

  readonly handler = (event: ModelCallTelemetryEvent): void => {
    this.record(event)
  }

  constructor(db: Db, options: ModelCallRecorderOptions = {}) {
    this.db = db
    this.maxBuffer = Math.max(1, options.maxBuffer ?? DEFAULT_MAX_BUFFER)
    this.batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE)
    this.flushIntervalMs = Math.max(10, options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS)
    this.configCacheTtlMs = Math.max(0, options.configCacheTtlMs ?? DEFAULT_CONFIG_CACHE_TTL_MS)
    this.onError = options.onError
    if (options.attach !== false) {
      attachModelCallRecorder(db, this)
    }
  }

  get pendingCount(): number {
    return this.buffer.length
  }

  invalidateConfigCache(): void {
    this.cachedConfig = null
  }

  record(event: ModelCallTelemetryEvent): void {
    if (this.stopped) return
    try {
      const cached = this.cachedConfig
      const skipPreview =
        cached !== null &&
        cached.expiresAt > Date.now() &&
        !isPreviewCaptureActive(cached.value, Date.now())
      const rawPreview = !skipPreview && event.buildPreview ? event.buildPreview() : null

      if (this.buffer.length >= this.maxBuffer) {
        this.buffer.shift()
      }
      this.buffer.push({ event, rawPreview })

      if (this.buffer.length >= this.batchSize) {
        this.clearTimer()
        void this.flush()
      } else if (!this.timer) {
        this.timer = setTimeout(() => {
          this.timer = null
          void this.flush()
        }, this.flushIntervalMs)
        this.timer.unref?.()
      }
    } catch (err) {
      this.reportError(err)
    }
  }

  async flush(): Promise<void> {
    this.clearTimer()
    if (this.inflightFlush) {
      await this.inflightFlush
      if (this.buffer.length === 0) return
    }
    const run = this.drainBuffer()
    this.inflightFlush = run
    try {
      await run
    } finally {
      if (this.inflightFlush === run) this.inflightFlush = null
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.clearTimer()
    detachModelCallRecorder(this.db, this)
    await this.flush()
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private reportError(err: unknown): void {
    if (this.onError) {
      try {
        this.onError(err)
      } catch {
        // 隔离错误回调自身异常
      }
      return
    }
    const now = Date.now()
    if (now - this.lastErrorLogAt >= ERROR_LOG_THROTTLE_MS) {
      this.lastErrorLogAt = now
      console.warn('写入模型调用日志失败（已忽略，不影响主流程）', loggableError(err))
    }
  }

  private async getConfig(): Promise<StoredModelUsageConfig> {
    const now = Date.now()
    if (this.cachedConfig && this.cachedConfig.expiresAt > now) {
      return this.cachedConfig.value
    }
    const loaded = await loadModelUsageConfig(this.db)
    if (this.configCacheTtlMs > 0) {
      this.cachedConfig = { value: loaded, expiresAt: now + this.configCacheTtlMs }
    }
    return loaded
  }

  private async drainBuffer(): Promise<void> {
    while (this.buffer.length > 0) {
      const batch = this.buffer.splice(0, MAX_TX_BATCH)
      try {
        const config = await this.getConfig()
        await this.persistBatch(batch, config)
      } catch (err) {
        this.reportError(err)
        // 发生数据库故障时中止本轮循环，避免死循环重试拖垮主流程
        break
      }
    }
  }

  private async persistBatch(
    batch: readonly BufferedCallRecord[],
    config: StoredModelUsageConfig,
  ): Promise<void> {
    await withTx(this.db, async (tx, now) => {
      const dayUtc = now.toISOString().slice(0, 10)
      const previewActive = isPreviewCaptureActive(config, now.getTime())
      const logRows: (typeof modelCallLogs.$inferInsert)[] = []
      const dailyMap = new Map<string, DailyDelta>()

      for (const item of batch) {
        const e = item.event
        const purpose: ModelCallPurpose = e.context?.purpose ?? 'model_test'
        const triggerSource = e.context?.triggerSource ?? 'system'
        const cost = estimateCallCostMicros(config.pricing, {
          modelKind: e.modelKind,
          requestedModel: e.requestedModel,
          responseModel: e.responseModel,
          promptTokens: e.promptTokens,
          completionTokens: e.completionTokens,
          totalTokens: e.totalTokens,
          cachedPromptTokens: e.cachedPromptTokens,
        })

        const entryIds = e.context?.entryIds?.length ? [...new Set(e.context.entryIds)] : null
        const entryShortIds = e.context?.entryShortIds?.length
          ? [...new Set(e.context.entryShortIds.map((s) => s.toLowerCase()))]
          : null

        const payloadPreview =
          previewActive && item.rawPreview ? buildSanitizedPreview(item.rawPreview) : null

        logRows.push({
          modelKind: e.modelKind,
          purpose,
          subStage: e.context?.subStage ?? null,
          triggerSource,
          taskKind: e.taskKind,
          baseUrlHost: extractBaseUrlHost(e.baseUrl),
          requestedModel: e.requestedModel,
          responseModel: e.responseModel,
          upstreamRequestId: e.upstreamRequestId,
          reasoningEffort: e.reasoningEffort,
          reasoningFallback: e.reasoningFallback,
          isStream: e.isStream,
          status: e.status,
          httpStatus: e.httpStatus,
          errorCategory: e.errorCategory,
          errorMessage: sanitizeErrorMessage(e.errorMessage),
          attemptCount: Math.max(1, e.attemptCount),
          retryAttempts: e.attemptCount > 1 && e.retryAttempts?.length ? e.retryAttempts : null,
          durationMs: Math.max(0, Math.round(e.durationMs)),
          ttftMs: e.ttftMs !== null ? Math.max(0, Math.round(e.ttftMs)) : null,
          finishReason: e.finishReason,
          usageStatus: e.usageStatus,
          promptTokens: e.promptTokens,
          completionTokens: e.completionTokens,
          totalTokens: e.totalTokens,
          cachedPromptTokens: e.cachedPromptTokens,
          cacheWriteTokens: e.cacheWriteTokens,
          reasoningTokens: e.reasoningTokens,
          inputCount: Math.max(0, e.inputCount),
          inputChars: Math.max(0, e.inputChars),
          outputChars: Math.max(0, e.outputChars),
          estimatedCostMicros: cost.estimatedCostMicros,
          costCurrency: cost.costCurrency,
          entryIds,
          entryShortIds,
          dreamRunId: e.context?.dreamRunId ?? null,
          jobId: e.context?.jobId ?? null,
          apiKeyId: e.context?.apiKeyId ?? null,
          payloadPreview,
          createdAt: now,
        })

        // 同一批内先按日汇总主键预聚合，避免单条批量 UPSERT 冲突同一行触发 PG 报错
        const currencyKey = cost.costCurrency ?? ''
        const dailyKey = `${dayUtc}\0${e.modelKind}\0${e.requestedModel}\0${purpose}\0${currencyKey}`
        let agg = dailyMap.get(dailyKey)
        if (!agg) {
          agg = {
            dayUtc,
            modelKind: e.modelKind,
            requestedModel: e.requestedModel,
            purpose,
            costCurrency: currencyKey,
            callCount: 0,
            okCount: 0,
            errorCount: 0,
            cancelledCount: 0,
            usageReportedCount: 0,
            promptTokens: 0,
            completionTokens: 0,
            cachedPromptTokens: 0,
            cacheWriteTokens: 0,
            reasoningTokens: 0,
            totalTokens: 0,
            totalDurationMs: 0,
            estimatedCostMicros: 0,
          }
          dailyMap.set(dailyKey, agg)
        }
        agg.callCount += 1
        if (e.status === 'ok') agg.okCount += 1
        else if (e.status === 'cancelled') agg.cancelledCount += 1
        else agg.errorCount += 1
        if (e.usageStatus !== 'missing') agg.usageReportedCount += 1
        agg.promptTokens += e.promptTokens ?? 0
        agg.completionTokens += e.completionTokens ?? 0
        agg.cachedPromptTokens += e.cachedPromptTokens ?? 0
        agg.cacheWriteTokens += e.cacheWriteTokens ?? 0
        agg.reasoningTokens += e.reasoningTokens ?? 0
        agg.totalTokens += e.totalTokens ?? 0
        agg.totalDurationMs += Math.max(0, Math.round(e.durationMs))
        agg.estimatedCostMicros += cost.estimatedCostMicros ?? 0
      }

      if (logRows.length) {
        await tx.insert(modelCallLogs).values(logRows)
      }

      // 固定主键顺序执行批量 UPSERT，防止并发刷盘交叉加锁触发死锁
      const dailyRows = [...dailyMap.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, row]) => row)
      if (dailyRows.length) {
        await tx
          .insert(modelUsageDaily)
          .values(
            dailyRows.map((d) => ({
              ...d,
              updatedAt: now,
            })),
          )
          .onConflictDoUpdate({
            target: [
              modelUsageDaily.dayUtc,
              modelUsageDaily.modelKind,
              modelUsageDaily.requestedModel,
              modelUsageDaily.purpose,
              modelUsageDaily.costCurrency,
            ],
            set: {
              callCount: sql`${modelUsageDaily.callCount} + excluded.call_count`,
              okCount: sql`${modelUsageDaily.okCount} + excluded.ok_count`,
              errorCount: sql`${modelUsageDaily.errorCount} + excluded.error_count`,
              cancelledCount: sql`${modelUsageDaily.cancelledCount} + excluded.cancelled_count`,
              usageReportedCount: sql`${modelUsageDaily.usageReportedCount} + excluded.usage_reported_count`,
              promptTokens: sql`${modelUsageDaily.promptTokens} + excluded.prompt_tokens`,
              completionTokens: sql`${modelUsageDaily.completionTokens} + excluded.completion_tokens`,
              cachedPromptTokens: sql`${modelUsageDaily.cachedPromptTokens} + excluded.cached_prompt_tokens`,
              cacheWriteTokens: sql`${modelUsageDaily.cacheWriteTokens} + excluded.cache_write_tokens`,
              reasoningTokens: sql`${modelUsageDaily.reasoningTokens} + excluded.reasoning_tokens`,
              totalTokens: sql`${modelUsageDaily.totalTokens} + excluded.total_tokens`,
              totalDurationMs: sql`${modelUsageDaily.totalDurationMs} + excluded.total_duration_ms`,
              estimatedCostMicros: sql`${modelUsageDaily.estimatedCostMicros} + excluded.estimated_cost_micros`,
              updatedAt: now,
            },
          })
      }
    })
  }
}
