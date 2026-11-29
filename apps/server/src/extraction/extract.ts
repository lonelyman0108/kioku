import { and, asc, eq, lte } from 'drizzle-orm'

import { resolveAllowedRealmsWithFocus } from '../access/scope'
import type { MasterKey } from '../crypto/keyring'
import type { Db } from '../db/client'
import { apiKeys, turnBuffer } from '../db/schema'
import type { EntryService } from '../memory/service'
import { chatComplete } from '../models/client'
import { loadResolvedModelForSlot } from '../models/store'
import type { BufferedBucket } from './buffer'
import { buildEpisodeMessages, evaluateEpisodeResponse } from './prompt'
import { buildSemanticRepairMessages } from './dreamPrompt'

export interface ExtractionOutcome {
  turns: number
  createdShortId: string | null
  skippedReason?: string
}

const TRIVIAL_SINGLE_TURN_MIN_EFFECTIVE_CHARS = 8
const TRIVIAL_ACK_REPLY_MAX_NON_WS_CHARS = 80
const TRIVIAL_NON_MEANINGFUL_RE = /[\s\p{P}\p{S}]+/gu
const TRIVIAL_OUTER_PUNCT_RE = /^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu
const TRIVIAL_ACK_UNIT =
  '(?:thank\\s+you|got\\s+it|go\\s+ahead|no\\s+problem|sounds\\s+good|all\\s+good|looks\\s+good|makes\\s+sense|好的|好呀|好吧|好嘞|好哒|好|行吧|行|嗯+|哦+|噢+|啊+|收到|明白了|明白|了解|知道了|可以|没问题|谢谢你|谢谢|多谢|感谢|辛苦了|辛苦|不客气|拜拜|再见|请继续|继续吧|继续|你好|您好|嗨|哈喽|在吗|测试|okay|ok|yes|yep|yeah|yup|no|nope|sure|thanks|thx|ty|continue|hi|hello|hey|ping|test|lgtm|cool|nice|great|done)'
