import { Agent } from 'undici'

export const MODEL_HTTP_KEEP_ALIVE_MS = 60_000
export const MODEL_HTTP_KEEP_ALIVE_MAX_MS = 600_000
export const DEFAULT_EMBED_HEDGE_DELAY_MS = 1_200
export const DEFAULT_SSE_IDLE_TIMEOUT_MS = 45_000
export const MAX_DEFAULT_SSE_IDLE_TIMEOUT_MS = 120_000

const RETRY_AFTER_MAX_MS = 60_000

export const modelHttpDispatcher = new Agent({
  keepAliveTimeout: MODEL_HTTP_KEEP_ALIVE_MS,
  keepAliveMaxTimeout: MODEL_HTTP_KEEP_ALIVE_MAX_MS,
})

export function joinEndpoint(baseUrl: string, suffix: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '')
  return trimmed.endsWith(suffix) ? trimmed : `${trimmed}${suffix}`
}

export function authHeaders(apiKey: string | null): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  return headers
}

export function parseRetryAfterMs(headerValue: string | null): number | null {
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

export async function readErrorDetail(res: Response): Promise<{ detail: string; rawBody: string }> {
  try {
    const rawBody = (await res.text()).slice(0, 1000).trim()
    const detail = rawBody ? `HTTP ${res.status}: ${rawBody.slice(0, 300)}` : `HTTP ${res.status}`
    return { detail, rawBody }
  } catch {
    return { detail: `HTTP ${res.status}`, rawBody: '' }
  }
}

export function combineAbortSignals(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

export function resolveStreamIdleTimeoutMs(
  timeoutMs: number,
  explicitIdleTimeoutMs?: number,
): number {
  if (explicitIdleTimeoutMs !== undefined) {
    return Math.min(explicitIdleTimeoutMs, timeoutMs)
  }
  return Math.max(DEFAULT_SSE_IDLE_TIMEOUT_MS, Math.min(timeoutMs, MAX_DEFAULT_SSE_IDLE_TIMEOUT_MS))
}

function abortReasonOf(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason
  return new DOMException('The operation was aborted.', 'AbortError')
}

export interface PooledFetchInit extends RequestInit {
  fetch?: typeof fetch | undefined
}

// 复用长连接 undici Agent 发起模型 HTTP 请求；显式注入或 stub 的 fetch 会自然忽略 dispatcher 参数
export function pooledFetch(url: string, init: PooledFetchInit = {}): Promise<Response> {
  const { fetch: customFetch, ...requestInit } = init
  const fetchFn = customFetch ?? globalThis.fetch
  const initWithDispatcher: RequestInit = {
    ...requestInit,
    dispatcher: modelHttpDispatcher as unknown as NonNullable<RequestInit['dispatcher']>,
  }
  return fetchFn(url, initWithDispatcher)
}

export interface RunHedgedOptions {
  delayMs: number
  timeoutMs: number
  signal?: AbortSignal | undefined
}

export interface RunHedgedResult<T> {
  value: T
  hedged: boolean
  winner: 'primary' | 'hedge'
}

// 长尾对冲请求：主路超过 delayMs 仍未返回时并发发起 1 个副本，先成功者胜出并立即中止另一路
export async function runHedged<T>(
  runAttempt: (attemptSignal: AbortSignal, isHedge: boolean) => Promise<T>,
  options: RunHedgedOptions,
): Promise<RunHedgedResult<T>> {
  const { delayMs, timeoutMs, signal } = options
  if (delayMs <= 0 || delayMs >= timeoutMs) {
    const attemptSignal = combineAbortSignals(signal, timeoutMs)
    const value = await runAttempt(attemptSignal, false)
    return { value, hedged: false, winner: 'primary' }
  }

  if (signal?.aborted) {
    throw abortReasonOf(signal)
  }

  const deadlineSignal = combineAbortSignals(signal, timeoutMs)
  const primaryCtrl = new AbortController()
  const hedgeCtrl = new AbortController()
  const primarySignal = AbortSignal.any([deadlineSignal, primaryCtrl.signal])
  const hedgeSignal = AbortSignal.any([deadlineSignal, hedgeCtrl.signal])

  return new Promise<RunHedgedResult<T>>((resolve, reject) => {
    let settled = false
    let hedgeStarted = false
    let primaryFailed = false
    let hedgeFailed = false
    let primaryError: unknown
    let hedgeError: unknown
    let timer: ReturnType<typeof setTimeout> | undefined

    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
    }

    const succeed = (value: T, winner: 'primary' | 'hedge') => {
      if (settled) return
      settled = true
      clearTimer()
      if (winner === 'primary') {
        hedgeCtrl.abort()
      } else {
        primaryCtrl.abort()
      }
      resolve({ value, hedged: hedgeStarted, winner })
    }

    const fail = (err: unknown) => {
      if (settled) return
      settled = true
      clearTimer()
      primaryCtrl.abort()
      hedgeCtrl.abort()
      reject(err)
    }

    const launch = (isHedge: boolean) => {
      const attemptSignal = isHedge ? hedgeSignal : primarySignal
      void Promise.resolve()
        .then(() => runAttempt(attemptSignal, isHedge))
        .then(
          (value) => succeed(value, isHedge ? 'hedge' : 'primary'),
          (err) => {
            if (settled) return
            if (isHedge) {
              hedgeFailed = true
              hedgeError = err
              if (primaryFailed) fail(hedgeError ?? primaryError)
            } else {
              primaryFailed = true
              primaryError = err
              if (!hedgeStarted || hedgeFailed) fail(primaryError)
            }
          },
        )
    }

    launch(false)

    timer = setTimeout(() => {
      timer = undefined
      if (settled || primaryFailed || deadlineSignal.aborted) return
      hedgeStarted = true
      launch(true)
    }, delayMs)
  })
}
