import {
  Agent as HttpAgent,
  request as httpRequest,
  type ClientRequest,
  type IncomingMessage,
} from 'node:http'
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https'
import type { Socket } from 'node:net'
import { Readable } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'

export const MODEL_HTTP_KEEP_ALIVE_MS = 60_000
export const DEFAULT_EMBED_HEDGE_DELAY_MS = 1_200
export const DEFAULT_SSE_IDLE_TIMEOUT_MS = 45_000
export const MAX_DEFAULT_SSE_IDLE_TIMEOUT_MS = 120_000

const MAX_POOL_SOCKETS = 16
const MAX_POOL_FREE_SOCKETS = 8
const MAX_REDIRECTS = 3
const RETRY_AFTER_MAX_MS = 60_000
const STALE_SOCKET_ERROR_CODES = new Set(['ECONNRESET', 'EPIPE', 'ECONNABORTED'])
const NATIVE_GLOBAL_FETCH = globalThis.fetch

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

const idleTimers = new WeakMap<Socket, ReturnType<typeof setTimeout>>()
const closeHookedSockets = new WeakSet<Socket>()

function clearIdleTimer(socket: Socket): void {
  const timer = idleTimers.get(socket)
  if (timer !== undefined) {
    clearTimeout(timer)
    idleTimers.delete(socket)
  }
}

function scheduleIdleEviction(socket: Socket, ttlMs: number): void {
  clearIdleTimer(socket)
  if (!closeHookedSockets.has(socket)) {
    closeHookedSockets.add(socket)
    socket.once('close', () => clearIdleTimer(socket))
  }
  const timer = setTimeout(() => {
    idleTimers.delete(socket)
    if (!socket.destroyed) socket.destroy()
  }, ttlMs)
  timer.unref()
  idleTimers.set(socket, timer)
}

class KeepAliveHttpAgent extends HttpAgent {
  override keepSocketAlive(socket: Socket): void {
    const kept = super.keepSocketAlive(socket) as unknown as boolean
    if (kept !== false) scheduleIdleEviction(socket, MODEL_HTTP_KEEP_ALIVE_MS)
    return kept as unknown as void
  }

  override reuseSocket(socket: Socket, req: ClientRequest): void {
    clearIdleTimer(socket)
    super.reuseSocket(socket, req)
  }
}

class KeepAliveHttpsAgent extends HttpsAgent {
  override keepSocketAlive(socket: Socket): void {
    const kept = super.keepSocketAlive(socket) as unknown as boolean
    if (kept !== false) scheduleIdleEviction(socket, MODEL_HTTP_KEEP_ALIVE_MS)
    return kept as unknown as void
  }

  override reuseSocket(socket: Socket, req: ClientRequest): void {
    clearIdleTimer(socket)
    super.reuseSocket(socket, req)
  }
}

let sharedHttpAgent: KeepAliveHttpAgent | null = null
let sharedHttpsAgent: KeepAliveHttpsAgent | null = null

function getHttpAgent(): KeepAliveHttpAgent {
  sharedHttpAgent ??= new KeepAliveHttpAgent({
    keepAlive: true,
    keepAliveMsecs: MODEL_HTTP_KEEP_ALIVE_MS,
    maxSockets: MAX_POOL_SOCKETS,
    maxFreeSockets: MAX_POOL_FREE_SOCKETS,
    scheduling: 'lifo',
  })
  return sharedHttpAgent
}

function getHttpsAgent(): KeepAliveHttpsAgent {
  sharedHttpsAgent ??= new KeepAliveHttpsAgent({
    keepAlive: true,
    keepAliveMsecs: MODEL_HTTP_KEEP_ALIVE_MS,
    maxSockets: MAX_POOL_SOCKETS,
    maxFreeSockets: MAX_POOL_FREE_SOCKETS,
    scheduling: 'lifo',
  })
  return sharedHttpsAgent
}

export function resetModelHttpPool(): void {
  sharedHttpAgent?.destroy()
  sharedHttpsAgent?.destroy()
  sharedHttpAgent = null
  sharedHttpsAgent = null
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

function isStaleReusedSocketError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const code = (err as NodeJS.ErrnoException).code
  if (typeof code === 'string' && STALE_SOCKET_ERROR_CODES.has(code)) return true
  return err.message === 'socket hang up'
}

function wrapNetworkError(err: unknown): unknown {
  if (err instanceof Error && typeof (err as NodeJS.ErrnoException).code === 'string') {
    return new TypeError('fetch failed', { cause: err })
  }
  return err
}

function toWebHeaders(raw: IncomingMessage['headers']): Headers {
  const headers = new Headers()
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item)
    } else {
      headers.set(key, value)
    }
  }
  return headers
}

function maybeDecompress(
  res: IncomingMessage,
  headers: Headers,
): { stream: Readable; decompressed: boolean } {
  const encoding = (headers.get('content-encoding') ?? '').trim().toLowerCase()
  if (!encoding || encoding === 'identity') {
    return { stream: res, decompressed: false }
  }
  let decoder: Readable | null = null
  if (encoding === 'gzip' || encoding === 'x-gzip') {
    decoder = res.pipe(createGunzip())
  } else if (encoding === 'deflate') {
    decoder = res.pipe(createInflate())
  } else if (encoding === 'br') {
    decoder = res.pipe(createBrotliDecompress())
  }
  if (!decoder) {
    return { stream: res, decompressed: false }
  }
  headers.delete('content-encoding')
  headers.delete('content-length')
  res.once('error', (err) => {
    if (!decoder.destroyed) decoder.destroy(err)
  })
  decoder.once('close', () => {
    if (!res.complete && !res.destroyed) res.destroy()
  })
  return { stream: decoder, decompressed: true }
}

