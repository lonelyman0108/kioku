import {
  applyCapturePatch,
  applyMarkdownAppend,
  CAPTURE_ACTIONS,
  CHANGE_SUMMARY_MAX,
  ChangeSummary,
  checkCaptureIntegrity,
  CREDENTIAL_PLACEHOLDER_PREFIX,
  DEFAULT_LOCALE,
  DISCLOSURE_MAX,
  Disclosure,
  ENTRY_CONTENT_MAX,
  ENTRY_SUMMARY_MAX,
  ENTRY_TITLE_MAX,
  ENTRY_TITLE_NEW_MAX,
  EntrySummary,
  EntryTitle,
  extractMarkdownHeadings,
  firstMarkdownHeading,
  localizeContractMessage,
  normalizeShortId,
  normalizeSlugList,
  SCENE_TAGS_MAX,
  SceneSlug,
  SceneSlugList,
  TopicTag,
  type CaptureAction,
  type CaptureCandidate,
  type CapturePatchKind,
  type CapturePlanRequest,
  type CapturePlanResponse,
  type CaptureProposedNew,
  type Locale,
} from '@kioku/contracts'
import { and, eq, inArray } from 'drizzle-orm'

import { readableEntrySql, synthesizeFocus, type AccessScope } from '../access/scope'
import type { MasterKey } from '../crypto/keyring'
import type { Db } from '../db/client'
import { entries } from '../db/schema'
import { t } from '../i18n'
import { MemoryError } from '../memory/errors'
import { parseShortId } from '../memory/shortId'
import { chatComplete, ModelClientError, stripThinkTags, type ChatMessage } from '../models/client'
import { loadResolvedModelForSlot, type ResolvedModelEndpoint } from '../models/store'
import { recallEntries } from '../recall/recall'
import { clipChars, inlineText, oneLine } from '../recall/text'
import { canFlowRealmInto } from './dreamPrompt'
import { safeLoadInstanceLocale } from './prompt'

type EntryRow = typeof entries.$inferSelect

export const CAPTURE_RECALL_LIMIT = 6
export const CAPTURE_CANDIDATE_MAX = 6
export const CAPTURE_RECALL_MIN_SCORE = 0.12
export const CAPTURE_PROMPT_CHAR_BUDGET = 28_000

const CAPTURE_CHAT_TIMEOUT_MS = 30_000
const MAX_REASON_CHARS = 300
const MAX_FALLBACK_TITLE_CHARS = 48
const MAX_PROPOSED_TOPICS = 8

const CAPTURE_ACTION_SET: ReadonlySet<string> = new Set(CAPTURE_ACTIONS)
const LOCAL_PATCH_KINDS = new Set(['insert_under_heading', 'append', 'replace'])

