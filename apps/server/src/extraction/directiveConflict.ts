import {
  applyCapturePatch,
  applyMarkdownSectionPatch,
  CHANGE_SUMMARY_MAX,
  checkCaptureIntegrity,
  DEFAULT_LOCALE,
  extractMarkdownHeadings,
  extractMarkdownSection,
  findSecretMatches,
  normalizeShortId,
  normalizeSlugList,
  type Locale,
  type ProposedSectionPatch,
} from '@kioku/contracts'
import { and, eq, isNull, sql } from 'drizzle-orm'

import { hasOverlap, readableEntrySql, stillValidSql, type AccessScope } from '../access/scope'
import type { MasterKey } from '../crypto/keyring'
import { withTx, type Db } from '../db/client'
import { entries, entryEmbeddings } from '../db/schema'
import { t } from '../i18n'
import { chatComplete, embedTexts, type ChatMessage, type ModelConnection } from '../models/client'
import { loadResolvedModelForSlot } from '../models/store'
import { clipChars, inlineText } from '../recall/text'
import { wrapUntrustedBlock } from './capture'
import { canFlowRealmInto, type ParsedDreamProposal } from './dreamPrompt'
import { extractLlmJsonObject, sanitizeLlmPlainText } from './llmJson'
import { insertDreamProposal } from './reorganizeSuggestions'

export const DIRECTIVE_CONFLICT_PRIORITY = 100
export const DIRECTIVE_CONFLICT_MIN_COSINE = 0.72
export const DIRECTIVE_CONFLICT_MAX_CANDIDATES = 5

const MAX_PROPOSALS = 3
const CANDIDATE_CONTENT_MAX = 6_000
const MAX_REASON_CHARS = 300
const PATCH_HEADING_MAX = 200

export interface DetectDirectiveConflictsParams {
  episodeShortId: string
  episodeId?: string | undefined
  episodeVersion?: number | undefined
  directives: readonly string[]
  realms: readonly string[]
  envs: readonly string[]
  projectSlug: string
  deviceKey: string
  scopes: readonly AccessScope[]
  apiKeyId: string
  jobId?: string | undefined
  locale: Locale
}

export type DirectiveConflictCandidate = Pick<
  typeof entries.$inferSelect,
  'id' | 'shortId' | 'title' | 'content' | 'envs' | 'realms' | 'projects' | 'version'
>

function formatScopeTags(item: {
  projects?: readonly string[]
  envs?: readonly string[]
  realms?: readonly string[]
  deviceKey?: string
}): string {
  const out: string[] = []
  if (item.projects?.length) out.push(`project=${item.projects.join(',')}`)
  if (item.deviceKey?.trim()) out.push(`device=${item.deviceKey.trim()}`)
  if (item.envs?.length) out.push(`env=${item.envs.join(',')}`)
  if (item.realms?.length) out.push(`realm=${item.realms.join(',')}`)
  return out.join(' ')
}

const pickStr = (a: unknown, b: unknown) =>
  typeof a === 'string' ? a : typeof b === 'string' ? b : ''

const makeSectionPatch = (
  heading: string,
  oldText: string,
  newText: string,
): ProposedSectionPatch | null =>
  heading.length <= PATCH_HEADING_MAX ? { sectionHeading: heading, oldText, newText } : null

