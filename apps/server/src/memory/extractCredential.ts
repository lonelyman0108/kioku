import {
  analyzeSecretsInContent,
  applyContentReplacements,
  applyMarkdownSectionPatch,
  buildSearchTags,
  checkCaptureIntegrity,
  CREDENTIAL_FIELD_PATTERN,
  CREDENTIAL_PLACEHOLDER_PREFIX,
  CREDENTIAL_SLUG_PATTERN,
  DEFAULT_LOCALE,
  DREAM_SECRET_WARNINGS_MAX,
  ENTRY_CONTENT_MAX,
  hasEpisodeSignals,
  locateSecretWarningInContent,
  maskSecretSnippet,
  normalizeShortId,
  normalizeSlugList,
  type ApplySuggestionRequest,
  type ApplySuggestionResponse,
  type CreateCredentialRequest,
  type CredentialContentReplacement,
  type CredentialMeta,
  type DreamApplyOutcome,
  type DreamSecretWarning,
  type EntryDiffMeta,
  type EntrySnapshot,
  type ExtractCredentialRequest,
  type ExtractCredentialResponse,
  type Locale,
  type ProposedSectionPatch,
  type StructuredSecretFinding,
  type UpdateCredentialRequest,
} from '@kioku/contracts'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'

import type { CredentialService } from '../credential/service'
import type { MasterKey } from '../crypto/keyring'
import { withTx, type Db, type Tx } from '../db/client'
import { dreamSuggestions, entries, entryEvents } from '../db/schema'
import { hydrateDreamSuggestions } from '../extraction/dream'
import { canFlowRealmInto } from '../extraction/dreamPrompt'
import { findingToLocalizedWarning, isExtractCredentialSatisfied } from '../extraction/secretScan'
import { t } from '../i18n'
import type { Jobs } from '../jobs/queue'
import { carryForwardTidyCheckedVersions } from '../models/store'
import { localizedMemoryError } from './errors'
import { carryForwardDreamCheckedVersion } from './hygieneSweep'
import { syncEntryLinks } from './links'

type EntryRow = typeof entries.$inferSelect
type SuggestionRow = typeof dreamSuggestions.$inferSelect

export interface ExtractCredentialContext {
  db: Db
  masterKey: MasterKey | null
  credentials: CredentialService
  jobs: Jobs | null
}

interface ReplacementSlice {
  start: number
  end: number
  originalSlice: string
  placeholder: string
}

interface EntryExtractionTxResult {
  credential: CredentialMeta
  entryShortId: string
  entryId: string
  entryVersion: number
  replacedContent: string
  shouldEmbed: boolean
  activeSuggestionRow: SuggestionRow | null
  autoApplied: boolean
  affectedSuggestionIds: string[]
}

const cleanOptionalText = (value: string | null | undefined): string | null => value?.trim() || null

const normalizeOptionalRealms = (realms: readonly string[] | null): string[] | null => {
  if (!realms) return null
  const normalized = normalizeSlugList(realms)
  return normalized.length > 0 ? normalized : null
}

