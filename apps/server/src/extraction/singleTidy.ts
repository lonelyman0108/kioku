import {
  checkCaptureIntegrity,
  normalizeShortId,
  normalizeSlugList,
  type HygieneSweepFixKind,
  type Locale,
  type SingleTidyPreviewResponse,
} from '@kioku/contracts'
import { and, asc, eq, isNull } from 'drizzle-orm'

import { stillValidSql } from '../access/scope'
import type { MasterKey } from '../crypto/keyring'
import type { Db } from '../db/client'
import { entries } from '../db/schema'
import { getEnvDefaultLocale, t } from '../i18n'
import { MemoryError } from '../memory/errors'
import { buildUniqueSlugIndex, computeDeterministicFixes } from '../memory/hygieneSweep'
import { chatComplete } from '../models/client'
import { loadResolvedChatSlots, markTidyCheckedVersion } from '../models/store'
import { CaptureAbortedError } from './capture'
import { toPromptItem } from './dream'
import { buildSemanticRepairMessages, buildTidyMessages, evaluateTidyResponse } from './dreamPrompt'
import { safeLoadInstanceLocale } from './prompt'
import { mergeSecretWarnings, scanDeterministicWarnings } from './secretScan'

const SINGLE_TIDY_CONTENT_LIMIT = 16_000
const SINGLE_TIDY_TIMEOUT_MS = 240_000

export type SingleTidyStage = 'preclean' | 'llm' | 'verify'

export interface PreviewSingleTidyOptions {
  signal?: AbortSignal | undefined
  onStage?: ((stage: SingleTidyStage, message: string) => void) | undefined
  locale?: Locale | undefined
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  return err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')
}

function buildRepairFeedback(
  evaluated: {
    reason: string
    missingLinks?: string[] | undefined
    missingCreds?: string[] | undefined
  },
  locale: Locale,
): string {
  const missing = [...(evaluated.missingLinks ?? []), ...(evaluated.missingCreds ?? [])]
  if (missing.length) {
    return t(locale, 'agent.prompt.repairTidyMissingRefsFeedback', {
      refs: missing.join(t(locale, 'agent.dream.listSep')),
    })
  }
  return t(locale, 'agent.prompt.repairTidyInvalidFeedback', { reason: evaluated.reason })
}

