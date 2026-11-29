import { describe, expect, it } from 'vitest'

import modelUsageSettings from '../components/ModelUsageSettings.vue?raw'
import {
  buildPaginationItems,
  computeAxisLabelFlags,
  createFreePricingRule,
  findMatchingPricingPreset,
  formatCompactTokens,
  formatCostMicros,
  formatDurationMs,
  formatEstimatedCostTotals,
  formatPercent,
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

  it('正确匹配静态参考单价与生成本地免费规则', () => {
    const matchedChat = findMatchingPricingPreset('openai/gpt-4o-mini', 'chat_llm')
    expect(matchedChat?.rule.currency).toBe('USD')
    expect(matchedChat?.rule.inputPerMillion).toBe(0.15)

    const matchedEmbed = findMatchingPricingPreset('text-embedding-3-small', 'embedding')
    expect(matchedEmbed?.rule.modelKind).toBe('embedding')
    expect(matchedEmbed?.rule.cachedInputPerMillion).toBeNull()

    expect(findMatchingPricingPreset('gpt-4o-mini', 'embedding')).toBeNull()

    expect(createFreePricingRule('ollama/qwen3', 'chat_llm')).toEqual({
      model: 'ollama/qwen3',
      modelKind: 'chat_llm',
      currency: 'CNY',
      inputPerMillion: 0,
      cachedInputPerMillion: 0,
      outputPerMillion: 0,
    })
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

  it('从模型库多渠道与历史调用收集全部对话与嵌入模型供定价表使用', () => {
    expect(modelUsageSettings).toContain('for (const provider of ms?.providers ?? [])')
    expect(modelUsageSettings).toContain('for (const item of provider.models)')
    expect(modelUsageSettings).toContain('add(item.model, item.kind)')
  })
})
