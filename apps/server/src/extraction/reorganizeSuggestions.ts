import { createHash } from 'node:crypto'

import {
  DEFAULT_LOCALE,
  MERGED_PROPOSED_LINKS_MAX,
  normalizeShortId,
  sanitizeLinkRelation,
  type DreamSuggestionKind,
  type Locale,
  type ProposedLinkItem,
  type ReorganizeSuggestionsRequest,
  type ReorganizeSuggestionsResponse,
} from '@kioku/contracts'
import { and, asc, eq, gte, inArray, ne, or, sql, type SQL } from 'drizzle-orm'

import { stillValidSql } from '../access/scope'
import { withTx, type Db, type Tx } from '../db/client'
import { dreamSuggestions, entries, entryLinks } from '../db/schema'
import { t } from '../i18n'
import type { Jobs } from '../jobs/queue'
import { MemoryError } from '../memory/errors'
import { clearManualCheckedEpisodeVersions, uuidArraySql } from '../memory/suggestionLocking'
import { isModelSlotEnabled } from '../models/store'
import { clipChars } from '../recall/recall'
import type { ParsedDreamProposal } from './dreamPrompt'

type EntryRow = typeof entries.$inferSelect

const MAX_MERGED_REASON_CHARS = 300
const VERSIONED_SOURCE_DISC_RE = /^(?:reconcile|from):(m-[2-9a-hjkmnp-tv-z]{6,8}):v(\d+)$/
const FROM_DISC_RE = /^from:(m-[2-9a-hjkmnp-tv-z]{6,8})$/
const SUPERSEDE_VERSION_SCAN_SPAN = 50
const REORGANIZE_STANDARD_TARGET_LIMIT = 120
const REORGANIZE_TARGET_CHUNK_MAX = 200

export interface InsertDreamProposalOptions {
  forceRegenerate?: boolean | undefined
}

export function suggestionFingerprint(
  kind: DreamSuggestionKind,
  entryIds: readonly string[],
  entryVersions: readonly number[],
  discriminator?: string,
): string {
  const pairs = entryIds.map((id, i) => `${id}:${entryVersions[i]!}`).sort()
  const suffix = discriminator ? `|${discriminator}` : ''
  return createHash('sha256')
    .update(`${kind}|${pairs.join(',')}${suffix}`)
    .digest('hex')
}

function linkItemCompleteness(item: ProposedLinkItem, fallbackTitle?: string): number {
  let score = 0
  const effectiveTitle = item.targetTitle?.trim() || fallbackTitle
  if (item.targetTitle?.trim()) score += 1
  if (sanitizeLinkRelation(item.relation, item.targetShortId, effectiveTitle)) score += 1
  if (item.anchorHeading?.trim()) score += 1
  if (item.reason?.trim()) score += 1
  return score
}

function normalizeProposedLink(item: ProposedLinkItem): ProposedLinkItem | null {
  const targetShortId = normalizeShortId(item.targetShortId)
  if (!targetShortId) return null
  const targetTitle = item.targetTitle?.trim() || undefined
  const relation = sanitizeLinkRelation(item.relation, targetShortId, targetTitle) ?? undefined
  const anchorHeading = item.anchorHeading?.trim() || undefined
  const reason = item.reason?.trim() || undefined
  return {
    targetShortId,
    ...(targetTitle ? { targetTitle } : {}),
    ...(relation ? { relation } : {}),
    ...(anchorHeading ? { anchorHeading } : {}),
    ...(reason ? { reason } : {}),
  }
}

function mergeTwoLinkItems(
  existing: ProposedLinkItem,
  incoming: ProposedLinkItem,
): ProposedLinkItem {
  const mergedTitle = incoming.targetTitle?.trim() || existing.targetTitle?.trim() || undefined
  const primary =
    linkItemCompleteness(incoming, mergedTitle) > linkItemCompleteness(existing, mergedTitle)
      ? incoming
      : existing
  const secondary = primary === incoming ? existing : incoming
  const targetShortId = normalizeShortId(primary.targetShortId)
  const targetTitle = primary.targetTitle?.trim() || secondary.targetTitle?.trim() || undefined
  const relation =
    sanitizeLinkRelation(primary.relation, targetShortId, targetTitle) ??
    sanitizeLinkRelation(secondary.relation, targetShortId, targetTitle) ??
    undefined
  const anchorHeading =
    primary.anchorHeading?.trim() || secondary.anchorHeading?.trim() || undefined
  const reason = primary.reason?.trim() || secondary.reason?.trim() || undefined
  return {
    targetShortId,
    ...(targetTitle ? { targetTitle } : {}),
    ...(relation ? { relation } : {}),
    ...(anchorHeading ? { anchorHeading } : {}),
    ...(reason ? { reason } : {}),
  }
}

