import type {
  ModelUsageConfigResponse,
  ModelUsageModelStat,
  ModelUsagePurposeStat,
  ModelUsageTimeseriesBucket,
} from '@kioku/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'

import ModelUsageBreakdownCards from '../components/ModelUsageBreakdownCards.vue'
import { setLocalePreference, syncLocaleFromStorage } from '../i18n'
import {
  buildChartYAxisTicks,
  buildPaginationItems,
  buildUsageSubtabQuery,
  collectChartCostCurrencies,
  collectKnownModelNames,
  collectKnownModels,
  collectModelUsageConfigChanges,
  computeAxisLabelFlags,
  computeChartBarLayout,
  computeChartErrorMarkWidth,
  computeChartMaxValue,
  computeChartPadL,
  createModelUsageConfigSnapshot,
  formatBreakdownCost,
  formatCompactTokens,
  formatCostMicros,
  formatDurationMs,
  formatEstimatedCostTotals,
  formatPercent,
  getBucketCostMicros,
  getChartAxisMinGapPx,
  selectDefaultChartCurrency,
  validatePricingDraft,
  type ModelUsageConfigDraft,
} from '../modelUsage'

afterEach(() => {
  syncLocaleFromStorage()
})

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

  it('多币种趋势图按折算量级挑选默认主币种并保留可用币种切换列表', () => {
    expect(selectDefaultChartCurrency(null)).toBe('USD')
    expect(selectDefaultChartCurrency([])).toBe('USD')
    expect(selectDefaultChartCurrency([{ currency: 'CNY', amountMicros: 0 }])).toBe('CNY')
    expect(
      selectDefaultChartCurrency([
        { currency: 'CNY', amountMicros: 20_000 },
        { currency: 'USD', amountMicros: 524_000 },
      ]),
    ).toBe('USD')
    expect(
      selectDefaultChartCurrency([
        { currency: 'USD', amountMicros: 10_000 },
        { currency: 'CNY', amountMicros: 5_000_000 },
      ]),
    ).toBe('CNY')
    expect(
      selectDefaultChartCurrency([
        { currency: 'CNY', amountMicros: 0 },
        { currency: 'USD', amountMicros: 0 },
      ]),
    ).toBe('USD')

    expect(
      collectChartCostCurrencies([
        { currency: 'CNY', amountMicros: 20_000 },
        { currency: 'USD', amountMicros: 524_000 },
        { currency: 'CNY', amountMicros: 10_000 },
      ]),
    ).toEqual(['USD', 'CNY'])
    expect(collectChartCostCurrencies([])).toEqual([])

    expect(
      getBucketCostMicros(
        {
          estimatedCosts: [
            { currency: 'CNY', amountMicros: 12_000, pricedCalls: 1 },
            { currency: 'USD', amountMicros: 340_000, pricedCalls: 2 },
          ],
          costCurrency: 'USD',
          estimatedCostMicros: 340_000,
        },
        'CNY',
      ),
    ).toBe(12_000)
    expect(
      getBucketCostMicros(
        {
          costCurrency: 'USD',
          estimatedCostMicros: 250_000,
        },
        'USD',
      ),
    ).toBe(250_000)
  })

  it('根据纵轴最长刻度标签动态计算 SVG 左侧留白，避免窄屏裁切货币符号', () => {
    expect(computeChartPadL(['0', '500', '1K'], true)).toBe(48)
    expect(computeChartPadL(['0', '500', '1K'], false)).toBe(56)
    expect(computeChartPadL(['¥0.00', '¥0.010', '¥0.020'], true)).toBe(60)
    expect(computeChartPadL(['$0.00', '$0.0017', '$0.0034'], true)).toBe(68)
    expect(computeChartPadL(['$0.00', '< $0.0001', '< $0.0001'], true)).toBe(72)

    const ticks = buildChartYAxisTicks({
      maxVal: 524_000,
      plotH: 140,
      padT: 18,
      metric: 'cost',
      currency: 'USD',
    })
    expect(ticks.map((t) => t.label)).toEqual(['$0.00', '$0.262', '$0.524'])
    expect(
      computeChartPadL(
        ticks.map((t) => t.label),
        true,
      ),
    ).toBe(60)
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

  it('buildUsageSubtabQuery 切离日志子页时清理深链参数并同步 tab，保留区间与模型类别', () => {
    expect(
      buildUsageSubtabQuery(
        { range: '7d', kind: 'chat_llm', dreamRunId: 'run-1', tab: 'logs' },
        'overview',
      ),
    ).toEqual({
      changed: true,
      clearedKeys: ['dreamRunId'],
      query: { range: '7d', kind: 'chat_llm' },
    })

    expect(buildUsageSubtabQuery({ jobId: 'job-1', entryShortId: 'm-123456' }, 'settings')).toEqual(
      {
        changed: true,
        clearedKeys: ['jobId', 'entryShortId'],
        query: { tab: 'settings' },
      },
    )

    expect(buildUsageSubtabQuery({ range: '30d', dreamRunId: 'run-1' }, 'logs')).toEqual({
      changed: true,
      clearedKeys: [],
      query: { range: '30d', dreamRunId: 'run-1', tab: 'logs' },
    })

    expect(buildUsageSubtabQuery({ range: '7d' }, 'overview')).toEqual({
      changed: false,
      clearedKeys: [],
      query: { range: '7d' },
    })
  })

  it('趋势图失败红标随柱宽自适应居中，并在并排临界宽度下保持 7 天刻度不误抽稀', () => {
    expect(computeChartErrorMarkWidth(44)).toBe(8)
    expect(computeChartErrorMarkWidth(8)).toBe(8)
    expect(computeChartErrorMarkWidth(5.8)).toBe(6)
    expect(computeChartErrorMarkWidth(3.02)).toBe(3)
    expect(computeChartErrorMarkWidth(1.2)).toBe(2)
    expect(computeChartErrorMarkWidth(Number.NaN)).toBe(2)

    expect(getChartAxisMinGapPx(true)).toBe(46)
    expect(getChartAxisMinGapPx(false)).toBe(52)

    const makeBuckets = (count: number): ModelUsageTimeseriesBucket[] =>
      Array.from({ length: count }, (_, idx) => ({
        bucketStart: `2026-11-${String((idx % 28) + 1).padStart(2, '0')}T00:00:00.000Z`,
        totalCalls: 10 + idx,
        errorCalls: idx % 2 === 0 ? 1 : 0,
        promptTokens: 1_000,
        completionTokens: 500,
        cachedPromptTokens: 200,
        reasoningTokens: 0,
        totalTokens: 1_500,
        estimatedCostMicros: 50_000,
        costCurrency: 'USD',
        estimatedCosts: [{ currency: 'USD', amountMicros: 50_000, pricedCalls: 10 }],
      }))

    // 1120px 并排临界宽度下（半卡约 554px，绘图宽 428px/360px）7 天刻度全部保留
    const sevenDays = makeBuckets(7)
    const max7 = computeChartMaxValue(sevenDays, 'tokens', 'USD')
    expect(max7).toBe(1_500)
    const split7 = computeChartBarLayout({
      buckets: sevenDays,
      maxVal: max7,
      plotW: 428,
      plotH: 150,
      padL: 56,
      padT: 18,
      metric: 'tokens',
      currency: 'USD',
      compact: false,
    })
    expect(split7.every((bar) => bar.showLabel)).toBe(true)
    expect(split7[0]!.errMarkW).toBe(8)
    expect(split7[0]!.errMarkX).toBeCloseTo(split7[0]!.x + (split7[0]!.barW - 8) / 2, 6)

    const compact7 = computeChartBarLayout({
      buckets: sevenDays,
      maxVal: max7,
      plotW: 360,
      plotH: 138,
      padL: 48,
      padT: 18,
      metric: 'calls',
      currency: 'USD',
      compact: true,
    })
    expect(compact7.every((bar) => bar.showLabel)).toBe(true)

    // 90 天密排柱：红标宽度收窄至柱宽且严格小于槽宽，相邻失败日不粘连，且水平居中在柱顶
    const ninetyDays = makeBuckets(90)
    const split90 = computeChartBarLayout({
      buckets: ninetyDays,
      maxVal: computeChartMaxValue(ninetyDays, 'tokens', 'USD'),
      plotW: 468,
      plotH: 150,
      padL: 56,
      padT: 18,
      metric: 'tokens',
      currency: 'USD',
      compact: false,
    })
    const slot90 = 468 / 90
    const sample = split90[0]!
    expect(sample.errMarkW).toBe(Math.min(8, Math.max(2, Math.round(sample.barW))))
    expect(sample.errMarkW).toBeLessThan(slot90)
    expect(sample.errMarkX).toBeCloseTo(sample.x + (sample.barW - sample.errMarkW) / 2, 6)
    expect(split90[1]!.errMarkX - (sample.errMarkX + sample.errMarkW)).toBeGreaterThan(1)
  })

  it('拆解费用格式化优先展示多币种汇总，缺省时回退到单币种估算', () => {
    expect(
      formatBreakdownCost({
        estimatedCostMicros: 500_000,
        costCurrency: 'USD',
        estimatedCosts: [
          { currency: 'USD', amountMicros: 1_240_000 },
          { currency: 'CNY', amountMicros: 3_500_000 },
        ],
      }),
    ).toBe('$1.24 + ¥3.50')
    expect(
      formatBreakdownCost({
        estimatedCostMicros: 184_000,
        costCurrency: 'USD',
        estimatedCosts: [],
      }),
    ).toBe('$0.184')
    expect(
      formatBreakdownCost({
        estimatedCostMicros: null,
        costCurrency: null,
      }),
    ).toBe('—')
  })
})

