import { DEFAULT_LOCALE, type Locale } from '@kioku/contracts'
import { and, eq } from 'drizzle-orm'

import type { AuditActorContext } from '../audit/context'
import type { AuditService } from '../audit/service'
import { withTx, type Db } from '../db/client'
import { entries } from '../db/schema'
import { localizedMemoryError } from './errors'
import { parseShortId } from './shortId'
import { rejectPendingSuggestionsReferencingDeletedEntries } from './suggestionHelpers'

// 控制台彻底删除词条并在同一事务内留痕，避免 entry_events 随外键级联删除而抹痕（严禁记录正文）
export async function permanentDeleteEntry(
  db: Db,
  shortId: string,
  options: {
    expectedVersion?: number
    locale?: Locale
    audit?: AuditService
    actor?: AuditActorContext
  } = {},
): Promise<void> {
  const locale = options.locale ?? DEFAULT_LOCALE
  const normalized = parseShortId(shortId.trim())
  if (!normalized) {
    throw localizedMemoryError(404, locale, 'memory.notFoundOrHidden')
  }

  const emitAudit = await withTx(db, async (tx, now) => {
    const [existing] = await tx
      .select({
        id: entries.id,
        shortId: entries.shortId,
        title: entries.title,
        kind: entries.kind,
        realms: entries.realms,
        version: entries.version,
      })
      .from(entries)
      .where(eq(entries.shortId, normalized))
      .for('update')

    if (!existing) {
      throw localizedMemoryError(404, locale, 'memory.notFoundOrHidden')
    }
    if (options.expectedVersion !== undefined && existing.version !== options.expectedVersion) {
      throw localizedMemoryError(
        409,
        locale,
        'memory.versionConflictShort',
        { version: existing.version },
        'version_conflict',
      )
    }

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

    if (options.audit && options.actor) {
      return options.audit.recordInTx(tx, {
        ...options.actor,
        category: 'data',
        action: 'entry.delete_permanent',
        outcome: 'ok',
        targetType: 'entry',
        targetId: existing.shortId,
        meta: {
          entryUuid: existing.id,
          title: existing.title,
          kind: existing.kind,
          realms: existing.realms,
          version: existing.version,
        },
      })
    }
    return undefined
  })

  emitAudit?.()
}
