import { DEFAULT_LOCALE, type Locale } from '@kioku/contracts'
import { and, asc, eq, ne, or, sql } from 'drizzle-orm'

import { withTx, type Db, type Tx } from '../db/client'
import { dreamSuggestions, entries, entryLinks, settings } from '../db/schema'
import { mutateSettingJsonInTx } from '../models/settingsJson'
import { localizedMemoryError } from './errors'

type EntryRow = typeof entries.$inferSelect
type SuggestionRow = typeof dreamSuggestions.$inferSelect

export const EPISODE_MANUAL_CHECKED_SETTING_KEY = 'episode_manual_checked_versions'
const MAX_LOCK_SET_DRIFT_ATTEMPTS = 4
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
let lockSetDriftRetryCount = 0

export function getLockSetDriftRetryCountForTest(): number {
  return lockSetDriftRetryCount
}

export function resetLockSetDriftRetryCountForTest(): void {
  lockSetDriftRetryCount = 0
}

// 锁集合漂移内部哨兵：当锁住 dream_suggestions 后发现预读集合之外的新关联词条时触发整事务回滚重试，严禁倒置全局锁序
export class LockSetDriftError extends Error {
  constructor() {
    super('lock_set_drift')
    this.name = 'LockSetDriftError'
  }
}

// 单参数绑定 PostgreSQL uuid[]，避免大集合触发 65,535 参数上限
export function uuidArraySql(ids: readonly string[]) {
  return sql`${sql.param([...ids])}::uuid[]`
}

function parseVersionMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, number> = {}
  for (const [id, ver] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof ver === 'number' && Number.isInteger(ver) && ver >= 1) {
      out[id] = ver
    }
  }
  return out
}

export async function loadManualCheckedEpisodeVersions(
  db: Db | Tx,
): Promise<Record<string, number>> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, EPISODE_MANUAL_CHECKED_SETTING_KEY))
    .limit(1)
  return parseVersionMap(row?.value)
}

export async function markManualCheckedEpisodeVersion(
  tx: Tx,
  entryId: string,
  version: number,
): Promise<void> {
  if (!Number.isInteger(version) || version < 1) return
  await mutateSettingJsonInTx(tx, EPISODE_MANUAL_CHECKED_SETTING_KEY, {
    defaultValue: () => ({}),
    parse: parseVersionMap,
    mutate: (current) => {
      const nextVersion = Math.max(current[entryId] ?? 0, version)
      if (current[entryId] === nextVersion) return { next: current, changed: false }
      return { next: { ...current, [entryId]: nextVersion }, changed: true }
    },
  })
}

export async function clearManualCheckedEpisodeVersions(
  tx: Tx,
  entryIds: readonly string[],
): Promise<void> {
  if (!entryIds.length) return
  const removeSet = new Set(entryIds)
  await mutateSettingJsonInTx(tx, EPISODE_MANUAL_CHECKED_SETTING_KEY, {
    parse: parseVersionMap,
    mutate: (current) => {
      let changed = false
      const next: Record<string, number> = {}
      for (const [id, ver] of Object.entries(current)) {
        if (removeSet.has(id)) {
          changed = true
          continue
        }
        next[id] = ver
      }
      return { next, changed }
    },
  })
}

export async function pruneStaleManualCheckedEpisodeVersions(db: Db): Promise<number> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, EPISODE_MANUAL_CHECKED_SETTING_KEY))
      .for('update')
    if (!row || !row.value || typeof row.value !== 'object' || Array.isArray(row.value)) return 0
    const raw = row.value as Record<string, unknown>
    const allKeys = Object.keys(raw)
    if (!allKeys.length) return 0

    const validUuidKeys = allKeys.filter((k) => UUID_RE.test(k))
    const existingRows = validUuidKeys.length
      ? await tx
          .select({ id: entries.id })
          .from(entries)
          .where(
            and(
              sql`${entries.id} = any(${sql.param(validUuidKeys)}::uuid[])`,
              eq(entries.kind, 'episode'),
            ),
          )
      : []
    const aliveIds = new Set(existingRows.map((r) => r.id))

    const cleaned: Record<string, number> = {}
    let removed = 0
    for (const [id, ver] of Object.entries(raw)) {
      if (aliveIds.has(id) && typeof ver === 'number' && Number.isInteger(ver) && ver >= 1) {
        cleaned[id] = ver
      } else {
        removed++
      }
    }
    if (removed === 0) return 0

    await tx
      .update(settings)
      .set({ value: cleaned, updatedAt: sql`now()` })
      .where(eq(settings.key, EPISODE_MANUAL_CHECKED_SETTING_KEY))
    return removed
  })
}

