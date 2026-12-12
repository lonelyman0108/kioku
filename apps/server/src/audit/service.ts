import {
  DEFAULT_LOCALE,
  type AuditAction,
  type AuditActorType,
  type AuditCategory,
  type AuditLogItem,
  type AuditLogListResponse,
  type AuditLogQuery,
  type AuditOutcome,
  type AuditTargetType,
  type Locale,
} from '@kioku/contracts'
import { and, desc, eq, inArray, ne, sql, type SQL } from 'drizzle-orm'

import { loggableError, type Db, type Tx } from '../db/client'
import {
  BIGSERIAL_ID,
  decodeTimeCursor,
  encodeTimeCursor,
  fromMicros,
  invalidCursorMessage,
  microsOf,
} from '../db/paging'
import { auditLogs } from '../db/schema'
import type { AuditLogEvent, ServerLogger } from '../http/logger'
import { MemoryError } from '../memory/errors'
import {
  CredentialDeniedLimiter,
  sanitizeAuditMeta,
  sanitizeAuditTargetId,
  sanitizeAuditText,
} from './sanitize'

export const AUDIT_LOG_RETENTION_DAYS = 90

export interface AuditRecordInput {
  category: AuditCategory
  action: AuditAction
  outcome: AuditOutcome
  actorType: AuditActorType
  actorId?: string | null
  actorKeyPrefix?: string | null
  actorName?: string | null
  actorRuntime?: string | null
  targetType?: AuditTargetType | null
  targetId?: string | null
  clientIp?: string | null
  reqId?: string | null
  meta?: Record<string, unknown> | null
}

interface PreparedAuditRow {
  values: {
    category: AuditCategory
    action: AuditAction
    outcome: AuditOutcome
    actorType: AuditActorType
    actorId: string | null
    actorKeyPrefix: string | null
    actorName: string | null
    actorRuntime: string | null
    targetType: AuditTargetType | null
    targetId: string | null
    clientIp: string | null
    meta: Record<string, unknown> | null
  }
  stdout: AuditLogEvent
}

function prepareRow(input: AuditRecordInput): PreparedAuditRow {
  const actorKeyPrefix = sanitizeAuditText(input.actorKeyPrefix, 32)
  const actorName = sanitizeAuditText(input.actorName, 128)
  const actorRuntime = sanitizeAuditText(input.actorRuntime, 64)
  const targetId = sanitizeAuditTargetId(input.targetType, input.targetId, 128)
  const clientIp = sanitizeAuditText(input.clientIp, 64)
  const meta = sanitizeAuditMeta(input.action, input.meta)

  const values = {
    category: input.category,
    action: input.action,
    outcome: input.outcome,
    actorType: input.actorType,
    actorId: input.actorId ?? null,
    actorKeyPrefix,
    actorName,
    actorRuntime,
    targetType: input.targetType ?? null,
    targetId,
    clientIp,
    meta,
  }

  const stdout: AuditLogEvent = {
    action: values.action,
    category: values.category,
    outcome: values.outcome,
    actorType: values.actorType,
    actorId: values.actorId,
    actorKeyPrefix: values.actorKeyPrefix,
    actorName: values.actorName,
    actorRuntime: values.actorRuntime,
    targetType: values.targetType,
    targetId: values.targetId,
    ip: values.clientIp,
    reqId: input.reqId ?? null,
    ...(values.meta ? { meta: values.meta } : {}),
  }

  return { values, stdout }
}

function toArray<T>(item: T | readonly T[]): readonly T[] {
  return Array.isArray(item) ? (item as readonly T[]) : [item as T]
}

export class AuditService {
  private readonly deniedLimiter = new CredentialDeniedLimiter()

  constructor(
    private readonly db: Db,
    private readonly logger?: ServerLogger,
  ) {}

  // 业务写事务内同步插入（使用 SQL now() 兼容 withTx 与 db.transaction），返回提交后调用的 stdout 回调
  async recordInTx(
    tx: Tx,
    input: AuditRecordInput | readonly AuditRecordInput[],
  ): Promise<() => void> {
    const items = toArray(input)
    if (items.length === 0) return () => {}
    const prepared = items.map(prepareRow)
    await tx.insert(auditLogs).values(
      prepared.map((row) => ({
        ...row.values,
        createdAt: sql`now()`,
      })),
    )
    return () => {
      for (const row of prepared) {
        this.logger?.audit(row.stdout)
      }
    }
  }

  // 强制落库审计（如 MCP 明文读取）：写库失败直接抛错阻断返回明文，落库成功后再输出 stdout
  async recordStrict(input: AuditRecordInput | readonly AuditRecordInput[]): Promise<void> {
    const items = toArray(input)
    if (items.length === 0) return
    const prepared = items.map(prepareRow)
    await this.db.insert(auditLogs).values(
      prepared.map((row) => ({
        ...row.values,
        createdAt: sql`now()`,
      })),
    )
    for (const row of prepared) {
      this.logger?.audit(row.stdout)
    }
  }

