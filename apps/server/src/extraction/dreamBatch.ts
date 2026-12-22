import {
  DEFAULT_LOCALE,
  extractMarkdownOutline,
  normalizeShortId,
  normalizeSlugList,
  type Locale,
} from '@kioku/contracts'
import { and, asc, ne, notInArray, sql, type SQL } from 'drizzle-orm'

import { textArraySql } from '../access/scope'
import { withTx, type Db } from '../db/client'
import { entries } from '../db/schema'
import { t } from '../i18n'
import { uuidArraySql } from '../memory/suggestionLocking'
import { ModelClientError, type ChatMessage } from '../models/client'
import type { DreamFailedCooldownEntry } from '../models/store'
import { clipChars } from '../recall/recall'
import { inlineText } from '../recall/text'
import {
  buildDreamMessages,
  canFlowRealmInto,
  sameRealms,
  type DreamPromptItem,
  type ParsedDreamProposal,
} from './dreamPrompt'
import {
  insertDreamProposalInLockedTx,
  mergeSecretWarnings,
  mergeSuggestionReasons,
  prelockProposalSuggestionsInTx,
  suggestionFingerprint,
} from './reorganizeSuggestions'
import { countDistinctHabitSessions } from './rollingEpisode'
import { habitSetDiscriminator } from './suggestionDedup'

export const DEFAULT_STANDARD_MAX_CALLS = 6
export const MAX_STANDARD_SUBCALLS_PER_RUN = 12
export const STANDARD_DRAIN_MAX_CALLS = 30
export const STANDARD_DRAIN_MAX_SUBCALLS = 50
export const STANDARD_DRAIN_SOFT_WALL_MS = 45 * 60_000
export const STANDARD_LIMIT_MAX = 500
export const CHANGED_PER_CALL = 8
export const MAX_BATCH_WEIGHT = 16
export const ENTRY_BATCH_WEIGHT = 2
export const EPISODE_BATCH_WEIGHT = 1
export const STANDARD_BATCH_CANDIDATE_FETCH_LIMIT = 24
export const STANDARD_CHANGED_CHAR_BUDGET = 12_000
export const STANDARD_NEIGHBOR_CHAR_BUDGET = 8_000
export const STANDARD_NEIGHBOR_CHARS_PER_ITEM = 1_600
export const STANDARD_NEIGHBOR_MIN_BUDGET = 2_400
export const STANDARD_EXPANDED_NEIGHBORS_MAX = 2
export const STANDARD_TOTAL_CHAR_BUDGET = 20_000
export const ITEM_CONTENT_LIMIT = 1_500
const COMPACT_NEIGHBOR_EXCERPT_LIMIT = 300
export const STANDARD_MAX_SUGGESTIONS_PER_CALL = 5
export const STANDARD_MAX_SUGGESTIONS_CAP = 8
const ZERO_OUTPUT_SPLIT_MIN_BATCH = 5

type EntryRow = typeof entries.$inferSelect

export type PromptSourceRow = Pick<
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
}

export function entryBatchWeight(row: Pick<EntryRow, 'kind'>): number {
  return row.kind === 'episode' ? EPISODE_BATCH_WEIGHT : ENTRY_BATCH_WEIGHT
}

export function estimateStandardRowChars(
  row: Pick<EntryRow, 'title' | 'summary' | 'content' | 'disclosure'>,
): number {
  return (
    Math.min(row.content.length, ITEM_CONTENT_LIMIT) +
    row.title.length +
    (row.summary?.length ?? 0) +
    (row.disclosure?.length ?? 0) +
    120
  )
}

export function computeStandardSuggestionLimit(changedCount: number): number {
  return Math.min(
    STANDARD_MAX_SUGGESTIONS_CAP,
    Math.max(STANDARD_MAX_SUGGESTIONS_PER_CALL, Math.ceil(changedCount / 2)),
  )
}

