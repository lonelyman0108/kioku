import {
  DEFAULT_LOCALE,
  effectiveBootMode,
  stripDuplicateLeadingHeading,
  type BootBucket,
  type BootEntry,
  type BootMode,
  type BootOmitReason,
  type BootOmittedItem,
  type BootPreviewCatalogItem,
  type BootPreviewExcludedItem,
  type BootPreviewExpandedItem,
  type BootResponse,
  type Locale,
  type RecallCandidate,
  type RecentEntry,
  type SessionSummary,
} from '@kioku/contracts'
import { and, asc, desc, eq, isNull, notInArray, sql } from 'drizzle-orm'

import {
  canReadEntry,
  hasExclusiveSceneConflict,
  hasOverlap,
  readableEntrySql,
  textArraySql,
  type AccessScope,
  type SceneFocus,
} from '../access/scope'
import { databaseNow, type Db, type Tx } from '../db/client'
import { entries } from '../db/schema'
import { t } from '../i18n'
import { clipChars, inlineText, titleSuffix } from './text'

export const BOOT_CHAR_BUDGET = 7_000
export const BOOT_CATALOG_BUDGET = 3_000
export const BOOT_SINGLE_EXPAND_CAP = 2_400
export const BOOT_GLOBAL_BUDGET_RATIO = 0.5
export const BOOT_SUMMARY_CONTENT_MAX_CHARS = 220
const MAX_OMITTED_LISTED = 24

export interface BootOptions {
  focus: SceneFocus
  budget?: number
  catalogBudget?: number
  deviceKey?: string
  projectSlug?: string
  episodeLimit?: number
  locale?: Locale | undefined
}

interface PinnedRow {
  shortId: string
  title: string
  summary: string | null
  kind: 'entry' | 'episode'
  content: string
  disclosure: string | null
  isPinned: boolean
  bootMode: BootMode
  envs: string[]
  realms: string[]
  projects: string[]
  runtimes: string[]
  lastChangeSummary: string | null
  version: number
  validTo: Date | null
  deletedAt: Date | null
  createdAt: Date
  updatedAt: Date
}

export interface BootDetailedResult {
  boot: BootResponse
  fullBudget: number
  catalogBudget: number
  usedFullChars: number
  usedCatalogChars: number
  globalUsedChars: number
  globalCapChars: number
  expanded: BootPreviewExpandedItem[]
  indexed: BootPreviewCatalogItem[]
  demoted: BootPreviewCatalogItem[]
  excluded: BootPreviewExcludedItem[]
}

// 常驻词条场景去冲突：词条若标注了 env/runtime/project，当前焦点必须非空且有交集；realm 仅当焦点限定了场域时要求有交集
export function matchesBootScene(
  entry: {
    envs: readonly string[]
    realms: readonly string[]
    projects: readonly string[]
    runtimes: readonly string[]
  },
  focus: SceneFocus,
): boolean {
  if (entry.envs.length && (!focus.envs.length || !hasOverlap(entry.envs, focus.envs))) {
    return false
  }
  if (
    entry.runtimes.length &&
    (!focus.runtimes.length || !hasOverlap(entry.runtimes, focus.runtimes))
  ) {
    return false
  }
  if (
    entry.projects.length &&
    (!focus.projects.length || !hasOverlap(entry.projects, focus.projects))
  ) {
    return false
  }
  if (entry.realms.length && focus.realms.length && !hasOverlap(entry.realms, focus.realms)) {
    return false
  }
  return true
}

function classifyBootBucket(
  entry: {
    envs: readonly string[]
    realms: readonly string[]
    projects: readonly string[]
    runtimes: readonly string[]
  },
  focus: SceneFocus,
): BootBucket {
  if (
    (entry.projects.length && hasOverlap(entry.projects, focus.projects)) ||
    (entry.runtimes.length && hasOverlap(entry.runtimes, focus.runtimes))
  ) {
    return 'exact'
  }
  if ((entry.envs.length && hasOverlap(entry.envs, focus.envs)) || entry.realms.length > 0) {
    return 'context'
  }
  return 'global'
}

const BUCKET_RANK: Record<BootBucket, number> = {
  exact: 0,
  context: 1,
  global: 2,
}

