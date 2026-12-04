import { DEFAULT_LOCALE, type Locale } from '@kioku/contracts'
import { and, asc, eq, ne } from 'drizzle-orm'

import {
  actorLabel,
  assertEntryWriteAllowed,
  readableEntrySql,
  type AccessScope,
} from '../access/scope'
import type { Db, Tx } from '../db/client'
import { entries, entryEmbeddings, entryEvents, entryLinks } from '../db/schema'
import { toSnapshot } from './entryViews'
import { localizedMemoryError } from './errors'
import { rejectPendingSuggestionsReferencingDeletedEntries } from './suggestionHelpers'

type EntryRow = typeof entries.$inferSelect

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
    await rejectPendingSuggestionsReferencingDeletedEntries(tx, now, [existing.id])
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
