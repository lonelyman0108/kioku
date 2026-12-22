import type { RecallCandidate, RecallVia } from '@kioku/contracts'

export type RecallCandidateOutcome =
  'included_direct' | 'included_link' | 'excluded_below_min_score' | 'excluded_limit_cutoff'

export interface RecallStageCandidateDiagnostic {
  entryId: string
  shortId: string
  title: string
  bm25Rank: number | null
  vectorRank: number | null
  inBothPaths: boolean
  backfilledCosine: boolean
  backfilledFulltext: boolean
  semanticScore: number
  fulltextScore: number
  baseScore: number
  pinBoost: number
  sceneDelta: number
  sceneBoostBlocked: boolean
  linkScore: number | null
  finalScore: number
  via: RecallVia[]
  finalRank: number | null
  outcome: RecallCandidateOutcome
}

export interface RecallStageDiagnostics {
  query: string
  terms: string[]
  useSemantic: boolean
  degraded: boolean
  useAdaptiveHybrid: boolean
  effectiveMinScore: number
  linkMinScore: number
  limit: number
  perPathLimit: number
  bm25HitCount: number
  bm25TotalMatched: number
  bm25Truncated: boolean
  vectorHitCount: number
  intersectionCount: number
  ftsOnlyBackfillCount: number
  vecOnlyBackfillCount: number
  linkSeedShortIds: string[]
  linkNeighborCount: number
  finalEntryCount: number
  candidates: RecallStageCandidateDiagnostic[]
}

export interface CandidateScoreBreakdown {
  entryId: string
  shortId: string
  title: string
  semanticScore: number
  fulltextScore: number
  baseScore: number
  pinBoost: number
  sceneDelta: number
  sceneBoostBlocked: boolean
  preLinkScore: number
  backfilledCosine: boolean
  backfilledFulltext: boolean
}

export interface BuildRecallDiagnosticsInput {
  query: string
  terms: readonly string[]
  useSemantic: boolean
  degraded: boolean
  useAdaptiveHybrid: boolean
  effectiveMinScore: number
  linkMinScore: number
  limit: number
  perPathLimit: number
  bm25TotalMatched: number
  bm25RankById: ReadonlyMap<string, number>
  vectorRankById: ReadonlyMap<string, number>
  breakdowns: ReadonlyMap<string, CandidateScoreBreakdown>
  linkScoreById: ReadonlyMap<string, number>
  linkSeedShortIds: readonly string[]
  scored: ReadonlyMap<string, RecallCandidate>
  qualifiedViaLink: ReadonlySet<string>
  finalResults: readonly RecallCandidate[]
}

