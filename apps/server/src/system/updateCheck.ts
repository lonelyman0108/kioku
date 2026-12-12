import {
  COMMIT_SHA,
  commitsMatch,
  compareStableVersion,
  parseSemver,
  resolveUpdateChannel,
  versionLabel,
  type UpdateChannel,
  type UpdateCheckErrorCode,
  type UpdateCheckResult,
} from '@kioku/contracts'
import { eq, sql } from 'drizzle-orm'

import type { Db, Tx } from '../db/client'
import { settings } from '../db/schema'
import { BUILD } from '../version'

export const UPDATE_CHECK_SETTING_KEY = 'update_check'

const GITHUB_API_BASE = 'https://api.github.com/repos/lonelyman0108/kioku'
const GITHUB_WEB_BASE = 'https://github.com/lonelyman0108/kioku'
const GITHUB_WEB_ORIGIN = 'https://github.com'
const GITHUB_RELEASES_PATH_PREFIX = '/lonelyman0108/kioku/releases/'
const GITHUB_EDGE_RELEASE_URL = `${GITHUB_WEB_BASE}/releases/tag/edge`
const GITHUB_RELEASE_TAG_REDIRECT_RE =
  /^https:\/\/github\.com\/lonelyman0108\/kioku\/releases\/tag\/([^/?#]+)$/i
const GITHUB_GIT_TAG_API_PREFIX = `${GITHUB_API_BASE}/git/tags/`

export const SUCCESS_CACHE_TTL_MS = 24 * 60 * 60 * 1000
export const ERROR_CACHE_TTL_MS = 5 * 60 * 1000
export const MANUAL_COOLDOWN_MS = 30 * 1000
const FETCH_TIMEOUT_MS = 5_000

const GITHUB_HEADERS: Record<string, string> = {
  Accept: 'application/vnd.github+json',
  'User-Agent': 'Kioku',
  'X-GitHub-Api-Version': '2022-11-28',
}

export function getEnvDefaultUpdateCheck(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.KIOKU_CHECK_UPDATES?.trim().toLowerCase() !== 'false'
}

function extractStoredEnabled(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value
  if (value && typeof value === 'object') {
    const obj = value as { autoCheckEnabled?: unknown; enabled?: unknown }
    if (typeof obj.autoCheckEnabled === 'boolean') return obj.autoCheckEnabled
    if (typeof obj.enabled === 'boolean') return obj.enabled
  }
  return null
}

export async function loadUpdateCheckPreference(
  db: Db | Tx,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  if (typeof (db as { select?: unknown } | null | undefined)?.select !== 'function') {
    return getEnvDefaultUpdateCheck(env)
  }
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, UPDATE_CHECK_SETTING_KEY))
    .limit(1)
  return extractStoredEnabled(row?.value) ?? getEnvDefaultUpdateCheck(env)
}

export async function saveUpdateCheckPreference(db: Db | Tx, enabled: boolean): Promise<boolean> {
  const payload = { autoCheckEnabled: enabled }
  await db
    .insert(settings)
    .values({ key: UPDATE_CHECK_SETTING_KEY, value: payload, updatedAt: sql`now()` })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: payload, updatedAt: sql`now()` },
    })
  return enabled
}

export interface UpdateCheckerSnapshot {
  channel: UpdateChannel
  lastResult: UpdateCheckResult | null
  stale: boolean
}

export interface UpdateChecker {
  getSnapshot(): UpdateCheckerSnapshot
  check(options?: { force?: boolean }): Promise<UpdateCheckResult>
}

export interface UpdateCheckerOptions {
  currentVersion?: string
  currentCommit?: string | null
  fetchFn?: typeof fetch
  now?: () => number
  successTtlMs?: number
  errorTtlMs?: number
  manualCooldownMs?: number
  timeoutMs?: number
}

function normalizeSha(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return COMMIT_SHA.test(trimmed) ? trimmed.toLowerCase() : null
}

function normalizeIso(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const ms = Date.parse(trimmed)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

function safeReleaseUrl(raw: unknown, fallbackTag: string): string {
  if (typeof raw === 'string') {
    try {
      const parsed = new URL(raw)
      if (
        parsed.origin === GITHUB_WEB_ORIGIN &&
        !parsed.username &&
        !parsed.password &&
        parsed.pathname.startsWith(GITHUB_RELEASES_PATH_PREFIX) &&
        !parsed.search &&
        !parsed.hash
      ) {
        return parsed.href
      }
    } catch {
      // 非法 URL 一律回落到受控的 GitHub Release 地址
    }
  }
  return `${GITHUB_WEB_BASE}/releases/tag/${encodeURIComponent(fallbackTag)}`
}

async function readJson<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T
  } catch {
    return null
  }
}

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  return (
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    (err.cause instanceof Error &&
      (err.cause.name === 'TimeoutError' || err.cause.name === 'AbortError'))
  )
}

