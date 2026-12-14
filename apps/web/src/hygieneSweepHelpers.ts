import {
  effectiveBootMode,
  forEachPlainMarkdownSegment,
  LEGACY_LORE_URI_REGEX,
  mapMarkdownOutsideCode,
  NON_SHORT_ID_WIKI_LINK_REGEX,
  stripDuplicateLeadingHeading,
  stripLegacyGlossaryLines,
  WIKI_LINK_REGEX,
  type BootMode,
  type HygieneSweepBrokenLink,
  type HygieneSweepCandidate,
  type HygieneSweepNotice,
  type HygieneSweepUnresolvedLegacyRef,
} from '@kioku/contracts'

export interface MergedReferenceIssue {
  id: string
  shortId: string
  title: string
  isPinned: boolean
  bootMode?: BootMode | undefined
  targets: HygieneSweepBrokenLink['targets']
  legacyRefs: string[]
}

// 按记忆 shortId 合并悬空断链与未解析旧引用，确保顶栏计数与卡片 1:1 对应
export function mergeReferenceIssues(
  brokenLinks: readonly HygieneSweepBrokenLink[],
  unresolvedLegacyRefs: readonly HygieneSweepUnresolvedLegacyRef[],
): MergedReferenceIssue[] {
  const byShort = new Map<string, MergedReferenceIssue>()
  for (const item of brokenLinks) {
    byShort.set(item.shortId, {
      id: item.id,
      shortId: item.shortId,
      title: item.title,
      isPinned: item.isPinned,
      bootMode: item.bootMode,
      targets: item.targets,
      legacyRefs: [],
    })
  }
  for (const item of unresolvedLegacyRefs) {
    const existing = byShort.get(item.shortId)
    if (existing) {
      existing.legacyRefs = item.refs
    } else {
      byShort.set(item.shortId, {
        id: item.id,
        shortId: item.shortId,
        title: item.title,
        isPinned: item.isPinned,
        bootMode: item.bootMode,
        targets: [],
        legacyRefs: item.refs,
      })
    }
  }
  return [...byShort.values()].sort((a, b) => a.shortId.localeCompare(b.shortId))
}

// 按候选清洗项在本地推演改动后文本，与服务端正则口径对齐，供抽屉内就地展示行级预览
export function computeCandidatePreview(
  title: string,
  before: string,
  item: HygieneSweepCandidate,
): string {
  let after = before
  if (item.fixes.includes('strip_duplicate_heading')) {
    after = stripDuplicateLeadingHeading(title, after)
  }
  if (item.fixes.includes('strip_legacy_glossary')) {
    after = stripLegacyGlossaryLines(after).content
  }
  if (item.rewrites.length) {
    const wikiMap = new Map<string, string>()
    const uriMap = new Map<string, string>()
    for (const rw of item.rewrites) {
      if (!rw.raw) continue
      if (rw.raw.startsWith('[[')) wikiMap.set(rw.raw, rw.replacement)
      else uriMap.set(rw.raw, rw.replacement)
    }
    after = mapMarkdownOutsideCode(after.replace(/\r\n/g, '\n'), (seg) => {
      let out = seg
      if (wikiMap.size) {
        out = out.replace(new RegExp(NON_SHORT_ID_WIKI_LINK_REGEX.source, 'gi'), (full) => {
          return wikiMap.get(full) ?? full
        })
      }
      if (uriMap.size) {
        out = out.replace(new RegExp(LEGACY_LORE_URI_REGEX.source, 'gi'), (rawMatch) => {
          const trimmed = rawMatch.replace(/[.,;:]+$/, '')
          const trailing = rawMatch.slice(trimmed.length)
          const replacement = uriMap.get(trimmed)
          return replacement ? `${replacement}${trailing}` : rawMatch
        })
      }
      return out
    })
  }
  return after
}

// 安全拆分断链所在行摘录，跳过行内代码，使目标 [[m-xxxxxx...]] 可在模板中以纯文本高亮渲染
export function splitSnippetByShortId(
  snippet: string,
  targetShortId: string,
): Array<{ text: string; hit: boolean }> {
  const want = targetShortId.toLowerCase()
  const parts: Array<{ text: string; hit: boolean }> = []
  let last = 0

  forEachPlainMarkdownSegment(snippet, (segment, offset) => {
    const re = new RegExp(WIKI_LINK_REGEX.source, 'gi')
    let m: RegExpExecArray | null
    while ((m = re.exec(segment)) !== null) {
      if (m[1]?.toLowerCase() !== want) continue
      const start = offset + m.index
      const end = start + m[0].length
      if (start > last) parts.push({ text: snippet.slice(last, start), hit: false })
      parts.push({ text: snippet.slice(start, end), hit: true })
      last = end
    }
  })

  if (last < snippet.length) parts.push({ text: snippet.slice(last), hit: false })
  return parts.length ? parts : [{ text: snippet, hit: false }]
}

export function noticeScopeTag(item: HygieneSweepNotice): string | null {
  if (effectiveBootMode(item) !== 'full') return null
  const tags: string[] = []
  if (item.projects?.length) tags.push(item.projects.join(', '))
  if (item.realms?.length) tags.push(item.realms.join(', '))
  return tags.length ? tags.join(' · ') : null
}
