import type {
  BatchApplySuggestionItem,
  BatchApplySuggestionsRequest,
  BatchApplySuggestionsResponse,
  DreamSuggestionView,
} from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import {
  BATCH_APPLY_CHUNK_SIZE,
  buildEditedSuggestionPayload,
  buildRelatedSuggestionsMap,
  buildSafeBatchPayload,
  checkCaptureIntegrityWithDeadLinks,
  checkDetailCaptureIntegrity,
  chunkBatchItems,
  computeSuggestionIntegrity,
  countSuggestionsByKind,
  formatBatchApplyToast,
  formatCaptureIntegrityWarning,
  highestBootModeOfEntries,
  isHighRiskSuggestion,
  isSafeForBatchSuggestion,
  mergeBatchApplyResponses,
  orderSafeBatchItems,
  parseInboxIdQuery,
  parseInboxKindQuery,
  resolveInitialEditBootMode,
  runChunkedBatchApply,
  suggestionRiskLevel,
} from '../organize'
import { buildSuggestionQueueMetaTags, formatSuggestionQueueImpact } from '../organizeTriggers'

function makeSuggestion(overrides: Partial<DreamSuggestionView> = {}): DreamSuggestionView {
  const entryId = overrides.entryIds?.[0] ?? '11111111-1111-4111-8111-111111111111'
  return {
    id: overrides.id ?? '22222222-2222-4222-8222-222222222222',
    kind: overrides.kind ?? 'tidy',
    entryIds: overrides.entryIds ?? [entryId],
    entryVersions: overrides.entryVersions ?? [2],
    keepId: overrides.keepId ?? entryId,
    entries: overrides.entries ?? [
      {
        id: entryId,
        shortId: 'm-234abc',
        kind: 'entry',
        title: '网络配置（2026-10-01）',
        summary: '旧概要',
        content: '# 网络配置（2026-10-01）\n\n## 当前配置\n- 端口 8443',
        disclosure: null,
        isPinned: true,
        bootMode: 'full',
        envs: [],
        realms: [],
        projects: [],
        runtimes: [],
        topics: [],
        verifiedAt: null,
        lastChangeSummary: null,
        version: 2,
        updatedAt: '2026-10-01T00:00:00Z',
      },
    ],
    proposedTitle: '网络配置',
    proposedSummary: '家庭网络当前端口配置',
    proposedContent: '# 网络配置（2026-10-01）\n\n## 当前配置\n- 端口 8443',
    proposedDisclosure: null,
    proposedChangeSummary: '精简标题并补充概要',
    archivedNotes: null,
    proposedTopics: null,
    proposedEnvs: null,
    proposedRealms: null,
    proposedProjects: null,
    proposedRuntimes: null,
    proposedLinks: null,
    proposedBootMode: null,
    reason: '规范标题并补全概要',
    status: 'pending',
    createdAt: '2026-10-02T00:00:00Z',
    decidedAt: null,
    ...overrides,
  }
}

