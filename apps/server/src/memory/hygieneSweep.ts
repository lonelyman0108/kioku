import {
  DEFAULT_LOCALE,
  effectiveBootMode,
  ENTRY_CONTENT_MAX,
  extractLegacyRefs,
  forEachPlainMarkdownSegment,
  formatWikiLinkForAppend,
  hasDuplicateLeadingHeading,
  HYGIENE_SWEEP_NOTICE_CODES,
  LEGACY_LORE_URI_REGEX,
  lintEntryHygiene,
  mapMarkdownOutsideCode,
  NON_SHORT_ID_WIKI_LINK_REGEX,
  stripDuplicateLeadingHeading,
  stripLegacyGlossaryLines,
  WIKI_LINK_REGEX,
  type EntryDiffMeta,
  type HygieneSweepApplyRequest,
  type HygieneSweepApplyResponse,
  type HygieneSweepBrokenLink,
  type HygieneSweepBrokenLinkStatus,
  type HygieneSweepCandidate,
  type HygieneSweepFixKind,
  type HygieneSweepNotice,
  type HygieneSweepNoticeCode,
  type HygieneSweepPreviewResponse,
  type HygieneSweepRewrite,
  type HygieneSweepUnresolvedLegacyRef,
  type Locale,
} from '@kioku/contracts'
import { and, asc, eq, isNull, sql } from 'drizzle-orm'

import { stillValidSql } from '../access/scope'
import { databaseNow, withTx, type Db } from '../db/client'
import { entries, entryEvents, entryLinks } from '../db/schema'
import { t } from '../i18n'
import type { Jobs } from '../jobs/queue'
import { carryForwardTidyCheckedVersions, type TidyCheckedVersionTransition } from '../models/store'
import { clipChars } from '../recall/text'
import { toSnapshot } from './entryViews'
import { syncEntryLinks } from './links'
import { uuidArraySql } from './suggestionLocking'

type EntryRow = typeof entries.$inferSelect

// 仅当词条写入前已通过跨记忆/增量整理且本次写操作满足顺延条件时，才将检查水位同步推进至新版本
export function carryForwardDreamCheckedVersion(
  existing: { version: number; dreamCheckedVersion: number },
  nextVersion: number,
  eligible: boolean,
): number {
  return eligible && existing.dreamCheckedVersion === existing.version
    ? nextVersion
    : existing.dreamCheckedVersion
}

export interface TargetEntry {
  id: string
  shortId: string
  title: string
  realms: string[]
  topics: string[]
  projects: string[]
  validTo?: Date | null | undefined
}

function normalizeLookupKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
}

