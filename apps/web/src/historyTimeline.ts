import type {
  EntryActorMeta,
  EntryEventType,
  EntryHistoryItem,
  EntryRecentHistoryItem,
  EntrySnapshot,
} from '@kioku/contracts'

import {
  computeStructuredDiff,
  diffEntrySnapshots,
  type SnapshotFieldChange,
  type StructuredDiff,
} from './diff'
import { t } from './i18n'
import { icons } from './icons'
import {
  entryFieldLabel,
  eventTypeLabels,
  resolveActorDisplay,
  type ActorFilterGroup,
} from './labels'
import { splitWikiLinks } from './markdown'

export type HistorySourceFilter = 'all' | ActorFilterGroup
export type HistoryNatureFilter = 'all' | 'version' | 'archive'
export type HistoryChangeType =
  'content_update' | 'meta_only' | 'create' | 'restore' | 'lifecycle' | 'archive'
export type HistoryChangeTypeFilter = 'all' | HistoryChangeType

export interface HistorySourceOption {
  value: HistorySourceFilter
  label: string
  icon: string
}

export interface HistoryChangeTypeOption {
  value: HistoryChangeType
  label: string
  icon: string
  count: number
}

export interface HistoryFilterState {
  query: string
  nature: HistoryNatureFilter
  source: HistorySourceFilter
  changeType: HistoryChangeTypeFilter
}

export interface ComputedHistoryItemMeta {
  previousItemId: number | null
  previousSnapshot: EntrySnapshot | null
  fieldChanges: SnapshotFieldChange[]
  diff: StructuredDiff
  hasContentDiff: boolean
}

export interface HistoryCompareBaseOption {
  value: string
  label: string
  description?: string
}

export type HistoryInspectTab = 'diff' | 'snapshot'

export interface HistoryInspectorState {
  before: string | null
  after: string | null
  fieldChanges: SnapshotFieldChange[]
  hasContentDiff: boolean
  emptyNote: string
}

export const HISTORY_INSPECT_TABS: readonly {
  value: HistoryInspectTab
  label: string
  icon: string
}[] = [
  {
    value: 'diff',
    get label() {
      return t('history.tab.diff')
    },
    icon: icons.compare,
  },
  {
    value: 'snapshot',
    get label() {
      return t('history.tab.snapshot')
    },
    icon: icons.file,
  },
]

export const HISTORY_DIFF_LAYOUTS: readonly {
  value: 'unified' | 'split'
  label: string
  icon: string
}[] = [
  {
    value: 'unified',
    get label() {
      return t('history.layout.unified')
    },
    icon: icons.unifiedDiff,
  },
  {
    value: 'split',
    get label() {
      return t('history.layout.split')
    },
    icon: icons.splitPane,
  },
]

export const HISTORY_DIFF_CONTEXTS: readonly {
  value: 'folded' | 'full'
  label: string
  icon: string
}[] = [
  {
    value: 'folded',
    get label() {
      return t('history.context.folded')
    },
    icon: icons.foldVertical,
  },
  {
    value: 'full',
    get label() {
      return t('history.context.full')
    },
    icon: icons.unfoldVertical,
  },
]

export const HISTORY_SOURCE_OPTIONS: readonly HistorySourceOption[] = [
  {
    value: 'all',
    get label() {
      return t('history.source.all')
    },
    icon: icons.layers,
  },
  {
    value: 'self',
    get label() {
      return t('history.source.self')
    },
    icon: icons.account,
  },
  {
    value: 'agent',
    get label() {
      return t('history.source.agent')
    },
    icon: icons.bot,
  },
  {
    value: 'dream',
    get label() {
      return t('history.source.dream')
    },
    icon: icons.sparkles,
  },
]

export const HISTORY_CHANGE_TYPE_ORDER: readonly HistoryChangeType[] = [
  'content_update',
  'meta_only',
  'create',
  'restore',
  'lifecycle',
  'archive',
]

export const HISTORY_CHANGE_TYPE_META: Readonly<
  Record<HistoryChangeType, { label: string; icon: string }>
> = {
  content_update: {
    get label() {
      return t('history.changeType.content_update')
    },
    icon: icons.edit,
  },
  meta_only: {
    get label() {
      return t('history.changeType.meta_only')
    },
    icon: icons.sliders,
  },
  create: {
    get label() {
      return t('history.changeType.create')
    },
    icon: icons.add,
  },
  restore: {
    get label() {
      return t('history.changeType.restore')
    },
    icon: icons.restore,
  },
  lifecycle: {
    get label() {
      return t('history.changeType.lifecycle')
    },
    icon: icons.remove,
  },
  archive: {
    get label() {
      return t('history.changeType.archive')
    },
    icon: icons.history,
  },
}