describe('整理队列关联分组与安全快批载荷', () => {
  it('buildSafeBatchPayload 对纯标题规范不回传旧正文，避免覆盖同期新增双链', () => {
    const tidy = makeSuggestion({ kind: 'tidy' })
    const payload = buildSafeBatchPayload(tidy)
    expect(payload.content).toBeUndefined()
    expect(payload.title).toBe('网络配置')
    expect(payload.summary).toBe('家庭网络当前端口配置')
    expect(payload.applyArchivedNotes).toBe(false)

    const boot = makeSuggestion({ kind: 'adjust_boot_mode', proposedBootMode: 'index' })
    expect(buildSafeBatchPayload(boot)).toEqual({})

    const links = makeSuggestion({
      kind: 'link_entries',
      proposedLinks: [{ targetShortId: 'm-345bcd', reason: '同网络域' }],
    })
    expect(buildSafeBatchPayload(links)).toEqual({
      proposedLinks: [{ targetShortId: 'm-345bcd', reason: '同网络域' }],
    })
  })

  it('orderSafeBatchItems 按启动加载 → 规范/更新 → 补全双链稳定排序', () => {
    const a = makeSuggestion({ id: 's-link', kind: 'link_entries' })
    const b = makeSuggestion({ id: 's-tidy', kind: 'tidy' })
    const c = makeSuggestion({ id: 's-boot', kind: 'adjust_boot_mode' })
    const d = makeSuggestion({ id: 's-link-2', kind: 'link_entries' })
    expect(orderSafeBatchItems([a, b, c, d]).map((x) => x.id)).toEqual([
      's-boot',
      's-tidy',
      's-link',
      's-link-2',
    ])
  })

  it('buildRelatedSuggestionsMap 为共享同一记忆的待确认建议建立双向索引并排除自身', () => {
    const e1 = '11111111-1111-4111-8111-111111111111'
    const e2 = '11111111-1111-4111-8111-111111111112'
    const s1 = makeSuggestion({ id: 's-1', kind: 'tidy', entryIds: [e1] })
    const s2 = makeSuggestion({ id: 's-2', kind: 'link_entries', entryIds: [e1] })
    const s3 = makeSuggestion({ id: 's-3', kind: 'merge_duplicates', entryIds: [e1, e2] })
    const s4 = makeSuggestion({ id: 's-4', kind: 'adjust_boot_mode', entryIds: [e2] })
    const solo = makeSuggestion({
      id: 's-solo',
      kind: 'tidy',
      entryIds: ['11111111-1111-4111-8111-111111111199'],
    })

    const map = buildRelatedSuggestionsMap([s1, s2, s3, s4, solo])
    expect(map.get('s-1')?.map((x) => x.id)).toEqual(['s-2', 's-3'])
    expect(map.get('s-3')?.map((x) => x.id)).toEqual(['s-1', 's-2', 's-4'])
    expect(map.get('s-4')?.map((x) => x.id)).toEqual(['s-3'])
    expect(map.has('s-solo')).toBe(false)
  })

  it('formatBatchApplyToast 准确区分成功、已满足归档与失败及首条失败原因', () => {
    const allOk: BatchApplySuggestionsResponse = {
      results: [
        { id: 'a', status: 'applied' },
        { id: 'b', status: 'rebased' },
      ],
      appliedCount: 1,
      rebasedCount: 1,
      alreadySatisfiedCount: 0,
      failedCount: 0,
    }
    expect(formatBatchApplyToast(allOk)).toEqual({
      title: '已批量应用 2 条安全建议',
      color: 'success',
    })

    const mixedSatisfied: BatchApplySuggestionsResponse = {
      results: [
        { id: 'a', status: 'applied' },
        { id: 'b', status: 'already_satisfied' },
      ],
      appliedCount: 1,
      rebasedCount: 0,
      alreadySatisfiedCount: 1,
      failedCount: 0,
    }
    expect(formatBatchApplyToast(mixedSatisfied)).toEqual({
      title: '已批量应用 1 条，另 1 条已满足并自动归档',
      color: 'success',
    })

    const onlySatisfied: BatchApplySuggestionsResponse = {
      results: [{ id: 'a', status: 'already_satisfied' }],
      appliedCount: 0,
      rebasedCount: 0,
      alreadySatisfiedCount: 1,
      failedCount: 0,
    }
    expect(formatBatchApplyToast(onlySatisfied)).toEqual({
      title: '1 条安全建议已满足，已自动归档',
      color: 'neutral',
    })

    const withFailure: BatchApplySuggestionsResponse = {
      results: [
        { id: 'a', status: 'rebased' },
        { id: 'b', status: 'failed', code: 'links_unavailable', error: '目标双链不可用' },
      ],
      appliedCount: 0,
      rebasedCount: 1,
      alreadySatisfiedCount: 0,
      failedCount: 1,
    }
    expect(formatBatchApplyToast(withFailure)).toEqual({
      title: '批量应用完成：应用 1 条，失败 1 条',
      description: '目标双链不可用',
      color: 'warning',
    })
  })
})