function sceneSpecificity(
  entry: {
    envs: readonly string[]
    realms: readonly string[]
    projects: readonly string[]
    runtimes: readonly string[]
  },
  focus: SceneFocus,
): number {
  let score = 0
  if (entry.projects.length && hasOverlap(entry.projects, focus.projects)) score += 4
  if (entry.runtimes.length && hasOverlap(entry.runtimes, focus.runtimes)) score += 3
  if (entry.envs.length && hasOverlap(entry.envs, focus.envs)) score += 2
  if (entry.realms.length && hasOverlap(entry.realms, focus.realms)) score += 1
  return score
}

function describeSceneExclusion(
  row: PinnedRow,
  focus: SceneFocus,
  locale: Locale = DEFAULT_LOCALE,
): { reason: 'project_mismatch' | 'scene_conflict'; detail: string } {
  const sep = t(locale, 'agent.recall.listSep')
  if (
    row.projects.length &&
    (!focus.projects.length || !hasOverlap(row.projects, focus.projects))
  ) {
    return {
      reason: 'project_mismatch',
      detail: focus.projects.length
        ? t(locale, 'agent.recall.excludeProjectMismatch', {
            entry: row.projects.join(sep),
            focus: focus.projects.join(sep),
          })
        : t(locale, 'agent.recall.excludeProjectMissing', { entry: row.projects.join(sep) }),
    }
  }
  const reasons: string[] = []
  if (
    row.runtimes.length &&
    (!focus.runtimes.length || !hasOverlap(row.runtimes, focus.runtimes))
  ) {
    reasons.push(
      focus.runtimes.length
        ? t(locale, 'agent.recall.excludeRuntimeMismatch', {
            entry: row.runtimes.join(sep),
            focus: focus.runtimes.join(sep),
          })
        : t(locale, 'agent.recall.excludeRuntimeMissing', { entry: row.runtimes.join(sep) }),
    )
  }
  if (row.envs.length && (!focus.envs.length || !hasOverlap(row.envs, focus.envs))) {
    reasons.push(
      focus.envs.length
        ? t(locale, 'agent.recall.excludeEnvMismatch', {
            entry: row.envs.join(sep),
            focus: focus.envs.join(sep),
          })
        : t(locale, 'agent.recall.excludeEnvMissing', { entry: row.envs.join(sep) }),
    )
  }
  if (row.realms.length && focus.realms.length && !hasOverlap(row.realms, focus.realms)) {
    reasons.push(
      t(locale, 'agent.recall.excludeRealmMismatch', {
        entry: row.realms.join(sep),
        focus: focus.realms.join(sep),
      }),
    )
  }
  return {
    reason: 'scene_conflict',
    detail:
      reasons.join(t(locale, 'agent.recall.semiSep')) || t(locale, 'agent.recall.excludeFallback'),
  }
}

export function bootHeading(shortId: string, title: string): string {
  const clean = inlineText(title).replace(/[()]/g, '')
  return clean && clean !== shortId ? `${clean} (${shortId})` : shortId
}

function formatSceneScopeHint(scope?: {
  projects?: readonly string[] | undefined
  envs?: readonly string[] | undefined
  realms?: readonly string[] | undefined
  runtimes?: readonly string[] | undefined
}): string {
  if (!scope) return ''
  const tags = [
    ...(scope.projects ?? []),
    ...(scope.envs ?? []),
    ...(scope.realms ?? []),
    ...(scope.runtimes ?? []),
  ]
  return tags.length ? ` [${tags.join(', ')}]` : ''
}

function bootMetaSuffix(
  meta: {
    updatedAt?: string | undefined
    version?: number | undefined
    lastChangeSummary?: string | null | undefined
    projects?: readonly string[] | undefined
    envs?: readonly string[] | undefined
    realms?: readonly string[] | undefined
    runtimes?: readonly string[] | undefined
  },
  locale: Locale = DEFAULT_LOCALE,
): string {
  const scopeHint = formatSceneScopeHint(meta)
  const metaParts: string[] = []
  if (meta.updatedAt) {
    metaParts.push(t(locale, 'agent.recall.bootMetaUpdated', { date: meta.updatedAt.slice(0, 10) }))
  }
  if (meta.lastChangeSummary) {
    const summary = clipChars(inlineText(meta.lastChangeSummary), 80)
    metaParts.push(
      meta.version
        ? t(locale, 'agent.recall.bootMetaVersioned', { version: meta.version, summary })
        : summary,
    )
  }
  const metaText =
    metaParts.length > 1
      ? t(locale, 'agent.recall.bootMetaWrapTwo', { first: metaParts[0]!, second: metaParts[1]! })
      : metaParts.length === 1
        ? t(locale, 'agent.recall.bootMetaWrapOne', { first: metaParts[0]! })
        : ''
  return `${scopeHint}${metaText}`
}

