import { readFileSync } from 'node:fs'

import type { ModelUsageConfigResponse } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import modelUsageLogDetailPanelRaw from '../components/ModelUsageLogDetailPanel.vue?raw'
import modelUsageSettingsRaw from '../components/ModelUsageSettings.vue?raw'
import { resolveRawI18n } from './i18nTestUtils'

const modelUsageLogDetailPanel = resolveRawI18n(modelUsageLogDetailPanelRaw)
const modelUsageSettings = resolveRawI18n(modelUsageSettingsRaw)
import settingsPaneShell from '../components/SettingsPaneShell.vue?raw'

const primitivesCss = readFileSync(new URL('../assets/css/primitives.css', import.meta.url), 'utf8')
import {
  buildPaginationItems,
  collectKnownModelNames,
  collectKnownModels,
  collectModelUsageConfigChanges,
  computeAxisLabelFlags,
  createModelUsageConfigSnapshot,
  formatCompactTokens,
  formatCostMicros,
  formatDurationMs,
  formatEstimatedCostTotals,
  formatPercent,
  validatePricingDraft,
  type ModelUsageConfigDraft,
} from '../modelUsage'

describe('模型调用用量格式化与分页辅助函数', () => {
  it('正确格式化 token、耗时、百分比与分币种微元费用', () => {
    expect(formatCompactTokens(null)).toBe('—')
    expect(formatCompactTokens(842)).toBe('842')
    expect(formatCompactTokens(1_500)).toBe('1.5K')
    expect(formatCompactTokens(125_000)).toBe('125K')
    expect(formatCompactTokens(2_460_000)).toBe('2.46M')

    expect(formatDurationMs(null)).toBe('—')
    expect(formatDurationMs(162)).toBe('162ms')
    expect(formatDurationMs(4_820)).toBe('4.82s')
    expect(formatDurationMs(18_240)).toBe('18.2s')
    expect(formatDurationMs(125_000)).toBe('2m 5s')

    expect(formatPercent(null)).toBe('—')
    expect(formatPercent(0.984)).toBe('98.4%')
    expect(formatPercent(1)).toBe('100%')

    expect(formatCostMicros(null, 'USD')).toBe('—')
    expect(formatCostMicros(0, 'CNY')).toBe('¥0.00')
    expect(formatCostMicros(10, 'USD')).toBe('< $0.0001')
    expect(formatCostMicros(3_400, 'USD')).toBe('$0.0034')
    expect(formatCostMicros(184_000, 'USD')).toBe('$0.184')
    expect(formatCostMicros(1_840_000, 'USD')).toBe('$1.84')
    expect(
      formatEstimatedCostTotals([
        { currency: 'CNY', amountMicros: 3_500_000 },
        { currency: 'USD', amountMicros: 1_240_000 },
      ]),
    ).toBe('$1.24 + ¥3.50')
  })

  it('生成简洁页码列表与省略号', () => {
    expect(buildPaginationItems(1, 1)).toEqual([1])
    expect(buildPaginationItems(3, 5)).toEqual([1, 2, 3, 4, 5])
    expect(buildPaginationItems(1, 12)).toEqual([1, 2, 3, 4, 'ellipsis', 12])
    expect(buildPaginationItems(6, 12)).toEqual([1, 'ellipsis', 5, 6, 7, 'ellipsis', 12])
    expect(buildPaginationItems(11, 12)).toEqual([1, 'ellipsis', 9, 10, 11, 12])
  })

  it('按容器实际绘图宽动态抽稀横轴标签且避免首尾碰撞', () => {
    expect(computeAxisLabelFlags(0, 300)).toEqual([])
    expect(computeAxisLabelFlags(1, 300)).toEqual([true])

    const narrow24 = computeAxisLabelFlags(24, 240, 52)
    expect(narrow24[0]).toBe(true)
    expect(narrow24[23]).toBe(true)
    const narrowShown = narrow24.flatMap((v, idx) => (v ? [idx] : []))
    expect(narrowShown.length).toBeLessThanOrEqual(6)
    for (let i = 1; i < narrowShown.length; i += 1) {
      const gapPx = (narrowShown[i]! - narrowShown[i - 1]!) * (240 / 24)
      expect(gapPx).toBeGreaterThanOrEqual(52 * 0.85)
    }

    const wide7 = computeAxisLabelFlags(7, 1200, 58)
    expect(wide7).toEqual([true, true, true, true, true, true, true])
  })

  it('合并模型库多渠道与当前统计模型并去重供单价表自动补全', () => {
    const modelsSettings = {
      providers: [
        {
          models: [
            { model: ' gpt-4o-mini ', kind: 'chat_llm' as const },
            { model: 'text-embedding-3-small', kind: 'embedding' as const },
            { model: 'qwen3', kind: 'chat_llm' as const },
          ],
        },
        {
          models: [
            { model: 'GPT-4O-MINI', kind: 'chat_llm' as const },
            { model: 'qwen3', kind: 'embedding' as const },
            { model: '   ', kind: 'chat_llm' as const },
          ],
        },
      ],
    }
    const usageByModel = [
      { model: 'deepseek-chat', modelKind: 'chat_llm' as const },
      { model: 'claude-sonnet-4-6', modelKind: 'chat_llm' as const },
      { model: 'TEXT-EMBEDDING-3-SMALL', modelKind: 'embedding' as const },
    ]

    expect(collectKnownModels(modelsSettings, usageByModel)).toEqual([
      { model: 'gpt-4o-mini', modelKind: 'chat_llm' },
      { model: 'text-embedding-3-small', modelKind: 'embedding' },
      { model: 'qwen3', modelKind: 'chat_llm' },
      { model: 'qwen3', modelKind: 'embedding' },
      { model: 'deepseek-chat', modelKind: 'chat_llm' },
      { model: 'claude-sonnet-4-6', modelKind: 'chat_llm' },
    ])

    expect(collectKnownModelNames(modelsSettings, usageByModel)).toEqual([
      'gpt-4o-mini',
      'text-embedding-3-small',
      'qwen3',
      'deepseek-chat',
      'claude-sonnet-4-6',
    ])

    expect(collectKnownModelNames(null, null)).toEqual([])
    expect(modelUsageSettings).toContain('collectKnownModelNames')
    expect(modelUsageSettings).toContain('<datalist :id="pricingModelDatalistId">')
    expect(modelUsageSettings.match(/:list="pricingModelDatalistId"/g)).toHaveLength(2)
  })

  it('单价与保留设置快照 diff 精确计算改动并在改回原值后归零', () => {
    const serverCfg: ModelUsageConfigResponse = {
      retentionDays: 30,
      capturePreview: false,
      previewExpiresAt: null,
      pricing: [
        {
          model: 'gpt-4o-mini',
          modelKind: 'chat_llm',
          currency: 'USD',
          inputPerMillion: 0.15,
          cachedInputPerMillion: 0.075,
          outputPerMillion: 0.6,
        },
        {
          model: 'text-embedding-3-small',
          modelKind: 'embedding',
          currency: 'USD',
          inputPerMillion: 0.02,
          cachedInputPerMillion: null,
          outputPerMillion: 0,
        },
      ],
    }

    const snapshot = createModelUsageConfigSnapshot(serverCfg)
    const makeBaseDraft = (): ModelUsageConfigDraft => ({
      retentionDays: 30,
      capturePreview: false,
      previewHours: 24,
      pricing: [
        {
          model: 'gpt-4o-mini',
          modelKind: 'chat_llm',
          currency: 'USD',
          inputPerMillion: '0.15',
          cachedInputPerMillion: '0.075',
          outputPerMillion: '0.6',
        },
        {
          model: 'text-embedding-3-small',
          modelKind: 'embedding',
          currency: 'USD',
          inputPerMillion: '0.02',
          cachedInputPerMillion: '',
          outputPerMillion: '0',
        },
      ],
    })

    // 未改动时脏态为零
    expect(collectModelUsageConfigChanges(makeBaseDraft(), snapshot)).toEqual([])

    // 保留天数改动与改回原值归零
    const retentionDraft = makeBaseDraft()
    retentionDraft.retentionDays = 90
    expect(collectModelUsageConfigChanges(retentionDraft, snapshot)).toEqual([
      { label: '调用明细保留期', before: '30 天', after: '90 天' },
    ])
    retentionDraft.retentionDays = 30
    expect(collectModelUsageConfigChanges(retentionDraft, snapshot)).toEqual([])

    // 排障内容预览开关与自动关闭时长改回原值归零
    const previewDraft = makeBaseDraft()
    previewDraft.capturePreview = true
    previewDraft.previewHours = null
    expect(collectModelUsageConfigChanges(previewDraft, snapshot)).toEqual([
      { label: '排障内容预览', before: '已关闭', after: '已开启（不自动关闭）' },
    ])
    previewDraft.capturePreview = false
    expect(collectModelUsageConfigChanges(previewDraft, snapshot)).toEqual([])

    // 已开启不自动关闭的快照：改时长后改回不自动关闭归零
    const openSnap = createModelUsageConfigSnapshot({
      ...serverCfg,
      capturePreview: true,
      previewExpiresAt: null,
    })
    const openDraft: ModelUsageConfigDraft = {
      ...makeBaseDraft(),
      capturePreview: true,
      previewHours: 72,
    }
    expect(collectModelUsageConfigChanges(openDraft, openSnap)).toEqual([
      { label: '排障预览自动关闭时长', before: '不自动关闭', after: '72 小时' },
    ])
    openDraft.previewHours = null
    expect(collectModelUsageConfigChanges(openDraft, openSnap)).toEqual([])

    // 单价修改、数字类型回写与改回原值归零
    const editDraft = makeBaseDraft()
    editDraft.pricing[0]!.inputPerMillion = 0.25
    const editChanges = collectModelUsageConfigChanges(editDraft, snapshot)
    expect(editChanges).toHaveLength(1)
    expect(editChanges[0]).toEqual({
      label: '单价 · gpt-4o-mini',
      before: '对话 · USD 输入 0.15 / 缓存 0.075 / 输出 0.6',
      after: '对话 · USD 输入 0.25 / 缓存 0.075 / 输出 0.6',
    })
    editDraft.pricing[0]!.inputPerMillion = 0.15
    expect(collectModelUsageConfigChanges(editDraft, snapshot)).toEqual([])

    // 缓存单价留空（同输入）与明确 0 的区分
    const cacheDraft = makeBaseDraft()
    cacheDraft.pricing[0]!.cachedInputPerMillion = ''
    expect(collectModelUsageConfigChanges(cacheDraft, snapshot)[0]?.after).toContain('缓存 同输入')
    cacheDraft.pricing[0]!.cachedInputPerMillion = '0.075'
    expect(collectModelUsageConfigChanges(cacheDraft, snapshot)).toEqual([])

    // 删除首条规则不影响后续未改动的规则，再补回相同规则归零
    const removeDraft = makeBaseDraft()
    removeDraft.pricing = [removeDraft.pricing[1]!]
    expect(collectModelUsageConfigChanges(removeDraft, snapshot)).toEqual([
      {
        label: '移除单价 · gpt-4o-mini',
        before: '对话 · USD 输入 0.15 / 缓存 0.075 / 输出 0.6',
        after: '已移除',
      },
    ])
    removeDraft.pricing = [
      removeDraft.pricing[0]!,
      {
        model: 'gpt-4o-mini',
        modelKind: 'chat_llm',
        currency: 'USD',
        inputPerMillion: '0.15',
        cachedInputPerMillion: '0.075',
        outputPerMillion: '0.6',
      },
    ]
    expect(collectModelUsageConfigChanges(removeDraft, snapshot)).toEqual([])

    // 新增规则（含空行与有效行）及移除新增行归零
    const addDraft = makeBaseDraft()
    addDraft.pricing = [
      ...addDraft.pricing,
      {
        model: 'deepseek-chat',
        modelKind: 'chat_llm',
        currency: 'CNY',
        inputPerMillion: '2',
        cachedInputPerMillion: '0.2',
        outputPerMillion: '3',
      },
      {
        model: '',
        modelKind: 'chat_llm',
        currency: 'USD',
        inputPerMillion: '0',
        cachedInputPerMillion: '0',
        outputPerMillion: '0',
      },
    ]
    const addChanges = collectModelUsageConfigChanges(addDraft, snapshot)
    expect(addChanges).toEqual([
      {
        label: '添加单价 · deepseek-chat',
        before: '—',
        after: '对话 · CNY 输入 2 / 缓存 0.2 / 输出 3',
      },
      {
        label: '添加单价（第 4 行）',
        before: '—',
        after: '未填写模型名称（对话 · USD 输入 0 / 缓存 0 / 输出 0）',
      },
    ])
    addDraft.pricing = addDraft.pricing.slice(0, 2)
    expect(collectModelUsageConfigChanges(addDraft, snapshot)).toEqual([])

    // 同名对话/嵌入规则与大小写变更均生成唯一可读标签
    const sameNameSnap = createModelUsageConfigSnapshot({
      ...serverCfg,
      pricing: [
        {
          model: 'qwen3',
          modelKind: 'chat_llm',
          currency: 'CNY',
          inputPerMillion: 1,
          cachedInputPerMillion: 0.2,
          outputPerMillion: 2,
        },
        {
          model: 'qwen3',
          modelKind: 'embedding',
          currency: 'CNY',
          inputPerMillion: 0.1,
          cachedInputPerMillion: null,
          outputPerMillion: 0,
        },
      ],
    })
    const sameNameDiff = collectModelUsageConfigChanges(
      {
        retentionDays: 30,
        capturePreview: false,
        previewHours: 24,
        pricing: [
          {
            model: 'Qwen3',
            modelKind: 'chat_llm',
            currency: 'CNY',
            inputPerMillion: '1',
            cachedInputPerMillion: '0.2',
            outputPerMillion: '2',
          },
          {
            model: 'qwen3',
            modelKind: 'embedding',
            currency: 'CNY',
            inputPerMillion: '0.2',
            cachedInputPerMillion: '',
            outputPerMillion: '0',
          },
        ],
      },
      sameNameSnap,
    )
    expect(sameNameDiff.map((item) => item.label)).toEqual([
      '单价 · qwen3（对话）',
      '单价 · qwen3（嵌入）',
    ])
    expect(sameNameDiff[0]?.before).toContain('qwen3 · ')
    expect(sameNameDiff[0]?.after).toContain('Qwen3 · ')
  })

  it('校验单价表草稿并兼容数字类型输入', () => {
    const valid = validatePricingDraft([
      {
        model: ' gpt-4o-mini ',
        modelKind: 'chat_llm',
        currency: 'USD',
        inputPerMillion: 0.15,
        cachedInputPerMillion: '',
        outputPerMillion: 0.6,
      },
      {
        model: 'text-embedding-3-small',
        modelKind: 'embedding',
        currency: 'USD',
        inputPerMillion: '0.02',
        cachedInputPerMillion: '99',
        outputPerMillion: '99',
      },
    ])
    expect(valid.error).toBeNull()
    expect(valid.rules).toEqual([
      {
        model: 'gpt-4o-mini',
        modelKind: 'chat_llm',
        currency: 'USD',
        inputPerMillion: 0.15,
        cachedInputPerMillion: null,
        outputPerMillion: 0.6,
      },
      {
        model: 'text-embedding-3-small',
        modelKind: 'embedding',
        currency: 'USD',
        inputPerMillion: 0.02,
        cachedInputPerMillion: null,
        outputPerMillion: 0,
      },
    ])

    expect(
      validatePricingDraft([
        {
          model: '   ',
          modelKind: 'chat_llm',
          currency: 'USD',
          inputPerMillion: '0',
          cachedInputPerMillion: '0',
          outputPerMillion: '0',
        },
      ]).error,
    ).toContain('空的模型名称')

    expect(
      validatePricingDraft([
        {
          model: 'gpt-4o-mini',
          modelKind: 'chat_llm',
          currency: 'USD',
          inputPerMillion: '0.15',
          cachedInputPerMillion: '0',
          outputPerMillion: '0.6',
        },
        {
          model: 'GPT-4O-MINI',
          modelKind: 'chat_llm',
          currency: 'USD',
          inputPerMillion: '0.2',
          cachedInputPerMillion: '0',
          outputPerMillion: '0.6',
        },
      ]).error,
    ).toContain('重复模型')

    expect(
      validatePricingDraft([
        {
          model: 'gpt-4o-mini',
          modelKind: 'chat_llm',
          currency: 'USD',
          inputPerMillion: '-1',
          cachedInputPerMillion: '0',
          outputPerMillion: '0.6',
        },
      ]).error,
    ).toContain('0 至 100,000')
  })

  it('调用与用量界面满足单主保存条、无嵌套交互、键盘无障碍与触控热区约束', () => {
    // 统一走吸底 SaveBar，移除卡片内重复主按钮与粘滞脏态
    expect(modelUsageSettings).not.toContain('markConfigDirty')
    expect(modelUsageSettings).toContain(':disable-discard-when-idle="true"')
    expect(modelUsageSettings).toContain(':changes="configChanges"')
    expect(modelUsageSettings).toContain('subtab-unsaved')
    const saveFootStart = modelUsageSettings.indexOf('<div class="cfg-save-foot">')
    const saveFootEnd = modelUsageSettings.indexOf('</div>', saveFootStart)
    expect(modelUsageSettings.slice(saveFootStart, saveFootEnd)).not.toContain('<UButton')

    // 单价表桌面与移动端删除按钮均采用砖红破坏色
    const deleteBtns = modelUsageSettings.match(
      /color="error"[\s\S]*?@click="removePricingRow\(idx\)"/g,
    )
    expect(deleteBtns).toHaveLength(2)

    // 桌面行与移动卡片防 Enter/Space 劫持，且移动端短 ID 链接移出 role="button"
    expect(modelUsageSettings).toContain('@keydown.enter.self.prevent="toggleRowExpand(item)"')
    expect(modelUsageSettings).toContain('@keydown.space.self.prevent="toggleRowExpand(item)"')
    expect(modelUsageSettings).toContain('log-card-toggle')
    expect(modelUsageSettings).toContain('log-card-refs-bar')

    // 断点、字号、Tab 键盘漫游、拆解行语义、Nuxt UI 表单迁移与可点击标签/KPI 36px 触控热区
    expect(modelUsageSettings).toContain('<SettingsPaneShell')
    expect(settingsPaneShell).toContain('font-size: 22px;')
    expect(modelUsageSettings).toContain('@container usage-scroll (max-width: 1100px)')
    expect(modelUsageSettings).not.toContain('max-width: 639.98px')
    expect(modelUsageSettings).not.toContain('<input')
    expect(modelUsageSettings).not.toContain('<select')
    expect(modelUsageSettings).not.toContain('type="number"')
    expect(modelUsageSettings.match(/inputmode="decimal"/g)).toHaveLength(6)
    expect(modelUsageSettings).toContain('<USelect')
    expect(modelUsageSettings).toContain(':aria-controls="subpanelId(')
    expect(modelUsageSettings).toContain('role="tabpanel"')
    expect(modelUsageSettings).toContain('onSubtabKeydown')
    expect(modelUsageSettings).toContain('@keydown.space.prevent="jumpToPurposeLogs(row.purpose)"')
    expect(modelUsageSettings).toContain('@keydown.space.prevent="jumpToModelLogs(row.model)"')
    expect(modelUsageSettings).toContain('k-tag is-info is-clickable')
    expect(primitivesCss).toMatch(
      /@media \(pointer: coarse\)[\s\S]*?\.k-tag\.is-clickable\s*\{[\s\S]*?min-height:\s*36px/,
    )
    expect(modelUsageSettings).toMatch(
      /@media \(pointer: coarse\)[\s\S]*?\.inline-err-link,\s*\.kpi-action-link\s*\{[\s\S]*?min-height:\s*36px/,
    )

    // 移除内置参考价与本地免费按钮，保存后刷新用量查询与详情缓存
    expect(modelUsageSettings).not.toContain('填入参考价')
    expect(modelUsageSettings).not.toContain('设为本地免费')
    expect(modelUsageSettings).not.toContain('fillReferencePresets')
    expect(modelUsageSettings).not.toContain('setAllLocalFree')
    expect(modelUsageSettings).not.toContain('点击任意行')
    expect(modelUsageSettings).not.toContain('.card-head-hint')
    expect(modelUsageSettings).toContain(
      '<USwitch v-model="capturePreviewDraft" aria-label="排障内容预览"',
    )
    expect(modelUsageSettings).toContain('<div class="chart-meta-bar">')
    expect(modelUsageSettings).toContain('<div class="chart-legend">')
    expect(modelUsageSettings).toContain("cachedInputPerMillion: ''")
    expect(modelUsageSettings).toContain(
      "queryClient.invalidateQueries({ queryKey: ['model-usage-overview'] })",
    )
    expect(modelUsageSettings).toContain(
      "queryClient.invalidateQueries({ queryKey: ['model-usage-timeseries'] })",
    )
    expect(modelUsageSettings).toContain(
      "queryClient.invalidateQueries({ queryKey: ['model-usage-logs'] })",
    )

    // 详情面板仅对短 ID 使用等宽字体，并复用公共可点击状态标签 36px 触控热区
    expect(modelUsageLogDetailPanel).not.toContain('kv-action-btn font-mono')
    expect(modelUsageLogDetailPanel).toMatch(
      />筛选\s+<span class="font-mono">\{\{ item\.dreamRunId \}\}<\/span>/,
    )
    expect(modelUsageLogDetailPanel).toMatch(
      />筛选\s+<span class="font-mono">\{\{ item\.jobId \}\}<\/span>/,
    )
    expect(modelUsageLogDetailPanel).toContain('k-tag is-info is-clickable')
  })
})
