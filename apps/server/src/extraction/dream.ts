import { createHash } from 'node:crypto'

import {
  applyMarkdownSectionPatch,
  checkCaptureIntegrity,
  DEFAULT_LOCALE,
  extractLegacyRefs,
  extractMarkdownOutline,
  extractTargetShortIds,
  lintEntryHygiene,
  MERGED_PROPOSED_LINKS_MAX,
  normalizeDreamRunParams,
  normalizeShortId,
  normalizeSlugList,
  stripDuplicateLeadingHeading,
  type DreamEntrySnapshot,
  type DreamFailedItem,
  type DreamMode,
  type DreamOutcome,
  type DreamProgress,
  type DreamRunSummary,
  type DreamScope,
  type DreamSecretWarning,
  type DreamSuggestionKind,
  type DreamSuggestionSyncState,
  type DreamSuggestionView,
  type DreamTrigger,
  type EmbeddingBackfillState,
  type InboxResponse,
  type Locale,
  type ProposedLinkItem,
} from '@kioku/contracts'
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'

import { stillValidSql } from '../access/scope'
import type { MasterKey } from '../crypto/keyring'
import { withTx, type Db } from '../db/client'
import { dreamSuggestions, entries, entryLinks } from '../db/schema'
import { t } from '../i18n'
import {
  buildUniqueSlugIndex,
  computeDeterministicFixes,
  type TargetEntry,
} from '../memory/hygieneSweep'
import { abortableSleep, chatComplete, ModelClientError, type ChatMessage } from '../models/client'
import {
  loadDreamFailedCooldown,
  loadDreamState,
  loadModelCatalog,
  loadResolvedChatSlots,
  loadTidyCheckedVersions,
  mergeTidyCheckedVersions,
  recordDreamRun,
  resolveCatalogSlot,
  updateDreamFailedCooldown,
  type DreamFailedCooldownEntry,
  type DreamRuntimeMeta,
} from '../models/store'
import { anyTermQuery, clipChars, searchTerms } from '../recall/recall'
import { inlineText } from '../recall/text'
import { runCrossMemoryFunnel } from './crossMemory'
import { isModeScheduleDue, summarizeOrganizeModel } from './dreamSchedule'
import {
  buildDreamMessages,
  buildSemanticRepairMessages,
  buildTidyMessages,
  canFlowRealmInto,
  EMPTY_PROPOSAL_FIELDS,
  evaluateDreamResponse,
  evaluateTidyResponse,
  sameRealms,
  type DreamPromptItem,
  type ParsedDreamProposal,
} from './dreamPrompt'
import { safeLoadInstanceLocale } from './prompt'
import {
  buildExtractCredentialProposal,
  buildStandaloneExtractProposals,
  enrichProposalSecretWarnings,
  isExtractCredentialSatisfied,
  loadTidyExclusionSets,
  markSecretCoverage,
  mergeSecretWarnings,
  scanDeterministicWarnings,
  upsertExtractCredentialSuggestion,
} from './secretScan'

const MAX_CALLS_PER_RUN = 4
export const MAX_STANDARD_SUBCALLS_PER_RUN = 10
export const CHANGED_PER_CALL = 8
const MAX_NEIGHBORS_PER_CALL = 15
const NEIGHBORS_PER_ITEM = 5
export const STANDARD_CHANGED_CHAR_BUDGET = 12_000
export const STANDARD_NEIGHBOR_CHAR_BUDGET = 8_000
export const STANDARD_NEIGHBOR_CHARS_PER_ITEM = 1_600
export const STANDARD_NEIGHBOR_MIN_BUDGET = 2_400
export const STANDARD_EXPANDED_NEIGHBORS_MAX = 2
export const STANDARD_TOTAL_CHAR_BUDGET = 20_000
const ITEM_CONTENT_LIMIT = 1_500
const COMPACT_NEIGHBOR_EXCERPT_LIMIT = 300
const HIGH_SIM_NEIGHBOR_THRESHOLD = 0.8
const STANDARD_FTS_MIN_RANK = 0.08
export const STANDARD_MAX_SUGGESTIONS_PER_CALL = 5
const TIDY_CONTENT_LIMIT = 16_000
const DEFAULT_TIDY_BATCH_LIMIT = 10
const MAX_TIDY_BATCH_LIMIT = 200
const TIDY_CONCURRENCY = 3
const TIDY_CHAT_TIMEOUT_MS = 240_000
const STANDARD_DREAM_TIMEOUT_MS = 180_000
const DREAM_HTTP_MAX_RETRIES = 2
const RATE_LIMIT_COOLDOWN_FALLBACK_MS = 5_000
const QUOTA_CIRCUIT_BREAKER_THRESHOLD = 3
const LENGTH_OR_TIMEOUT_CIRCUIT_BREAKER_THRESHOLD = 3
const MAX_FAILED_ITEMS = 50
const INBOX_ITEMS_LIMIT = 200

type EntryRow = typeof entries.$inferSelect

export function toPromptItem(
  row: Pick<
    EntryRow,
    | 'id'
    | 'shortId'
    | 'kind'
    | 'title'
    | 'summary'
    | 'content'
    | 'disclosure'
    | 'envs'
    | 'realms'
    | 'projects'
    | 'runtimes'
    | 'topics'
    | 'version'
    | 'updatedAt'
  > & {
    bootMode?: EntryRow['bootMode'] | undefined
    deviceKey?: EntryRow['deviceKey'] | undefined
    verifiedAt?: EntryRow['verifiedAt'] | undefined
  },
  contentLimit = ITEM_CONTENT_LIMIT,
  outboundShortIds?: readonly string[] | undefined,
): DreamPromptItem {
  const truncated = row.content.length > contentLimit
  const deviceKey = row.deviceKey?.trim() || null
  return {
    id: row.id,
    shortId: row.shortId,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    content: truncated ? clipChars(row.content, contentLimit) : row.content,
    disclosure: row.disclosure,
    ...(row.bootMode ? { bootMode: row.bootMode } : {}),
    envs: row.envs,
    realms: row.realms,
    projects: row.projects,
    runtimes: row.runtimes,
    topics: row.topics,
    ...(deviceKey ? { deviceKey } : {}),
    version: row.version,
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
    truncated,
    ...(outboundShortIds !== undefined ? { outboundShortIds: [...outboundShortIds] } : {}),
  }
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

const MAX_MERGED_REASON_CHARS = 300
const RECONCILE_DISC_RE = /^reconcile:(m-[2-9a-hjkmnp-tv-z]{6,8}):v(\d+)$/
const FROM_DISC_RE = /^from:(m-[2-9a-hjkmnp-tv-z]{6,8})$/
const SUPERSEDE_VERSION_SCAN_SPAN = 50

function linkItemCompleteness(item: ProposedLinkItem): number {
  let score = 0
  if (item.targetTitle?.trim()) score += 1
  if (item.relation?.trim()) score += 1
  if (item.anchorHeading?.trim()) score += 1
  if (item.reason?.trim()) score += 1
  return score
}

function normalizeProposedLink(item: ProposedLinkItem): ProposedLinkItem | null {
  const targetShortId = normalizeShortId(item.targetShortId)
  if (!targetShortId) return null
  const targetTitle = item.targetTitle?.trim() || undefined
  const relation = item.relation?.trim() || undefined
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
  const primary =
    linkItemCompleteness(incoming) > linkItemCompleteness(existing) ? incoming : existing
  const secondary = primary === incoming ? existing : incoming
  const targetShortId = normalizeShortId(primary.targetShortId)
  const targetTitle = primary.targetTitle?.trim() || secondary.targetTitle?.trim() || undefined
  const relation = primary.relation?.trim() || secondary.relation?.trim() || undefined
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

  const reconcileMatch = RECONCILE_DISC_RE.exec(incomingDiscriminator)
  if (reconcileMatch) {
    const sourceSid = reconcileMatch[1]!
    const sourceVer = Number(reconcileMatch[2]!)
    if (matches(`from:${sourceSid}`)) return true
    const minVer = Math.max(1, sourceVer - SUPERSEDE_VERSION_SCAN_SPAN)
    for (let v = sourceVer + 5; v >= minVer; v--) {
      if (v !== sourceVer && matches(`reconcile:${sourceSid}:v${v}`)) return true
    }
    return false
  }

  const fromMatch = FROM_DISC_RE.exec(incomingDiscriminator)
  if (fromMatch) {
    const sourceSid = fromMatch[1]!
    for (let v = 1; v <= SUPERSEDE_VERSION_SCAN_SPAN; v++) {
      if (matches(`reconcile:${sourceSid}:v${v}`)) return true
    }
  }
  return false
}

export async function insertDreamProposal(
  db: Db,
  prop: ParsedDreamProposal,
  rowById: ReadonlyMap<string, Pick<EntryRow, 'id' | 'version'>>,
): Promise<string | null> {
  const versions = prop.entryIds.map((id) => rowById.get(id)?.version)
  if (versions.some((v) => v === undefined)) return null
  const concreteVersions = versions as number[]

  return withTx(db, async (tx, now) => {
    const uniqueEntryIds = [...new Set(prop.entryIds)].sort()
    const lockedEntries = await tx
      .select({
        id: entries.id,
        shortId: entries.shortId,
        version: entries.version,
        content: entries.content,
        deletedAt: entries.deletedAt,
      })
      .from(entries)
      .where(inArray(entries.id, uniqueEntryIds))
      .orderBy(asc(entries.id))
      .for('update')
    const lockedById = new Map(lockedEntries.map((r) => [r.id, r]))
    if (
      prop.entryIds.some((id) => {
        const row = lockedById.get(id)
        return !row || row.deletedAt !== null
      })
    ) {
      return null
    }

    if (prop.kind === 'extract_credential' && prop.entryIds.length === 1) {
      return upsertExtractCredentialSuggestion(tx, now, lockedById.get(prop.entryIds[0]!)!, prop)
    }

    // 单目标补全双链：事务内按最新落库双链去重并合并至唯一 pending 行，避免重复卡堆积与历史指纹冲突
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

      const [existingPending] = await tx
        .select()
        .from(dreamSuggestions)
        .where(
          and(
            eq(dreamSuggestions.status, 'pending'),
            eq(dreamSuggestions.kind, 'link_entries'),
            sql`array_length(${dreamSuggestions.entryIds}, 1) = 1`,
            sql`${dreamSuggestions.entryIds}[1] = ${targetId}::uuid`,
          ),
        )
        .for('update')
        .limit(1)

      if (existingPending) {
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
            reason: mergedReason,
            fingerprint: nextFingerprint,
            createdAt: now,
          })
          .where(eq(dreamSuggestions.id, existingPending.id))
        return existingPending.id
      }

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
      const inserted = await tx
        .insert(dreamSuggestions)
        .values({
          ...EMPTY_PROPOSAL_FIELDS,
          kind: 'link_entries',
          entryIds: [targetId],
          entryVersions: [lockedTarget.version],
          proposedChangeSummary: prop.proposedChangeSummary,
          proposedLinks: incomingOnly,
          proposedPatch: null,
          secretWarnings: prop.secretWarnings?.length ? prop.secretWarnings : null,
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
    const [existingSameFp] = await tx
      .select({ id: dreamSuggestions.id })
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.fingerprint, fingerprint))
      .limit(1)
    if (existingSameFp) return null

    // 同目标互斥建议写入前自动淘汰旧 pending，避免跨版本或异方向建议同时堆积
    if (prop.entryIds.length === 1) {
      const targetId = prop.entryIds[0]!
      if (prop.kind === 'adjust_boot_mode' || prop.kind === 'tidy' || prop.kind === 'mark_stale') {
        await tx
          .update(dreamSuggestions)
          .set({ status: 'rejected', decidedAt: now })
          .where(
            and(
              eq(dreamSuggestions.status, 'pending'),
              eq(dreamSuggestions.kind, prop.kind),
              sql`array_length(${dreamSuggestions.entryIds}, 1) = 1`,
              sql`${dreamSuggestions.entryIds}[1] = ${targetId}::uuid`,
            ),
          )
      } else if (prop.kind === 'update') {
        const pendingUpdates = await tx
          .select({
            id: dreamSuggestions.id,
            entryIds: dreamSuggestions.entryIds,
            entryVersions: dreamSuggestions.entryVersions,
            fingerprint: dreamSuggestions.fingerprint,
          })
          .from(dreamSuggestions)
          .where(
            and(
              eq(dreamSuggestions.status, 'pending'),
              eq(dreamSuggestions.kind, 'update'),
              sql`array_length(${dreamSuggestions.entryIds}, 1) = 1`,
              sql`${dreamSuggestions.entryIds}[1] = ${targetId}::uuid`,
            ),
          )
        const supersededIds = pendingUpdates
          .filter((row) => matchesSameSourceUpdate(row, prop.actionDiscriminator))
          .map((row) => row.id)
        if (supersededIds.length) {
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
        entryVersions: concreteVersions,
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
        reason: prop.reason,
        fingerprint,
        status: 'pending',
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: dreamSuggestions.id })
    return inserted[0]?.id ?? null
  })
}

