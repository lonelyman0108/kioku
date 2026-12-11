import {
  applyMarkdownSectionPatch,
  checkCaptureIntegrity,
  extractTargetShortIds,
  normalizeShortId,
  stripDuplicateLeadingHeading,
  type DreamEntrySnapshot,
  type DreamSecretWarning,
  type DreamSuggestionSyncState,
  type DreamSuggestionView,
} from '@kioku/contracts'
import { and, eq, inArray, isNull } from 'drizzle-orm'

import type { Db } from '../db/client'
import { dreamSuggestions, entries, entryLinks } from '../db/schema'
import { extractDeadShortIds, loadLiveShortIdsForContents } from '../memory/linkLiveness'

type EntryRow = typeof entries.$inferSelect

function projectSecretWarnings(
  raw: readonly DreamSecretWarning[] | null | undefined,
): DreamSecretWarning[] {
  if (!Array.isArray(raw) || !raw.length) return []
  const out: DreamSecretWarning[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const label = typeof item.label === 'string' ? item.label.trim() : ''
    if (!label) continue
    const location =
      typeof item.location === 'string' && item.location.trim() ? item.location.trim() : undefined
    const key = `${label.toLowerCase()}\0${(location ?? '').toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(location ? { label, location } : { label })
  }
  return out
}

function toDreamEntrySnapshot(row: EntryRow): DreamEntrySnapshot {
  return {
    id: row.id,
    shortId: row.shortId,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    content: row.content,
    disclosure: row.disclosure,
    isPinned: row.isPinned,
    bootMode: row.bootMode,
    envs: row.envs,
    realms: row.realms,
    projects: row.projects,
    runtimes: row.runtimes,
    topics: row.topics,
    deviceKey: row.deviceKey?.trim() || null,
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
    lastChangeSummary: row.lastChangeSummary,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  }
}

export function computeSuggestionSyncState(
  suggestion: Pick<
    typeof dreamSuggestions.$inferSelect,
    | 'kind'
    | 'entryIds'
    | 'entryVersions'
    | 'proposedContent'
    | 'proposedSummary'
    | 'proposedBootMode'
    | 'proposedLinks'
    | 'proposedPatch'
    | 'archivedNotes'
  >,
  entryById: ReadonlyMap<
    string,
    Pick<
      EntryRow,
      'id' | 'shortId' | 'title' | 'summary' | 'content' | 'bootMode' | 'version' | 'deletedAt'
    >
  >,
  liveShortIds?: ReadonlySet<string>,
): DreamSuggestionSyncState {
  for (const id of suggestion.entryIds) {
    const row = entryById.get(id)
    if (!row || row.deletedAt !== null) return 'target_deleted'
  }

  const primary = entryById.get(suggestion.entryIds[0]!)!
  if (suggestion.kind === 'link_entries') {
    const proposed = suggestion.proposedLinks ?? []
    if (proposed.length > 0) {
      const existing = new Set(extractTargetShortIds(primary.content))
      if (proposed.every((l) => existing.has(normalizeShortId(l.targetShortId)))) {
        return 'already_satisfied'
      }
    }
  } else if (suggestion.kind === 'adjust_boot_mode') {
    const bootMatches =
      !suggestion.proposedBootMode || primary.bootMode === suggestion.proposedBootMode
    const proposedSummary = suggestion.proposedSummary?.trim() ?? ''
    const summaryMatches = !proposedSummary || (primary.summary?.trim() ?? '') === proposedSummary
    if (bootMatches && summaryMatches) {
      return 'already_satisfied'
    }
  }

  const versionDrifted = suggestion.entryIds.some(
    (id, idx) => entryById.get(id)!.version !== suggestion.entryVersions[idx],
  )
  if (!versionDrifted) return 'fresh'

  if (suggestion.kind === 'link_entries' || suggestion.kind === 'adjust_boot_mode') {
    return 'replayable'
  }

  if (suggestion.kind === 'update' && suggestion.proposedPatch) {
    const patched = applyMarkdownSectionPatch(
      primary.content,
      suggestion.proposedPatch.sectionHeading || null,
      {
        oldText: suggestion.proposedPatch.oldText,
        newText: suggestion.proposedPatch.newText,
      },
    )
    if (patched.ok) {
      const integrity = checkCaptureIntegrity(
        primary.content,
        patched.content,
        liveShortIds ? { liveShortIds } : undefined,
      )
      if (integrity.missingLinks.length === 0 && !integrity.severeShrink) {
        return 'replayable'
      }
    }
    return 'conflicted'
  }

  if (suggestion.kind === 'tidy' || suggestion.kind === 'update') {
    const hasArchived = Boolean(suggestion.archivedNotes?.length)
    if (!hasArchived) {
      if (suggestion.proposedContent === null) {
        return 'replayable'
      }
      const proposedTrim = suggestion.proposedContent.trim()
      if (
        proposedTrim === primary.content.trim() ||
        proposedTrim === stripDuplicateLeadingHeading(primary.title, primary.content).trim()
      ) {
        return 'replayable'
      }
    }
    return 'conflicted'
  }

  return 'conflicted'
}

export async function hydrateDreamSuggestions(
  db: Db,
  rows: readonly (typeof dreamSuggestions.$inferSelect)[],
): Promise<DreamSuggestionView[]> {
  if (!rows.length) return []

  const allEntryIds = [...new Set(rows.flatMap((r) => r.entryIds))]
  const entryRows = allEntryIds.length
    ? await db.select().from(entries).where(inArray(entries.id, allEntryIds))
    : []
  const rawById = new Map(entryRows.map((e) => [e.id, e]))
  const byId = new Map(entryRows.map((e) => [e.id, toDreamEntrySnapshot(e)]))

  // 统计每条合并建议中被删重词条在全库活跃记忆里的入链数，便于审核卡片提前展示自动重定向数量
  const deletedShortSet = new Set<string>()
  const mergeDeletedBySuggestion = new Map<
    string,
    { deletedShorts: string[]; mergedIds: Set<string> }
  >()
  for (const r of rows) {
    if (r.kind !== 'merge_duplicates') continue
    const keepId = r.keepId ?? r.entryIds[0]
    const mergedIds = new Set(r.entryIds)
    const deletedShorts: string[] = []
    for (const id of r.entryIds) {
      if (id === keepId) continue
      const snap = byId.get(id)
      if (snap) {
        deletedShorts.push(snap.shortId)
        deletedShortSet.add(snap.shortId)
      }
    }
    if (deletedShorts.length) {
      mergeDeletedBySuggestion.set(r.id, { deletedShorts, mergedIds })
    }
  }

  const allContents = [
    ...entryRows.map((e) => e.content),
    ...rows
      .filter((r) => r.kind === 'distill_episode' && r.proposedContent)
      .map((r) => r.proposedContent!),
  ]

  const [incoming, liveShortIds] = await Promise.all([
    deletedShortSet.size
      ? db
          .select({
            sourceEntryId: entryLinks.sourceEntryId,
            targetShortId: entryLinks.targetShortId,
          })
          .from(entryLinks)
          .innerJoin(entries, eq(entries.id, entryLinks.sourceEntryId))
          .where(
            and(
              inArray(entryLinks.targetShortId, [...deletedShortSet]),
              isNull(entries.deletedAt),
              eq(entries.kind, 'entry'),
            ),
          )
      : Promise.resolve([]),
    loadLiveShortIdsForContents(db, allContents),
  ])

  const backlinkSourcesByTarget = new Map<string, Set<string>>()
  for (const row of incoming) {
    let set = backlinkSourcesByTarget.get(row.targetShortId)
    if (!set) {
      set = new Set()
      backlinkSourcesByTarget.set(row.targetShortId, set)
    }
    set.add(row.sourceEntryId)
  }

  return rows.map((r) => {
    let affectedBacklinkCount: number | undefined
    const mergeInfo = mergeDeletedBySuggestion.get(r.id)
    if (mergeInfo) {
      const affectedSources = new Set<string>()
      for (const sid of mergeInfo.deletedShorts) {
        for (const sourceId of backlinkSourcesByTarget.get(sid) ?? []) {
          if (!mergeInfo.mergedIds.has(sourceId)) affectedSources.add(sourceId)
        }
      }
      affectedBacklinkCount = affectedSources.size
    }

    const entrySnapshots = r.entryIds
      .map((id) => byId.get(id))
      .filter((x): x is DreamEntrySnapshot => x !== undefined)
    const linkCheckContents =
      r.kind === 'distill_episode'
        ? r.proposedContent
          ? [r.proposedContent]
          : []
        : entrySnapshots.map((e) => e.content)
    const excludeSelf =
      r.kind === 'merge_duplicates' ? new Set(entrySnapshots.map((e) => e.shortId)) : undefined
    const deadLinkShortIds = extractDeadShortIds(linkCheckContents, liveShortIds, excludeSelf)

    const secretWarnings = projectSecretWarnings(r.secretWarnings)

    return {
      id: r.id,
      kind: r.kind,
      entryIds: r.entryIds,
      entryVersions: r.entryVersions,
      keepId: r.keepId,
      entries: entrySnapshots,
      proposedTitle: r.proposedTitle,
      proposedSummary: r.proposedSummary,
      proposedContent: r.proposedContent,
      proposedDisclosure: r.proposedDisclosure,
      proposedChangeSummary: r.proposedChangeSummary,
      archivedNotes: r.archivedNotes,
      proposedTopics: r.proposedTopics,
      proposedEnvs: r.proposedEnvs,
      proposedRealms: r.proposedRealms,
      proposedProjects: r.proposedProjects,
      proposedRuntimes: r.proposedRuntimes,
      proposedLinks: r.proposedLinks,
      proposedBootMode: r.proposedBootMode,
      ...(secretWarnings.length ? { secretWarnings } : {}),
      ...(affectedBacklinkCount !== undefined ? { affectedBacklinkCount } : {}),
      ...(deadLinkShortIds.length ? { deadLinkShortIds } : {}),
      syncState: computeSuggestionSyncState(r, rawById, liveShortIds),
      reason: r.reason,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
    }
  })
}
