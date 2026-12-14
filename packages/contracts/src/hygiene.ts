import { z } from 'zod'

import { DEFAULT_LOCALE, type Locale } from './i18n'
import { extractTargetShortIds, ShortId } from './links'
import { createMarkdownFenceTracker } from './markdown'
import { isExemptDeadLink } from './markdownPatch'

export const HYGIENE_WARNING_CODES = [
  'title_too_long',
  'title_has_date_or_log',
  'content_repeats_title',
  'content_has_changelog',
  'content_has_legacy_glossary',
  'legacy_lore_uri',
  'pinned_missing_summary',
  'pinned_oversized',
  'topics_too_many',
  'missing_change_summary',
  'severe_shrink_or_lost_refs',
] as const
export const HygieneWarningCode = z.enum(HYGIENE_WARNING_CODES)
export type HygieneWarningCode = z.infer<typeof HygieneWarningCode>

export const HygieneWarning = z.object({
  code: HygieneWarningCode,
  message: z.string(),
})
export type HygieneWarning = z.infer<typeof HygieneWarning>

export const ENTRY_TITLE_RECOMMENDED_MAX = 32
export const PINNED_FULL_SOFT_WARN_CHARS = 1_200
export const TOPICS_SOFT_WARN_MAX = 8
const PINNED_SUMMARY_THRESHOLD_CHARS = 1_500

// 计算标题视觉等效字数：忽略变体选择符与零宽字符，ASCII 字符按 0.5 计，其余字符（汉字、全角符号等）按 1 计，向上取整
export function getTitleVisualLength(title: string): number {
  let units = 0
  for (const ch of title.trim()) {
    const cp = ch.codePointAt(0)!
    if (
      (cp >= 0xfe00 && cp <= 0xfe0f) ||
      (cp >= 0xe0100 && cp <= 0xe01ef) ||
      (cp >= 0x200b && cp <= 0x200d) ||
      cp === 0xfeff
    ) {
      continue
    }
    units += cp <= 0x7f ? 0.5 : 1
  }
  return Math.ceil(units)
}

const TITLE_DATE_RE =
  /(?:20\d{2}[-./年]\d{1,2}(?:[-./月]\d{1,2}日?)?|(?<![0-9a-zA-Z])\d{2}-\d{2}(?![0-9a-zA-Z]))/
