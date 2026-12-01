import {
  DEFAULT_LOCALE,
  ENTRY_TITLE_MAX,
  EPISODE_SIGNAL_ITEM_MAX_CHARS,
  EPISODE_SIGNAL_ITEMS_MAX,
  type Locale,
} from '@kioku/contracts'

import type { Db } from '../db/client'
import { getEnvDefaultLocale, loadInstanceLocale, t } from '../i18n'
import { stripThinkTags, type ChatMessage } from '../models/client'
import { clipChars, inlineText, oneLine } from '../recall/text'

const MAX_TRANSCRIPT_CHARS = 12_000
const MAX_USER_CHARS = 1_000
const MAX_REPLY_CHARS = 300
const MAX_SUMMARY_CHARS = 800

export interface BufferedTurnItem {
  userText: string
  replyText: string
  sessionId?: string | undefined
}

export interface ParsedEpisodeSummary {
  title: string
  summary: string
  facts: string[]
  directives: string[]
}

export async function safeLoadInstanceLocale(db: Db): Promise<Locale> {
  return loadInstanceLocale(db).catch(() => getEnvDefaultLocale())
}

export function buildEpisodeMessages(
  turns: readonly BufferedTurnItem[],
  context: { projectSlug?: string; deviceKey?: string; deviceName?: string },
  locale: Locale = DEFAULT_LOCALE,
): ChatMessage[] {
  // 按最新轮次优先保留，总长不超过 MAX_TRANSCRIPT_CHARS
  const kept: Array<{ sessionId: string; block: string }> = []
  let chars = 0
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!
    const user = clipChars(inlineText(turn.userText), MAX_USER_CHARS)
    const reply = clipChars(inlineText(turn.replyText), MAX_REPLY_CHARS)
    const block = t(locale, 'agent.prompt.episodeTurn', { user, reply })
    if (chars + block.length + 2 > MAX_TRANSCRIPT_CHARS && kept.length > 0) break
    kept.unshift({ sessionId: turn.sessionId?.trim() ?? '', block })
    chars += block.length + 2
  }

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
  const header = headerParts.length ? `${headerParts.join(' · ')}\n\n` : ''

  return [
    { role: 'system', content: t(locale, 'agent.prompt.episodeSystem') },
    { role: 'user', content: `${header}${blocks.join('\n\n')}` },
  ]
}

export type EpisodeParseResult =
  | { status: 'summary'; data: ParsedEpisodeSummary }
  | { status: 'empty' }
  | { status: 'invalid'; reason: string }

function parseSignalList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const clean = clipChars(oneLine(item), EPISODE_SIGNAL_ITEM_MAX_CHARS).trim()
    const key = clean.toLowerCase()
    if (!clean || seen.has(key)) continue
    seen.add(key)
    out.push(clean)
    if (out.length >= EPISODE_SIGNAL_ITEMS_MAX) break
  }
  return out
}

export function evaluateEpisodeResponse(
  raw: string,
  locale: Locale = DEFAULT_LOCALE,
): EpisodeParseResult {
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
  const facts = parseSignalList(rec.facts)
  const directives = parseSignalList(rec.directives)
  let summary = clipChars(rec.summary.trim(), MAX_SUMMARY_CHARS)
  if (!summary && !facts.length && !directives.length) return { status: 'empty' }
  if (!summary) {
    summary = clipChars(
      [...directives, ...facts].join(t(locale, 'agent.dream.semiSep')),
      MAX_SUMMARY_CHARS,
    )
  }
  const title =
    typeof rec.title === 'string' && rec.title.trim()
      ? clipChars(inlineText(rec.title), ENTRY_TITLE_MAX)
      : clipChars(inlineText(summary), 48)
  return { status: 'summary', data: { title, summary, facts, directives } }
}

export function parseEpisodeSummary(
  raw: string,
  locale: Locale = DEFAULT_LOCALE,
): ParsedEpisodeSummary | null {
  const evaluated = evaluateEpisodeResponse(raw, locale)
  return evaluated.status === 'summary' ? evaluated.data : null
}
