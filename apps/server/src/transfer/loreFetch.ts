import { DEFAULT_LOCALE, type Locale } from '@kioku/contracts'

import { t } from '../i18n'
import { MemoryError } from '../memory/errors'

// 由服务端向 Lore 拉取导出（GET /api/backup?action=export）。Token 不保存、不进日志，不跟随重定向
const LORE_FETCH_MAX_BYTES = 128 * 1024 * 1024
const LORE_FETCH_TIMEOUT_MS = 120_000

export interface LoreFetchLimits {
  maxBytes: number
  timeoutMs: number
}

export function loreExportUrl(address: string, locale: Locale = DEFAULT_LOCALE): URL {
  let base: URL
  try {
    base = new URL(address.trim())
  } catch {
    throw new MemoryError(400, t(locale, 'transfer.loreInvalidUrl'))
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new MemoryError(400, t(locale, 'transfer.loreHttpOnly'))
  }
  if (base.username || base.password) {
    throw new MemoryError(400, t(locale, 'transfer.loreNoBasicAuth'))
  }
  if (/[?#]/.test(base.href)) {
    throw new MemoryError(400, t(locale, 'transfer.loreNoQueryOrHash'))
  }
  const root = base.href.endsWith('/') ? base.href : `${base.href}/`
  return new URL('api/backup?action=export', root)
}

async function readLimited(res: Response, maxBytes: number): Promise<Buffer | null> {
  const declared = Number(res.headers.get('content-length'))
  if (declared > maxBytes) {
    await res.body?.cancel().catch(() => {})
    return null
  }
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of res.body ?? []) {
    total += chunk.length
    if (total > maxBytes) return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export async function fetchLoreBackup(
  source: { url: string; token: string },
  signal?: AbortSignal,
  limits: LoreFetchLimits = { maxBytes: LORE_FETCH_MAX_BYTES, timeoutMs: LORE_FETCH_TIMEOUT_MS },
  locale: Locale = DEFAULT_LOCALE,
): Promise<unknown> {
  const url = loreExportUrl(source.url, locale)
  const fail = (kind: string, message: string) => {
    console.warn('拉取 Lore 导出失败', { host: url.host, kind })
    return new MemoryError(400, message)
  }
  const timeout = AbortSignal.timeout(limits.timeoutMs)
  const failed = () =>
    timeout.aborted
      ? fail('timeout', t(locale, 'transfer.loreTimeout', { seconds: limits.timeoutMs / 1000 }))
      : signal?.aborted
        ? fail('aborted', t(locale, 'transfer.loreAborted'))
        : fail('network', t(locale, 'transfer.loreNetworkError'))

  let res: Response
  try {
    res = await fetch(url, {
      headers: source.token ? { authorization: `Bearer ${source.token}` } : {},
      redirect: 'manual',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
  } catch {
    throw failed()
  }

  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    if (res.status >= 300 && res.status < 400) {
      throw fail('redirect', t(locale, 'transfer.loreRedirect'))
    }
    if (res.status === 401 || res.status === 403) {
      throw fail('unauthorized', t(locale, 'transfer.loreUnauthorized'))
    }
    throw fail('status', t(locale, 'transfer.loreHttpError', { status: res.status }))
  }

  let body: Buffer | null
  try {
    body = await readLimited(res, limits.maxBytes)
  } catch {
    throw failed()
  }
  if (!body) {
    throw fail(
      'tooLarge',
      t(locale, 'transfer.loreTooLarge', { maxMb: limits.maxBytes / 1024 / 1024 }),
    )
  }

  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    throw fail('json', t(locale, 'transfer.loreNotJson'))
  }
}