export async function withRetryOnLockSetDrift<T>(
  db: Db,
  fn: (tx: Tx, now: Date) => Promise<T>,
  options?: { maxAttempts?: number | undefined; locale?: Locale | undefined },
): Promise<T> {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? MAX_LOCK_SET_DRIFT_ATTEMPTS)
  const locale = options?.locale ?? DEFAULT_LOCALE
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await withTx(db, fn)
    } catch (err) {
      if (err instanceof LockSetDriftError) {
        if (attempt < maxAttempts) {
          lockSetDriftRetryCount++
          continue
        }
        throw localizedMemoryError(
          409,
          locale,
          'memory.versionConflictConcurrentRetry',
          undefined,
          'version_conflict',
        )
      }
      throw err
    }
  }
  throw localizedMemoryError(
    409,
    locale,
    'memory.versionConflictConcurrentRetry',
    undefined,
    'version_conflict',
  )
}

// 事务开头无锁预读与待失活词条重叠的全部 pending 建议涉及的词条 ID，供统一按 entries.id ASC 预锁
export async function preReadOverlappingPendingEntryIds(
  tx: Tx,
  invalidatedEntryIds: readonly string[],
  excludeSuggestionId?: string,
): Promise<string[]> {
  if (!invalidatedEntryIds.length) return []
  const conditions = [
    eq(dreamSuggestions.status, 'pending'),
    sql`${dreamSuggestions.entryIds} && ${uuidArraySql(invalidatedEntryIds)}`,
  ]
  if (excludeSuggestionId) {
    conditions.push(ne(dreamSuggestions.id, excludeSuggestionId))
  }
  const rows = await tx
    .select({ entryIds: dreamSuggestions.entryIds })
    .from(dreamSuggestions)
    .where(and(...conditions))
  return [...new Set(rows.flatMap((r) => r.entryIds))]
}

// 预读合并重复后可能需要重定向反链的活跃源词条 ID，避免持建议锁后再锁 entries 破坏全局无环锁序
export async function preReadMergeBacklinkEntryIds(
  tx: Tx,
  willDeleteEntryIds: readonly string[],
  excludeEntryIds: ReadonlySet<string>,
): Promise<string[]> {
  if (!willDeleteEntryIds.length) return []
  const shortRows = await tx
    .select({ shortId: entries.shortId })
    .from(entries)
    .where(sql`${entries.id} = any(${uuidArraySql(willDeleteEntryIds)})`)
  const deletedShortIds = shortRows.map((r) => r.shortId)
  if (!deletedShortIds.length) return []
  const linkRows = await tx
    .select({ sourceEntryId: entryLinks.sourceEntryId })
    .from(entryLinks)
    .where(sql`${entryLinks.targetShortId} = any(${sql.param(deletedShortIds)}::text[])`)
  return [...new Set(linkRows.map((r) => r.sourceEntryId).filter((id) => !excludeEntryIds.has(id)))]
}

export async function lockEntriesAsc(
  tx: Tx,
  entryIds: readonly string[],
  alreadyLockedIds?: ReadonlySet<string>,
): Promise<{ prelockedIds: Set<string>; byId: Map<string, EntryRow> }> {
  const uniqueAll = [...new Set(entryIds)].sort()
  const toAcquire = alreadyLockedIds
    ? uniqueAll.filter((id) => !alreadyLockedIds.has(id))
    : uniqueAll
  const prelockedIds = new Set<string>(alreadyLockedIds ?? [])
  for (const id of uniqueAll) prelockedIds.add(id)

  const byId = new Map<string, EntryRow>()
  if (toAcquire.length) {
    const rows = await tx
      .select()
      .from(entries)
      .where(sql`${entries.id} = any(${uuidArraySql(toAcquire)})`)
      .orderBy(asc(entries.id))
      .for('update')
    for (const row of rows) byId.set(row.id, row)
  }

  // 若外层已预锁部分词条（如批量应用分组事务），一并读入最新快照便于统一访问（不再二次越序加锁）
  if (alreadyLockedIds?.size) {
    const missingFromMap = uniqueAll.filter((id) => !byId.has(id))
    if (missingFromMap.length) {
      const rows = await tx
        .select()
        .from(entries)
        .where(sql`${entries.id} = any(${uuidArraySql(missingFromMap)})`)
        .orderBy(asc(entries.id))
      for (const row of rows) byId.set(row.id, row)
    }
  }

  return { prelockedIds, byId }
}

