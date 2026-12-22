import {
  DEFAULT_LOCALE,
  MERGED_PROPOSED_LINKS_MAX,
  normalizeShortId,
  type DreamSuggestionKind,
  type Locale,
  type ReorganizeSuggestionsRequest,
  type ReorganizeSuggestionsResponse,
} from '@kioku/contracts'
import { and, asc, desc, eq, gte, isNull, ne, or, sql, type SQL } from 'drizzle-orm'

import { stillValidSql } from '../access/scope'
import { withTx, type Db, type Tx } from '../db/client'
import { dreamSuggestions, entries, entryEvents, entryLinks } from '../db/schema'
import { t } from '../i18n'
import type { Jobs } from '../jobs/queue'
import { MemoryError } from '../memory/errors'
import { clearManualCheckedEpisodeVersions, uuidArraySql } from '../memory/suggestionLocking'
import { isModelSlotEnabled } from '../models/store'
import { clipChars } from '../recall/recall'
import type { ParsedDreamProposal } from './dreamPrompt'
import {
  buildLegacyHabitCandidates,
  classifySameSourceUpdate,
  legacyEquivalentFingerprints,
  MAX_MERGED_REASON_CHARS,
  mergeProposedLinks,
  mergeSecretWarnings,
  mergeSecretWarningsIfChanged,
  mergeSuggestionReasons,
  parseMultiSourceDisc,
  parseVersionedFromDisc,
  suggestionFingerprint,
  type LegacyHabitCandidate,
} from './suggestionDedup'

export { mergeProposedLinks, mergeSecretWarnings, mergeSuggestionReasons, suggestionFingerprint }

type EntryRow = typeof entries.$inferSelect

const REORGANIZE_STANDARD_TARGET_LIMIT = 120
const REORGANIZE_TARGET_CHUNK_MAX = 200

export interface InsertDreamProposalOptions {
  forceRegenerate?: boolean | undefined
  onCommittedLinks?: ((entryId: string, targetShortIds: string[]) => void) | undefined
  onRemovedIds?: ((ids: readonly string[]) => void) | undefined
}

export interface LockedEntryForProposal {
  id: string
  shortId: string
  kind: EntryRow['kind']
  version: number
  dreamCheckedVersion: number
  deletedAt: Date | null
  validTo: Date | null
  updatedAt?: Date | undefined
}

const LEGACY_HABIT_HISTORY_LIMIT = 200

// 判断升级前无版本 from:<sid> 记录是否属于当前来源版本（首版必同版，二版及以上按该版达成时间线比对）
async function resolveSourceVersionReachedAt(
  tx: Tx,
  sourceSid: string,
  expectedVer: number,
  lockedById: ReadonlyMap<string, LockedEntryForProposal>,
): Promise<Date | null> {
  let sourceMeta: { id: string; version: number; updatedAt?: Date | undefined } | undefined
  for (const row of lockedById.values()) {
    if (normalizeShortId(row.shortId) === sourceSid) {
      sourceMeta = row
      break
    }
  }
  if (!sourceMeta) {
    const [found] = await tx
      .select({ id: entries.id, version: entries.version, updatedAt: entries.updatedAt })
      .from(entries)
      .where(and(eq(entries.shortId, sourceSid), isNull(entries.deletedAt)))
      .limit(1)
    sourceMeta = found
  }
  if (!sourceMeta || sourceMeta.version !== expectedVer) return null
  const [verEvent] = await tx
    .select({ createdAt: entryEvents.createdAt })
    .from(entryEvents)
    .where(
      and(
        eq(entryEvents.entryId, sourceMeta.id),
        sql`(${entryEvents.snapshot}->>'version')::int = ${expectedVer}`,
      ),
    )
    .orderBy(desc(entryEvents.id))
    .limit(1)
  return verEvent?.createdAt ?? sourceMeta.updatedAt ?? null
}

