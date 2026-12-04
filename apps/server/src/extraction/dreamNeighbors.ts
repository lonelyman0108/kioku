import { normalizeSlugList, parseEpisodeSignals } from '@kioku/contracts'
import { and, desc, eq, inArray, isNull, notInArray, or, sql, type SQL } from 'drizzle-orm'

import { momentSql, stillValidSql, textArraySql } from '../access/scope'
import { withTx, type Db, type Tx } from '../db/client'
import { entries, entryLinks } from '../db/schema'
import { anyTermQuery, searchTerms } from '../recall/recall'

export const MAX_NEIGHBORS_PER_CALL = 15
export const MAX_NEIGHBORS_PER_LARGE_CALL = 20
const NEIGHBORS_PER_ITEM = 5
export const FORMAL_NEIGHBOR_PER_SEED_K = 4
export const FORMAL_NEIGHBOR_MIN_COSINE = 0.72
export const FORMAL_HIGH_SIM_THRESHOLD = 0.8
export const EPISODE_NEIGHBOR_PER_SEED_K = 3
export const EPISODE_NEIGHBOR_MIN_COSINE = 0.62
export const EPISODE_HIGH_SIM_THRESHOLD = 0.74
const HNSW_EF_SEARCH = 200
const STANDARD_FTS_MIN_RANK = 0.08
const FTS_TERMS_PER_SEED = 8
const FTS_PER_SEED_MAX = 4

type EntryRow = typeof entries.$inferSelect

export function resolveMaxNeighborsPerCall(seedCount: number): number {
  return seedCount > 8 ? MAX_NEIGHBORS_PER_LARGE_CALL : MAX_NEIGHBORS_PER_CALL
}

export function neighborRealmCompatibleSql(batchRealms: readonly string[]): SQL | undefined {
  const normalized = normalizeSlugList(batchRealms)
  if (!normalized.length) return undefined
  const realmArray = textArraySql(normalized)
  return sql`(cardinality(${entries.realms}) = 0 or ${entries.realms} <@ ${realmArray} or ${realmArray} <@ ${entries.realms})`
}

export function neighborRealmCompatibleRawSql(alias: string, batchRealms: readonly string[]): SQL {
  const normalized = normalizeSlugList(batchRealms)
  if (!normalized.length) return sql`true`
  const realmArray = textArraySql(normalized)
  const col = sql.raw(`${alias}.realms`)
  return sql`(cardinality(${col}) = 0 or ${col} <@ ${realmArray} or ${realmArray} <@ ${col})`
}

export interface SeedNeighborHit {
  neighborId: string
  score: number
  highSim: boolean
}

// 按种子轮询（round-robin）+ 高分优先交错合并去重，保障批次内每个种子都能占到 Top-1 邻居不被单条大种子饿死
export function interleaveSeedHitsRoundRobin(
  seedOrder: readonly string[],
  hitsBySeed: ReadonlyMap<string, readonly SeedNeighborHit[]>,
  options: { limit: number; seen: ReadonlySet<string> },
): SeedNeighborHit[] {
  if (options.limit <= 0 || !seedOrder.length) return []
  const picked: SeedNeighborHit[] = []
  const used = new Set<string>(options.seen)
  const cursors = new Map<string, number>()

  while (picked.length < options.limit) {
    const roundCandidates: { seedId: string; hit: SeedNeighborHit }[] = []
    for (const seedId of seedOrder) {
      const list = hitsBySeed.get(seedId)
      if (!list?.length) continue
      let idx = cursors.get(seedId) ?? 0
      while (idx < list.length && used.has(list[idx]!.neighborId)) {
        idx++
      }
      cursors.set(seedId, idx)
      if (idx < list.length) {
        roundCandidates.push({ seedId, hit: list[idx]! })
      }
    }
    if (!roundCandidates.length) break

    roundCandidates.sort((a, b) => {
      if (a.hit.highSim !== b.hit.highSim) return a.hit.highSim ? -1 : 1
      return b.hit.score - a.hit.score
    })

    let progressed = false
    for (const { seedId, hit } of roundCandidates) {
      if (picked.length >= options.limit) break
      cursors.set(seedId, (cursors.get(seedId) ?? 0) + 1)
      if (used.has(hit.neighborId)) continue
      used.add(hit.neighborId)
      picked.push(hit)
      progressed = true
    }
    if (!progressed) break
  }

  return picked
}

