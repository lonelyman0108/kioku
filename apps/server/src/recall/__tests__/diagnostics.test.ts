import type { RecallCandidate } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import {
  buildRecallStageDiagnostics,
  formatRecallDiagnosticsReport,
  type CandidateScoreBreakdown,
} from '../diagnostics'
import { parseFulltextCorpusStats } from '../fulltextBackfill'

function makeCandidate(
  overrides: Partial<RecallCandidate> & { entryId: string; shortId: string },
): RecallCandidate {
  return {
    title: overrides.shortId,
    summary: null,
    kind: 'entry',
    isPinned: false,
    bootMode: 'none',
    envs: [],
    realms: [],
    projects: [],
    runtimes: [],
    disclosure: null,
    score: 0.5,
    via: ['semantic'],
    cues: [],
    ...overrides,
  }
}

describe('recall 分阶段排名诊断与完整语料统计解析', () => {
  it('parseFulltextCorpusStats 正确解析对象/字符串并拒绝非法或空统计', () => {
    expect(
      parseFulltextCorpusStats({
        avgdl: '18.5',
        scale: '2.75',
        matched_count: '35',
        idf_map: { gateway: 2.75, timeout: 1.9 },
      }),
    ).toEqual({
      terms: ['gateway', 'timeout'],
      idfByTerm: { gateway: 2.75, timeout: 1.9 },
      avgdl: 18.5,
      scale: 2.75,
      matchedCount: 35,
    })

    expect(
      parseFulltextCorpusStats({
        avgdl: 12,
        scale: 2.4,
        matched_count: 32,
        idf_map: JSON.stringify({ alpha: 2.4, badZero: 0, badNaN: 'x' }),
      }),
    ).toEqual({
      terms: ['alpha'],
      idfByTerm: { alpha: 2.4 },
      avgdl: 12,
      scale: 2.4,
      matchedCount: 32,
    })

    expect(
      parseFulltextCorpusStats({ avgdl: 0, scale: 2.4, matched_count: 10, idf_map: { a: 1 } }),
    ).toBeNull()
    expect(
      parseFulltextCorpusStats({ avgdl: 10, scale: 0, matched_count: 10, idf_map: { a: 1 } }),
    ).toBeNull()
    expect(
      parseFulltextCorpusStats({ avgdl: 10, scale: 2, matched_count: 0, idf_map: { a: 1 } }),
    ).toBeNull()
    expect(
      parseFulltextCorpusStats({ avgdl: 10, scale: 2, matched_count: 5, idf_map: '{bad json' }),
    ).toBeNull()
    expect(
      parseFulltextCorpusStats({ avgdl: 10, scale: 2, matched_count: 5, idf_map: {} }),
    ).toBeNull()
  })

  it('buildRecallStageDiagnostics 准确归类四类结果、交集、对称补算与弱语义场景封禁并输出可读报告', () => {
    const cDirect = makeCandidate({
      entryId: 'e1',
      shortId: 'm-234aa2',
      title: '双路命中',
      score: 0.72,
      via: ['semantic', 'fulltext'],
    })
    const cLink = makeCandidate({
      entryId: 'e2',
      shortId: 'm-234bb2',
      title: '双链扩散命中',
      score: 0.396,
      via: ['link'],
    })
    const cCutoff = makeCandidate({
      entryId: 'e3',
      shortId: 'm-234cc2',
      title: '超限淘汰',
      score: 0.35,
      via: ['fulltext'],
    })
    const cBlocked = makeCandidate({
      entryId: 'e4',
      shortId: 'm-234dd2',
      title: '强场景弱语义静音拦截',
      score: 0.165,
      via: ['semantic'],
    })

    const breakdowns = new Map<string, CandidateScoreBreakdown>([
      [
        'e1',
        {
          entryId: 'e1',
          shortId: 'm-234aa2',
          title: '双路命中',
          semanticScore: 0.8,
          fulltextScore: 0.57,
          baseScore: 0.7195,
          pinBoost: 0,
          sceneDelta: 0,
          sceneBoostBlocked: false,
          preLinkScore: 0.72,
          backfilledCosine: false,
          backfilledFulltext: false,
        },
      ],
      [
        'e3',
        {
          entryId: 'e3',
          shortId: 'm-234cc2',
          title: '超限淘汰',
          semanticScore: 0.3,
          fulltextScore: 0.44,
          baseScore: 0.349,
          pinBoost: 0,
          sceneDelta: 0,
          sceneBoostBlocked: false,
          preLinkScore: 0.35,
          backfilledCosine: true,
          backfilledFulltext: false,
        },
      ],
      [
        'e4',
        {
          entryId: 'e4',
          shortId: 'm-234dd2',
          title: '强场景弱语义静音拦截',
          semanticScore: 0.2,
          fulltextScore: 0.1,
          baseScore: 0.165,
          pinBoost: 0,
          sceneDelta: 0,
          sceneBoostBlocked: true,
          preLinkScore: 0.165,
          backfilledCosine: false,
          backfilledFulltext: true,
        },
      ],
    ])

    const diag = buildRecallStageDiagnostics({
      query: '网关超时排查',
      terms: ['网关', '超时', '排查'],
      useSemantic: true,
      degraded: false,
      useAdaptiveHybrid: true,
      effectiveMinScore: 0.22,
      linkMinScore: 0.22,
      limit: 2,
      perPathLimit: 32,
      bm25TotalMatched: 2,
      bm25RankById: new Map([
        ['e1', 1],
        ['e3', 2],
      ]),
      vectorRankById: new Map([
        ['e1', 1],
        ['e4', 5],
      ]),
      breakdowns,
      linkScoreById: new Map([['e2', 0.396]]),
      linkSeedShortIds: ['m-234aa2'],
      scored: new Map([
        ['e1', cDirect],
        ['e2', cLink],
        ['e3', cCutoff],
        ['e4', cBlocked],
      ]),
      qualifiedViaLink: new Set(['e2']),
      finalResults: [cDirect, cLink],
    })

    expect(diag.intersectionCount).toBe(1)
    expect(diag.ftsOnlyBackfillCount).toBe(1)
    expect(diag.vecOnlyBackfillCount).toBe(1)
    expect(diag.bm25TotalMatched).toBe(2)
    expect(diag.bm25Truncated).toBe(false)
    expect(diag.linkSeedShortIds).toEqual(['m-234aa2'])

    const bySid = new Map(diag.candidates.map((c) => [c.shortId, c]))
    expect(bySid.get('m-234aa2')?.outcome).toBe('included_direct')
    expect(bySid.get('m-234aa2')?.inBothPaths).toBe(true)
    expect(bySid.get('m-234bb2')?.outcome).toBe('included_link')
    expect(bySid.get('m-234bb2')?.linkScore).toBe(0.396)
    expect(bySid.get('m-234cc2')?.outcome).toBe('excluded_limit_cutoff')
    expect(bySid.get('m-234cc2')?.backfilledCosine).toBe(true)
    expect(bySid.get('m-234dd2')?.outcome).toBe('excluded_below_min_score')
    expect(bySid.get('m-234dd2')?.backfilledFulltext).toBe(true)
    expect(bySid.get('m-234dd2')?.sceneBoostBlocked).toBe(true)

    const report = formatRecallDiagnosticsReport(diag, ['m-234aa2', 'm-234dd2', 'm-234zz9'])
    expect(report).toContain('mode=hybrid bm25=2 vec=2 both=1 bfCos=1 bfFts=1')
    expect(report).toContain('expected m-234aa2: outcome=included_direct finalRank=1')
    expect(report).toContain('expected m-234dd2: outcome=excluded_below_min_score')
    expect(report).toContain('(blocked) [bf-fts]')
    expect(report).toContain('expected m-234zz9: missing_from_both_paths')
  })

  it('边界校验：零门槛纯双链归为 included_link，恰 32 条不误报截断，混入摘要挤出正式词条反映真实最终排名', () => {
    const cDirect = makeCandidate({
      entryId: 'e1',
      shortId: 'm-234ea2',
      title: '正式记忆',
      score: 0.3829,
      via: ['semantic'],
    })
    const cLinkOnly = makeCandidate({
      entryId: 'e2',
      shortId: 'm-234eb2',
      title: '纯双链邻居',
      score: 0.286,
      via: ['link'],
    })
    const epTop = makeCandidate({
      entryId: 'ep1',
      shortId: 'm-234ep2',
      kind: 'episode',
      title: '高分摘要',
      score: 0.7128,
      via: ['fulltext'],
    })
    const breakdowns = new Map<string, CandidateScoreBreakdown>([
      [
        'e1',
        {
          entryId: 'e1',
          shortId: 'm-234ea2',
          title: '正式记忆',
          semanticScore: 0.589,
          fulltextScore: 0,
          baseScore: 0.3829,
          pinBoost: 0,
          sceneDelta: 0,
          sceneBoostBlocked: false,
          preLinkScore: 0.3829,
          backfilledCosine: false,
          backfilledFulltext: false,
        },
      ],
    ])

    // 1. effectiveMinScore=0 下纯双链邻居（不在 breakdowns）仍归为 included_link；恰 32 条匹配不误报 bm25Truncated
    const exact32RankMap = new Map(
      Array.from({ length: 32 }, (_, idx) => [`row-${idx + 1}`, idx + 1]),
    )
    const zeroFloorDiag = buildRecallStageDiagnostics({
      query: 'test',
      terms: ['test'],
      useSemantic: true,
      degraded: false,
      useAdaptiveHybrid: true,
      effectiveMinScore: 0,
      linkMinScore: 0,
      limit: 5,
      perPathLimit: 32,
      bm25TotalMatched: 32,
      bm25RankById: exact32RankMap,
      vectorRankById: new Map([['e1', 1]]),
      breakdowns,
      linkScoreById: new Map([['e2', 0.286]]),
      linkSeedShortIds: ['m-234ea2'],
      scored: new Map([
        ['e1', cDirect],
        ['e2', cLinkOnly],
      ]),
      qualifiedViaLink: new Set(['e2']),
      finalResults: [cDirect, cLinkOnly],
    })
    expect(zeroFloorDiag.bm25HitCount).toBe(32)
    expect(zeroFloorDiag.bm25TotalMatched).toBe(32)
    expect(zeroFloorDiag.bm25Truncated).toBe(false)
    expect(formatRecallDiagnosticsReport(zeroFloorDiag)).not.toContain('(trunc)')
    expect(zeroFloorDiag.candidates.find((c) => c.shortId === 'm-234eb2')?.outcome).toBe(
      'included_link',
    )

    // 2. 混入摘要挤出正式词条（limit=1，最终仅返回摘要）：正式词条必须记为 excluded_limit_cutoff 且 finalRank=null
    const episodeDisplaced = buildRecallStageDiagnostics({
      query: 'test',
      terms: ['test'],
      useSemantic: true,
      degraded: false,
      useAdaptiveHybrid: true,
      effectiveMinScore: 0.22,
      linkMinScore: 0.22,
      limit: 1,
      perPathLimit: 32,
      bm25TotalMatched: 33,
      bm25RankById: exact32RankMap,
      vectorRankById: new Map([['e1', 1]]),
      breakdowns,
      linkScoreById: new Map(),
      linkSeedShortIds: ['m-234ea2'],
      scored: new Map([['e1', cDirect]]),
      qualifiedViaLink: new Set(),
      finalResults: [epTop],
    })
    expect(episodeDisplaced.bm25Truncated).toBe(true)
    expect(episodeDisplaced.finalEntryCount).toBe(0)
    expect(episodeDisplaced.candidates.find((c) => c.shortId === 'm-234ea2')).toMatchObject({
      finalRank: null,
      outcome: 'excluded_limit_cutoff',
    })
  })
})