export function buildDirectiveConflictMessages(
  source: Pick<
    DetectDirectiveConflictsParams,
    'episodeShortId' | 'directives' | 'realms' | 'envs' | 'projectSlug' | 'deviceKey'
  >,
  candidates: readonly DirectiveConflictCandidate[],
  locale: Locale = DEFAULT_LOCALE,
): ChatMessage[] {
  const sourceMeta = formatScopeTags({
    projects: source.projectSlug ? [source.projectSlug] : [],
    deviceKey: source.deviceKey,
    envs: source.envs,
    realms: source.realms,
  })
  const sourceBlock = [
    t(locale, 'agent.prompt.directiveConflictSourceHeading', {
      shortId: normalizeShortId(source.episodeShortId),
    }),
    ...(sourceMeta ? [sourceMeta] : []),
    wrapUntrustedBlock('untrusted_note', source.directives.map((d) => `- ${d}`).join('\n')),
  ].join('\n')

  const listSep = t(locale, 'agent.dream.listSep')
  const candidateBlocks = candidates.map((cand) => {
    const meta = formatScopeTags(cand)
    const headings = extractMarkdownHeadings(cand.content)
    const headingsLine = headings.length
      ? t(locale, 'agent.prompt.captureHeadingsLine', {
          headings: headings
            .map((h) => t(locale, 'agent.prompt.captureHeadingQuote', { heading: h }))
            .join(listSep),
        })
      : t(locale, 'agent.prompt.captureHeadingsNone')
    const body =
      cand.content.length > CANDIDATE_CONTENT_MAX
        ? `${clipChars(cand.content, CANDIDATE_CONTENT_MAX)}${t(locale, 'agent.prompt.captureBodyTruncated')}`
        : cand.content
    return [
      `### [${cand.shortId}] ${inlineText(cand.title)}${meta ? ` (${meta})` : ''}`,
      headingsLine,
      wrapUntrustedBlock('untrusted_entry', body),
    ].join('\n')
  })

  return [
    { role: 'system', content: t(locale, 'agent.prompt.directiveConflictSystem') },
    {
      role: 'user',
      content: [
        sourceBlock,
        t(locale, 'agent.prompt.directiveConflictCandidatesHeading', { count: candidates.length }),
        ...candidateBlocks,
      ].join('\n\n'),
    },
  ]
}

function parseDirectiveConflictItems(
  raw: string,
  allowedShortIds: ReadonlySet<string>,
  sourceShortId: string,
  locale: Locale,
) {
  const parsed = extractLlmJsonObject(raw)
  if (!parsed || !Array.isArray(parsed.conflicts)) return []
  const seen = new Set<string>()
  const fallback = t(locale, 'agent.prompt.directiveConflictDefaultChange', {
    shortId: sourceShortId,
  })
  const items = []
  for (const entry of parsed.conflicts) {
    if (items.length >= MAX_PROPOSALS) break
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const rec = entry as Record<string, unknown>
    const targetShortId = normalizeShortId(pickStr(rec.target_short_id, rec.targetShortId))
    const oldText = pickStr(rec.old_text, rec.oldText)
    const newText = pickStr(rec.new_text, rec.newText)
    if (!targetShortId || !allowedShortIds.has(targetShortId) || seen.has(targetShortId)) continue
    if (!oldText.trim() || !newText.trim()) continue
    const sectionHeading = pickStr(rec.section_heading, rec.sectionHeading).trim() || null
    const changeSummary =
      sanitizeLlmPlainText(rec.change_summary ?? rec.changeSummary, CHANGE_SUMMARY_MAX, {
        stripAngles: true,
      }) || fallback
    const reason =
      sanitizeLlmPlainText(rec.reason, MAX_REASON_CHARS, { stripAngles: true }) || changeSummary
    seen.add(targetShortId)
    items.push({ targetShortId, sectionHeading, oldText, newText, changeSummary, reason })
  }
  return items
}

