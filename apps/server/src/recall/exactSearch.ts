import {
  DEFAULT_LOCALE,
  normalizeSlugList,
  RECALL_EXACT_OFFSET_MAX,
  RECALL_LIMIT_MAX,
  type Locale,
  type RecallCandidate,
} from '@kioku/contracts'
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm'

import { readableEntrySql, textArraySql, type AccessScope } from '../access/scope'
import { withTx, type Db } from '../db/client'
import { escapeLike } from '../db/paging'
import { entries } from '../db/schema'
import { localizedMemoryError } from '../memory/errors'
import { clipChars, oneLine } from './text'

export const DEFAULT_EXACT_SEARCH_LIMIT = 10
export const EXACT_SNIPPET_MAX_CHARS = 180
export const EXACT_HYBRID_HINT_MIN_CHARS = 12

export interface ExactSearchFilters {
  envs?: readonly string[] | undefined
  realms?: readonly string[] | undefined
  projects?: readonly string[] | undefined
  runtimes?: readonly string[] | undefined
}

export interface ExactSearchOptions {
  limit?: number | undefined
  offset?: number | undefined
  filters?: ExactSearchFilters | undefined
  includeEpisodes?: boolean | undefined
  locale?: Locale | undefined
}

export interface ExactSearchResult {
  total: number
  offset: number
  candidates: RecallCandidate[]
}

export interface ResolvedExactSearchFilters {
  envs: string[]
  realms: string[]
  projects: string[]
  runtimes: string[]
}

// 显式传入场景筛选条件但规范化为空时返回 400，防止静默丢弃筛选退化为全量匹配
export function resolveExactSearchFilters(
  filters: ExactSearchFilters | undefined,
  locale: Locale = DEFAULT_LOCALE,
): ResolvedExactSearchFilters {
  const normalizeRequired = (
    raw: readonly string[] | undefined,
    field: 'env' | 'realm' | 'project' | 'runtime',
  ): string[] => {
    if (raw === undefined) return []
    const normalized = normalizeSlugList(raw)
    if (!normalized.length) {
      throw localizedMemoryError(
        400,
        locale,
        'recall.exactFilterInvalid',
        { field },
        'exact_filter_invalid',
      )
    }
    return normalized
  }
  return {
    envs: normalizeRequired(filters?.envs, 'env'),
    realms: normalizeRequired(filters?.realms, 'realm'),
    projects: normalizeRequired(filters?.projects, 'project'),
    runtimes: normalizeRequired(filters?.runtimes, 'runtime'),
  }
}

function isPureAscii(text: string): boolean {
  if (!text.length) return false
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) return false
  }
  return true
}

// 纯 ASCII 单字符查询区分度过低且易退化为全库扫表，要求至少 2 个字符；非 ASCII 单字（如中文）允许查询
export function isExactQueryTooShort(trimmedQuery: string): boolean {
  return trimmedQuery.length > 0 && trimmedQuery.length < 2 && isPureAscii(trimmedQuery)
}

// 精确匹配返回 0 条且查询更像自然语言问句（含空白或较长）时，引导改用默认混合检索
export function shouldHintHybridFallback(trimmedQuery: string): boolean {
  return /\s/.test(trimmedQuery) || [...trimmedQuery].length >= EXACT_HYBRID_HINT_MIN_CHARS
}