const CRED_PLACEHOLDER_STRIP_RE = /\{\{cred:[^}]*\}\}/gi
const CRED_PREFIX_STRIP_RE = /\{\{cred:/gi
const LEADING_MD_MARKER_RE = /^ {0,3}(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s*)/
const LEADING_HEADING_HASH_RE = /^#{1,6}\s+/
const CODE_FENCE_OPEN_RE = /^ {0,3}```(?:json)?[ \t]*$/gim
const UNTRUSTED_BOUNDARY_TAG_RE =
  /<([\s/\p{Cf}]*untrusted_(?:note|entry|instruction|draft|source)\b[^<>]*)(>?)/giu

export type UntrustedBoundaryTag =
  | 'untrusted_note'
  | 'untrusted_entry'
  | 'untrusted_instruction'
  | 'untrusted_draft'
  | 'untrusted_source'

// 转义不可信文本中与固定数据边界同名的开闭标签（不区分大小写与空白变形），防止伪造闭合边界越狱
export function escapeUntrustedBoundary(text: string): string {
  return text.replace(
    UNTRUSTED_BOUNDARY_TAG_RE,
    (_match, inner: string, close: string) => `&lt;${inner}${close ? '&gt;' : ''}`,
  )
}

export function wrapUntrustedBlock(tag: UntrustedBoundaryTag, content: string): string {
  return `<${tag}>\n${escapeUntrustedBoundary(content)}\n</${tag}>`
}

export class CaptureAbortedError extends Error {
  constructor(locale: Locale = DEFAULT_LOCALE) {
    super(t(locale, 'agent.dream.captureAborted'))
    this.name = 'CaptureAbortedError'
  }
}

export interface PlanCaptureOptions {
  signal?: AbortSignal | undefined
  locale?: Locale | undefined
}

export interface ParsedCapturePatch {
  kind: 'insert_under_heading' | 'append' | 'replace'
  heading: string | null
  oldText: string | null
  text: string
}

export interface ParsedCaptureDecision {
  action: CaptureAction
  targetShortId: string | null
  patch: ParsedCapturePatch | null
  reason: string
  newEntry: unknown
}

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, '\n')
}

function sanitizePlainField(raw: string, maxChars: number): string {
  const stripped = raw.replace(CRED_PLACEHOLDER_STRIP_RE, '').replace(CRED_PREFIX_STRIP_RE, '')
  const normalized = oneLine(stripped)
  if (!normalized || normalized.includes(CREDENTIAL_PLACEHOLDER_PREFIX)) return ''
  return clipChars(normalized, maxChars).trim()
}

export function buildDefaultProposedNew(
  text: string,
  locale: Locale = DEFAULT_LOCALE,
): CaptureProposedNew {
  const content = clipChars(normalizeLineEndings(text).trim(), ENTRY_CONTENT_MAX)
  let title = ''

  const heading = firstMarkdownHeading(content)
  if (heading) {
    title = sanitizePlainField(heading, ENTRY_TITLE_NEW_MAX)
  }

  if (!title) {
    const firstLine =
      content
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line.length > 0) ?? ''
    const cleanedLine = firstLine.replace(LEADING_MD_MARKER_RE, '')
    title = sanitizePlainField(cleanedLine, MAX_FALLBACK_TITLE_CHARS)
  }

  if (!title) title = t(locale, 'agent.dream.captureDefaultTitle')

  return {
    title,
    content,
    disclosure: null,
    topics: [],
    envs: [],
    realms: [],
    projects: [],
    runtimes: [],
    isPinned: false,
  }
}

function sanitizeTopicArray(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null
  const valid: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const parsed = TopicTag.safeParse(item)
    if (parsed.success) valid.push(parsed.data)
  }
  return normalizeSlugList(valid).slice(0, MAX_PROPOSED_TOPICS)
}

function sanitizeSceneArray(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null
  const valid: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const parsed = SceneSlug.safeParse(item)
    if (parsed.success) valid.push(parsed.data)
  }
  return normalizeSlugList(valid).slice(0, SCENE_TAGS_MAX)
}

function mergeProposedNew(fallback: CaptureProposedNew, raw: unknown): CaptureProposedNew {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback
  const rec = raw as Record<string, unknown>

  const title =
    typeof rec.title === 'string'
      ? sanitizePlainField(rec.title, ENTRY_TITLE_NEW_MAX) || fallback.title
      : fallback.title

  const content =
    typeof rec.content === 'string' && rec.content.trim()
      ? clipChars(normalizeLineEndings(rec.content).trim(), ENTRY_CONTENT_MAX)
      : fallback.content

  let disclosure = fallback.disclosure
  if (rec.disclosure === null) {
    disclosure = null
  } else if (typeof rec.disclosure === 'string') {
    const cleaned = sanitizePlainField(rec.disclosure, DISCLOSURE_MAX)
    disclosure = cleaned || null
  }

  return {
    title,
    content,
    disclosure,
    topics: sanitizeTopicArray(rec.topics) ?? fallback.topics,
    envs: sanitizeSceneArray(rec.envs) ?? fallback.envs,
    realms: sanitizeSceneArray(rec.realms) ?? fallback.realms,
    projects: sanitizeSceneArray(rec.projects) ?? fallback.projects,
    runtimes: sanitizeSceneArray(rec.runtimes) ?? fallback.runtimes,
    isPinned: false,
  }
}

function formatCandidateHeader(
  candidate: CaptureCandidate,
  isPreferred: boolean,
  locale: Locale,
): string {
  const tags: string[] = []
  if (isPreferred) tags.push(t(locale, 'agent.prompt.captureTagPreferred'))
  if (candidate.isPinned) tags.push(t(locale, 'agent.prompt.captureTagPinned'))
  if (candidate.projects.length) {
    tags.push(
      t(locale, 'agent.prompt.captureTagProjects', { projects: candidate.projects.join(',') }),
    )
  }
  if (candidate.topics.length) {
    tags.push(
      t(locale, 'agent.prompt.captureTagTopics', {
        topics: candidate.topics.map(escapeUntrustedBoundary).join(','),
      }),
    )
  }
  tags.push(t(locale, 'agent.prompt.captureTagScore', { score: candidate.score.toFixed(2) }))

  const lines = [
    t(locale, 'agent.prompt.captureCandHeader', {
      shortId: candidate.shortId,
      title: escapeUntrustedBoundary(candidate.title),
      tags: tags.join(' | '),
    }),
  ]
  if (candidate.disclosure) {
    lines.push(
      t(locale, 'agent.prompt.itemDisclosure', {
        text: escapeUntrustedBoundary(inlineText(candidate.disclosure)),
      }),
    )
  }
  lines.push(
    candidate.headings.length
      ? t(locale, 'agent.prompt.captureHeadingsLine', {
          headings: candidate.headings
            .map((h) =>
              t(locale, 'agent.prompt.captureHeadingQuote', {
                heading: escapeUntrustedBoundary(h),
              }),
            )
            .join(t(locale, 'agent.dream.listSep')),
        })
      : t(locale, 'agent.prompt.captureHeadingsNone'),
  )
  return lines.join('\n')
}

export function buildCaptureMessages(input: {
  text: string
  candidates: readonly CaptureCandidate[]
  preferredTargetShortId?: string | null
  locale?: Locale | undefined
}): ChatMessage[] {
  const locale = input.locale ?? DEFAULT_LOCALE
  const preferred = input.preferredTargetShortId
    ? normalizeShortId(input.preferredTargetShortId)
    : null

  const sections: string[] = [
    `${t(locale, 'agent.prompt.captureNoteHeading')}\n\n${wrapUntrustedBlock('untrusted_note', normalizeLineEndings(input.text).trim())}`,
  ]

  const preferredCandidate = preferred
    ? input.candidates.find((c) => c.shortId === preferred)
    : undefined
  const promptCandidates = preferredCandidate ? [preferredCandidate] : input.candidates

  if (preferred) {
    sections.push(t(locale, 'agent.prompt.capturePreferredSection', { shortId: preferred }))
  }

  if (!promptCandidates.length) {
    sections.push(t(locale, 'agent.prompt.captureNoCandidates'))
  } else {
    const blocks: string[] = [t(locale, 'agent.prompt.captureCandidatesHeading')]
    let usedChars = 0

    for (let i = 0; i < promptCandidates.length; i++) {
      const cand = promptCandidates[i]!
      const normalizedBody = normalizeLineEndings(cand.content)
      const header = formatCandidateHeader(cand, preferred === cand.shortId, locale)
      const fullBlock = `${header}\n${wrapUntrustedBlock('untrusted_entry', normalizedBody)}`

      if (i === 0) {
        if (fullBlock.length <= CAPTURE_PROMPT_CHAR_BUDGET) {
          blocks.push(fullBlock)
          usedChars += fullBlock.length
        } else {
          const room = Math.max(2_000, CAPTURE_PROMPT_CHAR_BUDGET - header.length - 64)
          const body = clipChars(
            normalizedBody,
            room,
            t(locale, 'agent.prompt.captureBodyTruncated'),
          )
          const capped = `${header}\n${wrapUntrustedBlock('untrusted_entry', body)}`
          blocks.push(capped)
          usedChars += capped.length
        }
        continue
      }

      if (usedChars + fullBlock.length <= CAPTURE_PROMPT_CHAR_BUDGET) {
        blocks.push(fullBlock)
        usedChars += fullBlock.length
      } else {
        const outlineOnly = `${header}\n${t(locale, 'agent.prompt.captureOutlineOnly')}`
        blocks.push(outlineOnly)
        usedChars += outlineOnly.length
      }
    }

    sections.push(blocks.join('\n\n'))
  }

  return [
    { role: 'system', content: t(locale, 'agent.prompt.captureSystem') },
    { role: 'user', content: sections.join('\n\n') },
  ]
}

function defaultReasonForAction(action: CaptureAction, locale: Locale): string {
  if (action === 'noop') return t(locale, 'agent.dream.captureReasonNoop')
  if (action === 'create') return t(locale, 'agent.dream.captureReasonCreate')
  return t(locale, 'agent.dream.captureReasonUpdate')
}

// 字符串状态机括号配平提取首个完整合法 JSON 对象，跳过字符串内部花括号
function scanFirstJsonObject(text: string): Record<string, unknown> | null {
  let pos = 0
  let attempts = 0
  while (pos < text.length && attempts < 64) {
    const start = text.indexOf('{', pos)
    if (start === -1) return null
    attempts++

    let depth = 0
    let inString = false
    let escaped = false
    let end = -1

    for (let i = start; i < text.length; i++) {
      const ch = text[i]!
      if (inString) {
        if (escaped) {
          escaped = false
        } else if (ch === '\\') {
          escaped = true
        } else if (ch === '"') {
          inString = false
        }
        continue
      }
      if (ch === '"') {
        inString = true
        continue
      }
      if (ch === '{') {
        depth++
      } else if (ch === '}') {
        depth--
        if (depth === 0) {
          end = i
          break
        }
      }
    }

    if (end === -1) {
      pos = start + 1
      continue
    }

    try {
      const parsed: unknown = JSON.parse(text.slice(start, end + 1))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // 当前平衡括号并非合法 JSON 对象（例如前置说明中的 {{cred:...}}），继续向后定位
    }
    pos = start + 1
  }
  return null
}

function extractDecisionObject(raw: string): Record<string, unknown> | null {
  const normalized = normalizeLineEndings(stripThinkTags(raw))
  const trimmed = normalized.trim()
  if (trimmed.startsWith('{')) {
    const direct = scanFirstJsonObject(trimmed)
    if (direct) return direct
  }

  // 优先解析围栏代码块中的 JSON，避免前置说明里的花括号干扰
  const fenceRe = new RegExp(CODE_FENCE_OPEN_RE.source, 'gim')
  let match: RegExpExecArray | null
  while ((match = fenceRe.exec(normalized)) !== null) {
    const bodyStart = match.index + match[0].length
    const fromFence = scanFirstJsonObject(normalized.slice(bodyStart))
    if (fromFence) return fromFence
  }

  return scanFirstJsonObject(normalized)
}

function cleanTargetShortId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const stripped = raw.trim().replace(/^\[+/, '').replace(/\]+$/, '').trim()
  return stripped ? normalizeShortId(stripped) : null
}

function stripCornerQuotes(text: string): string {
  if (text.startsWith('「') && text.endsWith('」') && text.length >= 2) {
    return text.slice(1, -1).trim()
  }
  return text
}

function cleanPatchHeading(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const stepOne = stripCornerQuotes(raw.trim()).replace(LEADING_HEADING_HASH_RE, '').trim()
  const cleaned = stripCornerQuotes(stepOne)
  return cleaned || null
}

export function parseCaptureDecision(
  raw: string,
  locale: Locale = DEFAULT_LOCALE,
): ParsedCaptureDecision | null {
  const rec = extractDecisionObject(raw)
  if (!rec) return null

  const action =
    typeof rec.action === 'string' && CAPTURE_ACTION_SET.has(rec.action)
      ? (rec.action as CaptureAction)
      : null
  if (!action) return null

  const targetShortId = cleanTargetShortId(rec.targetShortId ?? rec.target_short_id)

  const reason =
    typeof rec.reason === 'string' && rec.reason.trim()
      ? clipChars(inlineText(rec.reason), MAX_REASON_CHARS)
      : defaultReasonForAction(action, locale)

  let patch: ParsedCapturePatch | null = null
  if (rec.patch && typeof rec.patch === 'object' && !Array.isArray(rec.patch)) {
    const p = rec.patch as Record<string, unknown>
    const kind =
      typeof p.kind === 'string' && LOCAL_PATCH_KINDS.has(p.kind)
        ? (p.kind as ParsedCapturePatch['kind'])
        : null
    if (kind) {
      const heading = cleanPatchHeading(p.heading)
      const rawOldText = p.oldText ?? p.old_text
      const oldText = typeof rawOldText === 'string' && rawOldText.trim() ? rawOldText : null
      const rawText = p.text ?? p.newText ?? p.new_text
      const text = typeof rawText === 'string' ? rawText : ''
      patch = { kind, heading, oldText, text }
    }
  }

  if (action === 'update' && !patch) return null

  return {
    action,
    targetShortId,
    patch,
    reason,
    newEntry: rec.newEntry ?? rec.new_entry ?? null,
  }
}

function appendFallbackNote(reason: string, detail: string, locale: Locale): string {
  const suffix = t(locale, 'agent.dream.captureFallbackAppendSuffix', { detail })
  return clipChars(`${reason}${suffix}`, MAX_REASON_CHARS)
}

function buildOverflowCreatePlan(
  mode: 'llm' | 'manual',
  fallbackReason: string | null,
  candidates: readonly CaptureCandidate[],
  proposedNew: CaptureProposedNew,
  locale: Locale,
): CapturePlanResponse {
  return {
    mode,
    fallbackReason,
    action: 'create',
    patchKind: 'create',
    patchHeading: null,
    reason: t(locale, 'agent.dream.captureOverflowCreate', { limit: ENTRY_CONTENT_MAX }),
    targetShortId: null,
    targetVersion: null,
    beforeContent: null,
    proposedContent: null,
    integrity: null,
    proposedNew,
    candidates: [...candidates],
  }
}

function buildNoopPlan(
  target: CaptureCandidate,
  beforeContent: string,
  reason: string,
  candidates: readonly CaptureCandidate[],
  proposedNew: CaptureProposedNew,
): CapturePlanResponse {
  return {
    mode: 'llm',
    fallbackReason: null,
    action: 'noop',
    patchKind: 'noop',
    patchHeading: null,
    reason,
    targetShortId: target.shortId,
    targetVersion: target.version,
    beforeContent,
    proposedContent: null,
    integrity: null,
    proposedNew,
    candidates: [...candidates],
  }
}

function applySafeAppendFallback(
  target: CaptureCandidate,
  beforeContent: string,
  note: string,
  reason: string,
  detail: string,
  candidates: readonly CaptureCandidate[],
  proposedNew: CaptureProposedNew,
  locale: Locale,
): CapturePlanResponse {
  const appended = applyMarkdownAppend(beforeContent, note, null)
  if (appended.content.length > ENTRY_CONTENT_MAX) {
    return buildOverflowCreatePlan('llm', null, candidates, proposedNew, locale)
  }
  return {
    mode: 'llm',
    fallbackReason: null,
    action: 'update',
    patchKind: 'append',
    patchHeading: null,
    reason: appendFallbackNote(reason, detail, locale),
    targetShortId: target.shortId,
    targetVersion: target.version,
    beforeContent,
    proposedContent: appended.content,
    integrity: checkCaptureIntegrity(beforeContent, appended.content),
    proposedNew,
    candidates: [...candidates],
  }
}

export function resolveCaptureDecision(
  input: Pick<CapturePlanRequest, 'text' | 'targetShortId'>,
  candidates: readonly CaptureCandidate[],
  decision: ParsedCaptureDecision,
  fallbackProposedNew: CaptureProposedNew,
  locale: Locale = DEFAULT_LOCALE,
): CapturePlanResponse | null {
  const proposedNew = mergeProposedNew(fallbackProposedNew, decision.newEntry)
  const byShortId = new Map(candidates.map((c) => [c.shortId, c]))
  const explicitTarget = input.targetShortId
    ? byShortId.get(normalizeShortId(input.targetShortId))
    : undefined

  if (decision.action === 'create') {
    if (explicitTarget) {
      const beforeContent = normalizeLineEndings(explicitTarget.content)
      return applySafeAppendFallback(
        explicitTarget,
        beforeContent,
        input.text,
        decision.reason,
        t(locale, 'agent.dream.captureLockedTarget'),
        candidates,
        proposedNew,
        locale,
      )
    }
    return {
      mode: 'llm',
      fallbackReason: null,
      action: 'create',
      patchKind: 'create',
      patchHeading: null,
      reason: decision.reason,
      targetShortId: null,
      targetVersion: null,
      beforeContent: null,
      proposedContent: null,
      integrity: null,
      proposedNew,
      candidates: [...candidates],
    }
  }

  // 传入显式 targetShortId 时强制锁定该目标，忽略模型改选其他候选
  const target =
    explicitTarget ?? (decision.targetShortId ? byShortId.get(decision.targetShortId) : undefined)

  if (!target) return null

  const beforeContent = normalizeLineEndings(target.content)

  if (decision.action === 'noop') {
    return buildNoopPlan(target, beforeContent, decision.reason, candidates, proposedNew)
  }

  if (!decision.patch) return null

  const patch = decision.patch
  const fallbackText = patch.text.trim() ? patch.text : input.text

  const finalizeAppliedPatch = (
    applied: ReturnType<typeof applyCapturePatch>,
    patchKind: ParsedCapturePatch['kind'],
    appendText: string,
  ): CapturePlanResponse => {
    if (applied.ok) {
      return {
        mode: 'llm',
        fallbackReason: null,
        action: 'update',
        patchKind,
        patchHeading: patchKind === 'insert_under_heading' ? applied.matchedHeading : null,
        reason: decision.reason,
        targetShortId: target.shortId,
        targetVersion: target.version,
        beforeContent,
        proposedContent: applied.content,
        integrity: checkCaptureIntegrity(beforeContent, applied.content),
        proposedNew,
        candidates: [...candidates],
      }
    }
    if (applied.overflow) {
      return buildOverflowCreatePlan('llm', null, candidates, proposedNew, locale)
    }
    if (applied.unchanged) {
      return buildNoopPlan(
        target,
        beforeContent,
        clipChars(
          `${decision.reason}${t(locale, 'agent.dream.captureUnchangedSuffix')}`,
          MAX_REASON_CHARS,
        ),
        candidates,
        proposedNew,
      )
    }
    return applySafeAppendFallback(
      target,
      beforeContent,
      appendText,
      decision.reason,
      localizeContractMessage(applied.reason, locale),
      candidates,
      proposedNew,
      locale,
    )
  }

  if (patch.kind === 'insert_under_heading') {
    if (!patch.heading) {
      return applySafeAppendFallback(
        target,
        beforeContent,
        fallbackText,
        decision.reason,
        t(locale, 'agent.dream.captureMissingSection'),
        candidates,
        proposedNew,
        locale,
      )
    }
    return finalizeAppliedPatch(
      applyCapturePatch(beforeContent, {
        kind: 'insert_under_heading',
        heading: patch.heading,
        text: fallbackText,
      }),
      'insert_under_heading',
      fallbackText,
    )
  }

  if (patch.kind === 'replace') {
    if (!patch.oldText || !patch.text.trim()) {
      return applySafeAppendFallback(
        target,
        beforeContent,
        fallbackText,
        decision.reason,
        patch.oldText
          ? t(locale, 'agent.dream.captureEmptyReplacement')
          : t(locale, 'agent.dream.captureEmptyOldText'),
        candidates,
        proposedNew,
        locale,
      )
    }
    return finalizeAppliedPatch(
      applyCapturePatch(beforeContent, {
        kind: 'replace',
        oldText: patch.oldText,
        newText: patch.text,
      }),
      'replace',
      fallbackText,
    )
  }

  return finalizeAppliedPatch(
    applyCapturePatch(beforeContent, { kind: 'append', text: fallbackText }),
    'append',
    input.text,
  )
}

export function buildManualPlan(
  input: Pick<CapturePlanRequest, 'text' | 'mode' | 'heading'>,
  candidates: readonly CaptureCandidate[],
  proposedNew: CaptureProposedNew,
  fallbackReason: string | null,
  locale: Locale = DEFAULT_LOCALE,
): CapturePlanResponse {
  const target = candidates[0]
  if (!target) {
    return {
      mode: 'manual',
      fallbackReason,
      action: 'create',
      patchKind: 'create',
      patchHeading: null,
      reason: t(locale, 'agent.dream.captureManualNoCandidate'),
      targetShortId: null,
      targetVersion: null,
      beforeContent: null,
      proposedContent: null,
      integrity: null,
      proposedNew,
      candidates: [],
    }
  }

  const beforeContent = normalizeLineEndings(target.content)
  const requestedHeading = input.heading?.trim() || null
  const appended = applyMarkdownAppend(beforeContent, input.text, requestedHeading)

  if (appended.content.length > ENTRY_CONTENT_MAX) {
    return buildOverflowCreatePlan('manual', fallbackReason, candidates, proposedNew, locale)
  }

  const patchKind = appended.matchedHeading ? 'insert_under_heading' : 'append'

  let reason: string
  if (input.mode === 'append') {
    if (appended.matchedHeading) {
      reason = t(locale, 'agent.dream.captureManualAppendedSection', {
        heading: appended.matchedHeading,
      })
    } else if (requestedHeading) {
      reason = t(locale, 'agent.dream.captureManualSectionMissing', { heading: requestedHeading })
    } else {
      reason = t(locale, 'agent.dream.captureManualAppendedEnd')
    }
  } else if (appended.matchedHeading) {
    reason = t(locale, 'agent.dream.captureManualTopSection', { heading: appended.matchedHeading })
  } else {
    reason = t(locale, 'agent.dream.captureManualTopEnd')
  }

  return {
    mode: 'manual',
    fallbackReason,
    action: 'update',
    patchKind,
    patchHeading: appended.matchedHeading,
    reason,
    targetShortId: target.shortId,
    targetVersion: target.version,
    beforeContent,
    proposedContent: appended.content,
    integrity: checkCaptureIntegrity(beforeContent, appended.content),
    proposedNew,
    candidates: [...candidates],
  }
}

function toCaptureCandidate(row: EntryRow, score: number): CaptureCandidate {
  const content = normalizeLineEndings(row.content)
  return {
    shortId: row.shortId,
    title: row.title,
    summary: row.summary,
    disclosure: row.disclosure,
    isPinned: row.isPinned,
    envs: row.envs,
    realms: row.realms,
    projects: row.projects,
    runtimes: row.runtimes,
    topics: row.topics,
    version: row.version,
    score: Number(score.toFixed(4)),
    headings: extractMarkdownHeadings(content),
    content,
  }
}

// ---- 单条记忆按说明微调（单轮无状态，支持局部补丁、正文改写与可选元信息修订） ----

const REFINE_CHAT_TIMEOUT_MS = 90_000
export const REFINE_PROMPT_CONTENT_LIMIT = 48_000

export interface ParsedRefineDecision {
  action: 'update' | 'noop'
  patch: ParsedCapturePatch | null
  proposedContent: string | null
  proposedTitle: string | null
  proposedSummary: string | null
  proposedDisclosure: string | null
  proposedEnvs: string[] | null
  proposedProjects: string[] | null
  proposedRealms: string[] | null
  proposedRuntimes: string[] | null
  proposedChangeSummary: string | null
  reason: string
}

export function buildRefineMessages(input: {
  text: string
  target: CaptureCandidate
  locale?: Locale | undefined
}): ChatMessage[] {
  const locale = input.locale ?? DEFAULT_LOCALE
  const target = input.target
  const noneText = t(locale, 'agent.prompt.refineValueNone')
  const unlimitedText = t(locale, 'agent.prompt.refineValueUnlimited')
  const metaLines: string[] = [
    `### [${target.shortId}] ${escapeUntrustedBoundary(target.title)}`,
    t(locale, 'agent.prompt.refineMetaSummary', {
      value: target.summary?.trim()
        ? escapeUntrustedBoundary(inlineText(target.summary))
        : noneText,
    }),
    t(locale, 'agent.prompt.refineMetaDisclosure', {
      value: target.disclosure?.trim()
        ? escapeUntrustedBoundary(inlineText(target.disclosure))
        : noneText,
    }),
    t(locale, 'agent.prompt.refineMetaEnvs', {
      value: target.envs?.length ? target.envs.join(', ') : unlimitedText,
    }),
    t(locale, 'agent.prompt.refineMetaRealms', {
      value: target.realms?.length ? target.realms.join(', ') : unlimitedText,
    }),
    t(locale, 'agent.prompt.refineMetaProjects', {
      value: target.projects.length ? target.projects.join(', ') : unlimitedText,
    }),
    t(locale, 'agent.prompt.refineMetaRuntimes', {
      value: target.runtimes?.length ? target.runtimes.join(', ') : unlimitedText,
    }),
    t(locale, 'agent.prompt.refineMetaTopics', {
      value: target.topics.length
        ? target.topics.map(escapeUntrustedBoundary).join(', ')
        : noneText,
    }),
    target.headings.length
      ? t(locale, 'agent.prompt.captureHeadingsLine', {
          headings: target.headings
            .map((h) =>
              t(locale, 'agent.prompt.captureHeadingQuote', {
                heading: escapeUntrustedBoundary(h),
              }),
            )
            .join(t(locale, 'agent.dream.listSep')),
        })
      : t(locale, 'agent.prompt.captureHeadingsNone'),
  ]

  const normalizedBody = normalizeLineEndings(target.content)
  const isTruncated = normalizedBody.length > REFINE_PROMPT_CONTENT_LIMIT
  const body = isTruncated
    ? clipChars(
        normalizedBody,
        REFINE_PROMPT_CONTENT_LIMIT,
        t(locale, 'agent.prompt.captureBodyTruncated'),
      )
    : normalizedBody

  const truncationNotice = isTruncated ? ['', t(locale, 'agent.prompt.refineTruncatedNotice')] : []

  const userContent = [
    t(locale, 'agent.prompt.refineInstructionHeading'),
    wrapUntrustedBlock('untrusted_instruction', normalizeLineEndings(input.text).trim()),
    '',
    t(locale, 'agent.prompt.refineDetailHeading'),
    ...metaLines,
    ...truncationNotice,
    wrapUntrustedBlock('untrusted_entry', body),
  ].join('\n')

  return [
    { role: 'system', content: t(locale, 'agent.prompt.refineSystem') },
    { role: 'user', content: userContent },
  ]
}

