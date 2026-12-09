import { extractLegacyRefs, lintEntryHygiene } from '@kioku/contracts'
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm'

import { stillValidSql } from '../access/scope'
import type { Db, Tx } from '../db/client'
import { dreamSuggestions, entries, settings } from '../db/schema'
import { buildUniqueSlugIndex, type TargetEntry } from '../memory/hygieneSweep'
import { loadTidyCheckedVersions, TIDY_CHECKED_SETTING_KEY } from '../models/store'
import { suggestionFingerprint } from './reorganizeSuggestions'

type EntryRow = typeof entries.$inferSelect

export const TIDY_CONTENT_LIMIT = 16_000

const FREQUENT_TOPICS_MIN_COUNT = 2
const FREQUENT_TOPICS_LIMIT = 40
// 规范整理不调整常驻层级；忽略 pinned_oversized 避免仅因篇幅偏长反复排队
export const TIDY_IGNORED_HYGIENE_CODES = new Set(['pinned_oversized'])

export interface TidyCandidateRow {
  id: string
  shortId: string
  kind: EntryRow['kind']
  title: string
  summary: string | null
  content: string
  disclosure: string | null
  isPinned: boolean
  bootMode: EntryRow['bootMode']
  envs: string[]
  realms: string[]
  projects: string[]
  runtimes: string[]
  topics: string[]
  version: number
  // 与 entries.$inferSelect 保持字段对齐，供确定性规范整理构造完整 EntryRow
  recallInjectedCount: number
  recallUsedCount: number
  lastRecalledAt: Date | null
  verifiedAt: Date | null
  updatedAt: Date
}

export interface TidyCandidateSelection {
  activeIds: Set<string>
  candidates: TidyCandidateRow[]
  tidyChecked: Record<string, number>
}

// 汇总库内出现 ≥ 2 次的高频主题标签（Top 40），供规范整理收敛主题时优先复用
export async function loadFrequentTopics(db: Db, limit = FREQUENT_TOPICS_LIMIT): Promise<string[]> {
  if (typeof (db as { execute?: unknown }).execute !== 'function') return []
  const rows = await db.execute<{ topic: string }>(sql`
    select norm.topic
    from ${entries}
    cross join lateral unnest(${entries.topics}) as raw(t)
    cross join lateral (select btrim(lower(raw.t)) as topic) as norm
    where ${entries.deletedAt} is null
      and ${entries.kind} = 'entry'
      and ${stillValidSql()}
      and norm.topic <> ''
    group by norm.topic
    having count(distinct ${entries.id}) >= ${FREQUENT_TOPICS_MIN_COUNT}
    order by count(distinct ${entries.id}) desc, norm.topic asc
    limit ${limit}
  `)
  return [...rows].map((r) => r.topic).filter(Boolean)
}

// 仅当目标记忆正文实际含旧路径或非短 ID 引用时，才惰性加载全库活跃标题/主题索引用于改写
export async function loadSlugIndexIfNeeded(
  db: Db,
  rows: readonly { content: string }[],
): Promise<Map<string, TargetEntry>> {
  const needsSlugIndex = rows.some((row) => {
    const legacy = extractLegacyRefs(row.content)
    return legacy.uris.length > 0 || legacy.slugLinks.length > 0
  })
  if (!needsSlugIndex) return new Map()
  const activeTargets = await db
    .select({
      id: entries.id,
      shortId: entries.shortId,
      title: entries.title,
      realms: entries.realms,
      topics: entries.topics,
      projects: entries.projects,
    })
    .from(entries)
    .where(and(eq(entries.kind, 'entry'), isNull(entries.deletedAt), stillValidSql()))
    .orderBy(asc(entries.shortId))
  return buildUniqueSlugIndex(activeTargets)
}

