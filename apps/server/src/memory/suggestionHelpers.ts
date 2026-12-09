import {
  applyMarkdownAppend,
  createMarkdownFenceTracker,
  DEFAULT_LOCALE,
  effectiveBootMode,
  extractMarkdownHeadings,
  extractTargetShortIds,
  normalizeShortId,
  normalizeSlugList,
  redirectWikiLinksInContent,
  stripDuplicateLeadingHeading,
  type ApplySuggestionRequest,
  type DreamSuggestionKind,
  type EntryDiffMeta,
  type EntrySnapshot,
  type EpisodeState,
  type Locale,
  type PinnedGroup,
} from '@kioku/contracts'
import { and, asc, desc, eq, ne, sql, type SQL } from 'drizzle-orm'

import type { Tx } from '../db/client'
import { dreamSuggestions, entries, entryEvents } from '../db/schema'
import { t } from '../i18n'
import { localizedMemoryError } from './errors'

type EntryRow = typeof entries.$inferSelect

function cleanOptionalText(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

function sameNormalizedList(a: readonly string[], b: readonly string[]): boolean {
  return sameStringList(normalizeSlugList(a), normalizeSlugList(b))
}

const REDIRECT_SUMMARY_RE =
  /^(?:合并重定向：|合併重新導向：|Merge redirect:\s*)(.+?)\s*→\s*\[\[(m-[2-9a-hjkmnp-tv-z]{6,8})\]\]$/
const REDIRECT_SOURCE_LINK_RE = /\[\[(m-[2-9a-hjkmnp-tv-z]{6,8})\]\]/gi
const APPENDED_LINK_LINE_RE =
  /^- \[\[(m-[2-9a-hjkmnp-tv-z]{6,8})(?:\|[^\]\r\n]{1,200})?\]\](?:(?:：|: ).*)?$/
const RELATED_MEMORIES_HEADINGS = new Set(['相关记忆', '相關記憶', 'related memories'])
export const isRelatedMemoriesHeading = (h: string) =>
  RELATED_MEMORIES_HEADINGS.has(h.trim().toLowerCase())
const H2_HEADING_LINE_RE = /^ {0,3}##[ \t]+(.+?)\s*$/

export type MaintenanceContentOp =
  | { kind: 'redirect'; redirectMap: Map<string, string> }
  | {
      kind: 'append_links'
      items: { anchorHeading: string | null; line: string; targetShortId: string }[]
    }

export type ParsedMaintenanceEvent = { kind: 'noop' } | MaintenanceContentOp | { kind: 'conflict' }