export interface PooledFetchInit {
  method?: string | undefined
  headers?: Record<string, string> | undefined
  body?: string | undefined
  signal?: AbortSignal | undefined
  fetch?: typeof fetch | undefined
}

function toStandardRequestInit(init: PooledFetchInit): RequestInit {
  return {
    ...(init.method !== undefined ? { method: init.method } : {}),
    ...(init.headers !== undefined ? { headers: init.headers } : {}),
    ...(init.body !== undefined ? { body: init.body } : {}),
    ...(init.signal !== undefined ? { signal: init.signal } : {}),
  }
}

function stripCrossOriginAuth(
  headers: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!headers) return undefined
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'authorization') continue
    out[key] = value
  }
  return out
}

function sendNodeHttpRequest(
  parsedUrl: URL,
  init: PooledFetchInit,
  redirectCount: number,
  staleRetries: number,
): Promise<Response> {
  if (init.signal?.aborted) {
    return Promise.reject(abortReasonOf(init.signal))
  }

  const bodyBuf = init.body !== undefined ? Buffer.from(init.body, 'utf8') : null
  const reqHeaders: Record<string, string> = { ...(init.headers ?? {}) }
  if (bodyBuf !== null) {
    const hasContentLength = Object.keys(reqHeaders).some(
      (k) => k.toLowerCase() === 'content-length',
    )
    if (!hasContentLength) {
      reqHeaders['Content-Length'] = String(bodyBuf.byteLength)
    }
  }

  const isHttps = parsedUrl.protocol === 'https:'
  const transport = isHttps ? httpsRequest : httpRequest
  const agent = isHttps ? getHttpsAgent() : getHttpAgent()

  return new Promise<Response>((resolve, reject) => {
    let settled = false
    const fail = (err: unknown) => {
      if (settled) return
      settled = true
      reject(err)
    }

    const req = transport(
      parsedUrl,
      {
        method: init.method ?? 'GET',
        headers: reqHeaders,
        agent,
        ...(init.signal ? { signal: init.signal } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 200
        const location = res.headers.location
        if ((status === 307 || status === 308) && location && redirectCount < MAX_REDIRECTS) {
          res.resume()
          try {
            const nextUrl = new URL(location, parsedUrl)
            const nextInit: PooledFetchInit =
              nextUrl.origin === parsedUrl.origin
                ? init
                : { ...init, headers: stripCrossOriginAuth(init.headers) }
            settled = true
            resolve(sendNodeHttpRequest(nextUrl, nextInit, redirectCount + 1, 0))
            return
          } catch (err) {
            fail(err)
            return
          }
        }

        const headers = toWebHeaders(res.headers)
        const statusText = res.statusMessage ?? ''
        if (status === 204 || status === 205 || status === 304) {
          res.resume()
          settled = true
          resolve(new Response(null, { status, statusText, headers }))
          return
        }

        const { stream } = maybeDecompress(res, headers)
        if (init.signal) {
          const signal = init.signal
          const onAbort = () => {
            const reason = abortReasonOf(signal)
            const err = reason instanceof Error ? reason : undefined
            if (!res.destroyed) res.destroy(err)
            if (stream !== res && !stream.destroyed) stream.destroy(err)
          }
          if (signal.aborted) {
            onAbort()
          } else {
            signal.addEventListener('abort', onAbort, { once: true })
            const detach = () => signal.removeEventListener('abort', onAbort)
            stream.once('close', detach)
            stream.once('end', detach)
          }
        }

        const webBody = Readable.toWeb(stream) as ReadableStream<Uint8Array>
        settled = true
        resolve(new Response(webBody, { status, statusText, headers }))
      },
    )

    req.on('error', (err) => {
      if (settled) return
      if (init.signal?.aborted) {
        fail(abortReasonOf(init.signal))
        return
      }
      if (staleRetries === 0 && req.reusedSocket && isStaleReusedSocketError(err)) {
        settled = true
        resolve(sendNodeHttpRequest(parsedUrl, init, redirectCount, 1))
        return
      }
      fail(wrapNetworkError(err))
    })

    if (bodyBuf !== null) {
      req.end(bodyBuf)
    } else {
      req.end()
    }
  })
}

// 复用长连接池发起模型 HTTP 请求；若调用方注入自定义 fetch 或测试 stub 了全局 fetch 则完全透传
export function pooledFetch(url: string, init: PooledFetchInit = {}): Promise<Response> {
  if (init.fetch) {
    return init.fetch(url, toStandardRequestInit(init))
  }
  if (globalThis.fetch !== NATIVE_GLOBAL_FETCH || process.env.NODE_USE_ENV_PROXY === '1') {
    return globalThis.fetch(url, toStandardRequestInit(init))
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return globalThis.fetch(url, toStandardRequestInit(init))
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return globalThis.fetch(url, toStandardRequestInit(init))
  }
  return sendNodeHttpRequest(parsed, init, 0, 0)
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