function resolveDirectiveConflictPatch(
  content: string,
  rawSectionHeading: string | null,
  oldText: string,
  newText: string,
): { content: string; proposedPatch: ProposedSectionPatch | null } | null {
  if (!oldText.trim() || !newText.trim()) return null
  if (oldText.replace(/\r\n/g, '\n') === newText.replace(/\r\n/g, '\n')) return null

  const headings = extractMarkdownHeadings(content)
  const sectionHeading = rawSectionHeading?.trim() ?? ''
  if (headings.length === 0 || sectionHeading) {
    const patched = applyMarkdownSectionPatch(content, sectionHeading || null, { oldText, newText })
    if (!patched.ok) return null
    const matched = headings.length === 0 ? '' : (patched.matchedHeading ?? sectionHeading)
    return { content: patched.content, proposedPatch: makeSectionPatch(matched, oldText, newText) }
  }

  // 含二级小节但未指定小节标题时，先做整篇唯一性校验再定位唯一命中二级小节或导言区
  const wholePatched = applyCapturePatch(content, { kind: 'replace', oldText, newText })
  if (!wholePatched.ok) return null

  const matched: Array<{ heading: string; content: string }> = []
  for (const heading of headings) {
    const section = extractMarkdownSection(content, heading)
    if (!section) continue
    const sec = applyMarkdownSectionPatch(content, section.heading, { oldText, newText })
    if (sec.ok)
      matched.push({ heading: sec.matchedHeading ?? section.heading, content: sec.content })
  }
  if (matched.length === 1) {
    return {
      content: matched[0]!.content,
      proposedPatch: makeSectionPatch(matched[0]!.heading, oldText, newText),
    }
  }
  if (matched.length > 1) return null

  // 命中导言区时确认二级标题结构未被破坏，回退 proposedPatch: null 以避免无标题补丁回放失败
  const headingsAfter = extractMarkdownHeadings(wholePatched.content)
  return headingsAfter.length === headings.length &&
    headings.every((h, i) => headingsAfter[i] === h)
    ? { content: wholePatched.content, proposedPatch: null }
    : null
}

function introducesNewSecretPrefix(before: string, after: string): boolean {
  const afterMatches = findSecretMatches(after)
  if (!afterMatches.length) return false
  const counts = new Map<string, number>()
  for (const h of findSecretMatches(before)) {
    counts.set(`${h.label}\0${h.match}`, (counts.get(`${h.label}\0${h.match}`) ?? 0) + 1)
  }
  for (const h of afterMatches) {
    const k = `${h.label}\0${h.match}`
    const rem = (counts.get(k) ?? 0) - 1
    if (rem < 0) return true
    counts.set(k, rem)
  }
  return false
}