export function bootEntryChars(
  heading: string,
  content: string,
  meta?: {
    updatedAt?: string | undefined
    version?: number | undefined
    lastChangeSummary?: string | null | undefined
    projects?: readonly string[] | undefined
    envs?: readonly string[] | undefined
    realms?: readonly string[] | undefined
    runtimes?: readonly string[] | undefined
  },
  locale: Locale = DEFAULT_LOCALE,
): number {
  const suffix = meta ? bootMetaSuffix(meta, locale) : ''
  return content.length + heading.length + suffix.length + 7
}

function formatCharScale(chars: number | undefined, locale: Locale = DEFAULT_LOCALE): string {
  if (!chars || chars <= 0) return ''
  return chars >= 1000
    ? t(locale, 'agent.recall.charScaleK', { k: (chars / 1000).toFixed(1) })
    : t(locale, 'agent.recall.charScaleExact', { chars })
}

function formatCatalogLine(info: BootOmittedItem, locale: Locale = DEFAULT_LOCALE): string {
  const label = `${info.shortId}${titleSuffix(info.shortId, info.title, locale)}`
  const scopeHint = formatSceneScopeHint(info)
  const updated = info.updatedAt
    ? t(locale, 'agent.recall.catalogUpdated', { date: info.updatedAt.slice(0, 10) })
    : ''
  const recent = info.lastChangeSummary
    ? t(locale, 'agent.recall.catalogRecent', {
        summary: clipChars(inlineText(info.lastChangeSummary), 50),
      })
    : ''
  const descText = info.summary?.trim() || info.disclosure?.trim() || ''
  const desc = descText ? ` — ${clipChars(inlineText(descText), 100)}` : ''
  const scale = formatCharScale(info.charCount, locale)
  return `- ${label}${scopeHint}${updated}${recent}${desc}${scale}`
}

export function selectCatalogLines(
  omitted: readonly string[],
  omittedItems: readonly BootOmittedItem[] | undefined,
  catalogBudget = BOOT_CATALOG_BUDGET,
  locale: Locale = DEFAULT_LOCALE,
): { lines: string[]; usedChars: number } {
  const itemById = new Map((omittedItems ?? []).map((i) => [i.shortId, i]))
  const lines: string[] = []
  let usedChars = 0
  for (const shortId of omitted.slice(0, MAX_OMITTED_LISTED)) {
    const info = itemById.get(shortId)
    const line = info ? formatCatalogLine(info, locale) : `- ${shortId}`
    if (usedChars + line.length + 1 > catalogBudget && lines.length > 0) break
    usedChars += line.length + 1
    lines.push(line)
  }
  return { lines, usedChars }
}

export function measureBootEntriesChars(
  entriesList: readonly BootEntry[],
  locale: Locale = DEFAULT_LOCALE,
): number {
  return entriesList.reduce(
    (sum, e) =>
      sum +
      bootEntryChars(
        bootHeading(e.shortId, e.title),
        stripDuplicateLeadingHeading(e.title, e.content),
        e,
        locale,
      ),
    0,
  )
}

export function computeEffectiveCatalogBudget(
  hostLimit: number | null | undefined,
  guidanceLength: number,
  usedFullChars: number,
): number {
  if (!hostLimit) return BOOT_CATALOG_BUDGET
  return Math.min(
    BOOT_CATALOG_BUDGET,
    Math.max(800, hostLimit - guidanceLength - usedFullChars - 1_200),
  )
}

