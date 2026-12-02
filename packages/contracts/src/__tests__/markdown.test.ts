import { describe, expect, it } from 'vitest'

import {
  createMarkdownFenceTracker,
  forEachPlainMarkdownSegment,
  mapMarkdownOutsideCode,
} from '../markdown'

describe('markdown 围栏与行内代码跳过工具', () => {
  it('createMarkdownFenceTracker 按 CommonMark 规则识别围栏开关与嵌套长度', () => {
    const tracker = createMarkdownFenceTracker()
    const lines = [
      '# Title',
      '````markdown',
      '```ts',
      'const x = 1',
      '```',
      '````',
      'outside',
      '~~~',
      'tilde body',
      '~~~   ',
      'after tilde',
      '```inline`not-a-fence',
    ]
    const states = lines.map((l) => tracker.step(l))
    expect(states).toEqual([
      false,
      true,
      true,
      true,
      true,
      true,
      false,
      true,
      true,
      true,
      false,
      false,
    ])
  })

  it('forEachPlainMarkdownSegment 跳过围栏与等长反引号行内代码并保持 CRLF 精确偏移', () => {
    const text = 'ab `cd` ef ``g ` h`` ij\r\n```\r\nignored\r\n```\r\nkl `unclosed'
    const segments: Array<{ segment: string; offset: number }> = []
    forEachPlainMarkdownSegment(text, (segment, offset) => {
      expect(text.slice(offset, offset + segment.length)).toBe(segment)
      segments.push({ segment, offset })
    })
    expect(segments.map((s) => s.segment)).toEqual(['ab ', ' ef ', ' ij', 'kl `unclosed'])
  })

  it('mapMarkdownOutsideCode 仅改写代码外片段并在无改动时原样返回', () => {
    const raw = 'see foo and `foo` and ``foo ` bar``\n```\nfoo\n```\nend foo'
    expect(mapMarkdownOutsideCode(raw, (seg) => seg.replaceAll('foo', 'bar'))).toBe(
      'see bar and `foo` and ``foo ` bar``\n```\nfoo\n```\nend bar',
    )
    expect(mapMarkdownOutsideCode(raw, (seg) => seg)).toBe(raw)
  })
})
