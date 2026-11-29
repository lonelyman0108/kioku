import { and, isNotNull, lt, lte, ne, sql } from 'drizzle-orm'

import type { Db } from '../db/client'
import {
  deviceGrants,
  dreamSuggestions,
  entries,
  entryEmbeddings,
  modelCallLogs,
  modelUsageDaily,
  sessions,
} from '../db/schema'
import { pruneIdleTurnBuffers } from '../extraction/buffer'
import { loadModelUsageConfig, MODEL_USAGE_DAILY_RETENTION_DAYS } from '../models/telemetry'

const TRASH_RETENTION_DAYS = 30
const SUGGESTION_RETENTION_DAYS = 30
const MODEL_LOG_CLEANUP_BATCH_LIMIT = 2_000
const MODEL_LOG_CLEANUP_MAX_BATCHES = 5

export interface CleanupCounts {
  sessions: number
  deviceGrants: number
  turnBuffer: number
  entries: number
  suggestions: number
  modelCallLogs: number
  modelUsageDaily: number
}

// 按 ctid 分批删除超期模型调用明细，限制每轮批数与单批上限避免长事务与锁表
async function purgeExpiredModelCallLogs(db: Db): Promise<{ logs: number; daily: number }> {
  const config = await loadModelUsageConfig(db)
  const retentionDays = config.retentionDays
  let deletedLogs = 0

  for (let batch = 0; batch < MODEL_LOG_CLEANUP_MAX_BATCHES; batch++) {
    const deleted = await db.execute<{ id: string }>(sql`
      delete from ${modelCallLogs}
      where ctid in (
        select ctid from ${modelCallLogs}
        where ${modelCallLogs.createdAt} < now() - make_interval(days => ${retentionDays}::int)
        limit ${MODEL_LOG_CLEANUP_BATCH_LIMIT}
      )
      returning ${modelCallLogs.id} as id
    `)
    const count = [...deleted].length
    deletedLogs += count
    if (count < MODEL_LOG_CLEANUP_BATCH_LIMIT) break
  }

  const deletedDailyRows = await db.execute<{ day_utc: string }>(sql`
    delete from ${modelUsageDaily}
    where ${modelUsageDaily.dayUtc} < ((now() at time zone 'UTC')::date - ${MODEL_USAGE_DAILY_RETENTION_DAYS}::int)
    returning ${modelUsageDaily.dayUtc}::text as day_utc
  `)

  return { logs: deletedLogs, daily: [...deletedDailyRows].length }
}

// 定期清理过期会话、过期设备授权、超时对话缓冲、回收站超期词条、已处理历史建议及超期模型调用日志
export async function cleanupExpired(db: Db): Promise<CleanupCounts> {
  const [
    expiredSessions,
    expiredGrants,
    prunedTurns,
    purgedEntries,
    purgedSuggestions,
    ,
    purgedModelUsage,
  ] = await Promise.all([
    db
      .delete(sessions)
      .where(lte(sessions.expiresAt, sql`now()`))
      .returning({ id: sessions.id }),
    db
      .delete(deviceGrants)
      .where(lte(deviceGrants.expiresAt, sql`now()`))
      .returning({ id: deviceGrants.id }),
    pruneIdleTurnBuffers(db),
    db
      .delete(entries)
      .where(
        and(
          isNotNull(entries.deletedAt),
          lt(entries.deletedAt, sql`now() - make_interval(days => ${TRASH_RETENTION_DAYS}::int)`),
        ),
      )
      .returning({ id: entries.id }),
    db
      .delete(dreamSuggestions)
      .where(
        and(
          ne(dreamSuggestions.status, 'pending'),
          isNotNull(dreamSuggestions.decidedAt),
          lt(
            dreamSuggestions.decidedAt,
            sql`now() - make_interval(days => ${SUGGESTION_RETENTION_DAYS}::int)`,
          ),
        ),
      )
      .returning({ id: dreamSuggestions.id }),
    // 回收已过期或软删会话摘要的信号向量，避免在 HNSW 索引中堆积
    db.execute(sql`
      delete from ${entryEmbeddings}
      where ${entryEmbeddings.entryId} in (
        select ${entries.id}
        from ${entries}
        where ${entries.kind} = 'episode'
          and (${entries.deletedAt} is not null or ${entries.validTo} <= now())
      )
    `),
    purgeExpiredModelCallLogs(db),
  ])

  return {
    sessions: expiredSessions.length,
    deviceGrants: expiredGrants.length,
    turnBuffer: prunedTurns,
    entries: purgedEntries.length,
    suggestions: purgedSuggestions.length,
    modelCallLogs: purgedModelUsage.logs,
    modelUsageDaily: purgedModelUsage.daily,
  }
}