export function toPromptItem(
  row: PromptSourceRow,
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

const STATIC_OUTPUT_BUDGET_LINE_RE = /\n- (?:输出篇幅要求|輸出篇幅要求|Output budget)[：:][^\n]*/

export function buildStandardDreamMessages(
  promptChanged: readonly DreamPromptItem[],
  promptNeighbors: readonly DreamPromptItem[],
  locale: Locale = DEFAULT_LOCALE,
): ChatMessage[] {
  const base = buildDreamMessages(promptChanged, promptNeighbors, locale)
  const maxSuggestions = computeStandardSuggestionLimit(promptChanged.length)
  const hint = t(locale, 'agent.prompt.standardOutputLimitHint', { max: maxSuggestions })
  if (base[0]?.role === 'system') {
    const sys = base[0].content
    const hasStaticLimit = STATIC_OUTPUT_BUDGET_LINE_RE.test(sys)
    if (maxSuggestions === STANDARD_MAX_SUGGESTIONS_PER_CALL && hasStaticLimit) {
      return base
    }
    const cleaned = hasStaticLimit ? sys.replace(STATIC_OUTPUT_BUDGET_LINE_RE, '') : sys
    return [{ role: 'system', content: `${cleaned}\n\n${hint}` }, ...base.slice(1)]
  }
  return [{ role: 'system', content: hint }, ...base]
}

export interface StandardSubcallBudget {
  used: number
  readonly max: number
}

export interface StandardBatchGuardLike {
  readonly isAborted: boolean
  waitIfCooling(signal?: AbortSignal): Promise<void>
  recordFailure(err: unknown): void
  recordSuccess?: (() => void) | undefined
}

export function isSplittableBatchError(
  err: unknown,
  subBatchLength = 2,
  allowZeroOutputSplit = true,
): boolean {
  if (!(err instanceof ModelClientError)) return false
  if (err.category === 'context_length') return subBatchLength > 1
  if (err.category === 'length_limit') {
    if ((err.outputChars ?? 1) > 0) return subBatchLength > 1
    return allowZeroOutputSplit && subBatchLength >= ZERO_OUTPUT_SPLIT_MIN_BATCH
  }
  return false
}

// 批量调用命中上下文超限或有正文输出的长度截断时二分递归重试；大思考批（> 4 条）0 字输出允许降半拆批一次，小批与单条不拆，受单轮总调用上限约束
export async function executeStandardBatchWithSplit<T>(
  batch: readonly T[],
  runSubBatch: (subBatch: readonly T[]) => Promise<void>,
  options: {
    guard: StandardBatchGuardLike
    subcallBudget?: StandardSubcallBudget | undefined
    signal?: AbortSignal | undefined
    onSplit?: ((left: readonly T[], right: readonly T[], err: ModelClientError) => void) | undefined
    onFailure: (subBatch: readonly T[], err: unknown) => void
  },
): Promise<void> {
  const hasBudget = () =>
    !options.subcallBudget || options.subcallBudget.used < options.subcallBudget.max

  const runNode = async (subBatch: readonly T[], allowZeroOutputSplit: boolean): Promise<void> => {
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
      if (isSplittableBatchError(err, subBatch.length, allowZeroOutputSplit) && hasBudget()) {
        const isZeroOutputLengthLimit =
          err instanceof ModelClientError &&
          err.category === 'length_limit' &&
          (err.outputChars ?? 1) === 0
        const nextAllowZeroOutput = isZeroOutputLengthLimit ? false : allowZeroOutputSplit
        const mid = Math.ceil(subBatch.length / 2)
        const left = subBatch.slice(0, mid)
        const right = subBatch.slice(mid)
        options.onSplit?.(left, right, err as ModelClientError)
        await runNode(left, nextAllowZeroOutput)
        if (options.signal?.aborted || options.guard.isAborted || !hasBudget()) return
        await runNode(right, nextAllowZeroOutput)
        return
      }
      options.guard.recordFailure(err)
      options.onFailure(subBatch, err)
    }
  }

  await runNode(batch, true)
}

