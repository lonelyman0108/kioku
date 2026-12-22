import {
  DEFAULT_LOCALE,
  normalizeShortId,
  type EntryListItem,
  type EntrySnapshot,
  type EntryView,
  type Locale,
} from '@kioku/contracts'
import { eq } from 'drizzle-orm'

import type { AccessScope } from '../access/scope'
import { withTx, type Db } from '../db/client'
import { entries } from '../db/schema'
import { localizedMemoryError } from './errors'
import { markManualCheckedEpisodeVersion } from './suggestionLocking'

type EntryRow = typeof entries.$inferSelect

export function toEntryView(row: EntryRow): EntryView {
  return {
    id: row.id,
    shortId: row.shortId,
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
    deviceKey: row.deviceKey,
    projectSlug: row.projectSlug,
    validTo: row.validTo ? row.validTo.toISOString() : null,
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
    lastChangeSummary: row.lastChangeSummary,
    version: row.version,
    dreamChecked: row.dreamCheckedVersion >= row.version,
    lastRecalledAt: row.lastRecalledAt ? row.lastRecalledAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  }
}

export function toListItem(
  row: EntryRow,
  extra?: { snippet?: string; score?: number },
): EntryListItem {
  return {
    id: row.id,
    shortId: row.shortId,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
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
    lastChangeSummary: row.lastChangeSummary,
    charCount: row.content.length,
    version: row.version,
    dreamChecked: row.dreamCheckedVersion >= row.version,
    lastRecalledAt: row.lastRecalledAt ? row.lastRecalledAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    ...(extra?.snippet !== undefined ? { snippet: extra.snippet } : {}),
    ...(extra?.score !== undefined ? { score: extra.score } : {}),
  }
}

export function toSnapshot(row: EntryRow): EntrySnapshot {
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

// 仅控制台会话可将未删除会话摘要的整理水位推进至当前版本；不升版本号、不删信号向量、不动已有待确认建议
export async function markEpisodeDreamCheckedInDb(
  db: Db,
  scope: AccessScope,
  rawShortId: string,
  locale: Locale = DEFAULT_LOCALE,
): Promise<EntryView> {
  if (scope.kind !== 'console') {
    throw localizedMemoryError(403, locale, 'memory.markCheckedConsoleOnly')
  }
  const shortId = normalizeShortId(rawShortId)
  return withTx(db, async (tx) => {
    const [existing] = await tx
      .select()
      .from(entries)
      .where(eq(entries.shortId, shortId))
      .for('update')
    if (!existing || existing.deletedAt !== null) {
      throw localizedMemoryError(404, locale, 'memory.notFound')
    }
    if (existing.kind !== 'episode') {
      throw localizedMemoryError(400, locale, 'memory.markCheckedEpisodeOnly')
    }
    if (existing.dreamCheckedVersion >= existing.version) {
      await markManualCheckedEpisodeVersion(tx, existing.id, existing.version)
      return toEntryView(existing)
    }
    const [updated] = await tx
      .update(entries)
      .set({ dreamCheckedVersion: existing.version })
      .where(eq(entries.id, existing.id))
      .returning()
    await markManualCheckedEpisodeVersion(tx, existing.id, existing.version)
    return toEntryView(updated!)
  })
}