// 构造单条种子的全文兜底词源：会话摘要取标题+事实+偏好信号，绝不把 projects 塞入 OR 查询污染邻居
export function buildSeedFtsText(
  row: Pick<EntryRow, 'kind' | 'title' | 'summary' | 'disclosure' | 'topics'>,
): string {
  if (row.kind === 'episode') {
    const signals = parseEpisodeSignals(row.disclosure)
    return [row.title, ...signals.facts, ...signals.directives]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' ')
      .slice(0, 400)
  }
  return [row.title, row.summary ?? '', ...row.topics]
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' ')
    .slice(0, 400)
}

export async function findLinkedNeighbors(
  db: Db,
  seedRows: readonly EntryRow[],
  excludeIds: readonly string[],
  batchRealms: readonly string[],
  maxNeighbors = resolveMaxNeighborsPerCall(seedRows.length),
): Promise<EntryRow[]> {
  if (!seedRows.length) return []
  const seedIds = seedRows.map((r) => r.id)
  const seedShorts = seedRows.map((r) => r.shortId)
  const edges = await db
    .select({
      sourceEntryId: entryLinks.sourceEntryId,
      targetShortId: entryLinks.targetShortId,
    })
    .from(entryLinks)
    .where(
      or(inArray(entryLinks.sourceEntryId, seedIds), inArray(entryLinks.targetShortId, seedShorts)),
    )
    .limit(40)

  const excludeSet = new Set(excludeIds)
  const targetShorts = [...new Set(edges.map((e) => e.targetShortId))]
  const sourceIds = [...new Set(edges.map((e) => e.sourceEntryId))].filter(
    (id) => !excludeSet.has(id),
  )
  if (!targetShorts.length && !sourceIds.length) return []

  return db
    .select()
    .from(entries)
    .where(
      and(
        isNull(entries.deletedAt),
        stillValidSql(),
        eq(entries.kind, 'entry'),
        neighborRealmCompatibleSql(batchRealms),
        excludeIds.length ? notInArray(entries.id, [...excludeIds]) : undefined,
        or(
          targetShorts.length ? inArray(entries.shortId, targetShorts) : undefined,
          sourceIds.length ? inArray(entries.id, sourceIds) : undefined,
        ),
      ),
    )
    .orderBy(desc(entries.updatedAt))
    .limit(maxNeighbors)
}

type VectorNeighborHitRow = {
  seed_id: string
  neighbor_id: string
  sim: number
}

async function queryHnswLateralPath(
  tx: Tx,
  now: Date,
  seedIds: readonly string[],
  excludeIds: readonly string[],
  batchRealms: readonly string[],
  perSeedK: number,
  minCosine: number,
): Promise<VectorNeighborHitRow[]> {
  if (!seedIds.length) return []
  const seedArray = sql`array[${sql.join(
    seedIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]`
  const extraExcludeCond = excludeIds.length
    ? sql`and not (b.entry_id = any(array[${sql.join(
        excludeIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}]))`
    : sql``
  const realmCond = neighborRealmCompatibleRawSql('eb', batchRealms)
  const nowRef = momentSql(now)

  const rows = await tx.execute<VectorNeighborHitRow>(sql`
    select
      a.entry_id::text as seed_id,
      nn.entry_id::text as neighbor_id,
      nn.sim::float8 as sim
    from entry_embeddings a
    cross join lateral (
      select
        b.entry_id,
        (1 - (b.embedding <=> a.embedding))::float8 as sim
      from entry_embeddings b
      join entries eb
        on eb.id = b.entry_id
       and eb.deleted_at is null
       and eb.kind = 'entry'
       and (eb.valid_to is null or eb.valid_to > ${nowRef})
       and ${realmCond}
      where b.model = a.model
        and b.entry_id <> a.entry_id
        ${extraExcludeCond}
      order by b.embedding <=> a.embedding asc
      limit ${perSeedK}
    ) nn
    where a.entry_id = any(${seedArray})
      and nn.sim >= ${minCosine}
  `)
  return [...(rows ?? [])]
}

function recordSeedHits(
  target: Map<string, Map<string, SeedNeighborHit>>,
  rows: readonly VectorNeighborHitRow[],
  highSimThreshold: number,
  vectorHitSeedIds: Set<string>,
): void {
  for (const row of rows) {
    const sim = Number(row.sim)
    if (!Number.isFinite(sim)) continue
    vectorHitSeedIds.add(row.seed_id)
    let perNeighbor = target.get(row.seed_id)
    if (!perNeighbor) {
      perNeighbor = new Map()
      target.set(row.seed_id, perNeighbor)
    }
    const prev = perNeighbor.get(row.neighbor_id)
    if (!prev || sim > prev.score) {
      perNeighbor.set(row.neighbor_id, {
        neighborId: row.neighbor_id,
        score: sim,
        highSim: sim >= highSimThreshold,
      })
    }
  }
}

