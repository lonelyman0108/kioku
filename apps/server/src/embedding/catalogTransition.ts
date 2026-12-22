import { createHash } from 'node:crypto'

import { DEFAULT_LOCALE, type Locale, type ModelBindingsConfig } from '@kioku/contracts'
import { ne, sql } from 'drizzle-orm'

import type { MasterKey } from '../crypto/keyring'
import type { Db } from '../db/client'
import { entryEmbeddings } from '../db/schema'
import type { ModelCallTelemetryEvent, ModelConnection } from '../models/client'
import {
  loadModelCatalog,
  MODEL_CATALOG_LOCK_KEY,
  normalizeBaseUrl,
  openApiKey,
  providerSettingAad,
  resolveCatalogSlot,
  saveModelCatalog,
  summarizeModelSlot,
  validateCatalogReferences,
  type ResolvedSlotSummary,
  type SaveModelCatalogPatch,
  type SaveModelCatalogResult,
  type StoredModelCatalog,
  type StoredModelProvider,
} from '../models/store'
import {
  classifyEmbeddingConfigChange,
  verifyEmbeddingEndpointCompatibility,
  type CanaryVerificationResult,
  type EmbeddingCanaryEmbedFn,
  type EmbeddingPurgePlan,
} from './canary'

const MAX_TRANSITION_ATTEMPTS = 3
const catalogTransitionSeqByDb = new WeakMap<object, number>()

export interface EmbeddingTransitionNotice {
  seq: number
  cancelRunning: boolean
  triggerBackfill: boolean
  embeddingActive: boolean
}

export interface SaveCatalogWithEmbeddingSyncResult {
  saved: SaveModelCatalogResult
  plan: EmbeddingPurgePlan
  transition: EmbeddingTransitionNotice
}

interface PreviewEmbeddingEndpoint {
  summary: ResolvedSlotSummary | null
  conn: ModelConnection | null
  sig: string
}

function nextCatalogTransitionSeq(db: Db): number {
  const next = (catalogTransitionSeqByDb.get(db) ?? 0) + 1
  catalogTransitionSeqByDb.set(db, next)
  return next
}

function hashSecretForSig(apiKey: string | null): string {
  if (!apiKey) return ''
  return createHash('sha256').update(apiKey).digest('hex').slice(0, 16)
}

function endpointSignature(
  summary: ResolvedSlotSummary | null,
  apiKey: string | null,
  hasUnknownKey: boolean,
): string {
  if (!summary || !summary.enabled) return 'disabled'
  const keyTag = hasUnknownKey ? 'unreadable' : hashSecretForSig(apiKey)
  return `${summary.model}|${normalizeBaseUrl(summary.baseUrl)}|${keyTag}`
}

function resolveCurrentEmbeddingPreview(
  catalog: StoredModelCatalog,
  masterKey: MasterKey | null,
  locale: Locale,
  onCallRecord?: ((event: ModelCallTelemetryEvent) => void) | undefined,
): PreviewEmbeddingEndpoint {
  const summary = summarizeModelSlot(catalog, 'embedding')
  const resolved = resolveCatalogSlot(catalog, 'embedding')
  if (!summary || !summary.enabled || !resolved || !resolved.enabled) {
    return { summary, conn: null, sig: 'disabled' }
  }
  try {
    const apiKey = resolved.provider.apiKey
      ? openApiKey(
          masterKey,
          resolved.provider.apiKey,
          providerSettingAad(resolved.provider.id),
          locale,
        )
      : null
    const baseUrl = normalizeBaseUrl(resolved.provider.baseUrl)
    return {
      summary: { ...summary, baseUrl },
      conn: {
        baseUrl,
        model: resolved.model.model,
        apiKey,
        ...(onCallRecord ? { onCallRecord } : {}),
      },
      sig: endpointSignature(summary, apiKey, false),
    }
  } catch {
    return {
      summary,
      conn: null,
      sig: endpointSignature(summary, null, true),
    }
  }
}

