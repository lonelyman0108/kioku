import { hasEpisodeSignals } from '@kioku/contracts'
import { and, asc, eq, gt, isNotNull, isNull, or } from 'drizzle-orm'

import { stillValidSql } from '../access/scope'
import type { MasterKey } from '../crypto/keyring'
import type { Db } from '../db/client'
import { entries, entryEmbeddings, settings } from '../db/schema'
import { mutateSettingJson } from '../models/settingsJson'
import { loadResolvedModelForSlot } from '../models/store'
import { buildEmbeddingText, EMBEDDING_TEXT_VERSION, embeddingContentHash } from './text'
import { embedEntryIds, type EmbedProgress } from './worker'

export const EMBEDDING_TEXT_VERSION_SETTING_KEY = 'embedding_text_version'
const BACKFILL_SCAN_CHUNK_SIZE = 200
const BACKFILL_EMBED_CHUNK_SIZE = 500

export interface EmbedJobTarget {
  entryId: string
}

export async function runEmbedBatch(
  db: Db,
  masterKey: MasterKey | null,
  targets: readonly EmbedJobTarget[],
  signal?: AbortSignal,
  jobId?: string,
  callbacks?: RunBackfillCallbacks,
): Promise<number> {
  return embedEntryIds(
    db,
    masterKey,
    targets.map((t) => t.entryId),
    signal,
    undefined,
    {
      purpose: 'embed_entry',
      triggerSource: 'system',
      ...(jobId ? { jobId } : {}),
      ...(callbacks?.onStaleSkipped ? { onStaleSkipped: callbacks.onStaleSkipped } : {}),
      ...(callbacks?.onChunkCommitted ? { onChunkCommitted: callbacks.onChunkCommitted } : {}),
    },
  )
}

async function findMissingEmbeddingIds(db: Db, model: string): Promise<string[]> {
  const rows = await db
    .select({ id: entries.id, kind: entries.kind, disclosure: entries.disclosure })
    .from(entries)
    .leftJoin(
      entryEmbeddings,
      and(eq(entryEmbeddings.entryId, entries.id), eq(entryEmbeddings.model, model)),
    )
    .where(
      and(
        isNull(entries.deletedAt),
        isNull(entryEmbeddings.entryId),
        or(
          eq(entries.kind, 'entry'),
          and(eq(entries.kind, 'episode'), stillValidSql(), isNotNull(entries.disclosure)),
        ),
      ),
    )

  return rows.filter((r) => r.kind === 'entry' || hasEpisodeSignals(r.disclosure)).map((r) => r.id)
}

function parseEmbeddingTextVersions(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const parsed: Record<string, number> = {}
  for (const [model, version] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof version === 'number' && Number.isInteger(version) && version >= 1) {
      parsed[model] = version
    }
  }
  return parsed
}

async function loadEmbeddingTextVersions(db: Db): Promise<Record<string, number>> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, EMBEDDING_TEXT_VERSION_SETTING_KEY))
    .limit(1)
  return parseEmbeddingTextVersions(row?.value)
}

async function markEmbeddingTextVersion(db: Db, model: string, version: number): Promise<void> {
  await mutateSettingJson(db, EMBEDDING_TEXT_VERSION_SETTING_KEY, {
    defaultValue: () => ({}),
    parse: parseEmbeddingTextVersions,
    mutate: (current) => {
      if ((current[model] ?? 0) >= version) {
        return { next: current, changed: false }
      }
      return { next: { ...current, [model]: version }, changed: true }
    },
  })
}