function sanitizeRefineSceneList(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null
  if (raw.length === 0) return []
  const valid: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const parsed = SceneSlug.safeParse(item)
    if (parsed.success) valid.push(parsed.data)
  }
  if (!valid.length) return null
  const normalized = normalizeSlugList(valid).slice(0, SCENE_TAGS_MAX)
  const checked = SceneSlugList.safeParse(normalized)
  return checked.success ? checked.data : null
}

function sameSlugLists(a: readonly string[] | undefined, b: readonly string[]): boolean {
  const left = normalizeSlugList(a)
  const right = normalizeSlugList(b)
  return left.length === right.length && left.every((item, i) => item === right[i])
}

export function parseRefineDecision(
  raw: string,
  locale: Locale = DEFAULT_LOCALE,
): ParsedRefineDecision | null {
  const rec = extractDecisionObject(raw)
  if (!rec) return null

  const rawAction = typeof rec.action === 'string' ? rec.action.trim() : 'update'
  const action: 'update' | 'noop' = rawAction === 'noop' ? 'noop' : 'update'
  if (rawAction !== 'update' && rawAction !== 'noop') return null

  let patch: ParsedCapturePatch | null = null
  if (rec.patch && typeof rec.patch === 'object' && !Array.isArray(rec.patch)) {
    const p = rec.patch as Record<string, unknown>
    const kind =
      typeof p.kind === 'string' && LOCAL_PATCH_KINDS.has(p.kind)
        ? (p.kind as ParsedCapturePatch['kind'])
        : null
    if (kind) {
      const heading = cleanPatchHeading(p.heading)
      const rawOldText = p.oldText ?? p.old_text
      const oldText = typeof rawOldText === 'string' && rawOldText.trim() ? rawOldText : null
      const rawText = p.text ?? p.newText ?? p.new_text
      const text = typeof rawText === 'string' ? rawText : ''
      patch = { kind, heading, oldText, text }
    }
  }

  const rawContent = rec.proposedContent ?? rec.proposed_content ?? rec.content
  const proposedContent =
    typeof rawContent === 'string' && rawContent.trim() ? normalizeLineEndings(rawContent) : null

  const rawTitle = rec.proposedTitle ?? rec.proposed_title ?? rec.title
  let proposedTitle: string | null = null
  if (typeof rawTitle === 'string') {
    const cleaned = sanitizePlainField(rawTitle, ENTRY_TITLE_MAX)
    if (cleaned) {
      const parsed = EntryTitle.safeParse(cleaned)
      if (parsed.success) proposedTitle = parsed.data
    }
  }

  const rawSummary = rec.proposedSummary ?? rec.proposed_summary ?? rec.summary
  let proposedSummary: string | null = null
  if (typeof rawSummary === 'string') {
    if (rawSummary.trim() === '') {
      proposedSummary = ''
    } else {
      const cleaned = sanitizePlainField(rawSummary, ENTRY_SUMMARY_MAX)
      if (cleaned) {
        const parsed = EntrySummary.safeParse(cleaned)
        if (parsed.success) proposedSummary = parsed.data
      }
    }
  }

  const rawDisclosure = rec.proposedDisclosure ?? rec.proposed_disclosure ?? rec.disclosure
  let proposedDisclosure: string | null = null
  if (typeof rawDisclosure === 'string') {
    if (rawDisclosure.trim() === '') {
      proposedDisclosure = ''
    } else {
      const cleaned = sanitizePlainField(rawDisclosure, DISCLOSURE_MAX)
      if (cleaned) {
        const parsed = Disclosure.safeParse(cleaned)
        if (parsed.success) proposedDisclosure = parsed.data
      }
    }
  }

  const rawChangeSummary =
    rec.proposedChangeSummary ??
    rec.proposed_change_summary ??
    rec.changeSummary ??
    rec.change_summary
  let proposedChangeSummary: string | null = null
  if (typeof rawChangeSummary === 'string') {
    const cleaned = sanitizePlainField(rawChangeSummary, CHANGE_SUMMARY_MAX)
    if (cleaned) {
      const parsed = ChangeSummary.safeParse(cleaned)
      if (parsed.success) proposedChangeSummary = parsed.data
    }
  }

  const proposedEnvs = sanitizeRefineSceneList(rec.proposedEnvs ?? rec.proposed_envs ?? rec.envs)
  const proposedProjects = sanitizeRefineSceneList(
    rec.proposedProjects ?? rec.proposed_projects ?? rec.projects,
  )
  const proposedRealms = sanitizeRefineSceneList(
    rec.proposedRealms ?? rec.proposed_realms ?? rec.realms,
  )
  const proposedRuntimes = sanitizeRefineSceneList(
    rec.proposedRuntimes ?? rec.proposed_runtimes ?? rec.runtimes,
  )

  const reason =
    typeof rec.reason === 'string' && rec.reason.trim()
      ? clipChars(inlineText(rec.reason), MAX_REASON_CHARS)
      : action === 'noop'
        ? t(locale, 'agent.dream.captureRefineNoop')
        : t(locale, 'agent.dream.captureRefineUpdate')

  const hasAnyChangeProposal =
    patch !== null ||
    proposedContent !== null ||
    proposedTitle !== null ||
    proposedSummary !== null ||
    proposedDisclosure !== null ||
    proposedEnvs !== null ||
    proposedProjects !== null ||
    proposedRealms !== null ||
    proposedRuntimes !== null

  if (action === 'update' && !hasAnyChangeProposal) return null

  return {
    action,
    patch,
    proposedContent,
    proposedTitle,
    proposedSummary,
    proposedDisclosure,
    proposedEnvs,
    proposedProjects,
    proposedRealms,
    proposedRuntimes,
    proposedChangeSummary,
    reason,
  }
}

