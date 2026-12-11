import { DreamSuggestionView, type DreamSecretWarning } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import type { Db } from '../../db/client'
import { dreamSuggestions, entries } from '../../db/schema'
import { EntryService } from '../../memory/service'
import { hydrateDreamSuggestions } from '../dream'
import {
  buildDeterministicSecretWarnings,
  buildDreamMessages,
  buildTidyMessages,
  evaluateDreamResponse,
  evaluateTidyResponse,
  parseSecretWarnings,
  type DreamPromptItem,
} from '../dreamPrompt'

function makePromptItem(overrides: Partial<DreamPromptItem> = {}): DreamPromptItem {
  return {
    id: '10000000-0000-4000-8000-000000000001',
    shortId: 'm-234abc',
    kind: 'entry',
    title: '部署说明',
    summary: '服务部署步骤。',
    content: '## 数据库\n使用服务账号连接生产库。',
    disclosure: null,
    bootMode: 'none',
    envs: ['linux'],
    realms: ['work'],
    projects: ['kioku'],
    runtimes: [],
    topics: ['deploy'],
    version: 1,
    verifiedAt: null,
    updatedAt: '2026-11-28T00:00:00.000Z',
    truncated: false,
    ...overrides,
  }
}

describe('LLM 整理 secret_warnings 提示词、零前缀脱敏清洗与位置定位', () => {
  it('standard 与 tidy 的系统提示词均禁止输出任何密钥片段，只标明类型与位置', () => {
    const item = makePromptItem()
    const stdMsgs = buildDreamMessages([item], [])
    const tidyMsgs = buildTidyMessages(item, ['deploy'])

    expect(stdMsgs[0]?.content).toContain('secret_warnings')
    expect(stdMsgs[0]?.content).toContain('严禁输出任何明文或打码后的密钥字符片段')
    expect(stdMsgs[0]?.content).not.toContain('masked_snippet')
    expect(tidyMsgs[0]?.content).toContain('secret_warnings')
    expect(tidyMsgs[0]?.content).toContain('严禁输出任何明文或打码后的密钥字符片段')
    expect(tidyMsgs[0]?.content).not.toContain('masked_snippet')
  })

  it('parseSecretWarnings 仅保留 label 与 location，零前缀脱敏各类泄露并丢弃退化项', () => {
    const rawKey = ['sk', 'proj', '1234567890abcdefghijklmnop'].join('-')
    const rawDb = 'postgres://svc:SuperSecret999@db.prod.internal:5432/prod'
    const rawPwd = 'MyP@ssw0rd!2026Secret'
    const rawGithub = 'ghp_1234567890abcdef12345678'

    const parsed = parseSecretWarnings([
      {
        label: 'OpenAI 密钥',
        location: '## 环境配置',
        masked_snippet: rawKey,
      },
      {
        label: `数据库连接 ${rawDb}`,
        location: `## 部署 ${rawGithub}`,
      },
      {
        label: '管理员密码',
        location: '## 登录信息',
      },
      // 重复项、空白项、纯密钥退化 label 与非法项均应去重或丢弃
      {
        label: '管理员密码',
        location: '## 登录信息',
      },
      { label: rawKey, location: '## 泄露类型' },
      { label: '纯密钥位置退化', location: rawPwd },
      { label: '   ' },
      'invalid-entry',
    ])

    expect(parsed).toHaveLength(4)
    const serialized = JSON.stringify(parsed)
    expect(serialized).not.toContain(rawKey)
    expect(serialized).not.toContain('SuperSecret999')
    expect(serialized).not.toContain(rawPwd)
    expect(serialized).not.toContain(rawGithub)
    expect(serialized).not.toContain('maskedSnippet')

    expect(parsed[0]).toEqual({
      label: 'OpenAI 密钥',
      location: '## 环境配置',
    })
    expect(parsed[1]).toEqual({
      label: '数据库连接 ***',
      location: '## 部署 ***',
    })
    expect(parsed[2]).toEqual({
      label: '管理员密码',
      location: '## 登录信息',
    })
    // location 全被脱敏为 *** 时自动省略，不留下无意义的 ***
    expect(parsed[3]).toEqual({
      label: '纯密钥位置退化',
    })

    // 长度与条数上限强制截断
    const overflow = parseSecretWarnings(
      Array.from({ length: 12 }, (_, idx) => ({
        label: `告警类型${idx}_${'长'.repeat(80)}`,
        location: `小节${idx}_${'位'.repeat(100)}`,
      })),
    )
    expect(overflow).toHaveLength(8)
    for (const w of overflow) {
      expect(w.label.length).toBeLessThanOrEqual(64)
      expect((w.location ?? '').length).toBeLessThanOrEqual(80)
    }

    // 对抗测试：裸 JWT/随机 Hex/含特殊字符强密码/密码含 @ 的连接串/无 END 行私钥块均不得在任意字段逃逸
    const bareJwt = [
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
      'eyJzdWIiOiJhZG1pbi0xMjM0NTYifQ',
      'K9xM2pQ7wV4nB8zL1tR6yF3cH5dJ0sA',
    ].join('.')
    const randomHex = 'deadbeef0123456789abcdef98765432'
    const starPwd = 'P@ss*w0rd:99.x"y'
    const atUri = 'postgres://svc:p@ss@word99@db.prod.internal:5432/prod'
    const unclosedPem = [
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEpAIBAAKCAQEA1234567890abcdef',
      'ZXhhbXBsZWtleWJ5dGVzMTIzNDU2Nzg5',
    ].join('\n')

    const adversarial = parseSecretWarnings([
      {
        label: `认证令牌 ${bareJwt}`,
        location: `## 鉴权 ${randomHex}`,
      },
      {
        label: `密码泄露 ${starPwd}`,
        location: `## 配置 ${atUri}`,
      },
      {
        label: `私钥 ${unclosedPem}`,
        location: `## 密钥 ${bareJwt}`,
      },
      {
        label: '赋值泄露',
        location: '## 环境变量 API_SECRET=UltraSecretVal999',
      },
    ])

    const advText = JSON.stringify(adversarial)
    expect(advText).not.toContain(bareJwt)
    expect(advText).not.toContain('eyJzdWIi')
    expect(advText).not.toContain(randomHex)
    expect(advText).not.toContain('w0rd:99')
    expect(advText).not.toContain('word99')
    expect(advText).not.toContain('MIIEpAIBAAKCAQEA')
    expect(advText).not.toContain('ZXhhbXBsZWtleWJ5dGVz')
    expect(advText).not.toContain('UltraSecretVal999')
    expect(adversarial[0]).toEqual({ label: '认证令牌 ***', location: '## 鉴权 ***' })
    expect(adversarial[1]).toEqual({
      label: '密码泄露 ***',
      location: '## 配置 ***',
    })
    expect(adversarial[2]).toEqual({ label: '私钥 ***', location: '## 密钥 ***' })
    expect(adversarial[3]).toEqual({ label: '赋值泄露', location: '## 环境变量 API_SECRET=***' })

    // 中文与全角标点无空格紧邻密码/赋值时也必须零前缀脱敏，且不误伤正常中文括号标签
    const cjkAdjacent = parseSecretWarnings([
      {
        label: '管理员密码：MyP@ssw0rd!2026',
        location: '## 配置（DB_PASS=MyP@ss!99）',
      },
      {
        label: '密码：Passw0rd2026Abc',
        location: '登录密码：P@ss*w0rd:99',
      },
      {
        label: 'OpenAI 密钥',
        location: '## 登录（OAuth2）',
      },
      {
        label: '数据库主密码',
        location: '## 数据库（prod-pg）',
      },
    ])

    const cjkText = JSON.stringify(cjkAdjacent)
    expect(cjkText).not.toContain('MyP@ssw0rd!2026')
    expect(cjkText).not.toContain('MyP@ss!99')
    expect(cjkText).not.toContain('Passw0rd2026Abc')
    expect(cjkText).not.toContain('P@ss*w0rd:99')

    expect(cjkAdjacent[0]).toEqual({
      label: '管理员密码：***',
      location: '## 配置（DB_PASS=***）',
    })
    expect(cjkAdjacent[1]).toEqual({
      label: '密码：***',
      location: '登录密码：***',
    })
    expect(cjkAdjacent[2]).toEqual({
      label: 'OpenAI 密钥',
      location: '## 登录（OAuth2）',
    })
    expect(cjkAdjacent[3]).toEqual({
      label: '数据库主密码',
      location: '## 数据库（prod-pg）',
    })
  })

  it('buildDeterministicSecretWarnings 按小节与行号定位且零片段泄露', () => {
    const tokenA = `kioku_${'AlphaDummyToken1234567890'}`
    const tokenB = `kioku_${'BetaDummyToken9876543210'}`
    const content = [
      '导语',
      '## 接口认证',
      '```bash',
      '## 注释不算小节',
      `export KIOKU_TOKEN=${tokenA}`,
      '```',
      `备用：${tokenB}`,
    ].join('\n')

    const zh = buildDeterministicSecretWarnings(content, 'zh-CN')
    expect(zh).toHaveLength(2)
    expect(zh[0]?.location).toBe('## 接口认证 · 第 5 行')
    expect(zh[1]?.location).toBe('## 接口认证 · 第 7 行')
    expect(JSON.stringify(zh)).not.toContain(tokenA)
    expect(JSON.stringify(zh)).not.toContain(tokenB)

    const en = buildDeterministicSecretWarnings(`Direct token: ${tokenA}`, 'en')
    expect(en).toEqual([{ label: 'Suspected Kioku access key', location: 'Line 1' }])
  })

  it('evaluateDreamResponse、evaluateTidyResponse 与 hydrateDreamSuggestions 剥离旧 maskedSnippet 并去重', async () => {
    const item = makePromptItem({
      content: '旧版配置说明，含疑似密钥。',
    })
    const catalog = new Map([[item.shortId, item]])

    const stdRes = evaluateDreamResponse(
      JSON.stringify({
        suggestions: [
          {
            kind: 'update',
            target_short_ids: [item.shortId],
            content: '新版配置说明。',
            reason: '补充现行说明并提示清理疑似明文',
            secret_warnings: [
              {
                label: '服务令牌',
                location: '## 认证',
                masked_snippet: 'ghp_123456789012345678901234',
              },
            ],
          },
        ],
      }),
      catalog,
    )
    expect(stdRes.status).toBe('ok')
    if (stdRes.status === 'ok') {
      expect(stdRes.proposals[0]?.secretWarnings).toEqual([
        { label: '服务令牌', location: '## 认证' },
      ])
    }

    const tidyRes = evaluateTidyResponse(
      JSON.stringify({
        needed: true,
        title: '部署配置规范',
        summary: '整理部署配置并提示清理明文凭据。',
        content: '## 现行配置\n已整理为结构化说明。',
        change_summary: '规范标题与正文',
        archived_notes: [],
        reason: '标题与正文需要规范化',
        secret_warnings: [
          {
            label: '数据库密码',
            location: '## 连接参数',
          },
        ],
      }),
      item,
    )
    expect(tidyRes.status).toBe('proposal')
    if (tidyRes.status === 'proposal') {
      expect(tidyRes.proposal.secretWarnings).toEqual([
        { label: '数据库密码', location: '## 连接参数' },
      ])
    }

    // 校验 hydrateDreamSuggestions 对存量含 maskedSnippet 与无 location 重复行执行投影剥离与去重
    const now = new Date('2026-11-28T00:00:00.000Z')
    const fakeEntry: typeof entries.$inferSelect = {
      id: item.id,
      shortId: item.shortId,
      kind: 'entry',
      title: item.title,
      summary: item.summary ?? null,
      content: item.content,
      disclosure: null,
      isPinned: false,
      bootMode: 'none',
      envs: item.envs,
      realms: item.realms,
      projects: item.projects,
      runtimes: item.runtimes,
      topics: item.topics,
      deviceKey: null,
      projectSlug: null,
      sessionId: null,
      episodeTurnHashes: null,
      searchTags: '',
      validTo: null,
      verifiedAt: null,
      lastChangeSummary: null,
      version: 1,
      dreamCheckedVersion: 0,
      recallInjectedCount: 0,
      recallUsedCount: 0,
      lastRecalledAt: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      fts: null,
    }
    const fakeDb = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => Promise.resolve(table === entries ? [fakeEntry] : []),
        }),
      }),
    } as unknown as Db

    const legacyWarnings = [
      { label: '疑似 GitHub 令牌', maskedSnippet: 'ghp_***' },
      { label: '疑似 GitHub 令牌', maskedSnippet: 'gho_***' },
      { label: '数据库密码', location: '## 连接参数', maskedSnippet: 'db-***' },
    ] as unknown as DreamSecretWarning[]

    const views = await hydrateDreamSuggestions(fakeDb, [
      {
        id: '20000000-0000-4000-8000-000000000001',
        kind: 'tidy',
        entryIds: [item.id],
        entryVersions: [1],
        keepId: null,
        proposedTitle: '部署配置规范',
        proposedSummary: '整理部署配置。',
        proposedContent: '## 现行配置\n已整理。',
        proposedDisclosure: null,
        proposedChangeSummary: '规范标题与正文',
        archivedNotes: null,
        proposedTopics: null,
        proposedEnvs: null,
        proposedRealms: null,
        proposedProjects: null,
        proposedRuntimes: null,
        proposedLinks: null,
        proposedBootMode: null,
        proposedPatch: null,
        secretWarnings: legacyWarnings,
        priority: 0,
        reason: '规范化',
        fingerprint: 'fp-1',
        status: 'pending',
        createdAt: now,
        decidedAt: null,
      },
    ])

    expect(JSON.stringify(views[0])).not.toContain('maskedSnippet')
    expect(JSON.stringify(views[0])).not.toContain('ghp_***')
    const validated = DreamSuggestionView.parse(views[0])
    expect(validated.secretWarnings).toEqual([
      { label: '疑似 GitHub 令牌' },
      { label: '数据库密码', location: '## 连接参数' },
    ])
  })

  it('EntryService.applySingleTidy 暂存至整理前对外部传入的 secretWarnings 执行零前缀二次清洗', async () => {
    const now = new Date('2026-11-28T00:00:00.000Z')
    const entryRow: typeof entries.$inferSelect = {
      id: '10000000-0000-4000-8000-000000000099',
      shortId: 'm-234stg',
      kind: 'entry',
      title: '部署说明',
      summary: '部署概要',
      content: '正文内容',
      disclosure: null,
      isPinned: false,
      bootMode: 'none',
      envs: [],
      realms: ['work'],
      projects: ['kioku'],
      runtimes: [],
      topics: ['deploy'],
      deviceKey: null,
      projectSlug: null,
      sessionId: null,
      episodeTurnHashes: null,
      searchTags: '',
      validTo: null,
      verifiedAt: null,
      lastChangeSummary: null,
      version: 1,
      dreamCheckedVersion: 0,
      recallInjectedCount: 0,
      recallUsedCount: 0,
      lastRecalledAt: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      fts: null,
    }

    let capturedInsertWarnings: DreamSecretWarning[] | null = null
    let capturedConflictWarnings: DreamSecretWarning[] | null = null

    const tx = {
      execute: async () => [{ micros: String(BigInt(now.getTime()) * 1000n) }],
      update: () => ({
        set: () => ({
          where: async () => [],
        }),
      }),
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            const limit = async () => (table === entries ? [entryRow] : [])
            return { limit, for: limit, orderBy: () => ({ limit, for: limit }) }
          },
        }),
      }),
      insert: (table: unknown) => ({
        values: (vals: Record<string, unknown>) => {
          if (table === dreamSuggestions) {
            capturedInsertWarnings = (vals.secretWarnings as DreamSecretWarning[] | null) ?? null
          }
          return {
            onConflictDoUpdate: (opts: { set: Record<string, unknown> }) => {
              if (table === dreamSuggestions) {
                capturedConflictWarnings =
                  (opts.set.secretWarnings as DreamSecretWarning[] | null) ?? null
              }
              return {
                returning: async () => [{ id: '20000000-0000-4000-8000-000000000099' }],
              }
            },
          }
        },
      }),
    }
    const fakeDb = {
      transaction: async <T>(fn: (t: unknown) => Promise<T>) => fn(tx),
    } as unknown as Db

    const svc = new EntryService(fakeDb, null, null)
    const rawApiSecret = ['sk', 'proj', '9876543210abcdefghijkl'].join('-')
    await svc.applySingleTidy(
      { kind: 'console', accountId: 'acc', sessionId: 'sess' },
      'm-234stg',
      {
        expectedVersion: 1,
        title: '部署说明',
        summary: '部署概要',
        content: '正文内容（已规范）',
        stageToInbox: true,
        secretWarnings: [
          {
            label: `密钥 ${rawApiSecret}`,
            location: '## 认证 P@ss*w0rd:99',
          },
        ],
      },
    )

    const serialized = JSON.stringify({ capturedInsertWarnings, capturedConflictWarnings })
    expect(serialized).not.toContain(rawApiSecret)
    expect(serialized).not.toContain('P@ss*w0rd:99')
    expect(capturedInsertWarnings).toEqual([
      {
        label: '密钥 ***',
        location: '## 认证 ***',
      },
    ])
    expect(capturedConflictWarnings).toEqual(capturedInsertWarnings)
  })
})