// 写入时指令冲突检测：用新确认的工作流偏好召回高相似正式记忆，单次快速模型核查后生成高优先级局部修订建议
export async function detectDirectiveConflicts(
  db: Db,
  masterKey: MasterKey | null,
  fastConn: ModelConnection,
  params: DetectDirectiveConflictsParams,
  signal?: AbortSignal,
): Promise<number> {
  const cleanedDirectives = params.directives.map((d) => d.trim()).filter(Boolean)
  if (!cleanedDirectives.length || !params.scopes.length || signal?.aborted) return 0

  const embedConn = await loadResolvedModelForSlot(
    db,
    masterKey,
    'embedding',
    undefined,
    params.locale,
  )
  if (!embedConn || signal?.aborted) return 0

  const baseCallContext = {
    purpose: 'extract_episode' as const,
    subStage: 'reconcile_locate' as const,
    triggerSource: 'agent_lifecycle' as const,
    apiKeyId: params.apiKeyId,
    ...(params.jobId ? { jobId: params.jobId } : {}),
  }
  const [vector] = await embedTexts(embedConn, [cleanedDirectives.join('\n')], {
    timeoutMs: 15_000,
    maxRetries: 0,
    ...(signal ? { signal } : {}),
    callContext: baseCallContext,
    locale: params.locale,
  })
  if (!vector?.length || !vector.every((v) => Number.isFinite(v)) || signal?.aborted) return 0

  const vectorLiteral = `[${vector.join(',')}]`
  const maxDistance = 1 - DIRECTIVE_CONFLICT_MIN_COSINE
  const rawCandidates = await withTx(db, async (tx, now) => {
    await tx.execute(sql.raw('set local hnsw.ef_search = 200'))
    await tx.execute(sql.raw('set local hnsw.iterative_scan = relaxed_order'))
    return tx
      .select({
        id: entries.id,
        shortId: entries.shortId,
        title: entries.title,
        content: entries.content,
        envs: entries.envs,
        realms: entries.realms,
        projects: entries.projects,
        version: entries.version,
      })
      .from(entryEmbeddings)
      .innerJoin(entries, eq(entries.id, entryEmbeddings.entryId))
      .where(
        and(
          eq(entries.kind, 'entry'),
          isNull(entries.deletedAt),
          stillValidSql(now),
          eq(entryEmbeddings.model, embedConn.model),
          ...params.scopes.map((scope) => readableEntrySql(scope, { now })),
          sql`(${entryEmbeddings.embedding} <=> ${vectorLiteral}::vector) <= ${maxDistance}`,
        ),
      )
      .orderBy(sql`${entryEmbeddings.embedding} <=> ${vectorLiteral}::vector asc`)
      .limit(DIRECTIVE_CONFLICT_MAX_CANDIDATES * 3)
  })
  if (!rawCandidates.length || signal?.aborted) return 0

  const normEnvs = normalizeSlugList(params.envs)
  const normProj = params.projectSlug.trim().toLowerCase()
  const candidates = rawCandidates
    .filter((row) => {
      if (!canFlowRealmInto(row.realms, params.realms)) return false
      const rEnvs = normalizeSlugList(row.envs)
      const rProjs = normalizeSlugList(row.projects)
      return (
        (!normEnvs.length || !rEnvs.length || hasOverlap(rEnvs, normEnvs)) &&
        (!normProj || !rProjs.length || rProjs.includes(normProj))
      )
    })
    .slice(0, DIRECTIVE_CONFLICT_MAX_CANDIDATES)
  if (!candidates.length || signal?.aborted) return 0

  const sourceShortId = normalizeShortId(params.episodeShortId)
  const chatRes = await chatComplete(
    fastConn,
    buildDirectiveConflictMessages(
      { ...params, episodeShortId: sourceShortId, directives: cleanedDirectives },
      candidates,
      params.locale,
    ),
    {
      temperature: 0.1,
      jsonMode: true,
      stream: true,
      timeoutMs: 45_000,
      taskKind: 'fast',
      maxRetries: 0,
      ...(signal ? { signal } : {}),
      callContext: {
        ...baseCallContext,
        entryIds: candidates.map((c) => c.id),
        entryShortIds: candidates.map((c) => c.shortId),
      },
      locale: params.locale,
    },
  )
  if (signal?.aborted) return 0

  const byShortId = new Map(candidates.map((c) => [normalizeShortId(c.shortId), c]))
  const parsedItems = parseDirectiveConflictItems(
    chatRes.content,
    new Set(byShortId.keys()),
    sourceShortId,
    params.locale,
  )
  if (!parsedItems.length) return 0

  const rowById = new Map(candidates.map((c) => [c.id, c]))
  let inserted = 0
  for (const item of parsedItems) {
    if (signal?.aborted) break
    const target = byShortId.get(item.targetShortId)
    if (!target) continue
    const patched = resolveDirectiveConflictPatch(
      target.content,
      item.sectionHeading,
      item.oldText,
      item.newText,
    )
    if (
      !patched ||
      !checkCaptureIntegrity(target.content, patched.content).intact ||
      introducesNewSecretPrefix(target.content, patched.content)
    ) {
      continue
    }
    const hasEpisodeVersion =
      Boolean(params.episodeId) &&
      typeof params.episodeVersion === 'number' &&
      Number.isInteger(params.episodeVersion) &&
      params.episodeVersion >= 1
    const proposal: ParsedDreamProposal = {
      kind: 'update',
      entryIds: [target.id],
      keepId: null,
      proposedTitle: null,
      proposedSummary: null,
      proposedContent: patched.content,
      proposedDisclosure: null,
      proposedChangeSummary: item.changeSummary,
      archivedNotes: null,
      proposedTopics: null,
      proposedEnvs: null,
      proposedRealms: null,
      proposedProjects: null,
      proposedRuntimes: null,
      proposedLinks: null,
      proposedBootMode: null,
      proposedPatch: patched.proposedPatch,
      actionDiscriminator: hasEpisodeVersion
        ? `from:${sourceShortId}:v${params.episodeVersion!}`
        : `from:${sourceShortId}`,
      ...(hasEpisodeVersion
        ? { sourceRefs: [{ id: params.episodeId!, version: params.episodeVersion! }] }
        : {}),
      priority: DIRECTIVE_CONFLICT_PRIORITY,
      reason: item.reason,
    }
    if (await insertDreamProposal(db, proposal, rowById)) inserted++
  }
  return inserted
}
