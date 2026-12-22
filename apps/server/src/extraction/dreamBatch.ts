import {
  DEFAULT_LOCALE,
  extractMarkdownOutline,
  normalizeShortId,
  normalizeSlugList,
  type Locale,
} from '@kioku/contracts'
import { and, asc, inArray, ne, notInArray, sql, type SQL } from 'drizzle-orm'

import { textArraySql } from '../access/scope'
import { withTx, type Db } from '../db/client'
import { entries } from '../db/schema'
import { t } from '../i18n'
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
  prelockProposalSuggestionsInTx,
} from './reorganizeSuggestions'
import { countDistinctHabitSessions } from './rollingEpisode'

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

export interface CommitDreamBatchParams {
  watermarkRows: readonly Pick<
    EntryRow,
    'id' | 'shortId' | 'kind' | 'version' | 'dreamCheckedVersion'
  >[]
  proposals: readonly ParsedDreamProposal[]
  rowById: ReadonlyMap<string, Pick<EntryRow, 'id' | 'version'>>
  forceRegenerate?: boolean | undefined
  blockAllWatermarkEpisodesOnDrop?: boolean | undefined
}

export interface CommitDreamBatchResult {
  insertedIds: string[]
  advancedCount: number
}

// 单事务原子提交批次建议与已整理版本水位：
// 1. 按 entries.id ASC 一次性锁齐全部水位行与提议源词条，再按 dream_suggestions.id ASC 锁齐关联建议
// 2. 若某条提议因并发删除、过期或版本漂移而放弃写入，阻止同提议内其他仍存活的会话摘要推进水位
// 3. 仅当词条未删、未过期、版本与 dreamCheckedVersion 均未发生并发变化时才推进水位，消除同版本水位竞态
export async function commitDreamBatchProposalsAndWatermarks(
  db: Db,
  params: CommitDreamBatchParams,
): Promise<CommitDreamBatchResult> {
  const uniqueEntryIds = [
    ...new Set([
      ...params.watermarkRows.map((r) => r.id),
      ...params.proposals.flatMap((p) => p.entryIds),
    ]),
  ].sort()
  if (!uniqueEntryIds.length) {
    return { insertedIds: [], advancedCount: 0 }
  }

  return withTx(db, async (tx, now) => {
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
      .where(inArray(entries.id, uniqueEntryIds))
      .orderBy(asc(entries.id))
      .for('update')
    const lockedById = new Map(lockedEntries.map((r) => [r.id, r]))
    const watermarkEpisodeIdByShortId = new Map<string, string>()
    for (const row of params.watermarkRows) {
      if (row.kind === 'episode') {
        watermarkEpisodeIdByShortId.set(normalizeShortId(row.shortId), row.id)
      }
    }

    const blockedAdvanceIds = new Set<string>()
    const validProposals: { prop: ParsedDreamProposal; concreteVersions: number[] }[] = []

    for (const prop of params.proposals) {
      const versions = prop.entryIds.map((id) => params.rowById.get(id)?.version)
      if (versions.some((v) => v === undefined)) continue
      const concreteVersions = versions as number[]
      const allValid = prop.entryIds.every((id, idx) => {
        const locked = lockedById.get(id)
        return (
          locked !== undefined &&
          locked.deletedAt === null &&
          (locked.validTo === null || locked.validTo > now) &&
          locked.version === concreteVersions[idx]
        )
      })
      if (!allValid) {
        for (let i = 0; i < prop.entryIds.length; i++) {
          const eid = prop.entryIds[i]!
          const locked = lockedById.get(eid)
          if (
            locked &&
            locked.kind === 'episode' &&
            locked.deletedAt === null &&
            (locked.validTo === null || locked.validTo > now) &&
            locked.version === concreteVersions[i]
          ) {
            blockedAdvanceIds.add(eid)
          }
        }
        if (prop.actionDiscriminator) {
          const m = SOURCE_DISC_SHORT_ID_RE.exec(prop.actionDiscriminator)
          const srcId = m ? watermarkEpisodeIdByShortId.get(normalizeShortId(m[1]!)) : undefined
          if (srcId) blockedAdvanceIds.add(srcId)
        }
        if (params.blockAllWatermarkEpisodesOnDrop) {
          for (const row of params.watermarkRows) {
            if (row.kind === 'episode') blockedAdvanceIds.add(row.id)
          }
        }
        continue
      }
      validProposals.push({ prop, concreteVersions })
    }

    if (validProposals.length > 1) {
      await prelockProposalSuggestionsInTx(tx, validProposals)
    }

    const insertedIds: string[] = []
    for (const { prop, concreteVersions } of validProposals) {
      const id = await insertDreamProposalInLockedTx(tx, now, prop, lockedById, concreteVersions, {
        forceRegenerate: params.forceRegenerate,
      })
      if (id) insertedIds.push(id)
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
      const idArray = sql`array[${sql.join(
        advanceIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}]`
      const verArray = sql`array[${sql.join(
        advanceVers.map((ver) => sql`${ver}::int`),
        sql`, `,
      )}]`
      await tx.execute(sql`
        update ${entries}
        set dream_checked_version = v.ver
        from unnest(${idArray}, ${verArray}) as v(id, ver)
        where ${entries.id} = v.id
          and ${entries.version} = v.ver
          and ${entries.dreamCheckedVersion} < v.ver
      `)
    }

    return { insertedIds, advancedCount: advanceIds.length }
  })
}

export function filterHabitCrossProposals(
  proposals: readonly ParsedDreamProposal[],
  byId: ReadonlyMap<string, EntryRow>,
  taskRealms: readonly string[],
  clusterDiscriminator: string,
  minDistinctSessions: number,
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
    } else if (prop.kind === 'update') {
      const target = prop.entryIds[0] ? byId.get(prop.entryIds[0]) : undefined
      if (!target || !canFlowRealmInto(target.realms, taskRealms)) continue
    }
    out.push({ ...prop, actionDiscriminator: clusterDiscriminator })
  }
  return out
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