async function findFtsFallbackNeighbors(
  db: Db,
  ftsSeeds: readonly EntryRow[],
  seen: ReadonlySet<string>,
  batchRealms: readonly string[],
  remaining: number,
): Promise<EntryRow[]> {
  if (!ftsSeeds.length || remaining <= 0) return []
  const prepared = ftsSeeds
    .map((row) => ({ id: row.id, text: buildSeedFtsText(row) }))
    .filter((item) => item.text.length > 0)
  if (!prepared.length) return []

  const seedIdArray = sql`array[${sql.join(
    prepared.map((p) => sql`${p.id}::uuid`),
    sql`, `,
  )}]`
  const textArray = textArraySql(prepared.map((p) => p.text))
  const lexRows = await db.execute<{ seed_id: string; terms: string[] }>(sql`
    select u.seed_id::text as seed_id, tsvector_to_array(to_tsvector('kioku_zh', u.txt)) as terms
    from unnest(${seedIdArray}, ${textArray}) as u(seed_id, txt)
  `)

  const queries: { seedId: string; tsQuery: string }[] = []
  for (const row of lexRows ?? []) {
    const terms = searchTerms(row.terms ?? []).slice(0, FTS_TERMS_PER_SEED)
    if (!terms.length) continue
    queries.push({ seedId: row.seed_id, tsQuery: anyTermQuery(terms) })
  }
  if (!queries.length) return []

  const qSeedArray = sql`array[${sql.join(
    queries.map((q) => sql`${q.seedId}::uuid`),
    sql`, `,
  )}]`
  const qExprArray = textArraySql(queries.map((q) => q.tsQuery))
  const seenCond = seen.size
    ? sql`and not (e.id = any(array[${sql.join(
        [...seen].map((id) => sql`${id}::uuid`),
        sql`, `,
      )}]))`
    : sql``
  const realmCond = neighborRealmCompatibleRawSql('e', batchRealms)
  const nowRef = momentSql()
  const perSeedFtsK = Math.min(
    remaining,
    Math.max(FTS_PER_SEED_MAX, Math.ceil(remaining / queries.length)),
  )

  const hitRows = await db.execute<{ seed_id: string; neighbor_id: string; rank: number }>(sql`
    select
      u.seed_id::text as seed_id,
      hit.id::text as neighbor_id,
      hit.rank::float8 as rank
    from unnest(${qSeedArray}, ${qExprArray}) as u(seed_id, q)
    cross join lateral (
      select
        e.id,
        ts_rank_cd(e.fts, u.q::tsquery, 1)::float8 as rank
      from entries e
      where e.deleted_at is null
        and e.kind = 'entry'
        and (e.valid_to is null or e.valid_to > ${nowRef})
        and ${realmCond}
        ${seenCond}
        and e.fts @@ u.q::tsquery
        and ts_rank_cd(e.fts, u.q::tsquery, 1) >= ${STANDARD_FTS_MIN_RANK}
      order by rank desc, e.updated_at desc
      limit ${perSeedFtsK}
    ) hit
  `)

  const hitsBySeed = new Map<string, SeedNeighborHit[]>()
  for (const row of hitRows ?? []) {
    const rank = Number(row.rank)
    if (!Number.isFinite(rank)) continue
    let list = hitsBySeed.get(row.seed_id)
    if (!list) {
      list = []
      hitsBySeed.set(row.seed_id, list)
    }
    list.push({ neighborId: row.neighbor_id, score: rank, highSim: false })
  }
  for (const list of hitsBySeed.values()) {
    list.sort((a, b) => b.score - a.score)
  }

  const picked = interleaveSeedHitsRoundRobin(
    queries.map((q) => q.seedId),
    hitsBySeed,
    { limit: remaining, seen },
  )
  if (!picked.length) return []

  const pickedIds = picked.map((p) => p.neighborId)
  const fetched = await db.select().from(entries).where(inArray(entries.id, pickedIds))
  const byId = new Map(fetched.map((r) => [r.id, r]))
  return pickedIds.map((id) => byId.get(id)).filter((r): r is EntryRow => r !== undefined)
}

export interface RelevantNeighborsResult {
  neighbors: EntryRow[]
  expandableIds: Set<string>
}