export interface StandardRunPlan {
  maxCalls: number
  maxSubcalls: number
  itemLimit: number | undefined
  softWallMs: number | undefined
  plannedTotal: number
}

export function resolveStandardRunPlan(
  options: {
    targetShortIds?: readonly string[] | null | undefined
    limit?: number | undefined
    all?: boolean | undefined
    softWallMs?: number | undefined
  },
  totalUnchecked: number,
): StandardRunPlan {
  if (options.targetShortIds?.length) {
    const maxCalls = Math.min(
      STANDARD_DRAIN_MAX_CALLS,
      Math.max(DEFAULT_STANDARD_MAX_CALLS, Math.ceil(options.targetShortIds.length / 4)),
    )
    const maxSubcalls = Math.min(
      STANDARD_DRAIN_MAX_SUBCALLS,
      Math.max(MAX_STANDARD_SUBCALLS_PER_RUN, maxCalls * 2),
    )
    return {
      maxCalls,
      maxSubcalls,
      itemLimit: undefined,
      softWallMs: undefined,
      plannedTotal: totalUnchecked,
    }
  }
  if (options.all) {
    return {
      maxCalls: STANDARD_DRAIN_MAX_CALLS,
      maxSubcalls: STANDARD_DRAIN_MAX_SUBCALLS,
      itemLimit: undefined,
      softWallMs: options.softWallMs ?? STANDARD_DRAIN_SOFT_WALL_MS,
      plannedTotal: totalUnchecked,
    }
  }
  if (options.limit !== undefined) {
    const itemLimit = Math.min(STANDARD_LIMIT_MAX, Math.max(1, Math.floor(options.limit)))
    const maxCalls = Math.min(STANDARD_DRAIN_MAX_CALLS, Math.ceil(itemLimit / 4) + 2)
    const maxSubcalls = Math.min(
      STANDARD_DRAIN_MAX_SUBCALLS,
      Math.max(MAX_STANDARD_SUBCALLS_PER_RUN, maxCalls * 2),
    )
    return {
      maxCalls,
      maxSubcalls,
      itemLimit,
      softWallMs: undefined,
      plannedTotal: Math.min(totalUnchecked, itemLimit),
    }
  }
  return {
    maxCalls: DEFAULT_STANDARD_MAX_CALLS,
    maxSubcalls: MAX_STANDARD_SUBCALLS_PER_RUN,
    itemLimit: undefined,
    softWallMs: undefined,
    plannedTotal: Math.min(totalUnchecked, DEFAULT_STANDARD_MAX_CALLS * MAX_BATCH_WEIGHT),
  }
}

export function exactRealmsSql(realms: readonly string[]): SQL {
  const normalized = normalizeSlugList(realms)
  if (!normalized.length) {
    return sql`cardinality(${entries.realms}) = 0`
  }
  const arr = textArraySql(normalized)
  return sql`(${entries.realms} <@ ${arr} and ${arr} <@ ${entries.realms})`
}

// 在同一场域内按权重槽（entry=2, episode=1, 上限 16）、字符预算（12,000）与剩余配额装满单批
export function packWeightedSameRealmBatch<
  T extends Pick<
    EntryRow,
    'id' | 'kind' | 'title' | 'summary' | 'content' | 'disclosure' | 'realms'
  >,
>(head: T, restCandidates: readonly T[], remainingLimit?: number): T[] {
  const batch: T[] = [head]
  if (remainingLimit !== undefined && remainingLimit <= 1) return batch

  let usedWeight = entryBatchWeight(head)
  let usedChars = estimateStandardRowChars(head)

  for (const row of restCandidates) {
    if (row.id === head.id) continue
    if (remainingLimit !== undefined && batch.length >= remainingLimit) break
    if (usedWeight >= MAX_BATCH_WEIGHT) break
    if (!sameRealms(row.realms, head.realms)) continue
    const weight = entryBatchWeight(row)
    if (usedWeight + weight > MAX_BATCH_WEIGHT) continue
    const size = estimateStandardRowChars(row)
    if (usedChars + size > STANDARD_CHANGED_CHAR_BUDGET) break
    batch.push(row)
    usedWeight += weight
    usedChars += size
  }
  return batch
}

