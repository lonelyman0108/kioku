import {
  checkCaptureIntegrity,
  DEFAULT_LOCALE,
  findSecretMatches,
  lintEntryHygiene,
  localizeContractMessage,
  normalizeDreamRunParams,
  normalizeShortId,
  type DreamFailedItem,
  type DreamMode,
  type DreamOutcome,
  type DreamProgress,
  type DreamRunSummary,
  type DreamScope,
  type DreamTrigger,
  type EmbeddingBackfillState,
  type InboxResponse,
  type Locale,
} from '@kioku/contracts'
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm'

import { stillValidSql } from '../access/scope'
import type { MasterKey } from '../crypto/keyring'
import type { Db } from '../db/client'
import { dreamSuggestions, entries, entryLinks } from '../db/schema'
import { t } from '../i18n'
import { computeDeterministicFixes, type TargetEntry } from '../memory/hygieneSweep'
import { loadLiveShortIdsForContents } from '../memory/linkLiveness'
import { abortableSleep, chatComplete, ModelClientError } from '../models/client'
import {
  loadDreamFailedCooldown,
  loadModelCatalog,
  loadResolvedChatSlots,
  loadStoredDreamState,
  mergeTidyCheckedVersions,
  recordDreamRun,
  resolveCatalogSlot,
  updateDreamFailedCooldown,
  type DreamRuntimeMeta,
  type RecordDreamRunsOptions,
} from '../models/store'
import { clipChars } from '../recall/recall'
import { runCrossMemoryFunnel } from './crossMemory'
import {
  advanceDreamCheckedVersions,
  buildStandardDreamMessages,
  CHANGED_PER_CALL,
  executeStandardBatchWithSplit,
  fetchNextStandardBatch,
  hasRemainingStandardCandidates,
  isCooldownEligibleError,
  MAX_STANDARD_SUBCALLS_PER_RUN,
  notInDreamCooldownSql,
  packStandardDreamPromptItems,
  resolveStandardRunPlan,
  STANDARD_CHANGED_CHAR_BUDGET,
  STANDARD_EXPANDED_NEIGHBORS_MAX,
  STANDARD_MAX_SUGGESTIONS_PER_CALL,
  STANDARD_NEIGHBOR_CHAR_BUDGET,
  STANDARD_NEIGHBOR_CHARS_PER_ITEM,
  STANDARD_NEIGHBOR_MIN_BUDGET,
  STANDARD_TOTAL_CHAR_BUDGET,
  toPromptItem,
  type PackedStandardDreamItems,
  type StandardSubcallBudget,
} from './dreamBatch'
import { buildStandardCatchupOverlay, countStandardPending } from './dreamCatchup'
import { computeSuggestionSyncState, hydrateDreamSuggestions } from './dreamHydration'
import { findRelevantNeighbors } from './dreamNeighbors'
import {
  buildSemanticRepairMessages,
  buildTidyMessages,
  buildTidyRepairHint,
  canFlowRealmInto,
  evaluateDreamResponse,
  evaluateTidyResponse,
  parseSecretWarnings,
  type DreamPromptItem,
  type ParsedDreamProposal,
} from './dreamPrompt'
import { buildDreamStateView, summarizeOrganizeModel } from './dreamSchedule'
import { safeLoadInstanceLocale } from './prompt'
import {
  insertDreamProposal,
  suggestionFingerprint,
  type InsertDreamProposalOptions,
} from './reorganizeSuggestions'
import {
  countTidyPending,
  loadFrequentTopics,
  loadSlugIndexIfNeeded,
  selectTidyCandidates,
  TIDY_CONTENT_LIMIT,
  TIDY_IGNORED_HYGIENE_CODES,
  type TidyCandidateRow,
} from './tidyQueries'

