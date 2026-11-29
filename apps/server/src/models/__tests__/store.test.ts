import { randomBytes } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { encryptSecret } from '../../crypto/envelope'
import { keyIdOf, type Keyring } from '../../crypto/keyring'
import type { Db } from '../../db/client'
import { MemoryError } from '../../memory/errors'
import {
  CHAT_LLM_SETTING_KEY,
  deriveCompatEndpoints,
  didEmbeddingEffectiveConfigChange,
  EMBEDDING_SETTING_KEY,
  emptyModelBindings,
  fromSealedBuffer,
  isCatalogChatEnabled,
  isModelSlotEnabled,
  isSameOrigin,
  loadModelCatalog,
  loadModelFlags,
  loadResolvedChatSlots,
  loadResolvedModel,
  loadResolvedModelForSlot,
  loadSavedModelApiKey,
  loadSavedProviderApiKey,
  MODEL_BINDINGS_SETTING_KEY,
  MODEL_PROVIDERS_SETTING_KEY,
  modelSettingAad,
  openApiKey,
  providerSettingAad,
  resolveCatalogSlot,
  sealApiKey,
  synthesizeCatalogFromLegacy,
  validateCatalogReferences,
  type SealedJson,
  type StoredModelCatalog,
  type StoredModelEndpoint,
  type StoredModelProvider,
} from '../store'

function makeMasterKey(): Keyring {
  return { current: randomBytes(32), previous: null }
}

// 轻量只读模拟 Db：仅支持 select().from(settings).where(...)，并在任何写操作调用时抛错以验证纯只读
function makeReadOnlyMockDb(rows: { key: string; value: unknown }[]): Db {
  let selectCalls = 0
  const mock = {
    select: () => ({
      from: () => ({
        where: async () => {
          selectCalls++
          return rows
        },
      }),
    }),
    insert: () => {
      throw new Error('不应触发写操作')
    },
    update: () => {
      throw new Error('不应触发写操作')
    },
    delete: () => {
      throw new Error('不应触发写操作')
    },
    transaction: () => {
      throw new Error('不应触发事务写操作')
    },
    getSelectCalls: () => selectCalls,
  }
  return mock as unknown as Db & { getSelectCalls: () => number }
}

