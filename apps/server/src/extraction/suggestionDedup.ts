import { createHash } from 'node:crypto'

import {
  DREAM_SECRET_WARNING_LABEL_MAX,
  DREAM_SECRET_WARNING_LOCATION_MAX,
  DREAM_SECRET_WARNINGS_MAX,
  MERGED_PROPOSED_LINKS_MAX,
  normalizeShortId,
  sanitizeLinkRelation,
  type DreamSecretWarning,
  type DreamSuggestionKind,
  type ProposedLinkItem,
} from '@kioku/contracts'

import { clipChars } from '../recall/recall'

export const MAX_MERGED_REASON_CHARS = 300
export const VERSIONED_SOURCE_DISC_RE = /^(?:reconcile|from):(m-[2-9a-hjkmnp-tv-z]{6,8}):v(\d+)$/
const FROM_VERSIONED_DISC_RE = /^from:(m-[2-9a-hjkmnp-tv-z]{6,8}):v(\d+)$/
const FROM_DISC_RE = /^from:(m-[2-9a-hjkmnp-tv-z]{6,8})$/
const FROM_BATCH_ITEM_RE = /^(m-[2-9a-hjkmnp-tv-z]{6,8}):v(\d+)$/
const HABIT_SET_ITEM_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):v(\d+)$/
const SELF_DESCRIBING_MULTI_SOURCE_RE = /^(?:from_batch|habit_set):/
const SELF_DESCRIBING_DISC_MAX_CHARS = 1800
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
  const digest = createHash('sha256')
    .update(`${kind}|${pairs.join(',')}${suffix}`)
    .digest('hex')
  if (
    kind === 'update' &&
    discriminator &&
    SELF_DESCRIBING_MULTI_SOURCE_RE.test(discriminator) &&
    discriminator.length <= SELF_DESCRIBING_DISC_MAX_CHARS
  ) {
    return `${digest}|${discriminator}`
  }
  return digest
}

export function habitClusterDiscriminator(
  rows: readonly { id: string; version: number }[],
): string {
  const key = rows
    .map((r) => `${r.id}:${r.version}`)
    .sort()
    .join(',')
  return `habit:${createHash('sha256').update(key).digest('hex').slice(0, 16)}`
}

