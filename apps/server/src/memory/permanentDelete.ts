import { DEFAULT_LOCALE, type Locale } from '@kioku/contracts'
import { and, eq } from 'drizzle-orm'

import type { AuditActorContext } from '../audit/context'
import type { AuditService } from '../audit/service'
import type { Db } from '../db/client'
import { entries } from '../db/schema'
import { localizedMemoryError } from './errors'
import { parseShortId } from './shortId'
import {
  invalidateCollateralPendingSuggestionsInTx,
  lockEntriesAsc,
  lockSuggestionsAndVerifyPreLock,
  preReadOverlappingPendingEntryIds,
  withRetryOnLockSetDrift,
} from './suggestionLocking'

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

  const emitAudit = await withRetryOnLockSetDrift(
    db,
    async (tx, now) => {
      // 严守全局无环锁序：无锁定位目标与重叠 pending 建议 -> entries.id ASC 锁齐 -> dream_suggestions.id ASC 锁并复验
      const [located] = await tx
        .select({ id: entries.id })
        .from(entries)
        .where(eq(entries.shortId, normalized))
        .limit(1)
      if (!located) {
        throw localizedMemoryError(404, locale, 'memory.notFoundOrHidden')
      }

      const collateralIds = await preReadOverlappingPendingEntryIds(tx, [located.id])
      const { prelockedIds, byId } = await lockEntriesAsc(tx, [located.id, ...collateralIds])
      const existing = byId.get(located.id)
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

      const { overlappingPending } = await lockSuggestionsAndVerifyPreLock(tx, {
        invalidatedEntryIds: [existing.id],
        prelockedEntryIds: prelockedIds,
      })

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

      await invalidateCollateralPendingSuggestionsInTx(tx, now, {
        invalidatedEntryIds: [existing.id],
        overlappingPending,
        lockedEntriesById: byId,
        deleteAllOverlapping: false,
      })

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
    },
    { locale },
  )

  emitAudit?.()
}