export function resolveRefineDecision(
  target: CaptureCandidate,
  decision: ParsedRefineDecision,
  scope?: AccessScope,
  locale: Locale = DEFAULT_LOCALE,
): CapturePlanResponse | null {
  const beforeContent = normalizeLineEndings(target.content)
  const proposedNew: CaptureProposedNew = {
    title: target.title,
    content: beforeContent,
    disclosure: target.disclosure,
    topics: [...target.topics],
    envs: [...(target.envs ?? [])],
    realms: [...(target.realms ?? [])],
    projects: [...target.projects],
    runtimes: [...(target.runtimes ?? [])],
    isPinned: target.isPinned,
  }

  const proposedTitle =
    decision.proposedTitle !== null && decision.proposedTitle !== target.title
      ? decision.proposedTitle
      : null
  const currentSummary = target.summary?.trim() ?? ''
  const proposedSummary =
    decision.proposedSummary !== null && decision.proposedSummary !== currentSummary
      ? decision.proposedSummary
      : null
  const currentDisclosure = target.disclosure?.trim() ?? ''
  const proposedDisclosure =
    decision.proposedDisclosure !== null && decision.proposedDisclosure !== currentDisclosure
      ? decision.proposedDisclosure
      : null

  const proposedEnvs =
    decision.proposedEnvs !== null && !sameSlugLists(target.envs, decision.proposedEnvs)
      ? decision.proposedEnvs
      : null
  const proposedProjects =
    decision.proposedProjects !== null && !sameSlugLists(target.projects, decision.proposedProjects)
      ? decision.proposedProjects
      : null
  const proposedRuntimes =
    decision.proposedRuntimes !== null && !sameSlugLists(target.runtimes, decision.proposedRuntimes)
      ? decision.proposedRuntimes
      : null

  let proposedRealms =
    decision.proposedRealms !== null && !sameSlugLists(target.realms, decision.proposedRealms)
      ? decision.proposedRealms
      : null
  if (proposedRealms !== null && scope?.kind === 'key' && scope.allowedRealms !== null) {
    const allowed = new Set(normalizeSlugList(scope.allowedRealms))
    const targetRealms = target.realms ?? []
    if (
      proposedRealms.some((r) => !allowed.has(r)) ||
      !canFlowRealmInto(proposedRealms, targetRealms)
    ) {
      proposedRealms = null
    }
  }

  const hasMetaChanges =
    proposedTitle !== null ||
    proposedSummary !== null ||
    proposedDisclosure !== null ||
    proposedEnvs !== null ||
    proposedProjects !== null ||
    proposedRealms !== null ||
    proposedRuntimes !== null

  if (decision.action === 'noop' && !hasMetaChanges) {
    return buildNoopPlan(target, beforeContent, decision.reason, [target], proposedNew)
  }

  const contentTruncated = beforeContent.length > REFINE_PROMPT_CONTENT_LIMIT
  let proposedContent = beforeContent
  let patchKind: CapturePatchKind = 'replace'
  let patchHeading: string | null = null

  if (decision.patch) {
    const p = decision.patch
    let applied: ReturnType<typeof applyCapturePatch>
    if (p.kind === 'insert_under_heading') {
      applied = p.heading
        ? applyCapturePatch(beforeContent, {
            kind: 'insert_under_heading',
            heading: p.heading,
            text: p.text,
          })
        : { ok: false, reason: t(locale, 'agent.dream.captureMissingSection') }
    } else if (p.kind === 'replace') {
      applied =
        p.oldText && p.text.trim()
          ? applyCapturePatch(beforeContent, {
              kind: 'replace',
              oldText: p.oldText,
              newText: p.text,
            })
          : {
              ok: false,
              reason: p.oldText
                ? t(locale, 'agent.dream.captureEmptyReplacement')
                : t(locale, 'agent.dream.captureEmptyOldText'),
            }
    } else {
      applied = applyCapturePatch(beforeContent, { kind: 'append', text: p.text })
    }

    if (applied.ok) {
      proposedContent = applied.content
      patchKind = p.kind
      patchHeading = applied.matchedHeading
    } else if (applied.overflow) {
      throw new MemoryError(400, localizeContractMessage(applied.reason, locale))
    } else if (applied.unchanged) {
      proposedContent = beforeContent
    } else if (decision.proposedContent !== null) {
      if (contentTruncated) return null
      if (decision.proposedContent.length > ENTRY_CONTENT_MAX) {
        throw new MemoryError(
          400,
          t(locale, 'agent.dream.captureRefineOverflow', { limit: ENTRY_CONTENT_MAX }),
        )
      }
      proposedContent = decision.proposedContent
      patchKind = 'replace'
    } else {
      return null
    }
  } else if (decision.proposedContent !== null) {
    if (contentTruncated) return null
    if (decision.proposedContent.length > ENTRY_CONTENT_MAX) {
      throw new MemoryError(
        400,
        t(locale, 'agent.dream.captureRefineOverflow', { limit: ENTRY_CONTENT_MAX }),
      )
    }
    proposedContent = decision.proposedContent
    patchKind = 'replace'
  }

  const contentChanged = proposedContent !== beforeContent
  if (!contentChanged && !hasMetaChanges) {
    return buildNoopPlan(
      target,
      beforeContent,
      clipChars(
        `${decision.reason}${t(locale, 'agent.dream.captureRefineUnchangedSuffix')}`,
        MAX_REASON_CHARS,
      ),
      [target],
      proposedNew,
    )
  }

  const proposedChangeSummary =
    decision.proposedChangeSummary ??
    (contentChanged
      ? t(locale, 'agent.dream.captureRefineChangeContent')
      : t(locale, 'agent.dream.captureRefineChangeMeta'))

  return {
    mode: 'llm',
    fallbackReason: null,
    action: 'update',
    patchKind,
    patchHeading,
    reason: decision.reason,
    targetShortId: target.shortId,
    targetVersion: target.version,
    beforeContent,
    proposedContent,
    integrity: checkCaptureIntegrity(beforeContent, proposedContent),
    proposedTitle,
    proposedSummary,
    proposedDisclosure,
    proposedEnvs,
    proposedProjects,
    proposedRealms,
    proposedRuntimes,
    proposedChangeSummary,
    proposedNew,
    candidates: [target],
  }
}

