import { hasEpisodeSignals } from '@kioku/contracts'
import { and, eq, isNotNull, isNull, or } from 'drizzle-orm'

import { stillValidSql } from '../access/scope'
import type { MasterKey } from '../crypto/keyring'
import type { Db } from '../db/client'
import { entries, entryEmbeddings, settings } from '../db/schema'
import { mutateSettingJson } from '../models/settingsJson'
import { loadResolvedModelForSlot } from '../models/store'
import { EMBEDDING_TEXT_VERSION } from './text'
import { embedEntryIds, type EmbedProgress } from './worker'

export const EMBEDDING_TEXT_VERSION_SETTING_KEY = 'embedding_text_version'
const BACKFILL_SCAN_CHUNK_SIZE = 500

export interface EmbedJobTarget {
  entryId: string
}

export async function runEmbedBatch(
  db: Db,
  masterKey: MasterKey | null,
  targets: readonly EmbedJobTarget[],
  signal?: AbortSignal,
  jobId?: string,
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

async function findActiveFormalEntryIds(db: Db): Promise<string[]> {
  const rows = await db
    .select({ id: entries.id })
    .from(entries)
    .where(and(eq(entries.kind, 'entry'), isNull(entries.deletedAt)))
  return rows.map((r) => r.id)
}

// 统计当前模型下待补齐向量的词条总数（含活跃正式词条与含结构化信号的活跃会话摘要）
export async function countMissingEmbeddings(db: Db, model: string): Promise<number> {
  return (await findMissingEmbeddingIds(db, model)).length
}

// 补齐当前模型下缺失向量的全部活跃正式词条，以及含结构化信号的活跃会话摘要；嵌入文本版本升级时同步重算内容哈希已变更的既有正式词条
export async function runBackfillEmbeddings(
  db: Db,
  masterKey: MasterKey | null,
  signal?: AbortSignal,
  onProgress?: (progress: EmbedProgress) => void,
  jobId?: string,
): Promise<number> {
  if (signal?.aborted) return 0
  const conn = await loadResolvedModelForSlot(db, masterKey, 'embedding')
  if (!conn || signal?.aborted) return 0

  const storedVersions = await loadEmbeddingTextVersions(db)
  const needsVersionReindex = (storedVersions[conn.model] ?? 1) < EMBEDDING_TEXT_VERSION

  const missingIds = await findMissingEmbeddingIds(db, conn.model)
  const targetIds = needsVersionReindex
    ? [...new Set([...missingIds, ...(await findActiveFormalEntryIds(db))])]
    : missingIds

  let updated = 0
  if (targetIds.length && !signal?.aborted) {
    const callMeta = {
      purpose: 'embed_backfill' as const,
      triggerSource: 'system' as const,
      ...(jobId ? { jobId } : {}),
    }
    if (targetIds.length <= BACKFILL_SCAN_CHUNK_SIZE) {
      updated = await embedEntryIds(db, masterKey, targetIds, signal, onProgress, callMeta)
    } else {
      onProgress?.({ processed: 0, total: targetIds.length, model: conn.model })
      let scannedSoFar = 0
      for (let i = 0; i < targetIds.length; i += BACKFILL_SCAN_CHUNK_SIZE) {
        if (signal?.aborted) break
        const chunkIds = targetIds.slice(i, i + BACKFILL_SCAN_CHUNK_SIZE)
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
        scannedSoFar += chunkIds.length
        onProgress?.({
          processed: Math.min(scannedSoFar, targetIds.length),
          total: targetIds.length,
          model: conn.model,
        })
      }
    }
  }

  if (needsVersionReindex && !signal?.aborted) {
    await markEmbeddingTextVersion(db, conn.model, EMBEDDING_TEXT_VERSION)
  }
  return updated
}
