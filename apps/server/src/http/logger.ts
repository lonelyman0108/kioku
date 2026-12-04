import { randomBytes } from 'node:crypto'

import { DEFAULT_LOCALE, type Locale } from '@kioku/contracts'
import type { Context, MiddlewareHandler } from 'hono'

import { t } from '../i18n'
import { clientAddress } from './clientIp'
import type { AppEnv } from './env'
import { redactSecrets, sanitizeLogValue, stripControlChars } from './redact'
import { isApiPath } from './web'

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error', 'silent'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
}

const SLOW_REQUEST_MS = 1_000

export function parseLogLevel(
  value: string | undefined,
  locale: Locale = DEFAULT_LOCALE,
): LogLevel {
  if (value === undefined || value.trim() === '') return 'info'
  const normalized = value.trim().toLowerCase()
  if ((LOG_LEVELS as readonly string[]).includes(normalized)) {
    return normalized as LogLevel
  }
  throw new Error(t(locale, 'config.invalidLogLevel'))
}

export interface RequestLogContext {
  reqId: string
  keyPrefix?: string | null
  errorCode?: string
  mcpTool?: string
  mcpTools?: string[]
  mcpIsError?: boolean
  mcpErrorStatus?: number
  lifecycleEvent?: string
  skippedReason?: string
  degraded?: boolean
  resultCount?: number
  auditEmitted?: boolean
}

export interface HttpLogEntry {
  reqId: string
  method: string
  path: string
  status: number
  ms: number
  ip: string | null
  actor: string
  errorCode?: string
  mcpTool?: string
  mcpTools?: string[]
  mcpIsError?: boolean
  mcpErrorStatus?: number
  lifecycleEvent?: string
  skippedReason?: string
  degraded?: boolean
  resultCount?: number
}

export interface AuditLogEvent {
  action: string
  outcome: 'ok' | 'denied' | 'error'
  category?: 'credential' | 'auth' | 'key' | 'data' | 'config'
  actorType?: 'console' | 'key' | 'system' | 'anonymous'
  actorId?: string | null
  actorKeyPrefix?: string | null
  actorName?: string | null
  actorRuntime?: string | null
  targetType?: string | null
  targetId?: string | null
  ip?: string | null
  reqId?: string | null
  meta?: Record<string, unknown>
  level?: 'info' | 'warn' | 'error'
}

export interface JobLogEvent {
  job: string
  counts?: Record<string, number>
  total?: number
  level?: 'info' | 'warn' | 'error'
  detail?: string
}

export interface ServerLogger {
  readonly level: LogLevel
  http(entry: HttpLogEntry): void
  audit(entry: AuditLogEvent): void
  job(entry: JobLogEvent): void
  warn(msg: string, fields?: Record<string, unknown>): void
  error(msg: string, fields?: Record<string, unknown>): void
}

function isQuietInfoRequest(entry: HttpLogEntry): boolean {
  if (entry.method === 'GET' && entry.path === '/v1/health') return true
  if (!isApiPath(entry.path)) return true
  if (entry.method === 'GET' && entry.path === '/v1/console/inbox') return true
  if (entry.skippedReason === 'device_pending') return true
  return false
}

function effectiveHttpLevel(entry: HttpLogEntry): Exclude<LogLevel, 'silent'> {
  if (entry.status >= 500) return 'error'
  const slow = entry.ms >= SLOW_REQUEST_MS
  if (entry.status >= 400 || entry.mcpIsError || entry.degraded || slow) return 'warn'
  if (isQuietInfoRequest(entry)) return 'debug'
  return 'info'
}

function compactObject(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) out[key] = value
  }
  return out
}

export function createLogger(
  options: { level?: LogLevel; write?: (line: string) => void } = {},
): ServerLogger {
  const level = options.level ?? 'info'
  const write =
    options.write ??
    ((line: string) => {
      process.stdout.write(`${line}\n`)
    })

  const emit = (payload: Record<string, unknown>) => {
    try {
      write(JSON.stringify(compactObject(payload)))
    } catch {
      // 日志序列化异常不得影响业务请求
    }
  }

  return {
    level,
    http(entry) {
      if (level === 'silent') return
      const eff = effectiveHttpLevel(entry)
      if (LEVEL_RANK[eff] < LEVEL_RANK[level]) return
      const slow = entry.ms >= SLOW_REQUEST_MS
      emit({
        ts: new Date().toISOString(),
        kind: 'access',
        level: eff,
        reqId: entry.reqId,
        method: entry.method,
        path: redactSecrets(stripControlChars(entry.path)),
        status: entry.status,
        ms: entry.ms,
        ...(slow ? { slow: true } : {}),
        ip: entry.ip,
        actor: entry.actor,
        errorCode: entry.errorCode,
        mcpTool: entry.mcpTool,
        mcpTools: entry.mcpTools,
        mcpIsError: entry.mcpIsError,
        mcpErrorStatus: entry.mcpErrorStatus,
        lifecycleEvent: entry.lifecycleEvent,
        skippedReason: entry.skippedReason,
        degraded: entry.degraded,
        resultCount: entry.resultCount,
      })
    },
    audit(entry) {
      // 安全事件通道只要未设为 silent 恒定输出，不受访问日志级别阈值屏蔽
      if (level === 'silent') return
      const eff = entry.level ?? (entry.outcome === 'ok' ? 'info' : 'warn')
      emit({
        ts: new Date().toISOString(),
        kind: 'audit',
        level: eff,
        action: entry.action,
        outcome: entry.outcome,
        category: entry.category,
        actorType: entry.actorType,
        actorId: entry.actorId,
        actorKeyPrefix: entry.actorKeyPrefix,
        actorName: entry.actorName ? redactSecrets(stripControlChars(entry.actorName)) : undefined,
        actorRuntime: entry.actorRuntime,
        targetType: entry.targetType,
        targetId:
          typeof entry.targetId === 'string'
            ? redactSecrets(stripControlChars(entry.targetId))
            : entry.targetId,
        ip: entry.ip,
        reqId: entry.reqId,
        meta: entry.meta ? (sanitizeLogValue(entry.meta) as Record<string, unknown>) : undefined,
      })
    },
    job(entry) {
      if (level === 'silent') return
      const eff = entry.level ?? 'info'
      if (LEVEL_RANK[eff] < LEVEL_RANK[level]) return
      emit({
        ts: new Date().toISOString(),
        kind: 'job',
        level: eff,
        job: entry.job,
        total: entry.total,
        counts: entry.counts,
        detail: entry.detail ? redactSecrets(stripControlChars(entry.detail)) : undefined,
      })
    },
    warn(msg, fields) {
      if (LEVEL_RANK.warn < LEVEL_RANK[level]) return
      emit({
        ts: new Date().toISOString(),
        kind: 'app',
        level: 'warn',
        msg: redactSecrets(stripControlChars(msg)),
        ...(fields ? (sanitizeLogValue(fields) as Record<string, unknown>) : {}),
      })
    },
    error(msg, fields) {
      if (LEVEL_RANK.error < LEVEL_RANK[level]) return
      emit({
        ts: new Date().toISOString(),
        kind: 'app',
        level: 'error',
        msg: redactSecrets(stripControlChars(msg)),
        ...(fields ? (sanitizeLogValue(fields) as Record<string, unknown>) : {}),
      })
    },
  }
}