// 校验两次版本快照之间的单条历史事件是否属于可安全重放的纯维护操作（仅限后台整理补全双链或合并反链重定向）
export function parseMaintenanceContentEvent(
  prevContent: string,
  nextContent: string,
  ev: {
    eventType: string
    actor: string
    changeSummary: string | null
    diffMeta: EntryDiffMeta | null
  },
): ParsedMaintenanceEvent {
  if (ev.eventType !== 'update') return { kind: 'conflict' }
  if (prevContent === nextContent) return { kind: 'noop' }
  if (ev.actor !== 'dream') return { kind: 'conflict' }
  if (ev.diffMeta && ev.diffMeta.changedFields.some((f) => f !== 'content')) {
    return { kind: 'conflict' }
  }

  // 反链重定向事件：解析来源与保留短 ID 并严格验证确定性改写结果与快照正文逐字一致
  if (ev.changeSummary) {
    const m = REDIRECT_SUMMARY_RE.exec(ev.changeSummary.trim())
    if (m) {
      const toShortId = normalizeShortId(m[2]!)
      const redirectMap = new Map<string, string>()
      for (const hit of m[1]!.matchAll(REDIRECT_SOURCE_LINK_RE)) {
        const fromSid = normalizeShortId(hit[1]!)
        if (fromSid && fromSid !== toShortId) redirectMap.set(fromSid, toShortId)
      }
      if (redirectMap.size > 0) {
        const rewritten = redirectWikiLinksInContent(prevContent, redirectMap)
        if (rewritten.replacedCount > 0 && rewritten.content === nextContent) {
          return { kind: 'redirect', redirectMap }
        }
      }
    }
  }

  // 补全双链事件：验证原正文各行按序完整保留，且全部新增行仅由空行、## 相关记忆 标题与净增双链条目组成
  const prevLines = prevContent.replace(/\r\n/g, '\n').trimEnd().split('\n')
  const nextLines = nextContent.replace(/\r\n/g, '\n').trimEnd().split('\n')
  const prevLinkSet = new Set(extractTargetShortIds(prevContent))
  const seenAddedTargets = new Set<string>()
  const addedItems: { anchorHeading: string | null; line: string; targetShortId: string }[] = []

  let p = 0
  const fence = createMarkdownFenceTracker()
  let currentHeading: string | null = null

  for (let n = 0; n < nextLines.length; n++) {
    const line = nextLines[n]!
    const lineIsInFence = fence.step(line)
    if (!lineIsInFence) {
      const h2 = H2_HEADING_LINE_RE.exec(line)?.[1]?.trim()
      if (h2) currentHeading = h2
    }

    if (p < prevLines.length && prevLines[p] === line) {
      p++
      continue
    }

    // 不允许在围栏代码块内部识别为双链追加
    if (lineIsInFence) return { kind: 'conflict' }
    const trimmedLine = line.trim()
    if (
      trimmedLine === '' ||
      (trimmedLine.startsWith('## ') && isRelatedMemoriesHeading(trimmedLine.slice(3)))
    ) {
      continue
    }

    const linkMatch = APPENDED_LINK_LINE_RE.exec(line)
    if (!linkMatch) return { kind: 'conflict' }
    const targetShortId = normalizeShortId(linkMatch[1]!)
    if (!targetShortId || prevLinkSet.has(targetShortId) || seenAddedTargets.has(targetShortId)) {
      return { kind: 'conflict' }
    }
    seenAddedTargets.add(targetShortId)
    addedItems.push({
      anchorHeading:
        currentHeading && !isRelatedMemoriesHeading(currentHeading) ? currentHeading : null,
      line,
      targetShortId,
    })
  }

  if (p !== prevLines.length || addedItems.length === 0) {
    return { kind: 'conflict' }
  }
  return { kind: 'append_links', items: addedItems }
}

// 将期间发生的纯维护操作按发生顺序重放到整篇建议正文之上，避免覆盖新补双链或回退反链重定向
export function rebaseContentWithMaintenanceOps(
  proposedContent: string,
  ops: readonly MaintenanceContentOp[],
  locale: Locale = DEFAULT_LOCALE,
): string {
  let content = proposedContent
  const relatedTitle = t(locale, 'memory.relatedMemoriesHeading')
  for (const op of ops) {
    if (op.kind === 'redirect') {
      content = redirectWikiLinksInContent(content, op.redirectMap).content
      continue
    }
    const existingTargets = new Set(extractTargetShortIds(content))
    for (const item of op.items) {
      if (existingTargets.has(item.targetShortId)) continue
      const headings = extractMarkdownHeadings(content)
      const matchedExplicit = item.anchorHeading
        ? headings.find((h) => h.toLowerCase() === item.anchorHeading!.toLowerCase())
        : undefined
      const relatedHeading = headings.find((h) => isRelatedMemoriesHeading(h))
      if (matchedExplicit) {
        content = applyMarkdownAppend(content, item.line, matchedExplicit).content
      } else if (relatedHeading) {
        content = applyMarkdownAppend(content, item.line, relatedHeading).content
      } else {
        const base = content.trimEnd()
        content = base
          ? `${base}\n\n## ${relatedTitle}\n${item.line}`
          : `## ${relatedTitle}\n${item.line}`
      }
      existingTargets.add(item.targetShortId)
    }
  }
  return content
}

export function computeDriftedFields(baseSnap: EntrySnapshot, current: EntryRow): Set<string> {
  const drifted = new Set<string>()
  if (baseSnap.kind !== current.kind) drifted.add('kind')
  if (baseSnap.title !== current.title) drifted.add('title')
  if (cleanOptionalText(baseSnap.summary) !== cleanOptionalText(current.summary)) {
    drifted.add('summary')
  }
  if (baseSnap.content !== current.content) drifted.add('content')
  if (cleanOptionalText(baseSnap.disclosure) !== cleanOptionalText(current.disclosure)) {
    drifted.add('disclosure')
  }
  if (effectiveBootMode(baseSnap) !== current.bootMode) drifted.add('bootMode')
  if (!sameNormalizedList(baseSnap.topics, current.topics)) drifted.add('topics')
  if (!sameNormalizedList(baseSnap.envs, current.envs)) drifted.add('envs')
  if (!sameNormalizedList(baseSnap.realms, current.realms)) drifted.add('realms')
  if (!sameNormalizedList(baseSnap.projects, current.projects)) drifted.add('projects')
  if (!sameNormalizedList(baseSnap.runtimes, current.runtimes)) drifted.add('runtimes')
  return drifted
}

