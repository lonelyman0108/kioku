import { DEFAULT_LOCALE, type Locale, type ReasoningEffort } from '@kioku/contracts'

import { t } from '../i18n'
import {
  abortableSleep,
  chatComplete,
  ModelClientError,
  resolveEffectiveReasoningEffort,
  type ChatCompleteOptions,
  type ChatMessage,
  type ChatResult,
  type ModelConnection,
} from '../models/client'

export const RATE_LIMIT_COOLDOWN_FALLBACK_MS = 5_000
const QUOTA_CIRCUIT_BREAKER_THRESHOLD = 3
const LENGTH_OR_TIMEOUT_CIRCUIT_BREAKER_THRESHOLD = 3

export type FatalUpstreamCategory = 'auth' | 'not_found' | 'quota'

export class BatchResilienceGuard {
  private cooldownUntil = 0
  private throttled = false
  private consecutiveQuotaErrors = 0
  private consecutiveLengthOrTimeoutErrors = 0
  private sawQuotaError = false
  private lastQuotaMessage: string | null = null
  fatalCategory: FatalUpstreamCategory | null = null
  abortedReason: string | null = null
  private readonly cooldownFallbackMs: number
  readonly locale: Locale

  constructor(
    cooldownFallbackMs = RATE_LIMIT_COOLDOWN_FALLBACK_MS,
    locale: Locale = DEFAULT_LOCALE,
  ) {
    this.cooldownFallbackMs = cooldownFallbackMs
    this.locale = locale
  }

  get isThrottled(): boolean {
    return this.throttled
  }

  get isAborted(): boolean {
    return this.abortedReason !== null
  }

  // 鉴权失效、模型不存在、连续额度熔断，或整批零成功且命中额度不足时，均判定为上游致命故障
  isQueueFatalAbort(succeededCount: number): boolean {
    return this.fatalCategory !== null || (this.sawQuotaError && succeededCount === 0)
  }

  queueFatalReason(succeededCount: number): string | null {
    if (!this.isQueueFatalAbort(succeededCount)) return null
    return this.abortedReason ?? this.lastQuotaMessage
  }

  recordSuccess(): void {
    this.consecutiveQuotaErrors = 0
    this.consecutiveLengthOrTimeoutErrors = 0
  }

  recordRateLimit(err: ModelClientError): void {
    this.throttled = true
    const waitMs = Math.min(60_000, Math.max(10, err.retryAfterMs ?? this.cooldownFallbackMs))
    this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + waitMs)
  }

  recordFailure(err: unknown): void {
    if (!(err instanceof ModelClientError)) return
    if (err.category === 'rate_limit' || err.category === 'server') {
      this.consecutiveLengthOrTimeoutErrors = 0
      this.recordRateLimit(err)
      return
    }
    if (err.category === 'auth' || err.category === 'not_found') {
      this.fatalCategory ??= err.category
      this.abortedReason ??= err.message.slice(0, 300)
      return
    }
    if (err.category === 'quota') {
      this.consecutiveLengthOrTimeoutErrors = 0
      this.sawQuotaError = true
      this.lastQuotaMessage ??= err.message.slice(0, 300)
      this.consecutiveQuotaErrors++
      if (this.consecutiveQuotaErrors >= QUOTA_CIRCUIT_BREAKER_THRESHOLD) {
        this.fatalCategory ??= 'quota'
        this.abortedReason ??= t(this.locale, 'agent.dream.quotaCircuitBreak', {
          count: this.consecutiveQuotaErrors,
        })
      }
      return
    }
    if (err.category === 'length_limit' || err.category === 'timeout') {
      this.consecutiveQuotaErrors = 0
      this.consecutiveLengthOrTimeoutErrors++
      if (this.consecutiveLengthOrTimeoutErrors >= LENGTH_OR_TIMEOUT_CIRCUIT_BREAKER_THRESHOLD) {
        this.abortedReason ??= t(this.locale, 'agent.dream.lengthTimeoutCircuitBreak', {
          count: this.consecutiveLengthOrTimeoutErrors,
        })
      }
      return
    }
    this.consecutiveQuotaErrors = 0
    this.consecutiveLengthOrTimeoutErrors = 0
  }

  async waitIfCooling(signal?: AbortSignal): Promise<void> {
    while (!this.isAborted && !signal?.aborted) {
      const remaining = this.cooldownUntil - Date.now()
      if (remaining <= 0) break
      await abortableSleep(remaining, signal, this.locale)
    }
  }
}