// 严格按 dream_suggestions.id ASC 一次性锁定目标建议与所有重叠 pending 建议，并复验其关联词条均已在预锁集合内
export async function lockSuggestionsAndVerifyPreLock(
  tx: Tx,
  options: {
    invalidatedEntryIds: readonly string[]
    targetSuggestionId?: string | undefined
    prelockedEntryIds: ReadonlySet<string>
  },
): Promise<{ targetSuggestion: SuggestionRow | null; overlappingPending: SuggestionRow[] }> {
  const overlapCond =
    options.invalidatedEntryIds.length > 0
      ? and(
          eq(dreamSuggestions.status, 'pending'),
          sql`${dreamSuggestions.entryIds} && ${uuidArraySql(options.invalidatedEntryIds)}`,
        )
      : undefined
  const targetCond = options.targetSuggestionId
    ? eq(dreamSuggestions.id, options.targetSuggestionId)
    : undefined

  let whereClause = overlapCond
  if (targetCond && overlapCond) {
    whereClause = or(targetCond, overlapCond)
  } else if (targetCond) {
    whereClause = targetCond
  }
  if (!whereClause) {
    return { targetSuggestion: null, overlappingPending: [] }
  }

  const lockedRows = await tx
    .select()
    .from(dreamSuggestions)
    .where(whereClause)
    .orderBy(asc(dreamSuggestions.id))
    .for('update')

  let targetSuggestion: SuggestionRow | null = null
  const overlappingPending: SuggestionRow[] = []

  for (const row of lockedRows) {
    if (options.targetSuggestionId && row.id === options.targetSuggestionId) {
      targetSuggestion = row
      for (const eid of row.entryIds) {
        if (!options.prelockedEntryIds.has(eid)) {
          throw new LockSetDriftError()
        }
      }
      continue
    }
    if (row.status === 'pending') {
      for (const eid of row.entryIds) {
        if (!options.prelockedEntryIds.has(eid)) {
          throw new LockSetDriftError()
        }
      }
      overlappingPending.push(row)
    }
  }

  return { targetSuggestion, overlappingPending }
}

export interface CollateralInvalidationResult {
  deletedSuggestionCount: number
  rejectedSuggestionCount: number
  rewoundEpisodeIds: string[]
}

// 统一处理重叠 pending 建议的联带失效与存活摘要水位回退：
// 1. 仍含存活成员的多源建议一律物理删除，绝不标为 rejected，避免 cross_memory 把系统联带失效当成人工明确驳回
// 2. 仅对仍活跃、未过期、版本未漂移、已审完且非用户手工 mark-checked 的存活会话摘要回退水位至 greatest(0, version - 1)
// 3. 全部源词条均已失活的建议按调用方策略删除（滚动/过期清理）或标为 rejected（单条应用/永久删除）
export async function invalidateCollateralPendingSuggestionsInTx(
  tx: Tx,
  now: Date,
  params: {
    invalidatedEntryIds: readonly string[]
    overlappingPending: readonly SuggestionRow[]
    lockedEntriesById: ReadonlyMap<string, EntryRow>
    deleteAllOverlapping: boolean
  },
): Promise<CollateralInvalidationResult> {
  if (!params.overlappingPending.length) {
    return { deletedSuggestionCount: 0, rejectedSuggestionCount: 0, rewoundEpisodeIds: [] }
  }

  const invalidatedSet = new Set(params.invalidatedEntryIds)
  const toDeleteIds: string[] = []
  const toRejectIds: string[] = []
  const candidateRewindMap = new Map<string, EntryRow>()

  for (const sug of params.overlappingPending) {
    const surviving: { row: EntryRow; expectedVersion: number | undefined }[] = []
    for (let i = 0; i < sug.entryIds.length; i++) {
      const eid = sug.entryIds[i]!
      if (invalidatedSet.has(eid)) continue
      const row = params.lockedEntriesById.get(eid)
      if (!row || row.deletedAt !== null) continue
      if (row.validTo !== null && row.validTo <= now) continue
      surviving.push({ row, expectedVersion: sug.entryVersions[i] })
    }

    if (surviving.length > 0) {
      toDeleteIds.push(sug.id)
      for (const { row, expectedVersion } of surviving) {
        if (
          row.kind === 'episode' &&
          expectedVersion !== undefined &&
          row.version === expectedVersion &&
          row.dreamCheckedVersion >= row.version
        ) {
          candidateRewindMap.set(row.id, row)
        }
      }
    } else if (params.deleteAllOverlapping) {
      toDeleteIds.push(sug.id)
    } else {
      toRejectIds.push(sug.id)
    }
  }

  if (toDeleteIds.length) {
    await tx
      .delete(dreamSuggestions)
      .where(sql`${dreamSuggestions.id} = any(${uuidArraySql(toDeleteIds)})`)
  }
  if (toRejectIds.length) {
    await tx
      .update(dreamSuggestions)
      .set({ status: 'rejected', decidedAt: now })
      .where(sql`${dreamSuggestions.id} = any(${uuidArraySql(toRejectIds)})`)
  }

  const rewoundEpisodeIds: string[] = []
  if (candidateRewindMap.size > 0) {
    const manualChecked = await loadManualCheckedEpisodeVersions(tx)
    const rewindIds = [...candidateRewindMap.values()]
      .filter((ep) => manualChecked[ep.id] !== ep.version)
      .map((ep) => ep.id)
      .sort()
    if (rewindIds.length > 0) {
      const rewoundRows = await tx
        .update(entries)
        .set({ dreamCheckedVersion: sql`greatest(0, ${entries.version} - 1)` })
        .where(
          and(
            sql`${entries.id} = any(${uuidArraySql(rewindIds)})`,
            sql`${entries.dreamCheckedVersion} >= ${entries.version}`,
          ),
        )
        .returning({ id: entries.id })
      for (const r of rewoundRows) rewoundEpisodeIds.push(r.id)
    }
  }

  return {
    deletedSuggestionCount: toDeleteIds.length,
    rejectedSuggestionCount: toRejectIds.length,
    rewoundEpisodeIds,
  }
}