// 批量提议写入前按 dream_suggestions.id ASC 一次性预锁所有可能触及的建议行，按类型归并目标 UUID 避免参数膨胀
export async function prelockProposalSuggestionsInTx(
  tx: Tx,
  proposals: readonly { prop: ParsedDreamProposal; concreteVersions: readonly number[] }[],
): Promise<void> {
  if (proposals.length <= 1) return
  const clauses: SQL[] = []
  const fingerprints: string[] = []
  const singleLinkTargetIds: string[] = []
  const singleTargetIdsByKind = new Map<DreamSuggestionKind, Set<string>>()

  for (const { prop, concreteVersions } of proposals) {
    if (prop.kind === 'link_entries' && prop.entryIds.length === 1) {
      singleLinkTargetIds.push(prop.entryIds[0]!)
      continue
    }
    fingerprints.push(
      suggestionFingerprint(prop.kind, prop.entryIds, concreteVersions, prop.actionDiscriminator),
      ...legacyEquivalentFingerprints(
        prop.kind,
        prop.entryIds,
        concreteVersions,
        prop.actionDiscriminator,
      ),
    )
    if (
      prop.entryIds.length === 1 &&
      (prop.kind === 'adjust_boot_mode' ||
        prop.kind === 'tidy' ||
        prop.kind === 'mark_stale' ||
        prop.kind === 'update')
    ) {
      let set = singleTargetIdsByKind.get(prop.kind)
      if (!set) {
        set = new Set<string>()
        singleTargetIdsByKind.set(prop.kind, set)
      }
      set.add(prop.entryIds[0]!)
    }
  }

  for (const [kind, targetIds] of singleTargetIdsByKind) {
    clauses.push(
      and(
        eq(dreamSuggestions.status, 'pending'),
        eq(dreamSuggestions.kind, kind),
        sql`array_length(${dreamSuggestions.entryIds}, 1) = 1`,
        sql`${dreamSuggestions.entryIds}[1] = any(${uuidArraySql([...targetIds])})`,
      )!,
    )
  }

  const uniqueFps = [...new Set(fingerprints)]
  if (uniqueFps.length) {
    clauses.push(sql`${dreamSuggestions.fingerprint} = any(${sql.param(uniqueFps)}::text[])`)
  }
  const uniqueLinkTargets = [...new Set(singleLinkTargetIds)]
  if (uniqueLinkTargets.length) {
    clauses.push(
      and(
        eq(dreamSuggestions.kind, 'link_entries'),
        sql`array_length(${dreamSuggestions.entryIds}, 1) = 1`,
        sql`${dreamSuggestions.entryIds}[1] = any(${uuidArraySql(uniqueLinkTargets)})`,
      )!,
    )
  }
  if (!clauses.length) return

  await tx
    .select({ id: dreamSuggestions.id })
    .from(dreamSuggestions)
    .where(clauses.length === 1 ? clauses[0]! : or(...clauses))
    .orderBy(asc(dreamSuggestions.id))
    .for('update')
}