// 两步 SQL 同场域装批：首步取最老项起批并立即记入 attemptedIds 防历史非规范场域自旋，次步按同场域精确拉满
export async function fetchNextStandardBatch(
  db: Db,
  baseStandardFilter: SQL | undefined,
  attemptedIds: Set<string>,
  remainingLimit?: number,
): Promise<EntryRow[]> {
  if (remainingLimit !== undefined && remainingLimit <= 0) return []

  const headRows = await db
    .select()
    .from(entries)
    .where(
      and(
        baseStandardFilter,
        attemptedIds.size ? notInArray(entries.id, [...attemptedIds]) : undefined,
      ),
    )
    .orderBy(asc(entries.updatedAt), asc(entries.id))
    .limit(1)

  const head = headRows[0]
  if (!head) return []

  attemptedIds.add(head.id)
  if (
    (remainingLimit !== undefined && remainingLimit <= 1) ||
    entryBatchWeight(head) >= MAX_BATCH_WEIGHT ||
    estimateStandardRowChars(head) >= STANDARD_CHANGED_CHAR_BUDGET
  ) {
    return [head]
  }

  const restCandidates = await db
    .select()
    .from(entries)
    .where(
      and(
        baseStandardFilter,
        ne(entries.id, head.id),
        attemptedIds.size ? notInArray(entries.id, [...attemptedIds]) : undefined,
        exactRealmsSql(head.realms),
      ),
    )
    .orderBy(asc(entries.updatedAt), asc(entries.id))
    .limit(STANDARD_BATCH_CANDIDATE_FETCH_LIMIT)

  const batch = packWeightedSameRealmBatch(head, restCandidates, remainingLimit)
  for (const row of batch) attemptedIds.add(row.id)
  return batch
}

export async function hasRemainingStandardCandidates(
  db: Db,
  baseStandardFilter: SQL | undefined,
  attemptedIds: ReadonlySet<string>,
): Promise<boolean> {
  const rows = await db
    .select({ id: entries.id })
    .from(entries)
    .where(
      and(
        baseStandardFilter,
        attemptedIds.size ? notInArray(entries.id, [...attemptedIds]) : undefined,
      ),
    )
    .limit(1)
  return rows.length > 0
}

// 单条 SQL 批量推进已整理版本水位，仅在当前版本未发生并发变更时生效
export async function advanceDreamCheckedVersions(
  db: Db,
  rows: readonly Pick<EntryRow, 'id' | 'version'>[],
): Promise<void> {
  if (!rows.length) return
  const idArray = sql`array[${sql.join(
    rows.map((r) => sql`${r.id}::uuid`),
    sql`, `,
  )}]`
  const verArray = sql`array[${sql.join(
    rows.map((r) => sql`${r.version}::int`),
    sql`, `,
  )}]`
  await db.execute(sql`
    update ${entries}
    set dream_checked_version = v.ver
    from unnest(${idArray}, ${verArray}) as v(id, ver)
    where ${entries.id} = v.id
      and ${entries.version} = v.ver
  `)
}

const SOURCE_DISC_SHORT_ID_RE = /^(?:from|reconcile):(m-[2-9a-hjkmnp-tv-z]{6,8})(?::v\d+)?$/

// 追踪单次整理运行内已强制刷新过的补链目标与已计入统计的建议 ID，避免跨子任务覆盖补链或重复计数
export class DreamRunProposalTracker {
  readonly forceRefreshedLinkTargets = new Set<string>()
  readonly countedSuggestionIds = new Set<string>()

