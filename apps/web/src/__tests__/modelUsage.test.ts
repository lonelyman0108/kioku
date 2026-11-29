import { describe, expect, it } from 'vitest'

import {
  buildPaginationItems,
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
})