export function annotateRequestLog(
  c: Context<AppEnv>,
  patch: Partial<Omit<RequestLogContext, 'reqId'>>,
): void {
  const ctx = c.get('logCtx')
  if (!ctx) return
  Object.assign(ctx, patch)
}

export function requestIdOf(c: Context<AppEnv>): string | null {
  return c.get('logCtx')?.reqId ?? null
}

// 兼容单次与批量 MCP JSON-RPC 工具调用：出错状态保持粘性，避免后续成功工具覆盖先前失败标记
export function recordMcpToolResult(
  c: Context<AppEnv>,
  info: { tool: string; isError: boolean; errorStatus?: number },
): void {
  const ctx = c.get('logCtx')
  if (!ctx) return
  if (ctx.mcpTool === undefined) {
    ctx.mcpTool = info.tool
  } else {
    if (!ctx.mcpTools) ctx.mcpTools = [ctx.mcpTool]
    ctx.mcpTools.push(info.tool)
    if (info.isError && !ctx.mcpIsError) {
      ctx.mcpTool = info.tool
    }
  }
  if (info.isError) {
    ctx.mcpIsError = true
    if (info.errorStatus !== undefined && ctx.mcpErrorStatus === undefined) {
      ctx.mcpErrorStatus = info.errorStatus
    }
  }
}

export function requestLogger(
  logger: ServerLogger,
  trustedProxies: number,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const reqId = randomBytes(6).toString('hex')
    const ctx: RequestLogContext = { reqId }
    c.set('logCtx', ctx)
    const startedAt = performance.now()
    let threw = false
    try {
      await next()
    } catch (err) {
      threw = true
      throw err
    } finally {
      const ms = Math.max(0, Math.round(performance.now() - startedAt))
      const status = threw && !c.finalized ? 500 : c.res.status
      const ip = clientAddress(c, trustedProxies)
      const consolePrincipal = c.get('console')
      const keyPrincipal = c.get('key')
      const actor = consolePrincipal
        ? `console:${consolePrincipal.sessionId}`
        : keyPrincipal
          ? `key:${keyPrincipal.prefix}`
          : ctx.keyPrefix
            ? `key:${ctx.keyPrefix}`
            : 'anonymous'

      logger.http({
        reqId,
        method: c.req.method,
        path: c.req.path,
        status,
        ms,
        ip,
        actor,
        ...(ctx.errorCode !== undefined ? { errorCode: ctx.errorCode } : {}),
        ...(ctx.mcpTool !== undefined ? { mcpTool: ctx.mcpTool } : {}),
        ...(ctx.mcpTools !== undefined ? { mcpTools: ctx.mcpTools } : {}),
        ...(ctx.mcpIsError !== undefined ? { mcpIsError: ctx.mcpIsError } : {}),
        ...(ctx.mcpErrorStatus !== undefined ? { mcpErrorStatus: ctx.mcpErrorStatus } : {}),
        ...(ctx.lifecycleEvent !== undefined ? { lifecycleEvent: ctx.lifecycleEvent } : {}),
        ...(ctx.skippedReason !== undefined ? { skippedReason: ctx.skippedReason } : {}),
        ...(ctx.degraded !== undefined ? { degraded: ctx.degraded } : {}),
        ...(ctx.resultCount !== undefined ? { resultCount: ctx.resultCount } : {}),
      })

      if (
        c.req.method === 'POST' &&
        c.req.path === '/v1/console/models/usage/purge' &&
        status === 200
      ) {
        logger.audit({
          action: 'model_usage.purge',
          category: 'config',
          outcome: 'ok',
          actorType: 'console',
          actorId: consolePrincipal?.sessionId ?? null,
          targetType: 'settings',
          targetId: 'usage',
          ip,
          reqId,
        })
      }
    }
  }
}
