import {
  checkCaptureIntegrity,
  checkMergeCaptureIntegrity,
  extractTargetShortIds,
  type CaptureIntegrity,
  type CapturePlanResponse,
  type MergeIntegritySource,
} from '@kioku/contracts'
import { and, inArray, isNull } from 'drizzle-orm'

import type { AccessScope } from '../access/scope'
import type { Db, Tx } from '../db/client'
import { entries } from '../db/schema'

// 仅控制台会话与不限场域的全权密钥允许查询全库链接存活态；受限密钥严禁探测跨场域 ID 存亡
export function canInspectGlobalLinkLiveness(scope: AccessScope): boolean {
  return scope.kind === 'console' || scope.allowedRealms === null
}

export function findRemovedShortIds(before: string, after: string): string[] {
  const beforeLinks = extractTargetShortIds(before)
  if (!beforeLinks.length) return []
  const afterSet = new Set(extractTargetShortIds(after))
  return beforeLinks.filter((id) => !afterSet.has(id))
}

export function findRemovedMergeShortIds(
  sources: readonly MergeIntegritySource[],
  after: string,
): string[] {
  const selfIds = new Set(sources.map((s) => s.shortId))
  const afterSet = new Set(extractTargetShortIds(after))
  const removed = new Set<string>()
  for (const item of sources) {
    for (const sid of extractTargetShortIds(item.content)) {
      if (!selfIds.has(sid) && !afterSet.has(sid)) removed.add(sid)
    }
  }
  return [...removed]
}

// 按唯一索引批量查询候选短 ID 中仍存活（未软删除）的集合；非完整数据库连接回退 undefined 保持纯语法校验
export async function loadLiveShortIds(
  tx: Db | Tx,
  candidateShortIds: readonly string[],
): Promise<ReadonlySet<string> | undefined> {
  if (!candidateShortIds.length) return new Set()
  if (typeof (tx as { execute?: unknown }).execute !== 'function') return undefined
  const unique = [...new Set(candidateShortIds)]
  const rows = await tx
    .select({ shortId: entries.shortId })
    .from(entries)
    .where(and(inArray(entries.shortId, unique), isNull(entries.deletedAt)))
  return new Set(rows.map((r) => r.shortId))
}

export async function loadLiveShortIdsForContents(
  tx: Db | Tx,
  contents: readonly string[],
  excludeShortIds?: ReadonlySet<string>,
): Promise<ReadonlySet<string> | undefined> {
  const ids = new Set<string>()
  for (const content of contents) {
    for (const sid of extractTargetShortIds(content)) {
      if (!excludeShortIds?.has(sid)) ids.add(sid)
    }
  }
  if (!ids.size) return new Set()
  return loadLiveShortIds(tx, [...ids])
}

export function extractDeadShortIds(
  contents: readonly string[],
  liveShortIds: ReadonlySet<string> | undefined,
  excludeShortIds?: ReadonlySet<string>,
): string[] {
  if (!liveShortIds) return []
  const dead = new Set<string>()
  for (const content of contents) {
    for (const sid of extractTargetShortIds(content)) {
      if (excludeShortIds?.has(sid)) continue
      if (!liveShortIds.has(sid)) dead.add(sid)
    }
  }
  return [...dead].sort()
}

export async function checkContentIntegrityWithDb(
  tx: Db | Tx,
  before: string,
  after: string,
): Promise<CaptureIntegrity> {
  const removed = findRemovedShortIds(before, after)
  if (!removed.length) return checkCaptureIntegrity(before, after)
  const liveShortIds = await loadLiveShortIds(tx, removed)
  return checkCaptureIntegrity(before, after, liveShortIds ? { liveShortIds } : undefined)
}

export async function checkMergeIntegrityWithDb(
  tx: Db | Tx,
  sources: readonly MergeIntegritySource[],
  baseContent: string,
  after: string,
): Promise<CaptureIntegrity> {
  const removed = findRemovedMergeShortIds(sources, after)
  if (!removed.length) return checkMergeCaptureIntegrity(sources, baseContent, after)
  const liveShortIds = await loadLiveShortIds(tx, removed)
  return checkMergeCaptureIntegrity(
    sources,
    baseContent,
    after,
    liveShortIds ? { liveShortIds } : undefined,
  )
}

export async function enrichCapturePlanDeadLinks(
  db: Db,
  scope: AccessScope,
  plan: CapturePlanResponse,
): Promise<CapturePlanResponse> {
  if (
    plan.action !== 'update' ||
    !plan.beforeContent ||
    !plan.proposedContent ||
    !canInspectGlobalLinkLiveness(scope)
  ) {
    return plan
  }
  const beforeLinks = extractTargetShortIds(plan.beforeContent)
  if (!beforeLinks.length) return plan
  const liveShortIds = await loadLiveShortIds(db, beforeLinks)
  if (!liveShortIds) return plan
  const deadLinkShortIds = beforeLinks.filter((id) => !liveShortIds.has(id)).sort()
  const integrity = checkCaptureIntegrity(plan.beforeContent, plan.proposedContent, {
    liveShortIds,
  })
  return {
    ...plan,
    integrity,
    ...(deadLinkShortIds.length ? { deadLinkShortIds } : {}),
  }
}
