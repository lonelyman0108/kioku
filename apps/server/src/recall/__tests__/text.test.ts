import { describe, expect, it } from 'vitest'

import { clipChars, clipHeadTail } from '../text'

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++
      } else {
        return true
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

describe('recall/text 码点截断工具', () => {
  it('clipHeadTail 未超限时原样返回，超限时保留开头与结尾并控制总码点数不超过上限', () => {
    expect(clipHeadTail('简短回复结论。', 600)).toBe('简短回复结论。')
    const exact = '字'.repeat(600)
    expect(clipHeadTail(exact, 600)).toBe(exact)

    const headIntro = `开头过渡：${'前'.repeat(115)}`
    const middleNoise = `中间过程日志：${'中'.repeat(1_000)}`
    const tailConclusion = `最终根因与修复命令：${'尾'.repeat(469)}`
    const full = `${headIntro}${middleNoise}${tailConclusion}`
    const clipped = clipHeadTail(full, 600)

    expect([...clipped]).toHaveLength(600)
    expect(clipped.startsWith(headIntro)).toBe(true)
    expect(clipped.endsWith(tailConclusion)).toBe(true)
    expect(clipped).toContain('…')
    expect(clipped).not.toContain('中间过程日志')
  })

  it('clipHeadTail 按 Unicode 码点安全截断，绝不拆开 emoji 与增补汉字代理对', () => {
    const emojis = '🚀🎉🔥🌟🎯🧪📦🔒'
    const clippedEmoji = clipHeadTail(emojis, 6, 0.2)
    expect([...clippedEmoji]).toHaveLength(6)
    expect(clippedEmoji).toBe('🚀…🎯🧪📦🔒')
    expect(hasLoneSurrogate(clippedEmoji)).toBe(false)

    const astralText = `${'𠮷'.repeat(200)}中间过程${'🚀'.repeat(600)}`
    const clippedAstral = clipHeadTail(astralText, 600)
    expect([...clippedAstral]).toHaveLength(600)
    expect(hasLoneSurrogate(clippedAstral)).toBe(false)
    expect(clippedAstral.startsWith('𠮷'.repeat(120))).toBe(true)
    expect(clippedAstral.endsWith('🚀'.repeat(479))).toBe(true)

    // 对照 clipChars 同样不破坏代理对
    expect(hasLoneSurrogate(clipChars('🚀🎉🔥', 2, '…'))).toBe(false)
  })

  it('clipHeadTail 正确处理自定义 headRatio 与边界 maxChars', () => {
    expect(clipHeadTail('abcdefghij', 0)).toBe('')
    expect(clipHeadTail('abcdefghij', -5)).toBe('')
    expect(clipHeadTail('abcdefghij', Number.NaN)).toBe('')
    expect(clipHeadTail('abcdefghij', Number.POSITIVE_INFINITY)).toBe('abcdefghij')
    expect(clipHeadTail('abcdefghij', 1)).toBe('…')
    expect(clipHeadTail('abcdefghij', 2, 0.2)).toBe('…j')
    expect(clipHeadTail('abcdefghij', 2, 0.8)).toBe('a…')
    expect(clipHeadTail('abcdefghij', 3, 0.2)).toBe('a…j')
    expect(clipHeadTail('abcdefghij', 5, 0)).toBe('…ghij')
    expect(clipHeadTail('abcdefghij', 5, 1)).toBe('abcd…')
    expect(clipHeadTail('abcdefghij', 5, -0.5)).toBe('…ghij')
    expect(clipHeadTail('abcdefghij', 5, 2)).toBe('abcd…')
    expect(clipHeadTail('abcdefghij', 5, Number.NaN)).toBe('a…hij')
    expect(clipHeadTail('abcdefghij', 5, 0.5)).toBe('ab…ij')
  })
})