function sanitizeWikiAlias(raw: string): string {
  const cleaned = raw
    .replace(/[[\]|\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return clipChars(cleaned, 28)
}

function shortAliasForLink(title: string): string {
  const clean = title
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[—–-]{2,}.*$/, '')
    .trim()
  const base = sanitizeWikiAlias(clean || title.trim())
  return base
}

// 防止自动把更受限场域的目标标题写入更宽场域的正文（避免跨场域标题渗漏）
function canRewriteTargetIntoSource(
  sourceRealms: readonly string[],
  targetRealms: readonly string[],
): boolean {
  if (!targetRealms.length) return true
  if (!sourceRealms.length) return false
  return sourceRealms.every((r) => targetRealms.includes(r))
}

// 为旧路径最后一段或非短 ID 双链建立无歧义映射（跳过已过期目标，仅命中唯一活跃目标时才允许自动替换）
export function buildUniqueSlugIndex(
  rows: readonly TargetEntry[],
  now?: Date,
): Map<string, TargetEntry> {
  const buckets = new Map<string, Map<string, TargetEntry>>()
  const register = (rawKey: string, entry: TargetEntry) => {
    const key = normalizeLookupKey(rawKey)
    if (!key || key.length < 2) return
    let set = buckets.get(key)
    if (!set) {
      set = new Map()
      buckets.set(key, set)
    }
    set.set(entry.shortId, entry)
  }

  for (const row of rows) {
    if (now && row.validTo != null && row.validTo <= now) continue
    for (const topic of row.topics) register(topic, row)
    register(shortAliasForLink(row.title), row)
  }

  const unique = new Map<string, TargetEntry>()
  for (const [key, map] of buckets.entries()) {
    if (map.size === 1) {
      unique.set(key, [...map.values()][0]!)
    }
  }
  return unique
}

function resolveLegacyUri(
  uri: string,
  selfShortId: string,
  index: ReadonlyMap<string, TargetEntry>,
): TargetEntry | null {
  const stripped = uri.replace(/^[a-z]+:\/\//i, '').replace(/\/+$/, '')
  const segments = stripped.split('/').filter(Boolean)
  if (!segments.length) return null

  const candidates = [segments.at(-1)!, segments.join('-'), segments.join('_')]
  for (const cand of candidates) {
    const hit = index.get(normalizeLookupKey(cand))
    if (hit && hit.shortId !== selfShortId) return hit
  }
  return null
}

function rewriteLegacyRefsInContent(
  content: string,
  selfShortId: string,
  sourceRealms: readonly string[],
  index: ReadonlyMap<string, TargetEntry>,
): { content: string; rewrites: HygieneSweepRewrite[]; unresolved: string[] } {
  const rewrites: HygieneSweepRewrite[] = []
  const seenRewrites = new Set<string>()
  const unresolved = new Set<string>()

  const replaceSegment = (segment: string): string => {
    let updated = segment.replace(
      new RegExp(NON_SHORT_ID_WIKI_LINK_REGEX.source, 'gi'),
      (full, rawSlug: string, rawAlias?: string) => {
        const hit = index.get(normalizeLookupKey(rawSlug))
        if (
          !hit ||
          hit.shortId === selfShortId ||
          !canRewriteTargetIntoSource(sourceRealms, hit.realms)
        ) {
          unresolved.add(full)
          return full
        }
        const replacement = formatWikiLinkForAppend(hit.shortId, rawAlias, hit.title)
        const key = `${full}=>${replacement}`
        if (!seenRewrites.has(key)) {
          seenRewrites.add(key)
          rewrites.push({
            raw: full,
            replacement,
            targetShortId: hit.shortId,
            targetTitle: hit.title,
          })
        }
        return replacement
      },
    )

    updated = updated.replace(new RegExp(LEGACY_LORE_URI_REGEX.source, 'gi'), (rawMatch) => {
      const trimmedMatch = rawMatch.replace(/[.,;:]+$/, '')
      const trailing = rawMatch.slice(trimmedMatch.length)
      const hit = resolveLegacyUri(trimmedMatch, selfShortId, index)
      if (!hit || !canRewriteTargetIntoSource(sourceRealms, hit.realms)) {
        unresolved.add(trimmedMatch)
        return rawMatch
      }
      const replacement = `[[${hit.shortId}]]`
      const key = `${trimmedMatch}=>${replacement}`
      if (!seenRewrites.has(key)) {
        seenRewrites.add(key)
        rewrites.push({
          raw: trimmedMatch,
          replacement,
          targetShortId: hit.shortId,
          targetTitle: hit.title,
        })
      }
      return `${replacement}${trailing}`
    })

    return updated
  }

  return {
    content: mapMarkdownOutsideCode(content.replace(/\r\n/g, '\n'), replaceSegment),
    rewrites,
    unresolved: [...unresolved],
  }
}

export interface ComputedSweep {
  candidate: HygieneSweepCandidate
  nextContent: string
}

export interface InspectedSweep {
  plan: ComputedSweep | null
  unresolvedRefs: string[]
}

export function inspectDeterministicFixes(
  row: EntryRow,
  index: ReadonlyMap<string, TargetEntry>,
): InspectedSweep {
  const fixes: HygieneSweepFixKind[] = []
  let content = row.content

  if (hasDuplicateLeadingHeading(row.title, content)) {
    const stripped = stripDuplicateLeadingHeading(row.title, content)
    if (stripped !== content) {
      content = stripped
      fixes.push('strip_duplicate_heading')
    }
  }

  const glossaryRes = stripLegacyGlossaryLines(content)
  if (glossaryRes.removed) {
    content = glossaryRes.content
    fixes.push('strip_legacy_glossary')
  }

  const legacyBefore = extractLegacyRefs(content)
  let rewrites: HygieneSweepRewrite[] = []
  let unresolved: string[] = []
  if (legacyBefore.uris.length || legacyBefore.slugLinks.length) {
    const rw = rewriteLegacyRefsInContent(content, row.shortId, row.realms, index)
    unresolved = rw.unresolved
    if (
      rw.rewrites.length > 0 &&
      rw.content !== content &&
      rw.content.length <= ENTRY_CONTENT_MAX
    ) {
      content = rw.content
      rewrites = rw.rewrites
      fixes.push('rewrite_legacy_links')
    }
  }

  if (!fixes.length || content.length > ENTRY_CONTENT_MAX) {
    return { plan: null, unresolvedRefs: unresolved }
  }

  return {
    unresolvedRefs: unresolved,
    plan: {
      nextContent: content,
      candidate: {
        id: row.id,
        shortId: row.shortId,
        title: row.title,
        isPinned: row.isPinned,
        bootMode: row.bootMode,
        version: row.version,
        fixes,
        rewrites,
        unresolvedRefs: unresolved,
        beforeChars: row.content.length,
        afterChars: content.length,
      },
    },
  }
}

export function computeDeterministicFixes(
  row: EntryRow,
  index: ReadonlyMap<string, TargetEntry>,
): ComputedSweep | null {
  return inspectDeterministicFixes(row, index).plan
}

const HYGIENE_NOTICE_CODE_SET = new Set<string>(HYGIENE_SWEEP_NOTICE_CODES)
const BROKEN_LINK_SNIPPET_MAX = 120

function clampSurrogateSlice(text: string, start: number, end: number): string {
  let s = start
  let e = end
  if (s > 0 && s < text.length) {
    const code = text.charCodeAt(s)
    if (code >= 0xdc00 && code <= 0xdfff) s++
  }
  if (e > s && e < text.length) {
    const code = text.charCodeAt(e - 1)
    if (code >= 0xd800 && code <= 0xdbff) e--
  }
  return text.slice(s, e)
}

// 在 Markdown 正文的非代码区域中查找指定双链首次命中的行号、精简上下文摘录与命中次数
export function findWikiLinkSnippet(
  content: string,
  targetShortId: string,
): { lineNumber: number; snippet: string; occurrences: number } | null {
  if (!content) return null
  const normalized = content.replace(/\r\n/g, '\n')
  const want = targetShortId.toLowerCase()
  let hitStart = -1
  let hitEnd = -1
  let occurrences = 0

  forEachPlainMarkdownSegment(normalized, (segment, offset) => {
    const re = new RegExp(WIKI_LINK_REGEX.source, 'gi')
    let m: RegExpExecArray | null
    while ((m = re.exec(segment)) !== null) {
      if (m[1]?.toLowerCase() === want) {
        occurrences++
        if (hitStart === -1) {
          hitStart = offset + m.index
          hitEnd = hitStart + m[0].length
        }
      }
    }
  })

  if (hitStart === -1) return null

  const lineStart = hitStart === 0 ? 0 : normalized.lastIndexOf('\n', hitStart - 1) + 1
  const nextNl = normalized.indexOf('\n', hitEnd)
  const lineEnd = nextNl === -1 ? normalized.length : nextNl

  let lineNumber = 1
  for (let i = 0; i < lineStart; i++) {
    if (normalized[i] === '\n') lineNumber++
  }

  const rawLine = normalized.slice(lineStart, lineEnd)
  if (rawLine.length <= BROKEN_LINK_SNIPPET_MAX) {
    return { lineNumber, snippet: rawLine.trim(), occurrences }
  }

  const relStart = hitStart - lineStart
  const relEnd = hitEnd - lineStart
  const matchLen = relEnd - relStart
  const budget = Math.max(0, BROKEN_LINK_SNIPPET_MAX - matchLen)
  const leftBudget = Math.floor(budget * 0.4)
  const rightBudget = budget - leftBudget

  let winStart = Math.max(0, relStart - leftBudget)
  let winEnd = Math.min(rawLine.length, relEnd + rightBudget)
  if (winStart === 0) {
    winEnd = Math.min(rawLine.length, Math.max(relEnd, BROKEN_LINK_SNIPPET_MAX))
  } else if (winEnd === rawLine.length) {
    winStart = Math.max(0, Math.min(relStart, rawLine.length - BROKEN_LINK_SNIPPET_MAX))
  }

  const prefix = winStart > 0 ? '…' : ''
  const suffix = winEnd < rawLine.length ? '…' : ''
  const snippet = `${prefix}${clampSurrogateSlice(rawLine, winStart, winEnd).trim()}${suffix}`
  return { lineNumber, snippet, occurrences }
}

export async function previewHygieneSweep(
  db: Db,
  locale: Locale = DEFAULT_LOCALE,
): Promise<HygieneSweepPreviewResponse> {
  const now = await databaseNow(db)
  const rows = await db
    .select()
    .from(entries)
    .where(and(eq(entries.kind, 'entry'), isNull(entries.deletedAt), stillValidSql(now)))
    .orderBy(asc(entries.shortId))

  const index = buildUniqueSlugIndex(rows, now)
  const deterministicCandidates: HygieneSweepCandidate[] = []
  const unresolvedLegacyRefs: HygieneSweepUnresolvedLegacyRef[] = []
  const structureNotices: HygieneSweepNotice[] = []

  for (const row of rows) {
    const inspected = inspectDeterministicFixes(row, index)
    if (inspected.plan) deterministicCandidates.push(inspected.plan.candidate)
    if (inspected.unresolvedRefs.length > 0) {
      unresolvedLegacyRefs.push({
        id: row.id,
        shortId: row.shortId,
        title: row.title,
        isPinned: row.isPinned,
        bootMode: row.bootMode,
        refs: inspected.unresolvedRefs,
      })
    }

    const bootMode = effectiveBootMode(row)
    const notices = lintEntryHygiene(
      {
        title: row.title,
        content: row.content,
        summary: row.summary,
        isPinned: row.isPinned,
        bootMode: row.bootMode,
        topics: row.topics,
        isUpdate: false,
      },
      locale,
    ).filter(
      (w) =>
        HYGIENE_NOTICE_CODE_SET.has(w.code) &&
        (w.code !== 'pinned_missing_summary' || bootMode === 'index'),
    )

    if (notices.length > 0) {
      structureNotices.push({
        id: row.id,
        shortId: row.shortId,
        title: row.title,
        isPinned: row.isPinned,
        bootMode: row.bootMode,
        projects: row.projects,
        realms: row.realms,
        contentChars: row.content.length,
        codes: notices.map((w) => w.code as HygieneSweepNoticeCode),
        messages: notices.map((w) => w.message),
      })
    }
  }

  // 零 LLM 扫描全库悬空断链：出链目标不存在、在回收站或已过期，并提取正文命中行摘录
  const activeIds = rows.map((r) => r.id)
  const brokenLinks: HygieneSweepBrokenLink[] = []
  if (activeIds.length) {
    const linkRows = await db
      .select({
        sourceEntryId: entryLinks.sourceEntryId,
        targetShortId: entryLinks.targetShortId,
      })
      .from(entryLinks)
      .where(sql`${entryLinks.sourceEntryId} = any(${sql.param(activeIds)}::uuid[])`)

    if (linkRows.length) {
      const targetShorts = [...new Set(linkRows.map((l) => l.targetShortId))]
      const targetRows = await db
        .select({
          shortId: entries.shortId,
          title: entries.title,
          isDeleted: sql<boolean>`${entries.deletedAt} is not null`,
          isLive: sql<boolean>`(${entries.deletedAt} is null and (${stillValidSql(now)}))`,
        })
        .from(entries)
        .where(sql`${entries.shortId} = any(${sql.param(targetShorts)}::text[])`)
      const targetByShort = new Map(targetRows.map((t) => [t.shortId, t]))
      const rowById = new Map(rows.map((r) => [r.id, r]))
      const brokenBySource = new Map<string, HygieneSweepBrokenLink['targets']>()

      for (const link of linkRows) {
        const target = targetByShort.get(link.targetShortId)
        if (target?.isLive) continue
        const src = rowById.get(link.sourceEntryId)
        const status: HygieneSweepBrokenLinkStatus = !target
          ? 'missing'
          : target.isDeleted
            ? 'deleted'
            : 'expired'
        const hit = src ? findWikiLinkSnippet(src.content, link.targetShortId) : null
        const list = brokenBySource.get(link.sourceEntryId) ?? []
        list.push({
          targetShortId: link.targetShortId,
          status,
          targetTitle: target ? target.title : null,
          lineNumber: hit?.lineNumber ?? null,
          snippet: hit?.snippet ?? null,
          ...(hit && hit.occurrences > 1 ? { occurrences: hit.occurrences } : {}),
        })
        brokenBySource.set(link.sourceEntryId, list)
      }

      for (const [sourceId, targets] of brokenBySource.entries()) {
        const src = rowById.get(sourceId)
        if (!src) continue
        brokenLinks.push({
          id: src.id,
          shortId: src.shortId,
          title: src.title,
          isPinned: src.isPinned,
          bootMode: src.bootMode,
          targets: targets.sort((a, b) => a.targetShortId.localeCompare(b.targetShortId)),
        })
      }
      brokenLinks.sort((a, b) => a.shortId.localeCompare(b.shortId))
    }
  }

  return {
    totalScanned: rows.length,
    deterministicCandidates,
    brokenLinks,
    unresolvedLegacyRefs,
    structureNotices,
  }
}

export async function applyHygieneSweep(
  db: Db,
  jobs: Jobs | null | undefined,
  request: HygieneSweepApplyRequest = {},
  locale: Locale = DEFAULT_LOCALE,
): Promise<HygieneSweepApplyResponse> {
  const allowSet = request.shortIds?.length
    ? new Set(request.shortIds.map((s) => s.toLowerCase()))
    : null

  const { appliedIds, appliedShortIds, skipped } = await withTx(db, async (tx, now) => {
    const rows = await tx
      .select()
      .from(entries)
      .where(and(eq(entries.kind, 'entry'), isNull(entries.deletedAt), stillValidSql(now)))
      .orderBy(asc(entries.shortId))

    const index = buildUniqueSlugIndex(rows, now)
    const updatedIds: string[] = []
    const updatedShorts: string[] = []
    const tidyTransitions: TidyCheckedVersionTransition[] = []
    let skippedCount = 0
    let matchedAllow = 0

    // 先筛选需要修改的目标并按 entries.id ASC 一次性加锁后再逐条更新，严守全局无环锁序并避免锁前索引陈旧
    const plannedIds: string[] = []
    const preLockVersionById = new Map<string, number>()
    let needsLegacyLinkIndex = false
    for (const row of rows) {
      if (allowSet) {
        if (!allowSet.has(row.shortId)) continue
        matchedAllow++
      }
      const plan = computeDeterministicFixes(row, index)
      if (!plan) {
        if (allowSet) skippedCount++
        continue
      }
      plannedIds.push(row.id)
      preLockVersionById.set(row.id, row.version)
      if (plan.candidate.fixes.includes('rewrite_legacy_links')) {
        needsLegacyLinkIndex = true
      }
    }

    const lockedTargetRows = plannedIds.length
      ? await tx
          .select()
          .from(entries)
          .where(sql`${entries.id} = any(${uuidArraySql([...plannedIds].sort())})`)
          .orderBy(asc(entries.id))
          .for('update')
      : []

    // 预读后加锁前被并发物理删除的候选项需补计入 skipped
    skippedCount += plannedIds.length - lockedTargetRows.length

    // 涉及旧双链改写时，持锁后重建活跃索引以复验被引用目标的存活、唯一性与场域边界
    let activeIndex = index
    if (needsLegacyLinkIndex && lockedTargetRows.length > 0) {
      const freshRows = await tx
        .select({
          id: entries.id,
          shortId: entries.shortId,
          title: entries.title,
          realms: entries.realms,
          topics: entries.topics,
          projects: entries.projects,
          validTo: entries.validTo,
        })
        .from(entries)
        .where(and(eq(entries.kind, 'entry'), isNull(entries.deletedAt), stillValidSql(now)))
      activeIndex = buildUniqueSlugIndex(freshRows, now)
    }

    for (const row of lockedTargetRows) {
      if (
        row.kind !== 'entry' ||
        row.deletedAt !== null ||
        (row.validTo !== null && row.validTo <= now) ||
        row.version !== preLockVersionById.get(row.id)
      ) {
        skippedCount++
        continue
      }
      const plan = computeDeterministicFixes(row, activeIndex)
      if (!plan) {
        skippedCount++
        continue
      }

      const labels: string[] = []
      if (plan.candidate.fixes.includes('strip_duplicate_heading')) {
        labels.push(t(locale, 'hygiene.fixStripDuplicateHeading'))
      }
      if (plan.candidate.fixes.includes('strip_legacy_glossary')) {
        labels.push(t(locale, 'hygiene.fixStripLegacyGlossary'))
      }
      if (plan.candidate.fixes.includes('rewrite_legacy_links')) {
        labels.push(
          t(locale, 'hygiene.fixRewriteLegacyLinks', { count: plan.candidate.rewrites.length }),
        )
      }
      const sep = locale === 'en' ? ', ' : '、'
      const changeSummary = t(locale, 'hygiene.changeSummary', { details: labels.join(sep) })
      const diffMeta: EntryDiffMeta = {
        changedFields: ['content'],
        contentCharsBefore: row.content.length,
        contentCharsAfter: plan.nextContent.length,
      }

      const nextVersion = row.version + 1
      const nextDreamCheckedVersion = carryForwardDreamCheckedVersion(row, nextVersion, true)

      // 纯排版/链接清洗不刷新 verifiedAt，避免掩盖正文事实陈旧度；若原本已检则同步顺延整理水位
      const [updated] = await tx
        .update(entries)
        .set({
          content: plan.nextContent,
          lastChangeSummary: changeSummary,
          version: nextVersion,
          dreamCheckedVersion: nextDreamCheckedVersion,
          updatedAt: now,
        })
        .where(and(eq(entries.id, row.id), eq(entries.version, row.version)))
        .returning()

      if (!updated) {
        skippedCount++
        continue
      }

      await syncEntryLinks(tx, updated.id, updated.shortId, updated.content)
      await tx.insert(entryEvents).values({
        entryId: updated.id,
        eventType: 'update',
        actor: 'hygiene:sweep',
        changeSummary,
        diffMeta,
        snapshot: toSnapshot(updated),
        createdAt: now,
      })

      updatedIds.push(updated.id)
      updatedShorts.push(updated.shortId)
      tidyTransitions.push({
        id: updated.id,
        fromVersion: row.version,
        toVersion: updated.version,
      })
    }

    if (allowSet) {
      skippedCount += allowSet.size - matchedAllow
    }
    updatedShorts.sort()

    if (tidyTransitions.length) {
      await carryForwardTidyCheckedVersions(tx, tidyTransitions)
    }

    return { appliedIds: updatedIds, appliedShortIds: updatedShorts, skipped: skippedCount }
  })

  for (const id of appliedIds) {
    jobs?.enqueueEmbed(id)
  }

  return {
    applied: appliedShortIds.length,
    skipped,
    appliedShortIds,
  }
}