function cropAroundMatch(text: string, query: string, maxChars: number): string | null {
  const clean = oneLine(text)
  if (!clean) return null
  const needle = oneLine(query)
  if (!needle) return null

  const lowerClean = clean.toLowerCase()
  const lowerNeedle = needle.toLowerCase()
  const rawIdx = lowerClean.indexOf(lowerNeedle)
  if (rawIdx === -1) return null

  const chars = [...clean]
  const cap = Math.max(20, maxChars)
  if (chars.length <= cap) return clean

  const matchCharIdx = Math.min([...lowerClean.slice(0, rawIdx)].length, chars.length - 1)
  const needleCharLen = [...needle].length
  const before = Math.floor(Math.max(0, cap - needleCharLen) / 2)

  let start = Math.max(0, matchCharIdx - before)
  let end = Math.min(chars.length, start + cap)
  if (end === chars.length) {
    start = Math.max(0, chars.length - cap)
  }

  const hasLeading = start > 0
  const hasTrailing = end < chars.length
  if (hasLeading) start += 1
  if (hasTrailing) end -= 1

  if (matchCharIdx < start) {
    const shift = start - matchCharIdx
    start = matchCharIdx
    end = Math.max(start + 1, end - shift)
  }

  const slice = chars.slice(start, end).join('').trim()
  return `${hasLeading ? '…' : ''}${slice}${hasTrailing ? '…' : ''}`
}

function extractSnippetFromField(
  field: string | null | undefined,
  query: string,
  maxChars: number,
): string | null {
  if (!field) return null
  const lowerQuery = query.toLowerCase()
  if (!/[\r\n]/.test(query)) {
    for (const line of field.split(/\r?\n/)) {
      if (line.toLowerCase().includes(lowerQuery)) {
        const snippet = cropAroundMatch(line, query, maxChars)
        if (snippet) return snippet
      }
    }
  }
  if (field.toLowerCase().includes(lowerQuery)) {
    return cropAroundMatch(field, query, maxChars)
  }
  return null
}

// 优先从命中的正文、概要、触发说明、标题抽取包含关键词的单行摘录，避免返回整篇正文
export function extractExactSnippet(
  fields: {
    content?: string | null | undefined
    summary?: string | null | undefined
    disclosure?: string | null | undefined
    title?: string | null | undefined
  },
  rawQuery: string,
  maxChars = EXACT_SNIPPET_MAX_CHARS,
): string | null {
  const query = rawQuery.trim()
  if (!query) return null
  for (const value of [fields.content, fields.summary, fields.disclosure, fields.title]) {
    const snippet = extractSnippetFromField(value, query, maxChars)
    if (snippet) return snippet
  }
  return null
}