// 按主键分页流式遍历缺失向量行或内容哈希已漂移的词条，降低单页正文内存负载并避免基于时间戳误判
async function visitPendingBackfillIds(
  db: Db,
  model: string,
  onMatch: (entryId: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  let lastId: string | null = null

  while (!signal?.aborted) {
    const conditions = [
      isNull(entries.deletedAt),
      or(
        eq(entries.kind, 'entry'),
        and(eq(entries.kind, 'episode'), stillValidSql(), isNotNull(entries.disclosure)),
      ),
    ]
    if (lastId !== null) {
      conditions.push(gt(entries.id, lastId))
    }

    const rows = await db
      .select({
        id: entries.id,
        kind: entries.kind,
        title: entries.title,
        summary: entries.summary,
        disclosure: entries.disclosure,
        content: entries.content,
        envs: entries.envs,
        realms: entries.realms,
        projects: entries.projects,
        runtimes: entries.runtimes,
        existingHash: entryEmbeddings.contentHash,
      })
      .from(entries)
      .leftJoin(
        entryEmbeddings,
        and(eq(entryEmbeddings.entryId, entries.id), eq(entryEmbeddings.model, model)),
      )
      .where(and(...conditions))
      .orderBy(asc(entries.id))
      .limit(BACKFILL_SCAN_CHUNK_SIZE)

    if (!rows.length) break

    for (const row of rows) {
      const text = buildEmbeddingText(row)
      if (!text) continue
      if (row.existingHash === null || row.existingHash !== embeddingContentHash(text)) {
        onMatch(row.id)
      }
    }

    lastId = rows[rows.length - 1]!.id
    if (rows.length < BACKFILL_SCAN_CHUNK_SIZE) break
  }
}

export async function findPendingBackfillIds(
  db: Db,
  model: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const pendingIds: string[] = []
  await visitPendingBackfillIds(db, model, (id) => pendingIds.push(id), signal)
  return pendingIds
}

// 统计当前模型下缺失向量行或内容哈希已过期的待补齐词条总数（仅累计计数，不缓存全部 ID）
export async function countPendingBackfillEmbeddings(db: Db, model: string): Promise<number> {
  let pending = 0
  await visitPendingBackfillIds(db, model, () => {
    pending++
  })
  return pending
}

// 统计当前模型下待补齐向量的词条总数（仅统计缺失向量行的活跃正式词条与带信号活跃会话摘要）
export async function countMissingEmbeddings(db: Db, model: string): Promise<number> {
  return (await findMissingEmbeddingIds(db, model)).length
}

export interface RunBackfillCallbacks {
  onStaleSkipped?: ((entryIds: readonly string[]) => Promise<void> | void) | undefined
  onChunkCommitted?:
    ((writtenCount: number, writtenEntryIds: readonly string[]) => void) | undefined
}

// 补齐当前模型下缺失或内容哈希已漂移的全部活跃正式词条与带信号活跃会话摘要，并在嵌入文本版本升级完成后记录版本号
export async function runBackfillEmbeddings(
  db: Db,
  masterKey: MasterKey | null,
  signal?: AbortSignal,
  onProgress?: (progress: EmbedProgress) => void,
  jobId?: string,
  callbacks?: RunBackfillCallbacks,
): Promise<number> {
  if (signal?.aborted) return 0
  const conn = await loadResolvedModelForSlot(db, masterKey, 'embedding')
  if (!conn || signal?.aborted) return 0

  const storedVersions = await loadEmbeddingTextVersions(db)
  const needsVersionReindex = (storedVersions[conn.model] ?? 1) < EMBEDDING_TEXT_VERSION

  const targetIds = await findPendingBackfillIds(db, conn.model, signal)

  let updated = 0
  let hadDeferred = false
  if (targetIds.length && !signal?.aborted) {
    const callMeta = {
      purpose: 'embed_backfill' as const,
      triggerSource: 'system' as const,
      ...(jobId ? { jobId } : {}),
      onStaleSkipped: async (entryIds: readonly string[]) => {
        if (entryIds.length > 0) hadDeferred = true
        await callbacks?.onStaleSkipped?.(entryIds)
      },
      ...(callbacks?.onChunkCommitted ? { onChunkCommitted: callbacks.onChunkCommitted } : {}),
    }
    if (targetIds.length <= BACKFILL_EMBED_CHUNK_SIZE) {
      updated = await embedEntryIds(db, masterKey, targetIds, signal, onProgress, callMeta)
    } else {
      onProgress?.({ processed: 0, total: targetIds.length, model: conn.model })
      let scannedSoFar = 0
      for (let i = 0; i < targetIds.length; i += BACKFILL_EMBED_CHUNK_SIZE) {
        if (signal?.aborted) break
        const chunkIds = targetIds.slice(i, i + BACKFILL_EMBED_CHUNK_SIZE)
        const baseScanned = scannedSoFar
        updated += await embedEntryIds(
          db,
          masterKey,
          chunkIds,
          signal,
          onProgress
            ? (p) => {
                onProgress({
                  processed: Math.min(baseScanned + p.processed, targetIds.length),
                  total: targetIds.length,
                  model: p.model,
                })
              }
            : undefined,
          callMeta,
        )
        if (signal?.aborted) break
        scannedSoFar += chunkIds.length
        onProgress?.({
          processed: Math.min(scannedSoFar, targetIds.length),
          total: targetIds.length,
          model: conn.model,
        })
      }
    }
  }

  if (needsVersionReindex && !signal?.aborted && !hadDeferred) {
    await markEmbeddingTextVersion(db, conn.model, EMBEDDING_TEXT_VERSION)
  }
  return updated
}