function makeErrorResult(
  channel: UpdateChannel,
  errorCode: UpdateCheckErrorCode,
  checkedAt: string,
): UpdateCheckResult {
  return {
    channel,
    status: 'error',
    latestVersion: null,
    latestCommit: null,
    aheadBy: null,
    releaseUrl: null,
    compareUrl: null,
    publishedAt: null,
    checkedAt,
    errorCode,
  }
}

export function createUpdateChecker(options: UpdateCheckerOptions = {}): UpdateChecker {
  const currentVersion = options.currentVersion ?? BUILD.version
  const currentCommit = options.currentCommit !== undefined ? options.currentCommit : BUILD.commit
  const fetchFn = options.fetchFn ?? fetch
  const nowFn = options.now ?? (() => Date.now())
  const successTtlMs = options.successTtlMs ?? SUCCESS_CACHE_TTL_MS
  const errorTtlMs = options.errorTtlMs ?? ERROR_CACHE_TTL_MS
  const manualCooldownMs = options.manualCooldownMs ?? MANUAL_COOLDOWN_MS
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS
  const channel = resolveUpdateChannel(currentVersion)

  let cached: { result: UpdateCheckResult; fetchedAtMs: number } | null = null
  let inFlight: Promise<UpdateCheckResult> | null = null

  async function timedFetch(url: string, init: RequestInit = {}): Promise<Response> {
    return fetchFn(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    })
  }

  async function fetchStableViaRedirect(checkedAt: string): Promise<UpdateCheckResult> {
    const res = await timedFetch(`${GITHUB_WEB_BASE}/releases/latest`, {
      method: 'HEAD',
      redirect: 'manual',
      headers: { 'User-Agent': 'Kioku' },
    })
    const location = res.headers.get('location')?.trim() ?? ''
    const match = GITHUB_RELEASE_TAG_REDIRECT_RE.exec(location)
    if (!match?.[1]) {
      return makeErrorResult('stable', 'rate_limited', checkedAt)
    }
    let tag: string
    try {
      tag = decodeURIComponent(match[1])
    } catch {
      return makeErrorResult('stable', 'invalid_response', checkedAt)
    }
    if (!parseSemver(tag)) {
      return makeErrorResult('stable', 'invalid_response', checkedAt)
    }
    const latestVersion = versionLabel(tag)
    return {
      channel: 'stable',
      status: compareStableVersion(currentVersion, latestVersion),
      latestVersion,
      latestCommit: null,
      aheadBy: null,
      releaseUrl: safeReleaseUrl(location, tag),
      compareUrl: null,
      publishedAt: null,
      checkedAt,
      errorCode: null,
    }
  }

  async function checkStable(checkedAt: string): Promise<UpdateCheckResult> {
    const res = await timedFetch(`${GITHUB_API_BASE}/releases/latest`, {
      method: 'GET',
      headers: GITHUB_HEADERS,
    })
    if (res.status === 403 || res.status === 429) {
      return fetchStableViaRedirect(checkedAt)
    }
    if (!res.ok) {
      return makeErrorResult('stable', 'invalid_response', checkedAt)
    }
    const body = await readJson<{
      tag_name?: unknown
      html_url?: unknown
      published_at?: unknown
    }>(res)
    if (!body) {
      return makeErrorResult('stable', 'invalid_response', checkedAt)
    }
    const rawTag = typeof body.tag_name === 'string' ? body.tag_name.trim() : ''
    if (!rawTag || !parseSemver(rawTag)) {
      return makeErrorResult('stable', 'invalid_response', checkedAt)
    }
    const latestVersion = versionLabel(rawTag)
    return {
      channel: 'stable',
      status: compareStableVersion(currentVersion, latestVersion),
      latestVersion,
      latestCommit: null,
      aheadBy: null,
      releaseUrl: safeReleaseUrl(body.html_url, rawTag),
      compareUrl: null,
      publishedAt: normalizeIso(body.published_at),
      checkedAt,
      errorCode: null,
    }
  }

  async function resolveEdgeTagCommit(): Promise<
    { ok: true; sha: string } | { ok: false; errorCode: UpdateCheckErrorCode }
  > {
    const refRes = await timedFetch(`${GITHUB_API_BASE}/git/ref/tags/edge`, {
      method: 'GET',
      headers: GITHUB_HEADERS,
    })
    if (refRes.status === 403 || refRes.status === 429) {
      return { ok: false, errorCode: 'rate_limited' }
    }
    if (!refRes.ok) {
      return { ok: false, errorCode: 'invalid_response' }
    }
    const refBody = await readJson<{
      object?: { sha?: unknown; type?: unknown }
    }>(refRes)
    const obj = refBody?.object
    const sha = normalizeSha(obj?.sha)
    if (!sha) {
      return { ok: false, errorCode: 'invalid_response' }
    }
    if (obj?.type === 'commit') {
      return { ok: true, sha }
    }
    if (obj?.type === 'tag') {
      // 仅使用校验后的十六进制 SHA 自行拼装 Git Tag API，避免信任上游 object.url
      const tagRes = await timedFetch(`${GITHUB_GIT_TAG_API_PREFIX}${sha}`, {
        method: 'GET',
        headers: GITHUB_HEADERS,
      })
      if (tagRes.status === 403 || tagRes.status === 429) {
        return { ok: false, errorCode: 'rate_limited' }
      }
      if (!tagRes.ok) {
        return { ok: false, errorCode: 'invalid_response' }
      }
      const tagBody = await readJson<{ object?: { sha?: unknown; type?: unknown } }>(tagRes)
      const deref = normalizeSha(tagBody?.object?.sha)
      if (tagBody?.object?.type !== 'commit' || !deref) {
        return { ok: false, errorCode: 'invalid_response' }
      }
      return { ok: true, sha: deref }
    }
    return { ok: false, errorCode: 'invalid_response' }
  }

  async function checkEdge(checkedAt: string): Promise<UpdateCheckResult> {
    const tagLookup = await resolveEdgeTagCommit()
    if (!tagLookup.ok) {
      return makeErrorResult('edge', tagLookup.errorCode, checkedAt)
    }
    const remoteSha = tagLookup.sha
    const curSha = normalizeSha(currentCommit)

    if (!curSha) {
      return {
        channel: 'edge',
        status: 'uncomparable',
        latestVersion: 'edge',
        latestCommit: remoteSha,
        aheadBy: null,
        releaseUrl: GITHUB_EDGE_RELEASE_URL,
        compareUrl: null,
        publishedAt: null,
        checkedAt,
        errorCode: null,
      }
    }

    if (commitsMatch(curSha, remoteSha)) {
      return {
        channel: 'edge',
        status: 'up_to_date',
        latestVersion: 'edge',
        latestCommit: remoteSha,
        aheadBy: null,
        releaseUrl: GITHUB_EDGE_RELEASE_URL,
        compareUrl: null,
        publishedAt: null,
        checkedAt,
        errorCode: null,
      }
    }

    const compareUrl = `${GITHUB_WEB_BASE}/compare/${curSha.slice(0, 7)}...${remoteSha.slice(0, 7)}`
    try {
      const cmpRes = await timedFetch(
        `${GITHUB_API_BASE}/compare/${encodeURIComponent(curSha)}...${encodeURIComponent(remoteSha)}`,
        {
          method: 'GET',
          headers: GITHUB_HEADERS,
        },
      )
      if (cmpRes.status === 404) {
        return {
          channel: 'edge',
          status: 'uncomparable',
          latestVersion: 'edge',
          latestCommit: remoteSha,
          aheadBy: null,
          releaseUrl: GITHUB_EDGE_RELEASE_URL,
          compareUrl: null,
          publishedAt: null,
          checkedAt,
          errorCode: null,
        }
      }
      if (cmpRes.ok) {
        const cmpBody = await readJson<{
          status?: unknown
          ahead_by?: unknown
          commits?: { commit?: { committer?: { date?: unknown }; author?: { date?: unknown } } }[]
        }>(cmpRes)
        if (cmpBody) {
          const cmpStatus = typeof cmpBody.status === 'string' ? cmpBody.status : ''
          const aheadBy =
            typeof cmpBody.ahead_by === 'number' &&
            Number.isInteger(cmpBody.ahead_by) &&
            cmpBody.ahead_by > 0
              ? cmpBody.ahead_by
              : null
          const lastCommit = Array.isArray(cmpBody.commits) ? cmpBody.commits.at(-1) : undefined
          const publishedAt =
            normalizeIso(lastCommit?.commit?.committer?.date) ??
            normalizeIso(lastCommit?.commit?.author?.date)

          if (cmpStatus === 'identical') {
            return {
              channel: 'edge',
              status: 'up_to_date',
              latestVersion: 'edge',
              latestCommit: remoteSha,
              aheadBy: null,
              releaseUrl: GITHUB_EDGE_RELEASE_URL,
              compareUrl: null,
              publishedAt,
              checkedAt,
              errorCode: null,
            }
          }
          if (cmpStatus === 'behind') {
            return {
              channel: 'edge',
              status: 'ahead',
              latestVersion: 'edge',
              latestCommit: remoteSha,
              aheadBy: null,
              releaseUrl: GITHUB_EDGE_RELEASE_URL,
              compareUrl: null,
              publishedAt,
              checkedAt,
              errorCode: null,
            }
          }
          if (cmpStatus === 'ahead' || (cmpStatus === 'diverged' && aheadBy !== null)) {
            return {
              channel: 'edge',
              status: 'update_available',
              latestVersion: 'edge',
              latestCommit: remoteSha,
              aheadBy,
              releaseUrl: GITHUB_EDGE_RELEASE_URL,
              compareUrl,
              publishedAt,
              checkedAt,
              errorCode: null,
            }
          }
        }
      }
    } catch {
      // compare 接口失败时降级为 uncomparable，避免无法确认提交先后时误报更新
    }

    return {
      channel: 'edge',
      status: 'uncomparable',
      latestVersion: 'edge',
      latestCommit: remoteSha,
      aheadBy: null,
      releaseUrl: GITHUB_EDGE_RELEASE_URL,
      compareUrl: null,
      publishedAt: null,
      checkedAt,
      errorCode: null,
    }
  }

  async function checkDev(checkedAt: string): Promise<UpdateCheckResult> {
    const [stableOutcome, edgeOutcome] = await Promise.all([
      checkStable(checkedAt).catch((err) =>
        makeErrorResult('stable', isTimeoutError(err) ? 'timeout' : 'network_error', checkedAt),
      ),
      resolveEdgeTagCommit().catch((err): { ok: false; errorCode: UpdateCheckErrorCode } => ({
        ok: false,
        errorCode: isTimeoutError(err) ? 'timeout' : 'network_error',
      })),
    ])

    const stableOk = stableOutcome.status !== 'error' && stableOutcome.latestVersion !== null
    const edgeSha = edgeOutcome.ok ? edgeOutcome.sha : null

    if (!stableOk && !edgeSha) {
      return makeErrorResult(
        'dev',
        stableOutcome.errorCode ?? (edgeOutcome.ok ? 'network_error' : edgeOutcome.errorCode),
        checkedAt,
      )
    }

    const latestVersion = stableOk ? stableOutcome.latestVersion : null
    const status = latestVersion
      ? compareStableVersion(currentVersion, latestVersion)
      : 'uncomparable'

    return {
      channel: 'dev',
      status,
      latestVersion,
      latestCommit: edgeSha,
      aheadBy: null,
      releaseUrl: stableOk ? stableOutcome.releaseUrl : GITHUB_EDGE_RELEASE_URL,
      compareUrl: null,
      publishedAt: stableOk ? stableOutcome.publishedAt : null,
      checkedAt,
      errorCode: null,
    }
  }

  async function executeCheck(): Promise<UpdateCheckResult> {
    const fetchedAtMs = nowFn()
    const checkedAt = new Date(fetchedAtMs).toISOString()
    try {
      const result =
        channel === 'edge'
          ? await checkEdge(checkedAt)
          : channel === 'dev'
            ? await checkDev(checkedAt)
            : await checkStable(checkedAt)
      cached = { result, fetchedAtMs }
      return result
    } catch (err) {
      const errorCode: UpdateCheckErrorCode = isTimeoutError(err) ? 'timeout' : 'network_error'
      const result = makeErrorResult(channel, errorCode, checkedAt)
      cached = { result, fetchedAtMs }
      return result
    }
  }

  function isCacheFresh(nowMs: number): boolean {
    if (!cached) return false
    const ttl = cached.result.status === 'error' ? errorTtlMs : successTtlMs
    return nowMs - cached.fetchedAtMs < ttl
  }

  return {
    getSnapshot(): UpdateCheckerSnapshot {
      const nowMs = nowFn()
      return {
        channel,
        lastResult: cached?.result ?? null,
        stale: !isCacheFresh(nowMs),
      }
    },

    async check(opts?: { force?: boolean }): Promise<UpdateCheckResult> {
      const force = Boolean(opts?.force)
      const nowMs = nowFn()

      if (cached) {
        if (!force && isCacheFresh(nowMs)) {
          return cached.result
        }
        if (
          force &&
          cached.result.status !== 'error' &&
          nowMs - cached.fetchedAtMs < manualCooldownMs
        ) {
          return cached.result
        }
      }

      if (inFlight) return inFlight

      const promise = executeCheck().finally(() => {
        if (inFlight === promise) inFlight = null
      })
      inFlight = promise
      return promise
    },
  }
}