export {
  buildStandardDreamMessages,
  CHANGED_PER_CALL,
  executeStandardBatchWithSplit,
  insertDreamProposal,
  loadFrequentTopics,
  MAX_STANDARD_SUBCALLS_PER_RUN,
  packStandardDreamPromptItems,
  STANDARD_CHANGED_CHAR_BUDGET,
  STANDARD_EXPANDED_NEIGHBORS_MAX,
  STANDARD_MAX_SUGGESTIONS_PER_CALL,
  STANDARD_NEIGHBOR_CHAR_BUDGET,
  STANDARD_NEIGHBOR_CHARS_PER_ITEM,
  STANDARD_NEIGHBOR_MIN_BUDGET,
  STANDARD_TOTAL_CHAR_BUDGET,
  suggestionFingerprint,
  toPromptItem,
  type InsertDreamProposalOptions,
  type PackedStandardDreamItems,
  type StandardSubcallBudget,
  type TidyCandidateRow,
}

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
  isCatchup?: boolean | undefined
  scope?: DreamScope | undefined
  limit?: number | undefined
  all?: boolean | undefined
  pinnedFirst?: boolean | undefined
  targetShortIds?: string[] | undefined
  forceRegenerate?: boolean | undefined
  concurrency?: number | undefined
  retryBaseMs?: number | undefined
  cooldownFallbackMs?: number | undefined
  softWallMs?: number | undefined
  signal?: AbortSignal | undefined
  onProgress?: ((progress: DreamProgress) => void) | undefined
  locale?: Locale | undefined
}

// 当记忆所有结构问题均可由确定性规则修复、且概要/触发场景/标题/主题/正文结构已完备时，零模型生成待确认建议
export function tryBuildDeterministicTidyProposal(
  row: TidyCandidateRow,
  slugIndex: ReadonlyMap<string, TargetEntry>,
  locale: Locale = DEFAULT_LOCALE,
  liveShortIds?: ReadonlySet<string>,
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
    sessionId: null,
    episodeTurnHashes: null,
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

  const integrity = checkCaptureIntegrity(
    row.content,
    plan.nextContent,
    liveShortIds ? { liveShortIds } : undefined,
  )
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
  const secretMatches = findSecretMatches(plan.nextContent)
  const secretWarnings = secretMatches.length
    ? parseSecretWarnings(
        secretMatches.map((m) => ({
          label: t(locale, 'agent.dream.detSuspectedSecret', {
            label: localizeContractMessage(m.label, locale),
          }),
          snippet: m.match,
        })),
        locale,
      )
    : []
  const detail =
    labels.join(t(locale, 'agent.dream.listSep')) || t(locale, 'agent.dream.detFixFallback')
  return {
    kind: 'tidy',
    entryIds: [row.id],
    keepId: null,
    proposedTitle: row.title,
    proposedSummary: null,
    proposedContent: plan.nextContent,
    proposedDisclosure: null,
    proposedChangeSummary: t(locale, 'agent.dream.detChangeSummary', { detail }),
    archivedNotes: null,
    proposedTopics: null,
    proposedEnvs: null,
    proposedRealms: null,
    proposedProjects: null,
    proposedRuntimes: null,
    proposedLinks: null,
    proposedBootMode: null,
    secretWarnings: secretWarnings.length ? secretWarnings : null,
    reason: t(locale, 'agent.dream.detReason', { detail }),
  }
}