export function resolveWillDeleteEntryIdsForSuggestion(
  suggestion: Pick<SuggestionRow, 'kind' | 'entryIds' | 'keepId'>,
): string[] {
  if (suggestion.kind === 'distill_episode') {
    return [...new Set(suggestion.entryIds)]
  }
  if (suggestion.kind === 'merge_duplicates') {
    const keepId =
      suggestion.keepId && suggestion.entryIds.includes(suggestion.keepId)
        ? suggestion.keepId
        : suggestion.entryIds[0]
    return [...new Set(suggestion.entryIds.filter((id) => id !== keepId))]
  }
  if (suggestion.kind === 'mark_stale') {
    return suggestion.entryIds[0] ? [suggestion.entryIds[0]] : []
  }
  return []
}

// 统一执行建议应用事务的预读与全局无环加锁：entries.id ASC -> dream_suggestions.id ASC，并复验失活成员集合未漂移
export async function lockApplySuggestionInTx(
  tx: Tx,
  suggestionId: string,
  options: {
    prelockedEntryIds?: ReadonlySet<string> | undefined
    batchSafeOnly?: boolean | undefined
    locale?: Locale | undefined
  } = {},
): Promise<{
  suggestion: SuggestionRow
  overlappingPending: SuggestionRow[]
  prelockedIds: Set<string>
  byId: Map<string, EntryRow>
}> {
  const locale = options.locale ?? DEFAULT_LOCALE
  const [peek] = await tx
    .select({
      id: dreamSuggestions.id,
      kind: dreamSuggestions.kind,
      entryIds: dreamSuggestions.entryIds,
      keepId: dreamSuggestions.keepId,
    })
    .from(dreamSuggestions)
    .where(eq(dreamSuggestions.id, suggestionId))
    .limit(1)
  if (!peek) throw localizedMemoryError(404, locale, 'memory.suggestionNotFound')

  const willDeleteEntryIds = options.batchSafeOnly
    ? []
    : resolveWillDeleteEntryIdsForSuggestion(peek)
  const collateralEntryIds = willDeleteEntryIds.length
    ? await preReadOverlappingPendingEntryIds(tx, willDeleteEntryIds, peek.id)
    : []
  const backlinkEntryIds =
    !options.batchSafeOnly && peek.kind === 'merge_duplicates' && willDeleteEntryIds.length
      ? await preReadMergeBacklinkEntryIds(tx, willDeleteEntryIds, new Set(peek.entryIds))
      : []

  const { prelockedIds, byId } = await lockEntriesAsc(
    tx,
    [...peek.entryIds, ...collateralEntryIds, ...backlinkEntryIds],
    options.prelockedEntryIds,
  )
  const { targetSuggestion: suggestion, overlappingPending } =
    await lockSuggestionsAndVerifyPreLock(tx, {
      targetSuggestionId: peek.id,
      invalidatedEntryIds: willDeleteEntryIds,
      prelockedEntryIds: prelockedIds,
    })
  if (!suggestion) throw localizedMemoryError(404, locale, 'memory.suggestionNotFound')

  if (!options.batchSafeOnly) {
    const actualWillDelete = resolveWillDeleteEntryIdsForSuggestion(suggestion)
    const expectedSet = new Set(willDeleteEntryIds)
    if (actualWillDelete.some((id) => !expectedSet.has(id))) {
      throw new LockSetDriftError()
    }
  }

  return { suggestion, overlappingPending, prelockedIds, byId }
}