function compilePinnedRows(
  rows: readonly PinnedRow[],
  focus: SceneFocus,
  fullBudget: number,
  catalogBudget: number,
  locale: Locale = DEFAULT_LOCALE,
): Omit<BootDetailedResult, 'boot' | 'excluded'> & {
  entries: BootEntry[]
  omitted: string[]
  omittedItems: BootOmittedItem[]
} {
  const eligible = rows
    .filter((row) => row.content.trim() && matchesBootScene(row, focus))
    .map((row, index) => {
      const bootMode = effectiveBootMode(row)
      const displayContent = stripDuplicateLeadingHeading(row.title, row.content)
      const chars = bootEntryChars(
        bootHeading(row.shortId, row.title),
        displayContent,
        {
          updatedAt: row.updatedAt.toISOString(),
          version: row.version,
          lastChangeSummary: row.lastChangeSummary,
          envs: row.envs,
          realms: row.realms,
          projects: row.projects,
          runtimes: row.runtimes,
        },
        locale,
      )
      return {
        row,
        index,
        bootMode,
        bucket: classifyBootBucket(row, focus),
        specificity: sceneSpecificity(row, focus),
        displayContent,
        chars,
      }
    })

  const globalCapChars = Math.floor(fullBudget * BOOT_GLOBAL_BUDGET_RATIO)
  const expandedIndexes = new Set<number>()
  const omitReasonByIndex = new Map<number, BootOmitReason>()

  // 目录常驻直接进入目录槽，不抢占全文预算；超单条字数帽的全文常驻同样自动降级为目录行
  const fullCandidates: (typeof eligible)[number][] = []
  for (const item of eligible) {
    if (item.bootMode === 'index') {
      omitReasonByIndex.set(item.index, 'index')
    } else if (item.displayContent.length > BOOT_SINGLE_EXPAND_CAP) {
      omitReasonByIndex.set(item.index, 'oversized')
    } else {
      fullCandidates.push(item)
    }
  }

  // 严格按场景精准度分桶优先（项目/客户端 > 环境/场域 > 全局），避免通用长文挤死当前场景规则
  const orderedFull = [...fullCandidates].sort((a, b) => {
    const rankDiff = BUCKET_RANK[a.bucket] - BUCKET_RANK[b.bucket]
    if (rankDiff !== 0) return rankDiff
    if (b.specificity !== a.specificity) return b.specificity - a.specificity
    if (a.chars !== b.chars) return a.chars - b.chars
    return a.index - b.index
  })

  let usedFullChars = 0
  let globalUsedChars = 0
  for (const item of orderedFull) {
    if (item.bucket === 'global' && globalUsedChars + item.chars > globalCapChars) {
      omitReasonByIndex.set(item.index, 'budget')
      continue
    }
    if (usedFullChars + item.chars <= fullBudget) {
      usedFullChars += item.chars
      if (item.bucket === 'global') globalUsedChars += item.chars
      expandedIndexes.add(item.index)
    } else {
      omitReasonByIndex.set(item.index, 'budget')
    }
  }

  const keptItems: (typeof eligible)[number][] = []
  const catalogCandidates: Array<{
    item: (typeof eligible)[number]
    reason: BootOmitReason
  }> = []

  for (const item of eligible) {
    if (expandedIndexes.has(item.index)) {
      keptItems.push(item)
    } else {
      catalogCandidates.push({ item, reason: omitReasonByIndex.get(item.index) ?? 'budget' })
    }
  }

  // 全文展开按场景精准度分层排序（当前项目/客户端 -> 当前环境/场域 -> 全局通用），桶内保持稳定顺序
  keptItems.sort((a, b) => {
    const rankDiff = BUCKET_RANK[a.bucket] - BUCKET_RANK[b.bucket]
    if (rankDiff !== 0) return rankDiff
    if (b.specificity !== a.specificity) return b.specificity - a.specificity
    return a.index - b.index
  })

  const kept: BootEntry[] = []
  const expanded: BootPreviewExpandedItem[] = []
  for (const item of keptItems) {
    const { row } = item
    const updatedAt = row.updatedAt.toISOString()
    kept.push({
      shortId: row.shortId,
      title: row.title,
      kind: row.kind,
      bootMode: item.bootMode,
      bucket: item.bucket,
      content: item.displayContent,
      summary: row.summary,
      envs: row.envs,
      realms: row.realms,
      projects: row.projects,
      runtimes: row.runtimes,
      updatedAt,
      lastChangeSummary: row.lastChangeSummary,
      version: row.version,
      charCount: row.content.length,
    })
    expanded.push({
      shortId: row.shortId,
      title: row.title,
      bootMode: item.bootMode,
      bucket: item.bucket,
      charCount: row.content.length,
      envs: row.envs,
      realms: row.realms,
      projects: row.projects,
      runtimes: row.runtimes,
    })
  }

  // 目录槽同样按场景精准度优先排序，确保当前项目/客户端的目录项最先展示
  catalogCandidates.sort((a, b) => {
    const rankDiff = BUCKET_RANK[a.item.bucket] - BUCKET_RANK[b.item.bucket]
    if (rankDiff !== 0) return rankDiff
    if (b.item.specificity !== a.item.specificity) return b.item.specificity - a.item.specificity
    return a.item.index - b.item.index
  })

  const omitted: string[] = []
  const omittedItems: BootOmittedItem[] = []
  const indexed: BootPreviewCatalogItem[] = []
  const demoted: BootPreviewCatalogItem[] = []

  for (const { item, reason } of catalogCandidates) {
    const { row } = item
    const updatedAt = row.updatedAt.toISOString()
    const omittedItem: BootOmittedItem = {
      shortId: row.shortId,
      title: row.title,
      bootMode: item.bootMode,
      reason,
      summary: row.summary,
      disclosure: row.disclosure,
      envs: row.envs,
      realms: row.realms,
      projects: row.projects,
      runtimes: row.runtimes,
      updatedAt,
      lastChangeSummary: row.lastChangeSummary,
      charCount: row.content.length,
    }
    omitted.push(row.shortId)
    omittedItems.push(omittedItem)

    const previewItem: BootPreviewCatalogItem = {
      shortId: row.shortId,
      title: row.title,
      bootMode: item.bootMode,
      reason,
      summary: row.summary,
      charCount: row.content.length,
      envs: row.envs,
      realms: row.realms,
      projects: row.projects,
      runtimes: row.runtimes,
    }
    if (reason === 'index') indexed.push(previewItem)
    else demoted.push(previewItem)
  }

  const { usedChars: usedCatalogChars } = selectCatalogLines(
    omitted,
    omittedItems,
    catalogBudget,
    locale,
  )

  return {
    entries: kept,
    omitted,
    omittedItems,
    fullBudget,
    catalogBudget,
    usedFullChars,
    usedCatalogChars,
    globalUsedChars,
    globalCapChars,
    expanded,
    indexed,
    demoted,
  }
}