  recordInserted(ids: readonly string[]): string[] {
    const fresh: string[] = []
    for (const id of ids) {
      if (this.countedSuggestionIds.has(id)) continue
      this.countedSuggestionIds.add(id)
      fresh.push(id)
    }
    return fresh
  }
}

export interface CommitDreamBatchParams {
  watermarkRows: readonly Pick<
    EntryRow,
    'id' | 'shortId' | 'kind' | 'version' | 'dreamCheckedVersion'
  >[]
  proposals: readonly ParsedDreamProposal[]
  rowById: ReadonlyMap<string, Pick<EntryRow, 'id' | 'version'>>
  forceRegenerate?: boolean | undefined
  proposalTracker?: DreamRunProposalTracker | undefined
  blockAllWatermarkEpisodesOnDrop?: boolean | undefined
}

export interface CommitDreamBatchResult {
  insertedIds: string[]
  committedLinks: { entryId: string; targetShortIds: string[] }[]
  advancedCount: number
}

// 合并同批面向同一目标词条的多条单目标 link_entries 提议，防止 forceRegenerate 下后项覆盖前项及统计重复
function coalesceSingleTargetLinkProposals(
  items: readonly { prop: ParsedDreamProposal; concreteVersions: number[] }[],
): { prop: ParsedDreamProposal; concreteVersions: number[] }[] {
  const out: { prop: ParsedDreamProposal; concreteVersions: number[] }[] = []
  const linkIndexByTarget = new Map<string, number>()

  for (const item of items) {
    const { prop, concreteVersions } = item
    if (prop.kind !== 'link_entries' || prop.entryIds.length !== 1 || !prop.proposedLinks?.length) {
      out.push(item)
      continue
    }
    const targetId = prop.entryIds[0]!
    const prevIdx = linkIndexByTarget.get(targetId)
    if (prevIdx === undefined) {
      linkIndexByTarget.set(targetId, out.length)
      out.push({
        prop: { ...prop, proposedLinks: [...prop.proposedLinks] },
        concreteVersions,
      })
      continue
    }
    const prev = out[prevIdx]!
    const combinedLinks = [...(prev.prop.proposedLinks ?? []), ...prop.proposedLinks]
    const combinedWarnings = mergeSecretWarnings(prev.prop.secretWarnings, prop.secretWarnings)
    prev.prop = {
      ...prev.prop,
      proposedLinks: combinedLinks,
      proposedChangeSummary: prev.prop.proposedChangeSummary ?? prop.proposedChangeSummary,
      priority: Math.max(prev.prop.priority ?? 0, prop.priority ?? 0),
      secretWarnings: combinedWarnings,
      reason: mergeSuggestionReasons(prev.prop.reason, prop.reason),
    }
  }
  return out
}

function deduplicateBatchProposals(
  items: readonly { prop: ParsedDreamProposal; concreteVersions: number[] }[],
): { prop: ParsedDreamProposal; concreteVersions: number[] }[] {
  const out: { prop: ParsedDreamProposal; concreteVersions: number[] }[] = []
  const indexByFp = new Map<string, number>()
  for (const item of items) {
    const fp = suggestionFingerprint(
      item.prop.kind,
      item.prop.entryIds,
      item.concreteVersions,
      item.prop.actionDiscriminator,
    )
    const prevIdx = indexByFp.get(fp)
    if (prevIdx === undefined) {
      indexByFp.set(fp, out.length)
      out.push(item)
      continue
    }
    const prev = out[prevIdx]!
    const winner = (item.prop.priority ?? 0) > (prev.prop.priority ?? 0) ? item : prev
    const loser = winner === item ? prev : item
    out[prevIdx] = {
      ...winner,
      prop: {
        ...winner.prop,
        secretWarnings: mergeSecretWarnings(winner.prop.secretWarnings, loser.prop.secretWarnings),
      },
    }
  }
  return out
}