// 在只读事务内启用 HNSW iterative_scan，按正式记忆与会话摘要两路分区召回并交错合并；仅对向量零命中种子走 FTS 兜底
export async function findRelevantNeighbors(
  db: Db,
  seedRows: readonly EntryRow[],
  excludeIds: readonly string[],
  batchRealms: readonly string[],
): Promise<RelevantNeighborsResult> {
  if (!seedRows.length) return { neighbors: [], expandableIds: new Set() }
  const maxNeighbors = resolveMaxNeighborsPerCall(seedRows.length)
  const linked = await findLinkedNeighbors(db, seedRows, excludeIds, batchRealms, maxNeighbors)
  const expandableIds = new Set<string>(linked.map((r) => r.id))
  const seen = new Set<string>([...excludeIds, ...linked.map((r) => r.id)])
  const targetTotal = Math.min(maxNeighbors, seedRows.length * NEIGHBORS_PER_ITEM)
  let remaining = targetTotal - linked.length
  if (remaining <= 0) {
    return { neighbors: linked.slice(0, maxNeighbors), expandableIds }
  }

  const formalSeedIds = seedRows.filter((r) => r.kind === 'entry').map((r) => r.id)
  const episodeSeedIds = seedRows.filter((r) => r.kind === 'episode').map((r) => r.id)
  const vectorHitSeedIds = new Set<string>()
  const dedupHitsBySeed = new Map<string, Map<string, SeedNeighborHit>>()

  if (formalSeedIds.length || episodeSeedIds.length) {
    const vecResult = await withTx(
      db,
      async (tx, now) => {
        await tx.execute(sql.raw(`set local hnsw.ef_search = ${HNSW_EF_SEARCH}`))
        await tx.execute(sql.raw('set local hnsw.iterative_scan = relaxed_order'))
        const formalHits = await queryHnswLateralPath(
          tx,
          now,
          formalSeedIds,
          excludeIds,
          batchRealms,
          FORMAL_NEIGHBOR_PER_SEED_K,
          FORMAL_NEIGHBOR_MIN_COSINE,
        )
        const episodeHits = await queryHnswLateralPath(
          tx,
          now,
          episodeSeedIds,
          excludeIds,
          batchRealms,
          EPISODE_NEIGHBOR_PER_SEED_K,
          EPISODE_NEIGHBOR_MIN_COSINE,
        )
        return { formalHits, episodeHits }
      },
      { accessMode: 'read only' },
    )
    if (vecResult) {
      recordSeedHits(
        dedupHitsBySeed,
        vecResult.formalHits,
        FORMAL_HIGH_SIM_THRESHOLD,
        vectorHitSeedIds,
      )
      recordSeedHits(
        dedupHitsBySeed,
        vecResult.episodeHits,
        EPISODE_HIGH_SIM_THRESHOLD,
        vectorHitSeedIds,
      )
    }
  }

  const sortedHitsBySeed = new Map<string, SeedNeighborHit[]>()
  for (const [seedId, hitMap] of dedupHitsBySeed.entries()) {
    sortedHitsBySeed.set(
      seedId,
      [...hitMap.values()].sort((a, b) => b.score - a.score),
    )
  }

  const pickedVectorHits = interleaveSeedHitsRoundRobin(
    seedRows.map((r) => r.id),
    sortedHitsBySeed,
    { limit: remaining, seen },
  )

  const highSimVectorNeighbors: EntryRow[] = []
  const vectorNeighbors: EntryRow[] = []
  if (pickedVectorHits.length) {
    const vecIds = pickedVectorHits.map((h) => h.neighborId)
    const fetched = await db.select().from(entries).where(inArray(entries.id, vecIds))
    const byId = new Map(fetched.map((r) => [r.id, r]))
    for (const hit of pickedVectorHits) {
      const row = byId.get(hit.neighborId)
      if (!row) continue
      seen.add(row.id)
      if (hit.highSim) {
        expandableIds.add(row.id)
        highSimVectorNeighbors.push(row)
      } else {
        vectorNeighbors.push(row)
      }
    }
    remaining = targetTotal - linked.length - highSimVectorNeighbors.length - vectorNeighbors.length
  }

  const orderedBaseNeighbors = [...highSimVectorNeighbors, ...linked, ...vectorNeighbors]
  if (remaining <= 0) {
    return {
      neighbors: orderedBaseNeighbors.slice(0, maxNeighbors),
      expandableIds,
    }
  }

  const ftsSeeds = seedRows.filter((r) => !vectorHitSeedIds.has(r.id))
  const ftsNeighbors = await findFtsFallbackNeighbors(db, ftsSeeds, seen, batchRealms, remaining)

  return {
    neighbors: [...orderedBaseNeighbors, ...ftsNeighbors].slice(0, maxNeighbors),
    expandableIds,
  }
}
