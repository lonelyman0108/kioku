import {
  effectiveBootMode,
  mapMarkdownOutsideCode,
  stripDuplicateLeadingHeading,
  stripLegacyGlossaryLines,
  type HygieneSweepCandidate,
  type HygieneSweepNotice,
} from '@kioku/contracts'

// 按候选清洗项在本地推演改动后文本，供抽屉内就地展示行级预览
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
    const orderedRewrites = [...item.rewrites].sort((a, b) => b.raw.length - a.raw.length)
    after = mapMarkdownOutsideCode(after.replace(/\r\n/g, '\n'), (seg) => {
      let out = seg
      for (const rw of orderedRewrites) {
        if (rw.raw && out.includes(rw.raw)) out = out.replaceAll(rw.raw, rw.replacement)
      }
      return out
    })
  }
  return after
}

// 安全拆分断链所在行摘录，使目标 [[m-xxxxxx...]] 可在模板中以纯文本高亮渲染
export function splitSnippetByShortId(
  snippet: string,
  targetShortId: string,
): Array<{ text: string; hit: boolean }> {
  const escaped = targetShortId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(\\[\\[${escaped}(?:\\|[^\\]\\r\\n]{1,200})?\\]\\])`, 'gi')
  const parts: Array<{ text: string; hit: boolean }> = []
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(snippet)) !== null) {
    if (m.index > last) parts.push({ text: snippet.slice(last, m.index), hit: false })
    parts.push({ text: m[0], hit: true })
    last = m.index + m[0].length
  }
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
