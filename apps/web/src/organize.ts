import type {
  ApplySuggestionRequest,
  BatchApplySuggestionsResponse,
  DreamSuggestionKind,
  DreamSuggestionView,
} from '@kioku/contracts'

export function baseEntryOfSuggestion(s: DreamSuggestionView) {
  if (s.keepId) {
    return s.entries.find((e) => e.id === s.keepId) ?? s.entries[0] ?? null
  }
  return s.entries[0] ?? null
}

// 为每条建议找出共享同一关联记忆的其他待确认建议，供列表轻标签与审校台快捷切换使用
export function buildRelatedSuggestionsMap(
  items: readonly DreamSuggestionView[],
): Map<string, DreamSuggestionView[]> {
  const byEntryId = new Map<string, DreamSuggestionView[]>()
  for (const item of items) {
    for (const entryId of item.entryIds) {
      let list = byEntryId.get(entryId)
      if (!list) {
        list = []
        byEntryId.set(entryId, list)
      }
      list.push(item)
    }
  }

  const relatedMap = new Map<string, DreamSuggestionView[]>()
  for (const item of items) {
    const seen = new Set<string>([item.id])
    const siblings: DreamSuggestionView[] = []
    for (const entryId of item.entryIds) {
      for (const cand of byEntryId.get(entryId) ?? []) {
        if (seen.has(cand.id)) continue
        seen.add(cand.id)
        siblings.push(cand)
      }
    }
    if (siblings.length > 0) {
      relatedMap.set(item.id, siblings)
    }
  }
  return relatedMap
}

function safeBatchRank(kind: DreamSuggestionKind): number {
  if (kind === 'adjust_boot_mode') return 0
  if (kind === 'tidy' || kind === 'update') return 1
  if (kind === 'link_entries') return 2
  return 3
}

export function orderSafeBatchItems(items: readonly DreamSuggestionView[]): DreamSuggestionView[] {
  return items
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const rankDiff = safeBatchRank(a.item.kind) - safeBatchRank(b.item.kind)
      return rankDiff !== 0 ? rankDiff : a.idx - b.idx
    })
    .map((x) => x.item)
}

// 构造安全快批载荷：纯标题或概要规范绝不回传旧正文，避免覆盖同批或期间新补的双链
export function buildSafeBatchPayload(s: DreamSuggestionView): ApplySuggestionRequest {
  if (s.kind === 'adjust_boot_mode') return {}
  if (s.kind === 'link_entries') return { proposedLinks: s.proposedLinks ?? [] }
  const base = baseEntryOfSuggestion(s)
  const nextSummary =
    s.proposedSummary !== undefined &&
    s.proposedSummary !== null &&
    s.proposedSummary.trim() !== (base?.summary?.trim() ?? '')
      ? s.proposedSummary.trim() || null
      : undefined
  return {
    ...(s.proposedTitle?.trim() ? { title: s.proposedTitle.trim() } : {}),
    ...(nextSummary !== undefined ? { summary: nextSummary } : {}),
    applyArchivedNotes: false,
    ...(s.proposedChangeSummary?.trim() ? { changeSummary: s.proposedChangeSummary.trim() } : {}),
  }
}

export function formatBatchApplyToast(res: BatchApplySuggestionsResponse): {
  title: string
  description?: string
  color: 'success' | 'neutral' | 'warning' | 'error'
} {
  const written = res.appliedCount + res.rebasedCount
  const satisfied = res.alreadySatisfiedCount
  const failed = res.failedCount
  const firstFailedError = res.results.find((item) => item.status === 'failed')?.error

  if (failed === 0) {
    if (written > 0 && satisfied > 0) {
      return {
        title: `已批量应用 ${written} 条，另 ${satisfied} 条已满足并自动归档`,
        color: 'success',
      }
    }
    if (written === 0 && satisfied > 0) {
      return {
        title: `${satisfied} 条安全建议已满足，已自动归档`,
        color: 'neutral',
      }
    }
    return {
      title: `已批量应用 ${written} 条安全建议`,
      color: 'success',
    }
  }

  const parts: string[] = []
  if (written > 0) parts.push(`应用 ${written} 条`)
  if (satisfied > 0) parts.push(`已满足归档 ${satisfied} 条`)
  parts.push(`失败 ${failed} 条`)
  return {
    title: `批量应用完成：${parts.join('，')}`,
    ...(firstFailedError ? { description: firstFailedError } : {}),
    color: written + satisfied > 0 ? 'warning' : 'error',
  }
}
