import { createHash } from 'node:crypto'

import {
  MERGED_PROPOSED_LINKS_MAX,
  normalizeShortId,
  sanitizeLinkRelation,
  type DreamSuggestionKind,
  type ProposedLinkItem,
} from '@kioku/contracts'

import { clipChars } from '../recall/recall'

export const MAX_MERGED_REASON_CHARS = 300
export const VERSIONED_SOURCE_DISC_RE = /^(?:reconcile|from):(m-[2-9a-hjkmnp-tv-z]{6,8}):v(\d+)$/
const FROM_DISC_RE = /^from:(m-[2-9a-hjkmnp-tv-z]{6,8})$/
const SUPERSEDE_VERSION_SCAN_SPAN = 500
const NEWER_VERSION_SCAN_SPAN = 50

export function suggestionFingerprint(
  kind: DreamSuggestionKind,
  entryIds: readonly string[],
  entryVersions: readonly number[],
  discriminator?: string,
): string {
  const pairs = entryIds.map((id, i) => `${id}:${entryVersions[i]!}`).sort()
  const suffix = discriminator ? `|${discriminator}` : ''
  return createHash('sha256')
    .update(`${kind}|${pairs.join(',')}${suffix}`)
    .digest('hex')
}

function linkItemCompleteness(item: ProposedLinkItem, fallbackTitle?: string): number {
  let score = 0
  const effectiveTitle = item.targetTitle?.trim() || fallbackTitle
  if (item.targetTitle?.trim()) score += 1
  if (sanitizeLinkRelation(item.relation, item.targetShortId, effectiveTitle)) score += 1
  if (item.anchorHeading?.trim()) score += 1
  if (item.reason?.trim()) score += 1
  return score
}

function normalizeProposedLink(item: ProposedLinkItem): ProposedLinkItem | null {
  const targetShortId = normalizeShortId(item.targetShortId)
  if (!targetShortId) return null
  const targetTitle = item.targetTitle?.trim() || undefined
  const relation = sanitizeLinkRelation(item.relation, targetShortId, targetTitle) ?? undefined
  const anchorHeading = item.anchorHeading?.trim() || undefined
  const reason = item.reason?.trim() || undefined
  return {
    targetShortId,
    ...(targetTitle ? { targetTitle } : {}),
    ...(relation ? { relation } : {}),
    ...(anchorHeading ? { anchorHeading } : {}),
    ...(reason ? { reason } : {}),
  }
}

function mergeTwoLinkItems(
  existing: ProposedLinkItem,
  incoming: ProposedLinkItem,
): ProposedLinkItem {
  const mergedTitle = incoming.targetTitle?.trim() || existing.targetTitle?.trim() || undefined
  const primary =
    linkItemCompleteness(incoming, mergedTitle) > linkItemCompleteness(existing, mergedTitle)
      ? incoming
      : existing
  const secondary = primary === incoming ? existing : incoming
  const targetShortId = normalizeShortId(primary.targetShortId)
  const targetTitle = primary.targetTitle?.trim() || secondary.targetTitle?.trim() || undefined
  const relation =
    sanitizeLinkRelation(primary.relation, targetShortId, targetTitle) ??
    sanitizeLinkRelation(secondary.relation, targetShortId, targetTitle) ??
    undefined
  const anchorHeading =
    primary.anchorHeading?.trim() || secondary.anchorHeading?.trim() || undefined
  const reason = primary.reason?.trim() || secondary.reason?.trim() || undefined
  return {
    targetShortId,
    ...(targetTitle ? { targetTitle } : {}),
    ...(relation ? { relation } : {}),
    ...(anchorHeading ? { anchorHeading } : {}),
    ...(reason ? { reason } : {}),
  }
}

