import {
  DEFAULT_LOCALE,
  sanitizeLinkRelation,
  type BootMode,
  type EntryKind,
  type Locale,
  type RecallCandidate,
  type RecallVia,
} from '@kioku/contracts'
import { and, eq, sql } from 'drizzle-orm'

import { hasOverlap, readableEntrySql, type AccessScope, type SceneFocus } from '../access/scope'
import { prepareEmbeddingQuery } from '../credential/secretScrubber'
import type { MasterKey } from '../crypto/keyring'
import { STATEMENT_MICROS, type Db, type Tx } from '../db/client'
import { transactionMoment } from '../db/moment'
import { entries, entryEmbeddings } from '../db/schema'
import { t } from '../i18n'
import { isTrivialRecallPrompt } from '../lifecycle/lifecycle'
import { expandOneHopNeighbors } from '../memory/links'
import { embedTexts, type ModelCallContext } from '../models/client'
import { loadResolvedModelForSlot } from '../models/store'
import {
  buildRecallStageDiagnostics,
  type CandidateScoreBreakdown,
  type RecallStageDiagnostics,
} from './diagnostics'
import { extractExactSnippet } from './exactSearch'
import {
  anyTermTsQuery,
  backfillVecOnlyFulltext,
  BM25_PARAMS,
  parseFulltextCorpusStats,
  type FulltextCorpusStats,
  type VecOnlyBackfillTarget,
} from './fulltextBackfill'
import { clipChars, inlineText, titleSuffix } from './text'

export type {
  RecallCandidateOutcome,
  RecallStageCandidateDiagnostic,
  RecallStageDiagnostics,
} from './diagnostics'
export { formatRecallDiagnosticsReport } from './diagnostics'
export { clipChars, inlineText, oneLine, titleSuffix } from './text'

export const MAX_QUERY_CHARS = 2000
export const DEFAULT_RECALL_LIMIT = 8
export const DEFAULT_MIN_SCORE = 0.22
export const RELEVANCE_FLOOR = 0.15
export const RECALL_LONG_ENTRY_CHARS = 2_000
export const EPISODE_RECALL_CAP = 5

const PER_PATH_LIMIT = 32
const LINK_SEED_LIMIT = 3
const LINK_DECAY = 0.55
const HNSW_EF_SEARCH = 200
const BM25 = BM25_PARAMS
const WEIGHT_SEMANTIC = 0.65
const WEIGHT_FULLTEXT = 0.35
const PINNED_MICRO_BOOST = 0.04
const EPISODE_EXCERPT_MAX_CHARS = 160