// 在调用方已按 entries.id ASC 锁齐词条的事务内写入单条建议；全部 dream_suggestions 行锁均按 id ASC 一次性获取
export async function insertDreamProposalInLockedTx(
  tx: Tx,
  now: Date,
  prop: ParsedDreamProposal,
  lockedById: ReadonlyMap<string, LockedEntryForProposal>,
  concreteVersions: readonly number[],
  options?: InsertDreamProposalOptions,
): Promise<string | null> {
  const forceRegenerate = options?.forceRegenerate === true
  if (
    prop.entryIds.some((id, idx) => {
      const row = lockedById.get(id)
      return (
        !row ||
        row.deletedAt !== null ||
        (row.validTo !== null && row.validTo <= now) ||
        row.version !== concreteVersions[idx]
      )
    }) ||
    (prop.sourceRefs?.some((src) => {
      const row = lockedById.get(src.id)
      return (
        !row ||
        row.deletedAt !== null ||
        (row.validTo !== null && row.validTo <= now) ||
        row.version !== src.version
      )
    }) ??
      false)
  ) {
    return null
  }

  // 单目标补全双链：按最新落库双链去重并收敛至唯一 pending 行；forceRegenerate 时整体替换旧内容与理由
  if (prop.kind === 'link_entries' && prop.entryIds.length === 1) {
    const targetId = prop.entryIds[0]!
    const lockedTarget = lockedById.get(targetId)!
    const persistedRows = await tx
      .select({ targetShortId: entryLinks.targetShortId })
      .from(entryLinks)
      .where(eq(entryLinks.sourceEntryId, targetId))
    const persistedSet = new Set(persistedRows.map((r) => normalizeShortId(r.targetShortId)))

    const { merged: incomingOnly } = mergeProposedLinks(
      [],
      prop.proposedLinks ?? [],
      persistedSet,
      lockedTarget.shortId,
      MERGED_PROPOSED_LINKS_MAX,
    )
    if (!incomingOnly.length) return null

    const freshDisc = `links:${incomingOnly
      .map((l) => l.targetShortId)
      .sort()
      .join(',')}`
    const freshFp = suggestionFingerprint(
      'link_entries',
      [targetId],
      [lockedTarget.version],
      freshDisc,
    )
    const singlePendingCond = and(
      eq(dreamSuggestions.status, 'pending'),
      eq(dreamSuggestions.kind, 'link_entries'),
      sql`array_length(${dreamSuggestions.entryIds}, 1) = 1`,
      sql`${dreamSuggestions.entryIds}[1] = ${targetId}::uuid`,
    )
    const lockedLinkRows = await tx
      .select()
      .from(dreamSuggestions)
      .where(or(singlePendingCond, eq(dreamSuggestions.fingerprint, freshFp)))
      .orderBy(asc(dreamSuggestions.id))
      .for('update')
    const existingPending = lockedLinkRows.find(
      (r) =>
        r.status === 'pending' &&
        r.kind === 'link_entries' &&
        r.entryIds.length === 1 &&
        r.entryIds[0] === targetId,
    )

    if (existingPending) {
      if (forceRegenerate) {
        const nextReason = clipChars(prop.reason.trim(), MAX_MERGED_REASON_CHARS)
        let nextFingerprint = existingPending.fingerprint
        if (freshFp !== existingPending.fingerprint) {
          const fpCollision = lockedLinkRows.find(
            (r) => r.fingerprint === freshFp && r.id !== existingPending.id,
          )
          if (fpCollision) {
            if (fpCollision.status === 'applied') return null
            await tx.delete(dreamSuggestions).where(eq(dreamSuggestions.id, fpCollision.id))
          }
          nextFingerprint = freshFp
        }

        await tx
          .update(dreamSuggestions)
          .set({
            entryVersions: [lockedTarget.version],
            proposedLinks: incomingOnly,
            proposedChangeSummary: prop.proposedChangeSummary,
            secretWarnings: mergeSecretWarnings(null, prop.secretWarnings),
            priority: prop.priority ?? 0,
            reason: nextReason,
            fingerprint: nextFingerprint,
            createdAt: now,
          })
          .where(eq(dreamSuggestions.id, existingPending.id))
        options?.onCommittedLinks?.(
          targetId,
          incomingOnly.map((l) => l.targetShortId),
        )
        return existingPending.id
      }

      const { merged, addedAny } = mergeProposedLinks(
        existingPending.proposedLinks ?? [],
        incomingOnly,
        persistedSet,
        lockedTarget.shortId,
        MERGED_PROPOSED_LINKS_MAX,
      )
      if (!merged.length) return null

      const { changed: warningsChanged, merged: mergedSecretWarnings } =
        mergeSecretWarningsIfChanged(existingPending.secretWarnings, prop.secretWarnings)
      if (!addedAny) {
        if (warningsChanged) {
          await tx
            .update(dreamSuggestions)
            .set({ secretWarnings: mergedSecretWarnings })
            .where(eq(dreamSuggestions.id, existingPending.id))
        }
        return null
      }

      const mergedReason = mergeSuggestionReasons(existingPending.reason, prop.reason)
      const mergedDisc = `links:${merged
        .map((l) => l.targetShortId)
        .sort()
        .join(',')}`
      const candidateFp = suggestionFingerprint(
        'link_entries',
        [targetId],
        [lockedTarget.version],
        mergedDisc,
      )
      let nextFingerprint = existingPending.fingerprint
      if (candidateFp !== existingPending.fingerprint) {
        const [fpCollision] = await tx
          .select({ id: dreamSuggestions.id })
          .from(dreamSuggestions)
          .where(
            and(
              eq(dreamSuggestions.fingerprint, candidateFp),
              ne(dreamSuggestions.id, existingPending.id),
            ),
          )
          .limit(1)
        if (!fpCollision) {
          nextFingerprint = candidateFp
        }
      }

      await tx
        .update(dreamSuggestions)
        .set({
          entryVersions: [lockedTarget.version],
          proposedLinks: merged,
          secretWarnings: mergedSecretWarnings,
          priority: Math.max(existingPending.priority, prop.priority ?? 0),
          reason: mergedReason,
          fingerprint: nextFingerprint,
          createdAt: now,
        })
        .where(eq(dreamSuggestions.id, existingPending.id))
      options?.onCommittedLinks?.(
        targetId,
        merged.map((l) => l.targetShortId),
      )
      return existingPending.id
    }

    const existingFreshFp = lockedLinkRows.find((r) => r.fingerprint === freshFp)
    if (existingFreshFp) {
      if (!forceRegenerate || existingFreshFp.status === 'applied') return null
      await tx.delete(dreamSuggestions).where(eq(dreamSuggestions.id, existingFreshFp.id))
    }

    const inserted = await tx
      .insert(dreamSuggestions)
      .values({
        kind: 'link_entries',
        entryIds: [targetId],
        entryVersions: [lockedTarget.version],
        keepId: null,
        proposedTitle: null,
        proposedSummary: null,
        proposedContent: null,
        proposedDisclosure: null,
        proposedChangeSummary: prop.proposedChangeSummary,
        archivedNotes: null,
        proposedTopics: null,
        proposedEnvs: null,
        proposedRealms: null,
        proposedProjects: null,
        proposedRuntimes: null,
        proposedLinks: incomingOnly,
        proposedBootMode: null,
        proposedPatch: null,
        secretWarnings: mergeSecretWarnings(null, prop.secretWarnings),
        priority: prop.priority ?? 0,
        reason: clipChars(prop.reason.trim(), MAX_MERGED_REASON_CHARS),
        fingerprint: freshFp,
        status: 'pending',
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: dreamSuggestions.id })
    if (inserted[0]?.id) {
      options?.onCommittedLinks?.(
        targetId,
        incomingOnly.map((l) => l.targetShortId),
      )
    }
    return inserted[0]?.id ?? null
  }

  const fingerprint = suggestionFingerprint(
    prop.kind,
    prop.entryIds,
    concreteVersions,
    prop.actionDiscriminator,
  )
  const legacyFingerprints = legacyEquivalentFingerprints(
    prop.kind,
    prop.entryIds,
    concreteVersions,
    prop.actionDiscriminator,
  )
  const allMatchFingerprints = legacyFingerprints.length
    ? [fingerprint, ...legacyFingerprints]
    : [fingerprint]
  const fpMatchCond =
    allMatchFingerprints.length === 1
      ? eq(dreamSuggestions.fingerprint, fingerprint)
      : sql`${dreamSuggestions.fingerprint} = any(${sql.param(allMatchFingerprints)}::text[])`
  const isSingleTargetSuperseding =
    prop.entryIds.length === 1 &&
    (prop.kind === 'adjust_boot_mode' ||
      prop.kind === 'tidy' ||
      prop.kind === 'mark_stale' ||
      prop.kind === 'update')
  const obsoleteSingleCond = isSingleTargetSuperseding
    ? and(
        eq(dreamSuggestions.status, 'pending'),
        eq(dreamSuggestions.kind, prop.kind),
        sql`array_length(${dreamSuggestions.entryIds}, 1) = 1`,
        sql`${dreamSuggestions.entryIds}[1] = ${prop.entryIds[0]!}::uuid`,
      )
    : undefined

  // 单次按 dream_suggestions.id ASC 锁齐指纹冲突（含等价历史指纹）与待淘汰单目标建议，避免同表多行乱序加锁
  const lockedSugs = await tx
    .select({
      id: dreamSuggestions.id,
      status: dreamSuggestions.status,
      priority: dreamSuggestions.priority,
      entryIds: dreamSuggestions.entryIds,
      entryVersions: dreamSuggestions.entryVersions,
      fingerprint: dreamSuggestions.fingerprint,
      secretWarnings: dreamSuggestions.secretWarnings,
      createdAt: dreamSuggestions.createdAt,
    })
    .from(dreamSuggestions)
    .where(obsoleteSingleCond ? or(fpMatchCond, obsoleteSingleCond) : fpMatchCond)
    .orderBy(asc(dreamSuggestions.id))
    .for('update')

  const incomingPriority = prop.priority ?? 0
  const fromInfo = prop.kind === 'update' ? parseVersionedFromDisc(prop.actionDiscriminator) : null
  const legacyFpSet = new Set(legacyFingerprints)
  let sourceVerReachedAt: Date | null | undefined
  const sameFpRows: typeof lockedSugs = []
  for (const row of lockedSugs) {
    if (row.fingerprint === fingerprint) {
      sameFpRows.push(row)
      continue
    }
    if (!legacyFpSet.has(row.fingerprint)) continue
    if (!fromInfo || fromInfo.ver <= 1) {
      sameFpRows.push(row)
      continue
    }
    if (sourceVerReachedAt === undefined) {
      sourceVerReachedAt = await resolveSourceVersionReachedAt(
        tx,
        fromInfo.sid,
        fromInfo.ver,
        lockedById,
      )
    }
    if (sourceVerReachedAt && row.createdAt.getTime() >= sourceVerReachedAt.getTime()) {
      sameFpRows.push(row)
    }
  }

  const sameFpIdSet = new Set(sameFpRows.map((r) => r.id))
  const keptPendingRows: typeof sameFpRows = []
  let blockedByRejected = false
  for (const row of sameFpRows) {
    if (row.status === 'applied') return null
    if (row.status === 'pending') {
      if (
        row.priority > incomingPriority ||
        (row.priority === incomingPriority && !forceRegenerate)
      ) {
        keptPendingRows.push(row)
      }
    } else if (!forceRegenerate) {
      blockedByRejected = true
    }
  }
  if (keptPendingRows.length > 0) {
    if (prop.secretWarnings?.length) {
      for (const row of keptPendingRows) {
        const { changed, merged } = mergeSecretWarningsIfChanged(
          row.secretWarnings,
          prop.secretWarnings,
        )
        if (changed) {
          await tx
            .update(dreamSuggestions)
            .set({ secretWarnings: merged })
            .where(eq(dreamSuggestions.id, row.id))
        }
      }
    }
    return null
  }
  if (blockedByRejected) return null
  const deleteSameFpIds = sameFpRows.map((r) => r.id)

  // 同目标互斥建议统一在删除/淘汰前完成版本单调性与高优先级裁决，避免被拒绝写入提前改动库内记录
  let supersededIds: string[] = []
  if (isSingleTargetSuperseding) {
    const remainingPending = lockedSugs.filter(
      (r) => r.status === 'pending' && !sameFpIdSet.has(r.id),
    )
    if (prop.kind === 'update') {
      let legacyHabitCandidates: LegacyHabitCandidate[] | undefined
      const incomingMulti = parseMultiSourceDisc(prop.actionDiscriminator)
      if (
        incomingMulti?.kind === 'habit_set' &&
        remainingPending.some((r) => !r.fingerprint.includes('|'))
      ) {
        const memberIds = incomingMulti.pairs.map((p) => p.key)
        const recentHistoryDesc = await tx
          .select({
            entryId: entryEvents.entryId,
            version: sql<number>`(${entryEvents.snapshot}->>'version')::int`,
          })
          .from(entryEvents)
          .where(
            and(
              sql`${entryEvents.entryId} = any(${uuidArraySql(memberIds)})`,
              sql`${entryEvents.snapshot} ? 'version'`,
            ),
          )
          .orderBy(desc(entryEvents.createdAt), desc(entryEvents.id))
          .limit(LEGACY_HABIT_HISTORY_LIMIT)
        legacyHabitCandidates = buildLegacyHabitCandidates(incomingMulti.pairs, recentHistoryDesc)
      }
      for (const row of remainingPending) {
        const rel = classifySameSourceUpdate(row, prop.actionDiscriminator, {
          legacyHabitCandidates,
        })
        if (rel === 'unrelated') continue
        if (rel === 'newer') return null
        if (row.priority > incomingPriority && (rel === 'same' || rel === 'legacy_unversioned')) {
          return null
        }
        supersededIds.push(row.id)
      }
    } else {
      supersededIds = remainingPending.map((row) => row.id)
    }
  }

  if (deleteSameFpIds.length) {
    await tx
      .delete(dreamSuggestions)
      .where(sql`${dreamSuggestions.id} = any(${uuidArraySql(deleteSameFpIds)})`)
    options?.onRemovedIds?.(deleteSameFpIds)
  }
  if (supersededIds.length) {
    if (forceRegenerate) {
      await tx
        .delete(dreamSuggestions)
        .where(sql`${dreamSuggestions.id} = any(${uuidArraySql(supersededIds)})`)
    } else {
      await tx
        .update(dreamSuggestions)
        .set({ status: 'rejected', decidedAt: now })
        .where(sql`${dreamSuggestions.id} = any(${uuidArraySql(supersededIds)})`)
    }
    options?.onRemovedIds?.(supersededIds)
  }

  const inserted = await tx
    .insert(dreamSuggestions)
    .values({
      kind: prop.kind,
      entryIds: prop.entryIds,
      entryVersions: [...concreteVersions],
      keepId: prop.keepId,
      proposedTitle: prop.proposedTitle,
      proposedSummary: prop.proposedSummary,
      proposedContent: prop.proposedContent,
      proposedDisclosure: prop.proposedDisclosure,
      proposedChangeSummary: prop.proposedChangeSummary,
      archivedNotes: prop.archivedNotes,
      proposedTopics: prop.proposedTopics,
      proposedEnvs: prop.proposedEnvs,
      proposedRealms: prop.proposedRealms,
      proposedProjects: prop.proposedProjects,
      proposedRuntimes: prop.proposedRuntimes,
      proposedLinks: prop.proposedLinks,
      proposedBootMode: prop.proposedBootMode,
      proposedPatch: prop.proposedPatch ?? null,
      secretWarnings: mergeSecretWarnings(null, prop.secretWarnings),
      priority: prop.priority ?? 0,
      reason: prop.reason,
      fingerprint,
      status: 'pending',
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: dreamSuggestions.id })
  return inserted[0]?.id ?? null
}