export type FatalUpstreamCategory = 'auth' | 'not_found' | 'quota'

export class BatchResilienceGuard {
  private cooldownUntil = 0
  private throttled = false
  private consecutiveQuotaErrors = 0
  private consecutiveLengthOrTimeoutErrors = 0
  private sawQuotaError = false
  private lastQuotaMessage: string | null = null
  fatalCategory: FatalUpstreamCategory | null = null
  abortedReason: string | null = null
  private readonly cooldownFallbackMs: number
  readonly locale: Locale

  constructor(
    cooldownFallbackMs = RATE_LIMIT_COOLDOWN_FALLBACK_MS,
    locale: Locale = DEFAULT_LOCALE,
  ) {
    this.cooldownFallbackMs = cooldownFallbackMs
    this.locale = locale
  }

  get isThrottled(): boolean {
    return this.throttled
  }

  get isAborted(): boolean {
    return this.abortedReason !== null
  }

  // 鉴权失效、模型不存在、连续额度熔断，或整批零成功且命中额度不足时，均判定为上游致命故障
  isQueueFatalAbort(succeededCount: number): boolean {
    return this.fatalCategory !== null || (this.sawQuotaError && succeededCount === 0)
  }

  queueFatalReason(succeededCount: number): string | null {
    if (!this.isQueueFatalAbort(succeededCount)) return null
    return this.abortedReason ?? this.lastQuotaMessage
  }

  recordSuccess(): void {
    this.consecutiveQuotaErrors = 0
    this.consecutiveLengthOrTimeoutErrors = 0
  }

  recordRateLimit(err: ModelClientError): void {
    this.throttled = true
    const waitMs = Math.min(60_000, Math.max(10, err.retryAfterMs ?? this.cooldownFallbackMs))
    this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + waitMs)
  }

  recordFailure(err: unknown): void {
    if (!(err instanceof ModelClientError)) return
    if (err.category === 'rate_limit' || err.category === 'server') {
      this.consecutiveLengthOrTimeoutErrors = 0
      this.recordRateLimit(err)
      return
    }
    if (err.category === 'auth' || err.category === 'not_found') {
      this.fatalCategory ??= err.category
      this.abortedReason ??= err.message.slice(0, 300)
      return
    }
    if (err.category === 'quota') {
      this.consecutiveLengthOrTimeoutErrors = 0
      this.sawQuotaError = true
      this.lastQuotaMessage ??= err.message.slice(0, 300)
      this.consecutiveQuotaErrors++
      if (this.consecutiveQuotaErrors >= QUOTA_CIRCUIT_BREAKER_THRESHOLD) {
        this.fatalCategory ??= 'quota'
        this.abortedReason ??= t(this.locale, 'agent.dream.quotaCircuitBreak', {
          count: this.consecutiveQuotaErrors,
        })
      }
      return
    }
    if (err.category === 'length_limit' || err.category === 'timeout') {
      this.consecutiveQuotaErrors = 0
      this.consecutiveLengthOrTimeoutErrors++
      if (this.consecutiveLengthOrTimeoutErrors >= LENGTH_OR_TIMEOUT_CIRCUIT_BREAKER_THRESHOLD) {
        this.abortedReason ??= t(this.locale, 'agent.dream.lengthTimeoutCircuitBreak', {
          count: this.consecutiveLengthOrTimeoutErrors,
        })
      }
      return
    }
    this.consecutiveQuotaErrors = 0
    this.consecutiveLengthOrTimeoutErrors = 0
  }

  async waitIfCooling(signal?: AbortSignal): Promise<void> {
    while (!this.isAborted && !signal?.aborted) {
      const remaining = this.cooldownUntil - Date.now()
      if (remaining <= 0) break
      await abortableSleep(remaining, signal, this.locale)
    }
  }
}

function appendFailedItem(
  list: DreamFailedItem[],
  seenShorts: Set<string>,
  item: { shortId: string; title: string; kind: string; reason: string },
): void {
  if (list.length >= MAX_FAILED_ITEMS || seenShorts.has(item.shortId)) return
  seenShorts.add(item.shortId)
  list.push({
    shortId: item.shortId,
    title: clipChars(item.title, 120),
    kind: item.kind,
    reason: clipChars(item.reason, 240),
  })
}

type PromptSourceRow = Parameters<typeof toPromptItem>[0]

function estimatePromptItemChars(item: DreamPromptItem): number {
  return (
    item.title.length +
    (item.summary?.length ?? 0) +
    (item.disclosure?.length ?? 0) +
    item.content.length +
    120
  )
}

function toCompactNeighborPromptItem(
  row: PromptSourceRow,
  outboundShortIds?: readonly string[] | undefined,
): DreamPromptItem {
  const hasSummary = Boolean(row.summary?.trim())
  if (hasSummary) {
    const base = toPromptItem(row, 0, outboundShortIds)
    return {
      ...base,
      content: '',
      truncated: row.content.length > 0,
    }
  }
  const sections = extractMarkdownOutline(row.content)
  if (sections.length > 0) {
    const outlineText = clipChars(
      sections
        .slice(0, 8)
        .map((s) => `- ## ${s.heading}${s.preview ? `：${s.preview}` : ''}`)
        .join('\n'),
      COMPACT_NEIGHBOR_EXCERPT_LIMIT,
    )
    const base = toPromptItem(row, 0, outboundShortIds)
    return {
      ...base,
      content: outlineText,
      truncated: true,
    }
  }
  const excerpt = clipChars(inlineText(row.content), COMPACT_NEIGHBOR_EXCERPT_LIMIT)
  const base = toPromptItem(row, COMPACT_NEIGHBOR_EXCERPT_LIMIT, outboundShortIds)
  return {
    ...base,
    content: excerpt,
    truncated: row.content.length > COMPACT_NEIGHBOR_EXCERPT_LIMIT || excerpt !== row.content,
  }
}

export interface PackedStandardDreamItems {
  promptChanged: DreamPromptItem[]
  promptNeighbors: DreamPromptItem[]
  changedChars: number
  neighborChars: number
  compactNeighborCount: number
}