function clampUnitSimilarity(raw: unknown): number {
  const value = Number(raw)
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

export interface RecallObserve {
  degraded?: boolean
  resultCount?: number
}

export interface RecallOptions {
  focus: SceneFocus
  limit?: number
  minScore?: number
  hybridMinScore?: number | undefined
  useSemantic?: boolean
  semanticTimeoutMs?: number
  includeLinks?: boolean
  includeEpisodes?: boolean | undefined
  callContext?: ModelCallContext | undefined
  locale?: Locale | undefined
  onObserve?: ((obs: RecallObserve) => void) | undefined
  onDiagnose?: ((diagnostics: RecallStageDiagnostics) => void) | undefined
}

export interface QueryVector {
  model: string
  vector: number[]
}

export function normalizeQuery(query: string): string {
  return query.trim().slice(0, MAX_QUERY_CHARS)
}

export function searchTerms(lexemes: readonly string[]): string[] {
  const longer = lexemes.filter((t) => [...t].length > 1)
  return longer.length ? longer : [...lexemes]
}

export function anyTermQuery(terms: readonly string[]): string {
  return anyTermTsQuery(terms)
}

export async function embedQuery(
  db: Db,
  masterKey: MasterKey | null,
  query: string,
  timeoutMs = 10_000,
  callContext?: ModelCallContext,
  locale: Locale = DEFAULT_LOCALE,
  onDegraded?: () => void,
): Promise<QueryVector | null> {
  const prepared = prepareEmbeddingQuery(query, MAX_QUERY_CHARS)
  if (!prepared.query || (prepared.redacted && isTrivialRecallPrompt(prepared.query))) {
    return null
  }
  const conn = await loadResolvedModelForSlot(db, masterKey, 'embedding', undefined, locale).catch(
    () => null,
  )
  if (!conn) return null
  try {
    const [vector] = await embedTexts(conn, [prepared.query], {
      timeoutMs,
      callContext: callContext ?? { purpose: 'recall_api', triggerSource: 'system' },
      locale,
    })
    return vector ? { model: conn.model, vector } : null
  } catch (err) {
    onDegraded?.()
    console.warn('召回时嵌入请求失败，自动回退全文检索', err instanceof Error ? err.message : err)
    return null
  }
}

// 场景亲和加分与温和冲突惩罚：匹配加分上限 +0.25；独占维度互斥各 -0.12（上限 -0.20），项目互斥 -0.06
export function computeSceneDelta(
  entry: {
    envs: readonly string[]
    realms: readonly string[]
    projects: readonly string[]
    runtimes: readonly string[]
  },
  focus: SceneFocus,
  locale: Locale = DEFAULT_LOCALE,
): { delta: number; matchedCues: string[] } {
  let boost = 0
  let exclusivePenalty = 0
  let projectPenalty = 0
  const matchedCues: string[] = []

  if (entry.projects.length && focus.projects.length) {
    if (hasOverlap(entry.projects, focus.projects)) {
      boost += 0.16
      matchedCues.push(t(locale, 'agent.recall.cueProject', { value: focus.projects[0]! }))
    } else {
      projectPenalty = -0.06
    }
  }

  const exclusiveDims: {
    key: 'agent.recall.cueEnv' | 'agent.recall.cueRealm' | 'agent.recall.cueRuntime'
    entryVals: readonly string[]
    focusVals: readonly string[]
  }[] = [
    { key: 'agent.recall.cueEnv', entryVals: entry.envs, focusVals: focus.envs },
    { key: 'agent.recall.cueRealm', entryVals: entry.realms, focusVals: focus.realms },
    { key: 'agent.recall.cueRuntime', entryVals: entry.runtimes, focusVals: focus.runtimes },
  ]
  for (const dim of exclusiveDims) {
    if (!dim.entryVals.length || !dim.focusVals.length) continue
    if (hasOverlap(dim.entryVals, dim.focusVals)) {
      boost += 0.1
      matchedCues.push(t(locale, dim.key, { value: dim.focusVals[0]! }))
    } else {
      exclusivePenalty -= 0.12
    }
  }

  const cappedBoost = Math.min(0.25, boost)
  const cappedExclusivePenalty = Math.max(-0.2, exclusivePenalty)
  return {
    delta: cappedBoost + cappedExclusivePenalty + projectPenalty,
    matchedCues,
  }
}

interface EntryHitRow {
  entryId: string
  shortId: string
  title: string
  summary: string | null
  kind: EntryKind
  isPinned: boolean
  bootMode: BootMode
  envs: string[]
  realms: string[]
  projects: string[]
  runtimes: string[]
  disclosure: string | null
  updatedAt: string
  lastChangeSummary: string | null
  charCount: number
}

interface HitAccumulator {
  row: EntryHitRow
  version: number | null
  semantic: number
  fulltext: number
  via: Set<RecallVia>
}

interface FulltextHit {
  row: EntryHitRow
  fulltext: number
}

interface EpisodeFulltextHit {
  row: EntryHitRow
  content: string
  fulltext: number
}

export function computeEpisodeMixCap(limit: number): number {
  if (limit <= 0) return 0
  return Math.min(limit, EPISODE_RECALL_CAP, Math.max(1, Math.ceil(limit * 0.4)))
}

function buildEpisodeExcerpt(
  row: { content: string; summary: string | null; disclosure: string | null },
  query: string,
  terms: readonly string[],
): string {
  const cleanContent = row.content.trim()
  if (cleanContent) {
    const direct = extractExactSnippet({ content: cleanContent }, query, EPISODE_EXCERPT_MAX_CHARS)
    const directSafe = direct ? clipChars(inlineText(direct), EPISODE_EXCERPT_MAX_CHARS) : ''
    if (directSafe) return directSafe
    for (const term of terms) {
      const hit = extractExactSnippet({ content: cleanContent }, term, EPISODE_EXCERPT_MAX_CHARS)
      const hitSafe = hit ? clipChars(inlineText(hit), EPISODE_EXCERPT_MAX_CHARS) : ''
      if (hitSafe) return hitSafe
    }
    const fallbackSafe = clipChars(inlineText(cleanContent), EPISODE_EXCERPT_MAX_CHARS)
    if (fallbackSafe) return fallbackSafe
  }
  if (row.summary?.trim()) {
    const summarySafe = clipChars(inlineText(row.summary), EPISODE_EXCERPT_MAX_CHARS)
    if (summarySafe) return summarySafe
  }
  if (row.disclosure?.trim()) {
    return clipChars(inlineText(row.disclosure), EPISODE_EXCERPT_MAX_CHARS)
  }
  return ''
}

// 活跃会话摘要独立纯全文 BM25F 候选通道：与正式记忆语料统计、向量路、双链种子与召回归因完全隔离
async function runEpisodeFulltext(
  executor: Db | Tx,
  scope: AccessScope,
  now: Date,
  terms: readonly string[],
): Promise<EpisodeFulltextHit[]> {
  if (!terms.length) return []
  const readableEp = and(readableEntrySql(scope, { now }), eq(entries.kind, 'episode'))!
  const k1 = sql`${BM25.k1}::float8`
  const b = sql`${BM25.b}::float8`
  const rows = await executor.execute<{
    entry_id: string
    short_id: string
    title: string
    summary: string | null
    content: string
    kind: EntryKind
    is_pinned: boolean
    boot_mode: BootMode
    envs: string[]
    realms: string[]
    projects: string[]
    runtimes: string[]
    disclosure: string | null
    updated_at: Date | string
    last_change_summary: string | null
    char_count: number | string
    score: string
    scale: string
  }>(sql`
    with cand as (
      select ${entries.id} as entry_id, ${entries.shortId} as short_id,
        ${entries.title} as title, ${entries.summary} as summary, ${entries.content} as content,
        ${entries.kind} as kind, ${entries.isPinned} as is_pinned, ${entries.bootMode} as boot_mode,
        ${entries.envs} as envs, ${entries.realms} as realms, ${entries.projects} as projects,
        ${entries.runtimes} as runtimes, ${entries.disclosure} as disclosure,
        ${entries.updatedAt} as updated_at, ${entries.lastChangeSummary} as last_change_summary,
        char_length(${entries.content})::int as char_count,
        ${entries.fts} as fts, length(${entries.fts}) as dl
      from ${entries}
      where ${readableEp} and ${entries.fts} @@ ${anyTermQuery(terms)}::tsquery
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
      where u.lexeme in (select json_array_elements_text(${JSON.stringify(terms)}::json))
    ),
    idf as (
      select lexeme,
        ln(1 + (greatest((select count(*) from ${entries} where ${readableEp}), ${BM25.minDocs}::int) - count(*) + 0.5) / (count(*) + 0.5)) as w
      from tf group by lexeme
    )
    select c.entry_id, c.short_id, c.title, c.summary, c.content, c.kind, c.is_pinned, c.boot_mode,
      c.envs, c.realms, c.projects, c.runtimes, c.disclosure, c.updated_at, c.last_change_summary,
      c.char_count,
      sum(idf.w * tf.n * (${k1} + 1) / (tf.n + ${k1} * (1 - ${b} + ${b} * c.dl / greatest(nullif((select avg(dl) from cand), 0), 1)))) as score,
      (select max(w) from idf) as scale
    from cand c join tf on tf.entry_id = c.entry_id join idf on idf.lexeme = tf.lexeme
    group by c.entry_id, c.short_id, c.title, c.summary, c.content, c.kind, c.is_pinned, c.boot_mode,
      c.envs, c.realms, c.projects, c.runtimes, c.disclosure, c.updated_at, c.last_change_summary, c.char_count
    order by score desc, c.updated_at desc, c.short_id asc
    limit ${PER_PATH_LIMIT}`)

  return rows.map((r) => {
    const updatedIso =
      r.updated_at instanceof Date
        ? r.updated_at.toISOString()
        : new Date(r.updated_at).toISOString()
    const raw = Number(r.score)
    return {
      row: {
        entryId: r.entry_id,
        shortId: r.short_id,
        title: r.title,
        summary: r.summary,
        kind: r.kind,
        isPinned: r.is_pinned,
        bootMode: r.boot_mode,
        envs: r.envs ?? [],
        realms: r.realms ?? [],
        projects: r.projects ?? [],
        runtimes: r.runtimes ?? [],
        disclosure: r.disclosure,
        updatedAt: updatedIso,
        lastChangeSummary: r.last_change_summary,
        charCount: Number(r.char_count ?? 0),
      },
      content: r.content ?? '',
      fulltext: raw / (raw + 0.7 * Math.max(Math.LN10, Number(r.scale))),
    }
  })
}

async function runFulltextWithDbClock(
  db: Db,
  scope: AccessScope,
  query: string,
): Promise<{
  now: Date
  terms: string[]
  hits: FulltextHit[]
  stats: FulltextCorpusStats | null
}> {
  const [lexemes] = await db.execute<{ terms: string[]; micros: string }>(
    sql`select tsvector_to_array(to_tsvector('kioku_zh', ${query})) as terms, ${STATEMENT_MICROS}::text as micros`,
  )
  const now = new Date(Number(BigInt(lexemes!.micros) / 1000n))
  const terms = searchTerms(lexemes?.terms ?? [])
  if (!terms.length) return { now, terms: [], hits: [], stats: null }

  const readable = and(readableEntrySql(scope, { now }), eq(entries.kind, 'entry'))!
  const k1 = sql`${BM25.k1}::float8`
  const b = sql`${BM25.b}::float8`
  const ftsRows = await db.execute<{
    entry_id: string
    short_id: string
    title: string
    summary: string | null
    kind: EntryKind
    is_pinned: boolean
    boot_mode: BootMode
    envs: string[]
    realms: string[]
    projects: string[]
    runtimes: string[]
    disclosure: string | null
    updated_at: Date | string
    last_change_summary: string | null
    char_count: number | string
    score: string
    scale: string
    avgdl: string
    matched_count: number | string
    idf_map: Record<string, unknown> | string | null
  }>(sql`
    with cand as (
      select ${entries.id} as entry_id, ${entries.shortId} as short_id,
        ${entries.title} as title, ${entries.summary} as summary, ${entries.kind} as kind,
        ${entries.isPinned} as is_pinned, ${entries.bootMode} as boot_mode, ${entries.envs} as envs,
        ${entries.realms} as realms, ${entries.projects} as projects,
        ${entries.runtimes} as runtimes, ${entries.disclosure} as disclosure,
        ${entries.updatedAt} as updated_at, ${entries.lastChangeSummary} as last_change_summary,
        char_length(${entries.content})::int as char_count,
        ${entries.fts} as fts, length(${entries.fts}) as dl
      from ${entries}
      where ${readable} and ${entries.fts} @@ ${anyTermQuery(terms)}::tsquery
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
      where u.lexeme in (select json_array_elements_text(${JSON.stringify(terms)}::json))
    ),
    idf as (
      select lexeme,
        ln(1 + (greatest((select count(*) from ${entries} where ${readable}), ${BM25.minDocs}::int) - count(*) + 0.5) / (count(*) + 0.5)) as w
      from tf group by lexeme
    ),
    stats as (
      select
        greatest(nullif((select avg(dl) from cand), 0), 1)::float8 as avgdl,
        (select max(w) from idf)::float8 as scale,
        (select count(*)::int from cand) as matched_count,
        (select jsonb_object_agg(lexeme, w) from idf) as idf_map
    )
    select c.entry_id, c.short_id, c.title, c.summary, c.kind, c.is_pinned, c.boot_mode,
      c.envs, c.realms, c.projects, c.runtimes, c.disclosure, c.updated_at, c.last_change_summary,
      c.char_count,
      sum(idf.w * tf.n * (${k1} + 1) / (tf.n + ${k1} * (1 - ${b} + ${b} * c.dl / stats.avgdl))) as score,
      stats.scale,
      stats.avgdl,
      stats.matched_count,
      (select idf_map from stats) as idf_map
    from cand c join tf on tf.entry_id = c.entry_id join idf on idf.lexeme = tf.lexeme cross join stats
    group by c.entry_id, c.short_id, c.title, c.summary, c.kind, c.is_pinned, c.boot_mode,
      c.envs, c.realms, c.projects, c.runtimes, c.disclosure, c.updated_at, c.last_change_summary,
      c.char_count, stats.scale, stats.avgdl, stats.matched_count
    order by score desc, c.is_pinned desc, c.short_id asc
    limit ${PER_PATH_LIMIT}`)

  const stats: FulltextCorpusStats | null =
    ftsRows.length > 0 ? parseFulltextCorpusStats(ftsRows[0]!) : null

  const hits: FulltextHit[] = ftsRows.map((r) => {
    const updatedIso =
      r.updated_at instanceof Date
        ? r.updated_at.toISOString()
        : new Date(r.updated_at).toISOString()
    const raw = Number(r.score)
    return {
      row: {
        entryId: r.entry_id,
        shortId: r.short_id,
        title: r.title,
        summary: r.summary,
        kind: r.kind,
        isPinned: r.is_pinned,
        bootMode: r.boot_mode,
        envs: r.envs ?? [],
        realms: r.realms ?? [],
        projects: r.projects ?? [],
        runtimes: r.runtimes ?? [],
        disclosure: r.disclosure,
        updatedAt: updatedIso,
        lastChangeSummary: r.last_change_summary,
        charCount: Number(r.char_count ?? 0),
      },
      fulltext: raw / (raw + 0.7 * Math.max(Math.LN10, Number(r.scale))),
    }
  })

  return { now, terms, hits, stats }
}

export async function recallEntries(
  db: Db,
  masterKey: MasterKey | null,
  scope: AccessScope,
  rawQuery: string,
  options: RecallOptions,
): Promise<RecallCandidate[]> {
  const query = normalizeQuery(rawQuery)
  const limit = options.limit ?? DEFAULT_RECALL_LIMIT
  if (!query || limit <= 0) return []
  const locale = options.locale ?? DEFAULT_LOCALE

  let degraded = false
  const [semantic, bm25] =
    options.useSemantic === false
      ? [null, await runFulltextWithDbClock(db, scope, query)]
      : await Promise.all([
          embedQuery(
            db,
            masterKey,
            rawQuery,
            options.semanticTimeoutMs ?? 10_000,
            options.callContext,
            locale,
            () => {
              degraded = true
            },
          ),
          runFulltextWithDbClock(db, scope, query),
        ])
  if (degraded) options.onObserve?.({ degraded: true })

  const finishRecall = async (executor: Db | Tx, now: Date): Promise<RecallCandidate[]> => {
    const readable = and(readableEntrySql(scope, { now }), eq(entries.kind, 'entry'))!
    const hits = new Map<string, HitAccumulator>()
    const upsert = (row: EntryHitRow): HitAccumulator => {
      let acc = hits.get(row.entryId)
      if (!acc) {
        acc = { row, version: null, semantic: 0, fulltext: 0, via: new Set() }
        hits.set(row.entryId, acc)
      }
      return acc
    }

    let vectorHitCount = 0
    const diagEnabled = Boolean(options.onDiagnose)
    const vectorRankById = diagEnabled ? new Map<string, number>() : null
    const bm25RankById = diagEnabled ? new Map<string, number>() : null
    const vectorLiteral = semantic ? `[${semantic.vector.join(',')}]` : null
    if (semantic && vectorLiteral) {
      await executor.execute(sql.raw(`set local hnsw.ef_search = ${HNSW_EF_SEARCH}`))
      await executor.execute(sql.raw('set local hnsw.iterative_scan = relaxed_order'))
      const vecRows = await executor
        .select({
          entryId: entries.id,
          version: entries.version,
          shortId: entries.shortId,
          title: entries.title,
          summary: entries.summary,
          kind: entries.kind,
          isPinned: entries.isPinned,
          bootMode: entries.bootMode,
          envs: entries.envs,
          realms: entries.realms,
          projects: entries.projects,
          runtimes: entries.runtimes,
          disclosure: entries.disclosure,
          updatedAt: entries.updatedAt,
          lastChangeSummary: entries.lastChangeSummary,
          charCount: sql<number>`char_length(${entries.content})::int`,
          similarity: sql<number>`1 - (${entryEmbeddings.embedding} <=> ${vectorLiteral}::vector)`,
        })
        .from(entryEmbeddings)
        .innerJoin(entries, eq(entries.id, entryEmbeddings.entryId))
        .where(and(readable, eq(entryEmbeddings.model, semantic.model)))
        .orderBy(sql`${entryEmbeddings.embedding} <=> ${vectorLiteral}::vector`)
        .limit(PER_PATH_LIMIT)

      vectorHitCount = vecRows.length
      for (let i = 0; i < vecRows.length; i++) {
        const r = vecRows[i]!
        vectorRankById?.set(r.entryId, i + 1)
        const acc = upsert({
          entryId: r.entryId,
          shortId: r.shortId,
          title: r.title,
          summary: r.summary,
          kind: r.kind,
          isPinned: r.isPinned,
          bootMode: r.bootMode,
          envs: r.envs,
          realms: r.realms,
          projects: r.projects,
          runtimes: r.runtimes,
          disclosure: r.disclosure,
          updatedAt: r.updatedAt.toISOString(),
          lastChangeSummary: r.lastChangeSummary,
          charCount: Number(r.charCount ?? 0),
        })
        acc.version = r.version
        acc.semantic = clampUnitSimilarity(r.similarity)
        acc.via.add('semantic')
      }
    }

    for (let i = 0; i < bm25.hits.length; i++) {
      const item = bm25.hits[i]!
      bm25RankById?.set(item.row.entryId, i + 1)
      const acc = upsert(item.row)
      acc.fulltext = item.fulltext
      acc.via.add('fulltext')
    }

    const useAdaptiveHybrid = vectorHitCount > 0
    const effectiveMinScore =
      options.minScore ??
      (useAdaptiveHybrid ? (options.hybridMinScore ?? DEFAULT_MIN_SCORE) : DEFAULT_MIN_SCORE)
    const linkMinScore = Math.min(
      effectiveMinScore,
      Math.max(DEFAULT_MIN_SCORE, Number((effectiveMinScore * LINK_DECAY).toFixed(4))),
    )
    // 1) 对仅由全文路径命中的候选补算真实余弦；2) 当 BM25 真实匹配数超过 Top-32 时，对仅由向量路径命中的候选复用完整语料统计量补算精确 BM25F
    const embeddedFtsOnly = new Set<string>()
    const vecOnlyBackfilledFulltext = new Set<string>()
    if (useAdaptiveHybrid && semantic && vectorLiteral) {
      const ftsOnlyIds = [...hits.values()]
        .filter((h) => !h.via.has('semantic'))
        .map((h) => h.row.entryId)
      if (ftsOnlyIds.length) {
        const ftsIdArray = sql`array[${sql.join(
          ftsOnlyIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )}]::uuid[]`
        const embeddedRows = await executor
          .select({
            entryId: entryEmbeddings.entryId,
            similarity: sql<number>`1 - (${entryEmbeddings.embedding} <=> ${vectorLiteral}::vector)`,
          })
          .from(entryEmbeddings)
          .where(
            and(
              eq(entryEmbeddings.model, semantic.model),
              sql`${entryEmbeddings.entryId} = any(${ftsIdArray})`,
            ),
          )
        for (const r of embeddedRows) {
          embeddedFtsOnly.add(r.entryId)
          const acc = hits.get(r.entryId)
          if (acc) acc.semantic = clampUnitSimilarity(r.similarity)
        }
      }

      if (bm25.stats && bm25.stats.matchedCount > PER_PATH_LIMIT) {
        const vecOnlyTargets: VecOnlyBackfillTarget[] = [...hits.values()].flatMap((h) =>
          h.via.has('semantic') && !h.via.has('fulltext') && h.version !== null
            ? [{ entryId: h.row.entryId, version: h.version }]
            : [],
        )
        if (vecOnlyTargets.length) {
          const backfilled = await backfillVecOnlyFulltext(
            executor,
            readable,
            vecOnlyTargets,
            bm25.stats,
          )
          for (const [entryId, score] of backfilled.entries()) {
            const acc = hits.get(entryId)
            if (acc && score > 0) {
              acc.fulltext = score
              vecOnlyBackfilledFulltext.add(entryId)
            }
          }
        }
      }
    }

    const scored = new Map<string, RecallCandidate>()
    const breakdowns = diagEnabled ? new Map<string, CandidateScoreBreakdown>() : null

    for (const h of hits.values()) {
      const useHybridForHit =
        useAdaptiveHybrid && (h.via.has('semantic') || embeddedFtsOnly.has(h.row.entryId))
      const sBase = useHybridForHit
        ? WEIGHT_SEMANTIC * h.semantic + WEIGHT_FULLTEXT * h.fulltext
        : h.fulltext
      const pinBoost = h.row.isPinned ? PINNED_MICRO_BOOST : 0
      const scene = computeSceneDelta(h.row, options.focus, locale)
      const backfilledFulltext = vecOnlyBackfilledFulltext.has(h.row.entryId)
      // vecOnly 补算全文分不得替弱语义噪音解锁正向场景加分（防范低分语义 + 弱词面跨过 RELEVANCE_FLOOR 触发强场景静音泄漏）
      const positiveSceneFloor =
        useHybridForHit && !h.via.has('fulltext') && backfilledFulltext
          ? WEIGHT_SEMANTIC * h.semantic
          : sBase
      const sceneBoostBlocked = scene.delta > 0 && positiveSceneFloor < RELEVANCE_FLOOR
      const scenePart =
        scene.delta > 0
          ? sceneBoostBlocked
            ? 0
            : scene.delta
          : sBase >= RELEVANCE_FLOOR
            ? scene.delta
            : 0
      const score = Number(Math.max(0, sBase + pinBoost + scenePart).toFixed(4))

      if (breakdowns) {
        breakdowns.set(h.row.entryId, {
          entryId: h.row.entryId,
          shortId: h.row.shortId,
          title: h.row.title,
          semanticScore: h.semantic,
          fulltextScore: h.fulltext,
          baseScore: sBase,
          pinBoost,
          sceneDelta: scenePart,
          sceneBoostBlocked,
          preLinkScore: score,
          backfilledCosine: embeddedFtsOnly.has(h.row.entryId),
          backfilledFulltext,
        })
      }

      const cues: string[] = [...scene.matchedCues]
      if (h.row.summary) {
        cues.push(clipChars(inlineText(h.row.summary), 100))
      } else if (h.row.disclosure) {
        cues.push(clipChars(inlineText(h.row.disclosure), 120))
      }

      scored.set(h.row.entryId, {
        entryId: h.row.entryId,
        shortId: h.row.shortId,
        title: h.row.title,
        summary: h.row.summary,
        kind: h.row.kind,
        isPinned: h.row.isPinned,
        bootMode: h.row.bootMode,
        envs: h.row.envs,
        realms: h.row.realms,
        projects: h.row.projects,
        runtimes: h.row.runtimes,
        disclosure: h.row.disclosure,
        updatedAt: h.row.updatedAt,
        lastChangeSummary: h.row.lastChangeSummary,
        charCount: h.row.charCount,
        score,
        via: [...h.via],
        cues,
      })
    }

    const baseSorted = [...scored.values()].sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.isPinned) - Number(a.isPinned) ||
        a.shortId.localeCompare(b.shortId),
    )

    const qualifiedViaLink = new Set<string>()
    const linkScoreById = diagEnabled ? new Map<string, number>() : null
    const linkSeedShortIds = diagEnabled ? ([] as string[]) : null
    // 一跳双向双链扩散：取过阈值的最高 K 条种子扩展邻居
    if (options.includeLinks !== false) {
      const seeds = baseSorted
        .filter((c) => c.score >= effectiveMinScore)
        .slice(0, LINK_SEED_LIMIT)
        .map((c) => ({ entryId: c.entryId, shortId: c.shortId, score: c.score }))
      if (linkSeedShortIds) {
        for (const s of seeds) linkSeedShortIds.push(s.shortId)
      }

      if (seeds.length) {
        const neighbors = await expandOneHopNeighbors(
          executor,
          scope,
          options.focus,
          seeds,
          LINK_DECAY,
        )
        for (const n of neighbors) {
          const linkScore = Number(n.score.toFixed(4))
          if (linkScoreById) {
            linkScoreById.set(n.entryId, Math.max(linkScoreById.get(n.entryId) ?? 0, linkScore))
          }
          if (linkScore >= linkMinScore) {
            qualifiedViaLink.add(n.entryId)
          }
          const cleanRel = sanitizeLinkRelation(n.linkRelation, n.shortId, n.title) ?? undefined
          const existing = scored.get(n.entryId)
          if (existing) {
            if (!existing.via.includes('link')) existing.via.push('link')
            if (!existing.linkRelation && cleanRel) existing.linkRelation = cleanRel
            if (linkScore > existing.score) existing.score = linkScore
          } else {
            const relSuffix = cleanRel
              ? t(locale, 'agent.recall.cueLinkRelation', { relation: inlineText(cleanRel) })
              : ''
            const cues = [
              t(locale, 'agent.recall.cueLinked', { shortId: n.viaSeedShortId, rel: relSuffix }),
            ]
            if (n.summary) {
              cues.push(clipChars(inlineText(n.summary), 100))
            } else if (n.disclosure) {
              cues.push(clipChars(inlineText(n.disclosure), 120))
            }
            scored.set(n.entryId, {
              entryId: n.entryId,
              shortId: n.shortId,
              title: n.title,
              summary: n.summary,
              kind: n.kind,
              isPinned: n.isPinned,
              bootMode: n.bootMode,
              envs: n.envs,
              realms: n.realms,
              projects: n.projects,
              runtimes: n.runtimes,
              disclosure: n.disclosure,
              updatedAt: n.updatedAt,
              lastChangeSummary: n.lastChangeSummary,
              charCount: n.charCount,
              ...(cleanRel ? { linkRelation: cleanRel } : {}),
              score: linkScore,
              via: ['link'],
              cues,
            })
          }
        }
      }
    }

    const entryResults = [...scored.values()]
      .filter((c) => c.score >= effectiveMinScore || qualifiedViaLink.has(c.entryId))
      .sort(
        (a, b) =>
          b.score - a.score ||
          Number(b.isPinned) - Number(a.isPinned) ||
          a.shortId.localeCompare(b.shortId),
      )
      .slice(0, limit)

    const emitDiagnostics = (finalResults: readonly RecallCandidate[]) => {
      if (
        !options.onDiagnose ||
        !bm25RankById ||
        !vectorRankById ||
        !breakdowns ||
        !linkScoreById ||
        !linkSeedShortIds
      ) {
        return
      }
      options.onDiagnose(
        buildRecallStageDiagnostics({
          query,
          terms: bm25.terms,
          useSemantic: options.useSemantic !== false,
          degraded,
          useAdaptiveHybrid,
          effectiveMinScore,
          linkMinScore,
          limit,
          perPathLimit: PER_PATH_LIMIT,
          bm25TotalMatched: bm25.stats?.matchedCount ?? bm25.hits.length,
          bm25RankById,
          vectorRankById,
          breakdowns,
          linkScoreById,
          linkSeedShortIds,
          scored,
          qualifiedViaLink,
          finalResults,
        }),
      )
    }

    if (options.includeEpisodes !== true || !bm25.terms.length) {
      emitDiagnostics(entryResults)
      return entryResults
    }

    const episodeCap = computeEpisodeMixCap(limit)
    const episodeMinScore = options.minScore ?? DEFAULT_MIN_SCORE
    const episodeHits = await runEpisodeFulltext(executor, scope, now, bm25.terms)
    const episodeResults: RecallCandidate[] = []
    for (const item of episodeHits) {
      const sBase = item.fulltext
      const scene = computeSceneDelta(item.row, options.focus, locale)
      const scenePart = sBase >= RELEVANCE_FLOOR ? scene.delta : 0
      const score = Number(Math.max(0, sBase + scenePart).toFixed(4))
      if (score < episodeMinScore) continue
      const excerpt = buildEpisodeExcerpt(
        {
          content: item.content,
          summary: item.row.summary,
          disclosure: item.row.disclosure,
        },
        query,
        bm25.terms,
      )
      const cues: string[] = []
      if (excerpt) cues.push(excerpt)
      cues.push(...scene.matchedCues)
      episodeResults.push({
        entryId: item.row.entryId,
        shortId: item.row.shortId,
        title: item.row.title,
        summary: item.row.summary,
        kind: item.row.kind,
        isPinned: false,
        bootMode: item.row.bootMode,
        envs: item.row.envs,
        realms: item.row.realms,
        projects: item.row.projects,
        runtimes: item.row.runtimes,
        disclosure: item.row.disclosure,
        updatedAt: item.row.updatedAt,
        lastChangeSummary: item.row.lastChangeSummary,
        charCount: item.row.charCount,
        ...(excerpt ? { snippet: excerpt } : {}),
        score,
        via: ['fulltext'],
        cues,
      })
    }

    const cappedEpisodes = episodeResults
      .sort(
        (a, b) =>
          b.score - a.score ||
          (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') ||
          a.shortId.localeCompare(b.shortId),
      )
      .slice(0, episodeCap)

    if (!cappedEpisodes.length) {
      emitDiagnostics(entryResults)
      return entryResults
    }
    const mixedResults = [...entryResults, ...cappedEpisodes]
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score
        const kindDiff = Number(a.kind === 'episode') - Number(b.kind === 'episode')
        if (kindDiff !== 0) return kindDiff
        if (a.kind === 'episode' && b.kind === 'episode') {
          const timeDiff = (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')
          if (timeDiff !== 0) return timeDiff
        }
        const pinDiff = Number(b.isPinned) - Number(a.isPinned)
        if (pinDiff !== 0) return pinDiff
        return a.shortId.localeCompare(b.shortId)
      })
      .slice(0, limit)
    emitDiagnostics(mixedResults)
    return mixedResults
  }

  if (semantic) {
    return db.transaction(async (tx) =>
      transactionMoment.run(bm25.now, () => finishRecall(tx, bm25.now)),
    )
  }
  return transactionMoment.run(bm25.now, () => finishRecall(db, bm25.now))
}

