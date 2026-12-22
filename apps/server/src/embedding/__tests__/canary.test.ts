import { randomBytes } from 'node:crypto'

import { describe, expect, it, vi } from 'vitest'

import type { Keyring } from '../../crypto/keyring'
import { EMBEDDING_DIMENSIONS } from '../../db/schema'
import {
  emptyModelBindings,
  providerSettingAad,
  sealApiKey,
  summarizeModelSlot,
  type StoredModelCatalog,
} from '../../models/store'
import {
  classifyEmbeddingConfigChange,
  cosineSimilarity,
  EMBEDDING_CANARY_TEXT,
  resolveEmbeddingPurgePlan,
  type EmbeddingCanaryEmbedFn,
} from '../canary'

function makeMasterKey(): Keyring {
  return { current: randomBytes(32), previous: null }
}

function unitVector(activeIndex: number): number[] {
  const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
  vec[activeIndex % EMBEDDING_DIMENSIONS] = 1
  return vec
}

function makeCatalog(opts: {
  baseUrl: string
  model: string
  enabled?: boolean
  apiKeyPlaintext?: string | null
  masterKey?: Keyring | null
}): StoredModelCatalog {
  const providerId = 'p_embed'
  const modelId = 'm_embed'
  const sealedKey =
    opts.apiKeyPlaintext && opts.masterKey
      ? sealApiKey(opts.masterKey, opts.apiKeyPlaintext, providerSettingAad(providerId))
      : null
  return {
    providers: [
      {
        id: providerId,
        name: '嵌入渠道',
        baseUrl: opts.baseUrl,
        enabled: opts.enabled ?? true,
        apiKey: sealedKey,
        models: [{ id: modelId, kind: 'embedding', model: opts.model }],
      },
    ],
    bindings: {
      ...emptyModelBindings(),
      embedding: { modelRef: { providerId, modelId } },
    },
  }
}