async function planRefineCapture(
  db: Db,
  masterKey: MasterKey | null,
  scope: AccessScope,
  input: CapturePlanRequest,
  options: PlanCaptureOptions,
  locale: Locale,
): Promise<CapturePlanResponse> {
  if (!input.targetShortId) {
    throw new MemoryError(400, t(locale, 'agent.dream.captureRefineTargetRequired'))
  }
  const shortId = parseShortId(input.targetShortId)
  if (!shortId) throw new MemoryError(404, t(locale, 'agent.dream.captureRefineTargetNotFound'))

  const [row] = await db
    .select()
    .from(entries)
    .where(and(eq(entries.shortId, shortId), eq(entries.kind, 'entry'), readableEntrySql(scope)))
    .limit(1)
  if (!row) throw new MemoryError(404, t(locale, 'agent.dream.captureRefineTargetNotFound'))

  if (options.signal?.aborted) throw new CaptureAbortedError(locale)

  const conn = await loadResolvedModelForSlot(db, masterKey, 'organize', undefined, locale)
  if (!conn) {
    throw new MemoryError(400, t(locale, 'agent.dream.chatModelDisabled'))
  }

  if (options.signal?.aborted) throw new CaptureAbortedError(locale)

  const target = toCaptureCandidate(row, 1)
  const messages = buildRefineMessages({ text: input.text, target, locale })

  let rawContent: string
  try {
    const result = await chatComplete(conn, messages, {
      temperature: 0.1,
      jsonMode: true,
      stream: true,
      timeoutMs: REFINE_CHAT_TIMEOUT_MS,
      taskKind: 'organize',
      maxRetries: 0,
      ...(options.signal ? { signal: options.signal } : {}),
      callContext: {
        purpose: 'capture_refine',
        triggerSource: 'console',
        entryIds: [row.id],
        entryShortIds: [row.shortId],
      },
      locale,
    })
    rawContent = result.content
  } catch (err) {
    if (
      options.signal?.aborted ||
      (err instanceof ModelClientError && err.category === 'cancelled') ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      throw new CaptureAbortedError(locale)
    }
    if (
      (err instanceof ModelClientError && err.category === 'timeout') ||
      (err instanceof Error && err.name === 'TimeoutError')
    ) {
      throw new MemoryError(504, t(locale, 'agent.dream.chatTimeoutRetry'))
    }
    throw new MemoryError(
      502,
      t(locale, 'agent.dream.captureRefineFailed', {
        error: err instanceof Error ? err.message : String(err),
      }),
    )
  }

  if (options.signal?.aborted) throw new CaptureAbortedError(locale)

  const decision = parseRefineDecision(rawContent, locale)
  if (!decision) {
    throw new MemoryError(422, t(locale, 'agent.dream.captureRefineInvalidPlan'))
  }

  const resolved = resolveRefineDecision(target, decision, scope, locale)
  if (!resolved) {
    if (target.content.length > REFINE_PROMPT_CONTENT_LIMIT && decision.proposedContent !== null) {
      throw new MemoryError(422, t(locale, 'agent.dream.captureRefineTruncatedRewrite'))
    }
    throw new MemoryError(422, t(locale, 'agent.dream.captureRefineLocateFailed'))
  }

  return resolved
}