export function formatRecallBlock(
  candidates: readonly RecallCandidate[],
  sessionId?: string,
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (!candidates.length) return ''
  const sep = t(locale, 'agent.recall.cueSep')
  const hasEpisodes = candidates.some((c) => c.kind === 'episode')
  const lines = candidates.map((c) => {
    const score = c.score.toFixed(2)
    const kindBadge = c.kind === 'episode' ? '[episode] ' : ''
    const label = `${c.shortId}${titleSuffix(c.shortId, c.title, locale)}`
    const tags = [...c.projects, ...c.envs, ...c.realms, ...c.runtimes]
    const scopeHint = tags.length ? ` [${tags.join(', ')}]` : ''
    const updated = c.updatedAt
      ? t(locale, 'agent.recall.recallUpdated', { date: c.updatedAt.slice(0, 10) })
      : ''
    const rawCueParts =
      c.cues.length > 0 ? c.cues : c.kind === 'episode' && c.snippet ? [c.snippet] : []
    const cueParts = rawCueParts.map((part) => inlineText(part)).filter(Boolean)
    const cue = cueParts.length ? ` — ${clipChars(cueParts.join(sep), 160)}` : ''
    const sizeHint =
      c.charCount !== undefined && c.charCount >= RECALL_LONG_ENTRY_CHARS
        ? t(locale, 'agent.recall.recallLongHint', { k: (c.charCount / 1000).toFixed(1) })
        : ''
    return `- (${score}) ${kindBadge}${label}${scopeHint}${updated}${cue}${sizeHint}`
  })
  const attr = sessionId ? ` session_id="${inlineText(sessionId).replace(/"/g, '')}"` : ''
  const body = hasEpisodes
    ? `${t(locale, 'agent.recall.episodeReferenceNote')}\n${lines.join('\n')}`
    : lines.join('\n')
  return `<recall${attr}>\n${body}\n</recall>`
}