const H1_HEADING_RE = /^ {0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/
const CHANGELOG_HEADING_RE =
  /^ {0,3}#{2,4}[ \t]+(?:更新日志|变更记录|变更历史|状态变更|历史变更|修改记录|演进记录|changelog|history)(?:\b|[（(：:\s]|$)/i
const DATED_BULLET_RE =
  /^\s*[-*+]\s*(?:\*\*)?(?:20\d{2}[-./]\d{1,2}(?:[-./]\d{1,2})?|\d{2}-\d{2})\b/
export const LEGACY_LORE_URI_REGEX =
  /\b(?:infra|projects|project|preferences|core|user|app|persona):\/\/[^\s`'"()（）[\]【】<>《》「」『』，。；、：！？]+/gi
export const NON_SHORT_ID_WIKI_LINK_REGEX =
  /\[\[(?!m-[2-9a-hjkmnp-tv-z]{6,8}(?:\||\]\]))([^\]|\r\n]{1,120})(?:\|([^\]\r\n]{1,200}))?\]\]/gi

function normalizeHeadingCompare(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase()
}

// 去除正文首行与词条标题等价的 # 一级标题（仅用于展示归一化或预清洗，跳过围栏块）
export function stripDuplicateLeadingHeading(title: string, content: string): string {
  const normalizedTitle = normalizeHeadingCompare(title)
  if (!normalizedTitle || !content) return content

  const lines = content.replace(/\r\n/g, '\n').split('\n')
  let idx = 0
  while (idx < lines.length && lines[idx]!.trim() === '') idx++
  if (idx >= lines.length) return content

  const match = H1_HEADING_RE.exec(lines[idx]!)
  if (!match?.[1]) return content
  if (normalizeHeadingCompare(match[1]) !== normalizedTitle) return content

  let next = idx + 1
  while (next < lines.length && lines[next]!.trim() === '') next++
  const rest = lines.slice(next).join('\n')
  return rest.trim() ? rest : content
}

export function hasDuplicateLeadingHeading(title: string, content: string): boolean {
  const normalizedTitle = normalizeHeadingCompare(title)
  if (!normalizedTitle || !content) return false
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  let idx = 0
  while (idx < lines.length && lines[idx]!.trim() === '') idx++
  if (idx >= lines.length) return false
  const match = H1_HEADING_RE.exec(lines[idx]!)
  if (!match?.[1]) return false
  if (normalizeHeadingCompare(match[1]) !== normalizedTitle) return false
  // 只有首行标题后仍有正文时才视为可去除的重复标题
  let next = idx + 1
  while (next < lines.length && lines[next]!.trim() === '') next++
  return next < lines.length
}

export function stripLegacyGlossaryLines(content: string): { content: string; removed: boolean } {
  const normalized = content.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const fence = createMarkdownFenceTracker()
  let removed = false
  const kept: string[] = []
  for (const line of lines) {
    if (fence.step(line)) {
      kept.push(line)
      continue
    }
    if (/^\s*glossary keywords:\s*.+$/i.test(line)) {
      removed = true
      continue
    }
    kept.push(line)
  }
  if (!removed) return { content, removed: false }
  const cleaned = kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()
  return cleaned ? { content: cleaned, removed: true } : { content, removed: false }
}

export function extractLegacyRefs(content: string): { uris: string[]; slugLinks: string[] } {
  const uris = new Set<string>()
  const slugLinks = new Set<string>()
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const fence = createMarkdownFenceTracker()
  for (const line of lines) {
    if (fence.step(line)) continue
    const uriRe = new RegExp(LEGACY_LORE_URI_REGEX.source, 'gi')
    let m: RegExpExecArray | null
    while ((m = uriRe.exec(line)) !== null) {
      uris.add(m[0].replace(/[.,;:]+$/, ''))
    }
    const slugRe = new RegExp(NON_SHORT_ID_WIKI_LINK_REGEX.source, 'gi')
    while ((m = slugRe.exec(line)) !== null) {
      const slug = m[1]?.trim()
      if (slug) slugLinks.add(slug)
    }
  }
  return { uris: [...uris], slugLinks: [...slugLinks] }
}

// 尝试将标题尾部的日期括号或破折号后缀拆出，供编辑器一键移入变更说明
export function splitTitleLogSuffix(
  title: string,
): { cleanTitle: string; extractedNote: string } | null {
  const trimmed = title.trim()
  if (!trimmed) return null

  const parenMatch = /^(.+?)\s*[（(]([^）)]+)[）)]\s*$/.exec(trimmed)
  if (parenMatch?.[1] && parenMatch[2]) {
    const inside = parenMatch[2].trim()
    const base = parenMatch[1].trim()
    if (base.length >= 2 && TITLE_DATE_RE.test(inside)) {
      return { cleanTitle: base, extractedNote: inside }
    }
  }

  const dashMatch = /^(.+?)\s*[—–-]{2,}\s*(.+)$/.exec(trimmed)
  if (dashMatch?.[1] && dashMatch[2]) {
    const suffix = dashMatch[2].trim()
    const base = dashMatch[1].trim()
    if (base.length >= 2 && TITLE_DATE_RE.test(suffix)) {
      return { cleanTitle: base, extractedNote: suffix }
    }
  }

  return null
}

function hasChangelogSectionOrStreak(content: string): boolean {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const fence = createMarkdownFenceTracker()
  let datedStreak = 0
  for (const line of lines) {
    if (fence.step(line)) continue
    if (CHANGELOG_HEADING_RE.test(line)) return true
    if (DATED_BULLET_RE.test(line)) {
      datedStreak++
      if (datedStreak >= 3) return true
    } else if (line.trim() !== '') {
      datedStreak = 0
    }
  }
  return false
}

export interface LintEntryHygieneInput {
  title: string
  content: string
  summary?: string | null | undefined
  isPinned?: boolean | undefined
  bootMode?: 'none' | 'index' | 'full' | undefined
  topics?: readonly string[] | undefined
  isUpdate?: boolean | undefined
  contentChanged?: boolean | undefined
  changeSummary?: string | null | undefined
  previousContent?: string | undefined
  liveShortIds?: ReadonlySet<string> | undefined
  deadShortIds?: ReadonlySet<string> | undefined
}

function pickLocale(locale: Locale, zhCN: string, zhTW: string, en: string): string {
  return locale === 'en' ? en : locale === 'zh-TW' ? zhTW : zhCN
}

export function lintEntryHygiene(
  input: LintEntryHygieneInput,
  locale: Locale = DEFAULT_LOCALE,
): HygieneWarning[] {
  const warnings: HygieneWarning[] = []
  const title = input.title.trim()
  const content = input.content
  const effectiveMode: 'none' | 'index' | 'full' =
    input.bootMode ?? (input.isPinned ? 'full' : 'none')

  const titleVisualLen = getTitleVisualLength(title)
  if (titleVisualLen > ENTRY_TITLE_RECOMMENDED_MAX) {
    warnings.push({
      code: 'title_too_long',
      message: pickLocale(
        locale,
        `标题偏长（折合 ${titleVisualLen} 字，建议 ${ENTRY_TITLE_RECOMMENDED_MAX} 字以内，保持简短稳定）`,
        `標題偏長（折合 ${titleVisualLen} 字，建議 ${ENTRY_TITLE_RECOMMENDED_MAX} 字以內，保持簡短穩定）`,
        `Title is too long (recommended <= ${ENTRY_TITLE_RECOMMENDED_MAX} CJK or ${ENTRY_TITLE_RECOMMENDED_MAX * 2} Latin chars; keep it short and stable)`,
      ),
    })
  }

  if (TITLE_DATE_RE.test(title)) {
    warnings.push({
      code: 'title_has_date_or_log',
      message: pickLocale(
        locale,
        '标题包含日期，建议保持稳定主题名，改动记录写入变更说明',
        '標題包含日期，建議保持穩定主題名稱，改動記錄寫入變更說明',
        'Title contains a date; keep a stable topic title and record changes in the change summary',
      ),
    })
  }

  if (hasDuplicateLeadingHeading(title, content)) {
    warnings.push({
      code: 'content_repeats_title',
      message: pickLocale(
        locale,
        '正文首行重复了标题，可直接从正文或二级小节开始编写',
        '正文首行重複了標題，可直接從正文或二級小節開始撰寫',
        'First line of content repeats the title; start directly with body text or an H2 section',
      ),
    })
  }

  if (hasChangelogSectionOrStreak(content)) {
    warnings.push({
      code: 'content_has_changelog',
      message: pickLocale(
        locale,
        '正文含更新日志段落或连续日期流水，建议只保留现行状态与原因，变更记录留入历史',
        '正文含更新日誌段落或連續日期流水，建議僅保留現行狀態與原因，變更記錄留入歷史',
        'Content contains a changelog section or dated log entries; keep current state and rationale here and leave history in versions',
      ),
    })
  }

  if (stripLegacyGlossaryLines(content).removed) {
    warnings.push({
      code: 'content_has_legacy_glossary',
      message: pickLocale(
        locale,
        '正文包含旧版关键词汇总行，主题标签已独立保存，可安全移除该行',
        '正文包含舊版關鍵字彙總行，主題標籤已獨立保存，可安全移除該行',
        'Content contains a legacy glossary line; topic tags are stored separately and this line can be removed',
      ),
    })
  }

  const legacyRefs = extractLegacyRefs(content)
  if (legacyRefs.uris.length > 0 || legacyRefs.slugLinks.length > 0) {
    const count = legacyRefs.uris.length + legacyRefs.slugLinks.length
    warnings.push({
      code: 'legacy_lore_uri',
      message: pickLocale(
        locale,
        `正文残留 ${count} 处旧路径或非短 ID 引用，建议替换为 [[m-xxxxxx]] 双链`,
        `正文殘留 ${count} 處舊路徑或非短 ID 參照，建議替換為 [[m-xxxxxx]] 雙鏈`,
        `Content still has ${count} legacy path or non-short-ID reference(s); replace them with [[m-xxxxxx]] wiki links`,
      ),
    })
  }

  if (effectiveMode === 'index' && !input.summary?.trim()) {
    warnings.push({
      code: 'pinned_missing_summary',
      message: pickLocale(
        locale,
        '目录常驻记忆建议补充 1–2 句现行概要，便于会话开始时精准决定是否展开正文',
        '目錄常駐記憶建議補充 1–2 句現行概要，便於工作階段開始時精準決定是否展開正文',
        'Add a 1-2 sentence current summary for index-pinned memories so agents can decide when to expand the body',
      ),
    })
  } else if (
    effectiveMode === 'full' &&
    content.length > PINNED_SUMMARY_THRESHOLD_CHARS &&
    !input.summary?.trim()
  ) {
    warnings.push({
      code: 'pinned_missing_summary',
      message: pickLocale(
        locale,
        `常驻记忆正文较长（${content.length} 字），建议补充 1–2 句现行概要以便启动加载紧凑呈现`,
        `常駐記憶正文較長（${content.length} 字），建議補充 1–2 句現行概要以便啟動載入精簡呈現`,
        `Pinned memory body is long (${content.length} chars); add a 1-2 sentence current summary for compact startup loading`,
      ),
    })
  }

  if (effectiveMode === 'full' && content.length > PINNED_FULL_SOFT_WARN_CHARS) {
    warnings.push({
      code: 'pinned_oversized',
      message: pickLocale(
        locale,
        `全文常驻正文共 ${content.length} 字（建议控制在 ${PINNED_FULL_SOFT_WARN_CHARS} 字内），参考手册类建议改为目录常驻并补充现行概要`,
        `全文常駐正文共 ${content.length} 字（建議控制在 ${PINNED_FULL_SOFT_WARN_CHARS} 字內），參考手冊類建議改為目錄常駐並補充現行概要`,
        `Full-pinned body is ${content.length} chars (recommended <= ${PINNED_FULL_SOFT_WARN_CHARS} chars); switch reference docs to index-pinned with a summary`,
      ),
    })
  }

  if ((input.topics?.length ?? 0) > TOPICS_SOFT_WARN_MAX) {
    warnings.push({
      code: 'topics_too_many',
      message: pickLocale(
        locale,
        `主题标签共 ${input.topics!.length} 个（建议收敛至 5 个以内，保留核心归类主题）`,
        `主題標籤共 ${input.topics!.length} 個（建議收斂至 5 個以內，保留核心歸類主題）`,
        `${input.topics!.length} topic tags (recommended <= 5; keep only core classification tags)`,
      ),
    })
  }

  if (input.isUpdate && input.contentChanged && !input.changeSummary?.trim()) {
    warnings.push({
      code: 'missing_change_summary',
      message: pickLocale(
        locale,
        '本次修改了正文但未填写变更说明，补充一句原因便于后续版本历史追溯',
        '本次修改了正文但未填寫變更說明，補充一句原因便於後續版本歷史追溯',
        'Content was modified without a change summary; add a brief reason for version history',
      ),
    })
  }

  if (input.isUpdate && input.previousContent !== undefined && input.contentChanged) {
    const beforeLinks = extractTargetShortIds(input.previousContent)
    const afterLinks = new Set(extractTargetShortIds(content))
    const lostLinks = beforeLinks.filter(
      (id) => !afterLinks.has(id) && !isExemptDeadLink(id, input),
    )
    const severeShrink =
      input.previousContent.length >= 200 &&
      content.length < Math.floor(input.previousContent.length * 0.5)
    if (lostLinks.length > 0 || severeShrink) {
      const parts: string[] = []
      if (lostLinks.length > 0) {
        parts.push(
          pickLocale(
            locale,
            `减少了 ${lostLinks.length} 条既有双链`,
            `減少了 ${lostLinks.length} 條既有雙鏈`,
            `removed ${lostLinks.length} existing wiki link(s)`,
          ),
        )
      }
      if (severeShrink) {
        parts.push(
          pickLocale(
            locale,
            `正文篇幅缩减超过一半（${input.previousContent.length} → ${content.length} 字）`,
            `正文篇幅縮減超過一半（${input.previousContent.length} → ${content.length} 字）`,
            `content shrank by over half (${input.previousContent.length} → ${content.length} chars)`,
          ),
        )
      }
      warnings.push({
        code: 'severe_shrink_or_lost_refs',
        message: pickLocale(
          locale,
          `检测到较大改动：${parts.join('，')}，请确认未误覆盖既有主体`,
          `偵測到較大改動：${parts.join('，')}，請確認未誤覆寫既有主體`,
          `Large change detected (${parts.join('; ')}); verify existing content was not accidentally overwritten`,
        ),
      })
    }
  }

  return warnings
}

export const DIRTY_TITLE_REASONS = ['too_long', 'has_date'] as const
export const DirtyTitleReason = z.enum(DIRTY_TITLE_REASONS)
export type DirtyTitleReason = z.infer<typeof DirtyTitleReason>

export function getDirtyTitleReasons(title: string): DirtyTitleReason[] {
  const trimmed = title.trim()
  const reasons: DirtyTitleReason[] = []
  if (getTitleVisualLength(trimmed) > ENTRY_TITLE_RECOMMENDED_MAX) reasons.push('too_long')
  if (TITLE_DATE_RE.test(trimmed)) reasons.push('has_date')
  return reasons
}

export function isTitleDirty(title: string): boolean {
  return getDirtyTitleReasons(title).length > 0
}

// ---- 存量确定性预清洗与结构体检契约 ----

export const HYGIENE_SWEEP_FIX_KINDS = [
  'strip_duplicate_heading',
  'strip_legacy_glossary',
  'rewrite_legacy_links',
] as const
export const HygieneSweepFixKind = z.enum(HYGIENE_SWEEP_FIX_KINDS)
export type HygieneSweepFixKind = z.infer<typeof HygieneSweepFixKind>

export const HygieneSweepRewrite = z.object({
  raw: z.string(),
  replacement: z.string(),
  targetShortId: ShortId,
  targetTitle: z.string(),
})
export type HygieneSweepRewrite = z.infer<typeof HygieneSweepRewrite>

const SweepBootMode = z.enum(['none', 'index', 'full'])

export const HygieneSweepCandidate = z.object({
  id: z.uuid(),
  shortId: ShortId,
  title: z.string(),
  isPinned: z.boolean(),
  bootMode: SweepBootMode.optional(),
  version: z.number().int(),
  fixes: z.array(HygieneSweepFixKind),
  rewrites: z.array(HygieneSweepRewrite),
  unresolvedRefs: z.array(z.string()),
  beforeChars: z.number().int(),
  afterChars: z.number().int(),
})
export type HygieneSweepCandidate = z.infer<typeof HygieneSweepCandidate>

export const HygieneSweepBrokenLinkStatus = z.enum(['missing', 'deleted', 'expired'])
export type HygieneSweepBrokenLinkStatus = z.infer<typeof HygieneSweepBrokenLinkStatus>

export const HygieneSweepBrokenLinkTarget = z.object({
  targetShortId: ShortId,
  status: HygieneSweepBrokenLinkStatus,
  targetTitle: z.string().nullable(),
  lineNumber: z.number().int().positive().nullable().optional(),
  snippet: z.string().nullable().optional(),
  occurrences: z.number().int().positive().optional(),
})
export type HygieneSweepBrokenLinkTarget = z.infer<typeof HygieneSweepBrokenLinkTarget>

export const HygieneSweepBrokenLink = z.object({
  id: z.uuid(),
  shortId: ShortId,
  title: z.string(),
  isPinned: z.boolean(),
  bootMode: SweepBootMode.optional(),
  targets: z.array(HygieneSweepBrokenLinkTarget),
})
export type HygieneSweepBrokenLink = z.infer<typeof HygieneSweepBrokenLink>

export const HygieneSweepUnresolvedLegacyRef = z.object({
  id: z.uuid(),
  shortId: ShortId,
  title: z.string(),
  isPinned: z.boolean(),
  bootMode: SweepBootMode.optional(),
  refs: z.array(z.string()),
})
export type HygieneSweepUnresolvedLegacyRef = z.infer<typeof HygieneSweepUnresolvedLegacyRef>

export const HYGIENE_SWEEP_NOTICE_CODES = [
  'pinned_missing_summary',
  'pinned_oversized',
  'title_has_date_or_log',
  'content_has_changelog',
] as const
export const HygieneSweepNoticeCode = z.enum(HYGIENE_SWEEP_NOTICE_CODES)
export type HygieneSweepNoticeCode = z.infer<typeof HygieneSweepNoticeCode>

export const HygieneSweepNotice = z.object({
  id: z.uuid(),
  shortId: ShortId,
  title: z.string(),
  isPinned: z.boolean(),
  bootMode: SweepBootMode.optional(),
  projects: z.array(z.string()).optional(),
  realms: z.array(z.string()).optional(),
  contentChars: z.number().int(),
  codes: z.array(HygieneSweepNoticeCode),
  messages: z.array(z.string()),
})
export type HygieneSweepNotice = z.infer<typeof HygieneSweepNotice>

export const HygieneSweepPreviewResponse = z.object({
  totalScanned: z.number().int(),
  deterministicCandidates: z.array(HygieneSweepCandidate),
  brokenLinks: z.array(HygieneSweepBrokenLink),
  unresolvedLegacyRefs: z.array(HygieneSweepUnresolvedLegacyRef),
  structureNotices: z.array(HygieneSweepNotice),
})
export type HygieneSweepPreviewResponse = z.infer<typeof HygieneSweepPreviewResponse>

export const HygieneSweepApplyRequest = z.object({
  shortIds: z.array(ShortId).max(500).optional(),
})
export type HygieneSweepApplyRequest = z.infer<typeof HygieneSweepApplyRequest>

export const HygieneSweepApplyResponse = z.object({
  applied: z.number().int(),
  skipped: z.number().int(),
  appliedShortIds: z.array(ShortId),
})
export type HygieneSweepApplyResponse = z.infer<typeof HygieneSweepApplyResponse>
