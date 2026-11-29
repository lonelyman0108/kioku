import type { BatchApplySuggestionsResponse, DreamSuggestionView } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import {
  buildRelatedSuggestionsMap,
  buildSafeBatchPayload,
  formatBatchApplyToast,
  orderSafeBatchItems,
} from '../organize'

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
