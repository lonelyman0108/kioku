import {
  DEFAULT_LOCALE,
  ENTRY_TITLE_MAX,
  EPISODE_SIGNAL_ITEM_MAX_CHARS,
  EPISODE_SIGNAL_ITEMS_MAX,
  isShortId,
  normalizeShortId,
  type Locale,
} from '@kioku/contracts'

import { scrubAutoCaptureText } from '../credential/secretScrubber'
import type { Db } from '../db/client'
import { getEnvDefaultLocale, loadInstanceLocale, t } from '../i18n'
import { stripThinkTags, type ChatMessage } from '../models/client'
import { clipChars, clipHeadTail, inlineText, oneLine } from '../recall/text'

export const MAX_TRANSCRIPT_CHARS = 12_000
export const MIN_USER_CHARS = 1_000
export const MAX_USER_CHARS = 2_400
export const USER_HEAD_RATIO = 0.65
export const MIN_REPLY_CHARS = 300
export const MAX_REPLY_CHARS = 600
// 提示词要求模型将摘要控制在 500 字以内；解析层放宽至 800 字作容错上限，避免轻微超长被截断成残句
export const MAX_SUMMARY_CHARS = 800
const MAX_USED_SHORT_IDS = 24
const RECALLED_TITLE_MAX_CHARS = 80

export interface BufferedTurnItem {
  userText: string
  replyText: string
  sessionId?: string | undefined
}

export interface RecalledEntryPromptItem {
  shortId: string
  title: string
}

export interface EpisodePromptContext {
  projectSlug?: string | undefined
  deviceKey?: string | undefined
  deviceName?: string | undefined
  recalledEntries?: readonly RecalledEntryPromptItem[] | undefined
}

export interface RollingEpisodeAnchorPrompt {
  title: string
  summary: string
  facts: readonly string[]
  directives: readonly string[]
}

export interface ParsedEpisodeSummary {
  title: string
  summary: string
  facts: string[]
  directives: string[]
  usedShortIds?: string[]
}

export async function safeLoadInstanceLocale(db: Db): Promise<Locale> {
  return loadInstanceLocale(db).catch(() => getEnvDefaultLocale())
}

function buildContextHeader(context: EpisodePromptContext, locale: Locale): string {
  const headerParts: string[] = []
  const projectSlug = context.projectSlug?.trim() ?? ''
  if (projectSlug) {
    headerParts.push(t(locale, 'agent.prompt.episodeHeaderProject', { slug: projectSlug }))
  }
  const deviceKey = context.deviceKey?.trim() ?? ''
  const deviceName = context.deviceName?.trim() ?? ''
  if (deviceKey && deviceName && deviceName !== deviceKey) {
    headerParts.push(
      t(locale, 'agent.prompt.episodeHeaderDeviceNamed', { key: deviceKey, name: deviceName }),
    )
  } else if (deviceKey) {
    headerParts.push(t(locale, 'agent.prompt.episodeHeaderDevice', { key: deviceKey }))
  } else if (deviceName) {
    headerParts.push(t(locale, 'agent.prompt.episodeHeaderTerminal', { name: deviceName }))
  }
  return headerParts.length ? `${headerParts.join(' · ')}\n\n` : ''
}

function buildRecalledBlock(
  recalledEntries: readonly RecalledEntryPromptItem[] | undefined,
  locale: Locale,
): string {
  if (!recalledEntries?.length) return ''
  const lines = [t(locale, 'agent.prompt.episodeRecalledHeading')]
  for (const item of recalledEntries) {
    const title = clipChars(inlineText(item.title), RECALLED_TITLE_MAX_CHARS)
    lines.push(title ? `- [${item.shortId}] ${title}` : `- [${item.shortId}]`)
  }
  return `${lines.join('\n')}\n\n`
}

