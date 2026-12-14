import { describe, expect, it } from 'vitest'

import type { entries } from '../../db/schema'
import {
  buildUniqueSlugIndex,
  findWikiLinkSnippet,
  inspectDeterministicFixes,
  type TargetEntry,
} from '../hygieneSweep'
import { extractUnresolvedWikiLinks } from '../linkLiveness'

type EntryRow = typeof entries.$inferSelect

function makeEntryRow(
  overrides: Partial<EntryRow> & { shortId: string; content: string },
): EntryRow {
  const now = new Date('2026-10-01T00:00:00.000Z')
  return {
    id: '00000000-0000-4000-8000-000000000010',
    kind: 'entry',
    title: '源记忆标题',
    summary: null,
    disclosure: null,
    isPinned: false,
    bootMode: 'none',
    envs: [],
    realms: ['work'],
    projects: [],
    runtimes: [],
    topics: [],
    deviceKey: null,
    projectSlug: null,
    sessionId: null,
    episodeTurnHashes: null,
    searchTags: '',
    fts: null,
    validTo: null,
    verifiedAt: null,
    lastChangeSummary: null,
    version: 1,
    dreamCheckedVersion: 0,
    recallInjectedCount: 0,
    recallUsedCount: 0,
    lastRecalledAt: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

describe('hygieneSweep 非短 ID 双链改写与断链提取纯函数', () => {
  it('改写非短 ID 双链时保留合法语境别名，并剥离重复标题、通用占位词与自身短 ID 别名', () => {
    const targets: TargetEntry[] = [
      {
        id: '00000000-0000-4000-8000-000000000001',
        shortId: 'm-234bbb',
        title: '部署指南',
        realms: ['work'],
        topics: ['deploy-guide'],
        projects: [],
      },
      {
        id: '00000000-0000-4000-8000-000000000002',
        shortId: 'm-234ccc',
        title: '个人备忘',
        realms: ['personal'],
        topics: ['personal-memo'],
        projects: [],
      },
    ]
    const index = buildUniqueSlugIndex(targets)
    const row = makeEntryRow({
      shortId: 'm-234aaa',
      realms: ['work'],
      content: [
        '裸引用 [[deploy-guide]]，语境引用 [[deploy-guide|生产回滚前置]]。',
        '重复标题 [[deploy-guide|部署指南]]，通用占位 [[deploy-guide|depends_on]]，自身短 ID [[deploy-guide|m-234bbb]]。',
        '行内代码 `[[deploy-guide|保留原样]]` 与跨场域 [[personal-memo|受限不可写]] 不替换。',
      ].join('\n'),
    })

    const inspected = inspectDeterministicFixes(row, index)
    expect(inspected.plan).not.toBeNull()
    expect(inspected.plan?.nextContent).toBe(
      [
        '裸引用 [[m-234bbb]]，语境引用 [[m-234bbb|生产回滚前置]]。',
        '重复标题 [[m-234bbb]]，通用占位 [[m-234bbb]]，自身短 ID [[m-234bbb]]。',
        '行内代码 `[[deploy-guide|保留原样]]` 与跨场域 [[personal-memo|受限不可写]] 不替换。',
      ].join('\n'),
    )
    expect(inspected.unresolvedRefs).toEqual(['[[personal-memo|受限不可写]]'])
  })

  it('buildUniqueSlugIndex 跳过已过期目标，既不改写为过期目标也不因同名过期目标阻断活跃目标', () => {
    const now = new Date('2026-10-10T00:00:00.000Z')
    const targets: TargetEntry[] = [
      {
        id: '00000000-0000-4000-8000-000000000003',
        shortId: 'm-234eee',
        title: '过期旧方案',
        realms: ['work'],
        topics: ['expired-only', 'shared-topic'],
        projects: [],
        validTo: new Date('2026-10-10T00:00:00.000Z'),
      },
      {
        id: '00000000-0000-4000-8000-000000000004',
        shortId: 'm-234fff',
        title: '现行方案',
        realms: ['work'],
        topics: ['shared-topic'],
        projects: [],
        validTo: new Date('2026-10-11T00:00:00.000Z'),
      },
    ]
    const index = buildUniqueSlugIndex(targets, now)
    expect(index.has('expired-only')).toBe(false)
    expect(index.get('shared-topic')?.shortId).toBe('m-234fff')

    const row = makeEntryRow({
      shortId: 'm-234aaa',
      realms: ['work'],
      content: '旧引用 [[expired-only]]，同名引用 [[shared-topic|核心说明]]。',
    })
    const inspected = inspectDeterministicFixes(row, index)
    expect(inspected.plan?.nextContent).toBe(
      '旧引用 [[expired-only]]，同名引用 [[m-234fff|核心说明]]。',
    )
    expect(inspected.unresolvedRefs).toEqual(['[[expired-only]]'])
  })

  it('extractUnresolvedWikiLinks 零 SQL 提取未解析短 ID 并排除自链与已解析出链', () => {
    expect(
      extractUnresolvedWikiLinks(
        'm-234aaa',
        '自链 [[m-234aaa]]、可见 [[m-234bbb]]、缺失 [[m-234ccc|旧语境]]、重复 [[m-234ccc]]、代码 `[[m-234ddd]]`。',
        [{ shortId: 'm-234bbb' }],
      ),
    ).toEqual(['m-234ccc'])
  })

  it('findWikiLinkSnippet 跳过代码块与行内代码，定位真实命中行号并居中裁剪超长行', () => {
    const content = [
      '第一行忽略代码块里的引用：',
      '```md',
      '参考 [[m-234ccc]] 应跳过',
      '```',
      '第五行行内代码 `[[m-234ccc]]` 也应跳过。',
      '第六行正式引用 [[m-234ccc|生产网关]] 在这里生效，再次提及 [[m-234ccc]]。',
    ].join('\n')

    expect(findWikiLinkSnippet(content, 'm-234ccc')).toEqual({
      lineNumber: 6,
      snippet: '第六行正式引用 [[m-234ccc|生产网关]] 在这里生效，再次提及 [[m-234ccc]]。',
      occurrences: 2,
    })

    const longLine = `${'😀'.repeat(50)}参见 [[m-234ddd]] 即可${'🚀'.repeat(50)}`
    const clipped = findWikiLinkSnippet(longLine, 'm-234ddd')
    expect(clipped?.lineNumber).toBe(1)
    expect(clipped?.occurrences).toBe(1)
    expect(clipped?.snippet).toContain('[[m-234ddd]]')
    expect(clipped?.snippet.length).toBeLessThanOrEqual(122)
    expect(clipped?.snippet.startsWith('…')).toBe(true)
    expect(clipped?.snippet.endsWith('…')).toBe(true)
    // 校验裁剪不会拆断 UTF-16 代理对（无孤立高低代理码元）
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
    expect(loneSurrogate.test(clipped!.snippet)).toBe(false)
  })
})