async function loadCaptureCandidates(
  db: Db,
  masterKey: MasterKey | null,
  scope: AccessScope,
  input: CapturePlanRequest,
  locale: Locale,
): Promise<CaptureCandidate[]> {
  let explicitTarget: EntryRow | null = null
  if (input.targetShortId) {
    const shortId = parseShortId(input.targetShortId)
    if (!shortId) throw new MemoryError(404, t(locale, 'agent.dream.captureTargetNotFound'))
    const [row] = await db
      .select()
      .from(entries)
      .where(and(eq(entries.shortId, shortId), eq(entries.kind, 'entry'), readableEntrySql(scope)))
      .limit(1)
    if (!row) throw new MemoryError(404, t(locale, 'agent.dream.captureTargetNotFound'))
    explicitTarget = row
  }

  const recalled = await recallEntries(db, masterKey, scope, input.text, {
    focus: synthesizeFocus(scope),
    limit: CAPTURE_RECALL_LIMIT,
    minScore: CAPTURE_RECALL_MIN_SCORE,
    includeLinks: false,
    locale,
    callContext: {
      purpose: 'recall_capture',
      triggerSource: 'console',
    },
  })
  const recalledScoreById = new Map(recalled.map((c) => [c.entryId, c.score]))

  const candidates: CaptureCandidate[] = []
  const seenIds = new Set<string>()

  if (explicitTarget) {
    seenIds.add(explicitTarget.id)
    candidates.push(
      toCaptureCandidate(explicitTarget, recalledScoreById.get(explicitTarget.id) ?? 1),
    )
  }

  const needRecallIds = recalled.map((c) => c.entryId).filter((id) => !seenIds.has(id))
  const recalledItems: { row: EntryRow; score: number }[] = []
  if (needRecallIds.length) {
    const recalledRows = await db
      .select()
      .from(entries)
      .where(
        and(inArray(entries.id, needRecallIds), eq(entries.kind, 'entry'), readableEntrySql(scope)),
      )
    const rowById = new Map(recalledRows.map((r) => [r.id, r]))
    for (const cand of recalled) {
      if (seenIds.has(cand.entryId)) continue
      const row = rowById.get(cand.entryId)
      if (!row) continue
      recalledItems.push({ row, score: cand.score })
    }
  }

  // 除显式目标外，将全部候选槽交给混合检索真实命中结果，不再强塞无关的全局常驻词条
  for (const item of recalledItems) {
    if (candidates.length >= CAPTURE_CANDIDATE_MAX) break
    if (seenIds.has(item.row.id)) continue
    seenIds.add(item.row.id)
    candidates.push(toCaptureCandidate(item.row, item.score))
  }

  return candidates.slice(0, CAPTURE_CANDIDATE_MAX)
}

