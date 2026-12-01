import {
  DreamSuggestionView,
  SingleTidyPreviewResponse,
  type DreamSecretWarning,
} from '@kioku/contracts'
import { describe, expect, it, vi } from 'vitest'

import type { CredentialService } from '../../credential/service'
import type { Db } from '../../db/client'
import { dreamSuggestions, entries } from '../../db/schema'
import { EntryService } from '../../memory/service'
import { computeSuggestionSyncState, hydrateDreamSuggestions } from '../dream'
import {
  buildClusterAuditMessages,
  buildDreamMessages,
  buildEpisodeReconcileMessages,
  buildTidyMessages,
  evaluateDreamResponse,
  evaluateTidyResponse,
  parseSecretWarnings,
  type DreamPromptItem,
} from '../dreamPrompt'
import {
  buildRevisedSuggestionResult,
  isRevisableDreamKind,
  type ReviseContext,
  type ReviseSourceEntry,
} from '../reviseSuggestion'
import {
  buildExtractCredentialProposal,
  formatNumberedContent,
  mergeSecretWarnings,
  scanDeterministicWarnings,
} from '../secretScan'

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

describe('LLM 整理 secret_warnings 提示词、脱敏清洗与建议透传', () => {
  it('standard 与 tidy 的系统提示词均包含禁止回显完整明文的 secret_warnings 指令', () => {
    const item = makePromptItem()
    const stdMsgs = buildDreamMessages([item], [])
    const tidyMsgs = buildTidyMessages(item, ['deploy'])

    expect(stdMsgs[0]?.content).toContain('secret_warnings')
    expect(stdMsgs[0]?.content).toContain('严禁原样输出完整明文')
    expect(tidyMsgs[0]?.content).toContain('secret_warnings')
    expect(tidyMsgs[0]?.content).toContain('严禁在 secret_warnings 中原样输出完整明文')
  })

  it('parseSecretWarnings 保留已打码短提示，并强制脱敏违规回显的完整密钥、连接串与长密码', () => {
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
        masked_snippet: rawDb,
      },
      {
        label: '管理员密码',
        location: '## 登录信息',
        masked_snippet: rawPwd,
      },
      {
        label: '环境变量密码',
        location: '## 脚本',
        masked_snippet: 'DB_PASS=VeryLongPassword999',
      },
      {
        label: '半打码令牌',
        location: '## 接口',
        masked_snippet: 'ghp_1234567890***',
      },
      {
        label: '已打码提示',
        location: '## 备注',
        masked_snippet: 'sk-p***',
      },
      // 重复项与无效项应去重或丢弃
      {
        label: '已打码提示',
        location: '## 备注',
        masked_snippet: 'sk-p***',
      },
      { label: '   ' },
      'invalid-entry',
    ])

    expect(parsed).toHaveLength(6)
    const serialized = JSON.stringify(parsed)
    expect(serialized).not.toContain(rawKey)
    expect(serialized).not.toContain('SuperSecret999')
    expect(serialized).not.toContain(rawPwd)
    expect(serialized).not.toContain('VeryLongPassword999')
    expect(serialized).not.toContain(rawGithub)
    expect(serialized).not.toContain('ghp_1234567890')

    expect(parsed[0]).toEqual({
      label: 'OpenAI 密钥',
      location: '## 环境配置',
      maskedSnippet: 'sk-***',
    })
    expect(parsed[1]?.maskedSnippet).toBe('pos***')
    expect(parsed[2]?.maskedSnippet).toBe('MyP***')
    expect(parsed[3]?.maskedSnippet).toBe('DB_PASS=Ver***')
    expect(parsed[4]?.maskedSnippet).toBe('ghp***')
    expect(parsed[5]).toEqual({
      label: '已打码提示',
      location: '## 备注',
      maskedSnippet: 'sk-p***',
    })

    // 长度与条数上限强制截断
    const overflow = parseSecretWarnings(
      Array.from({ length: 12 }, (_, idx) => ({
        label: `告警类型${idx}_${'长'.repeat(80)}`,
        location: `小节${idx}_${'位'.repeat(100)}`,
        masked_snippet: `ab***${'x'.repeat(60)}`,
      })),
    )
    expect(overflow).toHaveLength(8)
    for (const w of overflow) {
      expect(w.label.length).toBeLessThanOrEqual(64)
      expect((w.location ?? '').length).toBeLessThanOrEqual(80)
      expect((w.maskedSnippet ?? '').length).toBeLessThanOrEqual(48)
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
        masked_snippet: starPwd,
      },
      {
        label: `密码泄露 ${starPwd}`,
        location: `## 配置 ${atUri}`,
        masked_snippet: atUri,
      },
      {
        label: `私钥 ${unclosedPem}`,
        location: `## 密钥 ${bareJwt}`,
        masked_snippet: unclosedPem,
      },
      {
        label: '赋值泄露',
        location: '## 环境变量 API_SECRET=UltraSecretVal999',
        masked_snippet: 'p*ssw0rdSecret99',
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
    expect(advText).not.toContain('ssw0rdSecret99')
    expect(adversarial[0]?.maskedSnippet).toBe('P***')
    expect(adversarial[1]?.maskedSnippet).toBe('pos***')
    expect(adversarial[2]?.maskedSnippet).toBe('私钥***')
    expect(adversarial[3]?.maskedSnippet).toBe('p***')

    // 中文与全角标点无空格紧邻密码/赋值时也必须截断脱敏，且不误伤正常中文括号标签
    const cjkAdjacent = parseSecretWarnings([
      {
        label: '管理员密码：MyP@ssw0rd!2026',
        location: '## 配置（DB_PASS=MyP@ss!99）',
        masked_snippet: 'MyP***',
      },
      {
        label: '密码：Passw0rd2026Abc',
        location: '登录密码：P@ss*w0rd:99',
        masked_snippet: '私钥***',
      },
      {
        label: 'OpenAI 密钥',
        location: '## 登录（OAuth2）',
        masked_snippet: 'sk-p***',
      },
      {
        label: '数据库主密码',
        location: '## 数据库（prod-pg）',
        masked_snippet: '私钥***',
      },
    ])

    const cjkText = JSON.stringify(cjkAdjacent)
    expect(cjkText).not.toContain('MyP@ssw0rd!2026')
    expect(cjkText).not.toContain('MyP@ss!99')
    expect(cjkText).not.toContain('Passw0rd2026Abc')
    expect(cjkText).not.toContain('P@ss*w0rd:99')

    expect(cjkAdjacent[0]).toEqual({
      label: '管理员密码：MyP***',
      location: '## 配置（DB_PASS=MyP***）',
      maskedSnippet: 'MyP***',
    })
    expect(cjkAdjacent[1]).toEqual({
      label: '密码：Pas***',
      location: '登录密码：P***',
      maskedSnippet: '私钥***',
    })
    expect(cjkAdjacent[2]).toEqual({
      label: 'OpenAI 密钥',
      location: '## 登录（OAuth2）',
      maskedSnippet: 'sk-p***',
    })
    expect(cjkAdjacent[3]).toEqual({
      label: '数据库主密码',
      location: '## 数据库（prod-pg）',
      maskedSnippet: '私钥***',
    })
  })

  it('evaluateDreamResponse、evaluateTidyResponse 与 hydrateDreamSuggestions 安全透传 secretWarnings', async () => {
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
            content: '新版配置说明，待迁移凭据占位符。',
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
        { label: '服务令牌', location: '## 认证', maskedSnippet: 'ghp***', source: 'llm' },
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
            masked_snippet: 'db-***',
          },
        ],
      }),
      item,
    )
    expect(tidyRes.status).toBe('proposal')
    if (tidyRes.status === 'proposal') {
      expect(tidyRes.proposal.secretWarnings).toEqual([
        { label: '数据库密码', location: '## 连接参数', maskedSnippet: 'db-***', source: 'llm' },
      ])
    }

    // 校验 hydrateDreamSuggestions 透传到 DreamSuggestionView（/console/inbox 契约）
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
      searchTags: '',
      validTo: null,
      verifiedAt: null,
      lastChangeSummary: null,
      version: 1,
      dreamCheckedVersion: 0,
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
        secretWarnings: [{ label: '数据库密码', location: '## 连接参数', maskedSnippet: 'db-***' }],
        reason: '规范化',
        fingerprint: 'fp-1',
        status: 'pending',
        createdAt: now,
        decidedAt: null,
      },
    ])

    const validated = DreamSuggestionView.parse(views[0])
    expect(validated.secretWarnings).toEqual([
      { label: '数据库密码', location: '## 连接参数', maskedSnippet: 'db-***' },
    ])
  })

  it('EntryService.applySingleTidy 暂存至整理前对外部传入的 secretWarnings 执行二次清洗', async () => {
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
      searchTags: '',
      validTo: null,
      verifiedAt: null,
      lastChangeSummary: null,
      version: 1,
      dreamCheckedVersion: 0,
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

    const svc = new EntryService(fakeDb, null, {} as CredentialService, null)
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
            maskedSnippet: 'postgres://svc:p@ss@word@db.prod.internal:5432/prod',
          },
        ],
      },
    )

    const serialized = JSON.stringify({ capturedInsertWarnings, capturedConflictWarnings })
    expect(serialized).not.toContain(rawApiSecret)
    expect(serialized).not.toContain('P@ss*w0rd:99')
    expect(serialized).not.toContain('p@ss@word')
    expect(capturedInsertWarnings).toEqual([
      {
        label: '密钥 sk-***',
        location: '## 认证 P***',
        maskedSnippet: 'pos***',
      },
    ])
    expect(capturedConflictWarnings).toEqual(capturedInsertWarnings)
  })

  it('四类整理提示词在三语下均要求结构化 secret_warnings 字段且禁止输出完整明文', () => {
    const item = makePromptItem()
    const epItem = makePromptItem({ kind: 'episode', shortId: 'm-234ep1' })

    for (const locale of ['zh-CN', 'zh-TW', 'en'] as const) {
      const prompts = [
        buildDreamMessages([item], [], locale)[0]!.content,
        buildTidyMessages(item, ['deploy'], locale)[0]!.content,
        buildClusterAuditMessages([item, makePromptItem({ shortId: 'm-234abd' })], locale)[0]!
          .content,
        buildEpisodeReconcileMessages(epItem, [item], locale)[0]!.content,
      ]
      for (const sys of prompts) {
        expect(sys).toContain('secret_warnings')
        expect(sys).toContain('credential_kind')
        expect(sys).toContain('suggested_slug')
        expect(sys).toContain('suggested_fields')
        expect(sys).toContain('line_start')
        expect(sys).toContain('anchor_text')
        if (locale === 'en') {
          expect(sys).not.toMatch(/[\u4e00-\u9fff]/)
        }
      }
    }
  })

  it('parseSecretWarnings 解析全量结构化字段并严格拦截 anchor_text / suggested_slug 中的明文泄露', () => {
    const rawKey = ['sk', 'proj', '1234567890abcdefghijklmnop'].join('-')
    const bareJwt = [
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
      'eyJzdWIiOiJhZG1pbi0xMjM0NTYifQ',
      'K9xM2pQ7wV4nB8zL1tR6yF3cH5dJ0sA',
    ].join('.')
    const unclosedPem = [
      '-----BEGIN RSA PRIVATE KEY-----', // gitleaks:allow
      'MIIEpAIBAAKCAQEA1234567890abcdef',
    ].join('\n')

    const parsed = parseSecretWarnings(
      [
        {
          label: '生产数据库连接',
          credential_kind: 'database',
          suggested_slug: 'Prod_PG Main!',
          suggested_fields: [
            'url',
            'host',
            'password',
            'password',
            'INVALID FIELD',
            'deadbeef0123456789abcdef',
          ],
          location: '## 数据库配置',
          line_start: 12,
          line_end: 14,
          anchor_text: 'DB_PASSWORD=supersecretpassword99',
          masked_snippet: 'sup***',
          source: 'llm',
        },
        {
          label: 'OpenAI API 密钥',
          credentialKind: 'api',
          suggestedSlug: rawKey,
          suggestedFields: ['token', 'endpoint'],
          location: '## 接口',
          lineStart: 8,
          lineEnd: 5,
          anchorText: rawKey,
          maskedSnippet: 'sk-p***',
        },
        {
          label: '无效类型与高熵标识拦截',
          credential_kind: 'invalid_kind',
          suggested_slug: 'deadbeef0123456789abcdef98765432',
          line_start: 0,
          line_end: 10,
          anchor_text: `Authorization: Bearer ${bareJwt}`,
          masked_snippet: 'eyJ***',
        },
        {
          label: 'SSH 私钥头与环境变量名保留',
          credential_kind: 'ssh',
          suggested_slug: 'prod-bastion-ssh',
          line_start: 20,
          line_end: 25,
          anchor_text: unclosedPem,
          masked_snippet: unclosedPem,
        },
        {
          label: '连接串锚点剥离鉴权',
          credential_kind: 'database',
          suggested_slug: 'billing-db',
          anchor_text: 'postgres://svc:TopSecret999@db.billing.internal:5432/app',
          masked_snippet: 'pos***',
        },
        {
          label: '安全环境变量名锚点保留',
          credential_kind: 'api',
          suggested_slug: 'aws-prod-api',
          anchor_text: 'AWS_SECRET_ACCESS_KEY',
          masked_snippet: 'wJa***',
        },
      ],
      'en',
      { defaultSource: 'llm' },
    )

    expect(parsed).toHaveLength(6)
    const serialized = JSON.stringify(parsed)
    expect(serialized).not.toContain('supersecretpassword99')
    expect(serialized).not.toContain(rawKey)
    expect(serialized).not.toContain(bareJwt)
    expect(serialized).not.toContain('MIIEpAIBAAKCAQEA')
    expect(serialized).not.toContain('TopSecret999')
    expect(serialized).not.toContain('deadbeef0123456789abcdef')

    expect(parsed[0]).toEqual({
      label: '生产数据库连接',
      credentialKind: 'database',
      suggestedFields: ['url', 'host', 'password'],
      location: '## 数据库配置',
      lineStart: 12,
      lineEnd: 14,
      anchorText: 'DB_PASSWORD=',
      maskedSnippet: 'sup***',
      source: 'llm',
    })
    expect(parsed[1]?.suggestedSlug).toBeUndefined()
    expect(parsed[1]?.anchorText).toBeUndefined()
    expect(parsed[1]?.lineStart).toBe(8)
    expect(parsed[1]?.lineEnd).toBe(8)
    expect(parsed[1]?.source).toBe('llm')

    expect(parsed[2]?.credentialKind).toBeUndefined()
    expect(parsed[2]?.suggestedSlug).toBeUndefined()
    expect(parsed[2]?.lineStart).toBeUndefined()
    expect(parsed[2]?.lineEnd).toBeUndefined()
    expect(parsed[2]?.anchorText).toBe('Authorization:')

    expect(parsed[3]?.anchorText).toBe('-----BEGIN RSA PRIVATE KEY-----')
    expect(parsed[3]?.maskedSnippet).toBe('PEM***')
    expect(parsed[4]?.anchorText).toBe('postgres://db.billing.internal')
    expect(parsed[5]?.anchorText).toBe('AWS_SECRET_ACCESS_KEY')
  })

  it('scanDeterministicWarnings、mergeSecretWarnings、formatNumberedContent 与 buildExtractCredentialProposal 协同准确', () => {
    const rawToken = ['sk', 'proj', '9876543210abcdefghijklmno'].join('-')
    const content = [
      '## 生产配置',
      `DATABASE_URL=postgres://svc:ProdDbPass8899@db.orders.internal:5432/orders`,
      `OPENAI_API_KEY=${rawToken}`,
      '内部自定义口令：AlphaBravoCharlie9988',
    ].join('\n')

    expect(formatNumberedContent('a\r\nb')).toBe('1| a\n2| b')

    const detZh = scanDeterministicWarnings(content, 'zh-CN')
    const detEn = scanDeterministicWarnings(content, 'en')
    expect(detZh.length).toBeGreaterThanOrEqual(2)
    expect(detZh[0]?.credentialKind).toBe('database')
    expect(detZh[0]?.lineStart).toBe(2)
    expect(detZh[0]?.source).toBe('deterministic')
    expect(detEn.every((w) => !/[\u4e00-\u9fff]/.test(w.label))).toBe(true)

    // LLM 返回一个与确定性命中重叠的更优 slug，以及一条确定性未命中的补充告警（缺行号，应自动回填行号且零明文）
    const llmWarnings: DreamSecretWarning[] = [
      {
        label: 'OpenAI 支付服务密钥',
        credentialKind: 'api',
        suggestedSlug: 'orders-openai-api',
        location: '## 生产配置',
        lineStart: 3,
        lineEnd: 3,
        anchorText: 'OPENAI_API_KEY',
        maskedSnippet: 'sk-p***',
        source: 'llm',
      },
      {
        label: '自定义内部口令',
        location: '## 生产配置',
        anchorText: '内部自定义口令',
        maskedSnippet: 'Alp***',
        source: 'llm',
      },
    ]

    const merged = mergeSecretWarnings(detZh, llmWarnings, content)
    const serialized = JSON.stringify(merged)
    expect(serialized).not.toContain('ProdDbPass8899')
    expect(serialized).not.toContain(rawToken)
    expect(serialized).not.toContain('AlphaBravoCharlie9988')

    // 重叠项被去重且保留确定性来源，同时补充的非重叠 LLM 项被回填精确行号
    expect(merged).toHaveLength(3)
    expect(merged[0]?.source).toBe('deterministic')
    expect(merged[1]?.source).toBe('deterministic')
    expect(merged[2]?.label).toBe('自定义内部口令')
    expect(merged[2]?.lineStart).toBe(4)
    expect(merged[2]?.lineEnd).toBe(4)
    expect(merged[2]?.source).toBe('llm')

    // 若确定性命中是通用兜底 slug，重叠 LLM 项提供更具体 slug 时会增强 deterministic 项
    const genericDet: DreamSecretWarning[] = [
      {
        label: '凭据值',
        credentialKind: 'secret',
        suggestedSlug: 'service-cred',
        lineStart: 5,
        lineEnd: 5,
        anchorText: 'SECRET_TOKEN',
        maskedSnippet: 'abc***',
        source: 'deterministic',
      },
    ]
    const enrichedMerged = mergeSecretWarnings(genericDet, [
      {
        label: 'Stripe 签名密钥',
        credentialKind: 'api',
        suggestedSlug: 'stripe-webhook',
        lineStart: 5,
        lineEnd: 5,
        anchorText: 'SECRET_TOKEN',
        maskedSnippet: 'abc***',
        source: 'llm',
      },
    ])
    expect(enrichedMerged).toHaveLength(1)
    expect(enrichedMerged[0]?.suggestedSlug).toBe('stripe-webhook')
    expect(enrichedMerged[0]?.label).toBe('Stripe 签名密钥')
    expect(enrichedMerged[0]?.source).toBe('deterministic')

    const propZh = buildExtractCredentialProposal(
      { id: '10000000-0000-4000-8000-000000000001', version: 3 },
      merged,
      'zh-CN',
    )
    expect(propZh.kind).toBe('extract_credential')
    expect(propZh.entryIds).toEqual(['10000000-0000-4000-8000-000000000001'])
    expect(propZh.entryVersions).toEqual([3])
    expect(propZh.fingerprint).toBe('extract_credential:10000000-0000-4000-8000-000000000001')
    expect(propZh.reason).toContain('3')

    const propEn = buildExtractCredentialProposal(
      { id: '10000000-0000-4000-8000-000000000001', version: 3 },
      detEn,
      'en',
    )
    expect(propEn.reason).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('evaluateTidyResponse 透传 locale 并在 needed=false 时保留 secrets_only 告警；evaluateDreamResponse 拦截伪造 extract_credential', () => {
    const item = makePromptItem()
    const unclosedPem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA1234567890abcdef'

    const secretsOnlyEn = evaluateTidyResponse(
      JSON.stringify({
        needed: false,
        secret_warnings: [
          {
            label: 'SSH private key',
            credential_kind: 'ssh',
            suggested_slug: 'deploy-ssh',
            masked_snippet: unclosedPem,
          },
        ],
      }),
      item,
      'en',
    )
    expect(secretsOnlyEn.status).toBe('secrets_only')
    if (secretsOnlyEn.status === 'secrets_only') {
      expect(secretsOnlyEn.secretWarnings[0]?.maskedSnippet).toBe('PEM***')
      expect(secretsOnlyEn.secretWarnings[0]?.credentialKind).toBe('ssh')
      expect(secretsOnlyEn.secretWarnings[0]?.source).toBe('llm')
    }

    const unchangedWithSecrets = evaluateTidyResponse(
      JSON.stringify({
        needed: true,
        title: item.title,
        summary: item.summary,
        content: null,
        secret_warnings: [{ label: '登录密码', credential_kind: 'login', masked_snippet: 'ab***' }],
      }),
      item,
      'zh-CN',
    )
    expect(unchangedWithSecrets.status).toBe('secrets_only')

    const forgedExtract = evaluateDreamResponse(
      JSON.stringify({
        suggestions: [
          {
            kind: 'extract_credential',
            target_short_ids: [item.shortId],
            reason: '模型尝试伪造',
          },
        ],
      }),
      new Map([[item.shortId, item]]),
    )
    expect(forgedExtract).toEqual({ status: 'ok', proposals: [] })
  })

  it('reviseSuggestion 拒绝 extract_credential 并按修订后正文重算 secretWarnings', () => {
    expect(isRevisableDreamKind('extract_credential')).toBe(false)

    const rawToken = ['sk', 'proj', '55556666777788889999abcdef'].join('-')
    const baseEntry: ReviseSourceEntry = {
      id: '10000000-0000-4000-8000-000000000001',
      shortId: 'm-234abc',
      kind: 'entry',
      title: '接口配置',
      summary: '接口调用说明。',
      content: `OPENAI_API_KEY=${rawToken}`,
      disclosure: null,
      bootMode: 'none',
      isPinned: false,
      envs: [],
      realms: ['work'],
      projects: ['kioku'],
      runtimes: [],
      topics: ['api'],
      deviceKey: null,
    }
    const ctx: ReviseContext = {
      kind: 'tidy',
      reason: '规范整理',
      keepId: null,
      baseEntry,
      sourceEntries: [baseEntry],
      currentDraft: {
        title: baseEntry.title,
        summary: baseEntry.summary,
        content: baseEntry.content,
        disclosure: null,
        changeSummary: null,
        topics: ['api'],
        envs: [],
        realms: ['work'],
        projects: ['kioku'],
        runtimes: [],
        bootMode: 'none',
      },
      existingSecretWarnings: [
        {
          label: '旧版内部口令',
          location: '## 备注',
          anchorText: 'OLD_INTERNAL_PASS',
          maskedSnippet: 'old***',
          source: 'llm',
        },
      ],
      instruction: '保留正文',
    }

    // 修订后仍含明文密钥：应自动检出确定性告警，并剔除正文里已不存在的旧 LLM 告警
    const stillHasSecret = buildRevisedSuggestionResult(ctx, {
      proposedTitle: null,
      proposedSummary: undefined,
      proposedContent: `## 接口\nOPENAI_API_KEY=${rawToken}`,
      proposedDisclosure: undefined,
      proposedChangeSummary: '整理小节',
      proposedTopics: null,
      proposedEnvs: null,
      proposedRealms: null,
      proposedProjects: null,
      proposedRuntimes: null,
      proposedBootMode: null,
      reason: '整理小节标题',
    })
    expect(stillHasSecret.secretWarnings?.length).toBe(1)
    expect(stillHasSecret.secretWarnings?.[0]?.credentialKind).toBe('api')
    expect(stillHasSecret.secretWarnings?.[0]?.source).toBe('deterministic')

    // 修订后替换为凭据占位符：告警自动清空
    const cleaned = buildRevisedSuggestionResult(ctx, {
      proposedTitle: null,
      proposedSummary: undefined,
      proposedContent: '## 接口\nOPENAI_API_KEY={{cred:openai-api}}',
      proposedDisclosure: undefined,
      proposedChangeSummary: '改用凭据占位符',
      proposedTopics: null,
      proposedEnvs: null,
      proposedRealms: null,
      proposedProjects: null,
      proposedRuntimes: null,
      proposedBootMode: null,
      reason: '替换为托管凭据占位符',
    })
    expect(cleaned.secretWarnings).toBeUndefined()
  })

  it('computeSuggestionSyncState 准确判定 extract_credential 的 fresh / replayable / already_satisfied / target_deleted', () => {
    const rawToken = ['ghp', '1234567890abcdef1234567890abcdef'].join('_')
    const warnings = scanDeterministicWarnings(`GITHUB_TOKEN=${rawToken}`)
    const baseSuggestion = {
      kind: 'extract_credential' as const,
      entryIds: ['10000000-0000-4000-8000-000000000001'],
      entryVersions: [2],
      proposedContent: null,
      proposedSummary: null,
      proposedBootMode: null,
      proposedLinks: null,
      proposedPatch: null,
      archivedNotes: null,
      secretWarnings: warnings,
    }
    const baseEntry = {
      id: '10000000-0000-4000-8000-000000000001',
      shortId: 'm-234abc',
      title: 'GitHub 配置',
      summary: null,
      content: `GITHUB_TOKEN=${rawToken}`,
      bootMode: 'none' as const,
      version: 2,
      deletedAt: null,
    }

    expect(computeSuggestionSyncState(baseSuggestion, new Map([[baseEntry.id, baseEntry]]))).toBe(
      'fresh',
    )

    expect(
      computeSuggestionSyncState(
        baseSuggestion,
        new Map([
          [baseEntry.id, { ...baseEntry, version: 3, content: `说明\nGITHUB_TOKEN=${rawToken}` }],
        ]),
      ),
    ).toBe('replayable')

    expect(
      computeSuggestionSyncState(
        baseSuggestion,
        new Map([
          [
            baseEntry.id,
            { ...baseEntry, version: 3, content: 'GITHUB_TOKEN={{cred:github-token}}' },
          ],
        ]),
      ),
    ).toBe('already_satisfied')

    expect(
      computeSuggestionSyncState(
        baseSuggestion,
        new Map([[baseEntry.id, { ...baseEntry, deletedAt: new Date() }]]),
      ),
    ).toBe('target_deleted')
  })

  it('previewSingleTidy 即使在模型返回 needed=false 时也透传合并后的结构化 secretWarnings', async () => {
    const { previewSingleTidy } = await import('../singleTidy')
    const storeMod = await import('../../models/store')
    const clientMod = await import('../../models/client')
    const rawToken = ['sk', 'proj', '7777888899990000abcdefghij'].join('-')

    const loadSlotsSpy = vi.spyOn(storeMod, 'loadResolvedChatSlots').mockResolvedValueOnce({
      organize: {
        baseUrl: 'http://127.0.0.1:18999/v1',
        model: 'org-model',
        apiKey: null,
        enabled: true,
      },
      fast: null,
    })
    const markSpy = vi.spyOn(storeMod, 'markTidyCheckedVersion').mockResolvedValue(undefined)
    const chatSpy = vi.spyOn(clientMod, 'chatComplete').mockResolvedValueOnce({
      content: JSON.stringify({
        needed: false,
        secret_warnings: [
          {
            label: '自定义后台口令',
            credential_kind: 'login',
            suggested_slug: 'ops-console',
            location: '## 运维',
            anchor_text: '运维口令',
            masked_snippet: 'Ops***',
          },
        ],
      }),
      promptTokens: 50,
      completionTokens: 20,
    })

    const now = new Date('2026-11-28T00:00:00.000Z')
    const entryRow: typeof entries.$inferSelect = {
      id: '10000000-0000-4000-8000-000000000077',
      shortId: 'm-234sec',
      kind: 'entry',
      title: '运维接口配置',
      summary: '记录接口配置。',
      content: `## 运维\nOPENAI_API_KEY=${rawToken}\n运维口令：OpsSecretWord99`,
      disclosure: '排障时查阅',
      isPinned: false,
      bootMode: 'none',
      envs: [],
      realms: ['work'],
      projects: ['kioku'],
      runtimes: [],
      topics: ['ops'],
      deviceKey: null,
      projectSlug: null,
      searchTags: '',
      validTo: null,
      verifiedAt: null,
      lastChangeSummary: null,
      version: 1,
      dreamCheckedVersion: 0,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      fts: null,
    }
    let callIdx = 0
    const fakeDb = {
      transaction: vi.fn(),
      select: () => ({
        from: () => ({
          where: () => {
            callIdx++
            if (callIdx === 1) return { limit: async () => [entryRow] }
            return {
              orderBy: async () => [
                {
                  id: entryRow.id,
                  shortId: entryRow.shortId,
                  title: entryRow.title,
                  realms: entryRow.realms,
                  topics: entryRow.topics,
                  projects: entryRow.projects,
                },
              ],
            }
          },
        }),
      }),
    } as unknown as Db

    try {
      const preview = SingleTidyPreviewResponse.parse(
        await previewSingleTidy(fakeDb, null, entryRow.shortId, { locale: 'zh-CN' }),
      )
      expect(preview.needed).toBe(false)
      expect(preview.secretWarnings?.length).toBe(2)
      expect(preview.secretWarnings?.[0]?.source).toBe('deterministic')
      expect(preview.secretWarnings?.[0]?.credentialKind).toBe('api')
      expect(preview.secretWarnings?.[1]?.source).toBe('llm')
      expect(preview.secretWarnings?.[1]?.lineStart).toBe(3)
      expect(JSON.stringify(preview.secretWarnings)).not.toContain(rawToken)
      expect(JSON.stringify(preview.secretWarnings)).not.toContain('OpsSecretWord99')
      expect(markSpy).not.toHaveBeenCalled()
    } finally {
      loadSlotsSpy.mockRestore()
      markSpy.mockRestore()
      chatSpy.mockRestore()
    }
  })

  it('零明文对抗防护：拦截短纯小写口令、分段十六进制令牌、含数字短口令，并在 mergeSecretWarnings 按正文密文全字段清洗', () => {
    const dottedToken = 'sg.9a8b7c6d5e4f.3a2b1c0d9e8f' // gitleaks:allow
    const parsed = parseSecretWarnings([
      {
        label: '独立口令',
        masked_snippet: 'opensesame',
      },
      {
        label: '带键名口令',
        masked_snippet: 'password: opensesame',
      },
      {
        label: '冒号绕过测试',
        masked_snippet: 'opensesame:',
      },
      {
        label: `第三方令牌 ${dottedToken}`,
        location: `## 邮件发送 ${dottedToken}`,
        anchor_text: dottedToken,
        suggested_slug: dottedToken,
        masked_snippet: dottedToken,
      },
      {
        label: '内部密码 mysecret99',
        location: '## 管理后台 mysecret99（OAuth2 / m-234abc）',
        anchor_text: 'mysecret99',
        suggested_slug: 'mysecret99',
        masked_snippet: 'mysecret99',
      },
    ])

    const serialized = JSON.stringify(parsed)
    expect(serialized).not.toContain('opensesame')
    expect(serialized).not.toContain(dottedToken)
    expect(serialized).not.toContain('9a8b7c6d5e4f')
    expect(serialized).not.toContain('3a2b1c0d9e8f')
    expect(serialized).not.toContain('mysecret99')

    expect(parsed[0]?.maskedSnippet).toBe('ope***')
    expect(parsed[1]?.maskedSnippet).toBe('password: ope***')
    expect(parsed[2]?.maskedSnippet).toBe('ope***')
    expect(parsed[3]?.anchorText).toBeUndefined()
    expect(parsed[3]?.suggestedSlug).toBeUndefined()
    expect(parsed[4]?.label).toBe('内部密码 mys***')
    expect(parsed[4]?.location).toContain('OAuth2')
    expect(parsed[4]?.location).toContain('m-234abc')
    expect(parsed[4]?.location).toContain('mys***')
    expect(parsed[4]?.anchorText).toBeUndefined()
    expect(parsed[4]?.suggestedSlug).toBeUndefined()
    expect(parsed[4]?.maskedSnippet).toBe('mys***')

    // mergeSecretWarnings 在提供正文时，自动抽取正文真实密文并对全部 LLM 告警字段做字面量清洗
    const contentWithSecrets = [
      '## 内部工具',
      '- 密码：opensesame',
      '- token: mysecret99',
      '',
      '## 其他小节',
      '- 备注行',
      '',
      '- 独立提示',
    ].join('\n')
    const det = scanDeterministicWarnings(contentWithSecrets, 'zh-CN')
    const leakyLlm: DreamSecretWarning[] = [
      {
        label: '自定义口令 opensesame',
        location: '## 其他小节 mysecret99',
        anchorText: '备注行 opensesame',
        maskedSnippet: 'opensesame',
        suggestedSlug: 'prod-opensesame',
        lineStart: 6,
        lineEnd: 6,
        source: 'llm',
      },
      {
        label: '独立口令 mysecret99',
        location: '## 其他小节',
        anchorText: '独立提示 mysecret99',
        maskedSnippet: 'zzz***',
        suggestedSlug: 'mysecret99',
        lineStart: 8,
        lineEnd: 8,
        source: 'llm',
      },
    ]
    const merged = mergeSecretWarnings(det, leakyLlm, contentWithSecrets)
    const mergedSerialized = JSON.stringify(merged)
    expect(mergedSerialized).not.toContain('opensesame')
    expect(mergedSerialized).not.toContain('mysecret99')
    const llmItems = merged.filter((w) => w.source === 'llm')
    expect(llmItems).toHaveLength(2)
    expect(llmItems[0]?.label).toBe('自定义口令 ***')
    expect(llmItems[0]?.location).toBe('## 其他小节 ***')
    expect(llmItems[0]?.anchorText).toBe('备注行')
    expect(llmItems[0]?.maskedSnippet).toBe('ope***')
    expect(llmItems[0]?.suggestedSlug ?? '').not.toContain('opensesame')
    expect(llmItems[1]?.label).toBe('独立口令 ***')
    expect(llmItems[1]?.anchorText).toBe('独立提示')
    expect(llmItems[1]?.suggestedSlug).toBe('service-cred')
  })

  it('EntryService.applySingleTidy 暂存至整理时保留有效确定性 maskedSnippet 且仍清洗非信任明文', async () => {
    const now = new Date('2026-11-28T00:00:00.000Z')
    const rawApiKey = ['sk', 'proj', '1234567890abcdef123456'].join('-')
    const rawDb = 'postgres://appuser:TestDbPass_9921@192.0.2.24:5432/appdb'
    const entryContent = `## 配置\nDATABASE_URL=${rawDb}\nOPENAI_API_KEY=${rawApiKey}\n`
    const entryRow: typeof entries.$inferSelect = {
      id: '10000000-0000-4000-8000-000000000088',
      shortId: 'm-234det',
      kind: 'entry',
      title: '连接与密钥',
      summary: '服务配置',
      content: entryContent,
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
      searchTags: '',
      validTo: null,
      verifiedAt: null,
      lastChangeSummary: null,
      version: 1,
      dreamCheckedVersion: 0,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      fts: null,
    }

    let capturedWarnings: DreamSecretWarning[] | null = null
    const tx = {
      execute: async () => [{ micros: String(BigInt(now.getTime()) * 1000n) }],
      update: () => ({ set: () => ({ where: async () => [] }) }),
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
            capturedWarnings = (vals.secretWarnings as DreamSecretWarning[] | null) ?? null
          }
          return {
            onConflictDoUpdate: () => ({
              returning: async () => [{ id: '20000000-0000-4000-8000-000000000088' }],
            }),
          }
        },
      }),
    }
    const fakeDb = {
      transaction: async <T>(fn: (t: unknown) => Promise<T>) => fn(tx),
    } as unknown as Db
    const svc = new EntryService(fakeDb, null, {} as CredentialService, null)
    const previewWarnings = scanDeterministicWarnings(entryContent, 'zh-CN')

    await svc.applySingleTidy(
      { kind: 'console', accountId: 'acc', sessionId: 'sess' },
      entryRow.shortId,
      {
        expectedVersion: 1,
        title: entryRow.title,
        summary: entryRow.summary ?? '',
        content: entryContent,
        stageToInbox: true,
        secretWarnings: [
          ...previewWarnings,
          {
            label: `补充口令 mysecret99`,
            location: '## 备注',
            maskedSnippet: 'opensesame',
            source: 'llm',
          },
        ],
      },
    )

    expect(capturedWarnings).not.toBeNull()
    const serialized = JSON.stringify(capturedWarnings)
    expect(serialized).not.toContain('TestDbPass_9921')
    expect(serialized).not.toContain(rawApiKey)
    expect(serialized).not.toContain('mysecret99')
    expect(serialized).not.toContain('opensesame')
    expect(capturedWarnings![0]?.maskedSnippet).toBe('postgres://appuser:***@192.0.2.24:5432')
    expect(capturedWarnings![1]?.maskedSnippet).toBe('sk-pro…3456')
    expect(capturedWarnings![2]?.label).toBe('补充口令 mys***')
    expect(capturedWarnings![2]?.maskedSnippet).toBe('ope***')
  })
})
