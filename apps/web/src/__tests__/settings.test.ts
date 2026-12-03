import type {
  ModelBindingsConfig,
  ModelProviderConfig,
  ModelsSettingsResponse,
} from '@kioku/contracts'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import ModelLibrarySettings, {
  buildProvidersPayload,
  collectLibraryChanges,
  computeDefaultExpandedProviderIds,
  detectEmbeddingImpactOnProvider,
  findAffectedSlotsOnDisable,
  findBoundSlotsForModel,
  findBoundSlotsForProvider,
  findInvalidProviderIds,
  formatSlotNames,
  generateModelSlugId,
  shouldGuideToRouting,
  validateProvidersDraft,
  type ProviderDraft,
} from '../components/ModelLibrarySettings.vue'
import {
  buildModelSelectItems,
  classifyEmbeddingBindingChange,
  collectRoutingChanges,
  decodeModelRef,
  encodeModelRef,
  resolveModelTarget,
  resolveSlotEffortState,
  ROUTING_SLOT_ORDER,
  UNASSIGNED_MODEL_VALUE,
  validateRoutingDraft,
} from '../components/ModelRoutingSettings.vue'
import { validateDreamSchedules } from '../components/ModelSettings.vue'
import { MODELS_SETTINGS_KEY } from '../components/SettingsPaneShell.vue'
import { setLocalePreference, syncLocaleFromStorage } from '../i18n'