const SAMPLE_PURPOSES: ModelUsagePurposeStat[] = [
  {
    purpose: 'extract_episode',
    totalCalls: 128,
    errorCalls: 2,
    promptTokens: 100_000,
    completionTokens: 25_400,
    totalTokens: 125_400,
    avgDurationMs: 1_820,
    estimatedCostMicros: 184_000,
    costCurrency: 'USD',
    estimatedCosts: [{ currency: 'USD', amountMicros: 184_000, pricedCalls: 128 }],
  },
  {
    purpose: 'dream_standard',
    totalCalls: 42,
    errorCalls: 0,
    promptTokens: 60_000,
    completionTokens: 14_600,
    totalTokens: 74_600,
    avgDurationMs: 2_340,
    estimatedCostMicros: 92_000,
    costCurrency: 'USD',
    estimatedCosts: [{ currency: 'USD', amountMicros: 92_000, pricedCalls: 42 }],
  },
]

const SAMPLE_MODELS: ModelUsageModelStat[] = [
  {
    model: 'gpt-4o-mini',
    modelKind: 'chat_llm',
    totalCalls: 120,
    errorCalls: 2,
    promptTokens: 140_000,
    completionTokens: 40_000,
    cachedPromptTokens: 56_000,
    totalTokens: 180_000,
    cacheHitRate: 0.4,
    avgDurationMs: 1_950,
    estimatedCostMicros: 260_000,
    costCurrency: 'USD',
    estimatedCosts: [{ currency: 'USD', amountMicros: 260_000, pricedCalls: 120 }],
  },
  {
    model: 'text-embedding-3-small',
    modelKind: 'embedding',
    totalCalls: 50,
    errorCalls: 0,
    promptTokens: 20_000,
    completionTokens: 0,
    cachedPromptTokens: 0,
    totalTokens: 20_000,
    cacheHitRate: null,
    avgDurationMs: 140,
    estimatedCostMicros: 16_000,
    costCurrency: 'USD',
    estimatedCosts: [{ currency: 'USD', amountMicros: 16_000, pricedCalls: 50 }],
  },
]

