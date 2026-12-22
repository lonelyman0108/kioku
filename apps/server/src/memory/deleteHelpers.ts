import {
  DEFAULT_LOCALE,
  ENTRY_CONTENT_MAX,
  redirectWikiLinksInContent,
  type EntryDiffMeta,
  type Locale,
} from '@kioku/contracts'
import { and, asc, eq, inArray, ne } from 'drizzle-orm'

import {
  actorLabel,
  assertEntryWriteAllowed,
  readableEntrySql,
  type AccessScope,
} from '../access/scope'
import type { Db, Tx } from '../db/client'
import { dreamSuggestions, entries, entryEmbeddings, entryEvents, entryLinks } from '../db/schema'
import { t } from '../i18n'
import { carryForwardTidyCheckedVersions, type TidyCheckedVersionTransition } from '../models/store'
import { toSnapshot } from './entryViews'
import { localizedMemoryError } from './errors'
import { carryForwardDreamCheckedVersion } from './hygieneSweep'
import { syncEntryLinks } from './links'
import { invalidateCollateralPendingSuggestionsInTx, LockSetDriftError } from './suggestionLocking'

type EntryRow = typeof entries.$inferSelect
type SuggestionRow = typeof dreamSuggestions.$inferSelect

export interface AffectedBacklink {
  shortId: string
  title: string
}

export interface RemoveEntryResult {
  affectedBacklinks: AffectedBacklink[]
}

// 查询指向被软删记忆且当前作用域可读的活跃反链（按 shortId 升序，严守 allowed_realms 边界）
export async function findReadableAffectedBacklinks(
  tx: Db | Tx,
  scope: AccessScope,
  deletedEntryId: string,
  deletedShortId: string,
): Promise<AffectedBacklink[]> {
  const rows = await tx
    .select({
      shortId: entries.shortId,
      title: entries.title,
    })
    .from(entryLinks)
    .innerJoin(entries, eq(entries.id, entryLinks.sourceEntryId))
    .where(
      and(
        eq(entryLinks.targetShortId, deletedShortId),
        ne(entries.id, deletedEntryId),
        eq(entries.kind, 'entry'),
        readableEntrySql(scope),
      ),
    )
    .orderBy(asc(entries.shortId))

  const seen = new Set<string>()
  const out: AffectedBacklink[] = []
  for (const row of rows) {
    if (seen.has(row.shortId)) continue
    seen.add(row.shortId)
    out.push({ shortId: row.shortId, title: row.title })
  }
  return out
}

export async function removeEntryInTx(
  tx: Tx,
  now: Date,
  scope: AccessScope,
  existing: EntryRow | null,
  options: {
    expectedVersion?: number | undefined
    permanent?: boolean | undefined
    changeSummary: string | null
    locale?: Locale | undefined
    overlappingPending?: readonly SuggestionRow[] | undefined
    lockedEntriesById?: ReadonlyMap<string, EntryRow> | undefined
  },
): Promise<RemoveEntryResult> {
  const locale = options.locale ?? DEFAULT_LOCALE
  if (!existing) throw localizedMemoryError(404, locale, 'memory.notFoundOrHidden')
  assertEntryWriteAllowed(scope, existing.realms, locale)
  if (options.expectedVersion !== undefined && existing.version !== options.expectedVersion) {
    throw localizedMemoryError(
      409,
      locale,
      'memory.versionConflictShort',
      { version: existing.version },
      'version_conflict',
    )
  }

  if (options.permanent) {
    const removed = await tx
      .delete(entries)
      .where(and(eq(entries.id, existing.id), eq(entries.version, existing.version)))
      .returning({ id: entries.id })
    if (!removed.length) {
      throw localizedMemoryError(
        409,
        locale,
        'memory.versionConflictModifiedOrDeleted',
        undefined,
        'version_conflict',
      )
    }
    if (options.overlappingPending?.length && options.lockedEntriesById) {
      await invalidateCollateralPendingSuggestionsInTx(tx, now, {
        invalidatedEntryIds: [existing.id],
        overlappingPending: options.overlappingPending,
        lockedEntriesById: options.lockedEntriesById,
        deleteAllOverlapping: false,
      })
    }
    return { affectedBacklinks: [] }
  }

  const [deleted] = await tx
    .update(entries)
    .set({
      deletedAt: now,
      updatedAt: now,
      ...(options.changeSummary !== null ? { lastChangeSummary: options.changeSummary } : {}),
      version: existing.version + 1,
    })
    .where(and(eq(entries.id, existing.id), eq(entries.version, existing.version)))
    .returning()
  if (!deleted) {
    throw localizedMemoryError(
      409,
      locale,
      'memory.versionConflictConcurrentRetry',
      undefined,
      'version_conflict',
    )
  }

  await tx.delete(entryEmbeddings).where(eq(entryEmbeddings.entryId, existing.id))
  await tx.insert(entryEvents).values({
    entryId: deleted.id,
    eventType: 'delete',
    actor: actorLabel(scope),
    changeSummary: options.changeSummary,
    snapshot: toSnapshot(deleted),
    createdAt: now,
  })
  const affectedBacklinks = await findReadableAffectedBacklinks(
    tx,
    scope,
    deleted.id,
    deleted.shortId,
  )
  return { affectedBacklinks }
}