function isTidyCandidate(
  row: {
    id: string
    title: string
    summary: string | null
    content: string
    isPinned: boolean
    bootMode: EntryRow['bootMode']
    topics: readonly string[]
    version: number
  },
  tidyChecked: Readonly<Record<string, number>>,
  seenFingerprints: ReadonlySet<string>,
): boolean {
  if (row.content.length > TIDY_CONTENT_LIMIT) return false
  if (tidyChecked[row.id] === row.version) return false
  const fp = suggestionFingerprint('tidy', [row.id], [row.version])
  if (seenFingerprints.has(fp)) return false
  const warnings = lintEntryHygiene({
    title: row.title,
    content: row.content,
    summary: row.summary,
    isPinned: row.isPinned,
    bootMode: row.bootMode,
    topics: row.topics,
    isUpdate: false,
  }).filter((w) => !TIDY_IGNORED_HYGIENE_CODES.has(w.code))
  return (
    warnings.length > 0 || (!row.summary?.trim() && (row.isPinned || row.content.length >= 400))
  )
}

const activeTidyEntryExistsSql = () => sql`exists (
  select 1 from ${entries}
  where ${entries.id} = any(${dreamSuggestions.entryIds})
    and ${entries.deletedAt} is null
    and ${entries.kind} = 'entry'
    and ${stillValidSql()}
)`

// 按 Db 实例缓存待规范存量计数，以活跃记忆、tidy 建议与水位表的轻量元数据邮戳做强一致校验，避免轮询反复全表扫正文
const tidyPendingCountCache = new WeakMap<object, { stamp: string; count: number }>()

async function loadTidyPendingStamp(dbOrTx: Db | Tx): Promise<string | null> {
  if (typeof (dbOrTx as { execute?: unknown }).execute !== 'function') return null
  const rows = await dbOrTx.execute<{ stamp: string }>(sql`
    select concat_ws('|',
      coalesce(
        (
          select count(*)::text || ':' || coalesce(sum(${entries.version})::text, '0') || ':' || coalesce(max(${entries.updatedAt})::text, '') || ':' || coalesce(sum(hashtextextended(${entries.id}::text || ':' || ${entries.version}::text, 0))::text, '0')
          from ${entries}
          where ${entries.kind} = 'entry'
            and ${entries.deletedAt} is null
            and ${stillValidSql()}
        ),
        ''
      ),
      coalesce(
        (
          select count(*)::text || ':' || coalesce(max(${dreamSuggestions.createdAt})::text, '') || ':' || coalesce(max(${dreamSuggestions.decidedAt})::text, '') || ':' || coalesce(sum(hashtextextended(${dreamSuggestions.fingerprint}, 0))::text, '0')
          from ${dreamSuggestions}
          where ${dreamSuggestions.kind} = 'tidy'
        ),
        ''
      ),
      coalesce(
        (
          select coalesce(${settings.updatedAt}::text, '') || ':' || md5(coalesce(${settings.value}::text, ''))
          from ${settings}
          where ${settings.key} = ${TIDY_CHECKED_SETTING_KEY}
        ),
        ''
      )
    ) as stamp
  `)
  return [...rows][0]?.stamp ?? null
}