// 水位均衡分配剩余字符预算：优先满足需求较小的槽位（长回复或中长用户输入），余量均分并将整数余数按较新槽位稳定补齐
export function allocateAdaptiveSlotExtras(
  needs: readonly number[],
  extraBudget: number,
): number[] {
  const grants = new Array<number>(needs.length).fill(0)
  let remainingBudget = Math.max(0, Math.floor(extraBudget))
  if (remainingBudget <= 0 || needs.length === 0) return grants

  const active = needs
    .map((need, idx) => ({ idx, need: Math.max(0, Math.floor(need)) }))
    .filter((slot) => slot.need > 0)
    .sort((a, b) => a.need - b.need || a.idx - b.idx)

  for (let i = 0; i < active.length && remainingBudget > 0; i++) {
    const remainingSlots = active.length - i
    const fairShare = Math.floor(remainingBudget / remainingSlots)
    const slot = active[i]!
    if (slot.need <= fairShare) {
      grants[slot.idx] = slot.need
      remainingBudget -= slot.need
    } else {
      const remainder = remainingBudget - fairShare * remainingSlots
      const tailOrder = active.slice(i).sort((a, b) => b.idx - a.idx)
      for (let j = 0; j < tailOrder.length; j++) {
        grants[tailOrder[j]!.idx] = fairShare + (j < remainder ? 1 : 0)
      }
      break
    }
  }
  return grants
}

// 在不超过码点上限与 UTF-16 长度上限的前提下保留最大头尾片段，防止尾部非 BMP 代理对拉长保底窗口而额外挤掉轮次
function clipHeadTailWithinUtf16(
  text: string,
  maxCodePoints: number,
  headRatio: number,
  maxUtf16: number,
): string {
  const initial = clipHeadTail(text, maxCodePoints, headRatio)
  if (initial.length <= maxUtf16) return initial
  let lo = 0
  let hi = Math.min(maxCodePoints, [...text].length) - 1
  let best = ''
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2)
    const candidate = mid > 0 ? clipHeadTail(text, mid, headRatio) : ''
    if (candidate.length <= maxUtf16) {
      best = candidate
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return best
}

function buildSessionMarkedBlocks(
  kept: readonly { sessionId: string; block: string }[],
  locale: Locale,
): string[] {
  // 同桶混入多个 sessionId 时显式标注会话边界，交替出现的同一会话沿用原编号，空白 sessionId 单独标注
  const distinctSessions = new Set(kept.map((item) => item.sessionId).filter(Boolean))
  const blocks: string[] = []
  if (distinctSessions.size > 1) {
    const sessionNumbers = new Map<string, number>()
    let lastSession: string | null = null
    for (const item of kept) {
      if (item.sessionId !== lastSession) {
        lastSession = item.sessionId
        if (!item.sessionId) {
          blocks.push(t(locale, 'agent.prompt.episodeSessionUnknown'))
        } else {
          let num = sessionNumbers.get(item.sessionId)
          if (num === undefined) {
            num = sessionNumbers.size + 1
            sessionNumbers.set(item.sessionId, num)
          }
          blocks.push(t(locale, 'agent.prompt.episodeSessionNum', { num }))
        }
      }
      blocks.push(item.block)
    }
  } else {
    for (const item of kept) blocks.push(item.block)
  }
  return blocks
}

function computeSessionMarkerOverhead(
  window: readonly { sessionId: string }[],
  locale: Locale,
): number {
  const distinctSessions = new Set(window.map((item) => item.sessionId).filter(Boolean))
  if (distinctSessions.size <= 1) return 0
  const sessionNumbers = new Map<string, number>()
  let lastSession: string | null = null
  let overhead = 0
  for (const item of window) {
    if (item.sessionId !== lastSession) {
      lastSession = item.sessionId
      let marker: string
      if (!item.sessionId) {
        marker = t(locale, 'agent.prompt.episodeSessionUnknown')
      } else {
        let num = sessionNumbers.get(item.sessionId)
        if (num === undefined) {
          num = sessionNumbers.size + 1
          sessionNumbers.set(item.sessionId, num)
        }
        marker = t(locale, 'agent.prompt.episodeSessionNum', { num })
      }
      overhead += marker.length + 2
    }
  }
  return overhead
}

