import { sql, type SQL } from 'drizzle-orm'

import type { Db, Tx } from '../db/client'
import { entries } from '../db/schema'

export const BM25_PARAMS = { k1: 1.2, b: 0.75, minDocs: 20 } as const

export interface FulltextCorpusStats {
  terms: string[]
  idfByTerm: Record<string, number>
  avgdl: number
  scale: number
  matchedCount: number
}

export interface VecOnlyBackfillTarget {
  entryId: string
  version: number
}

export function anyTermTsQuery(terms: readonly string[]): string {
  return terms.map((t) => `'${t.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`).join(' | ')
}

// 解析全文检索 SQL 返回的完整语料统计量（avgdl / scale / matched_count / idf_map），供向量独有候选对称补算复用
export function parseFulltextCorpusStats(raw: {
  avgdl: string | number
  scale: string | number
  matched_count: string | number
  idf_map: Record<string, unknown> | string | null
}): FulltextCorpusStats | null {
  const avgdl = Number(raw.avgdl)
  const scale = Number(raw.scale)
  const matchedCount = Math.floor(Number(raw.matched_count))
  if (
    !Number.isFinite(avgdl) ||
    avgdl <= 0 ||
    !Number.isFinite(scale) ||
    scale <= 0 ||
    !Number.isFinite(matchedCount) ||
    matchedCount <= 0
  ) {
    return null
  }
  let parsedMap: Record<string, unknown> | null = null
  if (typeof raw.idf_map === 'string') {
    try {
      const obj = JSON.parse(raw.idf_map) as unknown
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        parsedMap = obj as Record<string, unknown>
      }
    } catch {
      return null
    }
  } else if (raw.idf_map && typeof raw.idf_map === 'object' && !Array.isArray(raw.idf_map)) {
    parsedMap = raw.idf_map
  }
  if (!parsedMap) return null

  const idfByTerm: Record<string, number> = {}
  for (const [lex, val] of Object.entries(parsedMap)) {
    const w = Number(val)
    if (lex && Number.isFinite(w) && w > 0) idfByTerm[lex] = w
  }
  const terms = Object.keys(idfByTerm)
  if (!terms.length) return null
  return { terms, idfByTerm, avgdl, scale, matchedCount }
}

// 对仅由向量路径命中的候选复用同一份完整语料统计量（N/df/avgdl/scale/terms）按 (id, version) 补算精确 BM25F
export async function backfillVecOnlyFulltext(
  executor: Db | Tx,
  readable: SQL,
  targets: readonly VecOnlyBackfillTarget[],
  stats: FulltextCorpusStats,
): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const validTargets = targets.filter((t) => Number.isInteger(t.version) && t.version > 0)
  if (!validTargets.length || !stats.terms.length) return out
  const idArray = sql`array[${sql.join(
    validTargets.map((t) => sql`${t.entryId}::uuid`),
    sql`, `,
  )}]::uuid[]`
  const versionArray = sql`array[${sql.join(
    validTargets.map((t) => sql`${t.version}::int`),
    sql`, `,
  )}]::int[]`
  const k1 = sql`${BM25_PARAMS.k1}::float8`
  const b = sql`${BM25_PARAMS.b}::float8`
  const avgdl = sql`${stats.avgdl}::float8`
  const rows = await executor.execute<{ entry_id: string; score: string }>(sql`
    with idf as (
      select key as lexeme, value::float8 as w
      from jsonb_each_text(${JSON.stringify(stats.idfByTerm)}::jsonb)
    ),
    targets as (
      select distinct t.entry_id, t.version
      from unnest(${idArray}, ${versionArray}) as t(entry_id, version)
    ),
    cand as (
      select ${entries.id} as entry_id, ${entries.fts} as fts, length(${entries.fts}) as dl
      from ${entries}
      join targets t on t.entry_id = ${entries.id} and t.version = ${entries.version}
      where ${readable}
        and ${entries.fts} @@ ${anyTermTsQuery(stats.terms)}::tsquery
    ),
    tf as (
      select c.entry_id, u.lexeme,
        coalesce(
          (
            select sum(
              case w
                when 'A' then 3.0
                when 'B' then 2.0
                when 'C' then 1.0
                else 0.5
              end
            )
            from unnest(u.weights) as w
          ),
          coalesce(array_length(u.positions, 1), 1)::float8
        ) as n
      from cand c, unnest(c.fts) u
      join idf on idf.lexeme = u.lexeme
    )
    select c.entry_id,
      sum(idf.w * tf.n * (${k1} + 1) / (tf.n + ${k1} * (1 - ${b} + ${b} * c.dl / ${avgdl}))) as score
    from cand c
    join tf on tf.entry_id = c.entry_id
    join idf on idf.lexeme = tf.lexeme
    group by c.entry_id
  `)
  const denomScale = 0.7 * Math.max(Math.LN10, stats.scale)
  for (const r of rows) {
    const raw = Number(r.score)
    if (!Number.isFinite(raw) || raw <= 0) continue
    out.set(r.entry_id, raw / (raw + denomScale))
  }
  return out
}
