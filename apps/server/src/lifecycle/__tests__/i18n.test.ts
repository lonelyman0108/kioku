import type { BootResponse, RecallCandidate, RecentEntry, SessionSummary } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import type { Db } from '../../db/client'
import type { Deps, KeyPrincipal } from '../../http/env'
import { formatBootBlock, formatRecentBlock, formatSummaryBlock } from '../../recall/boot'
import { computeSceneDelta, formatRecallBlock } from '../../recall/recall'
import { titleSuffix } from '../../recall/text'
import { formatProjectCatalog, handleLifecycleEvent } from '../handlers'
import { getGuidance, isTrivialRecallPrompt } from '../lifecycle'

const SAMPLE_BOOT: BootResponse = {
  entries: [
    {
      shortId: 'm-234abc',
      title: 'Project workflow rules',
      kind: 'entry',
      content: 'Split PRs cleanly and keep commits focused.',
      bootMode: 'full',
      bucket: 'exact',
      envs: ['mac'],
      realms: ['work'],
      projects: ['kioku'],
      runtimes: [],
      version: 2,
      updatedAt: '2026-10-12T00:00:00.000Z',
    },
    {
      shortId: 'm-234def',
      title: 'Global engineering principles',
      kind: 'entry',
      content: 'Write readable code with explicit invariants.',
      bootMode: 'full',
      bucket: 'global',
      envs: [],
      realms: [],
      projects: [],
      runtimes: [],
      version: 1,
      updatedAt: '2026-10-10T00:00:00.000Z',
    },
  ],
  episodes: [],
  omitted: ['m-234ghi'],
  omittedItems: [
    {
      shortId: 'm-234ghi',
      title: 'Database topology',
      summary: 'Primary runs on port 5432 with pgvector.',
      disclosure: 'When debugging Postgres queries',
      bootMode: 'index',
      reason: 'index',
      charCount: 1800,
    },
  ],
}

const SAMPLE_SUMMARIES: SessionSummary[] = [
  {
    shortId: 'm-234jkl',
    title: 'Fixed HNSW index timeout',
    content: 'Raised ef_search to 200 in read transactions.',
    createdAt: '2026-10-12T08:00:00.000Z',
  },
]

const SAMPLE_RECENT: RecentEntry[] = [
  {
    shortId: 'm-234mno',
    title: 'Migration runbook',
    summary: 'Steps to apply schema updates safely.',
    disclosure: null,
    isPinned: true,
    envs: ['linux'],
    realms: ['work'],
    projects: ['kioku'],
    runtimes: [],
    lastChangeSummary: 'Added backup verification step',
    updatedAt: '2026-10-12T00:00:00.000Z',
  },
]