describe('模型库与三槽位纯单元测试', () => {
  describe('SealedJson AAD 保留与解密兼容', () => {
    it('sealApiKey 写入 aad，openApiKey 优先使用 sealed.aad 并在缺省时回退 fallbackAad', () => {
      const mk = makeMasterKey()
      const legacyAad = modelSettingAad(CHAT_LLM_SETTING_KEY)
      const providerAad = providerSettingAad('p_chat')

      // 1. 新加密写入 aad，即使调用方传入不同的 fallbackAad 也能凭 sealed.aad 正常解开
      const sealedNew = sealApiKey(mk, 'sk-new-secret', legacyAad)
      expect(sealedNew.aad).toBe(legacyAad)
      expect(openApiKey(mk, sealedNew, providerAad)).toBe('sk-new-secret')

      // 2. 遗留无 aad 字段的密文使用 fallbackAad 解开
      const rawLegacy = encryptSecret(mk.current, 'sk-legacy-secret', legacyAad)
      const legacyJsonWithoutAad: SealedJson = fromSealedBuffer(rawLegacy, keyIdOf(mk.current))
      expect(legacyJsonWithoutAad.aad).toBeUndefined()
      expect(openApiKey(mk, legacyJsonWithoutAad, legacyAad)).toBe('sk-legacy-secret')

      // 3. AAD 不匹配时解密失败（防止密文跨实体挪用）
      expect(() => openApiKey(mk, legacyJsonWithoutAad, providerAad)).toThrow()

      // 4. fromSealedBuffer 显式携带 aad 时保留该字段
      const withAad = fromSealedBuffer(rawLegacy, keyIdOf(mk.current), legacyAad)
      expect(withAad.aad).toBe(legacyAad)
      expect(openApiKey(mk, withAad, providerAad)).toBe('sk-legacy-secret')
    })

    it('缺少主密钥时加密报 400、解密报 500', () => {
      const mk = makeMasterKey()
      expect(() => sealApiKey(null, 'sk-test', providerSettingAad('p1'))).toThrow(MemoryError)
      const sealed = sealApiKey(mk, 'sk-test', providerSettingAad('p1'))
      expect(() => openApiKey(null, sealed, providerSettingAad('p1'))).toThrow(MemoryError)
    })
  })

  describe('isSameOrigin 同源校验', () => {
    it('同协议/主机/端口允许不同路径，跨协议/端口/域名或非法地址一律拒绝', () => {
      expect(isSameOrigin('https://api.example.com/v1', 'https://api.example.com/v2')).toBe(true)
      expect(isSameOrigin('https://api.example.com:443/v1', 'https://api.example.com/v1')).toBe(
        true,
      )
      expect(isSameOrigin('http://127.0.0.1:11434/v1', 'http://127.0.0.1:11434/openai')).toBe(true)

      expect(isSameOrigin('http://api.example.com/v1', 'https://api.example.com/v1')).toBe(false)
      expect(isSameOrigin('https://api.example.com:8443/v1', 'https://api.example.com/v1')).toBe(
        false,
      )
      expect(isSameOrigin('https://evil.example.com/v1', 'https://api.example.com/v1')).toBe(false)
      expect(
        isSameOrigin('https://api.example.com.evil.example.com/v1', 'https://api.example.com/v1'),
      ).toBe(false)
      expect(isSameOrigin('not-a-url', 'https://api.example.com/v1')).toBe(false)
    })
  })

  describe('synthesizeCatalogFromLegacy 遗留配置只读兼容合成', () => {
    it('空配置返回空渠道与默认绑定', () => {
      const catalog = synthesizeCatalogFromLegacy(null, null)
      expect(catalog.providers).toEqual([])
      expect(catalog.bindings).toEqual(emptyModelBindings())
    })

    it('embedding 与 chat_llm 同地址、均无 apiKey 且同启用态时合并为单渠道 p_default', () => {
      const emb: StoredModelEndpoint = {
        baseUrl: 'http://127.0.0.1:11434/v1/',
        model: 'bge-m3',
        enabled: true,
        apiKey: null,
      }
      const chat: StoredModelEndpoint = {
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'qwen2.5:14b',
        enabled: true,
        apiKey: null,
        reasoningEffort: 'medium',
        taskReasoningEffort: { fast: 'off', organize: 'high' },
      }

      const catalog = synthesizeCatalogFromLegacy(emb, chat)
      expect(catalog.providers).toHaveLength(1)
      expect(catalog.providers[0]).toEqual({
        id: 'p_default',
        name: '默认渠道',
        baseUrl: 'http://127.0.0.1:11434/v1',
        enabled: true,
        apiKey: null,
        models: [
          { id: 'm_embedding', kind: 'embedding', model: 'bge-m3' },
          { id: 'm_chat', kind: 'chat_llm', model: 'qwen2.5:14b' },
        ],
      })
      expect(catalog.bindings).toEqual({
        embedding: { modelRef: { providerId: 'p_default', modelId: 'm_embedding' } },
        fast: { mode: 'inherit', modelRef: null, reasoningEffort: 'off' },
        organize: {
          modelRef: { providerId: 'p_default', modelId: 'm_chat' },
          reasoningEffort: 'high',
        },
      })
    })

    it('存在 apiKey 时拆分为 p_embedding 与 p_chat，并显式保留历史 aad', () => {
      const mk = makeMasterKey()
      const rawEmb = fromSealedBuffer(
        encryptSecret(mk.current, 'sk-embed', modelSettingAad(EMBEDDING_SETTING_KEY)),
        keyIdOf(mk.current),
      )
      const rawChat = fromSealedBuffer(
        encryptSecret(mk.current, 'sk-chat', modelSettingAad(CHAT_LLM_SETTING_KEY)),
        keyIdOf(mk.current),
      )
      const emb: StoredModelEndpoint = {
        baseUrl: 'https://api.example.com/v1',
        model: 'text-embedding-3-small',
        enabled: true,
        apiKey: rawEmb,
      }
      const chat: StoredModelEndpoint = {
        baseUrl: 'https://api.example.com/v1',
        model: 'gpt-4o-mini',
        enabled: true,
        apiKey: rawChat,
        reasoningEffort: 'low',
      }

      const catalog = synthesizeCatalogFromLegacy(emb, chat)
      expect(catalog.providers.map((p) => [p.id, p.name])).toEqual([
        ['p_embedding', '嵌入渠道'],
        ['p_chat', '对话渠道'],
      ])
      expect(catalog.providers[0]?.apiKey?.aad).toBe('settings:embedding')
      expect(catalog.providers[1]?.apiKey?.aad).toBe('settings:chat_llm')
      expect(openApiKey(mk, catalog.providers[0]!.apiKey!, providerSettingAad('p_embedding'))).toBe(
        'sk-embed',
      )
      expect(openApiKey(mk, catalog.providers[1]!.apiKey!, providerSettingAad('p_chat'))).toBe(
        'sk-chat',
      )
      expect(catalog.bindings.organize.reasoningEffort).toBe('low')
      expect(catalog.bindings.fast).toEqual({
        mode: 'inherit',
        modelRef: null,
        reasoningEffort: 'low',
      })
    })

    it('同地址无密钥但启用态不同时保持独立渠道，不误改任一模型启用状态', () => {
      const emb: StoredModelEndpoint = {
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'bge-m3',
        enabled: true,
        apiKey: null,
      }
      const chat: StoredModelEndpoint = {
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'qwen2.5:14b',
        enabled: false,
        apiKey: null,
      }

      const catalog = synthesizeCatalogFromLegacy(emb, chat)
      expect(catalog.providers).toHaveLength(2)
      expect(resolveCatalogSlot(catalog, 'embedding')?.enabled).toBe(true)
      expect(resolveCatalogSlot(catalog, 'organize')?.enabled).toBe(false)
      expect(isCatalogChatEnabled(catalog)).toBe(false)
    })
  })

  describe('validateCatalogReferences 引用一致性与删除保护', () => {
    const baseProviders: StoredModelProvider[] = [
      {
        id: 'p_main',
        name: '主网关',
        baseUrl: 'https://api.example.com/v1',
        enabled: true,
        apiKey: null,
        models: [
          { id: 'm_emb', kind: 'embedding', model: 'text-embedding-3-small' },
          { id: 'm_chat', kind: 'chat_llm', model: 'gpt-4.1' },
        ],
      },
      {
        id: 'p_fast',
        name: '快速网关',
        baseUrl: 'https://fast.example.com/v1',
        enabled: true,
        apiKey: null,
        models: [{ id: 'm_mini', kind: 'chat_llm', model: 'gpt-4.1-mini' }],
      },
    ]

    it('合法绑定通过校验（含停用渠道、inherit 与 custom 空绑定）', () => {
      const disabledMain = baseProviders.map((p) =>
        p.id === 'p_main' ? { ...p, enabled: false } : p,
      )
      expect(() =>
        validateCatalogReferences(disabledMain, {
          embedding: { modelRef: { providerId: 'p_main', modelId: 'm_emb' } },
          fast: { mode: 'inherit', modelRef: null, reasoningEffort: 'off' },
          organize: {
            modelRef: { providerId: 'p_main', modelId: 'm_chat' },
            reasoningEffort: 'high',
          },
        }),
      ).not.toThrow()

      expect(() =>
        validateCatalogReferences(baseProviders, {
          embedding: { modelRef: null },
          fast: { mode: 'custom', modelRef: null, reasoningEffort: 'default' },
          organize: { modelRef: null, reasoningEffort: 'default' },
        }),
      ).not.toThrow()
    })

    it('删除被单个或多个槽位引用的渠道时抛 400 并指出占用槽位名称', () => {
      const bindings = {
        embedding: { modelRef: { providerId: 'p_main', modelId: 'm_emb' } },
        fast: {
          mode: 'custom' as const,
          modelRef: { providerId: 'p_fast', modelId: 'm_mini' },
          reasoningEffort: 'low' as const,
        },
        organize: {
          modelRef: { providerId: 'p_main', modelId: 'm_chat' },
          reasoningEffort: 'high' as const,
        },
      }

      // 删除 p_main 影响嵌入与向量索引 + 深度整理
      expect(() => validateCatalogReferences([baseProviders[1]!], bindings)).toThrow(
        /嵌入与向量索引.*深度整理/,
      )
      // 删除 p_fast 下的 m_mini 影响快速任务
      const withoutMini = [baseProviders[0]!, { ...baseProviders[1]!, models: [] }]
      expect(() => validateCatalogReferences(withoutMini, bindings)).toThrow(/快速任务/)
    })

    it('槽位类型错配（嵌入槽位选对话模型或对话槽位选嵌入模型）抛 400', () => {
      expect(() =>
        validateCatalogReferences(baseProviders, {
          embedding: { modelRef: { providerId: 'p_main', modelId: 'm_chat' } },
          fast: { mode: 'inherit', modelRef: null, reasoningEffort: 'default' },
          organize: { modelRef: null, reasoningEffort: 'default' },
        }),
      ).toThrow(/仅支持选择嵌入模型/)

      expect(() =>
        validateCatalogReferences(baseProviders, {
          embedding: { modelRef: null },
          fast: {
            mode: 'custom',
            modelRef: { providerId: 'p_main', modelId: 'm_emb' },
            reasoningEffort: 'default',
          },
          organize: { modelRef: null, reasoningEffort: 'default' },
        }),
      ).toThrow(/仅支持选择对话模型/)
    })
  })

  describe('槽位解析、兼容投影与嵌入变更检测', () => {
    it('loadModelCatalog 纯只读读取遗留行不触发写库，且各槽位解析与同源测连正确工作', async () => {
      const mk = makeMasterKey()
      const legacyChatSealed = fromSealedBuffer(
        encryptSecret(mk.current, 'sk-legacy-chat', modelSettingAad(CHAT_LLM_SETTING_KEY)),
        keyIdOf(mk.current),
      )
      const db = makeReadOnlyMockDb([
        {
          key: CHAT_LLM_SETTING_KEY,
          value: {
            baseUrl: 'https://api.example.com/v1',
            model: 'gpt-4o',
            enabled: true,
            apiKey: legacyChatSealed,
            reasoningEffort: 'medium',
            taskReasoningEffort: { fast: 'off', organize: 'high' },
          },
        },
      ])

      const catalog = await loadModelCatalog(db)
      expect(catalog.providers).toHaveLength(1)
      expect(catalog.providers[0]?.id).toBe('p_chat')

      const slots = await loadResolvedChatSlots(db, mk, null)
      expect(slots.organize?.model).toBe('gpt-4o')
      expect(slots.organize?.apiKey).toBe('sk-legacy-chat')
      expect(slots.organize?.reasoningEffort).toBe('high')
      expect(slots.fast?.model).toBe('gpt-4o')
      expect(slots.fast?.apiKey).toBe('sk-legacy-chat')
      expect(slots.fast?.reasoningEffort).toBe('off')

      // 向后兼容 loadResolvedModel 返回 organize + taskReasoningEffort
      const compatConn = await loadResolvedModel(db, mk, CHAT_LLM_SETTING_KEY, null)
      expect(compatConn?.reasoningEffort).toBe('high')
      expect(compatConn?.taskReasoningEffort).toEqual({ fast: 'off', organize: 'high' })

      // 同源测连复用已存密文（含历史 AAD）成功，异源拒绝
      await expect(
        loadSavedProviderApiKey(db, mk, 'p_chat', 'https://api.example.com/v2'),
      ).resolves.toBe('sk-legacy-chat')
      await expect(
        loadSavedProviderApiKey(db, mk, 'p_chat', 'https://attacker.example.com/v1'),
      ).rejects.toThrow('接口地址与已保存渠道不同源，无法复用已保存密钥')
      await expect(
        loadSavedModelApiKey(db, mk, CHAT_LLM_SETTING_KEY, 'https://attacker.example.com/v1'),
      ).rejects.toThrow('接口地址与已保存渠道不同源，无法复用已保存密钥')
    })

    it('双对话槽位分流：fast custom 独立于 organize，单查询解析且 flags/slot 状态精确', async () => {
      const mk = makeMasterKey()
      const providers: StoredModelProvider[] = [
        {
          id: 'p_org',
          name: '深度渠道',
          baseUrl: 'https://org.example.com/v1',
          enabled: false,
          apiKey: sealApiKey(mk, 'sk-org', providerSettingAad('p_org')),
          models: [{ id: 'm_org', kind: 'chat_llm', model: 'deep-model' }],
        },
        {
          id: 'p_fast',
          name: '快速渠道',
          baseUrl: 'https://fast.example.com/v1',
          enabled: true,
          apiKey: sealApiKey(mk, 'sk-fast', providerSettingAad('p_fast')),
          models: [{ id: 'm_fast', kind: 'chat_llm', model: 'fast-model' }],
        },
      ]
      const bindings = {
        embedding: { modelRef: null },
        fast: {
          mode: 'custom' as const,
          modelRef: { providerId: 'p_fast', modelId: 'm_fast' },
          reasoningEffort: 'minimal' as const,
        },
        organize: {
          modelRef: { providerId: 'p_org', modelId: 'm_org' },
          reasoningEffort: 'xhigh' as const,
        },
      }
      const db = makeReadOnlyMockDb([
        { key: MODEL_PROVIDERS_SETTING_KEY, value: providers },
        { key: MODEL_BINDINGS_SETTING_KEY, value: bindings },
      ]) as Db & { getSelectCalls: () => number }

      const beforeCalls = db.getSelectCalls()
      const slots = await loadResolvedChatSlots(db, mk, null)
      expect(db.getSelectCalls() - beforeCalls).toBe(1)
      expect(slots.organize).toBeNull()
      expect(slots.fast).toMatchObject({
        baseUrl: 'https://fast.example.com/v1',
        model: 'fast-model',
        apiKey: 'sk-fast',
        reasoningEffort: 'minimal',
      })

      expect(await loadResolvedModelForSlot(db, mk, 'embedding', null)).toBeNull()
      expect(await isModelSlotEnabled(db, 'organize')).toBe(false)
      expect(await isModelSlotEnabled(db, 'fast')).toBe(true)
      expect(await loadModelFlags(db)).toEqual({
        hasEmbeddingModel: false,
        hasChatModel: false,
      })

      const compat = deriveCompatEndpoints({ providers, bindings } satisfies StoredModelCatalog)
      expect(compat.embedding).toBeNull()
      expect(compat.chatLlm).toEqual({
        baseUrl: 'https://org.example.com/v1',
        model: 'deep-model',
        hasApiKey: true,
        enabled: false,
        reasoningEffort: 'xhigh',
        taskReasoningEffort: { fast: 'minimal', organize: 'xhigh' },
      })
    })

    it('didEmbeddingEffectiveConfigChange 仅在有效 (baseUrl, model, enabled) 变动时返回 true', () => {
      const activeA = { baseUrl: 'https://a.example.com/v1', model: 'emb-1', enabled: true }
      const activeASame = { baseUrl: 'https://a.example.com/v1', model: 'emb-1', enabled: true }
      const activeBModel = { baseUrl: 'https://a.example.com/v1', model: 'emb-2', enabled: true }
      const activeBUrl = { baseUrl: 'https://b.example.com/v1', model: 'emb-1', enabled: true }
      const disabledA = { baseUrl: 'https://a.example.com/v1', model: 'emb-1', enabled: false }

      expect(didEmbeddingEffectiveConfigChange(null, null)).toBe(false)
      expect(didEmbeddingEffectiveConfigChange(disabledA, null)).toBe(false)
      expect(didEmbeddingEffectiveConfigChange(activeA, activeASame)).toBe(false)

      expect(didEmbeddingEffectiveConfigChange(null, activeA)).toBe(true)
      expect(didEmbeddingEffectiveConfigChange(disabledA, activeA)).toBe(true)
      expect(didEmbeddingEffectiveConfigChange(activeA, disabledA)).toBe(true)
      expect(didEmbeddingEffectiveConfigChange(activeA, null)).toBe(true)
      expect(didEmbeddingEffectiveConfigChange(activeA, activeBModel)).toBe(true)
      expect(didEmbeddingEffectiveConfigChange(activeA, activeBUrl)).toBe(true)
    })
  })
})