export async function exactSearchEntries(
  db: Db,
  scope: AccessScope,
  rawQuery: string,
  options: ExactSearchOptions = {},
): Promise<ExactSearchResult> {
  const locale = options.locale ?? DEFAULT_LOCALE
  const query = rawQuery.trim()
  if (!query) {
    throw localizedMemoryError(
      400,
      locale,
      'recall.exactQueryEmpty',
      undefined,
      'exact_query_empty',
    )
  }
  if (isExactQueryTooShort(query)) {
    throw localizedMemoryError(
      400,
      locale,
      'recall.exactQueryTooShort',
      undefined,
      'exact_query_too_short',
    )
  }

  const limit = Math.min(Math.max(1, options.limit ?? DEFAULT_EXACT_SEARCH_LIMIT), RECALL_LIMIT_MAX)
  const offset = Math.min(Math.max(0, options.offset ?? 0), RECALL_EXACT_OFFSET_MAX)

  const { envs, realms, projects, runtimes } = resolveExactSearchFilters(options.filters, locale)

  const sceneFilters: SQL[] = []
  if (envs.length) sceneFilters.push(sql`${entries.envs} && ${textArraySql(envs)}`)
  if (realms.length) sceneFilters.push(sql`${entries.realms} && ${textArraySql(realms)}`)
  if (projects.length) sceneFilters.push(sql`${entries.projects} && ${textArraySql(projects)}`)
  if (runtimes.length) sceneFilters.push(sql`${entries.runtimes} && ${textArraySql(runtimes)}`)

  const pattern = `%${escapeLike(query)}%`
  const matchExpr = sql`(
    ${entries.shortId} ilike ${pattern} escape '\\'
    or ${entries.title} ilike ${pattern} escape '\\'
    or ${entries.summary} ilike ${pattern} escape '\\'
    or ${entries.disclosure} ilike ${pattern} escape '\\'
    or ${entries.content} ilike ${pattern} escape '\\'
  )`

  return withTx(db, async (tx, now) => {
    const kindFilter =
      options.includeEpisodes === true
        ? inArray(entries.kind, ['entry', 'episode'])
        : eq(entries.kind, 'entry')
    const whereClause = and(
      readableEntrySql(scope, { now }),
      kindFilter,
      ...sceneFilters,
      matchExpr,
    )!

    const rows = await tx
      .select({
        entryId: entries.id,
        shortId: entries.shortId,
        title: entries.title,
        summary: entries.summary,
        content: entries.content,
        kind: entries.kind,
        isPinned: entries.isPinned,
        bootMode: entries.bootMode,
        envs: entries.envs,
        realms: entries.realms,
        projects: entries.projects,
        runtimes: entries.runtimes,
        disclosure: entries.disclosure,
        updatedAt: entries.updatedAt,
        lastChangeSummary: entries.lastChangeSummary,
        charCount: sql<number>`char_length(${entries.content})::int`,
        totalCount: sql<number>`cast(count(*) over() as int)`,
      })
      .from(entries)
      .where(whereClause)
      .orderBy(
        sql`case
          when lower(${entries.shortId}) = lower(${query}) then 0
          when ${entries.shortId} ilike ${pattern} escape '\\'
            or ${entries.title} ilike ${pattern} escape '\\' then 1
          else 2
        end asc`,
        desc(entries.updatedAt),
        desc(entries.id),
      )
      .limit(limit)
      .offset(offset)

    let total = 0
    if (rows.length > 0) {
      total = Number(rows[0]!.totalCount ?? 0)
    } else if (offset > 0) {
      const [countRow] = await tx
        .select({ total: sql<number>`cast(count(*) as int)` })
        .from(entries)
        .where(whereClause)
      total = Number(countRow?.total ?? 0)
    }

    const candidates: RecallCandidate[] = rows.map((row) => {
      let snippet: string | null
      if (row.kind === 'episode') {
        const contentHit = extractExactSnippet({ content: row.content }, query)
        if (contentHit) {
          snippet = contentHit
        } else {
          const cleanContentPreview = oneLine(row.content)
          const contentPreview = cleanContentPreview
            ? clipChars(cleanContentPreview, EXACT_SNIPPET_MAX_CHARS)
            : null
          const nonTitleHit = extractExactSnippet(
            { summary: row.summary, disclosure: row.disclosure },
            query,
            contentPreview ? Math.floor(EXACT_SNIPPET_MAX_CHARS / 2) : EXACT_SNIPPET_MAX_CHARS,
          )
          if (nonTitleHit && contentPreview && nonTitleHit !== contentPreview) {
            const tailCap = Math.max(20, EXACT_SNIPPET_MAX_CHARS - [...nonTitleHit].length - 3)
            snippet = `${nonTitleHit} · ${clipChars(contentPreview, tailCap)}`
          } else {
            snippet =
              contentPreview ?? nonTitleHit ?? extractExactSnippet({ title: row.title }, query)
          }
        }
      } else {
        snippet = extractExactSnippet(
          {
            content: row.content,
            summary: row.summary,
            disclosure: row.disclosure,
            title: row.title,
          },
          query,
        )
      }
      return {
        entryId: row.entryId,
        shortId: row.shortId,
        title: row.title,
        kind: row.kind,
        isPinned: row.isPinned,
        bootMode: row.bootMode,
        envs: row.envs,
        realms: row.realms,
        projects: row.projects,
        runtimes: row.runtimes,
        summary: row.summary,
        disclosure: row.disclosure,
        updatedAt: row.updatedAt.toISOString(),
        lastChangeSummary: row.lastChangeSummary,
        charCount: Number(row.charCount ?? 0),
        snippet,
        score: 1,
        via: ['exact'],
        cues: [],
      }
    })

    return { total, offset, candidates }
  })
}