export async function loadRecentEpisodes(
  db: Db | Tx,
  scope: AccessScope,
  options: { deviceKey?: string; projectSlug?: string; limit?: number } = {},
): Promise<SessionSummary[]> {
  const limit = options.limit ?? 3
  if (limit <= 0) return []
  const deviceKey = (options.deviceKey ?? '').trim()
  const projectSlug = (options.projectSlug ?? '').trim()
  const rows = await db
    .select({
      shortId: entries.shortId,
      title: entries.title,
      content: entries.content,
      createdAt: entries.createdAt,
    })
    .from(entries)
    .where(
      and(
        readableEntrySql(scope),
        eq(entries.kind, 'episode'),
        eq(entries.deviceKey, deviceKey),
        eq(entries.projectSlug, projectSlug),
      ),
    )
    .orderBy(desc(entries.createdAt), asc(entries.shortId))
    .limit(limit)

  return rows.map((r) => ({
    shortId: r.shortId,
    title: r.title,
    content: r.content,
    createdAt: r.createdAt.toISOString(),
  }))
}

export async function loadRecentEntries(
  db: Db | Tx,
  scope: AccessScope,
  options: { limit?: number; excludeShortIds?: readonly string[]; focus?: SceneFocus } = {},
): Promise<RecentEntry[]> {
  const limit = options.limit ?? 5
  if (limit <= 0) return []
  const exclude = options.excludeShortIds ?? []
  const fetchLimit = options.focus ? Math.max(limit * 5, 25) : limit
  const projectCondition = options.focus
    ? options.focus.projects.length
      ? sql`(cardinality(${entries.projects}) = 0 or ${entries.projects} && ${textArraySql(options.focus.projects)})`
      : sql`cardinality(${entries.projects}) = 0`
    : undefined
  const rows = await db
    .select({
      shortId: entries.shortId,
      title: entries.title,
      summary: entries.summary,
      isPinned: entries.isPinned,
      disclosure: entries.disclosure,
      envs: entries.envs,
      realms: entries.realms,
      projects: entries.projects,
      runtimes: entries.runtimes,
      lastChangeSummary: entries.lastChangeSummary,
      verifiedAt: entries.verifiedAt,
      createdAt: entries.createdAt,
    })
    .from(entries)
    .where(
      and(
        readableEntrySql(scope),
        eq(entries.kind, 'entry'),
        projectCondition,
        exclude.length ? notInArray(entries.shortId, [...exclude]) : undefined,
      ),
    )
    .orderBy(sql`coalesce(${entries.verifiedAt}, ${entries.createdAt}) desc`, asc(entries.shortId))
    .limit(fetchLimit)

  const filtered = options.focus
    ? rows.filter((row) => {
        if (hasExclusiveSceneConflict(row, options.focus!)) return false
        if (
          row.projects.length > 0 &&
          (!options.focus!.projects.length || !hasOverlap(row.projects, options.focus!.projects))
        ) {
          return false
        }
        return true
      })
    : rows

  return filtered.slice(0, limit).map((r) => ({
    shortId: r.shortId,
    title: r.title,
    summary: r.summary,
    isPinned: r.isPinned,
    envs: r.envs,
    realms: r.realms,
    projects: r.projects,
    runtimes: r.runtimes,
    disclosure: r.disclosure,
    lastChangeSummary: r.lastChangeSummary,
    updatedAt: (r.verifiedAt ?? r.createdAt).toISOString(),
  }))
}