export function historyEventTypeLabel(eventType: EntryEventType): string {
  return eventTypeLabels[eventType]
}

export function historyItemVersion(
  item: Pick<EntryHistoryItem, 'eventType' | 'version' | 'snapshot'>,
): number | null {
  if (item.eventType === 'archive_note') return null
  return item.version ?? item.snapshot?.version ?? null
}

export function historyItemTimestamp(
  item: Pick<EntryHistoryItem, 'occurredAt' | 'createdAt'>,
): string {
  return item.occurredAt ?? item.createdAt
}

export function historySummaryText(
  item: Pick<EntryHistoryItem, 'eventType' | 'changeSummary' | 'diffMeta'>,
): string {
  const explicit = item.changeSummary?.trim()
  if (explicit) return explicit
  const fields = item.diffMeta?.changedFields ?? []
  if (fields.length > 0) {
    return t('history.summaryWithFields', {
      action: historyEventTypeLabel(item.eventType),
      fields: fields.map(entryFieldLabel).join(t('common.listSep')),
    })
  }
  return historyEventTypeLabel(item.eventType)
}

export function plainHistoryWikiText(
  text: string,
  linkedTitles: Readonly<Record<string, string>> | null | undefined,
): string {
  return splitWikiLinks(text)
    .map((seg) => {
      if (!seg.link) return seg.text
      const { shortId, alias } = seg.link
      const resolved =
        linkedTitles && Object.hasOwn(linkedTitles, shortId) ? linkedTitles[shortId] : null
      return alias ?? resolved ?? shortId
    })
    .join('')
}

function unwrapOuterParens(raw: string): string {
  let text = raw.trim()
  while (text.length >= 2) {
    const open = text[0]
    const close = text[text.length - 1]
    if (!((open === '(' && close === ')') || (open === '（' && close === '）'))) break
    let depth = 0
    let wrapsEntire = true
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (ch === open) depth++
      else if (ch === close) {
        depth--
        if (depth === 0 && i < text.length - 1) {
          wrapsEntire = false
          break
        }
      }
    }
    if (!wrapsEntire || depth !== 0) break
    text = text.slice(1, -1).trim()
  }
  return text
}

