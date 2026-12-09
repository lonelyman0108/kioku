import { DEFAULT_LOCALE, type Locale } from '@kioku/contracts'

import type { MasterKey } from '../crypto/keyring'
import { EMBEDDING_DIMENSIONS } from '../db/schema'
import {
  embedTexts,
  type EmbedTextsOptions,
  type ModelCallTelemetryEvent,
  type ModelConnection,
} from '../models/client'
import {
  openApiKey,
  providerSettingAad,
  resolveCatalogSlot,
  type ResolvedSlotSummary,
  type StoredModelCatalog,
} from '../models/store'

export const EMBEDDING_CANARY_TEXT =
  'Kioku long-term memory canary probe: TypeScript PostgreSQL pgvector hybrid retrieval & 中文语义向量空间一致性校验。'
export const EMBEDDING_CANARY_SIMILARITY_THRESHOLD = 0.99
const CANARY_PROBE_TIMEOUT_MS = 10_000

export type EmbeddingConfigChangeKind =
  'unchanged' | 'disabled' | 'enabled' | 'model_changed' | 'endpoint_only_changed'

export type EmbeddingCanaryEmbedFn = (
  conn: ModelConnection,
  texts: readonly string[],
  options?: EmbedTextsOptions,
) => Promise<number[][]>

export interface CanaryVerificationResult {
  compatible: boolean
  similarity: number | null
  reason: 'matched' | 'similarity_below_threshold' | 'probe_failed'
}

export type EmbeddingPurgePlan =
  | {
      action: 'none'
      reason: 'unchanged' | 'canary_matched'
      similarity?: number
    }
  | {
      action: 'purge'
      keepModel: string | null
      triggerBackfill: boolean
      reason: 'disabled' | 'enabled' | 'model_changed' | 'canary_mismatch' | 'canary_failed'
      similarity?: number | null
    }

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return Number.NaN
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    const av = a[i]!
    const bv = b[i]!
    if (!Number.isFinite(av) || !Number.isFinite(bv)) return Number.NaN
    dot += av * bv
    normA += av * av
    normB += bv * bv
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  if (!Number.isFinite(denom) || denom === 0) return Number.NaN
  return dot / denom
}

export function classifyEmbeddingConfigChange(
  previous: Pick<ResolvedSlotSummary, 'baseUrl' | 'model' | 'enabled'> | null,
  next: Pick<ResolvedSlotSummary, 'baseUrl' | 'model' | 'enabled'> | null,
): EmbeddingConfigChangeKind {
  const prevActive = previous?.enabled ? previous : null
  const nextActive = next?.enabled ? next : null
  if (!prevActive && !nextActive) return 'unchanged'
  if (prevActive && !nextActive) return 'disabled'
  if (!prevActive && nextActive) return 'enabled'
  if (prevActive!.model !== nextActive!.model) return 'model_changed'
  if (prevActive!.baseUrl !== nextActive!.baseUrl) return 'endpoint_only_changed'
  return 'unchanged'
}

export function resolveEmbeddingConnectionFromCatalog(
  catalog: StoredModelCatalog,
  masterKey: MasterKey | null,
  locale: Locale = DEFAULT_LOCALE,
  onCallRecord?: ((event: ModelCallTelemetryEvent) => void) | undefined,
): ModelConnection | null {
  const resolved = resolveCatalogSlot(catalog, 'embedding')
  if (!resolved || !resolved.enabled) return null
  try {
    const apiKey = resolved.provider.apiKey
      ? openApiKey(
          masterKey,
          resolved.provider.apiKey,
          providerSettingAad(resolved.provider.id),
          locale,
        )
      : null
    return {
      baseUrl: resolved.provider.baseUrl,
      model: resolved.model.model,
      apiKey,
      ...(onCallRecord ? { onCallRecord } : {}),
    }
  } catch {
    return null
  }
}