export function mergeProposedLinks(
  existing: readonly ProposedLinkItem[],
  incoming: readonly ProposedLinkItem[],
  persistedSet: ReadonlySet<string>,
  selfShortId: string,
  limit = MERGED_PROPOSED_LINKS_MAX,
): { merged: ProposedLinkItem[]; addedAny: boolean } {
  const selfNorm = normalizeShortId(selfShortId)
  const existingOrder: string[] = []
  const byTarget = new Map<string, ProposedLinkItem>()

  for (const raw of existing) {
    const item = normalizeProposedLink(raw)
    if (!item || item.targetShortId === selfNorm || persistedSet.has(item.targetShortId)) continue
    const prev = byTarget.get(item.targetShortId)
    if (prev) {
      byTarget.set(item.targetShortId, mergeTwoLinkItems(prev, item))
    } else {
      byTarget.set(item.targetShortId, item)
      existingOrder.push(item.targetShortId)
    }
  }

  const incomingDedup: ProposedLinkItem[] = []
  const incomingByTarget = new Map<string, ProposedLinkItem>()
  for (const raw of incoming) {
    const item = normalizeProposedLink(raw)
    if (!item || item.targetShortId === selfNorm || persistedSet.has(item.targetShortId)) continue
    const prev = incomingByTarget.get(item.targetShortId)
    if (prev) {
      incomingByTarget.set(item.targetShortId, mergeTwoLinkItems(prev, item))
    } else {
      incomingByTarget.set(item.targetShortId, item)
      incomingDedup.push(item)
    }
  }

  const cappedOrder = existingOrder.slice(0, limit)
  const existingKeys = new Set(cappedOrder)
  let addedAny = false

  for (const rawItem of incomingDedup) {
    const item = incomingByTarget.get(rawItem.targetShortId)!
    if (existingKeys.has(item.targetShortId)) {
      byTarget.set(item.targetShortId, mergeTwoLinkItems(byTarget.get(item.targetShortId)!, item))
      continue
    }
    if (cappedOrder.length >= limit) continue
    byTarget.set(item.targetShortId, item)
    cappedOrder.push(item.targetShortId)
    existingKeys.add(item.targetShortId)
    addedAny = true
  }

  return {
    merged: cappedOrder.map((sid) => byTarget.get(sid)!),
    addedAny,
  }
}

export function mergeSuggestionReasons(
  existing: string,
  incoming: string,
  maxChars = MAX_MERGED_REASON_CHARS,
): string {
  const parts: string[] = []
  const seen = new Set<string>()
  for (const raw of [existing, incoming]) {
    for (const segment of raw.split('；')) {
      const clean = segment.trim()
      if (!clean || seen.has(clean)) continue
      seen.add(clean)
      parts.push(clean)
    }
  }
  const joined = parts.join('；')
  return clipChars(joined || incoming.trim() || existing.trim(), maxChars)
}

export type SameSourceRelation = 'older' | 'same' | 'legacy_unversioned' | 'newer' | 'unrelated'

// 按来源短 ID 与版本号单调分类同目标 pending update 关系，禁止旧版本或无版本迟到建议反向淘汰新版建议
export function classifySameSourceUpdate(
  existingRow: { entryIds: string[]; entryVersions: number[]; fingerprint: string },
  incomingDiscriminator: string | undefined,
): SameSourceRelation {
  const matches = (disc?: string) =>
    existingRow.fingerprint ===
    suggestionFingerprint('update', existingRow.entryIds, existingRow.entryVersions, disc)

  if (!incomingDiscriminator) return matches() ? 'same' : 'unrelated'
  if (matches(incomingDiscriminator)) return 'same'

  const versionedMatch = VERSIONED_SOURCE_DISC_RE.exec(incomingDiscriminator)
  if (versionedMatch) {
    const sourceSid = versionedMatch[1]!
    const sourceVer = Number(versionedMatch[2]!)
    if (
      matches(`reconcile:${sourceSid}:v${sourceVer}`) ||
      matches(`from:${sourceSid}:v${sourceVer}`)
    ) {
      return 'same'
    }
    if (matches(`from:${sourceSid}`)) return 'legacy_unversioned'
    const minVer = Math.max(1, sourceVer - SUPERSEDE_VERSION_SCAN_SPAN)
    for (let v = sourceVer - 1; v >= minVer; v--) {
      if (matches(`reconcile:${sourceSid}:v${v}`) || matches(`from:${sourceSid}:v${v}`)) {
        return 'older'
      }
    }
    const maxVer = sourceVer + NEWER_VERSION_SCAN_SPAN
    for (let v = sourceVer + 1; v <= maxVer; v++) {
      if (matches(`reconcile:${sourceSid}:v${v}`) || matches(`from:${sourceSid}:v${v}`)) {
        return 'newer'
      }
    }
    return 'unrelated'
  }

  const fromMatch = FROM_DISC_RE.exec(incomingDiscriminator)
  if (fromMatch) {
    const sourceSid = fromMatch[1]!
    if (matches(`reconcile:${sourceSid}:v${1}`) || matches(`from:${sourceSid}:v${1}`)) return 'same'
    for (let v = 2; v <= NEWER_VERSION_SCAN_SPAN; v++) {
      if (matches(`reconcile:${sourceSid}:v${v}`) || matches(`from:${sourceSid}:v${v}`)) {
        return 'newer'
      }
    }
  }
  return 'unrelated'
}