export function mergeProposedLinks(
  existing: readonly ProposedLinkItem[],
  incoming: readonly ProposedLinkItem[],
  persistedSet: ReadonlySet<string>,
  selfShortId: string,
  limit = MERGED_PROPOSED_LINKS_MAX,
): { merged: ProposedLinkItem[]; addedAny: boolean } {
  const selfNorm = normalizeShortId(selfShortId)
  const existingOrder: string[] = []
  const byTarget = new Map<string, ProposedLinkItem>()

  for (const raw of existing) {
    const item = normalizeProposedLink(raw)
    if (!item || item.targetShortId === selfNorm || persistedSet.has(item.targetShortId)) continue
    const prev = byTarget.get(item.targetShortId)
    if (prev) {
      byTarget.set(item.targetShortId, mergeTwoLinkItems(prev, item))
    } else {
      byTarget.set(item.targetShortId, item)
      existingOrder.push(item.targetShortId)
    }
  }

  const incomingDedup: ProposedLinkItem[] = []
  const incomingByTarget = new Map<string, ProposedLinkItem>()
  for (const raw of incoming) {
    const item = normalizeProposedLink(raw)
    if (!item || item.targetShortId === selfNorm || persistedSet.has(item.targetShortId)) continue
    const prev = incomingByTarget.get(item.targetShortId)
    if (prev) {
      incomingByTarget.set(item.targetShortId, mergeTwoLinkItems(prev, item))
    } else {
      incomingByTarget.set(item.targetShortId, item)
      incomingDedup.push(item)
    }
  }

  const cappedOrder = existingOrder.slice(0, limit)
  const existingKeys = new Set(cappedOrder)
  let addedAny = false

  for (const rawItem of incomingDedup) {
    const item = incomingByTarget.get(rawItem.targetShortId)!
    if (existingKeys.has(item.targetShortId)) {
      byTarget.set(item.targetShortId, mergeTwoLinkItems(byTarget.get(item.targetShortId)!, item))
      continue
    }
    if (cappedOrder.length >= limit) continue
    byTarget.set(item.targetShortId, item)
    cappedOrder.push(item.targetShortId)
    existingKeys.add(item.targetShortId)
    addedAny = true
  }

  return {
    merged: cappedOrder.map((sid) => byTarget.get(sid)!),
    addedAny,
  }
}

export function mergeSuggestionReasons(
  existing: string,
  incoming: string,
  maxChars = MAX_MERGED_REASON_CHARS,
): string {
  const parts: string[] = []
  const seen = new Set<string>()
  for (const raw of [existing, incoming]) {
    for (const segment of raw.split('；')) {
      const clean = segment.trim()
      if (!clean || seen.has(clean)) continue
      seen.add(clean)
      parts.push(clean)
    }
  }
  const joined = parts.join('；')
  return clipChars(joined || incoming.trim() || existing.trim(), maxChars)
}

function matchesSameSourceUpdate(
  existingRow: { entryIds: string[]; entryVersions: number[]; fingerprint: string },
  incomingDiscriminator: string | undefined,
): boolean {
  const matches = (disc?: string) =>
    existingRow.fingerprint ===
    suggestionFingerprint('update', existingRow.entryIds, existingRow.entryVersions, disc)

  if (!incomingDiscriminator) return matches()
  if (matches(incomingDiscriminator)) return true

  const versionedMatch = VERSIONED_SOURCE_DISC_RE.exec(incomingDiscriminator)
  if (versionedMatch) {
    const sourceSid = versionedMatch[1]!
    const sourceVer = Number(versionedMatch[2]!)
    if (matches(`from:${sourceSid}`)) return true
    const minVer = Math.max(1, sourceVer - SUPERSEDE_VERSION_SCAN_SPAN)
    for (let v = sourceVer + 5; v >= minVer; v--) {
      const recDisc = `reconcile:${sourceSid}:v${v}`
      const fromDisc = `from:${sourceSid}:v${v}`
      if (recDisc !== incomingDiscriminator && matches(recDisc)) return true
      if (fromDisc !== incomingDiscriminator && matches(fromDisc)) return true
    }
    return false
  }

  const fromMatch = FROM_DISC_RE.exec(incomingDiscriminator)
  if (fromMatch) {
    const sourceSid = fromMatch[1]!
    for (let v = 1; v <= SUPERSEDE_VERSION_SCAN_SPAN; v++) {
      if (matches(`reconcile:${sourceSid}:v${v}`) || matches(`from:${sourceSid}:v${v}`)) return true
    }
  }
  return false
}

export interface LockedEntryForProposal {
  id: string
  shortId: string
  kind: EntryRow['kind']
  version: number
  dreamCheckedVersion: number
  deletedAt: Date | null
  validTo: Date | null
}