describe('明文告警高风险拦截与安全快批 100 条分片', () => {
  it('含疑似明文凭据告警的建议一律判定为高风险并禁止进入安全快批', () => {
    const cleanTidy = makeSuggestion({ kind: 'tidy' })
    expect(isHighRiskSuggestion(cleanTidy)).toBe(false)
    expect(isSafeForBatchSuggestion(cleanTidy)).toBe(true)
    expect(suggestionRiskLevel(cleanTidy)).toBe('safe')

    const warnedTidy = makeSuggestion({
      kind: 'tidy',
      secretWarnings: [{ label: '个人访问令牌', location: '正文第 3 行' }],
    })
    expect(isHighRiskSuggestion(warnedTidy)).toBe(true)
    expect(isSafeForBatchSuggestion(warnedTidy)).toBe(false)
    expect(suggestionRiskLevel(warnedTidy)).toBe('high')

    const warnedBoot = makeSuggestion({
      kind: 'adjust_boot_mode',
      proposedBootMode: 'index',
      secretWarnings: [{ label: '数据库连接串' }],
    })
    expect(isHighRiskSuggestion(warnedBoot)).toBe(true)
    expect(isSafeForBatchSuggestion(warnedBoot)).toBe(false)
    expect(suggestionRiskLevel(warnedBoot)).toBe('high')

    const warnedLinks = makeSuggestion({
      kind: 'link_entries',
      proposedLinks: [{ targetShortId: 'm-345bcd', reason: '同域' }],
      secretWarnings: [{ label: '接口密钥' }],
    })
    expect(isHighRiskSuggestion(warnedLinks)).toBe(true)
    expect(isSafeForBatchSuggestion(warnedLinks)).toBe(false)

    // 全部建议类型在中栏均统一展示疑似明文标签，同时保留各自原变动摘要
    expect(buildSuggestionQueueMetaTags(warnedBoot, 1).some((tag) => tag.key === 'secret')).toBe(
      true,
    )
    expect(buildSuggestionQueueMetaTags(warnedLinks, 1).some((tag) => tag.key === 'secret')).toBe(
      true,
    )
    expect(buildSuggestionQueueMetaTags(warnedTidy, 2).map((tag) => tag.key)).toEqual([
      'secret',
      'related',
    ])
    expect(formatSuggestionQueueImpact(warnedBoot)).toContain('→')
    expect(formatSuggestionQueueImpact(warnedTidy)).not.toContain('明文')
  })

  it('chunkBatchItems 按契约上限 100 条分片，runChunkedBatchApply 串行提交并汇总计数', async () => {
    expect(BATCH_APPLY_CHUNK_SIZE).toBe(100)
    expect(chunkBatchItems([])).toEqual([])
    expect(chunkBatchItems(Array.from({ length: 100 }, (_, i) => i)).map((c) => c.length)).toEqual([
      100,
    ])
    expect(chunkBatchItems(Array.from({ length: 101 }, (_, i) => i)).map((c) => c.length)).toEqual([
      100, 1,
    ])
    expect(chunkBatchItems(Array.from({ length: 250 }, (_, i) => i)).map((c) => c.length)).toEqual([
      100, 100, 50,
    ])

    const items: BatchApplySuggestionItem[] = Array.from({ length: 250 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      overrides: {},
    }))
    const observedSizes: number[] = []
    let activeCalls = 0
    let maxConcurrency = 0

    const result = await runChunkedBatchApply(items, async (req: BatchApplySuggestionsRequest) => {
      activeCalls++
      maxConcurrency = Math.max(maxConcurrency, activeCalls)
      observedSizes.push(req.items.length)
      await Promise.resolve()
      activeCalls--
      const isLast = req.items.length === 50
      return {
        results: req.items.map((item, idx) =>
          isLast && idx === 0
            ? { id: item.id, status: 'failed' as const, error: '目标不可用' }
            : isLast && idx === 1
              ? { id: item.id, status: 'already_satisfied' as const }
              : {
                  id: item.id,
                  status: idx % 2 === 0 ? ('applied' as const) : ('rebased' as const),
                },
        ),
        appliedCount: isLast ? 24 : 50,
        rebasedCount: isLast ? 24 : 50,
        alreadySatisfiedCount: isLast ? 1 : 0,
        failedCount: isLast ? 1 : 0,
      }
    })

    expect(maxConcurrency).toBe(1)
    expect(observedSizes).toEqual([100, 100, 50])
    expect(result.abortedError).toBeNull()
    expect(result.completedChunks).toBe(3)
    expect(result.totalChunks).toBe(3)
    expect(result.remainingCount).toBe(0)
    expect(result.response.results).toHaveLength(250)
    expect(result.response.appliedCount).toBe(124)
    expect(result.response.rebasedCount).toBe(124)
    expect(result.response.alreadySatisfiedCount).toBe(1)
    expect(result.response.failedCount).toBe(1)

    const merged = mergeBatchApplyResponses([
      {
        results: [{ id: 'a', status: 'applied' }],
        appliedCount: 1,
        rebasedCount: 0,
        alreadySatisfiedCount: 0,
        failedCount: 0,
      },
      {
        results: [{ id: 'b', status: 'failed', error: '冲突' }],
        appliedCount: 0,
        rebasedCount: 0,
        alreadySatisfiedCount: 0,
        failedCount: 1,
      },
    ])
    expect(merged.appliedCount).toBe(1)
    expect(merged.failedCount).toBe(1)
    expect(merged.results).toHaveLength(2)
  })

  it('runChunkedBatchApply 在后续分片出错时保留已完成分片结果并汇报剩余未提交数量', async () => {
    const items: BatchApplySuggestionItem[] = Array.from({ length: 150 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      overrides: {},
    }))
    let callIndex = 0
    const partial = await runChunkedBatchApply(items, async (req) => {
      callIndex++
      if (callIndex === 2) {
        throw new Error('网络中断')
      }
      return {
        results: req.items.map((item) => ({ id: item.id, status: 'applied' as const })),
        appliedCount: req.items.length,
        rebasedCount: 0,
        alreadySatisfiedCount: 0,
        failedCount: 0,
      }
    })
    expect(partial.completedChunks).toBe(1)
    expect(partial.totalChunks).toBe(2)
    expect(partial.remainingCount).toBe(50)
    expect(partial.response.appliedCount).toBe(100)
    expect(partial.abortedError).toBeInstanceOf(Error)
  })
})