// 单事务原子提交批次建议与已整理版本水位：
// 1. 按 entries.id ASC 一次性锁齐全部水位行、提议目标及显式来源词条，再按 dream_suggestions.id ASC 锁齐关联建议
// 2. 复验目标与来源均未删除、未过期、未漂移；若提议因此放弃，阻止关联（及省略来源的保守范围）存活摘要误推进水位
// 3. 合并同批同目标补链并对返回 ID 去重；仅当词条版本与 dreamCheckedVersion 均未并发漂移时推进水位
export async function commitDreamBatchProposalsAndWatermarks(
  db: Db,
  params: CommitDreamBatchParams,
): Promise<CommitDreamBatchResult> {
  const uniqueEntryIds = [
    ...new Set([
      ...params.watermarkRows.map((r) => r.id),
      ...params.proposals.flatMap((p) => p.entryIds),
      ...params.proposals.flatMap((p) => p.sourceRefs?.map((s) => s.id) ?? []),
    ]),
  ].sort()
  if (!uniqueEntryIds.length) {
    return { insertedIds: [], committedLinks: [], advancedCount: 0 }
  }

  const result = await withTx(db, async (tx, now) => {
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
    const watermarkIdSet = new Set(params.watermarkRows.map((r) => r.id))
    const watermarkEpisodeIdByShortId = new Map<string, string>()
    for (const row of params.watermarkRows) {
      if (row.kind === 'episode') {
        watermarkEpisodeIdByShortId.set(normalizeShortId(row.shortId), row.id)
      }
    }

    const isAliveAtVersion = (id: string, expectedVersion: number) => {
      const locked = lockedById.get(id)
      return (
        locked !== undefined &&
        locked.deletedAt === null &&
        (locked.validTo === null || locked.validTo > now) &&
        locked.version === expectedVersion
      )
    }

    const blockedAdvanceIds = new Set<string>()
    const rawValidProposals: { prop: ParsedDreamProposal; concreteVersions: number[] }[] = []

    for (const rawProp of params.proposals) {
      const versions = rawProp.entryIds.map((id) => params.rowById.get(id)?.version)
      if (versions.some((v) => v === undefined)) continue
      const concreteVersions = versions as number[]

      // 省略来源的 update 补全隐式批次来源引用与带版本区分符，防止同批或跨轮次旧摘要内容覆盖/误推新版本水位
      let prop = rawProp
      let usedOmittedSourceFallback = false
      if (
        rawProp.kind === 'update' &&
        !rawProp.sourceRefs?.length &&
        !rawProp.actionDiscriminator &&
        rawProp.entryIds.length === 1
      ) {
        usedOmittedSourceFallback = true
        const targetId = rawProp.entryIds[0]!
        const batchEpisodes = params.watermarkRows
          .filter((r) => r.kind === 'episode' && r.id !== targetId)
          .sort((a, b) => normalizeShortId(a.shortId).localeCompare(normalizeShortId(b.shortId)))
        if (batchEpisodes.length > 0) {
          const implicitDisc =
            batchEpisodes.length === 1
              ? `from:${normalizeShortId(batchEpisodes[0]!.shortId)}:v${batchEpisodes[0]!.version}`
              : `from_batch:${batchEpisodes.map((e) => `${normalizeShortId(e.shortId)}:v${e.version}`).join(',')}`
          prop = {
            ...rawProp,
            actionDiscriminator: implicitDisc,
            sourceRefs: batchEpisodes.map((e) => ({ id: e.id, version: e.version })),
          }
        }
      }

      const targetsValid = prop.entryIds.every((id, idx) =>
        isAliveAtVersion(id, concreteVersions[idx]!),
      )
      const explicitSourcesValid =
        prop.sourceRefs?.every((src) => isAliveAtVersion(src.id, src.version)) ?? true
      const isOmittedSourceNeighborUpdate =
        usedOmittedSourceFallback && !watermarkIdSet.has(prop.entryIds[0]!)
      const implicitSourcesValid =
        !isOmittedSourceNeighborUpdate ||
        params.watermarkRows.every((row) => isAliveAtVersion(row.id, row.version))

      if (!targetsValid || !explicitSourcesValid || !implicitSourcesValid) {
        for (let i = 0; i < prop.entryIds.length; i++) {
          const eid = prop.entryIds[i]!
          const locked = lockedById.get(eid)
          if (locked?.kind === 'episode' && isAliveAtVersion(eid, concreteVersions[i]!)) {
            blockedAdvanceIds.add(eid)
          }
        }
        let matchedSourceEpisode = false
        for (const src of prop.sourceRefs ?? []) {
          const locked = lockedById.get(src.id)
          if (locked?.kind === 'episode') {
            matchedSourceEpisode = true
            if (isAliveAtVersion(src.id, src.version)) {
              blockedAdvanceIds.add(src.id)
            }
          }
        }
        if (prop.actionDiscriminator) {
          const m = SOURCE_DISC_SHORT_ID_RE.exec(prop.actionDiscriminator)
          const srcId = m ? watermarkEpisodeIdByShortId.get(normalizeShortId(m[1]!)) : undefined
          if (srcId) {
            matchedSourceEpisode = true
            blockedAdvanceIds.add(srcId)
          }
        }
        const omittedSourceUpdate =
          prop.kind === 'update' && !matchedSourceEpisode && !prop.sourceRefs?.length
        if (params.blockAllWatermarkEpisodesOnDrop || omittedSourceUpdate) {
          for (const row of params.watermarkRows) {
            if (row.kind === 'episode') blockedAdvanceIds.add(row.id)
          }
        }
        continue
      }
      rawValidProposals.push({ prop, concreteVersions })
    }

    const validProposals = deduplicateBatchProposals(
      coalesceSingleTargetLinkProposals(rawValidProposals),
    )
    if (validProposals.length > 1) {
      await prelockProposalSuggestionsInTx(tx, validProposals)
    }

    const insertedIdSet = new Set<string>()
    const committedLinks: { entryId: string; targetShortIds: string[] }[] = []
    const refreshedLinkTargetsInTx = new Set<string>()
    for (const { prop, concreteVersions } of validProposals) {
      const isSingleLink = prop.kind === 'link_entries' && prop.entryIds.length === 1
      const linkTargetId = isSingleLink ? prop.entryIds[0]! : null
      const effectiveForceRegenerate = Boolean(
        params.forceRegenerate &&
        (!linkTargetId ||
          (!params.proposalTracker?.forceRefreshedLinkTargets.has(linkTargetId) &&
            !refreshedLinkTargetsInTx.has(linkTargetId))),
      )
      const id = await insertDreamProposalInLockedTx(tx, now, prop, lockedById, concreteVersions, {
        forceRegenerate: effectiveForceRegenerate,
        onCommittedLinks: (entryId, targetShortIds) => {
          committedLinks.push({ entryId, targetShortIds })
        },
        onRemovedIds: (removedIds) => {
          for (const removedId of removedIds) insertedIdSet.delete(removedId)
        },
      })
      if (id) insertedIdSet.add(id)
      if (id && linkTargetId && effectiveForceRegenerate) {
        refreshedLinkTargetsInTx.add(linkTargetId)
      }
    }

    const advanceIds: string[] = []
    const advanceVers: number[] = []
    const seenAdvance = new Set<string>()
    for (const row of params.watermarkRows) {
      if (seenAdvance.has(row.id) || blockedAdvanceIds.has(row.id)) continue
      const locked = lockedById.get(row.id)
      if (!locked) continue
      if (locked.deletedAt !== null) continue
      if (locked.validTo !== null && locked.validTo <= now) continue
      if (locked.version !== row.version) continue
      if (locked.dreamCheckedVersion !== row.dreamCheckedVersion) continue
      if (locked.dreamCheckedVersion >= row.version) continue
      seenAdvance.add(row.id)
      advanceIds.push(row.id)
      advanceVers.push(row.version)
    }

    if (advanceIds.length > 0) {
      await tx.execute(sql`
        update ${entries}
        set dream_checked_version = v.ver
        from unnest(${uuidArraySql(advanceIds)}, ${sql.param(advanceVers)}::int[]) as v(id, ver)
        where ${entries.id} = v.id
          and ${entries.version} = v.ver
          and ${entries.dreamCheckedVersion} < v.ver
      `)
    }

    return {
      insertedIds: [...insertedIdSet],
      committedLinks,
      advancedCount: advanceIds.length,
      refreshedLinkTargetsInTx,
    }
  })

  if (params.proposalTracker) {
    for (const id of result.refreshedLinkTargetsInTx) {
      params.proposalTracker.forceRefreshedLinkTargets.add(id)
    }
  }
  const insertedIds = params.proposalTracker
    ? params.proposalTracker.recordInserted(result.insertedIds)
    : result.insertedIds
  return {
    insertedIds,
    committedLinks: result.committedLinks,
    advancedCount: result.advancedCount,
  }
}