export async function insertDreamProposal(
  db: Db,
  prop: ParsedDreamProposal,
  rowById: ReadonlyMap<string, Pick<EntryRow, 'id' | 'version'>>,
  options?: InsertDreamProposalOptions,
): Promise<string | null> {
  const versions = prop.entryIds.map((id) => rowById.get(id)?.version)
  if (versions.some((v) => v === undefined)) return null
  const concreteVersions = versions as number[]

  return withTx(db, async (tx, now) => {
    const uniqueEntryIds = [
      ...new Set([...prop.entryIds, ...(prop.sourceRefs?.map((s) => s.id) ?? [])]),
    ].sort()
    const lockedEntries = await tx
      .select({
        id: entries.id,
        shortId: entries.shortId,
        kind: entries.kind,
        version: entries.version,
        dreamCheckedVersion: entries.dreamCheckedVersion,
        deletedAt: entries.deletedAt,
        validTo: entries.validTo,
        updatedAt: entries.updatedAt,
      })
      .from(entries)
      .where(sql`${entries.id} = any(${uuidArraySql(uniqueEntryIds)})`)
      .orderBy(asc(entries.id))
      .for('update')
    const lockedById = new Map(lockedEntries.map((r) => [r.id, r]))
    return insertDreamProposalInLockedTx(tx, now, prop, lockedById, concreteVersions, options)
  })
}

