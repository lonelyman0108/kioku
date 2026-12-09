import { describe, expect, it } from 'vitest'

import {
  CREDENTIAL_SLUG_PATTERN,
  extractCredentialPlaceholders,
  extractEntryLinksWithContext,
  extractTargetShortIds,
  extractWikiLinks,
  formatDistinctLinkRelation,
  formatWikiLinkForAppend,
  isShortId,
  normalizeShortId,
  redirectWikiLinksInContent,
  sanitizeLinkRelation,
  SHORT_ID_PATTERN,
  ShortId,
} from '../links'

describe('links & placeholders', () => {
  it('validates and normalizes short IDs', () => {
    const upper = 'm-234abc'.toUpperCase()
    expect(SHORT_ID_PATTERN.test('m-234567')).toBe(true)
    expect(SHORT_ID_PATTERN.test('m-0oil1u')).toBe(false)
    expect(isShortId(`  ${'m-abcdef'.toUpperCase()}  `)).toBe(true)
    expect(normalizeShortId(` ${upper} `)).toBe('m-234abc')
    expect(ShortId.parse(` ${upper} `)).toBe('m-234abc')
    expect(ShortId.safeParse('m-123456').success).toBe(false)
  })

  it('extracts wiki links with optional aliases in order', () => {
    const upper = 'm-234abc'.toUpperCase()
    const content = `参考 [[${upper}]] 以及 [[m-999xyz|部署说明]]，重复 [[m-234abc]] 忽略 [[m-000000]]`
    const parsed = extractWikiLinks(content)
    expect(parsed.map((item) => ({ id: item.targetShortId, alias: item.alias }))).toEqual([
      { id: 'm-234abc', alias: null },
      { id: 'm-999xyz', alias: '部署说明' },
      { id: 'm-234abc', alias: null },
    ])
    expect(extractTargetShortIds(content)).toEqual(['m-234abc', 'm-999xyz'])

    const withContext = extractEntryLinksWithContext(
      [
        '- 数据库配置见 [[m-234abc|依赖：统一数据层]]，务必核对连接串',
        '[[m-999xyz]]',
        '- 再次提及 [[m-999xyz|排障教训]]，参见历史事故',
      ].join('\n'),
    )
    expect(withContext).toEqual([
      {
        targetShortId: 'm-234abc',
        relation: '依赖：统一数据层',
        contextSnippet: '数据库配置见 [[m-234abc|依赖：统一数据层]]，务必核对连接串',
      },
      {
        targetShortId: 'm-999xyz',
        relation: '排障教训',
        contextSnippet: '再次提及 [[m-999xyz|排障教训]]，参见历史事故',
      },
    ])

    // 跳过行内代码、多反引号代码跨度与围栏代码块中的示例双链，同时保留精确偏移量
    const withCode = [
      '正文引用 [[m-234abc|主引用]]，示例 `[[m-888aaa]]` 与 ``含 `[[m-888bbb]]` 示例`` 不计入。',
      '```markdown',
      '代码块中的 [[m-888ccc]] 与 [[m-888ddd|示例]] 不计入。',
      '```',
      '~~~',
      '波浪围栏里的 [[m-888eee]] 也不计入。',
      '~~~',
      '孤立反引号 ` 后的 [[m-999xyz|有效尾部]] 应保留。',
    ].join('\r\n')
    const parsedWithCode = extractWikiLinks(withCode)
    expect(parsedWithCode.map((item) => ({ id: item.targetShortId, alias: item.alias }))).toEqual([
      { id: 'm-234abc', alias: '主引用' },
      { id: 'm-999xyz', alias: '有效尾部' },
    ])
    for (const item of parsedWithCode) {
      expect(withCode.slice(item.start, item.end)).toBe(item.raw)
    }
    expect(extractTargetShortIds(withCode)).toEqual(['m-234abc', 'm-999xyz'])
  })

  it('extracts both bare and field credential placeholders', () => {
    expect(CREDENTIAL_SLUG_PATTERN.test('pg.main_1-prod')).toBe(true)
    expect(CREDENTIAL_SLUG_PATTERN.test('-bad')).toBe(false)
    const content = '用 {{cred:pg-main}} 与 {{cred:github_pat#token}} 以及重复 {{cred:PG-MAIN}}'
    const refs = extractCredentialPlaceholders(content)
    expect(refs.map((r) => ({ slug: r.slug, field: r.field }))).toEqual([
      { slug: 'pg-main', field: null },
      { slug: 'github_pat', field: 'token' },
      { slug: 'pg-main', field: null },
    ])
  })

  it('redirects wiki links while preserving aliases and skipping code blocks and inline code', () => {
    const upperOld = 'm-234abc'.toUpperCase()
    const input = [
      `正文引用 [[${upperOld}]] 与 [[m-234abc|部署说明]]，保留 [[m-777def]]。`,
      '行内代码 `[[m-234abc]]` 和 `[[m-234abc|别名]]` 不得替换。',
      '```markdown',
      '代码块中的 [[m-234abc]] 与 [[m-234abc|示例]] 不得替换。',
      '```',
      '块后再次引用 [[m-234abc|收尾说明]]。',
    ].join('\n')

    const map = new Map([['m-234abc', 'm-999xyz']])
    const out = redirectWikiLinksInContent(input, map)
    expect(out.replacedCount).toBe(3)
    expect(out.redirectedTargets).toEqual(['m-234abc'])
    expect(out.content).toBe(
      [
        '正文引用 [[m-999xyz]] 与 [[m-999xyz|部署说明]]，保留 [[m-777def]]。',
        '行内代码 `[[m-234abc]]` 和 `[[m-234abc|别名]]` 不得替换。',
        '```markdown',
        '代码块中的 [[m-234abc]] 与 [[m-234abc|示例]] 不得替换。',
        '```',
        '块后再次引用 [[m-999xyz|收尾说明]]。',
      ].join('\n'),
    )

    // 无命中映射时原样返回
    const noop = redirectWikiLinksInContent('普通文本 [[m-777def]]', map)
    expect(noop).toEqual({
      content: '普通文本 [[m-777def]]',
      replacedCount: 0,
      redirectedTargets: [],
    })

    // CommonMark 多反引号行内代码、未闭合反引号与 CRLF 边界
    const complex =
      '双反引号 ``use `[[m-234abc]]` here`` 后接正文 [[m-234abc|外链]]\r\n空双反引号 `` 后接 [[m-234abc]] 与 `code`\r\n孤立反引号 ` [[m-234abc]]'
    const complexOut = redirectWikiLinksInContent(complex, map)
    expect(complexOut.replacedCount).toBe(3)
    expect(complexOut.content).toBe(
      '双反引号 ``use `[[m-234abc]]` here`` 后接正文 [[m-999xyz|外链]]\r\n空双反引号 `` 后接 [[m-999xyz]] 与 `code`\r\n孤立反引号 ` [[m-999xyz]]',
    )
  })

  it('deduplicates display relation equal to title and formats appended wiki links cleanly', () => {
    expect(formatDistinctLinkRelation('  部署清单  ', '部署清单')).toBeNull()
    expect(formatDistinctLinkRelation('Deploy   Guide', 'deploy guide')).toBeNull()
    expect(formatDistinctLinkRelation('   ', '部署清单')).toBeNull()
    expect(formatDistinctLinkRelation(null, '部署清单')).toBeNull()
    expect(formatDistinctLinkRelation('related', '部署清单')).toBeNull()
    expect(formatDistinctLinkRelation('complements', '部署清单')).toBeNull()
    expect(formatDistinctLinkRelation('Auth | OAuth', 'Auth | OAuth')).toBeNull()
    expect(formatDistinctLinkRelation('[HomeLab] 网络架构', '[HomeLab] 网络架构')).toBeNull()
    expect(formatDistinctLinkRelation('上线前置', '部署清单')).toBe('上线前置')

    expect(sanitizeLinkRelation('related', 'm-234abc', '代理配置')).toBeNull()
    expect(sanitizeLinkRelation('complements', 'm-234abc', '代理配置')).toBeNull()
    expect(sanitizeLinkRelation('m-234abc', 'm-234abc', '代理配置')).toBeNull()
    expect(sanitizeLinkRelation(' 代理配置 ', 'm-234abc', '代理配置')).toBeNull()
    expect(sanitizeLinkRelation('Auth | OAuth', 'm-234abc', 'Auth | OAuth')).toBeNull()
    expect(sanitizeLinkRelation('排错对照', 'm-234abc', '代理配置')).toBe('排错对照')

    expect(formatWikiLinkForAppend('m-234abc', undefined, '代理配置')).toBe('[[m-234abc]]')
    expect(formatWikiLinkForAppend('m-234abc', '', '代理配置')).toBe('[[m-234abc]]')
    expect(formatWikiLinkForAppend('m-234abc', '  代理配置  ', '代理配置')).toBe('[[m-234abc]]')
    expect(formatWikiLinkForAppend('m-234abc', 'Proxy  Config', 'proxy config')).toBe(
      '[[m-234abc]]',
    )
    expect(formatWikiLinkForAppend('m-234abc', 'm-234abc', '代理配置')).toBe('[[m-234abc]]')
    expect(formatWikiLinkForAppend('m-234abc', `  ${'m-234abc'.toUpperCase()}  `, '代理配置')).toBe(
      '[[m-234abc]]',
    )
    expect(formatWikiLinkForAppend('m-234abc', 'm-999xyz', '代理配置')).toBe(
      '[[m-234abc|m-999xyz]]',
    )
    for (const placeholder of [
      'related',
      'RELATED_TO',
      'related to',
      'part_of',
      'part-of',
      'belongs_to',
      'depends_on',
      'precedes',
      'complements',
    ]) {
      expect(formatWikiLinkForAppend('m-234abc', placeholder, '代理配置')).toBe('[[m-234abc]]')
    }
    expect(formatWikiLinkForAppend('m-234abc', '上线前置核对', '代理配置')).toBe(
      '[[m-234abc|上线前置核对]]',
    )
    expect(formatWikiLinkForAppend('m-234abc', '依赖|说明\n补充', '代理配置')).toBe(
      '[[m-234abc|依赖 说明 补充]]',
    )
  })
})
