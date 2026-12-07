import { TRASH_RETENTION_DAYS } from '@kioku/contracts'
import { and, eq, inArray, isNotNull, lt, lte, ne, sql } from 'drizzle-orm'

import { momentSql } from '../access/scope'
import { withTx, type Db } from '../db/client'
import {
  auditLogs,
  deviceGrants,
  dreamSuggestions,
  entries,
  entryEmbeddings,
  modelCallLogs,
  modelUsageDaily,
  sessions,
  settings,
} from '../db/schema'
import { AUDIT_LOG_RETENTION_DAYS } from '../audit/service'
import { pruneIdleTurnBuffers } from '../extraction/buffer'
import {
  DREAM_FAILED_COOLDOWN_SETTING_KEY,
  parseDreamFailedCooldown,
  TIDY_CHECKED_SETTING_KEY,
} from '../models/store'
import { loadModelUsageConfig, MODEL_USAGE_DAILY_RETENTION_DAYS } from '../models/telemetry'

const EXPIRED_EPISODE_PURGE_DAYS = 30
const SUGGESTION_RETENTION_DAYS = 30
const MODEL_LOG_CLEANUP_BATCH_LIMIT = 2_000
const MODEL_LOG_CLEANUP_MAX_BATCHES = 5
const AUDIT_LOG_CLEANUP_BATCH_LIMIT = 2_000
const AUDIT_LOG_CLEANUP_MAX_BATCHES = 5
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface CleanupCounts {
  sessions: number
  deviceGrants: number
  turnBuffer: number
  entries: number
  suggestions: number
  modelCallLogs: number
  modelUsageDaily: number
  auditLogs: number
}

// 按 ctid 分批删除超期安全审计记录，限制每轮批数与单批上限避免长事务与锁表
async function purgeExpiredAuditLogs(db: Db): Promise<number> {
  let deletedTotal = 0
  for (let batch = 0; batch < AUDIT_LOG_CLEANUP_MAX_BATCHES; batch++) {
    const deleted = await db.execute<{ id: string }>(sql`
      delete from ${auditLogs}
      where ctid in (
        select ctid from ${auditLogs}
        where ${auditLogs.createdAt} < now() - make_interval(days => ${AUDIT_LOG_RETENTION_DAYS}::int)
        limit ${AUDIT_LOG_CLEANUP_BATCH_LIMIT}
      )
      returning ${auditLogs.id}::text as id
    `)
    const count = [...deleted].length
    deletedTotal += count
    if (count < AUDIT_LOG_CLEANUP_BATCH_LIMIT) break
  }
  return deletedTotal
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

// 严格按全局无环锁序清理过期会话摘要：仅锁待处理摘要 -> 锁并物理删除引用它们的 pending 建议（禁标 rejected）-> 清信号向量 -> 满 30 天物理删除
async function cleanupExpiredEpisodes(
  db: Db,
): Promise<{ purgedEpisodes: number; deletedSuggestions: number }> {
  return withTx(db, async (tx, now) => {
    const nowRef = momentSql(now)
    const lockedEpisodes = await tx.execute<{ id: string; should_purge: boolean }>(sql`
      select
        e.id::text as id,
        (e.valid_to < ${nowRef} - make_interval(days => ${EXPIRED_EPISODE_PURGE_DAYS}::int)) as should_purge
      from entries e
      where e.kind = 'episode'
        and e.deleted_at is null
        and e.valid_to <= ${nowRef}
        and (
          e.valid_to < ${nowRef} - make_interval(days => ${EXPIRED_EPISODE_PURGE_DAYS}::int)
          or exists (
            select 1 from entry_embeddings ee where ee.entry_id = e.id
          )
          or exists (
            select 1 from dream_suggestions ds
            where ds.status = 'pending' and e.id = any(ds.entry_ids)
          )
        )
      order by e.id asc
      for update of e
    `)

    const rows = [...lockedEpisodes]
    if (!rows.length) return { purgedEpisodes: 0, deletedSuggestions: 0 }

    const expiredIds = rows.map((r) => r.id)
    const purgeIds = rows.filter((r) => r.should_purge).map((r) => r.id)
    const expiredIdArray = sql`array[${sql.join(
      expiredIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}]`

    const lockedSuggestions = await tx.execute<{ id: string }>(sql`
      select id::text as id
      from dream_suggestions
      where status = 'pending'
        and entry_ids && ${expiredIdArray}
      order by id asc
      for update
    `)
    const suggestionIds = [...lockedSuggestions].map((r) => r.id)

    if (suggestionIds.length) {
      await tx.delete(dreamSuggestions).where(inArray(dreamSuggestions.id, suggestionIds))
    }

    await tx.delete(entryEmbeddings).where(inArray(entryEmbeddings.entryId, expiredIds))

    if (purgeIds.length) {
      await tx.delete(entries).where(inArray(entries.id, purgeIds))
    }

    return {
      purgedEpisodes: purgeIds.length,
      deletedSuggestions: suggestionIds.length,
    }
  })
}

// 裁剪 settings.tidy_checked_versions 中已物理消失于 entries 的失效键
async function pruneStaleTidyCheckedVersions(db: Db): Promise<number> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, TIDY_CHECKED_SETTING_KEY))
      .for('update')
    if (!row || !row.value || typeof row.value !== 'object' || Array.isArray(row.value)) return 0
    const raw = row.value as Record<string, unknown>
    const allKeys = Object.keys(raw)
    if (!allKeys.length) return 0

    const validUuidKeys = allKeys.filter((k) => UUID_RE.test(k))
    const existingRows = validUuidKeys.length
      ? await tx.select({ id: entries.id }).from(entries).where(inArray(entries.id, validUuidKeys))
      : []
    const existingSet = new Set(existingRows.map((r) => r.id))

    const next: Record<string, number> = {}
    for (const [key, val] of Object.entries(raw)) {
      if (!existingSet.has(key)) continue
      if (typeof val === 'number' && Number.isInteger(val) && val >= 1) {
        next[key] = val
      }
    }
    const removed = allKeys.length - Object.keys(next).length
    if (removed <= 0) return 0

    await tx
      .update(settings)
      .set({ value: next, updatedAt: sql`now()` })
      .where(eq(settings.key, TIDY_CHECKED_SETTING_KEY))
    return removed
  })
}