describe('设置页模型库、功能选用与定时计划纯逻辑', () => {
  it('模型库与功能选用纯逻辑：ID 生成、槽位占用检测、校验、变更摘要与下拉投影', () => {
    const existing = new Set(['p_existing'])
    const pid = generateModelSlugId('p', existing)
    const mid = generateModelSlugId('m', new Set())
    expect(pid).toMatch(/^p_[a-z0-9]{8}$/)
    expect(mid).toMatch(/^m_[a-z0-9]{8}$/)

    const providers: ModelProviderConfig[] = [
      {
        id: 'p_main',
        name: '主力网关',
        baseUrl: 'https://api.example.com/v1',
        hasApiKey: true,
        enabled: true,
        models: [
          { id: 'm_embed', kind: 'embedding', model: 'text-embedding-3-small' },
          { id: 'm_pro', kind: 'chat_llm', model: 'gpt-5', label: '主力推理' },
        ],
      },
      {
        id: 'p_backup',
        name: '备用本地',
        baseUrl: 'http://127.0.0.1:11434/v1',
        hasApiKey: false,
        enabled: false,
        models: [{ id: 'm_fast', kind: 'chat_llm', model: 'qwen3:8b' }],
      },
    ]

    const bindings: ModelBindingsConfig = {
      embedding: { modelRef: { providerId: 'p_main', modelId: 'm_embed' } },
      fast: {
        mode: 'custom',
        modelRef: { providerId: 'p_backup', modelId: 'm_fast' },
        reasoningEffort: 'low',
      },
      organize: {
        modelRef: { providerId: 'p_main', modelId: 'm_pro' },
        reasoningEffort: 'medium',
      },
    }

    expect(findBoundSlotsForProvider(bindings, 'p_main')).toEqual(['embedding', 'organize'])
    expect(findBoundSlotsForProvider(bindings, 'p_backup')).toEqual(['fast'])
    expect(findBoundSlotsForModel(bindings, 'p_main', 'm_embed')).toEqual(['embedding'])
    expect(findBoundSlotsForModel(bindings, 'p_main', 'm_pro')).toEqual(['organize'])

    // 渠道草稿校验：已绑定为嵌入的模型改成对话应报错
    const badDraft: ProviderDraft[] = [
      {
        id: 'p_main',
        name: '主力网关',
        baseUrl: 'https://api.example.com/v1///',
        apiKey: '',
        clearKey: false,
        hasApiKey: true,
        enabled: true,
        models: [{ id: 'm_embed', kind: 'chat_llm', model: 'text-embedding-3-small', label: '' }],
      },
    ]
    expect(validateProvidersDraft(badDraft, bindings)).toContain('嵌入与向量索引')

    // 正常草稿构建提交体：保留密钥不传 apiKey、清除密钥传 null、新密钥覆盖
    const okDraft: ProviderDraft[] = [
      {
        id: 'p_main',
        name: '  主力网关  ',
        baseUrl: 'https://api.example.com/v1///',
        apiKey: '',
        clearKey: true,
        hasApiKey: true,
        enabled: true,
        models: [
          { id: 'm_embed', kind: 'embedding', model: 'text-embedding-3-small', label: '' },
          { id: 'm_pro', kind: 'chat_llm', model: 'gpt-5', label: '深度主力' },
        ],
      },
    ]
    expect(validateProvidersDraft(okDraft, bindings)).toBeNull()
    const payload = buildProvidersPayload(okDraft)
    expect(payload[0]?.baseUrl).toBe('https://api.example.com/v1')
    expect(payload[0]?.apiKey).toBeNull()
    expect(payload[0]?.models[0]?.label).toBeUndefined()
    expect(payload[0]?.models[1]?.label).toBe('深度主力')

    const libDiff = collectLibraryChanges(okDraft, providers)
    expect(libDiff.some((c) => c.label.includes('删除渠道'))).toBe(true)
    expect(libDiff.some((c) => c.label.includes('API Key') && c.after === '清除')).toBe(true)

    // 功能选用编码、下拉列表与停用渠道标注
    expect(encodeModelRef(null)).toBe(UNASSIGNED_MODEL_VALUE)
    expect(decodeModelRef(UNASSIGNED_MODEL_VALUE)).toBeNull()
    expect(decodeModelRef('p_main::m_pro')).toEqual({ providerId: 'p_main', modelId: 'm_pro' })

    const chatItems = buildModelSelectItems(providers, 'chat_llm', bindings.fast.modelRef)
    expect(chatItems.map((i) => i.label)).toEqual([
      '未启用',
      '主力网关 / 主力推理（gpt-5）',
      '备用本地 / qwen3:8b（所属渠道已停用）',
    ])
    expect(
      resolveModelTarget(providers, bindings.fast.modelRef, 'chat_llm')?.provider.enabled,
    ).toBe(false)

    const nextBindings: ModelBindingsConfig = {
      ...bindings,
      fast: { mode: 'inherit', modelRef: null, reasoningEffort: 'off' },
    }
    const routingDiff = collectRoutingChanges(nextBindings, bindings, providers)
    expect(routingDiff.map((c) => c.label)).toEqual([
      '快速任务模型来源',
      '快速任务模型',
      '快速任务思考等级',
    ])

    // 停用受影响槽位：organize 绑定且 fast 继承时同步提示「深度整理、快速任务」
    const inheritBindings: ModelBindingsConfig = {
      embedding: { modelRef: null },
      fast: { mode: 'inherit', modelRef: null, reasoningEffort: 'default' },
      organize: { modelRef: { providerId: 'p_main', modelId: 'm_pro' }, reasoningEffort: 'high' },
    }
    expect(findAffectedSlotsOnDisable(inheritBindings, 'p_main')).toEqual(['organize', 'fast'])
    expect(formatSlotNames(findAffectedSlotsOnDisable(inheritBindings, 'p_main'))).toBe(
      '深度整理、快速任务',
    )
    expect(findAffectedSlotsOnDisable(bindings, 'p_main')).toEqual(['embedding', 'organize'])

    // 契约驱动草稿校验：接口地址、空渠道名、空模型名、超长密钥、重复渠道 ID
    expect(validateProvidersDraft([{ ...okDraft[0]!, name: '   ' }], bindings)).toContain(
      '请填写渠道名称',
    )
    expect(
      validateProvidersDraft([{ ...okDraft[0]!, baseUrl: 'ftp://example.com' }], bindings),
    ).toContain('http:// 或 https://')
    expect(
      validateProvidersDraft(
        [
          {
            ...okDraft[0]!,
            models: [{ id: 'm_1', kind: 'chat_llm', model: '  ', label: '' }],
          },
        ],
        bindings,
      ),
    ).toContain('第 1 个模型：请填写模型 ID')
    expect(
      validateProvidersDraft(
        [{ ...okDraft[0]!, clearKey: false, apiKey: 'k'.repeat(1025) }],
        bindings,
      ),
    ).toContain('API Key 最多 1024 个字符')
    expect(validateProvidersDraft([okDraft[0]!, { ...okDraft[0]! }], bindings)).toContain(
      '渠道标识不能重复',
    )

    // SaveBar 变更标签唯一性：同渠道同名模型（不同别名或无别名）改动/移除绝不撞 key
    const dupSaved: ModelProviderConfig[] = [
      {
        id: 'p_dup',
        name: '统一网关',
        baseUrl: 'https://api.example.com/v1',
        hasApiKey: false,
        enabled: true,
        models: [
          { id: 'm_a', kind: 'chat_llm', model: 'gpt-5', label: '快速档' },
          { id: 'm_b', kind: 'chat_llm', model: 'gpt-5', label: '深度档' },
          { id: 'm_c', kind: 'chat_llm', model: 'qwen3' },
          { id: 'm_d', kind: 'chat_llm', model: 'qwen3' },
        ],
      },
    ]
    const dupDraft: ProviderDraft[] = [
      {
        id: 'p_dup',
        name: '统一网关',
        baseUrl: 'https://api.example.com/v1',
        apiKey: '',
        clearKey: false,
        hasApiKey: false,
        enabled: true,
        models: [
          { id: 'm_a', kind: 'chat_llm', model: 'gpt-5', label: '快速档改' },
          { id: 'm_b', kind: 'chat_llm', model: 'gpt-5', label: '深度档改' },
        ],
      },
    ]
    const dupDiff = collectLibraryChanges(dupDraft, dupSaved)
    const dupLabels = dupDiff.map((c) => c.label)
    expect(new Set(dupLabels).size).toBe(dupLabels.length)
    expect(dupLabels).toContain('统一网关 · 模型（gpt-5 · 快速档）')
    expect(dupLabels).toContain('统一网关 · 模型（gpt-5 · 深度档）')
    expect(dupLabels).toContain('统一网关 · 移除模型（qwen3 · 第 3 项）')
    expect(dupLabels).toContain('统一网关 · 移除模型（qwen3 · 第 4 项）')

    // 功能选用悬空引用校验：阻断保存并明确指出槽位名
    expect(validateRoutingDraft(bindings, providers)).toBeNull()
    expect(
      validateRoutingDraft(
        {
          ...bindings,
          embedding: { modelRef: { providerId: 'p_missing', modelId: 'm_x' } },
        },
        providers,
      ),
    ).toContain('嵌入与向量索引')
    expect(
      validateRoutingDraft(
        {
          ...bindings,
          fast: {
            mode: 'custom',
            modelRef: { providerId: 'p_main', modelId: 'm_embed' },
            reasoningEffort: 'low',
          },
          organize: {
            modelRef: { providerId: 'p_main', modelId: 'm_gone' },
            reasoningEffort: 'high',
          },
        },
        providers,
      ),
    ).toContain('深度整理、快速任务')
    expect(
      validateRoutingDraft(
        {
          ...bindings,
          fast: {
            mode: 'inherit',
            modelRef: { providerId: 'p_missing', modelId: 'm_ignored' },
            reasoningEffort: 'default',
          },
        },
        providers,
      ),
    ).toBeNull()

    // 嵌入渠道停用或修改清空向量影响检测
    const savedMain = providers[0]!
    const activeEmbedDraft: ProviderDraft = {
      id: 'p_main',
      name: '主力网关',
      baseUrl: 'https://api.example.com/v1///',
      apiKey: 'sk-new',
      clearKey: false,
      hasApiKey: true,
      enabled: true,
      models: [
        { id: 'm_embed', kind: 'embedding', model: 'text-embedding-3-small', label: '换个别名' },
        { id: 'm_pro', kind: 'chat_llm', model: 'gpt-5-turbo', label: '' },
      ],
    }
    expect(detectEmbeddingImpactOnProvider(activeEmbedDraft, savedMain, bindings)).toBeNull()
    expect(
      detectEmbeddingImpactOnProvider({ ...activeEmbedDraft, enabled: false }, savedMain, bindings),
    ).toBe('disable')
    expect(
      detectEmbeddingImpactOnProvider(
        { ...activeEmbedDraft, baseUrl: 'https://other.example.com/v1' },
        savedMain,
        bindings,
      ),
    ).toBe('rebuild')
    expect(
      detectEmbeddingImpactOnProvider(
        {
          ...activeEmbedDraft,
          models: [
            { id: 'm_embed', kind: 'embedding', model: 'text-embedding-3-large', label: '' },
            activeEmbedDraft.models[1]!,
          ],
        },
        savedMain,
        bindings,
      ),
    ).toBe('rebuild')
    expect(
      detectEmbeddingImpactOnProvider(
        { ...activeEmbedDraft, enabled: false },
        { ...savedMain, enabled: false },
        bindings,
      ),
    ).toBeNull()
    expect(detectEmbeddingImpactOnProvider(activeEmbedDraft, null, bindings)).toBeNull()
    expect(
      detectEmbeddingImpactOnProvider(
        { ...activeEmbedDraft, id: 'p_backup', enabled: false },
        providers[1]!,
        bindings,
      ),
    ).toBeNull()

    // 首次配置路径闭环引导、默认折叠策略与错误渠道定位
    const emptyBindings: ModelBindingsConfig = {
      embedding: { modelRef: null },
      fast: { mode: 'inherit', modelRef: null, reasoningEffort: 'default' },
      organize: { modelRef: null, reasoningEffort: 'default' },
    }
    expect(shouldGuideToRouting(providers, emptyBindings)).toBe(true)
    expect(
      shouldGuideToRouting(providers, {
        ...emptyBindings,
        fast: { mode: 'custom', modelRef: null, reasoningEffort: 'default' },
      }),
    ).toBe(true)
    expect(shouldGuideToRouting([providers[1]!], emptyBindings)).toBe(false)
    expect(shouldGuideToRouting(providers, bindings)).toBe(false)
    expect([...computeDefaultExpandedProviderIds([])]).toEqual([])
    expect([...computeDefaultExpandedProviderIds([providers[0]!])]).toEqual(['p_main'])
    expect([...computeDefaultExpandedProviderIds(providers)]).toEqual(['p_main'])
    expect([...findInvalidProviderIds(okDraft, bindings)]).toEqual([])
    expect([...findInvalidProviderIds(badDraft, bindings)]).toEqual(['p_main'])
    expect([
      ...findInvalidProviderIds([okDraft[0]!, { ...okDraft[0]!, id: 'p_bad', name: '' }], bindings),
    ]).toEqual(['p_bad'])

    // 功能选用槽位顺序、嵌入三态提示与思考等级禁用联动
    expect(ROUTING_SLOT_ORDER).toEqual(['embedding', 'organize', 'fast'])
    expect(classifyEmbeddingBindingChange(null, null)).toBeNull()
    expect(
      classifyEmbeddingBindingChange(
        { providerId: 'p_main', modelId: 'm_embed' },
        { providerId: 'p_main', modelId: 'm_embed' },
      ),
    ).toBeNull()
    const enableNotice = classifyEmbeddingBindingChange(null, {
      providerId: 'p_main',
      modelId: 'm_embed',
    })
    expect(enableNotice?.kind).toBe('enable')
    expect(enableNotice?.tone).toBe('neutral')
    expect(enableNotice?.text).toContain('建立向量索引')
    expect(enableNotice?.text).not.toContain('清理旧向量')
    const switchNotice = classifyEmbeddingBindingChange(
      { providerId: 'p_main', modelId: 'm_embed' },
      { providerId: 'p_main', modelId: 'm_embed_2' },
    )
    expect(switchNotice?.kind).toBe('switch')
    expect(switchNotice?.tone).toBe('warning')
    expect(switchNotice?.text).toContain('清理旧向量')
    const disableNotice = classifyEmbeddingBindingChange(
      { providerId: 'p_main', modelId: 'm_embed' },
      null,
    )
    expect(disableNotice?.kind).toBe('disable')
    expect(disableNotice?.tone).toBe('warning')
    expect(disableNotice?.text).toContain('清空现有向量索引')

    const organizeTarget = resolveModelTarget(providers, bindings.organize.modelRef, 'chat_llm')
    expect(resolveSlotEffortState('organize', emptyBindings, null).disabled).toBe(true)
    expect(resolveSlotEffortState('organize', bindings, organizeTarget).disabled).toBe(false)
    expect(
      resolveSlotEffortState(
        'fast',
        {
          ...emptyBindings,
          fast: { mode: 'custom', modelRef: null, reasoningEffort: 'low' },
        },
        null,
      ).disabled,
    ).toBe(true)
    expect(resolveSlotEffortState('fast', bindings, organizeTarget).disabled).toBe(false)
    expect(resolveSlotEffortState('fast', emptyBindings, null).disabled).toBe(true)
    expect(resolveSlotEffortState('fast', inheritBindings, organizeTarget).disabled).toBe(false)

    // 定时计划校验：跳过已关闭行，仅校验启用行
    expect(
      validateDreamSchedules([
        { label: '增量整理', draft: { enabled: true, intervalHours: 24 } },
        { label: '查重与关联', draft: { enabled: false, intervalHours: Number.NaN } },
        { label: '规范整理', draft: { enabled: false, intervalHours: null } },
      ]),
    ).toBeNull()
    expect(
      validateDreamSchedules([
        { label: '增量整理', draft: { enabled: true, intervalHours: 0 } },
        { label: '查重与关联', draft: { enabled: false, intervalHours: 168 } },
      ]),
    ).toContain('增量整理')
  })

  it('ModelLibrarySettings 模型清单按 6 列子网格结构渲染，并正确呈现中英文操作项与类型列', async () => {
    const seed: ModelsSettingsResponse = {
      hasMasterKey: true,
      providers: [
        {
          id: 'p_main',
          name: 'Primary Gateway',
          baseUrl: 'https://api.example.com/v1',
          hasApiKey: true,
          enabled: true,
          models: [
            { id: 'm_embed', kind: 'embedding', model: 'text-embedding-3-small', label: 'Embed' },
            { id: 'm_chat', kind: 'chat_llm', model: 'gpt-5', label: 'Chat' },
          ],
        },
      ],
      bindings: {
        embedding: { modelRef: { providerId: 'p_main', modelId: 'm_embed' } },
        organize: { modelRef: null, reasoningEffort: 'default' },
        fast: { mode: 'inherit', modelRef: null, reasoningEffort: 'default' },
      },
      dream: {
        enabled: false,
        intervalHours: 24,
        crossMemory: { enabled: false, intervalHours: 168 },
        tidy: { enabled: false, intervalHours: 72 },
      },
      embeddingCoverage: { embedded: 0, total: 0, model: null },
    }

    async function renderLibrary(locale: 'zh-CN' | 'en'): Promise<string> {
      setLocalePreference(locale)
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/settings/:tab?/:sub?', name: 'settings', component: { render: () => null } },
        ],
      })
      await router.push('/settings/models')
      await router.isReady()
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      qc.setQueryData(MODELS_SETTINGS_KEY, seed)
      const app = createSSRApp({ render: () => h(ModelLibrarySettings) })
      app.use(router)
      app.use(VueQueryPlugin, { queryClient: qc })
      return renderToString(app)
    }

    try {
      const zhHtml = await renderLibrary('zh-CN')
      expect(zhHtml).toContain('class="model-table"')
      expect(zhHtml).toContain('class="model-table-head"')
      expect(zhHtml).toContain('class="model-head-actions"')
      const modelRowClasses = [...zhHtml.matchAll(/class="([^"]+)"/g)]
        .map((match) => match[1]!.split(/\s+/))
        .filter((tokens) => tokens.includes('model-row'))
      expect(modelRowClasses).toHaveLength(2)
      for (const tokens of modelRowClasses) {
        expect(tokens).not.toContain('gap-1.5')
      }
      expect(zhHtml).toContain('class="model-row-main"')
      expect(zhHtml).toContain('class="model-row-actions"')
      expect(zhHtml).toContain('测试连接')
      expect(zhHtml).toContain('使用中')
      expect(zhHtml).toContain('移除')

      const enHtml = await renderLibrary('en')
      expect(enHtml).toContain('class="model-table"')
      expect(enHtml).toMatch(/class="model-head-actions"[^>]*>Actions<\/span>/)
      expect(enHtml).toContain('Embedding')
      expect(enHtml).toContain('Test')
      expect(enHtml).toContain('In use')
      expect(enHtml).toContain('Remove')
      expect(enHtml.match(/class="model-row-actions"/g)).toHaveLength(2)
    } finally {
      syncLocaleFromStorage()
    }
  })
})