async function renderBreakdown(
  props: InstanceType<typeof ModelUsageBreakdownCards>['$props'],
): Promise<string> {
  const app = createSSRApp({
    render: () => h(ModelUsageBreakdownCards, props),
  })
  return renderToString(app)
}

describe('ModelUsageBreakdownCards 单卡切换与截断渲染', () => {
  it('合并为单张卡片，默认渲染按用途紧凑表与带数量的分段切换，且不含双卡布局', async () => {
    const html = await renderBreakdown({
      byPurpose: SAMPLE_PURPOSES,
      byModel: SAMPLE_MODELS,
      totalTokens: 200_000,
    })

    expect(html).not.toContain('two-col')
    expect(html.match(/class="k-card-head"/g)).toHaveLength(1)
    expect(html).toContain('消耗拆解')
    expect(html).toContain('按用途 2')
    expect(html).toContain('按模型 2')
    expect(html).toContain('class="k-table is-compact is-tight"')
    expect(html).toContain('cell-ellipsis is-purpose-sm')
    expect(html).toContain('breakdown-cell-btn')
    expect(html).toContain('（失败 2 次）')
    expect(html).toContain('63%')
    expect(html).not.toContain('gpt-4o-mini')
    expect(html).not.toContain('text-embedding-3-small')
  })

  it('切换到按模型视图后展示 7 列模型表与移动端列表，并隐藏按用途行', async () => {
    const html = await renderBreakdown({
      byPurpose: SAMPLE_PURPOSES,
      byModel: SAMPLE_MODELS,
      totalTokens: 200_000,
      dimension: 'model',
    })

    expect(html.match(/class="k-card-head"/g)).toHaveLength(1)
    expect(html).toContain('cell-ellipsis is-model-sm')
    expect(html).toContain('gpt-4o-mini')
    expect(html).toContain('text-embedding-3-small')
    expect(html).toContain('40%')
    expect(html).toContain('缓存率')
    expect(html).not.toContain('cell-ellipsis is-purpose-sm')
  })

  it('英文界面渲染长用途名截断提示与英文分段标签，空态与加载态不拼接 0 数量', async () => {
    setLocalePreference('en')
    const enHtml = await renderBreakdown({
      byPurpose: SAMPLE_PURPOSES,
      byModel: SAMPLE_MODELS,
      totalTokens: 200_000,
    })
    expect(enHtml).toContain('Breakdown')
    expect(enHtml).toContain('By purpose 2')
    expect(enHtml).toContain('By model 2')
    expect(enHtml).toContain('title="Session summary extraction"')
    expect(enHtml).toContain(' (2 failed)')

    const emptyHtml = await renderBreakdown({
      byPurpose: [],
      byModel: [],
      totalTokens: 0,
    })
    expect(emptyHtml).toContain('>By purpose<')
    expect(emptyHtml).toContain('>By model<')
    expect(emptyHtml).toContain('No purpose breakdown data')

    const emptyModelHtml = await renderBreakdown({
      byPurpose: [],
      byModel: [],
      totalTokens: 0,
      dimension: 'model',
    })
    expect(emptyModelHtml).toContain('No model breakdown data')
  })
})
