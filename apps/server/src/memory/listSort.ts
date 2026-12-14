import type { EntryListQuery, EntrySortDirection, Locale } from '@kioku/contracts'
import { and, asc, desc, eq, gt, lt, or, sql, type SQL } from 'drizzle-orm'

import {
  decodeTimeCursor,
  escapeLike,
  fromMicros,
  invalidCursorMessage,
  microsOf,
  UUID,
} from '../db/paging'
import { entries } from '../db/schema'
import { MemoryError } from './errors'

export type ResolvedEntryListSort =
  | { kind: 'timestamp'; column: 'updatedAt' | 'createdAt' | 'deletedAt'; dir: EntrySortDirection }
  | { kind: 'recalled'; dir: EntrySortDirection }
  | { kind: 'chars'; dir: EntrySortDirection }
  | { kind: 'relevance'; query: string }

export interface EntryListSortSpec {
  cursorFilter: SQL | null
  cursorKeyExpr: SQL<string>
  orderBy: SQL[]
}

// 正式记忆在带搜索词且未显式切换为具体字段排序时，走向量+全文混合召回链路
export function shouldUseRecallSearch(query: Pick<EntryListQuery, 'tab' | 'q' | 'sort'>): boolean {
  const q = query.q?.trim() ?? ''
  if (!q) return false
  if (query.tab === 'trash' || query.tab === 'episodes') return false
  return query.sort === undefined || query.sort === 'relevance'
}

export function resolveEntryListSort(
  query: Pick<EntryListQuery, 'tab' | 'pinnedGroup' | 'q' | 'sort' | 'order'>,
): ResolvedEntryListSort {
  const q = query.q?.trim() ?? ''
  const dir: EntrySortDirection = query.order ?? 'desc'

  if (
    q &&
    (query.tab === 'trash' || query.tab === 'episodes') &&
    (query.sort === undefined || query.sort === 'relevance')
  ) {
    return { kind: 'relevance', query: q }
  }

  switch (query.sort) {
    case 'updated':
      return { kind: 'timestamp', column: 'updatedAt', dir }
    case 'created':
      return { kind: 'timestamp', column: 'createdAt', dir }
    case 'recalled':
      return { kind: 'recalled', dir }
    case 'chars':
      return { kind: 'chars', dir }
    case 'deleted':
      return query.tab === 'trash'
        ? { kind: 'timestamp', column: 'deletedAt', dir }
        : { kind: 'timestamp', column: 'updatedAt', dir }
    case 'relevance':
    case undefined:
      if (query.tab === 'pinned' && query.pinnedGroup === 'global_full' && !q) {
        return { kind: 'chars', dir }
      }
      if (query.tab === 'trash') {
        return { kind: 'timestamp', column: 'deletedAt', dir }
      }
      return { kind: 'timestamp', column: 'updatedAt', dir }
  }
}

const MAX_INT32 = 0x7fffffff

function parseSafeIntCursor(raw: string, locale: Locale): number {
  const n = Number(raw)
  if (!Number.isSafeInteger(n) || n < 0 || n > MAX_INT32) {
    throw new MemoryError(400, invalidCursorMessage(locale))
  }
  return n
}