// 统一约束增量整理变更项与邻居的总输入字符预算；邻居默认传概要/大纲/紧凑摘录，仅高相似或直连双链的 Top-2 展开正文
export function packStandardDreamPromptItems(
  changedRows: readonly PromptSourceRow[],
  neighborRows: readonly PromptSourceRow[],
  budgets: {
    neighborBudget?: number | undefined
    totalBudget?: number | undefined
    outboundByEntryId?: ReadonlyMap<string, readonly string[]> | undefined
    expandableNeighborIds?: ReadonlySet<string> | undefined
    maxExpandedNeighbors?: number | undefined
  } = {},
): PackedStandardDreamItems {
  const scaledNeighborBudget = Math.min(
    STANDARD_NEIGHBOR_CHAR_BUDGET,
    Math.max(STANDARD_NEIGHBOR_MIN_BUDGET, changedRows.length * STANDARD_NEIGHBOR_CHARS_PER_ITEM),
  )
  const neighborBudget = budgets.neighborBudget ?? scaledNeighborBudget
  const totalBudget = budgets.totalBudget ?? STANDARD_TOTAL_CHAR_BUDGET
  const maxExpandedNeighbors = Math.max(
    0,
    budgets.maxExpandedNeighbors ?? STANDARD_EXPANDED_NEIGHBORS_MAX,
  )
  const outboundOf = (id: string) => budgets.outboundByEntryId?.get(id)

  const promptChanged = changedRows.map((row) =>
    toPromptItem(row, ITEM_CONTENT_LIMIT, outboundOf(row.id)),
  )
  const changedChars = promptChanged.reduce((sum, item) => sum + estimatePromptItemChars(item), 0)
  const remainingForNeighbors = Math.min(neighborBudget, Math.max(0, totalBudget - changedChars))

  const promptNeighbors: DreamPromptItem[] = []
  let neighborChars = 0
  let compactNeighborCount = 0
  let expandedNeighborCount = 0

  for (const row of neighborRows) {
    const remaining = remainingForNeighbors - neighborChars
    if (remaining < 120) break

    const outbound = outboundOf(row.id)
    const canExpand =
      expandedNeighborCount < maxExpandedNeighbors &&
      Boolean(budgets.expandableNeighborIds?.has(row.id))
    if (canExpand) {
      const fullItem = toPromptItem(row, ITEM_CONTENT_LIMIT, outbound)
      const fullSize = estimatePromptItemChars(fullItem)
      if (fullSize <= remaining) {
        promptNeighbors.push(fullItem)
        neighborChars += fullSize
        expandedNeighborCount++
        continue
      }
    }

    const compactItem = toCompactNeighborPromptItem(row, outbound)
    const compactSize = estimatePromptItemChars(compactItem)
    if (compactSize <= remaining) {
      promptNeighbors.push(compactItem)
      neighborChars += compactSize
      compactNeighborCount++
    }
  }

  return {
    promptChanged,
    promptNeighbors,
    changedChars,
    neighborChars,
    compactNeighborCount,
  }
}

export function buildStandardDreamMessages(
  promptChanged: readonly DreamPromptItem[],
  promptNeighbors: readonly DreamPromptItem[],
  locale: Locale = DEFAULT_LOCALE,
): ChatMessage[] {
  const base = buildDreamMessages(promptChanged, promptNeighbors, locale)
  const hint = t(locale, 'agent.prompt.standardOutputLimitHint', {
    max: STANDARD_MAX_SUGGESTIONS_PER_CALL,
  })
  if (base[0]?.role === 'system') {
    const sys = base[0].content
    if (
      sys.includes('输出篇幅要求') ||
      sys.includes('輸出篇幅要求') ||
      sys.includes('Output budget') ||
      sys.includes(`最多输出 ${STANDARD_MAX_SUGGESTIONS_PER_CALL} 条`)
    ) {
      return base
    }
    return [{ role: 'system', content: `${sys}\n\n${hint}` }, ...base.slice(1)]
  }
  return [{ role: 'system', content: hint }, ...base]
}

export interface StandardSubcallBudget {
  used: number
  readonly max: number
}

function isSplittableBatchError(err: unknown): boolean {
  if (!(err instanceof ModelClientError)) return false
  if (err.category === 'context_length') return true
  if (err.category === 'length_limit') {
    return (err.outputChars ?? 1) > 0
  }
  return false
}

// 批量调用命中上下文超限或有正文输出的长度截断时二分递归重试；纯思考耗尽（0 字输出）直接记失败不拆批，并受单轮总调用上限约束
export async function executeStandardBatchWithSplit<T>(
  batch: readonly T[],
  runSubBatch: (subBatch: readonly T[]) => Promise<void>,
  options: {
    guard: Pick<BatchResilienceGuard, 'isAborted' | 'waitIfCooling' | 'recordFailure'> &
      Partial<Pick<BatchResilienceGuard, 'recordSuccess'>>
    subcallBudget?: StandardSubcallBudget | undefined
    signal?: AbortSignal | undefined
    onSplit?: ((left: readonly T[], right: readonly T[], err: ModelClientError) => void) | undefined
    onFailure: (subBatch: readonly T[], err: unknown) => void
  },
): Promise<void> {
  const hasBudget = () =>
    !options.subcallBudget || options.subcallBudget.used < options.subcallBudget.max

  const runNode = async (subBatch: readonly T[]): Promise<void> => {
    if (!subBatch.length || options.signal?.aborted || options.guard.isAborted || !hasBudget()) {
      return
    }
    try {
      await options.guard.waitIfCooling(options.signal)
    } catch {
      return
    }
    if (options.signal?.aborted || options.guard.isAborted || !hasBudget()) return

    if (options.subcallBudget) {
      options.subcallBudget.used++
    }
    try {
      await runSubBatch(subBatch)
      options.guard.recordSuccess?.()
    } catch (err) {
      if (options.signal?.aborted) return
      if (isSplittableBatchError(err) && subBatch.length > 1 && hasBudget()) {
        const mid = Math.ceil(subBatch.length / 2)
        const left = subBatch.slice(0, mid)
        const right = subBatch.slice(mid)
        options.onSplit?.(left, right, err as ModelClientError)
        await runNode(left)
        if (options.signal?.aborted || options.guard.isAborted || !hasBudget()) return
        await runNode(right)
        return
      }
      options.guard.recordFailure(err)
      options.onFailure(subBatch, err)
    }
  }

  await runNode(batch)
}

export async function loadOutboundShortIdsMap(
  db: Db,
  entryIds: readonly string[],
): Promise<Map<string, string[]>> {
  const map = new Map<string, Set<string>>()
  if (!entryIds.length) return new Map()
  const idArray = sql`array[${sql.join(
    entryIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]`
  const [rows, pendingLinkRows] = await Promise.all([
    db
      .select({
        sourceEntryId: entryLinks.sourceEntryId,
        targetShortId: entryLinks.targetShortId,
      })
      .from(entryLinks)
      .where(inArray(entryLinks.sourceEntryId, [...entryIds])),
    db
      .select({
        entryIds: dreamSuggestions.entryIds,
        proposedLinks: dreamSuggestions.proposedLinks,
      })
      .from(dreamSuggestions)
      .where(
        and(
          eq(dreamSuggestions.status, 'pending'),
          eq(dreamSuggestions.kind, 'link_entries'),
          sql`array_length(${dreamSuggestions.entryIds}, 1) = 1`,
          sql`${dreamSuggestions.entryIds}[1] = any(${idArray})`,
        ),
      ),
  ])
  const addTarget = (sourceId: string, shortId: string) => {
    const normalized = normalizeShortId(shortId)
    if (!normalized) return
    let set = map.get(sourceId)
    if (!set) {
      set = new Set()
      map.set(sourceId, set)
    }
    set.add(normalized)
  }
  for (const row of rows) {
    addTarget(row.sourceEntryId, row.targetShortId)
  }
  for (const row of pendingLinkRows) {
    const sourceId = row.entryIds[0]
    if (!sourceId) continue
    for (const link of row.proposedLinks ?? []) {
      addTarget(sourceId, link.targetShortId)
    }
  }
  const out = new Map<string, string[]>()
  for (const [id, set] of map.entries()) {
    out.set(id, [...set])
  }
  return out
}

function neighborRealmCompatibleSql(batchRealms: readonly string[]): SQL | undefined {
  const normalized = normalizeSlugList(batchRealms)
  if (!normalized.length) return undefined
  const realmArray = sql`array[${sql.join(
    normalized.map((r) => sql`${r}`),
    sql`, `,
  )}]::text[]`
  return sql`(cardinality(${entries.realms}) = 0 or ${entries.realms} <@ ${realmArray} or ${realmArray} <@ ${entries.realms})`
}

function neighborRealmCompatibleRawSql(alias: string, batchRealms: readonly string[]): SQL {
  const normalized = normalizeSlugList(batchRealms)
  if (!normalized.length) return sql`true`
  const realmArray = sql`array[${sql.join(
    normalized.map((r) => sql`${r}`),
    sql`, `,
  )}]::text[]`
  const col = sql.raw(`${alias}.realms`)
  return sql`(cardinality(${col}) = 0 or ${col} <@ ${realmArray} or ${realmArray} <@ ${col})`
}