const normalizeHeadingKey = (raw: string | undefined): string =>
  raw
    ? raw
        .replace(/^#{1,6}\s+/, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase()
    : ''

function toEntrySnapshot(row: EntryRow): EntrySnapshot {
  return {
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    content: row.content,
    disclosure: row.disclosure,
    isPinned: row.isPinned,
    bootMode: row.bootMode,
    envs: row.envs,
    realms: row.realms,
    projects: row.projects,
    runtimes: row.runtimes,
    topics: row.topics,
    validTo: row.validTo ? row.validTo.toISOString() : null,
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
    version: row.version,
  }
}

function parseExactPlaceholder(raw: string): { slug: string; field: string | null } | null {
  const trimmed = raw.trim()
  if (!trimmed.startsWith(CREDENTIAL_PLACEHOLDER_PREFIX) || !trimmed.endsWith('}}')) return null
  const inner = trimmed.slice(CREDENTIAL_PLACEHOLDER_PREFIX.length, -2)
  const hashIdx = inner.indexOf('#')
  if (hashIdx === -1) {
    const slug = inner.toLowerCase()
    return CREDENTIAL_SLUG_PATTERN.test(slug) ? { slug, field: null } : null
  }
  if (inner.indexOf('#', hashIdx + 1) !== -1) return null
  const slug = inner.slice(0, hashIdx).toLowerCase()
  const field = inner.slice(hashIdx + 1).toLowerCase()
  return CREDENTIAL_SLUG_PATTERN.test(slug) && CREDENTIAL_FIELD_PATTERN.test(field)
    ? { slug, field }
    : null
}

function lineNumberAtOffset(content: string, offset: number): number {
  let line = 1
  for (let i = 0, limit = Math.min(offset, content.length); i < limit; i++) {
    if (content[i] === '\n') line++
  }
  return line
}

function warningMatchesExtractedSlices(
  warning: DreamSecretWarning,
  extractedSlices: readonly string[],
  extractedMasked: ReadonlySet<string>,
): boolean {
  const snippet = warning.maskedSnippet?.trim()
  if (!snippet) return false
  if (extractedMasked.has(snippet)) return true
  const db = /^[a-z0-9+.-]+:\/\/(?:[^/\s:@]*:)?\*+@([^\s/?#@]+)/i.exec(snippet)
  if (db) {
    const marker = `@${(db[1] ?? '').toLowerCase()}`
    return extractedSlices.some((s) => s.includes('://') && s.toLowerCase().includes(marker))
  }
  const maskIdx = snippet.search(/\*{2,}|…|\.{3}|•{2,}/)
  if (maskIdx === -1) return false
  const prefix = snippet
    .slice(0, maskIdx)
    .replace(/^[A-Za-z0-9_.-]+=/, '')
    .trim()
  const suffix = snippet
    .slice(maskIdx)
    .replace(/^(?:\*{2,}|…|\.{3}|•{2,})/, '')
    .trim()
  return (
    prefix.length >= 2 &&
    extractedSlices.some((s) => s.includes(prefix) && (!suffix || s.includes(suffix)))
  )
}

function warningMatchesFinding(
  warning: DreamSecretWarning,
  finding: StructuredSecretFinding,
  shiftedLineStart?: number,
): boolean {
  if (
    warning.maskedSnippet &&
    finding.maskedSnippet &&
    warning.maskedSnippet.trim() === finding.maskedSnippet.trim()
  ) {
    return true
  }
  const refLine = shiftedLineStart ?? warning.lineStart
  if (refLine === undefined) return false
  const refEnd =
    warning.lineEnd !== undefined && warning.lineStart !== undefined
      ? refLine + (warning.lineEnd - warning.lineStart)
      : refLine
  if (Math.max(0, finding.lineStart - refEnd, refLine - finding.lineEnd) > 2) return false
  if (warning.credentialKind && warning.credentialKind === finding.credentialKind) return true
  if (warning.suggestedSlug && warning.suggestedSlug === finding.suggestedSlug) return true
  const wLoc = normalizeHeadingKey(warning.location)
  return Boolean(wLoc && wLoc === normalizeHeadingKey(finding.location))
}

function pruneSecretWarnings(params: {
  existingWarnings: readonly DreamSecretWarning[]
  beforeText: string
  afterText: string
  replacedSpans: readonly ReplacementSlice[]
  extractedSlices: readonly string[]
  dropIndex?: number | undefined
  trackRemainingDeterministic: boolean
  locale: Locale
}): DreamSecretWarning[] {
  const { beforeText, afterText, replacedSpans, extractedSlices, dropIndex, locale } = params
  const replacedLines = replacedSpans.map((span) => {
    const startLine = lineNumberAtOffset(beforeText, span.start)
    const endLine = lineNumberAtOffset(beforeText, Math.max(span.start, span.end - 1))
    return {
      startLine,
      endLine,
      lineDelta: span.placeholder.split('\n').length - (endLine - startLine + 1),
    }
  })
  const extractedMasked = new Set(
    extractedSlices
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => maskSecretSnippet(s).trim()),
  )
  const overlapsSpan = (start: number, end: number) =>
    replacedSpans.some((r) => start < r.end && end > r.start)
  const overlapsLines = (lineStart: number, lineEnd: number) =>
    replacedLines.some((r) => lineStart <= r.endLine && lineEnd >= r.startLine)
  const shiftLine = (line: number): number => {
    let delta = 0
    for (const r of replacedLines) if (r.endLine < line) delta += r.lineDelta
    return Math.max(1, line + delta)
  }

  const afterFindings = analyzeSecretsInContent(afterText)
  const coveredAfter = new Set<number>()
  const kept: DreamSecretWarning[] = []

  for (let idx = 0; idx < params.existingWarnings.length; idx++) {
    if (dropIndex !== undefined && idx === dropIndex) continue
    const warning = params.existingWarnings[idx]!
    const explicitOverlap =
      warning.lineStart !== undefined &&
      overlapsLines(warning.lineStart, warning.lineEnd ?? warning.lineStart)
    const shiftedStart = warning.lineStart !== undefined ? shiftLine(warning.lineStart) : undefined

    if (!explicitOverlap) {
      const matchedIdx = afterFindings.findIndex(
        (f, fi) => !coveredAfter.has(fi) && warningMatchesFinding(warning, f, shiftedStart),
      )
      if (matchedIdx !== -1) {
        coveredAfter.add(matchedIdx)
        const safe = findingToLocalizedWarning(afterFindings[matchedIdx]!, locale)
        kept.push({
          ...safe,
          label: warning.label.length >= safe.label.length ? warning.label : safe.label,
          ...(warning.suggestedSlug ? { suggestedSlug: warning.suggestedSlug } : {}),
        })
        continue
      }
    }

    if (
      explicitOverlap ||
      warningMatchesExtractedSlices(warning, extractedSlices, extractedMasked)
    ) {
      continue
    }
    const beforeLoc = locateSecretWarningInContent(beforeText, warning)
    if (beforeLoc) {
      const touched =
        beforeLoc.secretSpans.some((s) => overlapsSpan(s.start, s.end)) ||
        overlapsSpan(beforeLoc.blockStart, beforeLoc.blockEnd) ||
        overlapsLines(beforeLoc.lineStart, beforeLoc.lineEnd)
      if (touched) continue
    } else if (locateSecretWarningInContent(afterText, warning) === null) {
      continue
    }
    if (warning.source === 'deterministic') continue

    const nextWarning: DreamSecretWarning = { ...warning }
    if (warning.lineStart !== undefined) {
      nextWarning.lineStart = shiftLine(warning.lineStart)
      if (warning.lineEnd !== undefined) {
        nextWarning.lineEnd = Math.max(nextWarning.lineStart, shiftLine(warning.lineEnd))
      }
    }
    kept.push(nextWarning)
  }

  if (params.trackRemainingDeterministic) {
    for (let fi = 0; fi < afterFindings.length; fi++) {
      if (coveredAfter.has(fi) || kept.length >= DREAM_SECRET_WARNINGS_MAX) continue
      const finding = afterFindings[fi]!
      if (!kept.some((w) => warningMatchesFinding(w, finding))) {
        kept.push(findingToLocalizedWarning(finding, locale))
      }
    }
  }
  return kept.slice(0, DREAM_SECRET_WARNINGS_MAX)
}

function replaceSlicesInText(
  text: string,
  pairs: readonly { originalSlice: string; placeholder: string }[],
): { text: string; replacedSpans: ReplacementSlice[]; changed: boolean } {
  const unique = [
    ...new Map(
      pairs.filter((p) => p.originalSlice.length >= 4).map((p) => [p.originalSlice, p]),
    ).values(),
  ].sort((a, b) => b.originalSlice.length - a.originalSlice.length)
  if (!unique.length) return { text, replacedSpans: [], changed: false }

  const matches: ReplacementSlice[] = []
  for (let pos = 0; pos < text.length;) {
    let bestIdx = -1
    let bestPair: { originalSlice: string; placeholder: string } | null = null
    for (const pair of unique) {
      const idx = text.indexOf(pair.originalSlice, pos)
      if (idx === -1) continue
      if (
        bestIdx === -1 ||
        idx < bestIdx ||
        (idx === bestIdx && pair.originalSlice.length > bestPair!.originalSlice.length)
      ) {
        bestIdx = idx
        bestPair = pair
      }
    }
    if (bestIdx === -1 || !bestPair) break
    matches.push({
      start: bestIdx,
      end: bestIdx + bestPair.originalSlice.length,
      originalSlice: bestPair.originalSlice,
      placeholder: bestPair.placeholder,
    })
    pos = bestIdx + bestPair.originalSlice.length
  }

  if (!matches.length) return { text, replacedSpans: [], changed: false }
  const nextText = applyContentReplacements(text, matches)
  if (nextText.length > ENTRY_CONTENT_MAX) return { text, replacedSpans: [], changed: false }
  const integrity = checkCaptureIntegrity(text, nextText)
  if (integrity.missingLinks.length > 0 || integrity.missingCreds.length > 0) {
    return { text, replacedSpans: [], changed: false }
  }
  return { text: nextText, replacedSpans: matches, changed: nextText !== text }
}

function validateAndApplyReplacements(
  targetContent: string,
  replacements: readonly CredentialContentReplacement[],
  credential: CredentialMeta,
  locale: Locale,
): { replacedContent: string; replacementPairs: ReplacementSlice[] } {
  const fieldNameSet = new Set(credential.fieldMeta.map((f) => f.name))

  for (const r of replacements) {
    if (
      !Number.isInteger(r.start) ||
      !Number.isInteger(r.end) ||
      r.start < 0 ||
      r.end <= r.start ||
      r.end > targetContent.length
    ) {
      throw localizedMemoryError(400, locale, 'memory.extractReplacementOutOfRange')
    }
    const parsed = parseExactPlaceholder(r.placeholder)
    if (!parsed || parsed.slug !== credential.slug) {
      throw localizedMemoryError(400, locale, 'memory.extractPlaceholderSlugMismatch', {
        placeholder: r.placeholder,
        slug: credential.slug,
      })
    }
    if (parsed.field !== null && !fieldNameSet.has(parsed.field)) {
      throw localizedMemoryError(400, locale, 'memory.extractPlaceholderFieldMissing', {
        placeholder: r.placeholder,
        slug: credential.slug,
        field: parsed.field,
      })
    }
  }

  let replacedContent: string
  try {
    replacedContent = applyContentReplacements(targetContent, replacements)
  } catch {
    throw localizedMemoryError(400, locale, 'memory.extractReplacementOutOfRange')
  }
  if (replacedContent.length > ENTRY_CONTENT_MAX) {
    throw localizedMemoryError(400, locale, 'memory.extractContentTooLong', {
      max: ENTRY_CONTENT_MAX,
    })
  }
  const integrity = checkCaptureIntegrity(targetContent, replacedContent)
  if (integrity.missingLinks.length > 0 || integrity.missingCreds.length > 0) {
    throw localizedMemoryError(400, locale, 'memory.extractLostReferences')
  }

  const replacementPairs = [...replacements]
    .sort((a, b) => a.start - b.start || a.end - b.end)
    .map((r) => ({
      start: r.start,
      end: r.end,
      originalSlice: targetContent.slice(r.start, r.end),
      placeholder: r.placeholder,
    }))
  return { replacedContent, replacementPairs }
}

function collectExtractedSlices(
  replacementPairs: readonly ReplacementSlice[],
  credential: CredentialMeta,
  inputFields: Readonly<Record<string, string>>,
): string[] {
  const slices = new Set<string>()
  for (const pair of replacementPairs) {
    const trimmed = pair.originalSlice.trim()
    if (trimmed) slices.add(trimmed)
  }
  const secretFields = new Set(credential.fieldMeta.filter((f) => f.secret).map((f) => f.name))
  for (const [key, val] of Object.entries(inputFields)) {
    const trimmed = val.trim()
    if (secretFields.has(key) && trimmed.length >= 4) slices.add(trimmed)
  }
  return [...slices]
}

async function saveCredentialInTx(
  ctx: ExtractCredentialContext,
  tx: Tx,
  input: ExtractCredentialRequest,
  defaultAllowedRealms: string[] | null,
  locale: Locale,
): Promise<CredentialMeta> {
  const shared = {
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.kind !== undefined ? { kind: input.kind } : {}),
    ...(input.primaryField !== undefined ? { primaryField: input.primaryField } : {}),
    ...(input.fieldMeta !== undefined ? { fieldMeta: input.fieldMeta } : {}),
    fields: input.fields,
  }
  if (input.mode === 'create') {
    if (!input.slug || !input.label) {
      throw localizedMemoryError(400, locale, 'memory.extractCreateFieldsRequired')
    }
    const createReq: CreateCredentialRequest = {
      ...shared,
      slug: input.slug,
      label: input.label,
      allowedRealms:
        input.allowedRealms !== undefined
          ? normalizeOptionalRealms(input.allowedRealms)
          : defaultAllowedRealms,
    }
    return ctx.credentials.createInTx(tx, createReq, locale)
  }
  if (!input.credentialId) {
    throw localizedMemoryError(400, locale, 'memory.extractCredentialIdRequired')
  }
  const updateReq: UpdateCredentialRequest = {
    ...shared,
    ...(input.label !== undefined ? { label: input.label } : {}),
    ...(input.allowedRealms !== undefined
      ? { allowedRealms: normalizeOptionalRealms(input.allowedRealms) }
      : {}),
  }
  return ctx.credentials.updateInTx(tx, input.credentialId, updateReq, locale)
}

async function updateEntryContentInTx(
  tx: Tx,
  now: Date,
  entry: EntryRow,
  nextContent: string,
  actor: 'console' | 'dream',
  changeSummary: string,
): Promise<EntryRow> {
  const nextVersion = entry.version + 1
  const searchTags = buildSearchTags({
    shortId: entry.shortId,
    topics: entry.topics,
    envs: entry.envs,
    realms: entry.realms,
    projects: entry.projects,
    runtimes: entry.runtimes,
  })
  const diffMeta: EntryDiffMeta = {
    changedFields: nextContent !== entry.content ? ['content'] : [],
    contentCharsBefore: entry.content.length,
    contentCharsAfter: nextContent.length,
  }
  const [updated] = await tx
    .update(entries)
    .set({
      content: nextContent,
      searchTags,
      lastChangeSummary: changeSummary,
      version: nextVersion,
      dreamCheckedVersion: carryForwardDreamCheckedVersion(entry, nextVersion, true),
      updatedAt: now,
    })
    .where(eq(entries.id, entry.id))
    .returning()

  await syncEntryLinks(tx, updated!.id, updated!.shortId, updated!.content)
  await tx.insert(entryEvents).values({
    entryId: updated!.id,
    eventType: 'update',
    actor,
    changeSummary,
    diffMeta,
    snapshot: toEntrySnapshot(updated!),
    createdAt: now,
  })
  if (updated!.kind === 'entry') {
    await carryForwardTidyCheckedVersions(tx, [
      { id: updated!.id, fromVersion: entry.version, toVersion: updated!.version },
    ])
  }
  return updated!
}

async function lockPendingSuggestionsForEntry(tx: Tx, entryId: string): Promise<SuggestionRow[]> {
  return tx
    .select()
    .from(dreamSuggestions)
    .where(
      and(
        eq(dreamSuggestions.status, 'pending'),
        sql`${entryId}::uuid = any(${dreamSuggestions.entryIds})`,
      ),
    )
    .orderBy(asc(dreamSuggestions.id))
    .for('update')
}

function assertPendingStatus(status: string, locale: Locale): void {
  if (status !== 'pending') {
    throw localizedMemoryError(
      409,
      locale,
      'memory.suggestionAlreadyDecided',
      undefined,
      'suggestion_already_decided',
    )
  }
}

function assertExpectedVersion(
  entryVersion: number,
  expectedVersion: number | undefined,
  locale: Locale,
): void {
  if (expectedVersion !== undefined && entryVersion !== expectedVersion) {
    throw localizedMemoryError(
      409,
      locale,
      'memory.versionConflictRetry',
      { version: entryVersion },
      'version_conflict',
    )
  }
}

async function executeEntryExtractionInTx(
  ctx: ExtractCredentialContext,
  tx: Tx,
  now: Date,
  entry: EntryRow,
  pendingSuggestions: readonly SuggestionRow[],
  activeSuggestionId: string | null,
  input: ExtractCredentialRequest,
  locale: Locale,
): Promise<EntryExtractionTxResult> {
  const defaultAllowedRealms = entry.realms.length > 0 ? normalizeSlugList(entry.realms) : null
  const credential = await saveCredentialInTx(ctx, tx, input, defaultAllowedRealms, locale)
  const { replacedContent, replacementPairs } = validateAndApplyReplacements(
    entry.content,
    input.replacements,
    credential,
    locale,
  )
  const extractedSlices = collectExtractedSlices(replacementPairs, credential, input.fields)
  const changeSummary = t(locale, 'memory.extractCredentialSummary', { slug: credential.slug })
  const updatedEntry = await updateEntryContentInTx(
    tx,
    now,
    entry,
    replacedContent,
    'console',
    changeSummary,
  )

  const oldVersion = entry.version
  const newVersion = updatedEntry.version
  const removedSlices = extractedSlices.filter(
    (slice) => slice.length >= 4 && !replacedContent.includes(slice),
  )
  const hasRemovedSlice = (text: string): boolean =>
    removedSlices.some((slice) => text.includes(slice))
  const patchUntouchedSafe = (patch: ProposedSectionPatch): boolean => {
    if (hasRemovedSlice(patch.oldText) || hasRemovedSlice(patch.newText)) return false
    const res = applyMarkdownSectionPatch(replacedContent, patch.sectionHeading || null, {
      oldText: patch.oldText,
      newText: patch.newText,
    })
    if (!res.ok) return false
    const integrity = checkCaptureIntegrity(replacedContent, res.content)
    return integrity.missingLinks.length === 0 && integrity.missingCreds.length === 0
  }

  const affectedSuggestionIds: string[] = []
  let activeSuggestionRow: SuggestionRow | null = null
  let autoApplied = false

  for (const s of pendingSuggestions) {
    const isActive = activeSuggestionId !== null && s.id === activeSuggestionId
    const rebasedBody =
      s.proposedContent !== null ? replaceSlicesInText(s.proposedContent, replacementPairs) : null
    const nextProposedContent = rebasedBody ? rebasedBody.text : s.proposedContent

    let nextProposedPatch: ProposedSectionPatch | null = s.proposedPatch
    let patchChanged = false
    if (s.proposedPatch !== null) {
      const oldP = replaceSlicesInText(s.proposedPatch.oldText, replacementPairs)
      const newP = replaceSlicesInText(s.proposedPatch.newText, replacementPairs)
      if (oldP.changed || newP.changed) {
        nextProposedPatch = {
          sectionHeading: s.proposedPatch.sectionHeading,
          oldText: oldP.text,
          newText: newP.text,
        }
        patchChanged = true
      }
    }

    // 仅当建议无待写正文/补丁，或待写正文与补丁均已安全变基且无残余已移除明文时，才推进版本号以防回灌明文
    const bodySafe =
      s.proposedContent === null ||
      (Boolean(rebasedBody?.changed) && !hasRemovedSlice(nextProposedContent!))
    const patchSafe =
      s.proposedPatch === null ||
      (patchChanged
        ? !hasRemovedSlice(nextProposedPatch!.oldText) &&
          !hasRemovedSlice(nextProposedPatch!.newText)
        : patchUntouchedSafe(s.proposedPatch))
    const canAdvanceVersion = bodySafe && patchSafe

    let versionsChanged = false
    const nextEntryVersions = canAdvanceVersion
      ? s.entryVersions.map((ver, idx) => {
          if (s.entryIds[idx] === entry.id && ver === oldVersion) {
            versionsChanged = true
            return newVersion
          }
          return ver
        })
      : s.entryVersions

    let nextSecretWarnings: DreamSecretWarning[] | null = s.secretWarnings
    let warningsChanged = false
    if (isActive || s.kind === 'extract_credential' || Boolean(s.secretWarnings?.length)) {
      const pruned = pruneSecretWarnings({
        existingWarnings: s.secretWarnings ?? [],
        beforeText: s.proposedContent !== null ? s.proposedContent : entry.content,
        afterText: nextProposedContent !== null ? nextProposedContent : replacedContent,
        replacedSpans: rebasedBody ? rebasedBody.replacedSpans : replacementPairs,
        extractedSlices: s.proposedContent !== null && !rebasedBody?.changed ? [] : extractedSlices,
        ...(isActive && input.warningIndex !== undefined ? { dropIndex: input.warningIndex } : {}),
        trackRemainingDeterministic:
          s.kind === 'extract_credential' || Boolean(s.secretWarnings?.length),
        locale,
      })
      nextSecretWarnings = pruned.length > 0 ? pruned : null
      warningsChanged =
        JSON.stringify(s.secretWarnings ?? null) !== JSON.stringify(nextSecretWarnings ?? null)
    }

    const shouldAutoApply =
      s.kind === 'extract_credential' && (nextSecretWarnings === null || !nextSecretWarnings.length)
    const contentChanged = Boolean(rebasedBody?.changed)

    if (versionsChanged || contentChanged || patchChanged || warningsChanged || shouldAutoApply) {
      const [saved] = await tx
        .update(dreamSuggestions)
        .set({
          ...(versionsChanged ? { entryVersions: nextEntryVersions } : {}),
          ...(contentChanged ? { proposedContent: nextProposedContent } : {}),
          ...(patchChanged ? { proposedPatch: nextProposedPatch } : {}),
          ...(warningsChanged ? { secretWarnings: nextSecretWarnings } : {}),
          ...(shouldAutoApply ? { status: 'applied' as const, decidedAt: now } : {}),
        })
        .where(eq(dreamSuggestions.id, s.id))
        .returning()
      affectedSuggestionIds.push(s.id)
      if (isActive) {
        activeSuggestionRow = shouldAutoApply ? null : (saved ?? null)
        autoApplied = shouldAutoApply
      }
    } else if (isActive) {
      activeSuggestionRow = s
    }
  }

  const shouldEmbed =
    updatedEntry.kind === 'entry' ||
    (hasEpisodeSignals(updatedEntry.disclosure) &&
      (updatedEntry.validTo === null || updatedEntry.validTo > now))

  return {
    credential,
    entryShortId: updatedEntry.shortId,
    entryId: updatedEntry.id,
    entryVersion: updatedEntry.version,
    replacedContent: updatedEntry.content,
    shouldEmbed,
    activeSuggestionRow,
    autoApplied,
    affectedSuggestionIds,
  }
}

export async function extractCredentialFromSuggestion(
  ctx: ExtractCredentialContext,
  suggestionId: string,
  input: ExtractCredentialRequest,
  locale: Locale = DEFAULT_LOCALE,
): Promise<ExtractCredentialResponse> {
  if (!ctx.masterKey) throw localizedMemoryError(503, locale, 'cred.masterKeyRequiredSave')

  const [peek] = await ctx.db
    .select({
      id: dreamSuggestions.id,
      kind: dreamSuggestions.kind,
      status: dreamSuggestions.status,
      entryIds: dreamSuggestions.entryIds,
      keepId: dreamSuggestions.keepId,
    })
    .from(dreamSuggestions)
    .where(eq(dreamSuggestions.id, suggestionId))
    .limit(1)
  if (!peek) throw localizedMemoryError(404, locale, 'memory.suggestionNotFound')
  assertPendingStatus(peek.status, locale)

  // 提炼会话摘要草稿尚未生成正式词条，仅替换 proposedContent 并清理告警
  if (peek.kind === 'distill_episode') {
    const distillOutcome = await withTx(ctx.db, async (tx) => {
      const uniqueSourceIds = [...new Set(peek.entryIds)].sort()
      const sourceRows = uniqueSourceIds.length
        ? await tx
            .select()
            .from(entries)
            .where(inArray(entries.id, uniqueSourceIds))
            .orderBy(asc(entries.id))
            .for('update')
        : []
      const sourceById = new Map(sourceRows.map((r) => [r.id, r]))

      const [suggestion] = await tx
        .select()
        .from(dreamSuggestions)
        .where(eq(dreamSuggestions.id, suggestionId))
        .for('update')
      if (!suggestion) throw localizedMemoryError(404, locale, 'memory.suggestionNotFound')
      assertPendingStatus(suggestion.status, locale)

      const firstSource = sourceById.get(suggestion.entryIds[0]!)
      const safeProposedRealms =
        suggestion.proposedRealms?.length &&
        sourceRows.every((src) => canFlowRealmInto(suggestion.proposedRealms!, src.realms))
          ? normalizeSlugList(suggestion.proposedRealms)
          : null
      const fallbackRealms =
        firstSource && firstSource.realms.length > 0
          ? normalizeSlugList(firstSource.realms)
          : normalizeSlugList(sourceRows.flatMap((r) => r.realms))
      const defaultAllowedRealms =
        safeProposedRealms ?? (fallbackRealms.length > 0 ? fallbackRealms : null)

      const targetContent = suggestion.proposedContent ?? firstSource?.content ?? ''
      const credential = await saveCredentialInTx(ctx, tx, input, defaultAllowedRealms, locale)
      const { replacedContent, replacementPairs } = validateAndApplyReplacements(
        targetContent,
        input.replacements,
        credential,
        locale,
      )
      const nextWarnings = pruneSecretWarnings({
        existingWarnings: suggestion.secretWarnings ?? [],
        beforeText: targetContent,
        afterText: replacedContent,
        replacedSpans: replacementPairs,
        extractedSlices: collectExtractedSlices(replacementPairs, credential, input.fields),
        ...(input.warningIndex !== undefined ? { dropIndex: input.warningIndex } : {}),
        trackRemainingDeterministic: true,
        locale,
      })

      const [updatedSuggestion] = await tx
        .update(dreamSuggestions)
        .set({
          proposedContent: replacedContent,
          secretWarnings: nextWarnings.length > 0 ? nextWarnings : null,
        })
        .where(eq(dreamSuggestions.id, suggestion.id))
        .returning()
      return { credential, replacedContent, suggestionRow: updatedSuggestion! }
    })

    const [hydrated] = await hydrateDreamSuggestions(ctx.db, [distillOutcome.suggestionRow])
    return {
      credential: distillOutcome.credential,
      replacedContent: distillOutcome.replacedContent,
      suggestion: hydrated ?? null,
      autoApplied: false,
      affectedSuggestionIds: [distillOutcome.suggestionRow.id],
    }
  }

  // 面向已落库词条的整理建议，统一遵循 entries -> dream_suggestions -> credentials 锁序
  let targetEntryId: string
  if (input.targetShortId) {
    const [targetRow] = await ctx.db
      .select({ id: entries.id })
      .from(entries)
      .where(eq(entries.shortId, normalizeShortId(input.targetShortId)))
      .limit(1)
    if (!targetRow || !peek.entryIds.includes(targetRow.id)) {
      throw localizedMemoryError(400, locale, 'memory.extractTargetNotInSuggestion')
    }
    targetEntryId = targetRow.id
  } else {
    targetEntryId =
      peek.keepId && peek.entryIds.includes(peek.keepId) ? peek.keepId : peek.entryIds[0]!
  }

  const outcome = await withTx(ctx.db, async (tx, now) => {
    const [entry] = await tx
      .select()
      .from(entries)
      .where(eq(entries.id, targetEntryId))
      .for('update')
    if (!entry || entry.deletedAt !== null) {
      throw localizedMemoryError(
        409,
        locale,
        'memory.suggestionEntryDeleted',
        undefined,
        'entry_deleted',
      )
    }
    assertExpectedVersion(entry.version, input.expectedVersion, locale)

    const pendingSuggestions = await lockPendingSuggestionsForEntry(tx, entry.id)
    if (!pendingSuggestions.some((s) => s.id === suggestionId)) {
      const [exists] = await tx
        .select({ status: dreamSuggestions.status })
        .from(dreamSuggestions)
        .where(eq(dreamSuggestions.id, suggestionId))
        .limit(1)
      if (!exists) throw localizedMemoryError(404, locale, 'memory.suggestionNotFound')
      assertPendingStatus('decided', locale)
    }

    return executeEntryExtractionInTx(
      ctx,
      tx,
      now,
      entry,
      pendingSuggestions,
      suggestionId,
      input,
      locale,
    )
  })

  if (outcome.shouldEmbed) ctx.jobs?.enqueueEmbed(outcome.entryId)
  const hydratedSuggestion = outcome.activeSuggestionRow
    ? ((await hydrateDreamSuggestions(ctx.db, [outcome.activeSuggestionRow]))[0] ?? null)
    : null
  return {
    credential: outcome.credential,
    entryShortId: outcome.entryShortId,
    entryVersion: outcome.entryVersion,
    replacedContent: outcome.replacedContent,
    suggestion: outcome.autoApplied ? null : hydratedSuggestion,
    autoApplied: outcome.autoApplied,
    affectedSuggestionIds: outcome.affectedSuggestionIds,
  }
}

export async function extractCredentialFromEntry(
  ctx: ExtractCredentialContext,
  shortId: string,
  input: ExtractCredentialRequest,
  locale: Locale = DEFAULT_LOCALE,
): Promise<ExtractCredentialResponse> {
  if (!ctx.masterKey) throw localizedMemoryError(503, locale, 'cred.masterKeyRequiredSave')

  const normalizedShort = normalizeShortId(shortId)
  const outcome = await withTx(ctx.db, async (tx, now) => {
    const [entry] = await tx
      .select()
      .from(entries)
      .where(and(eq(entries.shortId, normalizedShort), isNull(entries.deletedAt)))
      .for('update')
    if (!entry) throw localizedMemoryError(404, locale, 'memory.notFound')
    assertExpectedVersion(entry.version, input.expectedVersion, locale)
    const pendingSuggestions = await lockPendingSuggestionsForEntry(tx, entry.id)
    return executeEntryExtractionInTx(ctx, tx, now, entry, pendingSuggestions, null, input, locale)
  })

  if (outcome.shouldEmbed) ctx.jobs?.enqueueEmbed(outcome.entryId)
  return {
    credential: outcome.credential,
    entryShortId: outcome.entryShortId,
    entryVersion: outcome.entryVersion,
    replacedContent: outcome.replacedContent,
    suggestion: null,
    autoApplied: false,
    affectedSuggestionIds: outcome.affectedSuggestionIds,
  }
}

export async function applyExtractCredentialSuggestionInTx(
  tx: Tx,
  now: Date,
  suggestion: SuggestionRow,
  target: EntryRow,
  overrides: ApplySuggestionRequest,
  effectiveVersionDrifted: boolean,
  locale: Locale,
): Promise<{
  entry: ApplySuggestionResponse['entry']
  outcome: DreamApplyOutcome
  embedIds: string[]
}> {
  if (overrides.content !== undefined) {
    if (effectiveVersionDrifted && overrides.content !== target.content) {
      throw localizedMemoryError(
        409,
        locale,
        'memory.suggestionContentModified',
        undefined,
        'version_conflict',
      )
    }
    if (overrides.content !== target.content) {
      if (overrides.content.length > ENTRY_CONTENT_MAX) {
        throw localizedMemoryError(400, locale, 'memory.extractContentTooLong', {
          max: ENTRY_CONTENT_MAX,
        })
      }
      const integrity = checkCaptureIntegrity(target.content, overrides.content)
      if (integrity.missingLinks.length > 0 || integrity.missingCreds.length > 0) {
        throw localizedMemoryError(400, locale, 'memory.extractLostReferences')
      }
      const changeSummary =
        cleanOptionalText(overrides.changeSummary) ??
        cleanOptionalText(suggestion.proposedChangeSummary) ??
        t(locale, 'memory.extractCredentialManualSummary')
      const updated = await updateEntryContentInTx(
        tx,
        now,
        target,
        overrides.content,
        'dream',
        changeSummary,
      )
      return {
        entry: {
          id: updated.id,
          shortId: updated.shortId,
          title: updated.title,
          version: updated.version,
          previousVersion: target.version,
        },
        outcome: 'applied',
        embedIds: updated.kind === 'entry' ? [updated.id] : [],
      }
    }
  }

  if (isExtractCredentialSatisfied(target.content, suggestion.secretWarnings)) {
    return {
      entry: {
        id: target.id,
        shortId: target.shortId,
        title: target.title,
        version: target.version,
      },
      outcome: 'already_satisfied',
      embedIds: [],
    }
  }
  throw localizedMemoryError(400, locale, 'memory.extractCredentialNeedsAction')
}
