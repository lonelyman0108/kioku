import {
  hasEpisodeSignals,
  type EmbeddingCoverage,
  type ModelCallTriggerSource,
} from '@kioku/contracts'
import { and, asc, count, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'

import { stillValidSql } from '../access/scope'
import type { MasterKey } from '../crypto/keyring'
import { withTx, type Db } from '../db/client'
import { entries, entryEmbeddings } from '../db/schema'
import { getEnvDefaultLocale, loadInstanceLocale } from '../i18n'
import { embedTexts, ModelClientError } from '../models/client'
import { loadResolvedModelForSlot } from '../models/store'
import {
  buildEmbeddingText,
  type EmbeddableEntry,
  EMBEDDING_CONTENT_FALLBACK_CHARS,
  embeddingContentHash,
} from './text'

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
  onStaleSkipped?: ((entryIds: readonly string[]) => void) | undefined
}

function isRowStillEmbeddable(
  row: Pick<typeof entries.$inferSelect, 'deletedAt' | 'kind' | 'validTo' | 'disclosure'>,
  now: Date,
): boolean {
  if (row.deletedAt !== null) return false
  if (row.kind === 'entry') return true
  if (row.kind !== 'episode') return false
  if (row.validTo !== null && row.validTo <= now) return false
  return hasEpisodeSignals(row.disclosure)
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

// 仅对请求载荷/上下文长度类错误触发拆批与降级，排除 HTTP 200 维度不匹配等模型配置错误
function isRecoverableEmbedPayloadError(err: unknown): err is ModelClientError {
  if (!(err instanceof ModelClientError)) return false
  if (err.category === 'context_length') return true
  return err.category === 'bad_request' && (err.status === 400 || err.status === 422)
}

interface PendingEmbedItem {
  id: string
  shortId: string
  row: EmbeddableEntry
  text: string
  hash: string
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

  const pending: PendingEmbedItem[] = []
  for (const row of rows) {
    const text = buildEmbeddingText(row)
    if (!text) continue
    const hash = embeddingContentHash(text)
    if (hashById.get(row.id) === hash) continue
    pending.push({ id: row.id, shortId: row.shortId, row, text, hash })
  }
  if (!pending.length) return 0

  onProgress?.({ processed: 0, total: pending.length, model: conn.model })

  let updated = 0
  let processed = 0

  const buildEmbedOptions = (items: readonly PendingEmbedItem[]) => ({
    maxRetries: 1,
    ...(signal ? { signal } : {}),
    callContext: {
      purpose: callMeta?.purpose ?? 'embed_entry',
      triggerSource: callMeta?.triggerSource ?? 'system',
      entryIds: items.map((c) => c.id),
      entryShortIds: items.map((c) => c.shortId),
      ...(callMeta?.jobId ? { jobId: callMeta.jobId } : {}),
    },
    locale,
  })

  const upsertChunk = async (
    items: readonly PendingEmbedItem[],
    vectors: readonly number[][],
  ): Promise<void> => {
    // 嵌入 HTTP 请求在途期间若收到中止信号，丢弃本批尚未落库的向量结果
    if (signal?.aborted || !items.length) return
    // 在短事务内按词条主键升序加锁复核当前模型绑定、词条存活状态与内容哈希，拦截乱序旧响应覆盖新内容或写回已删/失活词条
    const ordered = items
      .map((item, idx) => ({ item, vector: vectors[idx]! }))
      .sort((a, b) => (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0))
    const orderedIds = ordered.map((entry) => entry.item.id)

    const { written, driftedIds } = await withTx(db, async (tx, now) => {
      const activeConn = await loadResolvedModelForSlot(
        tx,
        masterKey,
        'embedding',
        null,
        locale,
      ).catch(() => null)
      if (!activeConn || activeConn.model !== conn.model) {
        return { written: 0, driftedIds: [] as string[] }
      }

      const lockedRows = await tx
        .select()
        .from(entries)
        .where(inArray(entries.id, orderedIds))
        .orderBy(asc(entries.id))
        .for('update')
      const lockedById = new Map(lockedRows.map((row) => [row.id, row]))

      const upsertRows: {
        entryId: string
        model: string
        contentHash: string
        embedding: number[]
        updatedAt: Date
      }[] = []
      const drifted: string[] = []

      for (const { item, vector } of ordered) {
        const latest = lockedById.get(item.id)
        if (!latest || !isRowStillEmbeddable(latest, now)) continue
        const latestText = buildEmbeddingText(latest)
        if (!latestText) continue
        const latestHash = embeddingContentHash(latestText)
        if (latestHash !== item.hash) {
          drifted.push(item.id)
          continue
        }
        upsertRows.push({
          entryId: item.id,
          model: conn.model,
          contentHash: item.hash,
          embedding: vector,
          updatedAt: now,
        })
      }

      if (upsertRows.length > 0) {
        await tx
          .insert(entryEmbeddings)
          .values(upsertRows)
          .onConflictDoUpdate({
            target: [entryEmbeddings.entryId, entryEmbeddings.model],
            set: {
              contentHash: sql`excluded.content_hash`,
              embedding: sql`excluded.embedding`,
              updatedAt: sql`excluded.updated_at`,
            },
          })
      }
      return { written: upsertRows.length, driftedIds: drifted }
    })

    updated += written
    processed += items.length
    onProgress?.({ processed, total: pending.length, model: conn.model })
    if (driftedIds.length > 0) {
      callMeta?.onStaleSkipped?.(driftedIds)
    }
  }

  // 遇到输入超限/请求体被拒时二分拆批隔离毒丸，单条可缩短时回退 2,500 字截断并保留原始哈希防重复重试；无法缩短或降级后仍失败则原样抛出，避免吞掉上游配置错误
  const embedChunkWithRecovery = async (chunk: readonly PendingEmbedItem[]): Promise<void> => {
    if (!chunk.length || signal?.aborted) return
    let vectors: number[][]
    try {
      vectors = await embedTexts(
        conn,
        chunk.map((c) => c.text),
        buildEmbedOptions(chunk),
      )
    } catch (err) {
      if (signal?.aborted) return
      if (!isRecoverableEmbedPayloadError(err)) throw err

      if (chunk.length > 1) {
        const mid = Math.ceil(chunk.length / 2)
        await embedChunkWithRecovery(chunk.slice(0, mid))
        await embedChunkWithRecovery(chunk.slice(mid))
        return
      }

      const item = chunk[0]!
      const fallbackText = buildEmbeddingText(item.row, EMBEDDING_CONTENT_FALLBACK_CHARS)
      if (!fallbackText || fallbackText.length >= item.text.length) {
        throw err
      }

      let fallbackVectors: number[][]
      try {
        fallbackVectors = await embedTexts(conn, [fallbackText], buildEmbedOptions([item]))
      } catch (fallbackErr) {
        if (signal?.aborted) return
        throw isRecoverableEmbedPayloadError(fallbackErr) ? err : fallbackErr
      }
      console.warn(
        `嵌入词条 ${item.shortId} 超出上游输入限制，已自动降级为 ${EMBEDDING_CONTENT_FALLBACK_CHARS} 字截断后入库`,
      )
      await upsertChunk([item], fallbackVectors)
      return
    }
    await upsertChunk(chunk, vectors)
  }

  for (const chunk of packEmbeddingBatches(pending, EMBED_BATCH, EMBED_BATCH_MAX_CHARS)) {
    if (signal?.aborted) break
    await embedChunkWithRecovery(chunk)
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