async function findLinkedNeighbors(
  db: Db,
  seedRows: readonly EntryRow[],
  excludeIds: readonly string[],
  batchRealms: readonly string[],
): Promise<EntryRow[]> {
  if (!seedRows.length) return []
  const seedIds = seedRows.map((r) => r.id)
  const seedShorts = seedRows.map((r) => r.shortId)
  const edges = await db
    .select({
      sourceEntryId: entryLinks.sourceEntryId,
      targetShortId: entryLinks.targetShortId,
    })
    .from(entryLinks)
    .where(
      or(inArray(entryLinks.sourceEntryId, seedIds), inArray(entryLinks.targetShortId, seedShorts)),
    )
    .limit(40)

  const excludeSet = new Set(excludeIds)
  const targetShorts = [...new Set(edges.map((e) => e.targetShortId))]
  const sourceIds = [...new Set(edges.map((e) => e.sourceEntryId))].filter(
    (id) => !excludeSet.has(id),
  )
  if (!targetShorts.length && !sourceIds.length) return []

  return db
    .select()
    .from(entries)
    .where(
      and(
        isNull(entries.deletedAt),
        stillValidSql(),
        eq(entries.kind, 'entry'),
        neighborRealmCompatibleSql(batchRealms),
        excludeIds.length ? notInArray(entries.id, [...excludeIds]) : undefined,
        or(
          targetShorts.length ? inArray(entries.shortId, targetShorts) : undefined,
          sourceIds.length ? inArray(entries.id, sourceIds) : undefined,
        ),
      ),
    )
    .orderBy(desc(entries.updatedAt))
    .limit(MAX_NEIGHBORS_PER_CALL)
}

interface RelevantNeighborsResult {
  neighbors: EntryRow[]
  expandableIds: Set<string>
}

async function findRelevantNeighbors(
  db: Db,
  seedRows: readonly EntryRow[],
  excludeIds: readonly string[],
  batchRealms: readonly string[],
): Promise<RelevantNeighborsResult> {
  if (!seedRows.length) return { neighbors: [], expandableIds: new Set() }
  const linked = await findLinkedNeighbors(db, seedRows, excludeIds, batchRealms)
  const expandableIds = new Set<string>(linked.map((r) => r.id))
  const seen = new Set<string>([...excludeIds, ...linked.map((r) => r.id)])
  const targetTotal = Math.min(MAX_NEIGHBORS_PER_CALL, seedRows.length * NEIGHBORS_PER_ITEM)
  let remaining = targetTotal - linked.length
  if (remaining <= 0) {
    return { neighbors: linked.slice(0, MAX_NEIGHBORS_PER_CALL), expandableIds }
  }

  // 优先叠加已有 pgvector 余弦近邻（cos >= 0.72），高相似（cos >= 0.80）排在普通双链之前优先占据 Top-2 正文展开槽
  const highSimVectorNeighbors: EntryRow[] = []
  const vectorNeighbors: EntryRow[] = []
  const formalSeedIds = seedRows.filter((r) => r.kind === 'entry').map((r) => r.id)
  if (formalSeedIds.length) {
    const seedArray = sql`array[${sql.join(
      formalSeedIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}]`
    const realmCond = neighborRealmCompatibleRawSql('eb', batchRealms)
    const vecRows = await db.execute<{ id: string; sim: number }>(sql`
      select b.entry_id::text as id,
             max(1 - (a.embedding <=> b.embedding))::float8 as sim
      from entry_embeddings a
      join entry_embeddings b on a.model = b.model and a.entry_id <> b.entry_id
      join entries eb on eb.id = b.entry_id
       and eb.deleted_at is null
       and eb.kind = 'entry'
       and (eb.valid_to is null or eb.valid_to > statement_timestamp())
       and ${realmCond}
      where a.entry_id = any(${seedArray})
        and (1 - (a.embedding <=> b.embedding)) >= 0.72
      group by b.entry_id
      order by max(1 - (a.embedding <=> b.embedding)) desc
      limit ${remaining + seen.size}
    `)
    const filteredVec = [...vecRows].filter((r) => !seen.has(r.id)).slice(0, remaining)
    const vecIds = filteredVec.map((r) => r.id)
    const simById = new Map(filteredVec.map((r) => [r.id, Number(r.sim)]))
    if (vecIds.length) {
      const fetched = await db.select().from(entries).where(inArray(entries.id, vecIds))
      const byId = new Map(fetched.map((r) => [r.id, r]))
      for (const id of vecIds) {
        const row = byId.get(id)
        if (!row) continue
        seen.add(row.id)
        if ((simById.get(id) ?? 0) >= HIGH_SIM_NEIGHBOR_THRESHOLD) {
          expandableIds.add(row.id)
          highSimVectorNeighbors.push(row)
        } else {
          vectorNeighbors.push(row)
        }
      }
      remaining =
        targetTotal - linked.length - highSimVectorNeighbors.length - vectorNeighbors.length
    }
  }
  const orderedBaseNeighbors = [...highSimVectorNeighbors, ...linked, ...vectorNeighbors]
  if (remaining <= 0) {
    return {
      neighbors: orderedBaseNeighbors.slice(0, MAX_NEIGHBORS_PER_CALL),
      expandableIds,
    }
  }

  const queryText = seedRows
    .map((r) => `${r.title} ${r.topics.join(' ')} ${r.projects.join(' ')}`)
    .join(' ')
    .slice(0, 1000)
  const [lex] = await db.execute<{ terms: string[] }>(
    sql`select tsvector_to_array(to_tsvector('kioku_zh', ${queryText})) as terms`,
  )
  const terms = searchTerms(lex?.terms ?? []).slice(0, 24)
  if (!terms.length) {
    return {
      neighbors: orderedBaseNeighbors.slice(0, MAX_NEIGHBORS_PER_CALL),
      expandableIds,
    }
  }

  const tsQuery = anyTermQuery(terms)
  const ftsRankExpr = sql`ts_rank_cd(${entries.fts}, ${tsQuery}::tsquery, 1)`
  const ftsNeighbors = await db
    .select()
    .from(entries)
    .where(
      and(
        isNull(entries.deletedAt),
        stillValidSql(),
        eq(entries.kind, 'entry'),
        neighborRealmCompatibleSql(batchRealms),
        seen.size ? notInArray(entries.id, [...seen]) : undefined,
        sql`${entries.fts} @@ ${tsQuery}::tsquery`,
        sql`${ftsRankExpr} >= ${STANDARD_FTS_MIN_RANK}`,
      ),
    )
    .orderBy(desc(ftsRankExpr), desc(entries.updatedAt))
    .limit(remaining)

  return {
    neighbors: [...orderedBaseNeighbors, ...ftsNeighbors].slice(0, MAX_NEIGHBORS_PER_CALL),
    expandableIds,
  }
}

export async function getDueScheduledDreamModes(db: Db, now = new Date()): Promise<DreamMode[]> {
  const state = await loadDreamState(db)
  const standard = state.schedules?.standard ?? {
    enabled: state.enabled,
    intervalHours: state.intervalHours,
    lastRunAt: state.lastRunAt,
  }
  const due: DreamMode[] = []
  if (isModeScheduleDue(standard, now)) due.push('standard')
  if (state.schedules?.crossMemory && isModeScheduleDue(state.schedules.crossMemory, now)) {
    due.push('cross_memory')
  }
  if (state.schedules?.tidy && isModeScheduleDue(state.schedules.tidy, now)) {
    due.push('tidy')
  }
  return due
}

export async function isDreamDue(db: Db, now = new Date()): Promise<boolean> {
  return (await getDueScheduledDreamModes(db, now)).length > 0
}

export interface DreamExecutionResult {
  mode: DreamMode
  outcome: DreamOutcome
  considered: number
  suggested: number
  error: string | null
  failedItems: DreamFailedItem[]
  retriedCount: number
  abortedReason: string | null
  fatalAbort?: boolean | undefined
}

export interface RunDreamOptions {
  runId: string
  jobId?: string | undefined
  trigger: DreamTrigger
  mode?: DreamMode | undefined
  scope?: DreamScope | undefined
  limit?: number | undefined
  all?: boolean | undefined
  pinnedFirst?: boolean | undefined
  targetShortIds?: string[] | undefined
  concurrency?: number | undefined
  retryBaseMs?: number | undefined
  cooldownFallbackMs?: number | undefined
  signal?: AbortSignal | undefined
  onProgress?: ((progress: DreamProgress) => void) | undefined
  locale?: Locale | undefined
}

export interface TidyCandidateRow {
  id: string
  shortId: string
  kind: EntryRow['kind']
  title: string
  summary: string | null
  content: string
  disclosure: string | null
  isPinned: boolean
  bootMode: EntryRow['bootMode']
  envs: string[]
  realms: string[]
  projects: string[]
  runtimes: string[]
  topics: string[]
  version: number
  verifiedAt: Date | null
  updatedAt: Date
}

