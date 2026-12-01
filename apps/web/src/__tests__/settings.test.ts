import { readFileSync } from 'node:fs'

import type { ModelBindingsConfig, ModelProviderConfig } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import accountDataSettingsRaw from '../components/AccountDataSettings.vue?raw'
import backgroundTasksIndicatorRaw from '../components/BackgroundTasksIndicator.vue?raw'
import dataTransferPanelRaw from '../components/DataTransferPanel.vue?raw'
import issueKeyModalRaw from '../components/IssueKeyModal.vue?raw'
import keysSettingsRaw from '../components/KeysSettings.vue?raw'
import {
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
import modelLibrarySettingsRaw from '../components/ModelLibrarySettings.vue?raw'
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
import modelRoutingSettingsRaw from '../components/ModelRoutingSettings.vue?raw'
import { validateDreamSchedules } from '../components/ModelSettings.vue'
import modelSettingsRaw from '../components/ModelSettings.vue?raw'
import modelUsageLogDetailPanelRaw from '../components/ModelUsageLogDetailPanel.vue?raw'
import modelUsageSettingsRaw from '../components/ModelUsageSettings.vue?raw'
import organizeIndexRailRaw from '../components/OrganizeIndexRail.vue?raw'
import organizeStatusPopoverRaw from '../components/OrganizeStatusPopover.vue?raw'
import segmentedChoice from '../components/SegmentedChoice.vue?raw'
import settingsPaneShellRaw from '../components/SettingsPaneShell.vue?raw'
import consoleLayoutRaw from '../layouts/ConsoleLayout.vue?raw'
import credentialsPageRaw from '../pages/CredentialsPage.vue?raw'
import inboxPageRaw from '../pages/InboxPage.vue?raw'
import settingsPageRaw from '../pages/SettingsPage.vue?raw'
import { getWebMessage, resolveRawI18n } from './i18nTestUtils'

const accountDataSettings = resolveRawI18n(accountDataSettingsRaw)
const backgroundTasksIndicator = resolveRawI18n(backgroundTasksIndicatorRaw)
const dataTransferPanel = resolveRawI18n(dataTransferPanelRaw)
const issueKeyModal = resolveRawI18n(issueKeyModalRaw)
const keysSettings = resolveRawI18n(keysSettingsRaw)
const modelLibrarySettings = resolveRawI18n(modelLibrarySettingsRaw)
const modelRoutingSettings = resolveRawI18n(modelRoutingSettingsRaw)
const modelSettings = resolveRawI18n(modelSettingsRaw)
const modelUsageLogDetailPanel = resolveRawI18n(modelUsageLogDetailPanelRaw)
const modelUsageSettings = resolveRawI18n(modelUsageSettingsRaw)
const organizeIndexRail = resolveRawI18n(organizeIndexRailRaw)
const organizeStatusPopover = resolveRawI18n(organizeStatusPopoverRaw)
const settingsPaneShell = resolveRawI18n(settingsPaneShellRaw)
const consoleLayout = resolveRawI18n(consoleLayoutRaw)
const credentialsPage = resolveRawI18n(credentialsPageRaw)
const inboxPage = resolveRawI18n(inboxPageRaw)
const settingsPage = resolveRawI18n(settingsPageRaw)

const layoutCss = readFileSync(new URL('../assets/css/layout.css', import.meta.url), 'utf8')

function extractTagBlock(source: string, marker: string, closingTag: string): string {
  const start = source.indexOf(marker)
  expect(start, `未找到 ${marker}`).toBeGreaterThan(-1)
  const end = source.indexOf(closingTag, start)
  expect(end, `未找到 ${closingTag}`).toBeGreaterThan(start)
  return source.slice(start, end + closingTag.length)
}

describe('设置页七子视图架构、安全交互与外壳收口', () => {
  it('SettingsPage 具备三组七项左目录轨、极简版本号底栏、窄屏横滑切换条与未保存守卫', () => {
    expect(settingsPage).toContain('grid-template-columns: 216px minmax(0, 1fr)')
    expect(settingsPage).toContain('终端与密钥')
    expect(settingsPage).toContain('模型库')
    expect(settingsPage).toContain('功能选用')
    expect(settingsPage).toContain('定时计划')
    expect(settingsPage).toContain('调用与用量')
    expect(settingsPage).toContain('账号与登录设备')
    expect(settingsPage).toContain('备份与迁移')
    expect(settingsPage).toContain('rail-foot-min')
    expect(settingsPage).toContain('settings-mobile-nav')
    expect(settingsPage).toContain('useUnsavedChangesGuard')
    expect(settingsPage).toContain('resolveSettingsSection')
    expect(settingsPage).toContain('ModelUsageSettings')
  })

  it('ModelUsageSettings 具备三子标签、传统页码分页、默认收起行内展开与四处深链联动', () => {
    expect(modelUsageSettings).toContain('用量总览')
    expect(modelUsageSettings).toContain('调用日志')
    expect(modelUsageSettings).toContain('单价与保留设置')
    expect(modelUsageSettings).toContain('expandedRowIds = ref<Set<string>>(new Set())')
    expect(modelUsageSettings).toContain('buildPaginationItems')
    expect(modelUsageSettings).toContain('snapshotBefore')
    expect(modelUsageSettings).toContain('<ConsequenceModal')
    expect(modelUsageSettings).toContain('api.modelUsageLogDetail')
    expect(modelUsageSettings).toContain('api.purgeModelUsage')

    expect(backgroundTasksIndicator).toContain('modelUsageRoute')
    expect(organizeStatusPopover).toContain('modelUsageRoute')
    expect(inboxPage).toContain('modelUsageRoute')
    expect(settingsPaneShell).toContain('modelUsageRoute')
  })

  it('KeysSettings 与 460px 编辑抽屉满足双栏纸墨布局、多维筛选与安全红线', () => {
    expect(keysSettings).toContain('read-layout has-rail')
    expect(keysSettings).toContain('key-filter-bar')
    expect(keysSettings).toContain('pruneStaleKeyFilter')
    expect(keysSettings).toContain('清除筛选')
    expect(keysSettings).toContain('v-if="revokedKeys.length"')
    expect(keysSettings).toContain('.key-ledger-main {\n    flex: none;\n    width: 100%;')
    // 轮换先经过 ConsequenceModal 二次确认，再展示不可误关的一次性明文弹窗
    expect(keysSettings).toContain('confirmRotate')
    expect(keysSettings).toContain('轮换密钥')
    const rotatedModal = extractTagBlock(
      keysSettings,
      ':open="rotatedSecret !== null"',
      '</UModal>',
    )
    expect(rotatedModal).toContain(':dismissible="false"')
    expect(rotatedModal).toContain(':close="false"')

    // 460px 右滑抽屉、仅保留一行凭据匹配统计与链接、签发后锁定一次性明文弹窗
    expect(issueKeyModal).toContain('<USlideover')
    expect(issueKeyModal).toContain('max-w-[460px]')
    expect(issueKeyModal).toContain('countMatchingCredentials')
    expect(issueKeyModal).toContain('credentialsQuery.isError.value')
    expect(issueKeyModal).toContain('前往凭据')
    const issuedModal = extractTagBlock(issueKeyModal, ':open="issued !== null"', '</UModal>')
    expect(issuedModal).toContain(':dismissible="false"')
    expect(issuedModal).toContain(':close="false"')
  })

  it('ModelSettings 拆为模型库、功能选用与定时计划三视图，共享 920px 左对齐纸墨外壳、安全确认与吸底 SaveBar', () => {
    // 共享外壳：默认 920px 左对齐画布、容器查询、状态栏、调用与用量入口、吸底 SaveBar 与紧凑视口规则
    expect(settingsPaneShell).toContain("canvasMax: '920px'")
    expect(settingsPaneShell).toContain('k-pane')
    expect(settingsPaneShell).toContain('k-savebar-dock')
    expect(layoutCss).toContain('--canvas-max: 920px')
    expect(settingsPaneShell).toContain('container-name: settings-canvas')
    expect(settingsPaneShell).not.toContain('mx-auto')
    expect(settingsPaneShell).not.toContain('margin-inline: auto')
    expect(settingsPaneShell).toContain('<SaveBar')
    expect(settingsPaneShell).toContain(':disable-discard-when-idle="true"')
    expect(layoutCss).toContain('.k-savebar-dock.is-idle')
    expect(layoutCss).toContain('@media (min-width: 768px) and (max-height: 760px)')
    expect(settingsPaneShell).toContain('@media (min-width: 768px) and (max-height: 760px)')

    // 三视图全部复用共享外壳，不再各自复制 SaveBar 外壳与样式
    expect(modelSettings).toContain('ModelLibrarySettings')
    expect(modelSettings).toContain('ModelRoutingSettings')
    expect(modelSettings).toContain('<SettingsPaneShell')
    expect(modelSettings).toContain(':status-pill="scheduleStatusPill"')
    expect(modelSettings).not.toContain('.savebar-dock')
    expect(modelSettings).toContain('定时计划')
    expect(modelSettings).toContain('formatHoursHuman')
    expect(modelSettings).toContain('formatNextRunHint')
    expect(modelSettings).toContain('api.runDream')
    expect(modelSettings).toContain("settingsRoute('routing')")
    expect(modelSettings).toContain('modelUsageRoute({ dreamRunId: latestRun.id })')
    expect(modelSettings).toContain('@container settings-canvas (max-width: 720px)')
    expect(modelSettings).toContain('w-28 pointer-coarse:w-32')
    expect(modelSettings).toContain(':disabled="!chatEnabled || Boolean(triggeringMode)"')
    expect(modelSettings).toContain('validateDreamSchedules')

    // 模型库视图：1060px 宽画布、单行表头容器查询、可折叠渠道卡片、嵌入清空向量警示、首次配置引导、显隐切换与安全确认
    expect(modelLibrarySettings).toContain('<SettingsPaneShell')
    expect(modelLibrarySettings).toContain('canvas-max="1060px"')
    expect(modelLibrarySettings).not.toContain('.savebar-dock')
    expect(modelLibrarySettings).toContain('UpdateModelsSettingsRequest')
    expect(modelLibrarySettings).toContain('模型库')
    expect(modelLibrarySettings).toContain('<EmptyState')
    expect(modelLibrarySettings).toContain('<ConsequenceModal')
    expect(modelLibrarySettings).toContain('清除已存密钥')
    expect(modelLibrarySettings).toContain(':disabled="!hasMasterKey"')
    expect(modelLibrarySettings).toContain('providerId: provider.id')
    expect(modelLibrarySettings).toContain('测试连接')
    expect(modelLibrarySettings).toContain('@container settings-canvas (min-width: 760px)')
    expect(modelLibrarySettings).toContain('model-table-head')
    expect(modelLibrarySettings).toContain('全部收起')
    expect(modelLibrarySettings).toContain('全部展开')
    expect(modelLibrarySettings).toContain('detectEmbeddingImpactOnProvider')
    expect(modelLibrarySettings).toContain('清空全库现有向量索引')
    expect(modelLibrarySettings).toContain('清空旧向量索引并按新配置后台重算')
    expect(modelLibrarySettings).toContain('shouldGuideToRouting')
    expect(modelLibrarySettings).toContain('toggleRevealApiKey')
    expect(modelLibrarySettings).toContain('<span>使用中</span>')
    expect(modelLibrarySettings).not.toContain('<span>已绑定</span>')
    expect(modelLibrarySettings).not.toContain('功能占用')
    expect(modelLibrarySettings).not.toContain('未占用')
    expect(modelLibrarySettings).toContain('模型 ID')
    expect(modelLibrarySettings).toContain('显示名称')
    expect(modelLibrarySettings).toContain('关联功能')
    expect(modelLibrarySettings).toContain('未使用')
    expect(modelLibrarySettings).toContain('scrollIntoView')

    // 功能选用视图：嵌入→深度整理→快速任务顺序、悬空引用阻断、三态嵌入提示、思考等级联动禁用与槽位探测
    expect(modelRoutingSettings).toContain('<SettingsPaneShell')
    expect(modelRoutingSettings).not.toContain('.savebar-dock')
    expect(modelRoutingSettings).toContain('validateRoutingDraft')
    expect(modelRoutingSettings).toContain('嵌入与向量索引')
    expect(modelRoutingSettings).toContain('快速任务')
    expect(modelRoutingSettings).toContain('深度整理')
    expect(modelRoutingSettings.indexOf("id: 'organize'")).toBeLessThan(
      modelRoutingSettings.indexOf("id: 'fast'"),
    )
    expect(modelRoutingSettings).toContain('classifyEmbeddingBindingChange')
    expect(modelRoutingSettings).toContain('resolveSlotEffortState')
    expect(modelRoutingSettings).toContain(':disabled="slot.effortDisabled"')
    expect(modelRoutingSettings).toContain("label: '跟随深度整理'")
    expect(modelRoutingSettings).toContain('单独指定模型')
    expect(modelRoutingSettings).toContain('所属渠道已停用')
    expect(modelRoutingSettings).toContain('前往模型库添加')
    expect(modelRoutingSettings).toContain('summary-block')
    expect(modelRoutingSettings).toContain('取消补齐')
    expect(modelRoutingSettings).toContain('测试当前配置')
  })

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

  it('账号与登录设备与备份与迁移拆分独立，且满足安全确认、ARIA 语义与无套娃纸墨样式', () => {
    expect(accountDataSettings).not.toContain('DataTransferPanel')
    expect(accountDataSettings).toContain('username-static')
    expect(accountDataSettings).toContain('下线其他设备')
    expect(accountDataSettings).toContain('r.reason.status === 404')
    expect(accountDataSettings).toContain('<ConsequenceModal')
    expect(accountDataSettings).toContain('useLogout')

    expect(dataTransferPanel).not.toContain('transfer-box')
    expect(dataTransferPanel).toContain('备份与迁移')
    expect(dataTransferPanel).toContain('role="radiogroup"')
    expect(dataTransferPanel).toContain('role="radio"')
    expect(dataTransferPanel).toContain(':aria-checked="exportMode === card.value"')
    expect(dataTransferPanel).toContain('exportPassphraseIssue')
    expect(dataTransferPanel).toContain('api.previewImport')
    expect(dataTransferPanel).toContain('api.applyImport')
  })

  it('全局外壳与跳转入口对齐：移动端账号入口、搜索占位提示、凭据新建查询参数与子页直达链接', () => {
    expect(consoleLayout).toContain('placeholder="搜索记忆、凭据或跳转页面…"')
    expect(consoleLayout).toContain("settingsRoute('account')")
    const accountEntries = consoleLayout.match(/账号与登录设备/g) ?? []
    expect(accountEntries.length).toBeGreaterThanOrEqual(2)

    expect(credentialsPage).toContain('route.query.new')
    expect(credentialsPage).toContain("newFlag !== '1'")
    expect(backgroundTasksIndicator).toContain("settingsRoute('routing')")
    expect(organizeStatusPopover).toContain("settingsRoute('schedule')")
    expect(organizeStatusPopover).toContain("settingsRoute('routing')")
    expect(organizeIndexRail).toContain("settingsRoute('routing')")
    expect(organizeIndexRail).toContain('前往功能选用')
    expect(organizeIndexRail).not.toContain('前往模型设置')
    expect(inboxPage).toContain("settingsRoute('routing')")
    expect(inboxPage).toContain('前往功能选用')
    expect(inboxPage).not.toContain('前往模型设置')
  })

  it('设置页与调用用量满足多设备容器查询、卡片降级、粗指针热区与宽屏对齐约束', () => {
    // ModelUsageSettings：复用 SettingsPaneShell 1320px 左对齐画布、容器查询、动态 SVG、紧凑日志卡、移动端单价卡与吸底 SaveBar
    expect(modelUsageSettings).toContain('<SettingsPaneShell')
    expect(modelUsageSettings).toContain('canvas-max="1320px"')
    expect(modelUsageSettings).toContain('container-name="usage-scroll"')
    expect(modelUsageSettings).not.toContain('margin-inline: auto')
    expect(settingsPaneShell).toContain('container-type: inline-size')
    expect(modelUsageSettings).toContain('@container usage-scroll (max-width: 1100px)')
    expect(modelUsageSettings).toContain('@container usage-scroll (max-width: 900px)')
    expect(modelUsageSettings).toContain('ResizeObserver')
    expect(modelUsageSettings).toContain('computeAxisLabelFlags')
    expect(modelUsageSettings).toContain('toggleSelectedBucket')
    expect(modelUsageSettings).toContain('log-card-list')
    expect(modelUsageSettings).toContain('pricing-mobile-list')
    expect(modelUsageSettings).toContain('breakdown-mobile-list')
    expect(modelUsageSettings).toContain("['none', 'previewHoursNone']")
    expect(getWebMessage('settings.usage.previewHoursNone', 'zh-CN')).toBe('不自动关闭')
    expect(getWebMessage('settings.usage.previewHoursNone', 'en')).toBe('No auto-off')
    expect(modelUsageSettings).toContain('<SaveBar')
    expect(modelUsageSettings).toContain('@media (pointer: coarse)')
    expect(modelUsageSettings).toContain('.k-table.is-compact.is-tight tr.detail-row > td')

    // ModelUsageLogDetailPanel：桌面表格 sticky 100cqi 与容器查询单列、左对齐 KV、纵向重试时间线
    expect(modelUsageLogDetailPanel).toContain('position: sticky')
    expect(modelUsageLogDetailPanel).toContain('width: 100cqi')
    expect(modelUsageLogDetailPanel).toContain('@container exp-panel')
    expect(modelUsageLogDetailPanel).toContain('retry-timeline-list')
    expect(modelUsageLogDetailPanel).toContain('justify-content: flex-start')

    // SegmentedChoice：支持防溢出折行与粗指针热区
    expect(segmentedChoice).toContain('flex-wrap: wrap')
    expect(segmentedChoice).toContain('max-width: 100%')
    expect(segmentedChoice).toContain('@media (pointer: coarse)')

    // SettingsPage：挂载自动滚至当前项、1024-1199 窄轨、768 紧凑项、错误计数徽标、公共左轨触控行高、版本省略与 1841px 外翼边线
    expect(settingsPage).toContain('onMounted')
    expect(settingsPage).toContain("inline: 'center'")
    expect(settingsPage).toContain('grid-template-columns: 184px minmax(0, 1fr)')
    expect(settingsPage).toContain('mobile-nav-count')
    expect(settingsPage).toContain('k-frame-1840')
    expect(settingsPage).toContain('k-tree-item')
    expect(layoutCss).toContain('border-inline: 1px solid var(--ui-border-accented)')
    expect(layoutCss).toMatch(
      /@media \(pointer: coarse\)[\s\S]*?\.k-tree-item[\s\S]*?min-height:\s*36px/,
    )
    expect(settingsPage).toContain('text-overflow: ellipsis')

    // 全部设置子页统一接入 SettingsPaneShell 左对齐与控件等高约束
    expect(accountDataSettings).toContain('<SettingsPaneShell')
    expect(accountDataSettings).toContain('overflow-wrap: anywhere')
    expect(accountDataSettings).toContain('word-break: break-all')
    expect(accountDataSettings).not.toContain('margin-inline: auto')
    expect(accountDataSettings).not.toContain('min-height: 34px')
    const profileFormBlock = extractTagBlock(
      accountDataSettings,
      '<form class="profile-inline-form"',
      '</form>',
    )
    expect(profileFormBlock).not.toContain('size="sm"')

    expect(dataTransferPanel).toContain('<SettingsPaneShell')
    expect(dataTransferPanel).not.toContain('margin-inline: auto')
    expect(dataTransferPanel).not.toContain('--canvas-max: 880px')

    const apiKeyRevealBlock = extractTagBlock(
      modelLibrarySettings,
      'v-model="pv.provider.apiKey"',
      '</UFormField>',
    )
    expect(apiKeyRevealBlock).not.toContain('size="sm"')

    expect(settingsPaneShell).toContain('head-usage-link')
    expect(keysSettings).toContain('<SettingsPaneShell')
    expect(keysSettings).toContain('canvas-max="1320px"')
    expect(keysSettings).not.toContain('margin-inline: auto')
    expect(keysSettings).not.toContain('客户端配置示例')
    expect(keysSettings).not.toContain('<USelect')
    expect(keysSettings).toContain('k-filter-pill')
    expect(keysSettings).toContain('head-authorize-btn')
    expect(keysSettings).toContain('.revoked-summary')
    expect(keysSettings).toContain('quick-connect-strip')
  })
})