function packRecentTurns(
  turns: readonly BufferedTurnItem[],
  budgetChars: number,
  locale: Locale,
  includeSessionMarkers = false,
): Array<{ sessionId: string; block: string }> {
  interface WindowTurn {
    sessionId: string
    rawUser: string
    userCodePoints: number
    minUser: string
    minUserCodePoints: number
    rawReply: string
    replyCodePoints: number
    minReply: string
    minBlock: string
  }

  // 第一阶段严格按 1,000 字用户输入（UTF-16 成本不高于纯前缀截断）与 300 字回复保底锁定最新轮次窗口，
  // 精确核算 n-1 个分隔符与多会话边界标记成本，确保零额外丢轮且不超预算
  const window: WindowTurn[] = []
  let minBlocksLength = 0
  let markerChars = 0
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!
    const sessionId = turn.sessionId?.trim() ?? ''
    const rawUser = inlineText(turn.userText)
    const userCodePoints = [...rawUser].length
    const legacyFloorUtf16 = clipChars(rawUser, MIN_USER_CHARS).length
    const minUser = clipHeadTailWithinUtf16(
      rawUser,
      MIN_USER_CHARS,
      USER_HEAD_RATIO,
      legacyFloorUtf16,
    )
    const minUserCodePoints = [...minUser].length
    const rawReply = inlineText(turn.replyText)
    const replyCodePoints = [...rawReply].length
    const minReply = clipHeadTail(rawReply, MIN_REPLY_CHARS)
    const minBlock = t(locale, 'agent.prompt.episodeTurn', { user: minUser, reply: minReply })

    const nextWindowLength = window.length + 1
    const nextBlocksLength = minBlocksLength + minBlock.length
    const nextJoinSeparators = Math.max(0, nextWindowLength - 1) * 2
    const nextMarkerChars = includeSessionMarkers
      ? computeSessionMarkerOverhead([{ sessionId }, ...window], locale)
      : 0
    if (
      nextBlocksLength + nextJoinSeparators + nextMarkerChars > budgetChars &&
      window.length > 0
    ) {
      break
    }

    window.unshift({
      sessionId,
      rawUser,
      userCodePoints,
      minUser,
      minUserCodePoints,
      rawReply,
      replyCodePoints,
      minReply,
      minBlock,
    })
    minBlocksLength = nextBlocksLength
    markerChars = nextMarkerChars
  }

  if (window.length === 0) return []

  // 第二阶段将窗口内剩余预算在长用户输入（上限 2,400，保留 65% 头部）与长回复（上限 600，保留 20% 头部）间自适应水位分配
  const needs: number[] = []
  let totalNeed = 0
  for (const item of window) {
    const userNeed = Math.max(
      0,
      Math.min(MAX_USER_CHARS, item.userCodePoints) - item.minUserCodePoints,
    )
    const replyNeed = Math.max(0, Math.min(MAX_REPLY_CHARS, item.replyCodePoints) - MIN_REPLY_CHARS)
    needs.push(userNeed, replyNeed)
    totalNeed += userNeed + replyNeed
  }

  const joinSeparators = Math.max(0, window.length - 1) * 2
  const stage1JoinedLength = minBlocksLength + joinSeparators + markerChars
  const maxExtra = budgetChars - stage1JoinedLength
  if (totalNeed <= 0 || maxExtra <= 0) {
    return window.map((item) => ({ sessionId: item.sessionId, block: item.minBlock }))
  }

  let candidateExtra = Math.min(totalNeed, maxExtra)
  for (let attempt = 0; attempt < 4 && candidateExtra > 0; attempt++) {
    const grants = allocateAdaptiveSlotExtras(needs, candidateExtra)
    const grantedTotal = grants.reduce((acc, g) => acc + g, 0)
    if (grantedTotal <= 0) break

    const expanded: Array<{ sessionId: string; block: string }> = []
    let expandedBlocksLength = 0
    for (let i = 0; i < window.length; i++) {
      const item = window[i]!
      const userGrant = grants[i * 2]!
      const replyGrant = grants[i * 2 + 1]!
      const block =
        userGrant === 0 && replyGrant === 0
          ? item.minBlock
          : t(locale, 'agent.prompt.episodeTurn', {
              user:
                userGrant > 0
                  ? clipHeadTail(item.rawUser, item.minUserCodePoints + userGrant, USER_HEAD_RATIO)
                  : item.minUser,
              reply:
                replyGrant > 0
                  ? clipHeadTail(item.rawReply, MIN_REPLY_CHARS + replyGrant)
                  : item.minReply,
            })
      expandedBlocksLength += block.length
      expanded.push({ sessionId: item.sessionId, block })
    }

    const expandedJoinedLength = expandedBlocksLength + joinSeparators + markerChars
    if (expandedJoinedLength <= budgetChars) {
      return expanded
    }

    // 含非 BMP 代理对导致 UTF-16 长度超预算时，按实际膨胀比例保守回缩配额，仍超则回退保底窗口
    const actualGrowth = expandedJoinedLength - stage1JoinedLength
    const scaled =
      actualGrowth > 0 ? Math.floor((grantedTotal * maxExtra) / actualGrowth) : candidateExtra - 1
    const nextExtra = Math.min(grantedTotal - 1, scaled)
    if (nextExtra <= 0 || nextExtra >= candidateExtra) break
    candidateExtra = nextExtra
  }

  return window.map((item) => ({ sessionId: item.sessionId, block: item.minBlock }))
}

