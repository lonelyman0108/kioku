import {
  isShortId,
  normalizeProjectSlug,
  normalizeShortId,
  type LifecycleProject,
} from '@kioku/contracts'
import { and, eq, isNull, sql } from 'drizzle-orm'

import { readableEntrySql, textArraySql, type AccessScope } from '../access/scope'
import { databaseNow, type Db } from '../db/client'
import { entries } from '../db/schema'
import { normalizeSessionId } from './rollingEpisode'

export const PENDING_RECALL_MAX_ENTRIES = 2_000
export const PENDING_RECALL_TTL_MS = 30 * 60 * 1000
export const PENDING_RECALL_SHORT_IDS_MAX = 16
export const EXTRACT_RECALLED_SHORT_IDS_MAX = 24

export interface PendingRecallTarget {
  keyId: string
  deviceKey?: string | null | undefined
  project?: string | LifecycleProject | null | undefined
  sessionId?: string | null | undefined
}

export interface ReadableRecalledEntry {
  shortId: string
  title: string
}

interface PendingRecallRecord {
  shortIds: string[]
  expiresAt: number
}

const pendingRecallStore = new Map<string, PendingRecallRecord>()

export function normalizeRecalledShortIds(
  shortIds: readonly string[],
  limit = EXTRACT_RECALLED_SHORT_IDS_MAX,
): string[] {
  if (!shortIds.length || limit <= 0) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of shortIds) {
    if (typeof raw !== 'string') continue
    const normalized = normalizeShortId(raw)
    if (!isShortId(normalized) || seen.has(normalized)) continue
    seen.add(normalized)
    out.push(normalized)
    if (out.length >= limit) break
  }
  return out
}

function pendingRecallKey(target: PendingRecallTarget): string {
  const deviceKey = (target.deviceKey ?? '').trim()
  const projectSlug = normalizeProjectSlug(target.project ?? undefined) ?? ''
  const sessionId = normalizeSessionId(target.sessionId)
  return `${target.keyId}\0${deviceKey}\0${projectSlug}\0${sessionId}`
}

// 暂存当前会话本轮 prompt.submit 注入的候选短 ID，供随后的 turn.end 写入缓冲表；空列表直接清理旧值防止串轮
export function recordPendingRecalledShortIds(
  target: PendingRecallTarget,
  shortIds: readonly string[],
  nowMs = Date.now(),
): void {
  const key = pendingRecallKey(target)
  const normalized = normalizeRecalledShortIds(shortIds, PENDING_RECALL_SHORT_IDS_MAX)
  if (!normalized.length) {
    pendingRecallStore.delete(key)
    return
  }
  pendingRecallStore.delete(key)
  pendingRecallStore.set(key, {
    shortIds: normalized,
    expiresAt: nowMs + PENDING_RECALL_TTL_MS,
  })
  if (pendingRecallStore.size <= PENDING_RECALL_MAX_ENTRIES) return
  for (const [k, record] of pendingRecallStore) {
    if (record.expiresAt <= nowMs) pendingRecallStore.delete(k)
  }
  while (pendingRecallStore.size > PENDING_RECALL_MAX_ENTRIES) {
    const oldest = pendingRecallStore.keys().next().value
    if (oldest === undefined) break
    pendingRecallStore.delete(oldest)
  }
}

export function peekPendingRecalledShortIds(
  target: PendingRecallTarget,
  nowMs = Date.now(),
): string[] {
  const key = pendingRecallKey(target)
  const record = pendingRecallStore.get(key)
  if (!record) return []
  if (record.expiresAt <= nowMs) {
    pendingRecallStore.delete(key)
    return []
  }
  return [...record.shortIds]
}

export function clearPendingRecalledShortIds(target: PendingRecallTarget): void {
  pendingRecallStore.delete(pendingRecallKey(target))
}

export function clearAllPendingRecalledShortIdsForTest(): void {
  pendingRecallStore.clear()
}

// 仅回查对组内所有访问密钥均可见且未过期/未删除的活跃正式记忆标题，严格按全量 scope 取交集防止跨场域标题泄露
export async function loadReadableRecalledEntries(
  db: Db,
  shortIds: readonly string[],
  scopes: readonly AccessScope[],
): Promise<ReadableRecalledEntry[]> {
  const normalized = normalizeRecalledShortIds(shortIds, EXTRACT_RECALLED_SHORT_IDS_MAX)
  if (!normalized.length || !scopes.length) return []

  const scopeFilters = scopes.map((scope) => readableEntrySql(scope))
  const rows = await db
    .select({
      shortId: entries.shortId,
      title: entries.title,
    })
    .from(entries)
    .where(
      and(
        eq(entries.kind, 'entry'),
        isNull(entries.deletedAt),
        sql`${entries.shortId} = any(${textArraySql(normalized)})`,
        ...scopeFilters,
      ),
    )

  const titleByShortId = new Map(rows.map((r) => [r.shortId, r.title]))
  const ordered: ReadableRecalledEntry[] = []
  for (const shortId of normalized) {
    const title = titleByShortId.get(shortId)
    if (title !== undefined) {
      ordered.push({ shortId, title })
    }
  }
  return ordered
}

// 单条 SQL 内先按 entries.id ASC 锁定目标行再累加召回注入与采纳计数；不改动 version 与 updated_at，避免死锁及破坏乐观锁
export async function recordRecallAttribution(
  db: Db,
  injectedShortIds: readonly string[],
  usedShortIds: readonly string[],
): Promise<{ injected: number; used: number }> {
  const injected = normalizeRecalledShortIds(injectedShortIds, EXTRACT_RECALLED_SHORT_IDS_MAX)
  if (!injected.length) return { injected: 0, used: 0 }

  const injectedSet = new Set(injected)
  const used = normalizeRecalledShortIds(usedShortIds, EXTRACT_RECALLED_SHORT_IDS_MAX).filter(
    (shortId) => injectedSet.has(shortId),
  )
  const now = await databaseNow(db)

  await db
    .update(entries)
    .set({
      recallInjectedCount: sql`${entries.recallInjectedCount} + 1`,
      recallUsedCount: sql`${entries.recallUsedCount} + (case when ${entries.shortId} = any(${textArraySql(used)}) then 1 else 0 end)`,
      lastRecalledAt: now,
    })
    .where(
      sql`${entries.id} in (
        select locked.id from (
          select ${entries.id} as id
          from ${entries}
          where ${entries.shortId} = any(${textArraySql(injected)})
            and ${entries.kind} = 'entry'
            and ${entries.deletedAt} is null
          order by ${entries.id} asc
          for update
        ) as locked
      )`,
    )

  return { injected: injected.length, used: used.length }
}