// 查找显式标注了当前项目标签的非常驻词条，供会话启动在「当前项目相关记忆」优先展示紧凑目录
export async function loadProjectScopedEntries(
  db: Db | Tx,
  scope: AccessScope,
  focus: SceneFocus,
  options: {
    limit?: number
    excludeShortIds?: readonly string[]
    locale?: Locale | undefined
  } = {},
): Promise<RecallCandidate[]> {
  const limit = options.limit ?? 5
  const locale = options.locale ?? DEFAULT_LOCALE
  if (limit <= 0 || !focus.projects.length) return []
  const exclude = options.excludeShortIds ?? []
  const rows = await db
    .select({
      id: entries.id,
      shortId: entries.shortId,
      title: entries.title,
      kind: entries.kind,
      isPinned: entries.isPinned,
      envs: entries.envs,
      realms: entries.realms,
      projects: entries.projects,
      runtimes: entries.runtimes,
      summary: entries.summary,
      disclosure: entries.disclosure,
      lastChangeSummary: entries.lastChangeSummary,
      updatedAt: entries.updatedAt,
      charCount: sql<number>`char_length(${entries.content})::int`,
    })
    .from(entries)
    .where(
      and(
        readableEntrySql(scope),
        eq(entries.kind, 'entry'),
        eq(entries.isPinned, false),
        sql`${entries.projects} && ${textArraySql(focus.projects)}`,
        exclude.length ? notInArray(entries.shortId, [...exclude]) : undefined,
      ),
    )
    .orderBy(desc(entries.updatedAt), asc(entries.shortId))
    .limit(Math.max(limit * 3, 15))

  return rows
    .filter((row) => !hasExclusiveSceneConflict(row, focus))
    .slice(0, limit)
    .map((row) => {
      const cues: string[] = []
      const matchedProject = row.projects.find((p) => focus.projects.includes(p))
      if (matchedProject) cues.push(t(locale, 'agent.recall.cueProject', { value: matchedProject }))
      if (row.summary?.trim()) {
        cues.push(clipChars(inlineText(row.summary), 100))
      } else if (row.disclosure?.trim()) {
        cues.push(clipChars(inlineText(row.disclosure), 120))
      }
      return {
        entryId: row.id,
        shortId: row.shortId,
        title: row.title,
        kind: row.kind,
        isPinned: row.isPinned,
        envs: row.envs,
        realms: row.realms,
        projects: row.projects,
        runtimes: row.runtimes,
        summary: row.summary,
        disclosure: row.disclosure,
        updatedAt: row.updatedAt.toISOString(),
        lastChangeSummary: row.lastChangeSummary,
        charCount: Number(row.charCount ?? 0),
        score: 1,
        via: ['fulltext'],
        cues,
      }
    })
}