function resolvePatchedEmbeddingPreview(
  previous: StoredModelCatalog,
  patch: SaveModelCatalogPatch,
  masterKey: MasterKey | null,
  locale: Locale,
  onCallRecord?: ((event: ModelCallTelemetryEvent) => void) | undefined,
): PreviewEmbeddingEndpoint {
  const prevById = new Map(previous.providers.map((p) => [p.id, p]))
  const nextModelRef =
    patch.bindings?.embedding !== undefined
      ? patch.bindings.embedding.modelRef
      : previous.bindings.embedding.modelRef
  if (!nextModelRef) {
    return { summary: null, conn: null, sig: 'disabled' }
  }

  if (patch.providers === undefined) {
    return resolveCurrentEmbeddingPreview(
      {
        providers: previous.providers,
        bindings: { ...previous.bindings, embedding: { modelRef: nextModelRef } },
      },
      masterKey,
      locale,
      onCallRecord,
    )
  }

  const provider = patch.providers.find((p) => p.id === nextModelRef.providerId)
  if (!provider) return { summary: null, conn: null, sig: 'disabled' }
  const model = provider.models.find((m) => m.id === nextModelRef.modelId)
  if (!model || model.kind !== 'embedding') return { summary: null, conn: null, sig: 'disabled' }

  const prevProvider = prevById.get(provider.id)
  let apiKey: string | null = null
  let hasApiKey = false
  let unreadable = false
  if (provider.apiKey !== undefined) {
    apiKey =
      provider.apiKey === null || provider.apiKey.trim() === '' ? null : provider.apiKey.trim()
    hasApiKey = apiKey !== null
  } else if (prevProvider?.apiKey) {
    hasApiKey = true
    try {
      apiKey = openApiKey(
        masterKey,
        prevProvider.apiKey,
        providerSettingAad(prevProvider.id),
        locale,
      )
    } catch {
      unreadable = true
    }
  }

  const baseUrl = normalizeBaseUrl(provider.baseUrl)
  const summary: ResolvedSlotSummary = {
    providerId: provider.id,
    modelId: model.id,
    baseUrl,
    model: model.model,
    enabled: provider.enabled,
    hasApiKey,
  }
  if (!provider.enabled) {
    return { summary, conn: null, sig: 'disabled' }
  }

  return {
    summary,
    conn: unreadable
      ? null
      : {
          baseUrl,
          model: model.model,
          apiKey,
          ...(onCallRecord ? { onCallRecord } : {}),
        },
    sig: endpointSignature(summary, apiKey, unreadable),
  }
}

function validatePatchedCatalogBeforeProbe(
  previous: StoredModelCatalog,
  patch: SaveModelCatalogPatch,
  locale: Locale,
): void {
  const nextProviders: StoredModelProvider[] =
    patch.providers !== undefined
      ? patch.providers.map((input) => ({
          id: input.id,
          name: input.name,
          baseUrl: normalizeBaseUrl(input.baseUrl),
          enabled: input.enabled,
          apiKey: null,
          models: input.models.map((m) => ({
            id: m.id,
            kind: m.kind,
            model: m.model,
            ...(m.label?.trim() ? { label: m.label.trim() } : {}),
          })),
        }))
      : previous.providers
  const nextBindings: ModelBindingsConfig = {
    embedding:
      patch.bindings?.embedding !== undefined
        ? { modelRef: patch.bindings.embedding.modelRef }
        : previous.bindings.embedding,
    fast:
      patch.bindings?.fast !== undefined
        ? {
            mode: patch.bindings.fast.mode,
            modelRef: patch.bindings.fast.mode === 'custom' ? patch.bindings.fast.modelRef : null,
            reasoningEffort: patch.bindings.fast.reasoningEffort,
          }
        : previous.bindings.fast,
    organize:
      patch.bindings?.organize !== undefined
        ? {
            modelRef: patch.bindings.organize.modelRef,
            reasoningEffort: patch.bindings.organize.reasoningEffort,
          }
        : previous.bindings.organize,
  }
  validateCatalogReferences(nextProviders, nextBindings, locale)
}

function buildPlanFromVerifiedProbe(
  previousEmbedding: ResolvedSlotSummary | null,
  nextEmbedding: ResolvedSlotSummary | null,
  probeResult: CanaryVerificationResult | null,
): EmbeddingPurgePlan {
  const kind = classifyEmbeddingConfigChange(previousEmbedding, nextEmbedding)
  if (kind === 'unchanged') {
    return { action: 'none', reason: 'unchanged' }
  }
  if (kind === 'disabled') {
    return { action: 'purge', keepModel: null, triggerBackfill: false, reason: 'disabled' }
  }
  if (kind === 'enabled') {
    // 从停用态重新启用时清空全部遗留向量，避免旧版遗留的同名异端点向量被误保留
    return {
      action: 'purge',
      keepModel: null,
      triggerBackfill: true,
      reason: 'enabled',
    }
  }
  if (kind === 'model_changed') {
    const sameEndpoint =
      normalizeBaseUrl(previousEmbedding!.baseUrl) === normalizeBaseUrl(nextEmbedding!.baseUrl)
    return {
      action: 'purge',
      keepModel: sameEndpoint ? nextEmbedding!.model : null,
      triggerBackfill: true,
      reason: 'model_changed',
    }
  }
  if (probeResult && probeResult.compatible && probeResult.similarity !== null) {
    console.info('同模型嵌入端点金丝雀余弦校验通过，保留现有向量', {
      model: nextEmbedding!.model,
      similarity: Number(probeResult.similarity.toFixed(4)),
    })
    return { action: 'none', reason: 'canary_matched', similarity: probeResult.similarity }
  }
  console.warn('同模型嵌入端点金丝雀校验未通过，将清空旧向量并回填', {
    model: nextEmbedding!.model,
    reason: probeResult?.reason ?? 'probe_failed',
    similarity:
      probeResult?.similarity === undefined || probeResult.similarity === null
        ? null
        : Number(probeResult.similarity.toFixed(4)),
  })
  return {
    action: 'purge',
    keepModel: null,
    triggerBackfill: true,
    reason:
      probeResult?.reason === 'similarity_below_threshold' ? 'canary_mismatch' : 'canary_failed',
    similarity: probeResult?.similarity ?? null,
  }
}