export function isTimeoutAbortSignal(signal: AbortSignal | undefined): boolean {
  return Boolean(
    signal?.aborted && signal.reason instanceof Error && signal.reason.name === 'TimeoutError',
  )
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

// 统一后台整理：standard 扫描增量变动；tidy 并发规范单条结构；cross_memory 执行四阶段跨记忆查重、重复偏好拾遗、摘要与事实对账、补双链与常驻巡检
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
  const forceRegenerate = options.trigger === 'manual' && options.forceRegenerate === true
  const savedParams = normalizeDreamRunParams({
    scope: options.scope,
    limit: options.limit,
    all: options.all,
    pinnedFirst: options.pinnedFirst,
    targetShortIds: targetShortIds ?? undefined,
    forceRegenerate: forceRegenerate || undefined,
  })

  const finish = async (
    result: DreamExecutionResult,
    recordOpts?: { softWallReached?: boolean | undefined; succeededCount?: number | undefined },
  ): Promise<DreamExecutionResult> => {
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
    const runRecordOptions: RecordDreamRunsOptions = {
      ...(options.isCatchup ? { isCatchup: true } : {}),
      ...(result.fatalAbort ? { fatalAbort: true } : {}),
      ...(recordOpts?.softWallReached ? { softWallReached: true } : {}),
      ...(recordOpts?.succeededCount !== undefined
        ? { succeededCount: recordOpts.succeededCount }
        : {}),
    }
    if (Object.keys(runRecordOptions).length > 0) {
      await recordDreamRun(db, summary, runRecordOptions)
    } else {
      await recordDreamRun(db, summary)
    }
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
        forceRegenerate: Boolean(targetShortIds?.length && forceRegenerate),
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
      const forceTidy = Boolean(targetShortIds?.length && forceRegenerate)
      const pinnedFirst = options.pinnedFirst !== false
      const selection = await selectTidyCandidates(db, pinnedFirst, targetShortIds, forceTidy)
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
      const [frequentTopics, slugIndex] = await Promise.all([
        loadFrequentTopics(db),
        loadSlugIndexIfNeeded(db, selected),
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
              const rowLiveShortIds = await loadLiveShortIdsForContents(db, [row.content])
              const deterministicProp = tryBuildDeterministicTidyProposal(
                row,
                slugIndex,
                locale,
                rowLiveShortIds,
              )
              if (deterministicProp) {
                const insertedId = await insertDreamProposal(
                  db,
                  deterministicProp,
                  new Map([[row.id, row]]),
                  { forceRegenerate: forceTidy },
                )
                if (insertedId) totalSuggested++
                // 仅生成待确认建议时不提前推进 tidy_checked_versions，待实际应用时再记录，避免非 tidy 更新顺延跳过待规范记忆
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

              const tidyLiveShortIds =
                rowLiveShortIds ?? (await loadLiveShortIdsForContents(db, [promptItem.content]))
              let evaluated = evaluateTidyResponse(res.content, promptItem, locale, {
                liveShortIds: tidyLiveShortIds,
              })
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
                  evaluated = evaluateTidyResponse(repairedRes.content, promptItem, locale, {
                    liveShortIds: tidyLiveShortIds,
                  })
                }
              }

              if (evaluated.status === 'not_needed') {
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
                const prop = evaluated.proposal
                const insertedId = await insertDreamProposal(db, prop, new Map([[row.id, row]]), {
                  forceRegenerate: forceTidy,
                })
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
    const cooldownFilter =
      targetShortIds?.length || forceRegenerate ? undefined : notInDreamCooldownSql(failedCooldown)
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

    const [uncheckedMeta] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(entries)
      .where(baseStandardFilter)
    const plan = resolveStandardRunPlan(
      {
        targetShortIds,
        limit: options.limit,
        all: options.all,
        softWallMs: options.softWallMs,
      },
      uncheckedMeta?.total ?? 0,
    )
    const subcallBudget: StandardSubcallBudget = {
      used: 0,
      max: plan.maxSubcalls,
    }
    const plannedStandardTotal = plan.plannedTotal

    const attemptedIds = new Set<string>()
    const cooldownFailed: { id: string; version: number }[] = []
    const cooldownClearedIds = new Set<string>()
    let succeededBatches = 0
    let failedCount = 0
    let softWallReached = false
    const standardStartedAt = Date.now()
    const standardFailures: { shortId: string; reason: string }[] = []

    try {
      for (
        let call = 0;
        call < plan.maxCalls &&
        subcallBudget.used < subcallBudget.max &&
        !options.signal?.aborted &&
        !guard.isAborted;
        call++
      ) {
        if (plan.itemLimit !== undefined && totalConsidered >= plan.itemLimit) break
        if (
          plan.softWallMs !== undefined &&
          call > 0 &&
          Date.now() - standardStartedAt >= plan.softWallMs
        ) {
          if (await hasRemainingStandardCandidates(db, baseStandardFilter, attemptedIds)) {
            softWallReached = true
          }
          break
        }
        try {
          await guard.waitIfCooling(options.signal)
        } catch {
          break
        }
        if (options.signal?.aborted || guard.isAborted || subcallBudget.used >= subcallBudget.max) {
          break
        }

        const remainingLimit =
          plan.itemLimit !== undefined ? plan.itemLimit - totalConsidered : undefined
        const batch = await fetchNextStandardBatch(
          db,
          baseStandardFilter,
          attemptedIds,
          remainingLimit,
        )
        if (!batch.length) break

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

            const standardLiveShortIds = await loadLiveShortIdsForContents(
              db,
              [...catalog.values()].map((item) => item.content),
            )
            let evaluated = evaluateDreamResponse(res.content, catalog, {
              changedShortIds,
              liveShortIds: standardLiveShortIds,
              locale,
            })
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
                  liveShortIds: standardLiveShortIds,
                  locale,
                })
              }
            }

            // 解析仍失败时记入失败明细与冷却表且绝不推进 dreamCheckedVersion，防止异常记忆常驻队首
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
              for (const prop of evaluated.proposals) {
                const insertedId = await insertDreamProposal(db, prop, rowById, { forceRegenerate })
                if (insertedId) totalSuggested++
              }

              await advanceDreamCheckedVersions(db, subBatch)
              for (const row of subBatch) {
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

    if (softWallReached) {
      const softWallReason = t(locale, 'agent.dream.softWallPaused')
      const softWallError = standardFailures.length
        ? formatRunFailures(totalConsidered, standardFailures, true, softWallReason, locale)
        : null
      return finish(
        {
          mode: 'standard',
          outcome: 'partial',
          considered: totalConsidered,
          suggested: totalSuggested,
          error: softWallError,
          failedItems,
          retriedCount,
          abortedReason: softWallReason,
        },
        { softWallReached: true, succeededCount: totalSucceeded },
      )
    }

    const abortedReason = resolveAbortedReason()
    if (totalConsidered === 0 && failedItems.length === 0 && !abortedReason) {
      return finishEmpty('standard', 'skipped')
    }

    if (failedItems.length === 0 && !abortedReason) return finishEmpty('standard', 'ok')

    const partial = succeededBatches > 0
    const fatalAbort = guard.isQueueFatalAbort(succeededBatches)
    return finish(
      {
        mode: 'standard',
        outcome: partial ? 'partial' : 'failed',
        considered: totalConsidered,
        suggested: totalSuggested,
        error: formatRunFailures(totalConsidered, standardFailures, partial, abortedReason, locale),
        failedItems,
        retriedCount,
        abortedReason: abortedReason ?? guard.queueFatalReason(succeededBatches),
        ...(fatalAbort ? { fatalAbort: true } : {}),
      },
      partial ? { succeededCount: totalSucceeded } : undefined,
    )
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

export { computeSuggestionSyncState, hydrateDreamSuggestions }

export async function loadInbox(
  db: Db,
  running = false,
  progress: DreamProgress | null = null,
  embeddingBackfill?: EmbeddingBackfillState,
  runtime?: DreamRuntimeMeta,
): Promise<InboxResponse> {
  const [rows, storedDream, tidyPendingCount, standardPending, catalog] = await Promise.all([
    db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.status, 'pending'))
      .orderBy(desc(dreamSuggestions.createdAt))
      .limit(INBOX_ITEMS_LIMIT),
    loadStoredDreamState(db),
    countTidyPending(db),
    countStandardPending(db),
    loadModelCatalog(db),
  ])

  const organizeSlot = resolveCatalogSlot(catalog, 'organize')
  const dreamState = buildDreamStateView(storedDream.stored, storedDream.now, {
    running,
    progress,
    runtime,
    standardCatchup: buildStandardCatchupOverlay(
      storedDream.stored,
      standardPending,
      storedDream.now,
      Boolean(organizeSlot?.enabled),
    ),
  })

  const items = await hydrateDreamSuggestions(db, rows)

  return {
    items,
    pendingCount: items.length,
    tidyPendingCount,
    standardPending,
    dreamState,
    organizeModel: summarizeOrganizeModel(organizeSlot),
    ...(embeddingBackfill ? { embeddingBackfill } : {}),
  }
}