export function classifyModelError(err: unknown, locale: Locale = DEFAULT_LOCALE): string {
  if (err instanceof ModelClientError) {
    if (err.category === 'length_limit') {
      return t(locale, 'agent.dream.captureModelLengthLimit')
    }
    if (err.category === 'timeout') {
      return t(locale, 'agent.dream.captureModelTimeout')
    }
  }
  if (err instanceof Error) {
    if (
      err.name === 'TimeoutError' ||
      err.name === 'AbortError' ||
      err.message.includes('超时') ||
      err.message.includes('逾時') ||
      /timed?\s*out/i.test(err.message)
    ) {
      return t(locale, 'agent.dream.captureModelTimeout')
    }
  }
  return t(locale, 'agent.dream.captureModelUnavailable')
}

export async function planCapture(
  db: Db,
  masterKey: MasterKey | null,
  scope: AccessScope,
  input: CapturePlanRequest,
  options: PlanCaptureOptions = {},
): Promise<CapturePlanResponse> {
  const locale = options.locale ?? (await safeLoadInstanceLocale(db))
  if (options.signal?.aborted) throw new CaptureAbortedError(locale)

  if (input.mode === 'refine') {
    return planRefineCapture(db, masterKey, scope, input, options, locale)
  }

  const candidates = await loadCaptureCandidates(db, masterKey, scope, input, locale)
  if (options.signal?.aborted) throw new CaptureAbortedError(locale)

  const fallbackProposedNew = buildDefaultProposedNew(input.text, locale)

  if (input.mode === 'append') {
    return buildManualPlan(input, candidates, fallbackProposedNew, null, locale)
  }

  let conn: ResolvedModelEndpoint | null
  try {
    conn = await loadResolvedModelForSlot(db, masterKey, 'fast', undefined, locale)
  } catch (err) {
    if (options.signal?.aborted) throw new CaptureAbortedError(locale)
    console.warn(
      '随手记读取对话模型配置失败，已切换为手动追加',
      err instanceof Error ? err.message : err,
    )
    return buildManualPlan(
      input,
      candidates,
      fallbackProposedNew,
      t(locale, 'agent.dream.captureModelConfigUnavailable'),
      locale,
    )
  }

  if (!conn) {
    return buildManualPlan(
      input,
      candidates,
      fallbackProposedNew,
      t(locale, 'agent.dream.captureModelNotConfigured'),
      locale,
    )
  }

  if (options.signal?.aborted) throw new CaptureAbortedError(locale)

  const messages = buildCaptureMessages({
    text: input.text,
    candidates,
    preferredTargetShortId: input.targetShortId ?? null,
    locale,
  })

  let rawContent: string
  try {
    const result = await chatComplete(conn, messages, {
      temperature: 0.1,
      jsonMode: true,
      timeoutMs: CAPTURE_CHAT_TIMEOUT_MS,
      taskKind: 'fast',
      maxRetries: 0,
      ...(options.signal ? { signal: options.signal } : {}),
      callContext: {
        purpose: 'capture_plan',
        triggerSource: 'console',
        ...(candidates.length
          ? {
              entryShortIds: candidates.map((c) => c.shortId),
            }
          : {}),
      },
      locale,
    })
    rawContent = result.content
  } catch (err) {
    if (options.signal?.aborted) throw new CaptureAbortedError(locale)
    console.warn(
      '随手记对话模型调用失败，已降级为手动追加',
      err instanceof Error ? err.message : err,
    )
    return buildManualPlan(
      input,
      candidates,
      fallbackProposedNew,
      classifyModelError(err, locale),
      locale,
    )
  }

  if (options.signal?.aborted) throw new CaptureAbortedError(locale)

  const decision = parseCaptureDecision(rawContent, locale)
  if (!decision) {
    return buildManualPlan(
      input,
      candidates,
      fallbackProposedNew,
      t(locale, 'agent.dream.captureInvalidPlan'),
      locale,
    )
  }

  const resolved = resolveCaptureDecision(input, candidates, decision, fallbackProposedNew, locale)
  if (!resolved) {
    return buildManualPlan(
      input,
      candidates,
      fallbackProposedNew,
      t(locale, 'agent.dream.captureInvalidTarget'),
      locale,
    )
  }

  return resolved
}