// 当词条所有卫生问题均可由确定性规则修复、且概要/触发场景/标题/主题/正文结构已完备时，零模型生成待确认建议
export function tryBuildDeterministicTidyProposal(
  row: TidyCandidateRow,
  slugIndex: ReadonlyMap<string, TargetEntry>,
  locale: Locale = DEFAULT_LOCALE,
): ParsedDreamProposal | null {
  if (!row.summary?.trim()) return null
  if (row.bootMode !== 'full' && !row.disclosure?.trim()) return null

  const sweepRow: EntryRow = {
    ...row,
    searchTags: '',
    validTo: null,
    lastChangeSummary: null,
    dreamCheckedVersion: 0,
    deviceKey: null,
    projectSlug: null,
    deletedAt: null,
    createdAt: row.updatedAt,
    fts: null,
  }
  const plan = computeDeterministicFixes(sweepRow, slugIndex)
  if (!plan || plan.nextContent === row.content || plan.candidate.unresolvedRefs.length > 0) {
    return null
  }

  const remainingWarnings = lintEntryHygiene({
    title: row.title,
    content: plan.nextContent,
    summary: row.summary,
    isPinned: row.isPinned,
    bootMode: row.bootMode,
    topics: row.topics,
    isUpdate: false,
  }).filter((w) => !TIDY_IGNORED_HYGIENE_CODES.has(w.code))
  if (remainingWarnings.length > 0) return null

  const integrity = checkCaptureIntegrity(row.content, plan.nextContent)
  if (integrity.missingLinks.length > 0 || integrity.missingCreds.length > 0) return null

  const labels: string[] = []
  if (plan.candidate.fixes.includes('strip_duplicate_heading')) {
    labels.push(t(locale, 'agent.dream.detFixDupHeading'))
  }
  if (plan.candidate.fixes.includes('strip_legacy_glossary')) {
    labels.push(t(locale, 'agent.dream.detFixLegacyGlossary'))
  }
  if (plan.candidate.fixes.includes('rewrite_legacy_links')) {
    labels.push(
      t(locale, 'agent.dream.detFixLegacyLinks', { count: plan.candidate.rewrites.length }),
    )
  }
  const secretWarnings = scanDeterministicWarnings(plan.nextContent, locale)
  const detail =
    labels.join(t(locale, 'agent.dream.listSep')) || t(locale, 'agent.dream.detFixFallback')
  return {
    ...EMPTY_PROPOSAL_FIELDS,
    kind: 'tidy',
    entryIds: [row.id],
    proposedTitle: row.title,
    proposedContent: plan.nextContent,
    proposedChangeSummary: t(locale, 'agent.dream.detChangeSummary', { detail }),
    secretWarnings: secretWarnings.length ? secretWarnings : null,
    reason: t(locale, 'agent.dream.detReason', { detail }),
  }
}

function notInDreamCooldownSql(
  cooldown: Readonly<Record<string, DreamFailedCooldownEntry>>,
): SQL | undefined {
  const items = Object.entries(cooldown)
  if (!items.length) return undefined
  const idArray = sql`array[${sql.join(
    items.map(([id]) => sql`${id}`),
    sql`, `,
  )}]::text[]`
  const verArray = sql`array[${sql.join(
    items.map(([, item]) => sql`${item.version}`),
    sql`, `,
  )}]::int[]`
  return sql`not exists (
    select 1
    from unnest(${idArray}, ${verArray}) as cd(entry_id, ver)
    where cd.entry_id = ${entries.id}::text and cd.ver = ${entries.version}
  )`
}

function isCooldownEligibleError(err: unknown): boolean {
  if (!(err instanceof ModelClientError)) return true
  return (
    err.category !== 'auth' &&
    err.category !== 'not_found' &&
    err.category !== 'quota' &&
    err.category !== 'cancelled' &&
    err.category !== 'rate_limit' &&
    err.category !== 'server' &&
    err.category !== 'network' &&
    err.category !== 'stream_truncated'
  )
}

export function isTimeoutAbortSignal(signal: AbortSignal | undefined): boolean {
  return Boolean(
    signal?.aborted && signal.reason instanceof Error && signal.reason.name === 'TimeoutError',
  )
}

interface TidyCandidateSelection {
  activeIds: Set<string>
  candidates: TidyCandidateRow[]
  tidyChecked: Record<string, number>
}

// 规范整理不调整常驻层级；忽略 pinned_oversized 避免仅因篇幅偏长反复排队
const TIDY_IGNORED_HYGIENE_CODES = new Set(['pinned_oversized'])

const FREQUENT_TOPICS_MIN_COUNT = 2
const FREQUENT_TOPICS_LIMIT = 40

// 汇总库内出现 ≥ 2 次的高频主题标签（Top 40），供规范整理收敛主题时优先复用
export async function loadFrequentTopics(db: Db, limit = FREQUENT_TOPICS_LIMIT): Promise<string[]> {
  const rows = await db.execute<{ topic: string }>(sql`
    select norm.topic
    from entries
    cross join lateral unnest(${entries.topics}) as raw(t)
    cross join lateral (select btrim(lower(raw.t)) as topic) as norm
    where ${entries.deletedAt} is null
      and ${entries.kind} = 'entry'
      and ${stillValidSql()}
      and norm.topic <> ''
    group by norm.topic
    having count(distinct ${entries.id}) >= ${FREQUENT_TOPICS_MIN_COUNT}
    order by count(distinct ${entries.id}) desc, norm.topic asc
    limit ${limit}
  `)
  return [...rows].map((r) => r.topic).filter(Boolean)
}

function isTidyCandidate(
  row: {
    id: string
    title: string
    summary: string | null
    content: string
    isPinned: boolean
    bootMode: EntryRow['bootMode']
    topics: readonly string[]
    version: number
  },
  tidyChecked: Readonly<Record<string, number>>,
  seenFingerprints: ReadonlySet<string>,
  seenExtractKeys?: ReadonlySet<string>,
): boolean {
  if (row.content.length > TIDY_CONTENT_LIMIT) return false
  if (tidyChecked[row.id] === row.version) return false
  const fp = suggestionFingerprint('tidy', [row.id], [row.version])
  if (seenFingerprints.has(fp)) return false
  const warnings = lintEntryHygiene({
    title: row.title,
    content: row.content,
    summary: row.summary,
    isPinned: row.isPinned,
    bootMode: row.bootMode,
    topics: row.topics,
    isUpdate: false,
  }).filter((w) => !TIDY_IGNORED_HYGIENE_CODES.has(w.code))
  if (
    warnings.length > 0 ||
    (!row.summary?.trim() && (row.isPinned || row.content.length >= 400))
  ) {
    return true
  }
  if (seenExtractKeys?.has(row.id) || seenExtractKeys?.has(`${row.id}:${row.version}`)) return false
  return scanDeterministicWarnings(row.content).length > 0
}

// 统一计算待规范存量候选：SQL 侧过滤超长正文且剔除 fts 列，与待处理页计数共享判定口径
async function selectTidyCandidates(
  db: Db,
  pinnedFirst = true,
  targetShortIds: readonly string[] | null = null,
): Promise<TidyCandidateSelection> {
  const [activeEntries, { seenFingerprints, seenExtractKeys }, tidyChecked] = await Promise.all([
    db
      .select({
        id: entries.id,
        shortId: entries.shortId,
        kind: entries.kind,
        title: entries.title,
        summary: entries.summary,
        content: entries.content,
        disclosure: entries.disclosure,
        isPinned: entries.isPinned,
        bootMode: entries.bootMode,
        envs: entries.envs,
        realms: entries.realms,
        projects: entries.projects,
        runtimes: entries.runtimes,
        topics: entries.topics,
        version: entries.version,
        verifiedAt: entries.verifiedAt,
        updatedAt: entries.updatedAt,
      })
      .from(entries)
      .where(
        and(
          isNull(entries.deletedAt),
          stillValidSql(),
          eq(entries.kind, 'entry'),
          sql`char_length(${entries.content}) <= ${TIDY_CONTENT_LIMIT}`,
          targetShortIds?.length ? inArray(entries.shortId, [...targetShortIds]) : undefined,
        ),
      )
      .orderBy(
        ...(pinnedFirst ? [desc(entries.isPinned)] : []),
        desc(entries.updatedAt),
        asc(entries.shortId),
      ),
    loadTidyExclusionSets(db),
    loadTidyCheckedVersions(db),
  ])

  // 指定短 ID 重试时跳过静态正则门槛，仅避免重复生成同版本已有建议
  const candidates = targetShortIds?.length
    ? activeEntries.filter(
        (row) => !seenFingerprints.has(suggestionFingerprint('tidy', [row.id], [row.version])),
      )
    : activeEntries.filter((row) =>
        isTidyCandidate(row, tidyChecked, seenFingerprints, seenExtractKeys),
      )

  return {
    activeIds: new Set(activeEntries.map((r) => r.id)),
    candidates,
    tidyChecked,
  }
}

// 待处理页轮询专用轻量计数：仅取判定卫生提醒与指纹所需的最小字段集合
async function countTidyPending(db: Db): Promise<number> {
  const [rows, { seenFingerprints, seenExtractKeys }, tidyChecked] = await Promise.all([
    db
      .select({
        id: entries.id,
        title: entries.title,
        summary: entries.summary,
        content: entries.content,
        isPinned: entries.isPinned,
        bootMode: entries.bootMode,
        topics: entries.topics,
        version: entries.version,
      })
      .from(entries)
      .where(
        and(
          isNull(entries.deletedAt),
          stillValidSql(),
          eq(entries.kind, 'entry'),
          sql`char_length(${entries.content}) <= ${TIDY_CONTENT_LIMIT}`,
        ),
      ),
    loadTidyExclusionSets(db),
    loadTidyCheckedVersions(db),
  ])
  let count = 0
  for (const row of rows) {
    if (isTidyCandidate(row, tidyChecked, seenFingerprints, seenExtractKeys)) count++
  }
  return count
}

function formatRunFailures(
  total: number,
  failures: readonly { shortId: string; reason: string }[],
  partial: boolean,
  abortedReason: string | null,
  locale: Locale = DEFAULT_LOCALE,
): string {
  const abortPrefix = abortedReason ? `${abortedReason}${t(locale, 'agent.dream.semiSep')}` : ''
  if (!failures.length) {
    return (abortedReason ?? t(locale, 'agent.dream.runIncomplete')).slice(0, 400)
  }
  const preview = failures
    .slice(0, 3)
    .map((f) =>
      t(locale, 'agent.dream.runFailurePreviewItem', {
        shortId: f.shortId,
        reason: f.reason.slice(0, 60),
      }),
    )
    .join(t(locale, 'agent.dream.listSep'))
  const suffix =
    failures.length > 3 ? t(locale, 'agent.dream.runFailuresMore', { count: failures.length }) : ''
  if (partial) {
    return t(locale, 'agent.dream.runFailuresPartial', {
      prefix: abortPrefix,
      total,
      failed: failures.length,
      preview,
      suffix,
    }).slice(0, 400)
  }
  if (failures.length === 1) {
    return t(locale, 'agent.dream.runFailuresSingle', {
      prefix: abortPrefix,
      shortId: failures[0]!.shortId,
      reason: failures[0]!.reason,
    }).slice(0, 400)
  }
  return t(locale, 'agent.dream.runFailuresAll', {
    prefix: abortPrefix,
    failed: failures.length,
    preview,
    suffix,
  }).slice(0, 400)
}