describe('手工编辑基线版本、合并保高位常驻与工作台状态安全回归', () => {
  it('merge_duplicates 初始化编辑态 bootMode 取保留目标与待并入来源中的最高常驻等级', () => {
    const keepId = '11111111-1111-4111-8111-111111111111'
    const srcId = '11111111-1111-4111-8111-111111111112'
    const baseEntry = makeSuggestion().entries[0]!

    const mergeFullFromSource = makeSuggestion({
      kind: 'merge_duplicates',
      keepId,
      entryIds: [keepId, srcId],
      entryVersions: [2, 3],
      entries: [
        { ...baseEntry, id: keepId, isPinned: false, bootMode: 'none' },
        { ...baseEntry, id: srcId, shortId: 'm-345bcd', isPinned: true, bootMode: 'full' },
      ],
    })
    expect(resolveInitialEditBootMode(mergeFullFromSource)).toBe('full')

    const mergeIndexFromSource = makeSuggestion({
      kind: 'merge_duplicates',
      keepId,
      entryIds: [keepId, srcId],
      entryVersions: [2, 3],
      entries: [
        { ...baseEntry, id: keepId, isPinned: false, bootMode: 'none' },
        { ...baseEntry, id: srcId, shortId: 'm-345bcd', isPinned: true, bootMode: 'index' },
      ],
    })
    expect(resolveInitialEditBootMode(mergeIndexFromSource)).toBe('index')
    expect(
      highestBootModeOfEntries([
        { isPinned: false, bootMode: 'none' },
        { isPinned: true, bootMode: 'index' },
        { isPinned: true, bootMode: 'full' },
      ]),
    ).toBe('full')
  })

  it('buildEditedSuggestionPayload 在漂移重放仅改元信息时不回传过期正文，冲突与正文编辑带最新基线版本', () => {
    const baseEntry = makeSuggestion().entries[0]!
    const draftBase = {
      title: '更清晰的新标题',
      summary: '新的现行概要',
      content: baseEntry.content,
      disclosure: '',
      changeSummary: '精简标题',
      applyArchivedNotes: false,
      topics: ['network'],
      envs: [],
      realms: [],
      projects: [],
      runtimes: [],
      bootMode: 'full' as const,
    }

    // 漂移可重放且未改正文：省略 content 与 expectedEntryVersions，避免盲传旧正文撞 409
    const replayableSug = makeSuggestion({
      kind: 'tidy',
      syncState: 'replayable',
      entryVersions: [2],
      entries: [{ ...baseEntry, version: 4 }],
    })
    const metaOnlyPayload = buildEditedSuggestionPayload(replayableSug, draftBase, {
      initialContent: baseEntry.content,
    })
    expect(metaOnlyPayload.content).toBeUndefined()
    expect(metaOnlyPayload.expectedEntryVersions).toBeUndefined()
    expect(metaOnlyPayload.title).toBe('更清晰的新标题')

    // 漂移可重放但人工改动了正文：附带最新基线版本 [4]
    const editedBodyPayload = buildEditedSuggestionPayload(
      replayableSug,
      { ...draftBase, content: `${baseEntry.content}\n- 补充说明` },
      { initialContent: baseEntry.content },
    )
    expect(editedBodyPayload.content).toContain('补充说明')
    expect(editedBodyPayload.expectedEntryVersions).toEqual([4])

    // 冲突建议手工编辑：附带最新基线版本 [5]
    const conflictedSug = makeSuggestion({
      kind: 'update',
      syncState: 'conflicted',
      entryVersions: [2],
      entries: [{ ...baseEntry, version: 5 }],
    })
    const conflictedPayload = buildEditedSuggestionPayload(conflictedSug, draftBase, {
      initialContent: baseEntry.content,
    })
    expect(conflictedPayload.content).toBe(baseEntry.content)
    expect(conflictedPayload.expectedEntryVersions).toEqual([5])

    // 经按说明修订后优先使用 revisedEntryVersions
    const revisedPayload = buildEditedSuggestionPayload(conflictedSug, draftBase, {
      initialContent: baseEntry.content,
      revisedEntryVersions: [6],
    })
    expect(revisedPayload.expectedEntryVersions).toEqual([6])

    // 非可修订类型（adjust_boot_mode）绝不透传 expectedEntryVersions，且未改正文时省略 content
    const bootSug = makeSuggestion({
      kind: 'adjust_boot_mode',
      syncState: 'replayable',
      entryVersions: [2],
      entries: [{ ...baseEntry, version: 3 }],
      proposedBootMode: 'index',
    })
    const bootPayload = buildEditedSuggestionPayload(
      bootSug,
      { ...draftBase, bootMode: 'index' },
      { initialContent: baseEntry.content },
    )
    expect(bootPayload.content).toBeUndefined()
    expect(bootPayload.expectedEntryVersions).toBeUndefined()
    expect(bootPayload.bootMode).toBe('index')
  })

  it('parseInboxKindQuery、parseInboxIdQuery 与 countSuggestionsByKind 正确解析与汇总', () => {
    expect(parseInboxKindQuery('tidy')).toBe('tidy')
    expect(parseInboxKindQuery('unknown')).toBe('all')
    expect(parseInboxKindQuery(undefined)).toBe('all')

    expect(parseInboxIdQuery('  s-1  ')).toBe('s-1')
    expect(parseInboxIdQuery([' s-2 ', 's-3'])).toBe('s-2')
    expect(parseInboxIdQuery('   ')).toBeNull()

    const counts = countSuggestionsByKind([
      { kind: 'tidy' },
      { kind: 'tidy' },
      { kind: 'merge_duplicates' },
    ])
    expect(counts.all).toBe(3)
    expect(counts.tidy).toBe(2)
    expect(counts.merge_duplicates).toBe(1)
    expect(counts.link_entries).toBe(0)
  })

  it('消费后端 deadLinkShortIds 保持前后端风险与安全快批判定一致，同时保持存活双链拦截', () => {
    const baseEntry = makeSuggestion().entries[0]!
    const withDeadAndLive = {
      ...baseEntry,
      content: '当前配置参考存活 [[m-234abc]] 与已删 [[m-345bcd]]。',
    }
    const tidyDroppedDead = makeSuggestion({
      kind: 'tidy',
      entries: [withDeadAndLive],
      proposedTitle: baseEntry.title,
      proposedSummary: '精简后概要',
      proposedContent: '当前配置参考存活 [[m-234abc]]。',
      deadLinkShortIds: ['m-345bcd'],
    })
    expect(computeSuggestionIntegrity(tidyDroppedDead)?.missingLinks).toEqual([])
    expect(isHighRiskSuggestion(tidyDroppedDead)).toBe(false)
    expect(suggestionRiskLevel(tidyDroppedDead)).toBe('medium')

    // 仅剥离含死链的重复首行 H1：有 deadLinkShortIds 时允许进入安全快批，无则标高风险
    const titleWithDead = '网络配置 [[m-345bcd]]'
    const dupH1Entry = {
      ...baseEntry,
      title: titleWithDead,
      content: `# ${titleWithDead}\n\n当前配置参考存活 [[m-234abc]]。`,
    }
    const safeDupH1Tidy = makeSuggestion({
      kind: 'tidy',
      entries: [dupH1Entry],
      proposedTitle: '网络配置',
      proposedSummary: '精简后概要',
      proposedContent: '当前配置参考存活 [[m-234abc]]。',
      deadLinkShortIds: ['m-345bcd'],
    })
    expect(isHighRiskSuggestion(safeDupH1Tidy)).toBe(false)
    expect(isSafeForBatchSuggestion(safeDupH1Tidy)).toBe(true)
    expect(suggestionRiskLevel(safeDupH1Tidy)).toBe('safe')

    const tidyDroppedLive = makeSuggestion({
      ...tidyDroppedDead,
      proposedContent: '当前配置已删除全部引用。',
    })
    expect(computeSuggestionIntegrity(tidyDroppedLive)?.missingLinks).toEqual(['m-234abc'])
    expect(isHighRiskSuggestion(tidyDroppedLive)).toBe(true)
    expect(isSafeForBatchSuggestion(tidyDroppedLive)).toBe(false)
    expect(suggestionRiskLevel(tidyDroppedLive)).toBe('high')

    const keepId = '11111111-1111-4111-8111-111111111111'
    const srcId = '11111111-1111-4111-8111-111111111112'
    const mergeDroppedDead = makeSuggestion({
      kind: 'merge_duplicates',
      keepId,
      entryIds: [keepId, srcId],
      entryVersions: [2, 2],
      entries: [
        { ...baseEntry, id: keepId, shortId: 'm-456cde', content: '保留 [[m-234abc]]' },
        {
          ...baseEntry,
          id: srcId,
          shortId: 'm-567def',
          content: '互链 [[m-456cde]] 与 [[m-345bcd]]',
        },
      ],
      proposedContent: '合并后仅保留 [[m-234abc]]',
      deadLinkShortIds: ['m-345bcd'],
    })
    expect(computeSuggestionIntegrity(mergeDroppedDead)?.missingLinks).toEqual([])

    const captureCheck = checkCaptureIntegrityWithDeadLinks(
      withDeadAndLive.content,
      '当前配置参考存活 [[m-234abc]]。',
      ['m-345bcd'],
    )
    expect(captureCheck.intact).toBe(true)
    expect(formatCaptureIntegrityWarning(captureCheck)).toBeNull()

    const detailCheck = checkDetailCaptureIntegrity(
      {
        entry: {
          ...withDeadAndLive,
          deviceKey: null,
          projectSlug: null,
          createdAt: '2026-10-01T00:00:00Z',
          validTo: null,
          deletedAt: null,
          summary: withDeadAndLive.summary ?? null,
          bootMode: 'none',
        },
        outboundLinks: [
          { shortId: 'm-234abc', title: '存活目标', kind: 'entry', direction: 'outgoing' },
        ],
        backlinks: [],
      },
      '当前配置参考存活 [[m-234abc]]。',
    )
    expect(detailCheck.intact).toBe(true)
    expect(detailCheck.missingLinks).toEqual([])
  })
})