const PINNED_ROW_COLUMNS = {
  shortId: entries.shortId,
  title: entries.title,
  summary: entries.summary,
  kind: entries.kind,
  content: entries.content,
  disclosure: entries.disclosure,
  isPinned: entries.isPinned,
  bootMode: entries.bootMode,
  envs: entries.envs,
  realms: entries.realms,
  projects: entries.projects,
  runtimes: entries.runtimes,
  lastChangeSummary: entries.lastChangeSummary,
  version: entries.version,
  validTo: entries.validTo,
  deletedAt: entries.deletedAt,
  createdAt: entries.createdAt,
  updatedAt: entries.updatedAt,
}

export async function compileBoot(
  db: Db | Tx,
  scope: AccessScope,
  options: BootOptions,
): Promise<BootResponse> {
  const fullBudget = options.budget ?? BOOT_CHAR_BUDGET
  const catalogBudget = options.catalogBudget ?? BOOT_CATALOG_BUDGET
  const locale = options.locale ?? DEFAULT_LOCALE
  const rows = await db
    .select(PINNED_ROW_COLUMNS)
    .from(entries)
    .where(and(readableEntrySql(scope), eq(entries.kind, 'entry'), eq(entries.isPinned, true)))
    .orderBy(asc(entries.createdAt), asc(entries.shortId))

  const compiled = compilePinnedRows(rows, options.focus, fullBudget, catalogBudget, locale)
  const episodes = await loadRecentEpisodes(db, scope, {
    ...(options.deviceKey !== undefined ? { deviceKey: options.deviceKey } : {}),
    ...(options.projectSlug !== undefined ? { projectSlug: options.projectSlug } : {}),
    limit: options.episodeLimit ?? 3,
  })

  return {
    entries: compiled.entries,
    episodes,
    omitted: compiled.omitted,
    ...(compiled.omittedItems.length ? { omittedItems: compiled.omittedItems } : {}),
  }
}

// 供控制台只读预览终端启动加载：完整列出展开项、目录常驻项、降级项以及因权限或场景被排除的常驻记忆
export async function compileBootDetailed(
  db: Db,
  scope: AccessScope,
  options: BootOptions,
): Promise<BootDetailedResult> {
  const fullBudget = options.budget ?? BOOT_CHAR_BUDGET
  const catalogBudget = options.catalogBudget ?? BOOT_CATALOG_BUDGET
  const locale = options.locale ?? DEFAULT_LOCALE
  const sep = t(locale, 'agent.recall.listSep')
  const [now, allPinned] = await Promise.all([
    databaseNow(db),
    db
      .select(PINNED_ROW_COLUMNS)
      .from(entries)
      .where(and(eq(entries.kind, 'entry'), eq(entries.isPinned, true), isNull(entries.deletedAt)))
      .orderBy(asc(entries.createdAt), asc(entries.shortId)),
  ])

  const readable: PinnedRow[] = []
  const excluded: BootPreviewExcludedItem[] = []

  for (const row of allPinned) {
    const bootMode = effectiveBootMode(row)
    if (row.validTo !== null && row.validTo <= now) {
      excluded.push({
        shortId: row.shortId,
        title: row.title,
        bootMode,
        reason: 'expired',
        detail: t(locale, 'agent.recall.excludeExpired'),
        envs: row.envs,
        realms: row.realms,
        projects: row.projects,
        runtimes: row.runtimes,
      })
      continue
    }
    if (!canReadEntry(scope, row, { now })) {
      excluded.push({
        shortId: row.shortId,
        title: row.title,
        bootMode,
        reason: 'realm_forbidden',
        detail: t(locale, 'agent.recall.excludeRealmForbidden', { realms: row.realms.join(sep) }),
        envs: row.envs,
        realms: row.realms,
        projects: row.projects,
        runtimes: row.runtimes,
      })
      continue
    }
    if (!matchesBootScene(row, options.focus)) {
      const info = describeSceneExclusion(row, options.focus, locale)
      excluded.push({
        shortId: row.shortId,
        title: row.title,
        bootMode,
        reason: info.reason,
        detail: info.detail,
        envs: row.envs,
        realms: row.realms,
        projects: row.projects,
        runtimes: row.runtimes,
      })
      continue
    }
    readable.push(row)
  }

  const compiled = compilePinnedRows(readable, options.focus, fullBudget, catalogBudget, locale)
  return {
    boot: {
      entries: compiled.entries,
      episodes: [],
      omitted: compiled.omitted,
      ...(compiled.omittedItems.length ? { omittedItems: compiled.omittedItems } : {}),
    },
    fullBudget: compiled.fullBudget,
    catalogBudget: compiled.catalogBudget,
    usedFullChars: compiled.usedFullChars,
    usedCatalogChars: compiled.usedCatalogChars,
    globalUsedChars: compiled.globalUsedChars,
    globalCapChars: compiled.globalCapChars,
    expanded: compiled.expanded,
    indexed: compiled.indexed,
    demoted: compiled.demoted,
    excluded,
  }
}