describe('嵌入端点金丝雀余弦校验与清库裁决', () => {
  it('cosineSimilarity 精确计算单位向量夹角并对异常输入返回 NaN', () => {
    const vecA = unitVector(0)
    const vecB = unitVector(1)
    const negVecA = vecA.map((x) => -x)

    expect(cosineSimilarity(vecA, vecA)).toBeCloseTo(1, 6)
    expect(cosineSimilarity(vecA, vecB)).toBeCloseTo(0, 6)
    expect(cosineSimilarity(vecA, negVecA)).toBeCloseTo(-1, 6)
    expect(Number.isNaN(cosineSimilarity([], []))).toBe(true)
    expect(Number.isNaN(cosineSimilarity([1, 0], [1]))).toBe(true)
    expect(Number.isNaN(cosineSimilarity([0, 0], [1, 0]))).toBe(true)
    expect(Number.isNaN(cosineSimilarity([Number.NaN, 1], [1, 0]))).toBe(true)
  })

  it('classifyEmbeddingConfigChange 准确区分无变更、开关切换、换模型与仅换 baseUrl', () => {
    const activeA = { baseUrl: 'https://a.example.com/v1', model: 'emb-1', enabled: true }
    const activeASame = { baseUrl: 'https://a.example.com/v1', model: 'emb-1', enabled: true }
    const activeBUrl = { baseUrl: 'https://b.example.com/v1', model: 'emb-1', enabled: true }
    const activeBModel = { baseUrl: 'https://a.example.com/v1', model: 'emb-2', enabled: true }
    const disabledA = { baseUrl: 'https://a.example.com/v1', model: 'emb-1', enabled: false }

    expect(classifyEmbeddingConfigChange(null, null)).toBe('unchanged')
    expect(classifyEmbeddingConfigChange(disabledA, null)).toBe('unchanged')
    expect(classifyEmbeddingConfigChange(activeA, activeASame)).toBe('unchanged')
    expect(classifyEmbeddingConfigChange(activeA, disabledA)).toBe('disabled')
    expect(classifyEmbeddingConfigChange(activeA, null)).toBe('disabled')
    expect(classifyEmbeddingConfigChange(null, activeA)).toBe('enabled')
    expect(classifyEmbeddingConfigChange(disabledA, activeA)).toBe('enabled')
    expect(classifyEmbeddingConfigChange(activeA, activeBModel)).toBe('model_changed')
    expect(classifyEmbeddingConfigChange(activeA, activeBUrl)).toBe('endpoint_only_changed')
  })

  it('同模型仅换 baseUrl 且金丝雀余弦 >= 0.99 时保留全部现有向量', async () => {
    const mk = makeMasterKey()
    const prevCatalog = makeCatalog({
      baseUrl: 'https://old.example.com/v1',
      model: 'text-embedding-3-small',
      apiKeyPlaintext: 'sk-old-key',
      masterKey: mk,
    })
    const nextCatalog = makeCatalog({
      baseUrl: 'https://new.example.com/v1',
      model: 'text-embedding-3-small',
      apiKeyPlaintext: 'sk-new-key',
      masterKey: mk,
    })

    const baseVec = unitVector(3)
    const almostSameVec = [...baseVec]
    almostSameVec[4] = 0.05 // cos ≈ 0.9988 >= 0.99

    const seenCalls: { baseUrl: string; apiKey: string | null; texts: readonly string[] }[] = []
    const embedFn: EmbeddingCanaryEmbedFn = async (conn, texts) => {
      seenCalls.push({ baseUrl: conn.baseUrl, apiKey: conn.apiKey, texts })
      return [conn.baseUrl.includes('old') ? baseVec : almostSameVec]
    }

    const plan = await resolveEmbeddingPurgePlan({
      previousCatalog: prevCatalog,
      nextCatalog,
      previousEmbedding: summarizeModelSlot(prevCatalog, 'embedding'),
      nextEmbedding: summarizeModelSlot(nextCatalog, 'embedding'),
      masterKey: mk,
      embedFn,
    })

    expect(plan.action).toBe('none')
    expect(plan.reason).toBe('canary_matched')
    if (plan.action === 'none') {
      expect(plan.similarity).toBeGreaterThanOrEqual(0.99)
    }
    expect(seenCalls).toHaveLength(2)
    expect(seenCalls[0]).toEqual({
      baseUrl: 'https://old.example.com/v1',
      apiKey: 'sk-old-key',
      texts: [EMBEDDING_CANARY_TEXT],
    })
    expect(seenCalls[1]).toEqual({
      baseUrl: 'https://new.example.com/v1',
      apiKey: 'sk-new-key',
      texts: [EMBEDDING_CANARY_TEXT],
    })
  })

  it('同模型仅换 baseUrl 但向量空间不一致（余弦 < 0.99）时触发清库与回填', async () => {
    const mk = makeMasterKey()
    const prevCatalog = makeCatalog({
      baseUrl: 'https://old.example.com/v1',
      model: 'bge-m3',
      masterKey: mk,
    })
    const nextCatalog = makeCatalog({
      baseUrl: 'https://other-quant.example.com/v1',
      model: 'bge-m3',
      masterKey: mk,
    })

    const embedFn: EmbeddingCanaryEmbedFn = async (conn) => [
      conn.baseUrl.includes('old') ? unitVector(10) : unitVector(20),
    ]

    const plan = await resolveEmbeddingPurgePlan({
      previousCatalog: prevCatalog,
      nextCatalog,
      previousEmbedding: summarizeModelSlot(prevCatalog, 'embedding'),
      nextEmbedding: summarizeModelSlot(nextCatalog, 'embedding'),
      masterKey: mk,
      embedFn,
    })

    expect(plan).toMatchObject({
      action: 'purge',
      keepModel: null,
      triggerBackfill: true,
      reason: 'canary_mismatch',
    })
    if (plan.action === 'purge') {
      expect(plan.similarity).toBeCloseTo(0, 6)
    }
  })

  it('旧端点或新端点不可达、或无法解密旧密钥时安全回退清库回填', async () => {
    const mk = makeMasterKey()
    const prevCatalog = makeCatalog({
      baseUrl: 'https://dead.example.com/v1',
      model: 'bge-m3',
      apiKeyPlaintext: 'sk-old',
      masterKey: mk,
    })
    const nextCatalog = makeCatalog({
      baseUrl: 'https://live.example.com/v1',
      model: 'bge-m3',
      apiKeyPlaintext: 'sk-new',
      masterKey: mk,
    })

    const oldDeadEmbed: EmbeddingCanaryEmbedFn = async (conn) => {
      if (conn.baseUrl.includes('dead')) throw new Error('ECONNREFUSED')
      return [unitVector(1)]
    }
    const planDeadOld = await resolveEmbeddingPurgePlan({
      previousCatalog: prevCatalog,
      nextCatalog,
      previousEmbedding: summarizeModelSlot(prevCatalog, 'embedding'),
      nextEmbedding: summarizeModelSlot(nextCatalog, 'embedding'),
      masterKey: mk,
      embedFn: oldDeadEmbed,
    })
    expect(planDeadOld).toEqual({
      action: 'purge',
      keepModel: null,
      triggerBackfill: true,
      reason: 'canary_failed',
      similarity: null,
    })

    const newDeadEmbed: EmbeddingCanaryEmbedFn = async (conn) => {
      if (conn.baseUrl.includes('live')) throw new Error('HTTP 503')
      return [unitVector(1)]
    }
    const planDeadNew = await resolveEmbeddingPurgePlan({
      previousCatalog: prevCatalog,
      nextCatalog,
      previousEmbedding: summarizeModelSlot(prevCatalog, 'embedding'),
      nextEmbedding: summarizeModelSlot(nextCatalog, 'embedding'),
      masterKey: mk,
      embedFn: newDeadEmbed,
    })
    expect(planDeadNew).toEqual({
      action: 'purge',
      keepModel: null,
      triggerBackfill: true,
      reason: 'canary_failed',
      similarity: null,
    })

    // 主密钥缺失导致无法解密旧 key 时同样安全回退清库，不抛未捕获异常
    const planNoMasterKey = await resolveEmbeddingPurgePlan({
      previousCatalog: prevCatalog,
      nextCatalog,
      previousEmbedding: summarizeModelSlot(prevCatalog, 'embedding'),
      nextEmbedding: summarizeModelSlot(nextCatalog, 'embedding'),
      masterKey: null,
      embedFn: vi.fn(),
    })
    expect(planNoMasterKey).toEqual({
      action: 'purge',
      keepModel: null,
      triggerBackfill: true,
      reason: 'canary_failed',
      similarity: null,
    })
  })

  it('更换模型名称或开关嵌入时直接按规则清库，不发金丝雀请求', async () => {
    const mk = makeMasterKey()
    const embedSpy = vi.fn<EmbeddingCanaryEmbedFn>()

    const modelACat = makeCatalog({
      baseUrl: 'https://api.example.com/v1',
      model: 'embed-a',
      masterKey: mk,
    })
    const modelBCat = makeCatalog({
      baseUrl: 'https://api.example.com/v1',
      model: 'embed-b',
      masterKey: mk,
    })
    const modelBNewUrlCat = makeCatalog({
      baseUrl: 'https://other.example.com/v1',
      model: 'embed-b',
      masterKey: mk,
    })
    const disabledCat = makeCatalog({
      baseUrl: 'https://api.example.com/v1',
      model: 'embed-a',
      enabled: false,
      masterKey: mk,
    })

    expect(
      await resolveEmbeddingPurgePlan({
        previousCatalog: modelACat,
        nextCatalog: modelBCat,
        previousEmbedding: summarizeModelSlot(modelACat, 'embedding'),
        nextEmbedding: summarizeModelSlot(modelBCat, 'embedding'),
        masterKey: mk,
        embedFn: embedSpy,
      }),
    ).toEqual({
      action: 'purge',
      keepModel: 'embed-b',
      triggerBackfill: true,
      reason: 'model_changed',
    })

    expect(
      await resolveEmbeddingPurgePlan({
        previousCatalog: modelACat,
        nextCatalog: modelBNewUrlCat,
        previousEmbedding: summarizeModelSlot(modelACat, 'embedding'),
        nextEmbedding: summarizeModelSlot(modelBNewUrlCat, 'embedding'),
        masterKey: mk,
        embedFn: embedSpy,
      }),
    ).toEqual({
      action: 'purge',
      keepModel: null,
      triggerBackfill: true,
      reason: 'model_changed',
    })

    expect(
      await resolveEmbeddingPurgePlan({
        previousCatalog: modelACat,
        nextCatalog: disabledCat,
        previousEmbedding: summarizeModelSlot(modelACat, 'embedding'),
        nextEmbedding: summarizeModelSlot(disabledCat, 'embedding'),
        masterKey: mk,
        embedFn: embedSpy,
      }),
    ).toEqual({
      action: 'purge',
      keepModel: null,
      triggerBackfill: false,
      reason: 'disabled',
    })

    expect(
      await resolveEmbeddingPurgePlan({
        previousCatalog: disabledCat,
        nextCatalog: modelACat,
        previousEmbedding: summarizeModelSlot(disabledCat, 'embedding'),
        nextEmbedding: summarizeModelSlot(modelACat, 'embedding'),
        masterKey: mk,
        embedFn: embedSpy,
      }),
    ).toEqual({
      action: 'purge',
      keepModel: 'embed-a',
      triggerBackfill: true,
      reason: 'enabled',
    })

    expect(embedSpy).not.toHaveBeenCalled()
  })
})
