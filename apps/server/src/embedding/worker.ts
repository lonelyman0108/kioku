import type { EmbeddingCoverage, ModelCallTriggerSource } from '@kioku/contracts'
import { and, count, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'

import { stillValidSql } from '../access/scope'
import type { MasterKey } from '../crypto/keyring'
import type { Db } from '../db/client'
import { entries, entryEmbeddings } from '../db/schema'
import { getEnvDefaultLocale, loadInstanceLocale } from '../i18n'
import { embedTexts } from '../models/client'
import { loadResolvedModelForSlot } from '../models/store'
import { buildEmbeddingText, embeddingContentHash } from './text'

export const EMBED_BATCH = 32
export const EMBED_BATCH_MAX_CHARS = 24_000

// 按条数上限与累计字符预算拆批，单条超预算时独立成批，防止单次请求超出模型批次 token 上限
export function packEmbeddingBatches<T extends { text: string }>(
  items: readonly T[],
  maxItems = EMBED_BATCH,
  maxChars = EMBED_BATCH_MAX_CHARS,
): T[][] {
  if (!items.length) return []
  const itemLimit = Number.isNaN(maxItems) ? EMBED_BATCH : Math.max(1, Math.floor(maxItems))
  const charLimit = Number.isNaN(maxChars)
    ? EMBED_BATCH_MAX_CHARS
    : Math.max(1, Math.floor(maxChars))
  const batches: T[][] = []
  let current: T[] = []
  let currentChars = 0

  for (const item of items) {
    const itemChars = item.text.length
    if (
      current.length > 0 &&
      (current.length >= itemLimit || currentChars + itemChars > charLimit)
    ) {
      batches.push(current)
      current = []
      currentChars = 0
    }
    current.push(item)
    currentChars += itemChars
  }
  if (current.length > 0) {
    batches.push(current)
  }
  return batches
}

export interface EmbedCallMeta {
  purpose?: 'embed_entry' | 'embed_backfill' | undefined
  triggerSource?: ModelCallTriggerSource | undefined
  jobId?: string | undefined
}

export async function getEmbeddingCoverage(
  db: Db,
  masterKey: MasterKey | null,
): Promise<EmbeddingCoverage> {
  const modelCfg = await loadResolvedModelForSlot(db, masterKey, 'embedding').catch(() => null)
  const [totalRow] = await db
    .select({ n: count() })
    .from(entries)
    .where(and(eq(entries.kind, 'entry'), isNull(entries.deletedAt)))
  const total = totalRow?.n ?? 0
  if (!modelCfg) {
    return { total, embedded: 0, model: null }
  }
  const [embRow] = await db
    .select({ n: count() })
    .from(entryEmbeddings)
    .innerJoin(entries, eq(entries.id, entryEmbeddings.entryId))
    .where(
      and(
        eq(entries.kind, 'entry'),
        isNull(entries.deletedAt),
        eq(entryEmbeddings.model, modelCfg.model),
      ),
    )
  return { total, embedded: embRow?.n ?? 0, model: modelCfg.model }
}

export interface EmbedProgress {
  processed: number
  total: number
  model: string
}

// 为给定词条批次计算并写入向量；内容哈希未变时跳过请求
export async function embedEntryIds(
  db: Db,
  masterKey: MasterKey | null,
  entryIds: readonly string[],
  signal?: AbortSignal,
  onProgress?: (progress: EmbedProgress) => void,
  callMeta?: EmbedCallMeta,
): Promise<number> {
  if (!entryIds.length) return 0
  const locale = await loadInstanceLocale(db).catch(() => getEnvDefaultLocale())
  const conn = await loadResolvedModelForSlot(db, masterKey, 'embedding', undefined, locale)
  if (!conn) return 0

  const uniqueIds = [...new Set(entryIds)]
  const rows = await db
    .select()
    .from(entries)
    .where(
      and(
        inArray(entries.id, uniqueIds),
        isNull(entries.deletedAt),
        or(
          eq(entries.kind, 'entry'),
          and(eq(entries.kind, 'episode'), stillValidSql(), isNotNull(entries.disclosure)),
        ),
      ),
    )
  if (!rows.length) return 0

  const existing = await db
    .select({
      entryId: entryEmbeddings.entryId,
      contentHash: entryEmbeddings.contentHash,
    })
    .from(entryEmbeddings)
    .where(
      and(
        inArray(
          entryEmbeddings.entryId,
          rows.map((r) => r.id),
        ),
        eq(entryEmbeddings.model, conn.model),
      ),
    )
  const hashById = new Map(existing.map((e) => [e.entryId, e.contentHash]))

  const pending: { id: string; shortId: string; text: string; hash: string }[] = []
  for (const row of rows) {
    const text = buildEmbeddingText(row)
    if (!text) continue
    const hash = embeddingContentHash(text)
    if (hashById.get(row.id) === hash) continue
    pending.push({ id: row.id, shortId: row.shortId, text, hash })
  }
  if (!pending.length) return 0

  onProgress?.({ processed: 0, total: pending.length, model: conn.model })

  let updated = 0
  for (const chunk of packEmbeddingBatches(pending, EMBED_BATCH, EMBED_BATCH_MAX_CHARS)) {
    if (signal?.aborted) break
    let vectors: number[][]
    try {
      vectors = await embedTexts(
        conn,
        chunk.map((c) => c.text),
        {
          maxRetries: 1,
          ...(signal ? { signal } : {}),
          callContext: {
            purpose: callMeta?.purpose ?? 'embed_entry',
            triggerSource: callMeta?.triggerSource ?? 'system',
            entryIds: chunk.map((c) => c.id),
            entryShortIds: chunk.map((c) => c.shortId),
            ...(callMeta?.jobId ? { jobId: callMeta.jobId } : {}),
          },
          locale,
        },
      )
    } catch (err) {
      if (signal?.aborted) break
      throw err
    }
    if (signal?.aborted) break
    // 按主键顺序执行单条批量多行 UPSERT，减少写库往返并避免并发交叉加锁死锁
    const upsertRows = chunk
      .map((item, idx) => ({
        entryId: item.id,
        model: conn.model,
        contentHash: item.hash,
        embedding: vectors[idx]!,
        updatedAt: sql`now()`,
      }))
      .sort((a, b) => (a.entryId < b.entryId ? -1 : a.entryId > b.entryId ? 1 : 0))
    await db
      .insert(entryEmbeddings)
      .values(upsertRows)
      .onConflictDoUpdate({
        target: [entryEmbeddings.entryId, entryEmbeddings.model],
        set: {
          contentHash: sql`excluded.content_hash`,
          embedding: sql`excluded.embedding`,
          updatedAt: sql`now()`,
        },
      })
    updated += chunk.length
    onProgress?.({ processed: updated, total: pending.length, model: conn.model })
  }
  return updated
}

// 切换模型时清理旧模型向量，再通过补齐任务重新生成
export async function purgeStaleEmbeddings(db: Db, keepModel: string | null): Promise<number> {
  const deleted = keepModel
    ? await db
        .delete(entryEmbeddings)
        .where(ne(entryEmbeddings.model, keepModel))
        .returning({ entryId: entryEmbeddings.entryId })
    : await db.delete(entryEmbeddings).returning({ entryId: entryEmbeddings.entryId })
  return deleted.length
}
