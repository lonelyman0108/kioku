import type {
  CredentialMeta,
  EntryBrowseResponse,
  EntryDetailResponse,
  EntryHistoryResponse,
  Locale,
} from '@kioku/contracts'
import { describe, expect, it, vi } from 'vitest'

import type { CredentialService } from '../../credential/service'
import type { Db } from '../../db/client'
import type { Deps, KeyPrincipal } from '../../http/env'
import { getGuidance } from '../../lifecycle/lifecycle'
import type { EntryService } from '../../memory/service'
import {
  formatBrowseResponse,
  formatCredentialMetadataList,
  formatEntryDetail,
  formatEntryHistory,
  getToolInternalError,
} from '../format'
import { handleMcpRequest } from '../server'

const EXPECTED_TOOL_NAMES = [
  'kioku_boot',
  'kioku_search',
  'kioku_get',
  'kioku_history',
  'kioku_browse',
  'kioku_create',
  'kioku_update',
  'kioku_delete',
  'kioku_list_credentials',
]

function makeKey(overrides: Partial<KeyPrincipal> = {}): KeyPrincipal {
  return {
    kind: 'key',
    keyId: '00000000-0000-4000-8000-000000000010',
    name: 'Test Key',
    prefix: 'kk_test0001',
    runtimeFamily: 'claudecode',
    envs: ['mac'],
    allowedRealms: ['work'],
    focusRealms: ['work'],
    canWrite: true,
    canResolveCredentials: true,
    ...overrides,
  }
}

async function callMcp(
  method: string,
  params: Record<string, unknown>,
  locale: Locale,
  options: {
    key?: KeyPrincipal
    db?: Db
    entries?: Partial<EntryService>
    credentials?: Partial<CredentialService>
  } = {},
) {
  const req = new Request('http://127.0.0.1/v1/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const res = await handleMcpRequest(
    { db: (options.db ?? {}) as never, masterKey: null } as unknown as Deps,
    options.key ?? makeKey(),
    (options.entries ?? {}) as EntryService,
    (options.credentials ?? {}) as CredentialService,
    req,
    locale,
  )
  const text = await res.text()
  const jsonText = text.startsWith('event:')
    ? (text
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => l.slice(6))
        .pop() ?? '{}')
    : text
  return { status: res.status, body: JSON.parse(jsonText) as Record<string, unknown> }
}

const SAMPLE_DETAIL: EntryDetailResponse = {
  entry: {
    id: '00000000-0000-4000-8000-000000000101',
    shortId: 'm-234abc',
    kind: 'entry',
    title: 'Deploy checklist',
    summary: 'Always run migrations before restarting workers.',
    content: '## Steps\n- Run migration\n- Check {{cred:deploy-token}} and [[m-234xyz]]',
    disclosure: 'Before releasing to production',
    isPinned: false,
    bootMode: 'index',
    envs: ['linux'],
    realms: ['work'],
    projects: ['kioku'],
    runtimes: ['claudecode'],
    topics: ['deploy'],
    deviceKey: null,
    projectSlug: 'kioku',
    validTo: null,
    verifiedAt: '2026-10-12T00:00:00.000Z',
    lastChangeSummary: 'Added worker drain step',
    version: 3,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-12T00:00:00.000Z',
    deletedAt: null,
  },
  outboundLinks: [
    { shortId: 'm-234xyz', title: 'Rollback guide', kind: 'entry', direction: 'outgoing' },
  ],
  backlinks: [
    { shortId: 'm-234def', title: 'Release runbook', kind: 'entry', direction: 'incoming' },
  ],
  credentialRefs: [{ slug: 'deploy-token', field: null, available: true, label: 'Deploy Token' }],
  recentHistory: [
    {
      id: 12,
      eventType: 'update',
      version: 3,
      actor: 'mcp',
      changeSummary: 'Added worker drain step',
      createdAt: '2026-10-12T00:00:00.000Z',
    },
    {
      id: 11,
      eventType: 'create',
      version: 1,
      actor: 'mcp',
      changeSummary: null,
      createdAt: '2026-10-01T00:00:00.000Z',
    },
  ],
  warnings: [
    {
      code: 'pinned_missing_summary',
      message: '最多 80 个字符',
    },
  ],
}

