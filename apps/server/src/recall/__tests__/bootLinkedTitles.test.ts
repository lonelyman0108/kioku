import { describe, expect, it } from 'vitest'

import {
  BOOT_LINKED_TITLES_MAX_CHARS,
  BOOT_LINKED_TITLES_MAX_ITEMS,
  collectBootExternalLinkIds,
  formatBootLinkedTitlesBlock,
} from '../boot'

describe('boot 外部裸链标题索引纯逻辑校验', () => {
  it('collectBootExternalLinkIds 跳过代码块与行内代码、剔除已展开与目录项并按提及顺序去重', () => {
    const ids = collectBootExternalLinkIds(
      [
        {
          shortId: 'm-222222',
          content: [
            '自链 [[m-222222]]、同批展开 [[m-333333]] 与目录项 [[m-444444]] 均不计入。',
            '行内代码 `[[m-555555]]` 不计入。',
            '```markdown',
            '代码块里的 [[m-666666]] 不计入。',
            '```',
            '有效外链 [[m-777777]]、重复 [[m-777777|语境]]、顺序其次 [[m-888888]]。',
          ].join('\n'),
        },
        {
          shortId: 'm-333333',
          content: '补充引用 [[m-999999]] 与重复 [[m-888888]]。',
        },
      ],
      ['m-444444'],
    )
    expect(ids).toEqual(['m-777777', 'm-888888', 'm-999999'])
  })

  it('无外部引用时返回空数组，格式化输出 0 字符', () => {
    const ids = collectBootExternalLinkIds(
      [{ shortId: 'm-222222', content: '纯文本与自链 [[m-222222]] 以及 `[[m-777777]]`' }],
      [],
    )
    expect(ids).toEqual([])
    expect(formatBootLinkedTitlesBlock(undefined)).toBe('')
    expect(formatBootLinkedTitlesBlock({})).toBe('')
  })

  it('formatBootLinkedTitlesBlock 严格遵守 <= 12 条与 <= 500 字硬顶并支持三语', () => {
    const manyLong: Record<string, string> = {}
    for (let i = 0; i < 20; i++) {
      const code = String.fromCharCode(97 + (i % 8))
      const suffix = String.fromCharCode(97 + Math.floor(i / 8))
      manyLong[`m-2345${code}${suffix}`] =
        `超长外部关联记忆标题示例编号${i}用于验证五百字与十二条双重硬顶控制机制`
    }

    const manyLongEn: Record<string, string> = {}
    for (let i = 0; i < 20; i++) {
      const code = String.fromCharCode(97 + (i % 8))
      const suffix = String.fromCharCode(97 + Math.floor(i / 8))
      manyLongEn[`m-2345${code}${suffix}`] =
        `Long external linked memory reference title number ${i} verifying hard cap`
    }

    for (const locale of ['zh-CN', 'zh-TW', 'en'] as const) {
      const block = formatBootLinkedTitlesBlock(locale === 'en' ? manyLongEn : manyLong, { locale })
      expect(block.length).toBeGreaterThan(0)
      expect(block.length).toBeLessThanOrEqual(BOOT_LINKED_TITLES_MAX_CHARS)
      const itemLines = block.split('\n').filter((line) => line.startsWith('- '))
      expect(itemLines.length).toBeGreaterThan(0)
      expect(itemLines.length).toBeLessThanOrEqual(BOOT_LINKED_TITLES_MAX_ITEMS)
      if (locale === 'en') {
        expect(block).not.toMatch(/[\u4e00-\u9fff]/)
      }
    }

    // 15 条短标题受 12 条上限约束
    const manyShort: Record<string, string> = {}
    for (let i = 0; i < 15; i++) {
      const code = String.fromCharCode(97 + (i % 8))
      const suffix = String.fromCharCode(97 + Math.floor(i / 8))
      manyShort[`m-3456${code}${suffix}`] = `Topic ${i}`
    }
    const shortBlock = formatBootLinkedTitlesBlock(manyShort, { locale: 'en' })
    expect(shortBlock.length).toBeLessThanOrEqual(BOOT_LINKED_TITLES_MAX_CHARS)
    const shortItems = shortBlock.split('\n').filter((line) => line.startsWith('- '))
    expect(shortItems).toHaveLength(BOOT_LINKED_TITLES_MAX_ITEMS)
  })
})
