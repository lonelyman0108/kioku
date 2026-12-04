import { describe, expect, it } from 'vitest'

import { rewriteLoreReferences } from '../service'

describe('rewriteLoreReferences 旧格式引用迁移', () => {
  it('改写非短 ID 链接时保留合法语境别名，并剥离重复标题、通用占位词与自身短 ID 别名', () => {
    const uriMap = new Map([
      ['infra://cluster/deploy-guide', { shortId: 'm-234bbb', title: '部署指南' }],
    ])
    const slugMap = new Map<string, { shortId: string; title: string } | null>([
      ['deploy-guide', { shortId: 'm-234bbb', title: '部署指南' }],
      ['self-note', { shortId: 'm-234aaa', title: '自身笔记' }],
    ])

    const upperSelfId = 'm-234bbb'.toUpperCase()
    const input = [
      '路径引用 infra://cluster/deploy-guide. 以及裸链 [[deploy-guide]]。',
      '带合法语境 [[deploy-guide|生产回滚前置]]。',
      `重复标题 [[deploy-guide|部署指南]]，占位词 [[deploy-guide|related_to]]，自身短 ID [[deploy-guide|${upperSelfId}]]。`,
      '自链 [[self-note|不应改写]] 与行内代码 `[[deploy-guide|代码内原样]]` 保持不变。',
      '```markdown',
      '[[deploy-guide|代码块原样]]',
      '```',
    ].join('\n')

    expect(rewriteLoreReferences(input, 'm-234aaa', uriMap, slugMap)).toBe(
      [
        '路径引用 [[m-234bbb]]. 以及裸链 [[m-234bbb]]。',
        '带合法语境 [[m-234bbb|生产回滚前置]]。',
        '重复标题 [[m-234bbb]]，占位词 [[m-234bbb]]，自身短 ID [[m-234bbb]]。',
        '自链 [[self-note|不应改写]] 与行内代码 `[[deploy-guide|代码内原样]]` 保持不变。',
        '```markdown',
        '[[deploy-guide|代码块原样]]',
        '```',
      ].join('\n'),
    )
  })
})