// 组装召回全链路分阶段排名诊断：输出 BM25/向量原始排名、双路交集、对称补算及入选/淘汰原因
export function buildRecallStageDiagnostics(
  input: BuildRecallDiagnosticsInput,
): RecallStageDiagnostics {
  const finalRankById = new Map<string, number>()
  let finalEntryCount = 0
  for (let i = 0; i < input.finalResults.length; i++) {
    const item = input.finalResults[i]!
    if (item.kind === 'entry') {
      finalRankById.set(item.entryId, i + 1)
      finalEntryCount++
    }
  }

  let intersectionCount = 0
  let ftsOnlyBackfillCount = 0
  let vecOnlyBackfillCount = 0
  const candidates: RecallStageCandidateDiagnostic[] = []

  for (const [entryId, cand] of input.scored.entries()) {
    const bm25Rank = input.bm25RankById.get(entryId) ?? null
    const vectorRank = input.vectorRankById.get(entryId) ?? null
    const inBothPaths = bm25Rank !== null && vectorRank !== null
    if (inBothPaths) intersectionCount++

    const bd = input.breakdowns.get(entryId)
    const backfilledCosine = bd?.backfilledCosine ?? false
    const backfilledFulltext = bd?.backfilledFulltext ?? false
    if (backfilledCosine) ftsOnlyBackfillCount++
    if (backfilledFulltext) vecOnlyBackfillCount++

    const linkScore = input.linkScoreById.get(entryId) ?? null
    const finalRank = finalRankById.get(entryId) ?? null
    const passedThreshold =
      cand.score >= input.effectiveMinScore || input.qualifiedViaLink.has(entryId)

    let outcome: RecallCandidateOutcome
    if (finalRank !== null) {
      outcome =
        bd !== undefined && bd.preLinkScore >= input.effectiveMinScore
          ? 'included_direct'
          : 'included_link'
    } else if (passedThreshold) {
      outcome = 'excluded_limit_cutoff'
    } else {
      outcome = 'excluded_below_min_score'
    }

    candidates.push({
      entryId,
      shortId: cand.shortId,
      title: cand.title,
      bm25Rank,
      vectorRank,
      inBothPaths,
      backfilledCosine,
      backfilledFulltext,
      semanticScore: Number((bd?.semanticScore ?? 0).toFixed(4)),
      fulltextScore: Number((bd?.fulltextScore ?? 0).toFixed(4)),
      baseScore: Number((bd?.baseScore ?? 0).toFixed(4)),
      pinBoost: Number((bd?.pinBoost ?? 0).toFixed(4)),
      sceneDelta: Number((bd?.sceneDelta ?? 0).toFixed(4)),
      sceneBoostBlocked: bd?.sceneBoostBlocked ?? false,
      linkScore,
      finalScore: cand.score,
      via: [...cand.via],
      finalRank,
      outcome,
    })
  }

  candidates.sort((a, b) => {
    const aRank = a.finalRank ?? Number.MAX_SAFE_INTEGER
    const bRank = b.finalRank ?? Number.MAX_SAFE_INTEGER
    if (aRank !== bRank) return aRank - bRank
    return b.finalScore - a.finalScore || a.shortId.localeCompare(b.shortId)
  })

  const bm25TotalMatched = Math.max(input.bm25RankById.size, input.bm25TotalMatched)

  return {
    query: input.query,
    terms: [...input.terms],
    useSemantic: input.useSemantic,
    degraded: input.degraded,
    useAdaptiveHybrid: input.useAdaptiveHybrid,
    effectiveMinScore: input.effectiveMinScore,
    linkMinScore: input.linkMinScore,
    limit: input.limit,
    perPathLimit: input.perPathLimit,
    bm25HitCount: input.bm25RankById.size,
    bm25TotalMatched,
    bm25Truncated: bm25TotalMatched > input.perPathLimit,
    vectorHitCount: input.vectorRankById.size,
    intersectionCount,
    ftsOnlyBackfillCount,
    vecOnlyBackfillCount,
    linkSeedShortIds: [...input.linkSeedShortIds],
    linkNeighborCount: input.linkScoreById.size,
    finalEntryCount,
    candidates,
  }
}

// 格式化离线分阶段排名诊断摘要，便于评测脚本与单测定位 Top-32 截断、融合落选或门槛过滤原因
export function formatRecallDiagnosticsReport(
  diag: RecallStageDiagnostics,
  expectedShortIds?: readonly string[],
): string {
  const header = [
    `[recall-diag] query="${diag.query}" mode=${diag.useAdaptiveHybrid ? 'hybrid' : 'fulltext'}`,
    `bm25=${diag.bm25HitCount}${diag.bm25Truncated ? '(trunc)' : ''}`,
    `vec=${diag.vectorHitCount}`,
    `both=${diag.intersectionCount}`,
    `bfCos=${diag.ftsOnlyBackfillCount}`,
    `bfFts=${diag.vecOnlyBackfillCount}`,
    `min=${diag.effectiveMinScore}`,
    `out=${diag.finalEntryCount}/${diag.limit}`,
  ].join(' ')

  const lines = [header]
  const byShortId = new Map(diag.candidates.map((c) => [c.shortId, c]))
  if (expectedShortIds?.length) {
    for (const sid of expectedShortIds) {
      const c = byShortId.get(sid)
      if (!c) {
        lines.push(`  expected ${sid}: missing_from_both_paths`)
      } else {
        lines.push(
          `  expected ${sid}: outcome=${c.outcome} finalRank=${c.finalRank ?? '-'} score=${c.finalScore.toFixed(4)} bm25Rank=${c.bm25Rank ?? '-'} vecRank=${c.vectorRank ?? '-'} sem=${c.semanticScore.toFixed(3)} fts=${c.fulltextScore.toFixed(3)} scene=${c.sceneDelta.toFixed(3)}${c.sceneBoostBlocked ? '(blocked)' : ''}${c.backfilledFulltext ? ' [bf-fts]' : ''}${c.backfilledCosine ? ' [bf-cos]' : ''}`,
        )
      }
    }
  }
  return lines.join('\n')
}