export function buildEntryListSortSpec(
  resolved: ResolvedEntryListSort,
  cursor: string | undefined,
  locale: Locale,
): EntryListSortSpec {
  const decoded = decodeTimeCursor(cursor, UUID)
  if (decoded === 'invalid') throw new MemoryError(400, invalidCursorMessage(locale))

  if (resolved.kind === 'chars') {
    const charsExpr = sql<number>`(char_length(${entries.content}) + char_length(${entries.title}))::int`
    const cursorKeyExpr = sql<string>`(${charsExpr})::text`
    if (resolved.dir === 'asc') {
      const cursorFilter = decoded
        ? (() => {
            const c = parseSafeIntCursor(decoded[0], locale)
            return or(gt(charsExpr, c), and(eq(charsExpr, c), gt(entries.id, decoded[1])))!
          })()
        : null
      return { cursorFilter, cursorKeyExpr, orderBy: [asc(charsExpr), asc(entries.id)] }
    }
    const cursorFilter = decoded
      ? (() => {
          const c = parseSafeIntCursor(decoded[0], locale)
          return or(lt(charsExpr, c), and(eq(charsExpr, c), lt(entries.id, decoded[1])))!
        })()
      : null
    return { cursorFilter, cursorKeyExpr, orderBy: [desc(charsExpr), desc(entries.id)] }
  }

  if (resolved.kind === 'recalled') {
    // 将 NULL 映射为 0::bigint（所有真实 epoch 微秒值均远大于 0），实现单一严格全序：
    // 降序时最近召回优先、从未召回排最后；升序时从未召回排最前、随后按最旧到最新
    const keyExpr = sql`case when ${entries.lastRecalledAt} is null then 0::bigint else ${microsOf(entries.lastRecalledAt)} end`
    const cursorKeyExpr = sql<string>`(${keyExpr})::text`
    if (resolved.dir === 'asc') {
      const cursorFilter = decoded
        ? (() => {
            const c = sql`${decoded[0]}::bigint`
            return or(
              sql`(${keyExpr}) > ${c}`,
              and(sql`(${keyExpr}) = ${c}`, gt(entries.id, decoded[1])),
            )!
          })()
        : null
      return { cursorFilter, cursorKeyExpr, orderBy: [asc(keyExpr), asc(entries.id)] }
    }
    const cursorFilter = decoded
      ? (() => {
          const c = sql`${decoded[0]}::bigint`
          return or(
            sql`(${keyExpr}) < ${c}`,
            and(sql`(${keyExpr}) = ${c}`, lt(entries.id, decoded[1])),
          )!
        })()
      : null
    return { cursorFilter, cursorKeyExpr, orderBy: [desc(keyExpr), desc(entries.id)] }
  }

  if (resolved.kind === 'relevance') {
    const lowerQ = resolved.query.toLowerCase()
    const prefixLike = `${escapeLike(lowerQ)}%`
    const subLike = `%${escapeLike(lowerQ)}%`
    const tierExpr = sql`(case when lower(${entries.shortId}) = ${lowerQ} then 4 when lower(${entries.title}) = ${lowerQ} then 3 when lower(${entries.title}) like ${prefixLike} escape '\\' then 2 when lower(${entries.title}) like ${subLike} escape '\\' then 1 else 0 end)`
    const ftsExpr = sql`least(999999, greatest(0, round(coalesce(ts_rank_cd(${entries.fts}, plainto_tsquery('kioku_zh', ${resolved.query})), 0) * 100000)))::int`
    const scoreExpr = sql<number>`(${tierExpr} * 1000000 + ${ftsExpr})::int`
    const cursorKeyExpr = sql<string>`(${scoreExpr})::text`
    const cursorFilter = decoded
      ? (() => {
          const c = parseSafeIntCursor(decoded[0], locale)
          return or(lt(scoreExpr, c), and(eq(scoreExpr, c), lt(entries.id, decoded[1])))!
        })()
      : null
    return { cursorFilter, cursorKeyExpr, orderBy: [desc(scoreExpr), desc(entries.id)] }
  }

  const col =
    resolved.column === 'createdAt'
      ? entries.createdAt
      : resolved.column === 'deletedAt'
        ? entries.deletedAt
        : entries.updatedAt
  const cursorKeyExpr = microsOf(col).mapWith(String)
  if (resolved.dir === 'asc') {
    const cursorFilter = decoded
      ? (() => {
          const ts = fromMicros(decoded[0])
          return or(gt(col, ts), and(eq(col, ts), gt(entries.id, decoded[1])))!
        })()
      : null
    return { cursorFilter, cursorKeyExpr, orderBy: [asc(col), asc(entries.id)] }
  }
  const cursorFilter = decoded
    ? (() => {
        const ts = fromMicros(decoded[0])
        return or(lt(col, ts), and(eq(col, ts), lt(entries.id, decoded[1])))!
      })()
    : null
  return { cursorFilter, cursorKeyExpr, orderBy: [desc(col), desc(entries.id)] }
}