  // 只读敏感操作或拒绝记录：返回前同步写库，DB 异常时 fail-open 仅打告警不阻断主业务。
  // rateLimitKey 必须为低基数已认证标识（如 `${keyId}:${action}`），严禁拼入外部可控字符串
  async recordFailOpen(
    input: AuditRecordInput | readonly AuditRecordInput[],
    options: { stdoutSummary?: AuditLogEvent; rateLimitKey?: string } = {},
  ): Promise<void> {
    const items = toArray(input)
    if (items.length === 0) return
    const prepared = items.map(prepareRow)

    let pgSuppressed = false
    if (options.rateLimitKey && !this.deniedLimiter.allow(options.rateLimitKey)) {
      pgSuppressed = true
    }

    if (!pgSuppressed) {
      try {
        await this.db.insert(auditLogs).values(
          prepared.map((row) => ({
            ...row.values,
            createdAt: sql`now()`,
          })),
        )
      } catch (err) {
        this.logger?.warn('audit_write_failed', {
          action: prepared[0]?.values.action,
          count: prepared.length,
          error: loggableError(err),
        })
      }
    }

    if (options.stdoutSummary) {
      this.logger?.audit({
        ...options.stdoutSummary,
        ...(pgSuppressed
          ? { meta: { ...(options.stdoutSummary.meta ?? {}), pgSuppressed: true } }
          : {}),
      })
      return
    }
    for (const row of prepared) {
      this.logger?.audit({
        ...row.stdout,
        ...(pgSuppressed ? { meta: { ...(row.stdout.meta ?? {}), pgSuppressed: true } } : {}),
      })
    }
  }

  // 仅走 stdout 安全通道，绝不写 PostgreSQL（用于未认证 401/429 及非凭据 403）
  logOnly(event: AuditLogEvent): void {
    this.logger?.audit(event)
  }

  async list(query: AuditLogQuery, locale: Locale = DEFAULT_LOCALE): Promise<AuditLogListResponse> {
    const decoded = decodeTimeCursor(query.cursor, BIGSERIAL_ID)
    if (decoded === 'invalid') {
      throw new MemoryError(400, invalidCursorMessage(locale))
    }

    const conditions: SQL[] = []
    if (query.category && query.category.length > 0) {
      conditions.push(inArray(auditLogs.category, query.category))
    }
    if (query.action && query.action.length > 0) {
      conditions.push(inArray(auditLogs.action, query.action))
    }
    if (query.outcome) {
      conditions.push(eq(auditLogs.outcome, query.outcome))
    }
    if (query.nonOkOnly) {
      conditions.push(ne(auditLogs.outcome, 'ok'))
    }
    if (query.targetType) {
      conditions.push(eq(auditLogs.targetType, query.targetType))
    }
    if (query.targetId) {
      conditions.push(eq(auditLogs.targetId, query.targetId))
    }
    if (query.actorType) {
      conditions.push(eq(auditLogs.actorType, query.actorType))
    }
    if (query.actorKeyPrefix) {
      conditions.push(eq(auditLogs.actorKeyPrefix, query.actorKeyPrefix))
    }
    if (decoded) {
      const [cursorMicros, cursorIdStr] = decoded
      const cursorId = Number(cursorIdStr)
      if (!Number.isSafeInteger(cursorId) || cursorId <= 0) {
        throw new MemoryError(400, invalidCursorMessage(locale))
      }
      const cursorTime = fromMicros(cursorMicros)
      conditions.push(sql`(${auditLogs.createdAt}, ${auditLogs.id}) < (${cursorTime}, ${cursorId})`)
    }

    const rows = await this.db
      .select({
        row: auditLogs,
        micros: sql<string>`${microsOf(auditLogs.createdAt)}::text`,
      })
      .from(auditLogs)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(query.limit + 1)

    const hasMore = rows.length > query.limit
    const pageRows = hasMore ? rows.slice(0, query.limit) : rows
    const last = pageRows.at(-1)
    const nextCursor = hasMore && last ? encodeTimeCursor(last.micros, String(last.row.id)) : null

    const items: AuditLogItem[] = pageRows.map(({ row }) => ({
      id: row.id,
      category: row.category,
      action: row.action,
      outcome: row.outcome,
      actorType: row.actorType,
      actorId: row.actorId,
      actorKeyPrefix: row.actorKeyPrefix,
      actorName: row.actorName,
      actorRuntime: row.actorRuntime,
      targetType: row.targetType,
      targetId: row.targetId,
      clientIp: row.clientIp,
      meta: row.meta,
      createdAt: row.createdAt.toISOString(),
    }))

    return {
      items,
      nextCursor,
      retentionDays: AUDIT_LOG_RETENTION_DAYS,
    }
  }
}