export async function loadSnapshotAtVersion(
  tx: Tx,
  entryId: string,
  expectedVersion: number,
): Promise<EntrySnapshot | null> {
  const [row] = await tx
    .select({ snapshot: entryEvents.snapshot })
    .from(entryEvents)
    .where(
      and(
        eq(entryEvents.entryId, entryId),
        ne(entryEvents.eventType, 'archive_note'),
        sql`(${entryEvents.snapshot}->>'version')::int = ${expectedVersion}`,
      ),
    )
    .orderBy(desc(entryEvents.id))
    .limit(1)
  return (row?.snapshot as EntrySnapshot | undefined) ?? null
}

export async function loadEventsAfterVersion(
  tx: Tx,
  entryId: string,
  expectedVersion: number,
  currentVersion: number,
) {
  const rows = await tx
    .select({
      id: entryEvents.id,
      eventType: entryEvents.eventType,
      actor: entryEvents.actor,
      changeSummary: entryEvents.changeSummary,
      diffMeta: entryEvents.diffMeta,
      snapshot: entryEvents.snapshot,
    })
    .from(entryEvents)
    .where(
      and(
        eq(entryEvents.entryId, entryId),
        ne(entryEvents.eventType, 'archive_note'),
        sql`(${entryEvents.snapshot}->>'version')::int > ${expectedVersion}`,
        sql`(${entryEvents.snapshot}->>'version')::int <= ${currentVersion}`,
      ),
    )
    .orderBy(asc(entryEvents.id))
  return rows.map((row) => ({ ...row, snapshot: row.snapshot as EntrySnapshot }))
}

// 将剥离的历史流水按 archive_note 批量落入 entry_events，仅保留权限过滤所需的 realms，避免每条重复拷贝整篇正文
export async function insertArchiveNotes(
  tx: Tx,
  entryId: string,
  actor: string,
  realms: readonly string[],
  notes: readonly { note: string; occurredAt?: string | null | undefined }[],
  now: Date,
): Promise<void> {
  const snapshot = { realms: [...realms] }
  const rows = []
  for (const item of notes) {
    const noteText = item.note.trim()
    if (!noteText) continue
    const occurredAt = item.occurredAt ? new Date(item.occurredAt) : null
    rows.push({
      entryId,
      eventType: 'archive_note' as const,
      actor,
      changeSummary: noteText,
      occurredAt: occurredAt && !Number.isNaN(occurredAt.getTime()) ? occurredAt : null,
      snapshot,
      createdAt: now,
    })
  }
  if (rows.length) {
    await tx.insert(entryEvents).values(rows)
  }
}

export async function rejectPendingSuggestionsReferencingDeletedEntries(
  tx: Tx,
  now: Date,
  deletedEntryIds: readonly string[],
  excludeSuggestionId?: string,
): Promise<void> {
  if (!deletedEntryIds.length) return
  const idArray = sql`array[${sql.join(
    deletedEntryIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]`
  const conditions = [
    eq(dreamSuggestions.status, 'pending'),
    sql`${dreamSuggestions.entryIds} && ${idArray}`,
  ]
  if (excludeSuggestionId) {
    conditions.push(ne(dreamSuggestions.id, excludeSuggestionId))
  }
  await tx
    .update(dreamSuggestions)
    .set({ status: 'rejected', decidedAt: now })
    .where(and(...conditions))
}

export function batchApplySortRank(kind: DreamSuggestionKind | undefined): number {
  if (kind === 'adjust_boot_mode') return 0
  if (kind === 'tidy' || kind === 'update') return 1
  if (kind === 'link_entries') return 2
  return 3
}