// 在不持数据库锁的前提下先完成同模型换端点的金丝雀探测，随后在单一排他事务内复核配置并原子提交配置与必要清库
export async function saveModelCatalogWithEmbeddingSync(params: {
  db: Db
  masterKey: MasterKey | null
  patch: SaveModelCatalogPatch
  locale?: Locale | undefined
  onCallRecord?: ((event: ModelCallTelemetryEvent) => void) | undefined
  threshold?: number | undefined
  timeoutMs?: number | undefined
  embedFn?: EmbeddingCanaryEmbedFn | undefined
}): Promise<SaveCatalogWithEmbeddingSyncResult> {
  const locale = params.locale ?? DEFAULT_LOCALE
  let cachedProbe: {
    prevSig: string
    nextSig: string
    result: CanaryVerificationResult
  } | null = null

  for (let attempt = 1; attempt <= MAX_TRANSITION_ATTEMPTS; attempt++) {
    type TxOutcome =
      | {
          status: 'need_probe'
          prevSig: string
          nextSig: string
          prevConn: ModelConnection | null
          nextConn: ModelConnection | null
        }
      | {
          status: 'committed'
          result: SaveCatalogWithEmbeddingSyncResult
        }

    const currentProbe = cachedProbe
    const outcome: TxOutcome = await params.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${MODEL_CATALOG_LOCK_KEY}))`)
      const currentCatalog = await loadModelCatalog(tx, locale)
      // 在发出任何外部金丝雀探测请求之前先完成引用完整性校验，避免无效配置白跑网络探测
      validatePatchedCatalogBeforeProbe(currentCatalog, params.patch, locale)
      const currentPreview = resolveCurrentEmbeddingPreview(
        currentCatalog,
        params.masterKey,
        locale,
        params.onCallRecord,
      )
      const nextPreview = resolvePatchedEmbeddingPreview(
        currentCatalog,
        params.patch,
        params.masterKey,
        locale,
        params.onCallRecord,
      )
      const kind = classifyEmbeddingConfigChange(currentPreview.summary, nextPreview.summary)

      let probeResult: CanaryVerificationResult | null = null
      if (kind === 'endpoint_only_changed') {
        const probeMatches =
          currentProbe !== null &&
          currentProbe.prevSig === currentPreview.sig &&
          currentProbe.nextSig === nextPreview.sig
        if (!probeMatches) {
          if (attempt < MAX_TRANSITION_ATTEMPTS) {
            return {
              status: 'need_probe' as const,
              prevSig: currentPreview.sig,
              nextSig: nextPreview.sig,
              prevConn: currentPreview.conn,
              nextConn: nextPreview.conn,
            }
          }
          // 连续并发争用达到上限时按不兼容保守清库，绝不跨端点残留旧向量
          probeResult = { compatible: false, similarity: null, reason: 'probe_failed' }
        } else {
          probeResult = currentProbe.result
        }
      }

      const saved = await saveModelCatalog(tx, params.masterKey, params.patch, locale)
      const plan = buildPlanFromVerifiedProbe(
        saved.previousEmbedding,
        saved.nextEmbedding,
        probeResult,
      )
      if (plan.action === 'purge') {
        if (plan.keepModel) {
          await tx.delete(entryEmbeddings).where(ne(entryEmbeddings.model, plan.keepModel))
        } else {
          await tx.delete(entryEmbeddings)
        }
      }

      const seq = nextCatalogTransitionSeq(params.db)
      return {
        status: 'committed' as const,
        result: {
          saved,
          plan,
          transition: {
            seq,
            cancelRunning: plan.action === 'purge',
            triggerBackfill: plan.action === 'purge' && plan.triggerBackfill,
            embeddingActive: Boolean(saved.nextEmbedding?.enabled),
          },
        },
      }
    })

    if (outcome.status === 'committed') {
      return outcome.result
    }

    const result: CanaryVerificationResult =
      outcome.prevConn && outcome.nextConn
        ? await verifyEmbeddingEndpointCompatibility(outcome.prevConn, outcome.nextConn, {
            threshold: params.threshold,
            timeoutMs: params.timeoutMs,
            locale,
            embedFn: params.embedFn,
          })
        : { compatible: false, similarity: null, reason: 'probe_failed' }
    cachedProbe = {
      prevSig: outcome.prevSig,
      nextSig: outcome.nextSig,
      result,
    }
  }

  throw new Error('模型目录同步重试上限意外耗尽')
}