export interface ExistingSuggestionsIndex {
  fingerprints: Set<string>
  pendingByFingerprint: Map<string, string>
  pendingLinksByEntryId: Map<string, Set<string>>
  updateRecords: { entryId: string; version: number; fingerprint: string }[]
  distillRecords: {
    entryIds: string[]
    entryVersions: number[]
    entryIdSet: Set<string>
    fingerprint: string
  }[]
}

export interface LoadExistingCrossSuggestionsOptions {
  appliedOnly?: boolean | undefined
  activeAt?: Date | undefined
  habitUpdateSince?: Date | null | undefined
}

// 仅加载跨记忆整理所需的非 tidy 建议：收窄至关联活跃条目（及习惯窗口内的近期 update），避免历史 tidy 与已删条目建议全表膨胀
export async function loadExistingCrossSuggestions(
  db: Db,
  options?: LoadExistingCrossSuggestionsOptions,
): Promise<ExistingSuggestionsIndex> {
  const appliedOnly = options?.appliedOnly === true
  const overlapsActiveEntries = sql`exists (
    select 1 from ${entries}
    where ${entries.id} = any(${dreamSuggestions.entryIds})
      and ${entries.deletedAt} is null
      and ${stillValidSql(options?.activeAt)}
  )`
  const scopeFilter = options?.habitUpdateSince
    ? or(
        overlapsActiveEntries,
        and(
          eq(dreamSuggestions.kind, 'update'),
          gte(dreamSuggestions.createdAt, options.habitUpdateSince),
        ),
      )!
    : overlapsActiveEntries
  const conditions: SQL[] = [ne(dreamSuggestions.kind, 'tidy'), scopeFilter]
  if (appliedOnly) conditions.push(eq(dreamSuggestions.status, 'applied'))

  const rows = await db
    .select({
      id: dreamSuggestions.id,
      status: dreamSuggestions.status,
      fingerprint: dreamSuggestions.fingerprint,
      kind: dreamSuggestions.kind,
      entryIds: dreamSuggestions.entryIds,
      entryVersions: dreamSuggestions.entryVersions,
      proposedLinks: dreamSuggestions.proposedLinks,
    })
    .from(dreamSuggestions)
    .where(and(...conditions))

  const fingerprints = new Set<string>()
  const pendingByFingerprint = new Map<string, string>()
  const pendingLinksByEntryId = new Map<string, Set<string>>()
  const updateRecords: ExistingSuggestionsIndex['updateRecords'] = []
  const distillRecords: ExistingSuggestionsIndex['distillRecords'] = []

  for (const r of rows) {
    fingerprints.add(r.fingerprint)
    if (r.status === 'pending') {
      pendingByFingerprint.set(r.fingerprint, r.id)
      if (r.kind === 'link_entries' && r.entryIds.length === 1 && r.proposedLinks?.length) {
        const entryId = r.entryIds[0]!
        let set = pendingLinksByEntryId.get(entryId)
        if (!set) {
          set = new Set()
          pendingLinksByEntryId.set(entryId, set)
        }
        for (const link of r.proposedLinks) {
          const sid = normalizeShortId(link.targetShortId)
          if (sid) set.add(sid)
        }
      }
    }
    if (r.kind === 'update' && r.entryIds.length === 1 && r.entryVersions.length === 1) {
      updateRecords.push({
        entryId: r.entryIds[0]!,
        version: r.entryVersions[0]!,
        fingerprint: r.fingerprint,
      })
    } else if (
      r.kind === 'distill_episode' &&
      r.entryIds.length > 0 &&
      r.entryIds.length === r.entryVersions.length
    ) {
      distillRecords.push({
        entryIds: r.entryIds,
        entryVersions: r.entryVersions,
        entryIdSet: new Set(r.entryIds),
        fingerprint: r.fingerprint,
      })
    }
  }

  return {
    fingerprints,
    pendingByFingerprint,
    pendingLinksByEntryId,
    updateRecords,
    distillRecords,
  }
}