function buildTidyRepairHint(
  evaluated: {
    reason: string
    missingLinks?: string[] | undefined
    missingCreds?: string[] | undefined
  },
  locale: Locale = DEFAULT_LOCALE,
): string {
  const missing = [...(evaluated.missingLinks ?? []), ...(evaluated.missingCreds ?? [])]
  if (missing.length) {
    return t(locale, 'agent.prompt.repairTidyMissingRefsFeedback', {
      refs: missing.join(t(locale, 'agent.dream.listSep')),
    })
  }
  return t(locale, 'agent.prompt.repairTidyInvalidFeedback', { reason: evaluated.reason })
}

// 统一后台整理：standard 扫描增量变动；tidy 并发规范单条结构；cross_memory 执行四阶段跨记忆查重、补双链与常驻巡检
export async function runDream(
  db: Db,
  masterKey: MasterKey | null,
  options: RunDreamOptions,
): Promise<DreamExecutionResult> {
  const locale = options.locale ?? (await safeLoadInstanceLocale(db))
  const runMode: DreamMode =
    options.mode === 'tidy' || options.mode === 'cross_memory' ? options.mode : 'standard'
  const targetShortIds = options.targetShortIds?.length
    ? [...new Set(options.targetShortIds.map(normalizeShortId))]
    : null
  const savedParams = normalizeDreamRunParams({
    scope: options.scope,
    limit: options.limit,
    all: options.all,
    pinnedFirst: options.pinnedFirst,
    targetShortIds: targetShortIds ?? undefined,
  })

  const finish = async (result: DreamExecutionResult): Promise<DreamExecutionResult> => {
    const summary: DreamRunSummary = {
      id: options.runId,
      trigger: options.trigger,
      mode: result.mode,
      outcome: result.outcome,
      considered: result.considered,
      suggested: result.suggested,
      error: result.error,
      ...(result.failedItems.length ? { failedItems: result.failedItems } : {}),
      ...(result.retriedCount > 0 ? { retriedCount: result.retriedCount } : {}),
      ...(result.abortedReason ? { abortedReason: result.abortedReason } : {}),
      ...(savedParams ? { params: savedParams } : {}),
      createdAt: new Date().toISOString(),
    }
    await recordDreamRun(db, summary)
    return result
  }

  let totalConsidered = 0
  let totalSuggested = 0
  let totalSucceeded = 0
  let retriedCount = 0
  const failedItems: DreamFailedItem[] = []
  const failedShortSet = new Set<string>()
  const effectiveCooldownFallbackMs =
    options.cooldownFallbackMs ??
    (options.retryBaseMs !== undefined
      ? Math.min(RATE_LIMIT_COOLDOWN_FALLBACK_MS, options.retryBaseMs * 5)
      : RATE_LIMIT_COOLDOWN_FALLBACK_MS)
  const guard = new BatchResilienceGuard(effectiveCooldownFallbackMs, locale)
  const resolveAbortedReason = (): string | null =>
    guard.abortedReason ??
    (isTimeoutAbortSignal(options.signal)
      ? t(locale, 'agent.dream.timeoutAbort')
      : options.signal?.aborted
        ? t(locale, 'agent.dream.taskAborted')
        : null)
  const finishEmpty = (mode: DreamMode, outcome: 'skipped' | 'ok', error: string | null = null) =>
    finish({
      mode,
      outcome,
      considered: totalConsidered,
      suggested: totalSuggested,
      error,
      failedItems: [],
      retriedCount,
      abortedReason: null,
    })
  const finishSignalAbort = (mode: DreamMode, succeeded: number) =>
    isTimeoutAbortSignal(options.signal)
      ? finish({
          mode,
          outcome: succeeded > 0 ? 'partial' : 'failed',
          considered: totalConsidered,
          suggested: totalSuggested,
          error: t(locale, 'agent.dream.dreamTimeoutAbort'),
          failedItems,
          retriedCount,
          abortedReason: t(locale, 'agent.dream.timeoutAbort'),
        })
      : finish({
          mode,
          outcome: 'cancelled',
          considered: totalConsidered,
          suggested: totalSuggested,
          error: null,
          failedItems,
          retriedCount,
          abortedReason: t(locale, 'agent.dream.manualCancel'),
        })

  try {
    const slots = await loadResolvedChatSlots(db, masterKey, undefined, locale)
    const conn = slots.organize
    if (!conn)
      return finishEmpty(runMode, 'skipped', t(locale, 'agent.dream.chatModelNotConfigured'))
    const repairConn = slots.fast ?? conn

    const dreamTriggerSource: 'scheduled' | 'console' =
      options.trigger === 'scheduled' ? 'scheduled' : 'console'
    const dreamJobId = options.jobId ?? options.runId

    if (runMode === 'cross_memory') {
      const funnel = await runCrossMemoryFunnel(db, conn, {
        fastConn: slots.fast,
        scope: options.scope,
        targetShortIds: targetShortIds ?? undefined,
        retryBaseMs: options.retryBaseMs,
        cooldownFallbackMs: options.cooldownFallbackMs,
        signal: options.signal,
        onProgress: options.onProgress,
        locale,
        callMeta: {
          purpose: 'dream_cross_memory',
          triggerSource: dreamTriggerSource,
          dreamRunId: options.runId,
          jobId: dreamJobId,
        },
      })
      return finish({
        mode: 'cross_memory',
        ...funnel.result,
      })
    }

    if (runMode === 'tidy') {
      const batchLimit = Math.min(
        Math.max(options.limit ?? DEFAULT_TIDY_BATCH_LIMIT, 1),
        MAX_TIDY_BATCH_LIMIT,
      )
      const pinnedFirst = options.pinnedFirst !== false
      const selection = await selectTidyCandidates(db, pinnedFirst, targetShortIds)
      const selected =
        options.all || targetShortIds
          ? selection.candidates
          : selection.candidates.slice(0, batchLimit)

      if (!selected.length) return finishEmpty('tidy', 'skipped')

      const newlyChecked = new Map<string, number>()
      const staleIds = new Set<string>()
      if (!targetShortIds) {
        for (const id of Object.keys(selection.tidyChecked)) {
          if (!selection.activeIds.has(id)) staleIds.add(id)
        }
      }
      const needsSlugIndex = selected.some((row) => {
        const legacy = extractLegacyRefs(row.content)
        return legacy.uris.length > 0 || legacy.slugLinks.length > 0
      })
      const [frequentTopics, slugIndex] = await Promise.all([
        loadFrequentTopics(db),
        needsSlugIndex
          ? db
              .select({
                id: entries.id,
                shortId: entries.shortId,
                title: entries.title,
                realms: entries.realms,
                topics: entries.topics,
                projects: entries.projects,
              })
              .from(entries)
              .where(and(eq(entries.kind, 'entry'), isNull(entries.deletedAt), stillValidSql()))
              .orderBy(asc(entries.shortId))
              .then(buildUniqueSlugIndex)
          : Promise.resolve(new Map<string, TargetEntry>()),
      ])
      let processed = 0
      let succeededCount = 0
      const failures: { shortId: string; reason: string }[] = []

      const emitProgress = () => {
        options.onProgress?.({
          mode: 'tidy',
          processed,
          total: selected.length,
          suggested: totalSuggested,
          failed: failures.length,
        })
      }
      emitProgress()

      const concurrency = Math.min(
        Math.max(options.concurrency ?? TIDY_CONCURRENCY, 1),
        selected.length,
      )
      let cursor = 0

      try {
        const worker = async (workerIndex: number) => {
          while (cursor < selected.length && !options.signal?.aborted && !guard.isAborted) {
            // 任一 worker 触发 429 或上游 5xx 过载后降并发为 1，由 0 号 worker 接管剩余队列
            if (workerIndex > 0 && guard.isThrottled) break
            try {
              await guard.waitIfCooling(options.signal)
            } catch {
              break
            }
            if (options.signal?.aborted || guard.isAborted) break
            if (workerIndex > 0 && guard.isThrottled) break
            if (cursor >= selected.length) break

            const row = selected[cursor++]!
            totalConsidered++
            try {
              const deterministicProp = tryBuildDeterministicTidyProposal(row, slugIndex, locale)
              if (deterministicProp) {
                const insertedId = await insertDreamProposal(
                  db,
                  deterministicProp,
                  new Map([[row.id, row]]),
                )
                if (insertedId) totalSuggested++
                // 仅生成待确认建议时不提前推进 tidy_checked_versions，待实际应用时再记录，避免非 tidy 更新顺延跳过脏词条
                succeededCount++
                totalSucceeded++
                continue
              }

              const promptItem = toPromptItem(row, TIDY_CONTENT_LIMIT)
              const tidyMessages = buildTidyMessages(promptItem, frequentTopics, locale)
              const tidyCallContext = {
                purpose: 'dream_tidy' as const,
                triggerSource: dreamTriggerSource,
                dreamRunId: options.runId,
                jobId: dreamJobId,
                entryIds: [row.id],
                entryShortIds: [row.shortId],
              }
              const res = await chatComplete(conn, tidyMessages, {
                temperature: 0.1,
                jsonMode: true,
                timeoutMs: TIDY_CHAT_TIMEOUT_MS,
                stream: true,
                taskKind: 'organize',
                maxRetries: DREAM_HTTP_MAX_RETRIES,
                ...(options.retryBaseMs !== undefined ? { retryBaseMs: options.retryBaseMs } : {}),
                ...(options.signal ? { signal: options.signal } : {}),
                callContext: tidyCallContext,
                locale,
                onRetry: ({ error }) => {
                  retriedCount++
                  if (error.category === 'rate_limit' || error.category === 'server') {
                    guard.recordRateLimit(error)
                  }
                },
              })
              guard.recordSuccess()

              let evaluated = evaluateTidyResponse(res.content, promptItem, locale)
              if (evaluated.status === 'invalid' && !options.signal?.aborted && !guard.isAborted) {
                await guard.waitIfCooling(options.signal)
                if (!options.signal?.aborted && !guard.isAborted) {
                  retriedCount++
                  const repairMessages = buildSemanticRepairMessages(
                    tidyMessages,
                    buildTidyRepairHint(evaluated, locale),
                    locale,
                  )
                  const repairedRes = await chatComplete(repairConn, repairMessages, {
                    temperature: 0,
                    jsonMode: true,
                    timeoutMs: TIDY_CHAT_TIMEOUT_MS,
                    stream: true,
                    taskKind: 'fast',
                    maxRetries: 0,
                    ...(options.signal ? { signal: options.signal } : {}),
                    callContext: { ...tidyCallContext, subStage: 'repair_json' },
                    locale,
                  })
                  guard.recordSuccess()
                  evaluated = evaluateTidyResponse(repairedRes.content, promptItem, locale)
                }
              }

              if (evaluated.status === 'not_needed' || evaluated.status === 'secrets_only') {
                const mergedSecrets = mergeSecretWarnings(
                  scanDeterministicWarnings(row.content, locale),
                  evaluated.status === 'secrets_only' ? evaluated.secretWarnings : [],
                  row.content,
                )
                if (mergedSecrets.length) {
                  const ext = buildExtractCredentialProposal(row, mergedSecrets, locale)
                  if (await insertDreamProposal(db, ext, new Map([[row.id, row]]))) totalSuggested++
                }
                newlyChecked.set(row.id, Math.max(newlyChecked.get(row.id) ?? 0, row.version))
                succeededCount++
                totalSucceeded++
              } else if (evaluated.status === 'invalid') {
                failures.push({ shortId: row.shortId, reason: evaluated.reason })
                appendFailedItem(failedItems, failedShortSet, {
                  shortId: row.shortId,
                  title: row.title,
                  kind: 'tidy',
                  reason: evaluated.reason,
                })
              } else {
                const rowMap = new Map([[row.id, row]])
                const prop = enrichProposalSecretWarnings(evaluated.proposal, rowMap, locale)
                const insertedId = await insertDreamProposal(db, prop, rowMap)
                if (insertedId) totalSuggested++
                succeededCount++
                totalSucceeded++
              }
            } catch (err) {
              if (options.signal?.aborted) {
                totalConsidered = Math.max(0, totalConsidered - 1)
                break
              }
              guard.recordFailure(err)
              const reason = err instanceof Error ? err.message : String(err)
              failures.push({ shortId: row.shortId, reason })
              appendFailedItem(failedItems, failedShortSet, {
                shortId: row.shortId,
                title: row.title,
                kind: 'tidy',
                reason,
              })
            } finally {
              if (!options.signal?.aborted) {
                processed++
                emitProgress()
              }
            }
          }
        }

        await Promise.all(Array.from({ length: concurrency }, (_, idx) => worker(idx)))
      } finally {
        if (newlyChecked.size > 0 || staleIds.size > 0) {
          await mergeTidyCheckedVersions(db, newlyChecked, staleIds)
        }
      }

      if (options.signal?.aborted && !guard.isAborted) {
        return finishSignalAbort('tidy', succeededCount)
      }

      const abortedReason = resolveAbortedReason()
      if (failures.length === 0 && !abortedReason) return finishEmpty('tidy', 'ok')

      const partial = succeededCount > 0
      const fatalAbort = guard.isQueueFatalAbort(succeededCount)
      return finish({
        mode: 'tidy',
        outcome: partial ? 'partial' : 'failed',
        considered: totalConsidered,
        suggested: totalSuggested,
        error: formatRunFailures(totalConsidered, failures, partial, abortedReason, locale),
        failedItems,
        retriedCount,
        abortedReason: abortedReason ?? guard.queueFatalReason(succeededCount),
        ...(fatalAbort ? { fatalAbort: true } : {}),
      })
    }

    const failedCooldown = await loadDreamFailedCooldown(db)
    const cooldownFilter = targetShortIds?.length
      ? undefined
      : notInDreamCooldownSql(failedCooldown)
    const baseStandardFilter = targetShortIds?.length
      ? and(
          isNull(entries.deletedAt),
          stillValidSql(),
          inArray(entries.shortId, [...targetShortIds]),
        )
      : and(
          isNull(entries.deletedAt),
          stillValidSql(),
          gt(entries.version, entries.dreamCheckedVersion),
          cooldownFilter,
        )

    const maxStandardCalls = targetShortIds?.length
      ? Math.min(20, Math.max(MAX_CALLS_PER_RUN, Math.ceil(targetShortIds.length / 5)))
      : MAX_CALLS_PER_RUN
    const subcallBudget: StandardSubcallBudget = {
      used: 0,
      max: targetShortIds?.length
        ? Math.max(MAX_STANDARD_SUBCALLS_PER_RUN, maxStandardCalls)
        : MAX_STANDARD_SUBCALLS_PER_RUN,
    }

    const [uncheckedMeta] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(entries)
      .where(baseStandardFilter)
    const plannedStandardTotal = Math.min(
      uncheckedMeta?.total ?? 0,
      maxStandardCalls * CHANGED_PER_CALL,
    )

    const attemptedIds = new Set<string>()
    const cooldownFailed: { id: string; version: number }[] = []
    const cooldownClearedIds = new Set<string>()
    let succeededBatches = 0
    let failedCount = 0
    const standardFailures: { shortId: string; reason: string }[] = []

    try {
      for (
        let call = 0;
        call < maxStandardCalls &&
        subcallBudget.used < subcallBudget.max &&
        !options.signal?.aborted &&
        !guard.isAborted;
        call++
      ) {
        try {
          await guard.waitIfCooling(options.signal)
        } catch {
          break
        }
        if (options.signal?.aborted || guard.isAborted || subcallBudget.used >= subcallBudget.max) {
          break
        }

        const unchecked = await db
          .select()
          .from(entries)
          .where(
            and(
              baseStandardFilter,
              attemptedIds.size ? notInArray(entries.id, [...attemptedIds]) : undefined,
            ),
          )
          .orderBy(asc(entries.updatedAt), asc(entries.id))
          .limit(CHANGED_PER_CALL)

        if (!unchecked.length) break

        const batch: EntryRow[] = []
        let usedChars = 0
        for (const row of unchecked) {
          // 同一批增量整理保持场域一致，避免互不相交场域混入同一提示词上下文
          if (batch.length > 0 && !sameRealms(row.realms, batch[0]!.realms)) continue
          const size =
            Math.min(row.content.length, ITEM_CONTENT_LIMIT) +
            row.title.length +
            (row.summary?.length ?? 0) +
            (row.disclosure?.length ?? 0) +
            120
          if (usedChars + size > STANDARD_CHANGED_CHAR_BUDGET && batch.length > 0) break
          batch.push(row)
          usedChars += size
        }
        for (const row of batch) attemptedIds.add(row.id)

        options.onProgress?.({
          mode: 'standard',
          processed: totalConsidered,
          total: Math.max(plannedStandardTotal, totalConsidered + batch.length),
          suggested: totalSuggested,
          failed: failedCount,
        })

        await executeStandardBatchWithSplit(
          batch,
          async (subBatch) => {
            const batchRealms = subBatch[0]!.realms
            const neighborResult = await findRelevantNeighbors(
              db,
              subBatch,
              subBatch.map((r) => r.id),
              batchRealms,
            )
            const neighbors = neighborResult.neighbors.filter(
              (n) =>
                canFlowRealmInto(n.realms, batchRealms) || canFlowRealmInto(batchRealms, n.realms),
            )
            const outboundByEntryId = await loadOutboundShortIdsMap(
              db,
              [...subBatch, ...neighbors].map((r) => r.id),
            )
            const packed = packStandardDreamPromptItems(subBatch, neighbors, {
              outboundByEntryId,
              expandableNeighborIds: neighborResult.expandableIds,
            })
            const catalog = new Map<string, DreamPromptItem>()
            const rowById = new Map<string, EntryRow>()
            for (const row of [...subBatch, ...neighbors]) rowById.set(row.id, row)
            for (const item of [...packed.promptChanged, ...packed.promptNeighbors]) {
              catalog.set(item.shortId, item)
            }
            const changedShortIds = new Set(packed.promptChanged.map((item) => item.shortId))

            const dreamMessages = buildStandardDreamMessages(
              packed.promptChanged,
              packed.promptNeighbors,
              locale,
            )

            const standardCallContext = {
              purpose: 'dream_standard' as const,
              triggerSource: dreamTriggerSource,
              dreamRunId: options.runId,
              jobId: dreamJobId,
              entryIds: subBatch.map((r) => r.id),
              entryShortIds: subBatch.map((r) => r.shortId),
            }

            const res = await chatComplete(conn, dreamMessages, {
              temperature: 0.2,
              jsonMode: true,
              timeoutMs: STANDARD_DREAM_TIMEOUT_MS,
              stream: true,
              taskKind: 'organize',
              maxRetries: DREAM_HTTP_MAX_RETRIES,
              ...(options.retryBaseMs !== undefined ? { retryBaseMs: options.retryBaseMs } : {}),
              ...(options.signal ? { signal: options.signal } : {}),
              callContext: standardCallContext,
              locale,
              onRetry: ({ error }) => {
                retriedCount++
                if (error.category === 'rate_limit' || error.category === 'server') {
                  guard.recordRateLimit(error)
                }
              },
            })
            guard.recordSuccess()

            let evaluated = evaluateDreamResponse(res.content, catalog, { changedShortIds, locale })
            if (
              evaluated.status === 'invalid' &&
              !options.signal?.aborted &&
              !guard.isAborted &&
              subcallBudget.used < subcallBudget.max
            ) {
              await guard.waitIfCooling(options.signal)
              if (
                !options.signal?.aborted &&
                !guard.isAborted &&
                subcallBudget.used < subcallBudget.max
              ) {
                retriedCount++
                subcallBudget.used++
                const repairMessages = buildSemanticRepairMessages(
                  dreamMessages,
                  t(locale, 'agent.prompt.repairSuggestionsFeedback', { reason: evaluated.reason }),
                  locale,
                )
                const repairedRes = await chatComplete(repairConn, repairMessages, {
                  temperature: 0,
                  jsonMode: true,
                  timeoutMs: STANDARD_DREAM_TIMEOUT_MS,
                  stream: true,
                  taskKind: 'fast',
                  maxRetries: 0,
                  ...(options.signal ? { signal: options.signal } : {}),
                  callContext: { ...standardCallContext, subStage: 'repair_json' },
                  locale,
                })
                guard.recordSuccess()
                evaluated = evaluateDreamResponse(repairedRes.content, catalog, {
                  changedShortIds,
                  locale,
                })
              }
            }

            // 解析仍失败时记入失败明细与冷却表且绝不推进 dreamCheckedVersion，防止坏词条常驻队首
            if (evaluated.status === 'invalid') {
              for (const row of subBatch) {
                cooldownFailed.push({ id: row.id, version: row.version })
                standardFailures.push({ shortId: row.shortId, reason: evaluated.reason })
                appendFailedItem(failedItems, failedShortSet, {
                  shortId: row.shortId,
                  title: row.title,
                  kind: 'standard',
                  reason: evaluated.reason,
                })
              }
              failedCount += subBatch.length
              totalConsidered += subBatch.length
            } else {
              const coveredSecretIds = new Set<string>()
              for (const prop of evaluated.proposals) {
                const enriched = enrichProposalSecretWarnings(prop, rowById, locale)
                if (await insertDreamProposal(db, enriched, rowById)) {
                  totalSuggested++
                  markSecretCoverage(enriched, coveredSecretIds)
                }
              }
              for (const ext of buildStandaloneExtractProposals(
                subBatch,
                coveredSecretIds,
                locale,
              )) {
                if (await insertDreamProposal(db, ext, rowById)) totalSuggested++
              }

              for (const row of subBatch) {
                await db
                  .update(entries)
                  .set({ dreamCheckedVersion: row.version })
                  .where(and(eq(entries.id, row.id), eq(entries.version, row.version)))
                if (Object.prototype.hasOwnProperty.call(failedCooldown, row.id)) {
                  cooldownClearedIds.add(row.id)
                }
              }
              succeededBatches++
              totalSucceeded += subBatch.length
              totalConsidered += subBatch.length
            }
          },
          {
            guard,
            subcallBudget,
            signal: options.signal,
            onSplit: () => {
              retriedCount++
            },
            onFailure: (subBatch, err) => {
              const reason = err instanceof Error ? err.message : String(err)
              const recordCooldown = isCooldownEligibleError(err)
              for (const row of subBatch) {
                if (recordCooldown) {
                  cooldownFailed.push({ id: row.id, version: row.version })
                }
                standardFailures.push({ shortId: row.shortId, reason })
                appendFailedItem(failedItems, failedShortSet, {
                  shortId: row.shortId,
                  title: row.title,
                  kind: 'standard',
                  reason,
                })
              }
              failedCount += subBatch.length
              totalConsidered += subBatch.length
            },
          },
        )

        options.onProgress?.({
          mode: 'standard',
          processed: totalConsidered,
          total: Math.max(plannedStandardTotal, totalConsidered),
          suggested: totalSuggested,
          failed: failedCount,
        })

        if (unchecked.length < CHANGED_PER_CALL && batch.length === unchecked.length) break
      }
    } finally {
      if (cooldownFailed.length > 0 || cooldownClearedIds.size > 0) {
        await updateDreamFailedCooldown(db, {
          failed: cooldownFailed,
          clearedIds: [...cooldownClearedIds],
        })
      }
    }

    if (options.signal?.aborted && !guard.isAborted) {
      return finishSignalAbort('standard', succeededBatches)
    }

    const abortedReason = resolveAbortedReason()
    if (totalConsidered === 0 && failedItems.length === 0 && !abortedReason) {
      return finishEmpty('standard', 'skipped')
    }

    if (failedItems.length === 0 && !abortedReason) return finishEmpty('standard', 'ok')

    const partial = succeededBatches > 0
    const fatalAbort = guard.isQueueFatalAbort(succeededBatches)
    return finish({
      mode: 'standard',
      outcome: partial ? 'partial' : 'failed',
      considered: totalConsidered,
      suggested: totalSuggested,
      error: formatRunFailures(totalConsidered, standardFailures, partial, abortedReason, locale),
      failedItems,
      retriedCount,
      abortedReason: abortedReason ?? guard.queueFatalReason(succeededBatches),
      ...(fatalAbort ? { fatalAbort: true } : {}),
    })
  } catch (err) {
    if (options.signal?.aborted && !guard.isAborted) {
      return finishSignalAbort(runMode, totalSucceeded)
    }
    guard.recordFailure(err)
    const message = err instanceof Error ? err.message : String(err)
    const abortedReason = resolveAbortedReason()
    const fatalAbort = guard.isQueueFatalAbort(totalSucceeded)
    return finish({
      mode: runMode,
      outcome: totalSucceeded > 0 ? 'partial' : 'failed',
      considered: totalConsidered,
      suggested: totalSuggested,
      error: message.slice(0, 400),
      failedItems,
      retriedCount,
      abortedReason: abortedReason ?? guard.queueFatalReason(totalSucceeded),
      ...(fatalAbort ? { fatalAbort: true } : {}),
    })
  }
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
  > & { secretWarnings?: DreamSecretWarning[] | null | undefined },
  entryById: ReadonlyMap<
    string,
    Pick<
      EntryRow,
      'id' | 'shortId' | 'title' | 'summary' | 'content' | 'bootMode' | 'version' | 'deletedAt'
    >
  >,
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
  } else if (suggestion.kind === 'extract_credential') {
    if (isExtractCredentialSatisfied(primary.content, suggestion.secretWarnings)) {
      return 'already_satisfied'
    }
  }

  const versionDrifted = suggestion.entryIds.some(
    (id, idx) => entryById.get(id)!.version !== suggestion.entryVersions[idx],
  )
  if (!versionDrifted) return 'fresh'

  if (
    suggestion.kind === 'link_entries' ||
    suggestion.kind === 'adjust_boot_mode' ||
    suggestion.kind === 'extract_credential'
  ) {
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
      const integrity = checkCaptureIntegrity(primary.content, patched.content)
      if (
        integrity.missingLinks.length === 0 &&
        integrity.missingCreds.length === 0 &&
        !integrity.severeShrink
      ) {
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

  const backlinkSourcesByTarget = new Map<string, Set<string>>()
  if (deletedShortSet.size) {
    const incoming = await db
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
    for (const row of incoming) {
      let set = backlinkSourcesByTarget.get(row.targetShortId)
      if (!set) {
        set = new Set()
        backlinkSourcesByTarget.set(row.targetShortId, set)
      }
      set.add(row.sourceEntryId)
    }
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

    return {
      id: r.id,
      kind: r.kind,
      entryIds: r.entryIds,
      entryVersions: r.entryVersions,
      keepId: r.keepId,
      entries: r.entryIds
        .map((id) => byId.get(id))
        .filter((x): x is DreamEntrySnapshot => x !== undefined),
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
      ...(r.secretWarnings?.length ? { secretWarnings: r.secretWarnings } : {}),
      ...(affectedBacklinkCount !== undefined ? { affectedBacklinkCount } : {}),
      syncState: computeSuggestionSyncState(r, rawById),
      reason: r.reason,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
    }
  })
}

export async function loadInbox(
  db: Db,
  running = false,
  progress: DreamProgress | null = null,
  embeddingBackfill?: EmbeddingBackfillState,
  runtime?: DreamRuntimeMeta,
): Promise<InboxResponse> {
  const [rows, dreamState, tidyPendingCount, catalog] = await Promise.all([
    db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.status, 'pending'))
      .orderBy(desc(dreamSuggestions.createdAt))
      .limit(INBOX_ITEMS_LIMIT),
    loadDreamState(db, running, progress, runtime),
    countTidyPending(db),
    loadModelCatalog(db),
  ])

  const items = await hydrateDreamSuggestions(db, rows)

  return {
    items,
    pendingCount: items.length,
    tidyPendingCount,
    dreamState,
    organizeModel: summarizeOrganizeModel(resolveCatalogSlot(catalog, 'organize')),
    ...(embeddingBackfill ? { embeddingBackfill } : {}),
  }
}