export async function verifyEmbeddingEndpointCompatibility(
  previousConn: ModelConnection,
  nextConn: ModelConnection,
  options: {
    threshold?: number | undefined
    timeoutMs?: number | undefined
    locale?: Locale | undefined
    embedFn?: EmbeddingCanaryEmbedFn | undefined
  } = {},
): Promise<CanaryVerificationResult> {
  const threshold = options.threshold ?? EMBEDDING_CANARY_SIMILARITY_THRESHOLD
  const timeoutMs = options.timeoutMs ?? CANARY_PROBE_TIMEOUT_MS
  const locale = options.locale ?? DEFAULT_LOCALE
  const embedFn = options.embedFn ?? embedTexts
  const callOpts: EmbedTextsOptions = {
    timeoutMs,
    maxRetries: 0,
    hedgeDelayMs: 0,
    callContext: { purpose: 'model_test', triggerSource: 'console' },
    locale,
  }

  try {
    const [[prevVec], [nextVec]] = await Promise.all([
      embedFn(previousConn, [EMBEDDING_CANARY_TEXT], callOpts),
      embedFn(nextConn, [EMBEDDING_CANARY_TEXT], callOpts),
    ])
    if (
      !prevVec ||
      !nextVec ||
      prevVec.length !== EMBEDDING_DIMENSIONS ||
      nextVec.length !== EMBEDDING_DIMENSIONS
    ) {
      return { compatible: false, similarity: null, reason: 'probe_failed' }
    }
    const similarity = cosineSimilarity(prevVec, nextVec)
    if (!Number.isFinite(similarity)) {
      return { compatible: false, similarity: null, reason: 'probe_failed' }
    }
    if (similarity >= threshold) {
      return { compatible: true, similarity, reason: 'matched' }
    }
    return { compatible: false, similarity, reason: 'similarity_below_threshold' }
  } catch {
    return { compatible: false, similarity: null, reason: 'probe_failed' }
  }
}

// 判断模型库保存后是否需要清空既有向量；仅 baseUrl 变动且同模型时先跑金丝雀余弦校验
export async function resolveEmbeddingPurgePlan(params: {
  previousCatalog: StoredModelCatalog
  nextCatalog: StoredModelCatalog
  previousEmbedding: ResolvedSlotSummary | null
  nextEmbedding: ResolvedSlotSummary | null
  masterKey: MasterKey | null
  locale?: Locale | undefined
  onCallRecord?: ((event: ModelCallTelemetryEvent) => void) | undefined
  threshold?: number | undefined
  timeoutMs?: number | undefined
  embedFn?: EmbeddingCanaryEmbedFn | undefined
}): Promise<EmbeddingPurgePlan> {
  const kind = classifyEmbeddingConfigChange(params.previousEmbedding, params.nextEmbedding)
  if (kind === 'unchanged') {
    return { action: 'none', reason: 'unchanged' }
  }
  if (kind === 'disabled') {
    return { action: 'purge', keepModel: null, triggerBackfill: false, reason: 'disabled' }
  }
  if (kind === 'enabled') {
    return {
      action: 'purge',
      keepModel: params.nextEmbedding!.model,
      triggerBackfill: true,
      reason: 'enabled',
    }
  }
  if (kind === 'model_changed') {
    const sameEndpoint = params.previousEmbedding!.baseUrl === params.nextEmbedding!.baseUrl
    return {
      action: 'purge',
      keepModel: sameEndpoint ? params.nextEmbedding!.model : null,
      triggerBackfill: true,
      reason: 'model_changed',
    }
  }

  const locale = params.locale ?? DEFAULT_LOCALE
  const prevConn = resolveEmbeddingConnectionFromCatalog(
    params.previousCatalog,
    params.masterKey,
    locale,
    params.onCallRecord,
  )
  const nextConn = resolveEmbeddingConnectionFromCatalog(
    params.nextCatalog,
    params.masterKey,
    locale,
    params.onCallRecord,
  )
  if (!prevConn || !nextConn) {
    return {
      action: 'purge',
      keepModel: null,
      triggerBackfill: true,
      reason: 'canary_failed',
      similarity: null,
    }
  }

  const result = await verifyEmbeddingEndpointCompatibility(prevConn, nextConn, {
    threshold: params.threshold,
    timeoutMs: params.timeoutMs,
    locale,
    embedFn: params.embedFn,
  })
  if (result.compatible && result.similarity !== null) {
    console.info('同模型嵌入端点金丝雀余弦校验通过，保留现有向量', {
      model: nextConn.model,
      similarity: Number(result.similarity.toFixed(4)),
    })
    return { action: 'none', reason: 'canary_matched', similarity: result.similarity }
  }

  console.warn('同模型嵌入端点金丝雀校验未通过，将清空旧向量并回填', {
    model: nextConn.model,
    reason: result.reason,
    similarity: result.similarity === null ? null : Number(result.similarity.toFixed(4)),
  })
  return {
    action: 'purge',
    keepModel: null,
    triggerBackfill: true,
    reason: result.reason === 'probe_failed' ? 'canary_failed' : 'canary_mismatch',
    similarity: result.similarity,
  }
}