export function formatBootBlock(
  result: BootResponse,
  guidance: string,
  options: { catalogBudget?: number; locale?: Locale | undefined } = {},
): string {
  if (!result.entries.length && !result.omitted.length) return guidance
  const locale = options.locale ?? DEFAULT_LOCALE
  const catalogBudget = options.catalogBudget ?? BOOT_CATALOG_BUDGET
  const bucketCount = new Set(result.entries.map((e) => e.bucket).filter(Boolean)).size
  const sections: string[] = []
  if (bucketCount > 1) {
    sections.push(t(locale, 'agent.recall.bootPriorityBanner'))
  }
  for (const e of result.entries) {
    const cleanBody = stripDuplicateLeadingHeading(e.title, e.content)
    const suffix = bootMetaSuffix(e, locale)
    sections.push(`## ${bootHeading(e.shortId, e.title)}${suffix}\n\n${cleanBody}`)
  }

  if (result.omitted.length) {
    const { lines: listed } = selectCatalogLines(
      result.omitted,
      result.omittedItems,
      catalogBudget,
      locale,
    )
    const more = result.omitted.length - listed.length
    if (more > 0) listed.push(t(locale, 'agent.recall.bootCatalogMore', { count: more }))
    sections.push(`${t(locale, 'agent.recall.bootCatalogHeading')}\n\n${listed.join('\n')}`)
  }
  return `${guidance}\n\n<kioku-boot>\n${sections.join('\n\n')}\n</kioku-boot>`
}

export function formatSummaryBlock(
  summaries: readonly SessionSummary[],
  options: { maxContentChars?: number; locale?: Locale | undefined } = {},
): string {
  if (!summaries.length) return ''
  const locale = options.locale ?? DEFAULT_LOCALE
  const maxContentChars = options.maxContentChars ?? BOOT_SUMMARY_CONTENT_MAX_CHARS
  const lines = summaries.map((s) =>
    t(locale, 'agent.recall.summaryLine', {
      shortId: s.shortId,
      date: s.createdAt.slice(0, 10),
      title: inlineText(s.title),
      content: clipChars(inlineText(s.content), maxContentChars, '…'),
    }),
  )
  return [
    t(locale, 'agent.recall.summaryHeading'),
    '',
    t(locale, 'agent.recall.summaryDisclaimer'),
    ...lines,
  ].join('\n')
}

export function formatRecentBlock(
  recent: readonly RecentEntry[],
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (!recent.length) return ''
  const lines = recent.map((m) => {
    const scopeHint = formatSceneScopeHint(m)
    const pin = m.isPinned ? t(locale, 'agent.recall.recentPin') : ''
    const change = m.lastChangeSummary
      ? t(locale, 'agent.recall.recentChange', {
          summary: clipChars(inlineText(m.lastChangeSummary), 60),
        })
      : ''
    const detail = m.summary?.trim() || m.disclosure?.trim() || ''
    const note = detail
      ? t(locale, 'agent.recall.recentNote', { detail: clipChars(inlineText(detail), 100) })
      : ''
    return t(locale, 'agent.recall.recentLine', {
      heading: bootHeading(m.shortId, m.title),
      scope: scopeHint,
      date: m.updatedAt.slice(0, 10),
      pin,
      change,
      note,
    })
  })
  return [t(locale, 'agent.recall.recentHeading'), '', ...lines].join('\n')
}