// 批量提议写入前按 dream_suggestions.id ASC 一次性预锁所有可能触及的建议行，消除多提议同事务乱序加锁
export async function prelockProposalSuggestionsInTx(
  tx: Tx,
  proposals: readonly { prop: ParsedDreamProposal; concreteVersions: readonly number[] }[],
): Promise<void> {
  if (proposals.length <= 1) return
  const clauses: SQL[] = []
  const fingerprints: string[] = []
  const singleLinkTargetIds: string[] = []

  for (const { prop, concreteVersions } of proposals) {
    if (prop.kind === 'link_entries' && prop.entryIds.length === 1) {
      singleLinkTargetIds.push(prop.entryIds[0]!)
      continue
    }
    fingerprints.push(
      suggestionFingerprint(prop.kind, prop.entryIds, concreteVersions, prop.actionDiscriminator),
    )
    if (
      prop.entryIds.length === 1 &&
      (prop.kind === 'adjust_boot_mode' ||
        prop.kind === 'tidy' ||
        prop.kind === 'mark_stale' ||
        prop.kind === 'update')
    ) {
      clauses.push(
        and(
          eq(dreamSuggestions.status, 'pending'),
          eq(dreamSuggestions.kind, prop.kind),
          sql`array_length(${dreamSuggestions.entryIds}, 1) = 1`,
          sql`${dreamSuggestions.entryIds}[1] = ${prop.entryIds[0]!}::uuid`,
        )!,
      )
    }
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
            secretWarnings: prop.secretWarnings?.length ? prop.secretWarnings : null,
            priority: prop.priority ?? 0,
            reason: nextReason,
            fingerprint: nextFingerprint,
            createdAt: now,
          })
          .where(eq(dreamSuggestions.id, existingPending.id))
        return existingPending.id
      }

      const { merged, addedAny } = mergeProposedLinks(
        existingPending.proposedLinks ?? [],
        incomingOnly,
        persistedSet,
        lockedTarget.shortId,
        MERGED_PROPOSED_LINKS_MAX,
      )
      if (!addedAny || !merged.length) return null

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
          priority: Math.max(existingPending.priority, prop.priority ?? 0),
          reason: mergedReason,
          fingerprint: nextFingerprint,
          createdAt: now,
        })
        .where(eq(dreamSuggestions.id, existingPending.id))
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
        secretWarnings: prop.secretWarnings?.length ? prop.secretWarnings : null,
        priority: prop.priority ?? 0,
        reason: clipChars(prop.reason.trim(), MAX_MERGED_REASON_CHARS),
        fingerprint: freshFp,
        status: 'pending',
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: dreamSuggestions.id })
    return inserted[0]?.id ?? null
  }

  const fingerprint = suggestionFingerprint(
    prop.kind,
    prop.entryIds,
    concreteVersions,
    prop.actionDiscriminator,
  )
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

  // 单次按 dream_suggestions.id ASC 锁齐指纹冲突与待淘汰单目标建议，避免同表多行乱序加锁
  const lockedSugs = await tx
    .select({
      id: dreamSuggestions.id,
      status: dreamSuggestions.status,
      entryIds: dreamSuggestions.entryIds,
      entryVersions: dreamSuggestions.entryVersions,
      fingerprint: dreamSuggestions.fingerprint,
    })
    .from(dreamSuggestions)
    .where(
      obsoleteSingleCond
        ? or(eq(dreamSuggestions.fingerprint, fingerprint), obsoleteSingleCond)
        : eq(dreamSuggestions.fingerprint, fingerprint),
    )
    .orderBy(asc(dreamSuggestions.id))
    .for('update')

  const existingSameFp = lockedSugs.find((r) => r.fingerprint === fingerprint)
  if (existingSameFp) {
    if (!forceRegenerate || existingSameFp.status === 'applied') return null
    await tx.delete(dreamSuggestions).where(eq(dreamSuggestions.id, existingSameFp.id))
  }

  // 同目标互斥建议写入前自动清理旧 pending，避免跨版本或异方向建议同时堆积
  if (isSingleTargetSuperseding) {
    const remainingPending = lockedSugs.filter(
      (r) => r.status === 'pending' && r.id !== existingSameFp?.id,
    )
    const supersededIds = (
      prop.kind === 'update'
        ? remainingPending.filter((row) => matchesSameSourceUpdate(row, prop.actionDiscriminator))
        : remainingPending
    ).map((row) => row.id)

    if (supersededIds.length) {
      if (forceRegenerate) {
        await tx.delete(dreamSuggestions).where(inArray(dreamSuggestions.id, supersededIds))
      } else {
        await tx
          .update(dreamSuggestions)
          .set({ status: 'rejected', decidedAt: now })
          .where(inArray(dreamSuggestions.id, supersededIds))
      }
    }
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
      secretWarnings: prop.secretWarnings?.length ? prop.secretWarnings : null,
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