describe('MCP 三语本地化支持', () => {
  it('initialize 与 tools/list 按 zh-CN / zh-TW / en 返回本地化说明与参数描述，且工具名不变', async () => {
    const toolDescsByLocale: Record<Locale, Map<string, string>> = {
      'zh-CN': new Map(),
      'zh-TW': new Map(),
      en: new Map(),
    }

    for (const locale of ['zh-CN', 'zh-TW', 'en'] as const) {
      const init = await callMcp(
        'initialize',
        {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' },
        },
        locale,
      )
      expect(init.status).toBe(200)
      const initResult = init.body.result as { instructions?: string }
      expect(initResult.instructions).toBe(getGuidance(locale))

      const listed = await callMcp('tools/list', {}, locale)
      expect(listed.status).toBe(200)
      const tools = (
        listed.body.result as {
          tools: {
            name: string
            description?: string
            inputSchema?: { properties?: Record<string, { description?: string }> }
          }[]
        }
      ).tools
      expect(tools.map((tool) => tool.name)).toEqual(EXPECTED_TOOL_NAMES)

      for (const tool of tools) {
        expect(tool.description?.trim().length).toBeGreaterThan(10)
        toolDescsByLocale[locale].set(tool.name, tool.description ?? '')
        if (tool.name === 'kioku_search') {
          expect(tool.description).toContain('hybrid')
          expect(tool.description).toContain('exact')
          expect(tool.description).toContain('m-xxxxxx')
          expect(tool.inputSchema?.properties?.mode?.description).toBeTruthy()
          expect(tool.inputSchema?.properties?.offset?.description).toBeTruthy()
        }
        if (tool.name === 'kioku_create' || tool.name === 'kioku_update') {
          expect(tool.description).toContain('[[m-xxxxxx]]')
        }
        if (locale === 'en') {
          expect(tool.description).not.toMatch(/[\u4e00-\u9fff]/)
          for (const prop of Object.values(tool.inputSchema?.properties ?? {})) {
            if (prop.description) {
              expect(prop.description).not.toMatch(/[\u4e00-\u9fff]/)
            }
          }
        }
      }
    }

    for (const name of EXPECTED_TOOL_NAMES) {
      const cn = toolDescsByLocale['zh-CN'].get(name)!
      const tw = toolDescsByLocale['zh-TW'].get(name)!
      const en = toolDescsByLocale.en.get(name)!
      expect(en).not.toBe(cn)
      expect(tw).not.toBe(en)
      expect(tw).not.toBe(cn)
    }
  })

  it('tools/call 输入校验与内部异常按 locale 输出本地化错误并保持 structuredContent 键不变', async () => {
    for (const [locale, expectedFragment] of [
      ['zh-CN', 'title：标题不能为空'],
      ['zh-TW', 'title：標題不可為空'],
      ['en', 'title: Title cannot be empty'],
    ] as const) {
      const res = await callMcp(
        'tools/call',
        { name: 'kioku_create', arguments: { title: '   ', content: 'Body' } },
        locale,
      )
      const result = res.body.result as {
        isError?: boolean
        content: { text: string }[]
        structuredContent?: Record<string, unknown>
      }
      expect(result.isError).toBe(true)
      expect(result.content[0]?.text).toContain(expectedFragment)
      expect(result.structuredContent).toMatchObject({ status: 400 })
    }

    const unexpected = await callMcp(
      'tools/call',
      { name: 'kioku_get', arguments: { id: 'm-234abc' } },
      'en',
      {
        entries: {
          get: vi.fn().mockRejectedValue(new Error('secret db failure')),
        },
      },
    )
    const errResult = unexpected.body.result as { isError?: boolean; content: { text: string }[] }
    expect(errResult.isError).toBe(true)
    expect(errResult.content[0]?.text).toBe(getToolInternalError('en'))
    expect(errResult.content[0]?.text).not.toContain('secret db failure')
    expect(getToolInternalError('zh-CN')).toBe('服务内部错误，请稍后重试')
    expect(getToolInternalError('zh-TW')).toBe('服務內部錯誤，請稍後重試')
  })

  it('formatEntryDetail / formatEntryHistory / formatBrowseResponse / formatCredentialMetadataList 三语输出完整且英文无残留中文', () => {
    const history: EntryHistoryResponse = {
      items: [
        {
          id: 12,
          eventType: 'update',
          version: 3,
          actor: 'mcp',
          changeSummary: 'Added worker drain step',
          createdAt: '2026-10-12T00:00:00.000Z',
          snapshot: {
            kind: 'entry',
            title: 'Deploy checklist',
            content: '## Steps\n- Run migration',
            summary: 'Run migrations first.',
            disclosure: null,
            isPinned: false,
            bootMode: 'index',
            envs: ['linux'],
            realms: ['work'],
            projects: ['kioku'],
            runtimes: [],
            topics: ['deploy'],
            validTo: null,
            version: 3,
          },
        },
      ],
    }
    const browse: EntryBrowseResponse = {
      groupBy: 'topic',
      groups: [
        {
          key: 'deploy',
          label: 'deploy',
          count: 1,
          items: [
            {
              shortId: 'm-234abc',
              title: 'Deploy checklist',
              kind: 'entry',
              summary: 'Run migrations before restart.',
              disclosure: 'Before release',
              isPinned: false,
              bootMode: 'index',
              envs: ['linux'],
              realms: ['work'],
              projects: ['kioku'],
              runtimes: [],
              topics: ['deploy'],
              updatedAt: '2026-10-12T00:00:00.000Z',
              contentLength: 1400,
            },
          ],
        },
      ],
      truncated: true,
    }
    const creds: CredentialMeta[] = [
      {
        id: '00000000-0000-4000-8000-000000000301',
        slug: 'deploy-token',
        label: 'Deploy Token',
        kind: 'database',
        description: 'Production database credential',
        primaryField: 'password',
        fieldMeta: [
          { name: 'host', secret: false },
          { name: 'password', secret: true },
        ],
        tags: ['db'],
        allowedRealms: ['work'],
        lastUsedAt: null,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-12T00:00:00.000Z',
      },
    ]

    const detailEn = formatEntryDetail(SAMPLE_DETAIL, { locale: 'en' })
    const detailTw = formatEntryDetail(SAMPLE_DETAIL, { locale: 'zh-TW' })
    const detailCn = formatEntryDetail(SAMPLE_DETAIL, { locale: 'zh-CN' })
    expect(detailCn).toContain('类型：正式记忆')
    expect(detailTw).toContain('類型：正式記憶')
    expect(detailEn).toContain('Kind: Formal memory')
    expect(detailEn).toContain('## Linked Memories')
    expect(detailEn).toContain('- Outbound: [[m-234xyz]] Rollback guide')
    expect(detailEn).toContain('- Backlink: [[m-234def]] Release runbook')
    expect(detailEn).toContain('## Referenced Credential Placeholders')
    expect(detailEn).not.toMatch(/[\u4e00-\u9fff]/)

    // 关联记忆 relation 归一化等于目标标题时消重省略括号，语境不同时保留
    const detailWithRelations = formatEntryDetail(
      {
        ...SAMPLE_DETAIL,
        outboundLinks: [
          {
            shortId: 'm-234xyz',
            title: 'Rollback guide',
            kind: 'entry',
            direction: 'outgoing',
            relation: '  rollback   guide ',
          },
          {
            shortId: 'm-234uvw',
            title: 'Canary runbook',
            kind: 'entry',
            direction: 'outgoing',
            relation: 'pre-release check',
          },
        ],
        backlinks: [
          {
            shortId: 'm-234def',
            title: 'Release runbook',
            kind: 'entry',
            direction: 'incoming',
            relation: '  deploy   checklist ',
          },
          {
            shortId: 'm-234ghi',
            title: 'Ops standards',
            kind: 'entry',
            direction: 'incoming',
            relation: 'referenced before cutover',
          },
        ],
      },
      { locale: 'en' },
    )
    expect(detailWithRelations).toContain('- Outbound: [[m-234xyz]] Rollback guide\n')
    expect(detailWithRelations).not.toContain('Rollback guide (')
    expect(detailWithRelations).toContain(
      '- Outbound: [[m-234uvw]] Canary runbook (pre-release check)',
    )
    expect(detailWithRelations).toContain('- Backlink: [[m-234def]] Release runbook\n')
    expect(detailWithRelations).not.toContain('Release runbook (')
    expect(detailWithRelations).toContain(
      '- Backlink: [[m-234ghi]] Ops standards (referenced before cutover)',
    )

    const historyEn = formatEntryHistory('m-234abc', history, undefined, 'en')
    const historyTw = formatEntryHistory('m-234abc', history, undefined, 'zh-TW')
    const snapshotEn = formatEntryHistory('m-234abc', history, 3, 'en')
    expect(historyTw).toContain('變更歷史')
    expect(historyEn).toContain('Change History')
    expect(snapshotEn).toContain('# m-234abc · Version')
    expect(snapshotEn).toContain('Change note: Added worker drain step')
    expect(historyEn).not.toMatch(/[\u4e00-\u9fff]/)
    expect(snapshotEn).not.toMatch(/[\u4e00-\u9fff]/)

    const browseEn = formatBrowseResponse(browse, 'en')
    const browseTw = formatBrowseResponse(browse, 'zh-TW')
    expect(browseTw).toContain('結果已截斷')
    expect(browseEn).toContain('[index pinned]')
    expect(browseEn).not.toMatch(/[\u4e00-\u9fff]/)

    const credsEn = formatCredentialMetadataList(creds, 'en')
    const credsTw = formatCredentialMetadataList(creds, 'zh-TW')
    expect(credsTw).toContain('可用憑證清單')
    expect(credsEn).toContain('Available Credentials (Metadata Only)')
    expect(credsEn).toContain('- `deploy-token` (Deploy Token) [realms: work] [tags: db]')
    expect(credsEn).not.toContain('Database')
    expect(credsEn).not.toContain('Single secret')
    expect(credsEn).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('按 API Key 的 canWrite 与 canResolveCredentials 权限动态裁剪 MCP 工具、instructions 与 kioku_boot 引导', async () => {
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

    const cases = [
      {
        label: '可写但无凭据权限',
        key: makeKey({ canWrite: true, canResolveCredentials: false, runtimeFamily: 'hob' }),
        expectedTools: [
          'kioku_boot',
          'kioku_search',
          'kioku_get',
          'kioku_history',
          'kioku_browse',
          'kioku_create',
          'kioku_update',
          'kioku_delete',
        ],
        forbiddenCalls: ['kioku_list_credentials'],
      },
      {
        label: '只读但有凭据权限',
        key: makeKey({ canWrite: false, canResolveCredentials: true, runtimeFamily: 'hob' }),
        expectedTools: [
          'kioku_boot',
          'kioku_search',
          'kioku_get',
          'kioku_history',
          'kioku_browse',
          'kioku_list_credentials',
        ],
        forbiddenCalls: ['kioku_create', 'kioku_update', 'kioku_delete'],
      },
      {
        label: '只读且无凭据权限',
        key: makeKey({ canWrite: false, canResolveCredentials: false, runtimeFamily: 'hob' }),
        expectedTools: ['kioku_boot', 'kioku_search', 'kioku_get', 'kioku_history', 'kioku_browse'],
        forbiddenCalls: ['kioku_create', 'kioku_update', 'kioku_delete', 'kioku_list_credentials'],
      },
    ] as const

    for (const tc of cases) {
      const expectedGuidance = getGuidance('en', {
        canWrite: tc.key.canWrite,
        canResolveCredentials: tc.key.canResolveCredentials,
      })

      const init = await callMcp(
        'initialize',
        {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'hob-test', version: '1.0.0' },
        },
        'en',
        { key: tc.key },
      )
      expect(init.status, tc.label).toBe(200)
      expect((init.body.result as { instructions?: string }).instructions, tc.label).toBe(
        expectedGuidance,
      )

      const listed = await callMcp('tools/list', {}, 'en', { key: tc.key })
      expect(listed.status, tc.label).toBe(200)
      const toolNames = (listed.body.result as { tools: { name: string }[] }).tools.map(
        (tool) => tool.name,
      )
      expect(toolNames, tc.label).toEqual(tc.expectedTools)

      const bootCall = await callMcp('tools/call', { name: 'kioku_boot', arguments: {} }, 'en', {
        key: tc.key,
        db: emptyDb,
      })
      expect(bootCall.status, tc.label).toBe(200)
      const bootText = (bootCall.body.result as { content: { text: string }[] }).content[0]?.text
      expect(bootText, tc.label).toBe(expectedGuidance)

      for (const toolName of tc.forbiddenCalls) {
        const denied = await callMcp('tools/call', { name: toolName, arguments: {} }, 'en', {
          key: tc.key,
          db: emptyDb,
        })
        const deniedResult = denied.body.result as {
          isError?: boolean
          content?: { text: string }[]
        }
        expect(deniedResult.isError, `${tc.label}: ${toolName}`).toBe(true)
        expect(deniedResult.content?.[0]?.text, `${tc.label}: ${toolName}`).toContain(
          `Tool ${toolName} not found`,
        )
      }
    }
  })
})