function chunkItems<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size))
  }
  return out
}

export async function reorganizePendingSuggestions(
  deps: { db: Db; jobs: Jobs | null },
  input: ReorganizeSuggestionsRequest,
  locale: Locale = DEFAULT_LOCALE,
): Promise<ReorganizeSuggestionsResponse> {
  // 入口前置校验：模型未启用或后台队列不可用时直接返回错误，绝不删完待确认建议才报错
  const organizeEnabled = await isModelSlotEnabled(deps.db, 'organize')
  if (!organizeEnabled) {
    throw new MemoryError(400, t(locale, 'agent.dream.chatModelDisabled'))
  }
  if (!deps.jobs) {
    throw new MemoryError(400, t(locale, 'agent.dream.jobsDisabled'))
  }

  const requestedIds = input.suggestionIds
    ? [...new Set(input.suggestionIds.map((id) => id.toLowerCase()))]
    : null

  const txResult = await withTx(deps.db, async (tx, now) => {
    const initialSuggestions = await tx
      .select({
        id: dreamSuggestions.id,
        kind: dreamSuggestions.kind,
        entryIds: dreamSuggestions.entryIds,
      })
      .from(dreamSuggestions)
      .where(
        requestedIds
          ? and(
              eq(dreamSuggestions.status, 'pending'),
              sql`${dreamSuggestions.id} = any(${uuidArraySql(requestedIds)})`,
            )
          : eq(dreamSuggestions.status, 'pending'),
      )

    if (!initialSuggestions.length) {
      return {
        deletedCount: 0,
        rewoundCount: 0,
        standardShortIds: [] as string[],
        tidyShortIds: [] as string[],
        crossShortIds: [] as string[],
      }
    }

    // 严格遵守全局无环锁序：先按 entries.id ASC 锁齐全部存在的关联词条（含已过期或软删行），再按 dream_suggestions.id ASC 锁待确认建议
    const sortedEntryIds = [...new Set(initialSuggestions.flatMap((row) => row.entryIds))].sort()
    const lockedEntries = sortedEntryIds.length
      ? await tx
          .select({
            id: entries.id,
            shortId: entries.shortId,
            kind: entries.kind,
            version: entries.version,
            dreamCheckedVersion: entries.dreamCheckedVersion,
            deletedAt: entries.deletedAt,
            validTo: entries.validTo,
          })
          .from(entries)
          .where(sql`${entries.id} = any(${uuidArraySql(sortedEntryIds)})`)
          .orderBy(asc(entries.id))
          .for('update')
      : []

    const activeById = new Map(
      lockedEntries
        .filter((row) => row.deletedAt === null && (row.validTo === null || row.validTo > now))
        .map((row) => [row.id, row]),
    )
    const candidateSuggestionIds = initialSuggestions.map((row) => row.id).sort()
    const lockedSuggestions = await tx
      .select({
        id: dreamSuggestions.id,
        kind: dreamSuggestions.kind,
        entryIds: dreamSuggestions.entryIds,
      })
      .from(dreamSuggestions)
      .where(
        and(
          sql`${dreamSuggestions.id} = any(${uuidArraySql(candidateSuggestionIds)})`,
          eq(dreamSuggestions.status, 'pending'),
        ),
      )
      .orderBy(asc(dreamSuggestions.id))
      .for('update')

    if (!lockedSuggestions.length) {
      return {
        deletedCount: 0,
        rewoundCount: 0,
        standardShortIds: [] as string[],
        tidyShortIds: [] as string[],
        crossShortIds: [] as string[],
      }
    }

    const standardEntries = new Map<string, (typeof lockedEntries)[number]>()
    const tidyShortSet = new Set<string>()
    const crossShortSet = new Set<string>()

    for (const sug of lockedSuggestions) {
      for (const entryId of sug.entryIds) {
        const entry = activeById.get(entryId)
        if (!entry) continue
        if (sug.kind === 'tidy') {
          if (entry.kind === 'entry') tidyShortSet.add(entry.shortId)
        } else if (
          sug.kind === 'merge_duplicates' ||
          sug.kind === 'mark_stale' ||
          sug.kind === 'adjust_boot_mode'
        ) {
          crossShortSet.add(entry.shortId)
        } else {
          standardEntries.set(entry.id, entry)
        }
      }
    }

    // 物理删除目标 pending 建议，绝不标为 rejected 避免跨会话重复偏好拾遗误抑制
    const lockedIds = lockedSuggestions.map((row) => row.id)
    const deletedRows = await tx
      .delete(dreamSuggestions)
      .where(
        and(
          sql`${dreamSuggestions.id} = any(${uuidArraySql(lockedIds)})`,
          eq(dreamSuggestions.status, 'pending'),
        ),
      )
      .returning({ id: dreamSuggestions.id })

    // 对 standard 组已审源条目回退水位，确保即使入队受限或中途取消仍留在增量待整理池中
    const rewindIds = [...standardEntries.values()]
      .filter((entry) => entry.dreamCheckedVersion >= entry.version)
      .map((entry) => entry.id)
      .sort()

    let rewoundCount = 0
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
      rewoundCount = rewoundRows.length
      await clearManualCheckedEpisodeVersions(tx, rewindIds)
    }

    return {
      deletedCount: deletedRows.length,
      rewoundCount,
      standardShortIds: [...standardEntries.values()].map((entry) => entry.shortId).sort(),
      tidyShortIds: [...tidyShortSet].sort(),
      crossShortIds: [...crossShortSet].sort(),
    }
  })

  if (txResult.deletedCount === 0) {
    return { deletedCount: 0, rewoundCount: 0, enqueued: [] }
  }

  const enqueued: ReorganizeSuggestionsResponse['enqueued'] = []

  if (txResult.standardShortIds.length > 0) {
    const result =
      txResult.standardShortIds.length <= REORGANIZE_STANDARD_TARGET_LIMIT
        ? await deps.jobs.enqueueDream({
            mode: 'standard',
            targetShortIds: txResult.standardShortIds,
            forceRegenerate: true,
            locale,
          })
        : await deps.jobs.enqueueDream({
            mode: 'standard',
            all: true,
            forceRegenerate: true,
            locale,
          })
    enqueued.push({
      mode: 'standard',
      targetCount: txResult.standardShortIds.length,
      result,
    })
  }

  for (const chunk of chunkItems(txResult.tidyShortIds, REORGANIZE_TARGET_CHUNK_MAX)) {
    const result = await deps.jobs.enqueueDream({
      mode: 'tidy',
      targetShortIds: chunk,
      forceRegenerate: true,
      locale,
    })
    enqueued.push({ mode: 'tidy', targetCount: chunk.length, result })
  }

  for (const chunk of chunkItems(txResult.crossShortIds, REORGANIZE_TARGET_CHUNK_MAX)) {
    const result = await deps.jobs.enqueueDream({
      mode: 'cross_memory',
      targetShortIds: chunk,
      forceRegenerate: true,
      locale,
    })
    enqueued.push({ mode: 'cross_memory', targetCount: chunk.length, result })
  }

  return {
    deletedCount: txResult.deletedCount,
    rewoundCount: txResult.rewoundCount,
    enqueued,
  }
}