// 批量快批接口仅放行低风险安全项（无明文凭据告警、无实质正文改写或破坏性变更），防止接口被绕过执行高风险建议
export async function assertSuggestionSafeForBatch(
  tx: Tx,
  suggestion: typeof dreamSuggestions.$inferSelect,
  byId: ReadonlyMap<string, EntryRow>,
  overrides: ApplySuggestionRequest,
  versionDrifted: boolean,
  locale: Locale,
): Promise<void> {
  if (suggestion.secretWarnings?.length) {
    throw localizedMemoryError(
      400,
      locale,
      'memory.batchSecretWarning',
      undefined,
      'unsafe_for_batch',
    )
  }
  if (overrides.expectedEntryVersions !== undefined) {
    throw localizedMemoryError(
      400,
      locale,
      'memory.batchRevisedDraft',
      undefined,
      'unsafe_for_batch',
    )
  }
  if (suggestion.kind === 'adjust_boot_mode') {
    const target = byId.get(suggestion.entryIds[0]!)!
    if (overrides.content !== undefined && overrides.content !== target.content) {
      throw localizedMemoryError(
        400,
        locale,
        'memory.batchNoContentRewrite',
        undefined,
        'unsafe_for_batch',
      )
    }
    return
  }
  if (suggestion.kind === 'link_entries') {
    const rawLinks = overrides.proposedLinks ?? suggestion.proposedLinks ?? []
    if (!rawLinks.length) {
      throw localizedMemoryError(
        400,
        locale,
        'memory.batchMissingLinks',
        undefined,
        'unsafe_for_batch',
      )
    }
    return
  }
  if (suggestion.kind === 'tidy') {
    const target = byId.get(suggestion.entryIds[0]!)!
    if (suggestion.archivedNotes?.length || overrides.applyArchivedNotes === true) {
      throw localizedMemoryError(
        400,
        locale,
        'memory.batchArchivedNotes',
        undefined,
        'unsafe_for_batch',
      )
    }
    if (overrides.content !== undefined && overrides.content.trim() !== target.content.trim()) {
      throw localizedMemoryError(
        400,
        locale,
        'memory.batchTidyContentRewrite',
        undefined,
        'unsafe_for_batch',
      )
    }
    if (suggestion.proposedContent !== null) {
      let baseTitle = target.title
      let baseContent = target.content
      if (versionDrifted) {
        const baseSnap = await loadSnapshotAtVersion(tx, target.id, suggestion.entryVersions[0]!)
        if (!baseSnap) {
          throw localizedMemoryError(
            409,
            locale,
            'memory.suggestionEntryModified',
            undefined,
            'version_conflict',
          )
        }
        baseTitle = baseSnap.title
        baseContent = baseSnap.content
      }
      const beforeRaw = baseContent.trim()
      const afterRaw = suggestion.proposedContent.trim()
      if (beforeRaw !== afterRaw) {
        const beforeClean = stripDuplicateLeadingHeading(baseTitle, baseContent).trim()
        const afterClean = stripDuplicateLeadingHeading(
          suggestion.proposedTitle?.trim() || baseTitle,
          suggestion.proposedContent,
        ).trim()
        if (beforeClean !== afterClean) {
          throw localizedMemoryError(
            400,
            locale,
            'memory.batchTidySubstantiveChange',
            undefined,
            'unsafe_for_batch',
          )
        }
      }
    }
    return
  }
  throw localizedMemoryError(
    400,
    locale,
    'memory.batchUnsupportedKind',
    undefined,
    'unsafe_for_batch',
  )
}

export function pinnedGroupFilterSql(group: PinnedGroup): SQL {
  if (group === 'global_full') {
    return and(
      eq(entries.bootMode, 'full'),
      sql`cardinality(${entries.envs}) = 0 and cardinality(${entries.realms}) = 0 and cardinality(${entries.projects}) = 0 and cardinality(${entries.runtimes}) = 0`,
    )!
  }
  if (group === 'scoped_full') {
    return and(
      eq(entries.bootMode, 'full'),
      sql`(cardinality(${entries.envs}) > 0 or cardinality(${entries.realms}) > 0 or cardinality(${entries.projects}) > 0 or cardinality(${entries.runtimes}) > 0)`,
    )!
  }
  return eq(entries.bootMode, 'index')
}

export function episodeStateFilterSql(state: EpisodeState): SQL {
  return state === 'unchecked'
    ? sql`${entries.dreamCheckedVersion} < ${entries.version}`
    : sql`${entries.dreamCheckedVersion} >= ${entries.version}`
}
