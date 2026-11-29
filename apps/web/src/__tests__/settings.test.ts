import type { ModelBindingsConfig, ModelProviderConfig } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import accountDataSettings from '../components/AccountDataSettings.vue?raw'
import backgroundTasksIndicator from '../components/BackgroundTasksIndicator.vue?raw'
import dataTransferPanel from '../components/DataTransferPanel.vue?raw'
import issueKeyModal from '../components/IssueKeyModal.vue?raw'
import keysSettings from '../components/KeysSettings.vue?raw'
import {
  buildProvidersPayload,
  collectLibraryChanges,
  findAffectedSlotsOnDisable,
  findBoundSlotsForModel,
  findBoundSlotsForProvider,
  formatSlotNames,
  generateModelSlugId,
  validateProvidersDraft,
  type ProviderDraft,
} from '../components/ModelLibrarySettings.vue'
import modelLibrarySettings from '../components/ModelLibrarySettings.vue?raw'
import {
  buildModelSelectItems,
  collectRoutingChanges,
  decodeModelRef,
  encodeModelRef,
  resolveModelTarget,
  UNASSIGNED_MODEL_VALUE,
  validateRoutingDraft,
} from '../components/ModelRoutingSettings.vue'
import modelRoutingSettings from '../components/ModelRoutingSettings.vue?raw'
import modelSettings from '../components/ModelSettings.vue?raw'
import modelSettingsShell from '../components/ModelSettingsShell.vue?raw'
import modelUsageLogDetailPanel from '../components/ModelUsageLogDetailPanel.vue?raw'
import modelUsageSettings from '../components/ModelUsageSettings.vue?raw'
import organizeIndexRail from '../components/OrganizeIndexRail.vue?raw'
import segmentedChoice from '../components/SegmentedChoice.vue?raw'
import consoleLayout from '../layouts/ConsoleLayout.vue?raw'
import credentialsPage from '../pages/CredentialsPage.vue?raw'
import inboxPage from '../pages/InboxPage.vue?raw'
import settingsPage from '../pages/SettingsPage.vue?raw'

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
    expect(organizeIndexRail).toContain('modelUsageRoute')
    expect(inboxPage).toContain('modelUsageRoute')
    expect(modelSettingsShell).toContain('modelUsageRoute')
  })

  it('KeysSettings 与 460px 编辑抽屉满足双栏纸墨布局、多维筛选与安全红线', () => {
    expect(keysSettings).toContain('read-layout has-rail')
    expect(keysSettings).toContain('key-filter-bar')
    expect(keysSettings).toContain('pruneStaleKeyFilter')
    expect(keysSettings).toContain('清空筛选')
    expect(keysSettings).toContain('v-if="revokedKeys.length"')
    expect(keysSettings).toContain('.key-ledger-main {\n    flex: none;\n    width: 100%;')
    // 轮换先经过 ConsequenceModal 二次确认，再展示不可误关的一次性明文弹窗
    expect(keysSettings).toContain('confirmRotate')
    expect(keysSettings).toContain('确认轮换')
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
    expect(modelSettingsShell).toContain("canvasMax: '920px'")
    expect(modelSettingsShell).toContain('--canvas-max: 920px')
    expect(modelSettingsShell).toContain('container-name: settings-canvas')
    expect(modelSettingsShell).not.toContain('mx-auto')
    expect(modelSettingsShell).toContain('<SaveBar')
    expect(modelSettingsShell).toContain(':disable-discard-when-idle="true"')
    expect(modelSettingsShell).toContain('.savebar-dock.is-idle')
    expect(modelSettingsShell).toContain('@media (min-width: 768px) and (max-height: 760px)')

    // 三视图全部复用共享外壳，不再各自复制 SaveBar 外壳与样式
    expect(modelSettings).toContain('ModelLibrarySettings')
    expect(modelSettings).toContain('ModelRoutingSettings')
    expect(modelSettings).toContain('<ModelSettingsShell')
    expect(modelSettings).not.toContain('.savebar-dock')
    expect(modelSettings).toContain('定时计划')
    expect(modelSettings).toContain('formatHoursHuman')
    expect(modelSettings).toContain('formatNextRunHint')
    expect(modelSettings).toContain('api.runDream')
    expect(modelSettings).toContain("settingsRoute('routing')")

    // 模型库视图：渠道卡片、清除已存密钥、主密钥门控、EmptyState、ConsequenceModal、行级测试与契约校验
    expect(modelLibrarySettings).toContain('<ModelSettingsShell')
    expect(modelLibrarySettings).not.toContain('.savebar-dock')
    expect(modelLibrarySettings).toContain('UpdateModelsSettingsRequest')
    expect(modelLibrarySettings).toContain('模型库')
    expect(modelLibrarySettings).toContain('<EmptyState')
    expect(modelLibrarySettings).toContain('<ConsequenceModal')
    expect(modelLibrarySettings).toContain('清除已存密钥')
    expect(modelLibrarySettings).toContain(':disabled="!hasMasterKey"')
    expect(modelLibrarySettings).toContain('providerId: provider.id')
    expect(modelLibrarySettings).toContain('测试连接')

    // 功能选用视图：三槽位循环渲染、悬空引用阻断、向量覆盖率与补齐取消、快速任务跟随/单独指定、思考等级与槽位探测
    expect(modelRoutingSettings).toContain('<ModelSettingsShell')
    expect(modelRoutingSettings).not.toContain('.savebar-dock')
    expect(modelRoutingSettings).toContain('validateRoutingDraft')
    expect(modelRoutingSettings).toContain('嵌入与向量索引')
    expect(modelRoutingSettings).toContain('快速任务')
    expect(modelRoutingSettings).toContain('深度整理')
    expect(modelRoutingSettings).toContain('跟随深度整理（默认）')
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
      '不启用',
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
    ).toContain('第 1 个模型：请填写模型名称')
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
    ).toContain('快速任务、深度整理')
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
    expect(consoleLayout).toContain('placeholder="搜索记忆、凭据或跳转页面"')
    expect(consoleLayout).toContain("settingsRoute('account')")
    const accountEntries = consoleLayout.match(/账号与数据/g) ?? []
    expect(accountEntries.length).toBeGreaterThanOrEqual(2)

    expect(credentialsPage).toContain('route.query.new')
    expect(credentialsPage).toContain("newFlag !== '1'")
    expect(backgroundTasksIndicator).toContain("settingsRoute('routing')")
    expect(organizeIndexRail).toContain("settingsRoute('schedule')")
  })

  it('设置页与调用用量满足多设备容器查询、卡片降级、粗指针热区与宽屏对齐约束', () => {
    // ModelUsageSettings：统一 1320px 居中轴、容器查询、动态 SVG、紧凑日志卡、移动端单价卡与吸底 SaveBar
    expect(modelUsageSettings).toContain('--canvas-max: 1320px')
    expect(modelUsageSettings).toContain('container-type: inline-size')
    expect(modelUsageSettings).toContain('@container usage-scroll (max-width: 1020px)')
    expect(modelUsageSettings).toContain('@container usage-scroll (max-width: 900px)')
    expect(modelUsageSettings).toContain('ResizeObserver')
    expect(modelUsageSettings).toContain('computeAxisLabelFlags')
    expect(modelUsageSettings).toContain('toggleSelectedBucket')
    expect(modelUsageSettings).toContain('log-card-list')
    expect(modelUsageSettings).toContain('pricing-mobile-list')
    expect(modelUsageSettings).toContain('breakdown-mobile-list')
    expect(modelUsageSettings).toContain("label: '手动关闭'")
    expect(modelUsageSettings).toContain('<SaveBar')
    expect(modelUsageSettings).toContain('@media (pointer: coarse)')
    expect(modelUsageSettings).toContain('.ledger-table.is-compact.is-tight tr.detail-row > td')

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

    // SettingsPage：挂载自动滚至当前项、1024-1199 窄轨、768 紧凑项、错误计数徽标、触屏行高、版本省略与 1841px 外翼边线
    expect(settingsPage).toContain('onMounted')
    expect(settingsPage).toContain("inline: 'center'")
    expect(settingsPage).toContain('grid-template-columns: 184px minmax(0, 1fr)')
    expect(settingsPage).toContain('mobile-nav-count')
    expect(settingsPage).toContain('border-inline: 1px solid var(--ui-border-accented)')
    expect(settingsPage).toContain('text-overflow: ellipsis')
    expect(settingsPage).toContain('@media (pointer: coarse)')

    // AccountDataSettings / ModelSettingsShell / KeysSettings 响应式与左对齐修复
    expect(accountDataSettings).toContain('overflow-wrap: anywhere')
    expect(accountDataSettings).toContain('word-break: break-all')
    expect(accountDataSettings).not.toContain('margin-inline: auto')
    expect(accountDataSettings).not.toContain('min-height: 34px')
    expect(modelSettingsShell).toContain('.savebar-dock.is-idle')
    expect(modelSettingsShell).toContain('@media (min-width: 768px) and (max-height: 760px)')
    expect(modelSettingsShell).toContain('head-usage-link')
    expect(keysSettings).toContain('grid-template-columns: repeat(4, minmax(0, 1fr))')
    expect(keysSettings).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))')
    expect(keysSettings).toContain('head-authorize-btn')
    expect(keysSettings).toContain('.revoked-summary')
    expect(keysSettings).toContain('quick-connect-strip')
  })
})