export function habitSetDiscriminator(rows: readonly { id: string; version: number }[]): string {
  const key = rows
    .map((r) => `${r.id.toLowerCase()}:v${r.version}`)
    .sort()
    .join(',')
  return `habit_set:${key}`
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

export function mergeSecretWarnings(
  existing: readonly DreamSecretWarning[] | null | undefined,
  incoming: readonly DreamSecretWarning[] | null | undefined,
  max = DREAM_SECRET_WARNINGS_MAX,
): DreamSecretWarning[] | null {
  const merged: DreamSecretWarning[] = []
  const seen = new Set<string>()
  for (const list of [existing, incoming]) {
    if (!list?.length) continue
    for (const item of list) {
      if (merged.length >= max) break
      const label = clipChars(item.label.trim(), DREAM_SECRET_WARNING_LABEL_MAX).trim()
      if (!label) continue
      const location = item.location?.trim()
        ? clipChars(item.location.trim(), DREAM_SECRET_WARNING_LOCATION_MAX).trim()
        : undefined
      const key = `${label.toLowerCase()}\0${(location ?? '').toLowerCase()}`
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(location ? { label, location } : { label })
    }
    if (merged.length >= max) break
  }
  return merged.length ? merged : null
}

export function mergeSecretWarningsIfChanged(
  existing: readonly DreamSecretWarning[] | null | undefined,
  incoming: readonly DreamSecretWarning[] | null | undefined,
): { changed: boolean; merged: DreamSecretWarning[] | null } {
  const base = mergeSecretWarnings(null, existing)
  const merged = mergeSecretWarnings(base, incoming)
  return {
    changed: JSON.stringify(base ?? null) !== JSON.stringify(merged ?? null),
    merged,
  }
}

// 查找簇内锚点指向同簇邻居的既有 pending update（同时兼容带版本与历史无版本区分符）
export function findAnchorPendingUpdateId(
  pendingByFingerprint: ReadonlyMap<string, string>,
  peer: { id: string; version: number },
  anchor: { shortId: string; version: number },
): string | undefined {
  const sid = normalizeShortId(anchor.shortId)
  return (
    pendingByFingerprint.get(
      suggestionFingerprint('update', [peer.id], [peer.version], `from:${sid}:v${anchor.version}`),
    ) ??
    pendingByFingerprint.get(
      suggestionFingerprint('update', [peer.id], [peer.version], `from:${sid}`),
    )
  )
}

export function parseVersionedFromDisc(
  disc: string | undefined,
): { sid: string; ver: number } | null {
  if (!disc) return null
  const m = FROM_VERSIONED_DISC_RE.exec(disc)
  if (!m) return null
  const ver = Number(m[2]!)
  if (!Number.isInteger(ver) || ver < 1) return null
  return { sid: m[1]!, ver }
}

export function parseMultiSourceDisc(
  disc: string | undefined,
): { kind: 'from_batch' | 'habit_set'; pairs: { key: string; ver: number }[] } | null {
  if (!disc) return null
  const isBatch = disc.startsWith('from_batch:')
  const isHabit = !isBatch && disc.startsWith('habit_set:')
  if (!isBatch && !isHabit) return null
  const body = disc.slice(isBatch ? 'from_batch:'.length : 'habit_set:'.length)
  const parts = body.split(',')
  if (parts.length < 2) return null
  const itemRe = isBatch ? FROM_BATCH_ITEM_RE : HABIT_SET_ITEM_RE
  const pairs: { key: string; ver: number }[] = []
  const seenKeys = new Set<string>()
  for (const part of parts) {
    const item = itemRe.exec(part)
    if (!item) return null
    const key = item[1]!
    const ver = Number(item[2]!)
    if (!Number.isInteger(ver) || ver < 1 || seenKeys.has(key)) return null
    seenKeys.add(key)
    pairs.push({ key, ver })
  }
  pairs.sort((a, b) => a.key.localeCompare(b.key))
  return { kind: isBatch ? 'from_batch' : 'habit_set', pairs }
}

function compareMultiSourceVectors(
  existingPairs: readonly { key: string; ver: number }[],
  incomingPairs: readonly { key: string; ver: number }[],
): SameSourceRelation {
  if (existingPairs.length !== incomingPairs.length) return 'unrelated'
  let anyLt = false
  let anyGt = false
  for (let i = 0; i < existingPairs.length; i++) {
    const a = existingPairs[i]!
    const b = incomingPairs[i]!
    if (a.key !== b.key) return 'unrelated'
    if (a.ver < b.ver) anyLt = true
    else if (a.ver > b.ver) anyGt = true
    if (anyLt && anyGt) return 'unrelated'
  }
  if (!anyLt && !anyGt) return 'same'
  return anyLt ? 'older' : 'newer'
}

export interface LegacyHabitCandidate {
  disc: string
  rel: 'older' | 'newer'
}

// 依据成员最新历史事件倒序反向回放旧版 habit:<16hex> 候选向量，避免窗口截断丢失早期静止成员版本
export function buildLegacyHabitCandidates(
  incomingPairs: readonly { key: string; ver: number }[],
  recentHistoryDesc: readonly { entryId: string; version: number }[] = [],
): LegacyHabitCandidate[] {
  const candidates: LegacyHabitCandidate[] = []
  const seenVecKeys = new Set<string>()
  const tryAdd = (vec: readonly { key: string; ver: number }[]) => {
    const vecKey = vec.map((v) => v.ver).join(',')
    if (seenVecKeys.has(vecKey)) return
    seenVecKeys.add(vecKey)
    const rel = compareMultiSourceVectors(vec, incomingPairs)
    if (rel === 'older' || rel === 'newer') {
      candidates.push({
        disc: habitClusterDiscriminator(vec.map((v) => ({ id: v.key, version: v.ver }))),
        rel,
      })
    }
  }

  const keySet = new Set(incomingPairs.map((p) => p.key))
  const validEvents: { id: string; version: number }[] = []
  const maxVerById = new Map(incomingPairs.map((p) => [p.key, p.ver]))
  for (const ev of recentHistoryDesc) {
    const id = ev.entryId.toLowerCase()
    if (!keySet.has(id) || !Number.isInteger(ev.version) || ev.version < 1) continue
    validEvents.push({ id, version: ev.version })
    if (ev.version > maxVerById.get(id)!) maxVerById.set(id, ev.version)
  }

  // 预计算每条事件对应的前序版本（同成员在倒序流中的下一条更早事件版本，缺省回退 version - 1）
  const prevVersionForEvent = new Array<number>(validEvents.length)
  const lastSeenOlderById = new Map<string, number>()
  for (let i = validEvents.length - 1; i >= 0; i--) {
    const ev = validEvents[i]!
    const olderVer = lastSeenOlderById.get(ev.id)
    prevVersionForEvent[i] =
      olderVer !== undefined && olderVer < ev.version ? olderVer : Math.max(1, ev.version - 1)
    lastSeenOlderById.set(ev.id, ev.version)
  }

  // 从各成员当前/最新已知版本出发沿事件倒序回退，每一步精确还原该次变更前的完整集群向量
  const state = new Map(maxVerById)
  tryAdd(incomingPairs.map((p) => ({ key: p.key, ver: state.get(p.key)! })))
  for (let i = 0; i < validEvents.length; i++) {
    const ev = validEvents[i]!
    const prevVer = prevVersionForEvent[i]!
    if (state.get(ev.id)! > prevVer) {
      state.set(ev.id, prevVer)
      tryAdd(incomingPairs.map((p) => ({ key: p.key, ver: state.get(p.key)! })))
    }
  }

  tryAdd(incomingPairs.map((p) => ({ key: p.key, ver: 1 })))
  for (let i = 0; i < incomingPairs.length; i++) {
    if (incomingPairs[i]!.ver <= 1) continue
    tryAdd(
      incomingPairs.map((p, idx) => ({
        key: p.key,
        ver: idx === i ? p.ver - 1 : p.ver,
      })),
    )
  }
  return candidates
}

// 兼容升级前历史指纹：无版本 from:<sid>（调用方按来源版本时间线复核）以及同版本同成员的旧 habit:<16hex>
export function legacyEquivalentFingerprints(
  kind: DreamSuggestionKind,
  entryIds: readonly string[],
  entryVersions: readonly number[],
  discriminator: string | undefined,
): string[] {
  if (kind !== 'update' || entryIds.length !== 1 || !discriminator) return []
  const fromInfo = parseVersionedFromDisc(discriminator)
  if (fromInfo) {
    return [suggestionFingerprint('update', entryIds, entryVersions, `from:${fromInfo.sid}`)]
  }
  const multi = parseMultiSourceDisc(discriminator)
  if (multi?.kind === 'habit_set') {
    const legacyDisc = habitClusterDiscriminator(
      multi.pairs.map((p) => ({ id: p.key, version: p.ver })),
    )
    return [suggestionFingerprint('update', entryIds, entryVersions, legacyDisc)]
  }
  return []
}

export function matchesHabitClusterSuggestions(
  existing: {
    updateRecords: readonly { entryId: string; version: number; fingerprint: string }[]
    distillRecords: readonly {
      entryIds: readonly string[]
      entryVersions: readonly number[]
      fingerprint: string
    }[]
  },
  clusterRows: readonly { id: string; version: number }[],
  clusterDisc: string,
): boolean {
  const habitSetDisc = habitSetDiscriminator(clusterRows)
  return (
    existing.updateRecords.some((u) => {
      const setFp = suggestionFingerprint('update', [u.entryId], [u.version], habitSetDisc)
      if (setFp === u.fingerprint) return true
      return (
        suggestionFingerprint('update', [u.entryId], [u.version], clusterDisc) === u.fingerprint
      )
    }) ||
    existing.distillRecords.some(
      (d) =>
        suggestionFingerprint('distill_episode', d.entryIds, d.entryVersions, clusterDisc) ===
        d.fingerprint,
    )
  )
}

export type SameSourceRelation = 'older' | 'same' | 'legacy_unversioned' | 'newer' | 'unrelated'

// 按来源短 ID 与版本号单调分类同目标 pending update 关系，禁止旧版本或无版本迟到建议反向淘汰新版建议
export function classifySameSourceUpdate(
  existingRow: { entryIds: string[]; entryVersions: number[]; fingerprint: string },
  incomingDiscriminator: string | undefined,
  options?: { legacyHabitCandidates?: readonly LegacyHabitCandidate[] | undefined },
): SameSourceRelation {
  const matches = (disc?: string) =>
    existingRow.fingerprint ===
    suggestionFingerprint('update', existingRow.entryIds, existingRow.entryVersions, disc)

  if (!incomingDiscriminator) return matches() ? 'same' : 'unrelated'

  // 多源自描述格式先做字符串/向量比较，无关行完全跳过 SHA-256 计算
  const incomingMulti = parseMultiSourceDisc(incomingDiscriminator)
  if (incomingMulti) {
    const sep = existingRow.fingerprint.indexOf('|')
    if (sep >= 0) {
      const existingDisc = existingRow.fingerprint.slice(sep + 1)
      const existingMulti = parseMultiSourceDisc(existingDisc)
      if (existingMulti && existingMulti.kind === incomingMulti.kind) {
        const rel = compareMultiSourceVectors(existingMulti.pairs, incomingMulti.pairs)
        if (rel !== 'unrelated' && matches(existingDisc)) return rel
      }
      return 'unrelated'
    }
    if (incomingMulti.kind === 'habit_set') {
      const sameLegacy = habitClusterDiscriminator(
        incomingMulti.pairs.map((p) => ({ id: p.key, version: p.ver })),
      )
      if (matches(sameLegacy)) return 'same'
      const candidates =
        options?.legacyHabitCandidates ?? buildLegacyHabitCandidates(incomingMulti.pairs)
      for (const cand of candidates) {
        if (matches(cand.disc)) return cand.rel
      }
    }
    return 'unrelated'
  }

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