function dedupeNestedPrefix(base: string, detail: string): string | null {
  const cleanBase = base.trim()
  const cleanDetail = detail.trim()
  if (!cleanDetail) return null
  if (cleanDetail.toLowerCase() === cleanBase.toLowerCase()) return null

  if (cleanDetail.toLowerCase().startsWith(cleanBase.toLowerCase())) {
    const afterBase = cleanDetail.slice(cleanBase.length)
    if (afterBase && !/^[\s(（\-–—/·:：]/.test(afterBase)) return cleanDetail
    const tail = afterBase.trim()
    if (!tail) return null
    const strippedSep = tail.replace(/^[-–—/·:：]\s*/, '').trim()
    const unwrapped = unwrapOuterParens(strippedSep)
    if (!unwrapped || unwrapped.toLowerCase() === cleanBase.toLowerCase()) return null
    return unwrapped
  }

  return cleanDetail
}

const CJK_RE = /[\u3400-\u9fff]/

// 归一化历史来源展示：以「/」替代内部「·」避免与元信息分隔符冲突，并去重嵌套客户端名
export function formatHistoryActorLabel(actor: string, actorMeta?: EntryActorMeta | null): string {
  const raw = resolveActorDisplay(actor, actorMeta).label.trim()
  if (!raw) return t('labels.actor.system')
  const normalized = raw.replace(/\s*·\s*/g, ' / ')
  const match = /^(?:(Agent)\s*\/\s*)?([^/（(]+?)\s*[（(](.+)[）)]$/.exec(normalized)
  if (!match) return normalized

  const agentPrefix = match[1] ? `${match[1]} / ` : ''
  const base = match[2]!.trim()
  const detail = match[3]!.trim()
  const cleanDetail = dedupeNestedPrefix(base, detail)
  if (!cleanDetail) return `${agentPrefix}${base}`

  if (CJK_RE.test(base) || CJK_RE.test(cleanDetail)) {
    return `${agentPrefix}${base}（${cleanDetail}）`
  }
  return `${agentPrefix}${base} (${cleanDetail})`
}

// 预计算每条带正文版本与上一版本的结构化属性及正文差异
export function computeHistoryMetaMap(
  items: readonly EntryHistoryItem[],
): Map<number, ComputedHistoryItemMeta> {
  const map = new Map<number, ComputedHistoryItemMeta>()
  for (let i = 0; i < items.length; i++) {
    const curr = items[i]!
    if (!curr.snapshot) continue
    let prevItemId: number | null = null
    let prevSnap: EntrySnapshot | null = null
    for (let j = i + 1; j < items.length; j++) {
      if (items[j]?.snapshot) {
        prevItemId = items[j]!.id
        prevSnap = items[j]!.snapshot!
        break
      }
    }
    const fieldChanges = diffEntrySnapshots(prevSnap, curr.snapshot)
    const diff = computeStructuredDiff(prevSnap ? prevSnap.content : null, curr.snapshot.content)
    map.set(curr.id, {
      previousItemId: prevItemId,
      previousSnapshot: prevSnap,
      fieldChanges,
      diff,
      hasContentDiff: diff.addedCount > 0 || diff.removedCount > 0,
    })
  }
  return map
}

export function classifyHistoryChangeType(
  item: EntryHistoryItem,
  meta?: ComputedHistoryItemMeta | null,
): HistoryChangeType {
  switch (item.eventType) {
    case 'archive_note':
      return 'archive'
    case 'create':
      return 'create'
    case 'restore':
      return 'restore'
    case 'delete':
    case 'undelete':
      return 'lifecycle'
    case 'update': {
      if (meta) return meta.hasContentDiff ? 'content_update' : 'meta_only'
      const dm = item.diffMeta
      if (dm) {
        const contentChanged =
          dm.changedFields.includes('content') || dm.contentCharsBefore !== dm.contentCharsAfter
        return contentChanged ? 'content_update' : 'meta_only'
      }
      return 'content_update'
    }
  }
}

export function countHistoryNatures(items: readonly EntryHistoryItem[]): {
  total: number
  versionCount: number
  archiveCount: number
} {
  let archiveCount = 0
  for (const item of items) {
    if (item.eventType === 'archive_note') archiveCount++
  }
  return {
    total: items.length,
    versionCount: items.length - archiveCount,
    archiveCount,
  }
}

export function availableHistoryChangeTypes(
  items: readonly EntryHistoryItem[],
  metaMap: ReadonlyMap<number, ComputedHistoryItemMeta>,
): HistoryChangeTypeOption[] {
  const counts = new Map<HistoryChangeType, number>()
  for (const item of items) {
    const kind = classifyHistoryChangeType(item, metaMap.get(item.id))
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  const out: HistoryChangeTypeOption[] = []
  for (const value of HISTORY_CHANGE_TYPE_ORDER) {
    const count = counts.get(value) ?? 0
    if (count > 0) {
      out.push({ value, ...HISTORY_CHANGE_TYPE_META[value], count })
    }
  }
  return out
}

export function filterHistoryItems(
  items: readonly EntryHistoryItem[],
  metaMap: ReadonlyMap<number, ComputedHistoryItemMeta>,
  filter: HistoryFilterState,
  resolveText: (text: string) => string = (text) => text,
): EntryHistoryItem[] {
  const q = filter.query.trim().toLowerCase()
  return items.filter((item) => {
    if (filter.nature === 'version' && item.eventType === 'archive_note') return false
    if (filter.nature === 'archive' && item.eventType !== 'archive_note') return false

    const actor = resolveActorDisplay(item.actor, item.actorMeta)
    if (filter.source !== 'all' && actor.group !== filter.source) return false

    const computedMeta = metaMap.get(item.id)
    const changeType = classifyHistoryChangeType(item, computedMeta)
    if (filter.changeType !== 'all' && changeType !== filter.changeType) return false

    if (!q) return true
    if (item.changeSummary?.toLowerCase().includes(q)) return true
    if (item.changeSummary && resolveText(item.changeSummary).toLowerCase().includes(q)) {
      return true
    }
    if (item.snapshot?.title.toLowerCase().includes(q)) return true
    if (actor.label.toLowerCase().includes(q)) return true
    if (formatHistoryActorLabel(item.actor, item.actorMeta).toLowerCase().includes(q)) return true
    if (historyEventTypeLabel(item.eventType).toLowerCase().includes(q)) return true
    if (HISTORY_CHANGE_TYPE_META[changeType].label.toLowerCase().includes(q)) return true

    if (computedMeta) {
      if (
        computedMeta.fieldChanges.some(
          (fc) =>
            fc.label.toLowerCase().includes(q) ||
            fc.before.toLowerCase().includes(q) ||
            fc.after.toLowerCase().includes(q),
        )
      ) {
        return true
      }
      if (
        computedMeta.diff.lines.some(
          (line) => line.kind !== 'same' && line.text.toLowerCase().includes(q),
        )
      ) {
        return true
      }
    }
    return false
  })
}

export function buildCompareBaseOptions(
  activeItem: EntryHistoryItem | null,
  activeMeta: ComputedHistoryItemMeta | null | undefined,
  snapshotItems: readonly (EntryHistoryItem & { snapshot: EntrySnapshot })[],
  formatRelativeFn: (iso: string) => string,
  resolveText: (text: string) => string = (text) => text,
): HistoryCompareBaseOption[] {
  if (!activeItem?.snapshot) return []
  const prev = activeMeta?.previousSnapshot ?? null
  const prevItemId = activeMeta?.previousItemId ?? null
  const opts: HistoryCompareBaseOption[] = [
    {
      value: 'prev',
      label: prev
        ? t('history.comparePrevVersion', { version: prev.version })
        : t('history.compareInitial'),
    },
  ]
  for (const cand of snapshotItems) {
    if (cand.id === activeItem.id) continue
    if (prevItemId !== null && cand.id === prevItemId) continue
    const summary = resolveText(historySummaryText(cand)).trim()
    opts.push({
      value: String(cand.id),
      label: t('history.compareVersion', {
        version: cand.snapshot.version,
        time: formatRelativeFn(historyItemTimestamp(cand)),
      }),
      ...(summary ? { description: summary } : {}),
    })
  }
  return opts
}

export function lifecycleEmptyDiffNote(
  eventType: EntryEventType,
  isCustomBase: boolean,
): string | null {
  if (isCustomBase) return null
  if (eventType === 'delete') return t('history.note.delete')
  if (eventType === 'undelete') return t('history.note.undelete')
  return null
}

// 计算右侧审查区的对比基准、属性差异、正文差异标志与无变更说明
export function resolveHistoryInspector(
  activeItem: EntryHistoryItem | null,
  activeMeta: ComputedHistoryItemMeta | null | undefined,
  customBaseItem: (EntryHistoryItem & { snapshot: EntrySnapshot }) | null,
): HistoryInspectorState {
  const afterSnap = activeItem?.snapshot ?? null
  const beforeSnap = customBaseItem?.snapshot ?? activeMeta?.previousSnapshot ?? null
  const fieldChanges =
    customBaseItem && afterSnap
      ? diffEntrySnapshots(customBaseItem.snapshot, afterSnap)
      : (activeMeta?.fieldChanges ?? [])
  const hasContentDiff =
    customBaseItem && afterSnap
      ? customBaseItem.snapshot.content.replace(/\r\n/g, '\n') !==
        afterSnap.content.replace(/\r\n/g, '\n')
      : Boolean(activeMeta?.hasContentDiff)

  const lifecycleNote = activeItem
    ? lifecycleEmptyDiffNote(activeItem.eventType, Boolean(customBaseItem))
    : null
  const emptyNote =
    lifecycleNote ??
    (fieldChanges.length ? t('history.note.metaOnly') : t('history.note.unchanged'))

  return {
    before: beforeSnap?.content ?? null,
    after: afterSnap?.content ?? null,
    fieldChanges,
    hasContentDiff,
    emptyNote,
  }
}

// 折叠右轨近期演进中连续出现的历史归档记录，避免同批多条归档挤掉真实版本预览
export function compactRailHistory(
  items: readonly EntryRecentHistoryItem[],
  limit = 3,
): EntryRecentHistoryItem[] {
  if (!items.length || limit <= 0) return []
  const collapsed: EntryRecentHistoryItem[] = []
  let i = 0
  while (i < items.length && collapsed.length < limit) {
    const curr = items[i]!
    if (curr.eventType !== 'archive_note') {
      collapsed.push(curr)
      i++
      continue
    }
    let runEnd = i + 1
    while (runEnd < items.length && items[runEnd]?.eventType === 'archive_note') {
      runEnd++
    }
    const runCount = runEnd - i
    if (runCount > 1) {
      collapsed.push({
        ...curr,
        changeSummary: t('history.compactArchiveRun', { count: runCount }),
      })
    } else {
      collapsed.push(curr)
    }
    i = runEnd
  }
  return collapsed
}