// 统一计算待规范存量候选：SQL 侧过滤超长正文且剔除 fts 列，与整理页计数共享判定口径
export async function selectTidyCandidates(
  db: Db,
  pinnedFirst = true,
  targetShortIds: readonly string[] | null = null,
  skipAppliedOnly = false,
): Promise<TidyCandidateSelection> {
  const [activeEntries, existingTidy, tidyChecked] = await Promise.all([
    db
      .select({
        id: entries.id,
        shortId: entries.shortId,
        kind: entries.kind,
        title: entries.title,
        summary: entries.summary,
        content: entries.content,
        disclosure: entries.disclosure,
        isPinned: entries.isPinned,
        bootMode: entries.bootMode,
        envs: entries.envs,
        realms: entries.realms,
        projects: entries.projects,
        runtimes: entries.runtimes,
        topics: entries.topics,
        version: entries.version,
        recallInjectedCount: entries.recallInjectedCount,
        recallUsedCount: entries.recallUsedCount,
        lastRecalledAt: entries.lastRecalledAt,
        verifiedAt: entries.verifiedAt,
        updatedAt: entries.updatedAt,
      })
      .from(entries)
      .where(
        and(
          isNull(entries.deletedAt),
          stillValidSql(),
          eq(entries.kind, 'entry'),
          sql`char_length(${entries.content}) <= ${TIDY_CONTENT_LIMIT}`,
          targetShortIds?.length ? inArray(entries.shortId, [...targetShortIds]) : undefined,
        ),
      )
      .orderBy(
        ...(pinnedFirst ? [desc(entries.isPinned)] : []),
        desc(entries.updatedAt),
        asc(entries.shortId),
      ),
    db
      .select({ fingerprint: dreamSuggestions.fingerprint })
      .from(dreamSuggestions)
      .where(
        and(
          eq(dreamSuggestions.kind, 'tidy'),
          skipAppliedOnly ? eq(dreamSuggestions.status, 'applied') : undefined,
          activeTidyEntryExistsSql(),
        ),
      ),
    loadTidyCheckedVersions(db),
  ])

  const seenFingerprints = new Set(existingTidy.map((r) => r.fingerprint))
  // 指定短 ID 重试时跳过静态正则门槛，仅避免重复生成同版本已有建议
  const candidates = targetShortIds?.length
    ? activeEntries.filter(
        (row) => !seenFingerprints.has(suggestionFingerprint('tidy', [row.id], [row.version])),
      )
    : activeEntries.filter((row) => isTidyCandidate(row, tidyChecked, seenFingerprints))

  return {
    activeIds: new Set(activeEntries.map((r) => r.id)),
    candidates,
    tidyChecked,
  }
}

async function computeTidyPendingCount(dbOrTx: Db | Tx): Promise<number> {
  const [rows, existingTidy, tidyChecked] = await Promise.all([
    dbOrTx
      .select({
        id: entries.id,
        title: entries.title,
        summary: entries.summary,
        content: entries.content,
        isPinned: entries.isPinned,
        bootMode: entries.bootMode,
        topics: entries.topics,
        version: entries.version,
      })
      .from(entries)
      .where(
        and(
          isNull(entries.deletedAt),
          stillValidSql(),
          eq(entries.kind, 'entry'),
          sql`char_length(${entries.content}) <= ${TIDY_CONTENT_LIMIT}`,
        ),
      ),
    dbOrTx
      .select({ fingerprint: dreamSuggestions.fingerprint })
      .from(dreamSuggestions)
      .where(and(eq(dreamSuggestions.kind, 'tidy'), activeTidyEntryExistsSql())),
    loadTidyCheckedVersions(dbOrTx),
  ])
  const seenFingerprints = new Set(existingTidy.map((r) => r.fingerprint))
  let count = 0
  for (const row of rows) {
    if (isTidyCandidate(row, tidyChecked, seenFingerprints)) count++
  }
  return count
}

// 整理页轮询专用轻量计数：先核对元数据邮戳命中缓存，未命中时在只读可重复读快照内同步计算邮戳与计数，杜绝并发 ABA 污染
export async function countTidyPending(db: Db): Promise<number> {
  const stamp = await loadTidyPendingStamp(db)
  if (stamp !== null) {
    const cached = tidyPendingCountCache.get(db)
    if (cached && cached.stamp === stamp) {
      return cached.count
    }
  }

  if (typeof (db as { transaction?: unknown }).transaction === 'function') {
    const snapshot = await db.transaction(
      async (tx) => {
        const snapshotStamp = await loadTidyPendingStamp(tx)
        const count = await computeTidyPendingCount(tx)
        return { snapshotStamp, count }
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    )
    if (snapshot.snapshotStamp !== null) {
      tidyPendingCountCache.set(db, { stamp: snapshot.snapshotStamp, count: snapshot.count })
    }
    return snapshot.count
  }

  const count = await computeTidyPendingCount(db)
  if (stamp !== null) {
    tidyPendingCountCache.set(db, { stamp, count })
  }
  return count
}
