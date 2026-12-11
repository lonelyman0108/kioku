import { and, eq, isNull, sql } from 'drizzle-orm'
import type { MiddlewareHandler } from 'hono'
import { getCookie } from 'hono/cookie'

import type { Db } from '../db/client'
import { apiKeys } from '../db/schema'
import { clientAddress } from '../http/clientIp'
import type { AppEnv, Deps, KeyPrincipal } from '../http/env'
import { annotateRequestLog, requestIdOf } from '../http/logger'
import { localeOf, t } from '../i18n'
import { parseApiKey, verifyApiKey } from './keys'
import { resolveSession, SESSION_COOKIE } from './session'

const LAST_USED_INTERVAL_SECONDS = 5 * 60

export function requireConsole(deps: Deps): MiddlewareHandler<AppEnv> {
  const trustedProxies = deps.trustedProxies ?? 0
  return async (c, next) => {
    const locale = localeOf(c)
    const token = getCookie(c, SESSION_COOKIE)
    if (!token) {
      annotateRequestLog(c, { errorCode: 'session_missing' })
      // 未登录打开管理界面时常规探测 GET /v1/auth/me 仅记 access 401，避免日常刷屏安全审计通道
      if (!(c.req.method === 'GET' && c.req.path === '/v1/auth/me')) {
        deps.logger?.audit({
          action: 'auth.session_rejected',
          category: 'auth',
          outcome: 'denied',
          actorType: 'anonymous',
          ip: clientAddress(c, trustedProxies),
          reqId: requestIdOf(c),
          meta: { reason: 'missing_cookie', path: c.req.path },
        })
      }
      return c.json({ error: t(locale, 'auth.unauthorized') }, 401)
    }
    const session = await resolveSession(deps.db, token)
    if (!session) {
      annotateRequestLog(c, { errorCode: 'session_expired' })
      deps.logger?.audit({
        action: 'auth.session_rejected',
        category: 'auth',
        outcome: 'denied',
        actorType: 'anonymous',
        ip: clientAddress(c, trustedProxies),
        reqId: requestIdOf(c),
        meta: { reason: 'session_expired', path: c.req.path },
      })
      return c.json({ error: t(locale, 'auth.sessionExpired') }, 401)
    }
    c.set('console', {
      kind: 'console',
      accountId: session.accountId,
      sessionId: session.sessionId,
    })
    return next()
  }
}

export async function authenticateApiKey(db: Db, rawKey: string): Promise<KeyPrincipal | null> {
  const parsed = parseApiKey(rawKey)
  if (!parsed) return null
  const staleLastUsedCond = sql`(${apiKeys.lastUsedAt} is null or ${apiKeys.lastUsedAt} < now() - make_interval(secs => ${LAST_USED_INTERVAL_SECONDS}))`
  const [row] = await db
    .select({
      key: apiKeys,
      staleLastUsed: sql<boolean>`${staleLastUsedCond}`,
    })
    .from(apiKeys)
    .where(and(eq(apiKeys.prefix, parsed.prefix), isNull(apiKeys.revokedAt)))
    .limit(1)
  if (!row || !verifyApiKey(rawKey, row.key.secretHash)) return null
  if (row.staleLastUsed) {
    await db
      .update(apiKeys)
      .set({ lastUsedAt: sql`now()` })
      .where(and(eq(apiKeys.id, row.key.id), staleLastUsedCond))
      .catch(() => {})
  }
  return {
    kind: 'key',
    keyId: row.key.id,
    name: row.key.name,
    prefix: row.key.prefix,
    runtimeFamily: row.key.runtimeFamily,
    envs: row.key.envs,
    allowedRealms: row.key.allowedRealms,
    focusRealms: row.key.focusRealms,
    canWrite: row.key.canWrite,
    canResolveCredentials: row.key.canResolveCredentials,
    canRevealCredentials: row.key.canRevealCredentials,
  }
}

export function requireKey(deps: Deps): MiddlewareHandler<AppEnv> {
  const trustedProxies = deps.trustedProxies ?? 0
  return async (c, next) => {
    const locale = localeOf(c)
    const auth = c.req.header('authorization')
    if (!auth || !auth.startsWith('Bearer ')) {
      annotateRequestLog(c, { errorCode: 'api_key_missing' })
      deps.logger?.audit({
        action: 'auth.key_rejected',
        category: 'auth',
        outcome: 'denied',
        actorType: 'anonymous',
        actorKeyPrefix: null,
        ip: clientAddress(c, trustedProxies),
        reqId: requestIdOf(c),
        meta: { reason: 'missing_header', path: c.req.path },
      })
      return c.json({ error: t(locale, 'auth.missingApiKey') }, 401)
    }
    const token = auth.slice('Bearer '.length).trim()
    const principal = await authenticateApiKey(deps.db, token)
    if (!principal) {
      // 仅当令牌符合合法前缀格式时记录 12 位非敏感前缀，畸形头一律置空防泄露
      const parsed = parseApiKey(token)
      const keyPrefix = parsed ? parsed.prefix : null
      annotateRequestLog(c, { errorCode: 'api_key_invalid', keyPrefix })
      deps.logger?.audit({
        action: 'auth.key_rejected',
        category: 'auth',
        outcome: 'denied',
        actorType: 'anonymous',
        actorKeyPrefix: keyPrefix,
        ip: clientAddress(c, trustedProxies),
        reqId: requestIdOf(c),
        meta: { reason: 'invalid_or_revoked', path: c.req.path },
      })
      return c.json({ error: t(locale, 'auth.invalidOrRevokedApiKey') }, 401)
    }
    c.set('key', principal)
    return next()
  }
}