// 事务内反链自动重定向：复用已按 entries.id ASC 预锁的反链源行，发现新入链则回滚重试，严守全局锁序
export async function redirectMergeBacklinksInTx(
  tx: Tx,
  now: Date,
  params: {
    keepShortId: string
    deletedShortIds: readonly string[]
    mergedEntryIds: readonly string[]
    prelockedIds: ReadonlySet<string>
    lockedEntriesById: ReadonlyMap<string, EntryRow>
    locale: Locale
  },
): Promise<{ embedIds: string[]; redirectedCount: number }> {
  if (!params.deletedShortIds.length) return { embedIds: [], redirectedCount: 0 }

  const redirectMap = new Map(params.deletedShortIds.map((sid) => [sid, params.keepShortId]))
  const mergedIdSet = new Set(params.mergedEntryIds)
  const incomingLinks = await tx
    .select({ sourceEntryId: entryLinks.sourceEntryId })
    .from(entryLinks)
    .where(inArray(entryLinks.targetShortId, [...params.deletedShortIds]))
  const refIds = [
    ...new Set(incomingLinks.map((l) => l.sourceEntryId).filter((id) => !mergedIdSet.has(id))),
  ].sort()
  for (const refId of refIds) {
    if (!params.prelockedIds.has(refId)) {
      throw new LockSetDriftError()
    }
  }

  const refRows = refIds
    .map((id) => params.lockedEntriesById.get(id))
    .filter(
      (row): row is EntryRow => row !== undefined && row.deletedAt === null && row.kind === 'entry',
    )
  if (!refRows.length) return { embedIds: [], redirectedCount: 0 }

  const embedIds: string[] = []
  let redirectedCount = 0
  const refTidyTransitions: TidyCheckedVersionTransition[] = []

  for (const refRow of refRows) {
    const rewritten = redirectWikiLinksInContent(refRow.content, redirectMap)
    if (
      rewritten.replacedCount === 0 ||
      rewritten.content === refRow.content ||
      rewritten.content.length > ENTRY_CONTENT_MAX
    ) {
      continue
    }
    const srcSep = params.locale === 'en' ? ', ' : '、'
    const redirectNote = t(params.locale, 'memory.mergeRedirectSummary', {
      sources: rewritten.redirectedTargets.map((s) => `[[${s}]]`).join(srcSep),
      target: params.keepShortId,
    })
    const refDiff: EntryDiffMeta = {
      changedFields: ['content'],
      contentCharsBefore: refRow.content.length,
      contentCharsAfter: rewritten.content.length,
    }
    const nextRefVersion = refRow.version + 1
    const nextRefDreamCheckedVersion = carryForwardDreamCheckedVersion(refRow, nextRefVersion, true)
    const [updatedRef] = await tx
      .update(entries)
      .set({
        content: rewritten.content,
        lastChangeSummary: redirectNote,
        version: nextRefVersion,
        dreamCheckedVersion: nextRefDreamCheckedVersion,
        updatedAt: now,
      })
      .where(and(eq(entries.id, refRow.id), eq(entries.version, refRow.version)))
      .returning()
    if (!updatedRef) continue
    await syncEntryLinks(tx, updatedRef.id, updatedRef.shortId, updatedRef.content)
    await tx.insert(entryEvents).values({
      entryId: updatedRef.id,
      eventType: 'update',
      actor: 'dream',
      changeSummary: redirectNote,
      diffMeta: refDiff,
      snapshot: toSnapshot(updatedRef),
      createdAt: now,
    })
    refTidyTransitions.push({
      id: updatedRef.id,
      fromVersion: refRow.version,
      toVersion: updatedRef.version,
    })
    embedIds.push(updatedRef.id)
    redirectedCount++
  }

  if (refTidyTransitions.length) {
    await carryForwardTidyCheckedVersions(tx, refTidyTransitions)
  }
  return { embedIds, redirectedCount }
}