export function filterHabitCrossProposals(
  proposals: readonly ParsedDreamProposal[],
  byId: ReadonlyMap<string, EntryRow>,
  taskRealms: readonly string[],
  clusterDiscriminator: string,
  minDistinctSessions: number,
  clusterEpisodes: readonly Pick<EntryRow, 'id' | 'version'>[],
): ParsedDreamProposal[] {
  const out: ParsedDreamProposal[] = []
  for (const prop of proposals) {
    if (prop.kind === 'distill_episode') {
      const chosenEps = prop.entryIds
        .map((id) => byId.get(id))
        .filter((r): r is EntryRow => r !== undefined && r.kind === 'episode')
      if (chosenEps.length < 2 || countDistinctHabitSessions(chosenEps) < minDistinctSessions) {
        continue
      }
      out.push({ ...prop, actionDiscriminator: clusterDiscriminator })
    } else if (prop.kind === 'update') {
      const target = prop.entryIds[0] ? byId.get(prop.entryIds[0]) : undefined
      if (!target || !canFlowRealmInto(target.realms, taskRealms)) continue
      const mergedSourceRefs = new Map<string, number>()
      for (const ref of prop.sourceRefs ?? []) mergedSourceRefs.set(ref.id, ref.version)
      for (const ep of clusterEpisodes) mergedSourceRefs.set(ep.id, ep.version)
      out.push({
        ...prop,
        actionDiscriminator:
          clusterEpisodes.length >= 2
            ? habitSetDiscriminator(clusterEpisodes)
            : clusterDiscriminator,
        sourceRefs: [...mergedSourceRefs.entries()].map(([id, version]) => ({ id, version })),
      })
    } else {
      out.push({ ...prop, actionDiscriminator: clusterDiscriminator })
    }
  }
  return out
}

// 为跨记忆单条摘要对账生成的 update 提议统一绑定任务摘要的显式来源引用与带版本区分符，防跨版本指纹碰撞或来源漂移
export function normalizeEpisodeCrossProposals(
  proposals: readonly ParsedDreamProposal[],
  episode: Pick<EntryRow, 'id' | 'shortId' | 'version'>,
): ParsedDreamProposal[] {
  const episodeDisc = `from:${normalizeShortId(episode.shortId)}:v${episode.version}`
  return proposals.map((prop) => {
    if (prop.kind !== 'update') return prop
    const hasEpRef = prop.sourceRefs?.some((s) => s.id === episode.id) ?? false
    const sourceRefs = hasEpRef
      ? prop.sourceRefs
      : [...(prop.sourceRefs ?? []), { id: episode.id, version: episode.version }]
    return {
      ...prop,
      sourceRefs,
      actionDiscriminator: episodeDisc,
    }
  })
}

export function notInDreamCooldownSql(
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

export function isCooldownEligibleError(err: unknown): boolean {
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