// 主动单条快速规范预览：跳过静态正则门槛与全局 dream 锁，先做内存确定性预清洗，再调用对话模型生成规范方案
export async function previewSingleTidy(
  db: Db,
  masterKey: MasterKey | null,
  rawShortId: string,
  options: PreviewSingleTidyOptions = {},
): Promise<SingleTidyPreviewResponse> {
  const earlyLocale = options.locale ?? getEnvDefaultLocale()
  const shortId = normalizeShortId(rawShortId)
  const [target] = await db
    .select()
    .from(entries)
    .where(and(eq(entries.shortId, shortId), isNull(entries.deletedAt)))
    .limit(1)
  if (!target) throw new MemoryError(404, t(earlyLocale, 'agent.dream.entryNotFoundOrDeleted'))
  if (target.kind !== 'entry') {
    throw new MemoryError(400, t(earlyLocale, 'agent.dream.singleTidyEpisodeUnsupported'))
  }
  if (target.content.length > SINGLE_TIDY_CONTENT_LIMIT) {
    throw new MemoryError(
      400,
      t(earlyLocale, 'agent.dream.singleTidyTooLong', { limit: SINGLE_TIDY_CONTENT_LIMIT }),
    )
  }

  const slots = await loadResolvedChatSlots(db, masterKey, undefined, earlyLocale)
  const conn = slots.organize
  if (!conn) throw new MemoryError(400, t(earlyLocale, 'agent.dream.chatModelDisabled'))
  const repairConn = slots.fast ?? conn

  options.onStage?.('preclean', t(earlyLocale, 'agent.dream.singleTidyStagePreclean'))
  if (options.signal?.aborted) throw new CaptureAbortedError(earlyLocale)

  const activeTargets = await db
    .select({
      id: entries.id,
      shortId: entries.shortId,
      title: entries.title,
      realms: entries.realms,
      topics: entries.topics,
      projects: entries.projects,
    })
    .from(entries)
    .where(and(eq(entries.kind, 'entry'), isNull(entries.deletedAt), stillValidSql()))
    .orderBy(asc(entries.shortId))

  const locale = options.locale ?? (await safeLoadInstanceLocale(db))
  const slugIndex = buildUniqueSlugIndex(activeTargets)
  const deterministic = computeDeterministicFixes(target, slugIndex)
  const preCleanedFixes: HygieneSweepFixKind[] = deterministic?.candidate.fixes ?? []
  const preCleanedContent = deterministic?.nextContent ?? target.content

  // 统计当前库内出现 ≥ 2 次的高频主题（Top 40），供模型优先复用
  const topicCounts = new Map<string, number>()
  for (const row of activeTargets) {
    for (const tag of normalizeSlugList(row.topics)) {
      topicCounts.set(tag, (topicCounts.get(tag) ?? 0) + 1)
    }
  }
  const frequentTopics = [...topicCounts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, 40)
    .map(([tag]) => tag)

  options.onStage?.('llm', t(locale, 'agent.dream.singleTidyStageLlm'))
  if (options.signal?.aborted) throw new CaptureAbortedError(locale)

  const preCleanedRow = { ...target, content: preCleanedContent }
  const promptItem = toPromptItem(preCleanedRow, SINGLE_TIDY_CONTENT_LIMIT)
  const tidyMessages = buildTidyMessages(promptItem, frequentTopics, locale)

  const tidyCallContext = {
    purpose: 'single_tidy' as const,
    triggerSource: 'console' as const,
    entryIds: [target.id],
    entryShortIds: [target.shortId],
  }

  let rawContent: string
  try {
    const res = await chatComplete(conn, tidyMessages, {
      temperature: 0.1,
      jsonMode: true,
      timeoutMs: SINGLE_TIDY_TIMEOUT_MS,
      stream: true,
      taskKind: 'organize',
      maxRetries: 1,
      ...(options.signal ? { signal: options.signal } : {}),
      callContext: tidyCallContext,
      locale,
    })
    rawContent = res.content
  } catch (err) {
    if (isAbortError(err, options.signal)) throw new CaptureAbortedError(locale)
    throw new MemoryError(
      502,
      t(locale, 'agent.dream.singleTidyLlmFailed', {
        error: err instanceof Error ? err.message : String(err),
      }),
    )
  }

  options.onStage?.('verify', t(locale, 'agent.dream.singleTidyStageVerify'))
  let evaluated = evaluateTidyResponse(rawContent, promptItem, locale)
  if (evaluated.status === 'invalid') {
    if (options.signal?.aborted) throw new CaptureAbortedError(locale)
    options.onStage?.('llm', t(locale, 'agent.dream.singleTidyStageRepair'))
    try {
      const repairMessages = buildSemanticRepairMessages(
        tidyMessages,
        buildRepairFeedback(evaluated, locale),
        locale,
      )
      const repaired = await chatComplete(repairConn, repairMessages, {
        temperature: 0,
        jsonMode: true,
        timeoutMs: SINGLE_TIDY_TIMEOUT_MS,
        stream: true,
        taskKind: 'fast',
        maxRetries: 0,
        ...(options.signal ? { signal: options.signal } : {}),
        callContext: { ...tidyCallContext, subStage: 'repair_json' },
        locale,
      })
      options.onStage?.('verify', t(locale, 'agent.dream.singleTidyStageReverify'))
      evaluated = evaluateTidyResponse(repaired.content, promptItem, locale)
    } catch (err) {
      if (isAbortError(err, options.signal)) throw new CaptureAbortedError(locale)
      throw new MemoryError(
        502,
        t(locale, 'agent.dream.singleTidyRepairFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      )
    }
  }

  if (evaluated.status === 'invalid') {
    throw new MemoryError(422, evaluated.reason)
  }

  const hasPreCleanDiff = preCleanedContent !== target.content
  if (evaluated.status === 'not_needed' || evaluated.status === 'secrets_only') {
    const secretWarnings = mergeSecretWarnings(
      scanDeterministicWarnings(preCleanedContent, locale),
      evaluated.status === 'secrets_only' ? evaluated.secretWarnings : [],
      preCleanedContent,
    )
    if (!hasPreCleanDiff && preCleanedFixes.length === 0 && secretWarnings.length === 0) {
      if (options.signal?.aborted) throw new CaptureAbortedError(locale)
      if (typeof db.transaction === 'function') {
        await markTidyCheckedVersion(db, target.id, target.version)
      }
    }
    const integrity = checkCaptureIntegrity(target.content, preCleanedContent)
    return {
      shortId: target.shortId,
      baseVersion: target.version,
      needed: hasPreCleanDiff,
      reason: hasPreCleanDiff
        ? t(locale, 'agent.dream.singleTidyNotNeededPrecleaned')
        : secretWarnings.length > 0
          ? t(locale, 'agent.dream.singleTidySecretsFound')
          : t(locale, 'agent.dream.singleTidyNotNeededClean'),
      preCleanedFixes,
      before: {
        title: target.title,
        summary: target.summary,
        content: target.content,
        topics: target.topics,
        disclosure: target.disclosure,
      },
      proposed: {
        title: target.title,
        summary: target.summary,
        content: preCleanedContent,
        topics: target.topics,
        disclosure: target.disclosure,
        changeSummary: hasPreCleanDiff
          ? t(locale, 'agent.dream.singleTidyPrecleanChangeSummary')
          : '',
        archivedNotes: [],
      },
      integrity,
      ...(secretWarnings.length ? { secretWarnings } : {}),
    }
  }

  const prop = evaluated.proposal
  const finalTitle = prop.proposedTitle ?? target.title
  const finalSummary = prop.proposedSummary ?? target.summary
  const finalContent = prop.proposedContent ?? preCleanedContent
  const finalTopics = prop.proposedTopics ?? target.topics
  const finalDisclosure = prop.proposedDisclosure ?? target.disclosure
  const integrity = checkCaptureIntegrity(target.content, finalContent)
  if (integrity.missingLinks.length > 0 || integrity.missingCreds.length > 0) {
    const refs = [...integrity.missingLinks, ...integrity.missingCreds].join(
      t(locale, 'agent.dream.listSep'),
    )
    throw new MemoryError(422, t(locale, 'agent.dream.singleTidyMissingRefs', { refs }))
  }

  const secretWarnings = mergeSecretWarnings(
    scanDeterministicWarnings(finalContent, locale),
    prop.secretWarnings ?? [],
    finalContent,
  )

  const beforeTopicsNorm = normalizeSlugList(target.topics)
  const finalTopicsNorm = normalizeSlugList(finalTopics)
  const topicsChanged =
    beforeTopicsNorm.length !== finalTopicsNorm.length ||
    beforeTopicsNorm.some((v, i) => v !== finalTopicsNorm[i])
  const disclosureChanged = (finalDisclosure ?? null) !== (target.disclosure ?? null)

  const actuallyChanged =
    finalTitle !== target.title ||
    (finalSummary ?? null) !== (target.summary ?? null) ||
    finalContent !== target.content ||
    topicsChanged ||
    disclosureChanged

  if (!actuallyChanged && preCleanedFixes.length === 0 && secretWarnings.length === 0) {
    if (options.signal?.aborted) throw new CaptureAbortedError(locale)
    if (typeof db.transaction === 'function') {
      await markTidyCheckedVersion(db, target.id, target.version)
    }
  }

  const defaultMetaChange = t(locale, 'agent.dream.tidyDefaultChangeMeta')
  return {
    shortId: target.shortId,
    baseVersion: target.version,
    needed: actuallyChanged,
    reason: prop.reason,
    preCleanedFixes,
    before: {
      title: target.title,
      summary: target.summary,
      content: target.content,
      topics: target.topics,
      disclosure: target.disclosure,
    },
    proposed: {
      title: finalTitle,
      summary: finalSummary,
      content: finalContent,
      topics: finalTopics,
      disclosure: finalDisclosure,
      changeSummary:
        preCleanedFixes.length > 0 &&
        finalContent !== target.content &&
        prop.proposedChangeSummary === defaultMetaChange
          ? t(locale, 'agent.dream.tidyDefaultChangeMetaAndBody')
          : (prop.proposedChangeSummary ??
            (finalContent === target.content
              ? defaultMetaChange
              : t(locale, 'agent.dream.tidyDefaultChangeFull'))),
      archivedNotes: prop.archivedNotes ?? [],
    },
    integrity,
    ...(secretWarnings.length ? { secretWarnings } : {}),
  }
}