describe('在场引擎与生命周期三语本地化', () => {
  it('getGuidance 支持三语输出并保留工具名与凭据运行命令', () => {
    const cn = getGuidance('zh-CN')
    const tw = getGuidance('zh-TW')
    const en = getGuidance('en')
    expect(cn).toContain('kioku_search')
    expect(cn).toContain('kioku run')
    expect(cn).not.toContain('{{cred:')
    expect(tw).toContain('憑證')
    expect(tw).toContain('kioku_search')
    expect(tw).not.toContain('{{cred:')
    expect(en).toContain('kioku_search')
    expect(en).toContain('kioku run')
    expect(en).not.toContain('{{cred:')
    expect(en).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('getGuidance 按 canWrite 与 canResolveCredentials 权限在三语下精准裁剪引导行', () => {
    const expectedNoSecretSnippet = {
      'zh-CN': '禁在记忆中明文写入密码、令牌或密钥',
      'zh-TW': '禁在記憶中明文寫入密碼、權杖或金鑰',
      en: 'never write plaintext passwords, tokens, or keys',
    } as const

    for (const locale of ['zh-CN', 'zh-TW', 'en'] as const) {
      const full = getGuidance(locale)
      expect(full).toBe(getGuidance(locale, { canWrite: true, canResolveCredentials: true }))
      expect(full).toContain('kioku_search')
      expect(full).toContain('kioku_create')
      expect(full).toContain('kioku_update')
      expect(full).toContain('kioku_history')
      expect(full).toContain('kioku_list_credentials')
      expect(full).toContain('kioku_save_credential')
      expect(full).toContain('kioku run')
      expect(full).not.toContain('kioku_reveal_credential')

      const withReveal = getGuidance(locale, {
        canWrite: true,
        canResolveCredentials: true,
        canRevealCredentials: true,
      })
      expect(withReveal).toContain('kioku_reveal_credential')
      expect(withReveal).toContain('kioku run')

      const hobReveal = getGuidance(locale, {
        canWrite: true,
        canResolveCredentials: true,
        canRevealCredentials: true,
        runtimeFamily: 'hob',
      })
      expect(hobReveal).toContain('kioku_reveal_credential')
      expect(hobReveal).not.toContain('kioku run')

      const genericOnly = getGuidance(locale, {
        allowedRealms: [],
        canWrite: true,
        canResolveCredentials: true,
        canRevealCredentials: true,
      })
      expect(genericOnly).not.toContain('kioku_list_credentials')
      expect(genericOnly).not.toContain('kioku_save_credential')
      expect(genericOnly).not.toContain('kioku_reveal_credential')
      expect(genericOnly).not.toContain('kioku run')

      const noCred = getGuidance(locale, { canWrite: true, canResolveCredentials: false })
      expect(noCred).toContain('kioku_search')
      expect(noCred).toContain('kioku_create')
      expect(noCred).toContain('kioku_update')
      expect(noCred).toContain('kioku_history')
      expect(noCred).toContain(expectedNoSecretSnippet[locale])
      expect(noCred).not.toContain('kioku_list_credentials')
      expect(noCred).not.toContain('{{cred:')
      expect(noCred).not.toContain('kioku run')

      const readWithCred = getGuidance(locale, { canWrite: false, canResolveCredentials: true })
      expect(readWithCred).toContain('kioku_search')
      expect(readWithCred).toContain('kioku_get')
      expect(readWithCred).toContain('kioku_history')
      expect(readWithCred).not.toContain('kioku_create')
      expect(readWithCred).not.toContain('kioku_update')
      expect(readWithCred).not.toContain('change_summary')
      expect(readWithCred).not.toContain('{{cred:')
      expect(readWithCred).toContain('kioku_list_credentials')
      expect(readWithCred).toContain('kioku run')

      const readOnly = getGuidance(locale, { canWrite: false, canResolveCredentials: false })
      expect(readOnly).toContain('kioku_search')
      expect(readOnly).toContain('kioku_browse')
      expect(readOnly).toContain('kioku_get')
      expect(readOnly).toContain('kioku_history')
      expect(readOnly).not.toContain('kioku_create')
      expect(readOnly).not.toContain('kioku_update')
      expect(readOnly).not.toContain('kioku_list_credentials')
      expect(readOnly).not.toContain('{{cred:')
      expect(readOnly).not.toContain('kioku run')

      if (locale === 'en') {
        for (const text of [full, noCred, readWithCred, readOnly]) {
          expect(text).not.toMatch(/[\u4e00-\u9fff]/)
        }
      }
    }

    // 请求语言与服务默认写入语言分离：英文请求按英文表达引导，同时明确约束写入目标语言为简体中文
    const enReqCnContent = getGuidance('en', { contentLocale: 'zh-CN' })
    expect(enReqCnContent).toContain('write memories and credentials in Simplified Chinese')
    expect(enReqCnContent).not.toMatch(/[\u4e00-\u9fff]/)

    const cnReqEnContent = getGuidance('zh-CN', { contentLocale: 'en' })
    expect(cnReqEnContent).toContain('写入记忆与凭据用英文')

    const twReqCnContent = getGuidance('zh-TW', { contentLocale: 'zh-CN' })
    expect(twReqCnContent).toContain('寫入記憶與憑證用簡體中文')
  })

  it('session.start 对 hob 运行时返回 return_value 并透传密钥权限裁剪引导文案', async () => {
    const emptyQueryResult = Object.assign(Promise.resolve([]), {
      limit: () => Promise.resolve([]),
    })
    const emptyDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => emptyQueryResult,
          }),
        }),
      }),
    } as unknown as Db
    const deps = { db: emptyDb, masterKey: null, jobs: null, cookieSecure: false } as Deps

    const hobReadOnlyKey: KeyPrincipal = {
      kind: 'key',
      keyId: '00000000-0000-4000-8000-000000000021',
      name: 'Hob Readonly',
      prefix: 'kk_hob001',
      runtimeFamily: 'hob',
      envs: [],
      allowedRealms: ['work'],
      focusRealms: null,
      canWrite: false,
      canResolveCredentials: false,
      canRevealCredentials: false,
    }
    const readOnlyRes = await handleLifecycleEvent(
      deps,
      hobReadOnlyKey,
      { event: 'session.start', sessionId: 'sess-hob-1' },
      'en',
    )
    expect(readOnlyRes.hostOutput).toEqual({
      mode: 'return_value',
      value: {
        context: getGuidance('en', { canWrite: false, canResolveCredentials: false }),
      },
    })

    const hobWriteNoCredKey: KeyPrincipal = {
      ...hobReadOnlyKey,
      canWrite: true,
      canResolveCredentials: false,
    }
    const writeNoCredRes = await handleLifecycleEvent(
      deps,
      hobWriteNoCredKey,
      { event: 'session.start', sessionId: 'sess-hob-2' },
      'zh-CN',
    )
    expect(writeNoCredRes.hostOutput).toEqual({
      mode: 'return_value',
      value: {
        context: getGuidance('zh-CN', { canWrite: true, canResolveCredentials: false }),
      },
    })
  })

  it('isTrivialRecallPrompt 识别全部繁体中文寒暄与确认短语，不误拦真实查询', () => {
    const twPhrases = [
      '謝謝',
      '謝謝你',
      '沒問題',
      '繼續',
      '繼續吧',
      '開始',
      '開始吧',
      '請繼續',
      '瞭解',
      '知道了',
      '辛苦了',
      '不客氣',
      '再見',
      '拜拜',
      '沒事',
      '對',
      '好的',
    ]
    for (const phrase of twPhrases) {
      expect(isTrivialRecallPrompt(phrase), phrase).toBe(true)
    }
    expect(isTrivialRecallPrompt('請幫我排查 PostgreSQL 連線逾時的問題')).toBe(false)
  })

  it('formatBootBlock / formatSummaryBlock / formatRecentBlock / formatProjectCatalog 保留 XML 标签并按三语输出', () => {
    const bootCn = formatBootBlock(SAMPLE_BOOT, getGuidance('zh-CN'), { locale: 'zh-CN' })
    const bootTw = formatBootBlock(SAMPLE_BOOT, getGuidance('zh-TW'), { locale: 'zh-TW' })
    const bootEn = formatBootBlock(SAMPLE_BOOT, getGuidance('en'), { locale: 'en' })

    for (const block of [bootCn, bootTw, bootEn]) {
      expect(block).toContain('<kioku-boot>')
      expect(block.endsWith('</kioku-boot>')).toBe(true)
      expect(block).toContain('m-234abc')
      expect(block).toContain('m-234ghi')
    }

    expect(bootCn).toContain('## 常驻记忆目录')
    expect(bootTw).toContain('## 常駐記憶目錄')
    expect(bootEn).toContain('## Pinned Memory Index')
    expect(bootEn).not.toMatch(/[\u4e00-\u9fff]/)

    const summaryTw = formatSummaryBlock(SAMPLE_SUMMARIES, { locale: 'zh-TW' })
    const summaryEn = formatSummaryBlock(SAMPLE_SUMMARIES, { locale: 'en' })
    expect(summaryTw).toContain('最近的工作階段摘要')
    expect(summaryEn).toContain('Recent Session Summaries')
    expect(summaryEn).not.toMatch(/[\u4e00-\u9fff]/)

    const recentCn = formatRecentBlock(
      [
        ...SAMPLE_RECENT,
        {
          ...SAMPLE_RECENT[0]!,
          shortId: 'm-234pqr',
          title: 'Reference manual',
          bootMode: 'index',
        },
      ],
      'zh-CN',
    )
    const recentTw = formatRecentBlock(
      [
        ...SAMPLE_RECENT,
        {
          ...SAMPLE_RECENT[0]!,
          shortId: 'm-234pqr',
          title: 'Reference manual',
          bootMode: 'index',
        },
      ],
      'zh-TW',
    )
    const recentEn = formatRecentBlock(
      [
        ...SAMPLE_RECENT,
        {
          ...SAMPLE_RECENT[0]!,
          shortId: 'm-234pqr',
          title: 'Reference manual',
          bootMode: 'index',
        },
      ],
      'en',
    )
    expect(recentCn).toContain('，全文常驻')
    expect(recentCn).toContain('，目录常驻')
    expect(recentTw).toContain('近期更新的記憶')
    expect(recentTw).toContain('，全文常駐')
    expect(recentTw).toContain('，目錄常駐')
    expect(recentEn).toContain('Recently Updated Memories')
    expect(recentEn).toContain(', full pinned')
    expect(recentEn).toContain(', index pinned')
    expect(recentEn).not.toMatch(/[\u4e00-\u9fff]/)

    const catalogEn = formatProjectCatalog(
      [
        {
          entryId: '00000000-0000-4000-8000-000000000020',
          shortId: 'm-234xyz',
          title: 'Migration runbook',
          kind: 'entry',
          summary: 'Steps to apply schema updates safely.',
          disclosure: null,
          isPinned: false,
          envs: ['linux'],
          realms: ['work'],
          projects: ['kioku'],
          runtimes: [],
          score: 0.72,
          via: ['fulltext'],
          cues: ['same project'],
        },
      ],
      'sess-1',
      'en',
    )
    expect(catalogEn).toContain('## Current Project Memories')
    expect(catalogEn).toContain('<recall session_id="sess-1">')
    expect(catalogEn).toContain('m-234xyz')
    expect(catalogEn).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('formatRecallBlock / computeSceneDelta / titleSuffix 按三语输出并保留 <recall> XML 标签', () => {
    const candidates: RecallCandidate[] = [
      {
        entryId: '00000000-0000-4000-8000-000000000010',
        shortId: 'm-234abc',
        title: 'Postgres pool settings',
        kind: 'entry',
        summary: 'Max connections is 20 per worker.',
        disclosure: 'When tuning DB pools',
        score: 0.86,
        via: ['semantic', 'fulltext'],
        cues: ['same project'],
        envs: ['linux'],
        realms: ['work'],
        projects: ['kioku'],
        runtimes: [],
        isPinned: false,
      },
    ]

    const recallCn = formatRecallBlock(candidates, 's-1', 'zh-CN')
    const recallTw = formatRecallBlock(candidates, 's-1', 'zh-TW')
    const recallEn = formatRecallBlock(candidates, 's-1', 'en')

    for (const block of [recallCn, recallTw, recallEn]) {
      expect(block.startsWith('<recall session_id="s-1">')).toBe(true)
      expect(block.endsWith('</recall>')).toBe(true)
      expect(block).toContain('m-234abc')
    }
    expect(recallCn).toContain('m-234abc「Postgres pool settings」')
    expect(recallTw).toContain('m-234abc「Postgres pool settings」')
    expect(recallEn).toContain('m-234abc "Postgres pool settings"')
    expect(recallEn).not.toMatch(/[\u4e00-\u9fff]/)

    const deltaCn = computeSceneDelta(
      { envs: ['mac'], realms: ['work'], projects: ['kioku'], runtimes: [] },
      { envs: ['mac'], realms: ['work'], projects: ['kioku'], runtimes: [] },
      'zh-CN',
    )
    const deltaTw = computeSceneDelta(
      { envs: ['mac'], realms: ['work'], projects: ['kioku'], runtimes: [] },
      { envs: ['mac'], realms: ['work'], projects: ['kioku'], runtimes: [] },
      'zh-TW',
    )
    const deltaEn = computeSceneDelta(
      { envs: ['mac'], realms: ['work'], projects: ['kioku'], runtimes: [] },
      { envs: ['mac'], realms: ['work'], projects: ['kioku'], runtimes: [] },
      'en',
    )
    expect(deltaCn.matchedCues).toContain('项目:kioku')
    expect(deltaTw.matchedCues).toContain('專案:kioku')
    expect(deltaEn.matchedCues).toContain('project:kioku')
    expect(deltaEn.matchedCues.join(',')).not.toMatch(/[\u4e00-\u9fff]/)

    expect(titleSuffix('m-234abc', 'Notes', 'zh-CN')).toBe('「Notes」')
    expect(titleSuffix('m-234abc', 'Notes', 'zh-TW')).toBe('「Notes」')
    expect(titleSuffix('m-234abc', 'Notes', 'en')).toBe(' "Notes"')
  })
})