const TRIVIAL_ACK_SEP = '[\\s,.!?;:~\'"`()\\[\\]{}，。！？；：、～…·—\\-_/\\\\]+'
const TRIVIAL_ACK_TEXT_RE = new RegExp(
  `^${TRIVIAL_ACK_UNIT}(?:${TRIVIAL_ACK_SEP}${TRIVIAL_ACK_UNIT}){0,3}$`,
  'i',
)
const SUBSTANTIVE_REPLY_HINT_RE = /```|:\/\/|\[\[m-[2-9a-hjkmnp-tv-z]{6,8}|\{\{cred:/i

function countEffectiveChars(text: string): number {
  return text.replace(TRIVIAL_NON_MEANINGFUL_RE, '').length
}

function isPureAckOrGreetingText(text: string): boolean {
  const cleaned = text.trim().replace(TRIVIAL_OUTER_PUNCT_RE, '').replace(/\s+/g, ' ')
  if (!cleaned) return true
  return TRIVIAL_ACK_TEXT_RE.test(cleaned)
}

// 聚批结算时若全桶仅含 1 轮且属极短无信息或纯确认/寒暄对话，则直接跳过以节省模型调用
export function isTrivialSingleTurnBucket(
  rows: readonly { userText: string; replyText: string }[],
): boolean {
  if (rows.length !== 1) return false
  const turn = rows[0]!
  const userEffective = countEffectiveChars(turn.userText)
  const replyEffective = countEffectiveChars(turn.replyText)
  if (userEffective + replyEffective < TRIVIAL_SINGLE_TURN_MIN_EFFECTIVE_CHARS) {
    return true
  }
  if (isPureAckOrGreetingText(turn.userText)) {
    const replyNonWs = turn.replyText.replace(/\s+/g, '').length
    if (
      replyNonWs < TRIVIAL_ACK_REPLY_MAX_NON_WS_CHARS &&
      !SUBSTANTIVE_REPLY_HINT_RE.test(turn.replyText)
    ) {
      return true
    }
  }
  return false
}

// 从指定 (device_key, project_slug) 缓冲桶生成一条会话摘要（episode），并清理已消费轮次
export async function extractEpisodeBatch(
  db: Db,
  masterKey: MasterKey | null,
  entryService: EntryService,
  bucket: BufferedBucket,
  signal?: AbortSignal,
  jobId?: string,
): Promise<ExtractionOutcome> {
  const conn = await loadResolvedModelForSlot(db, masterKey, 'fast')
  if (!conn) return { turns: 0, createdShortId: null, skippedReason: 'no_chat_model' }

  const rows = await db
    .select()
    .from(turnBuffer)
    .where(
      and(
        eq(turnBuffer.deviceKey, bucket.deviceKey),
        eq(turnBuffer.projectSlug, bucket.projectSlug),
      ),
    )
    .orderBy(asc(turnBuffer.id))

  if (!rows.length) return { turns: 0, createdShortId: null, skippedReason: 'empty' }

  const lastRow = rows.at(-1)!
  if (isTrivialSingleTurnBucket(rows)) {
    await db
      .delete(turnBuffer)
      .where(
        and(
          eq(turnBuffer.deviceKey, bucket.deviceKey),
          eq(turnBuffer.projectSlug, bucket.projectSlug),
          lte(turnBuffer.id, lastRow.id),
        ),
      )
    return { turns: rows.length, createdShortId: null, skippedReason: 'trivial_turn' }
  }

  // 按原密钥 ID 读取终端名、环境、焦点场域与场域边界（不过滤 revokedAt），避免密钥在去抖窗口内轮换或吊销时丢失终端身份与场域隔离
  const [keyRow] = await db
    .select({
      name: apiKeys.name,
      envs: apiKeys.envs,
      allowedRealms: apiKeys.allowedRealms,
      focusRealms: apiKeys.focusRealms,
    })
    .from(apiKeys)
    .where(eq(apiKeys.id, lastRow.keyId))
    .limit(1)

  if (!keyRow) {
    await db
      .delete(turnBuffer)
      .where(
        and(
          eq(turnBuffer.deviceKey, bucket.deviceKey),
          eq(turnBuffer.projectSlug, bucket.projectSlug),
          lte(turnBuffer.id, lastRow.id),
        ),
      )
    return { turns: rows.length, createdShortId: null, skippedReason: 'key_missing' }
  }

  const deviceName = keyRow.name?.trim() ?? ''
  const messages = buildEpisodeMessages(rows, {
    ...(bucket.projectSlug ? { projectSlug: bucket.projectSlug } : {}),
    ...(bucket.deviceKey ? { deviceKey: bucket.deviceKey } : {}),
    ...(deviceName ? { deviceName } : {}),
  })

  const baseCallContext = {
    purpose: 'extract_episode' as const,
    triggerSource: 'agent_lifecycle' as const,
    apiKeyId: lastRow.keyId,
    ...(jobId ? { jobId } : {}),
  }

  const result = await chatComplete(conn, messages, {
    temperature: 0.2,
    jsonMode: true,
    stream: true,
    timeoutMs: 90_000,
    taskKind: 'fast',
    maxRetries: 0,
    ...(signal ? { signal } : {}),
    callContext: baseCallContext,
  })
  let evaluated = evaluateEpisodeResponse(result.content)
  if (evaluated.status === 'invalid' && !signal?.aborted) {
    const repairMessages = buildSemanticRepairMessages(
      messages,
      `上次输出解析失败（${evaluated.reason}）。请严格只输出单个合法 JSON 对象：{"title":"简短标题","summary":"摘要","facts":[],"directives":[]}；若无可记录结论则输出 {"title":"","summary":"","facts":[],"directives":[]}。`,
    )
    const retryResult = await chatComplete(conn, repairMessages, {
      temperature: 0,
      jsonMode: true,
      stream: true,
      timeoutMs: 90_000,
      taskKind: 'fast',
      maxRetries: 0,
      ...(signal ? { signal } : {}),
      callContext: { ...baseCallContext, subStage: 'repair_json' },
    })
    evaluated = evaluateEpisodeResponse(retryResult.content)
  }

  // 解析仍失败时保留 turn_buffer 并抛错交由队列重试，避免丢弃未消费对话轮次
  if (evaluated.status === 'invalid') {
    throw new Error(`会话摘要模型输出无效：${evaluated.reason}`)
  }

  await db
    .delete(turnBuffer)
    .where(
      and(
        eq(turnBuffer.deviceKey, bucket.deviceKey),
        eq(turnBuffer.projectSlug, bucket.projectSlug),
        lte(turnBuffer.id, lastRow.id),
      ),
    )

  if (evaluated.status === 'empty') {
    return { turns: rows.length, createdShortId: null, skippedReason: 'no_summary' }
  }

  const hasSignals = evaluated.data.facts.length > 0 || evaluated.data.directives.length > 0
  const created = await entryService.writeEpisode({
    title: evaluated.data.title,
    content: evaluated.data.summary,
    deviceKey: bucket.deviceKey,
    projectSlug: bucket.projectSlug,
    envs: keyRow.envs,
    realms: resolveAllowedRealmsWithFocus(keyRow.allowedRealms, keyRow.focusRealms),
    projects: bucket.projectSlug ? [bucket.projectSlug] : [],
    ...(hasSignals
      ? {
          facts: evaluated.data.facts,
          directives: evaluated.data.directives,
        }
      : {}),
  })

  return { turns: rows.length, createdShortId: created.shortId }
}