export function isTimeoutAbortSignal(signal: AbortSignal | undefined): boolean {
  return Boolean(
    signal?.aborted && signal.reason instanceof Error && signal.reason.name === 'TimeoutError',
  )
}

export type DreamChatTask = 'standard' | 'tidy' | 'repair_json'

export interface DreamRetryGuardLike {
  readonly isAborted: boolean
  waitIfCooling(signal?: AbortSignal): Promise<void>
  recordRateLimit?(err: ModelClientError): void
}

export interface DreamSubcallBudgetLike {
  used: number
  readonly max: number
}

// 思考等级遇 length_limit 时自动降一档，避免高思考档耗尽输出预算引发拆批雪崩
export function stepDownReasoningEffort(effort: ReasoningEffort): ReasoningEffort | null {
  switch (effort) {
    case 'max':
      return 'high'
    case 'xhigh':
      return 'high'
    case 'high':
      return 'medium'
    default:
      return null
  }
}

// 按整理任务类型与思考等级分配显式输出上限，兼顾思考预算并规避上游静默小默认截断
export function resolveDreamTaskMaxTokens(task: DreamChatTask, effort: ReasoningEffort): number {
  if (task === 'repair_json') {
    return effort === 'high' || effort === 'xhigh' || effort === 'max' ? 16_384 : 12_288
  }
  switch (effort) {
    case 'max':
    case 'xhigh':
    case 'high':
      return 24_576
    case 'medium':
    case 'default':
      return 16_384
    case 'low':
    case 'minimal':
    case 'off':
      return 12_288
  }
}

export interface CallDreamChatOptions extends Omit<ChatCompleteOptions, 'maxTokens'> {
  task: DreamChatTask
  maxTokens?: number | undefined
  maxStepDowns?: number | undefined
  guard?: DreamRetryGuardLike | undefined
  subcallBudget?: DreamSubcallBudgetLike | undefined
  canStepDown?: (() => boolean) | undefined
  onStepDown?:
    | ((info: { from: ReasoningEffort; to: ReasoningEffort; error: ModelClientError }) => void)
    | undefined
  onAnyRetry?: (() => void) | undefined
}

export async function callDreamChat(
  conn: ModelConnection,
  messages: readonly ChatMessage[],
  options: CallDreamChatOptions,
): Promise<ChatResult> {
  const {
    task,
    maxTokens: explicitMaxTokens,
    maxStepDowns = 2,
    guard,
    subcallBudget,
    canStepDown,
    onStepDown,
    onAnyRetry,
    onRetry,
    ...restChatOptions
  } = options

  let currentEffort = resolveEffectiveReasoningEffort(conn, restChatOptions)
  const taskMaxTokens = explicitMaxTokens ?? resolveDreamTaskMaxTokens(task, currentEffort)
  let explicitEffortOverride: ReasoningEffort | undefined = restChatOptions.reasoningEffort
  let stepDownsUsed = 0

  for (;;) {
    const attemptOptions: ChatCompleteOptions = {
      ...restChatOptions,
      maxTokens: taskMaxTokens,
      ...(explicitEffortOverride !== undefined ? { reasoningEffort: explicitEffortOverride } : {}),
      onRetry: (info) => {
        onAnyRetry?.()
        if (info.error.category === 'rate_limit' || info.error.category === 'server') {
          guard?.recordRateLimit?.(info.error)
        }
        onRetry?.(info)
      },
    }

    try {
      return await chatComplete(conn, messages, attemptOptions)
    } catch (err) {
      const budgetAllows = !subcallBudget || subcallBudget.used < subcallBudget.max
      if (
        !(err instanceof ModelClientError) ||
        err.category !== 'length_limit' ||
        options.signal?.aborted ||
        guard?.isAborted ||
        stepDownsUsed >= maxStepDowns ||
        !budgetAllows ||
        (canStepDown && !canStepDown())
      ) {
        throw err
      }
      const nextEffort = stepDownReasoningEffort(currentEffort)
      if (!nextEffort) {
        throw err
      }
      stepDownsUsed++
      if (subcallBudget) subcallBudget.used++
      onStepDown?.({ from: currentEffort, to: nextEffort, error: err })
      onAnyRetry?.()
      if (guard) {
        await guard.waitIfCooling(options.signal)
        if (options.signal?.aborted || guard.isAborted) {
          throw err
        }
      }
      currentEffort = nextEffort
      explicitEffortOverride = nextEffort
    }
  }
}