// 裁剪 settings.dream_failed_cooldown 中已过期的冷却键，避免无新失败时滞留 JSONB
async function pruneExpiredDreamFailedCooldown(db: Db): Promise<number> {
  return withTx(db, async (tx, now) => {
    const [row] = await tx
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, DREAM_FAILED_COOLDOWN_SETTING_KEY))
      .for('update')
    if (!row || !row.value || typeof row.value !== 'object' || Array.isArray(row.value)) return 0
    const rawCount = Object.keys(row.value as Record<string, unknown>).length
    if (rawCount === 0) return 0

    const cleaned = parseDreamFailedCooldown(row.value, now.getTime())
    const removed = rawCount - Object.keys(cleaned).length
    if (removed <= 0) return 0

    await tx
      .update(settings)
      .set({ value: cleaned, updatedAt: sql`now()` })
      .where(eq(settings.key, DREAM_FAILED_COOLDOWN_SETTING_KEY))
    return removed
  })
}

// 定期清理过期会话、过期设备授权、超时对话缓冲、回收站超期词条、过期会话摘要、历史建议、超期模型调用日志及失效设置键
export async function cleanupExpired(db: Db): Promise<CleanupCounts> {
  const [
    expiredSessions,
    expiredGrants,
    prunedTurns,
    purgedEntries,
    purgedSuggestions,
    episodeCleanup,
    ,
    purgedModelUsage,
    purgedAuditLogs,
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
    cleanupExpiredEpisodes(db),
    // 回收软删会话摘要残留的信号向量
    db.execute(sql`
      delete from ${entryEmbeddings}
      where ${entryEmbeddings.entryId} in (
        select ${entries.id}
        from ${entries}
        where ${entries.kind} = 'episode'
          and ${entries.deletedAt} is not null
      )
    `),
    purgeExpiredModelCallLogs(db),
    purgeExpiredAuditLogs(db),
  ])

  await Promise.all([pruneStaleTidyCheckedVersions(db), pruneExpiredDreamFailedCooldown(db)])

  return {
    sessions: expiredSessions.length,
    deviceGrants: expiredGrants.length,
    turnBuffer: prunedTurns,
    entries: purgedEntries.length + episodeCleanup.purgedEpisodes,
    suggestions: purgedSuggestions.length + episodeCleanup.deletedSuggestions,
    modelCallLogs: purgedModelUsage.logs,
    modelUsageDaily: purgedModelUsage.daily,
    auditLogs: purgedAuditLogs,
  }
}