export function buildEpisodeMessages(
  turns: readonly BufferedTurnItem[],
  context: EpisodePromptContext,
  locale: Locale = DEFAULT_LOCALE,
): ChatMessage[] {
  const header = buildContextHeader(context, locale)
  const recalledBlock = buildRecalledBlock(context.recalledEntries, locale)
  const prefix = `${header}${recalledBlock}`
  const turnBudget = Math.max(2_000, MAX_TRANSCRIPT_CHARS - prefix.length)
  // 按最新轮次优先保留，总长不超过 MAX_TRANSCRIPT_CHARS
  const kept = packRecentTurns(turns, turnBudget, locale, true)
  const blocks = buildSessionMarkedBlocks(kept, locale)

  const baseSystem = t(locale, 'agent.prompt.episodeSystem')
  const system = recalledBlock
    ? `${baseSystem}\n${t(locale, 'agent.prompt.episodeAttributionRule')}`
    : baseSystem

  return [
    { role: 'system', content: system },
    { role: 'user', content: `${prefix}${blocks.join('\n\n')}` },
  ]
}

// 构造同会话滚动重写提示词：将已有摘要与新增轮次一并交给快速模型整体重写压缩，避免尾部流水账追加
export function buildRollingEpisodeMessages(
  anchor: RollingEpisodeAnchorPrompt,
  turns: readonly BufferedTurnItem[],
  context: EpisodePromptContext,
  locale: Locale = DEFAULT_LOCALE,
): ChatMessage[] {
  const sep = t(locale, 'agent.dream.semiSep')
  const existingLines: string[] = [
    t(locale, 'agent.prompt.episodeRollingExistingHeading'),
    t(locale, 'agent.prompt.episodeRollingExistingTitle', {
      title: clipChars(inlineText(anchor.title), ENTRY_TITLE_MAX),
    }),
    t(locale, 'agent.prompt.episodeRollingExistingSummary', {
      summary: clipChars(anchor.summary.trim(), MAX_SUMMARY_CHARS),
    }),
  ]
  if (anchor.facts.length > 0) {
    existingLines.push(
      t(locale, 'agent.prompt.episodeRollingExistingFacts', {
        items: anchor.facts.join(sep),
      }),
    )
  }
  if (anchor.directives.length > 0) {
    existingLines.push(
      t(locale, 'agent.prompt.episodeRollingExistingDirectives', {
        items: anchor.directives.join(sep),
      }),
    )
  }

  const header = buildContextHeader(context, locale)
  const recalledBlock = buildRecalledBlock(context.recalledEntries, locale)
  const existingBlock = existingLines.join('\n')
  const turnsHeading = t(locale, 'agent.prompt.episodeRollingNewTurnsHeading')
  const prefix = `${header}${existingBlock}\n\n${recalledBlock}${turnsHeading}\n\n`
  const remainingBudget = Math.max(2_000, MAX_TRANSCRIPT_CHARS - prefix.length)
  const kept = packRecentTurns(turns, remainingBudget, locale)

  const baseSystem = t(locale, 'agent.prompt.episodeRollingSystem')
  const system = recalledBlock
    ? `${baseSystem}\n${t(locale, 'agent.prompt.episodeAttributionRule')}`
    : baseSystem

  return [
    { role: 'system', content: system },
    { role: 'user', content: `${prefix}${kept.map((item) => item.block).join('\n\n')}` },
  ]
}

export type EpisodeParseResult =
  | { status: 'summary'; data: ParsedEpisodeSummary }
  | { status: 'empty'; usedShortIds?: string[] }
  | { status: 'invalid'; reason: string }

function cleanUsedShortIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const normalized = normalizeShortId(item)
    if (!isShortId(normalized) || seen.has(normalized)) continue
    seen.add(normalized)
    out.push(normalized)
    if (out.length >= MAX_USED_SHORT_IDS) break
  }
  return out
}

export const REDACTED_ONLY_SIGNAL_RE =
  /^(?:\[REDACTED_(?:CREDENTIAL|SECRET)\]|[\s\p{P}\p{S}\p{Cc}])+$/u

export function isRedactedOnlyText(text: string): boolean {
  const trimmed = text.trim()
  return !trimmed || REDACTED_ONLY_SIGNAL_RE.test(trimmed)
}

export function cleanEpisodeSignalList(
  raw: unknown,
  options?: { scrubSecrets?: boolean },
): string[] {
  if (!Array.isArray(raw)) return []
  const scrub = options?.scrubSecrets === true
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    // 先对未截断原文完成脱敏并剔除控制字符后再过滤纯占位符项，避免跨边界截断或控制字符导致漏洗/逃逸
    const prepared = scrub ? scrubAutoCaptureText(item) : item
    const normalized = oneLine(prepared)
    if (!normalized || (scrub && isRedactedOnlyText(normalized))) continue
    const clean = clipChars(normalized, EPISODE_SIGNAL_ITEM_MAX_CHARS).trim()
    const key = clean.toLowerCase()
    if (!clean || seen.has(key)) continue
    seen.add(key)
    out.push(clean)
    if (out.length >= EPISODE_SIGNAL_ITEMS_MAX) break
  }
  return out
}

export function scrubEpisodeSignalList(items: readonly string[]): string[] {
  return cleanEpisodeSignalList(items, { scrubSecrets: true })
}

export function evaluateEpisodeResponse(
  raw: string,
  locale: Locale = DEFAULT_LOCALE,
  options?: { scrubSecrets?: boolean },
): EpisodeParseResult {
  const scrub = options?.scrubSecrets === true
  const cleaned = stripThinkTags(raw)
  const first = cleaned.indexOf('{')
  const last = cleaned.lastIndexOf('}')
  if (first < 0 || last <= first) {
    return { status: 'invalid', reason: t(locale, 'agent.dream.parseInvalidJson') }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(cleaned.slice(first, last + 1))
  } catch {
    return { status: 'invalid', reason: t(locale, 'agent.dream.parseJsonFailed') }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { status: 'invalid', reason: t(locale, 'agent.dream.parseNotJsonObject') }
  }
  const rec = parsed as Record<string, unknown>
  if (typeof rec.summary !== 'string') {
    return { status: 'invalid', reason: t(locale, 'agent.dream.parseMissingSummary') }
  }
  const facts = cleanEpisodeSignalList(rec.facts, { scrubSecrets: scrub })
  const directives = cleanEpisodeSignalList(rec.directives, { scrubSecrets: scrub })
  const usedShortIds = cleanUsedShortIds(rec.used_short_ids ?? rec.usedShortIds)
  const rawSummary = scrub ? scrubAutoCaptureText(rec.summary) : rec.summary
  const filteredSummary = scrub && isRedactedOnlyText(rawSummary) ? '' : rawSummary.trim()
  let summary = clipChars(filteredSummary, MAX_SUMMARY_CHARS).trim()
  if (!summary && !facts.length && !directives.length) {
    return usedShortIds.length ? { status: 'empty', usedShortIds } : { status: 'empty' }
  }
  if (!summary) {
    summary = clipChars(
      [...directives, ...facts].join(t(locale, 'agent.dream.semiSep')),
      MAX_SUMMARY_CHARS,
    )
  }
  const rawTitle =
    typeof rec.title === 'string' ? (scrub ? scrubAutoCaptureText(rec.title) : rec.title) : ''
  const normalizedTitle = inlineText(rawTitle)
  const filteredTitle = scrub && isRedactedOnlyText(normalizedTitle) ? '' : normalizedTitle
  const title = filteredTitle
    ? clipChars(filteredTitle, ENTRY_TITLE_MAX)
    : clipChars(inlineText(summary), 48)
  return {
    status: 'summary',
    data: {
      title,
      summary,
      facts,
      directives,
      ...(usedShortIds.length ? { usedShortIds } : {}),
    },
  }
}
