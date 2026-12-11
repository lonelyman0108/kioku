import type { BootResponse, RecallCandidate, RecentEntry } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import type { CredentialService } from '../../credential/service'
import type { Deps, KeyPrincipal } from '../../http/env'
import { resolveRequestLocale, SERVER_MESSAGES, type ServerMessageKey } from '../../i18n'
import { getGuidance, isTrivialRecallPrompt } from '../../lifecycle/lifecycle'
import { handleMcpRequest } from '../../mcp/server'
import type { EntryService } from '../../memory/service'
import {
  BOOT_SUMMARY_CONTENT_MAX_CHARS,
  bootEntryChars,
  bootHeading,
  formatBootBlock,
  formatRecentBlock,
  formatSummaryBlock,
} from '../boot'
import { formatRecallBlock, RECALL_LONG_ENTRY_CHARS } from '../recall'

describe('生命周期引导、MCP 工具描述与在场文本的短 ID / 场景露出', () => {
  it('getGuidance 保持精简并涵盖单机边界写入规范、凭据守则与主对话顺口纠偏指引', () => {
    const cnGuidance = getGuidance('zh-CN')
    expect(cnGuidance.length).toBeLessThanOrEqual(440)
    expect(cnGuidance).toContain('单机专属配置')
    expect(cnGuidance).toContain('适用机器和前提')
    expect(cnGuidance).toContain('避免泛化为全局规则')
    expect(cnGuidance).toContain('主对话纠偏')
    expect(cnGuidance).toContain('kioku_get')
    expect(cnGuidance).toContain('kioku_update')
    expect(cnGuidance).toContain('patch')
    expect(cnGuidance).toContain('change_summary')
    expect(cnGuidance).toContain('view="outline"')
    expect(cnGuidance).toContain('kioku_list_credentials')
    expect(cnGuidance).toContain('kioku run -e VAR=<标识> -- <命令>')
    expect(cnGuidance).toContain('查历史决定、约定或偏好')
    expect(cnGuidance).toContain('主动记与边界')
    expect(cnGuidance).toContain('跨会话')
    expect(cnGuidance).toContain('当场')
    expect(cnGuidance).toContain('禁明文写秘密')
    expect(cnGuidance).toContain('地址/端口/角色')
    expect(cnGuidance).toContain('.env')
    expect(cnGuidance).toContain('只维护现行状态')
    expect(cnGuidance).toContain('过渡语')
    expect(cnGuidance).toContain('变更只写 change_summary')
    expect(cnGuidance).toContain('[[m-xxxxxx]]')

    const cnRevealGuidance = getGuidance('zh-CN', {
      canRevealCredentials: true,
      runtimeFamily: 'agy',
    })
    expect(cnRevealGuidance.length).toBeLessThanOrEqual(480)
    expect(cnRevealGuidance).toContain('kioku_reveal_credential')

    const twGuidance = getGuidance('zh-TW')
    expect(twGuidance.length).toBeLessThanOrEqual(440)
    expect(twGuidance).toContain('查歷史決定、約定或偏好')
    expect(twGuidance).toContain('主動記與邊界')
    expect(twGuidance).toContain('跨工作階段')
    expect(twGuidance).toContain('當場')
    expect(twGuidance).toContain('禁明文寫秘密')
    expect(twGuidance).toContain('位址/連接埠/角色')
    expect(twGuidance).toContain('.env')
    expect(twGuidance).toContain('用 `kioku run -e VAR=<識別碼> -- <命令>`')
    expect(twGuidance).toContain('只維護現行狀態')
    expect(twGuidance).toContain('過渡語')
    expect(twGuidance).toContain('變更只寫 change_summary')
    expect(twGuidance).toContain('[[m-xxxxxx]]')

    const twRevealGuidance = getGuidance('zh-TW', {
      canRevealCredentials: true,
      runtimeFamily: 'agy',
    })
    expect(twRevealGuidance.length).toBeLessThanOrEqual(480)
    expect(twRevealGuidance).toContain('kioku_reveal_credential')

    const enGuidance = getGuidance('en')
    expect(enGuidance).toContain('past decisions, conventions, or preferences')
    expect(enGuidance).toContain('cross-session')
    expect(enGuidance).toContain('right away')
    expect(enGuidance).toContain('current state only')
    expect(enGuidance).toContain('transition phrasing')
    expect(enGuidance).toContain('change_summary')
    expect(enGuidance).toContain('[[m-xxxxxx]]')
    expect(enGuidance).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('formatBootBlock、formatRecentBlock 与 formatRecallBlock 清晰露出短 ID 与四维场景标签', () => {
    const boot: BootResponse = {
      entries: [
        {
          shortId: 'm-234abc',
          title: '本机代理端口约定',
          kind: 'entry',
          bootMode: 'full',
          bucket: 'context',
          content: '仅限 home-24 本机使用 7890 端口。',
          envs: ['home-24'],
          realms: ['work'],
          projects: ['kioku'],
          runtimes: ['claudecode'],
          updatedAt: '2026-10-05T10:00:00Z',
          version: 12,
          lastChangeSummary: '收紧至 home-24 单机',
        },
        {
          shortId: 'm-345bcd',
          title: '全局协作铁律',
          kind: 'entry',
          bootMode: 'full',
          bucket: 'global',
          content: '回复保持简洁直接。',
          envs: [],
          realms: [],
          projects: [],
          runtimes: [],
          updatedAt: '2026-10-05T10:00:00Z',
        },
      ],
      episodes: [],
      omitted: ['m-456cde'],
      omittedItems: [
        {
          shortId: 'm-456cde',
          title: '家宽网络拓扑参考',
          bootMode: 'index',
          reason: 'index',
          summary: '记录 home-24 与旁路由分流规则。',
          envs: ['home-24'],
          realms: ['personal'],
          projects: [],
          runtimes: [],
          updatedAt: '2026-10-05T10:00:00Z',
          charCount: 2_400,
        },
      ],
    }

    const renderedBoot = formatBootBlock(boot, getGuidance('zh-CN'))
    expect(renderedBoot).toContain(
      '## 本机代理端口约定 (m-234abc) [kioku, home-24, work, claudecode] · 更新 2026-10-05（v12：收紧至 home-24 单机）',
    )
    expect(renderedBoot).toContain('## 全局协作铁律 (m-345bcd) · 更新 2026-10-05')
    expect(renderedBoot).toContain(
      '- m-456cde「家宽网络拓扑参考」 [home-24, personal] · 更新 2026-10-05 — 记录 home-24 与旁路由分流规则。（约 2.4k 字）',
    )

    // 字符预算计算把场景标签长度一并计入，与实际渲染长度一致
    const scopedEntry = boot.entries[0]!
    const plainChars = bootEntryChars(
      bootHeading(scopedEntry.shortId, scopedEntry.title),
      scopedEntry.content,
      {
        updatedAt: scopedEntry.updatedAt,
        version: scopedEntry.version,
        lastChangeSummary: scopedEntry.lastChangeSummary,
      },
    )
    const scopedChars = bootEntryChars(
      bootHeading(scopedEntry.shortId, scopedEntry.title),
      scopedEntry.content,
      scopedEntry,
    )
    expect(scopedChars - plainChars).toBe(' [kioku, home-24, work, claudecode]'.length)

    const recent: RecentEntry[] = [
      {
        shortId: 'm-567def',
        title: '调试端口配置',
        isPinned: false,
        summary: '仅 home-24 使用 55432 端口。',
        disclosure: null,
        envs: ['home-24'],
        projects: ['kioku'],
        realms: [],
        runtimes: [],
        updatedAt: '2026-10-05T10:00:00Z',
      },
    ]
    expect(formatRecentBlock(recent)).toContain(
      '- 调试端口配置 (m-567def) [kioku, home-24]（更新于 2026-10-05）',
    )

    const candidates: RecallCandidate[] = [
      {
        entryId: '00000000-0000-4000-8000-000000000009',
        shortId: 'm-678efg',
        title: '本机代理设置',
        kind: 'entry',
        isPinned: false,
        envs: ['home-24'],
        realms: ['work'],
        projects: ['kioku'],
        runtimes: ['codex'],
        summary: '仅在 home-24 启用 7890 代理。',
        disclosure: null,
        updatedAt: '2026-10-05T10:00:00Z',
        score: 0.86,
        via: ['fulltext'],
        cues: ['环境:home-24'],
      },
    ]
    const recalled = formatRecallBlock(candidates, 'sess-1')
    expect(recalled).toContain(
      '- (0.86) m-678efg「本机代理设置」 [kioku, home-24, work, codex] · 更新 2026-10-05',
    )
    expect(recalled).not.toContain('view="outline"')

    // 长记忆（charCount >= RECALL_LONG_ENTRY_CHARS）标注字数并引导先读大纲，短记忆保持精简无提示
    const longRecall = formatRecallBlock(
      [
        { ...candidates[0]!, charCount: RECALL_LONG_ENTRY_CHARS - 1 },
        {
          ...candidates[0]!,
          entryId: '00000000-0000-4000-8000-000000000010',
          shortId: 'm-789fgh',
          title: '生产排错总览手册',
          charCount: 3_420,
        },
        {
          ...candidates[0]!,
          entryId: '00000000-0000-4000-8000-000000000011',
          shortId: 'm-890ghi',
          title: '边界长度手册',
          charCount: RECALL_LONG_ENTRY_CHARS,
        },
      ],
      'sess-2',
    )
    const recallLines = longRecall.split('\n')
    expect(recallLines.find((line) => line.includes('m-678efg'))).not.toContain('view="outline"')
    expect(recallLines.find((line) => line.includes('m-789fgh'))).toContain(
      '（约 3.4k 字，建议先 view="outline"）',
    )
    expect(recallLines.find((line) => line.includes('m-890ghi'))).toContain(
      '（约 2.0k 字，建议先 view="outline"）',
    )

    // formatSummaryBlock 对单条超长会话摘要截断并去除尖括号标签，恰好 220 字与短摘要保持完整
    const exactBoundaryBody = '字'.repeat(BOOT_SUMMARY_CONTENT_MAX_CHARS)
    const longSummaryBody =
      '完成<tag>数据库索引重建</tag>与查询压测验证，确认延迟回落至预期区间。'.repeat(12)
    expect(longSummaryBody.length).toBeGreaterThan(BOOT_SUMMARY_CONTENT_MAX_CHARS)
    const renderedSummary = formatSummaryBlock([
      {
        shortId: 'm-234ep1',
        title: '短摘要会话',
        content: exactBoundaryBody,
        createdAt: '2026-10-05T10:00:00Z',
      },
      {
        shortId: 'm-234ep2',
        title: '超长摘要会话',
        content: longSummaryBody,
        createdAt: '2026-10-04T10:00:00Z',
      },
    ])
    const summaryLines = renderedSummary.split('\n')
    const shortLine = summaryLines.find((line) => line.includes('[m-234ep1]')) ?? ''
    const longLine = summaryLines.find((line) => line.includes('[m-234ep2]')) ?? ''
    expect(shortLine).toContain(exactBoundaryBody)
    expect(shortLine.endsWith('…')).toBe(false)
    expect(longLine).toContain('[m-234ep2] 2026-10-04 超长摘要会话：')
    expect(longLine).not.toContain('<tag>')
    expect(longLine.endsWith('…')).toBe(true)
    const clippedBody = longLine.split('超长摘要会话：')[1] ?? ''
    expect([...clippedBody].length).toBe(BOOT_SUMMARY_CONTENT_MAX_CHARS + 1)
  })

  it('isTrivialRecallPrompt 仅跳过纯确认、继续、寒暄或纯符号输入，不误伤短关键词与偏好', () => {
    for (const trivial of [
      '',
      '   ',
      '...',
      '👍',
      '❤️',
      '✔️',
      '👨‍💻',
      '\u200b',
      '好的\u200b',
      '？？？',
      '继续',
      '请继续',
      '好的',
      '好的，继续',
      'ok',
      'ok, go ahead!',
      'continue',
      'thanks!',
      '收到',
      '可以',
      '嗯嗯',
      'lgtm',
      '你好',
      'done',
    ]) {
      expect(isTrivialRecallPrompt(trivial), `应跳过：${JSON.stringify(trivial)}`).toBe(true)
    }

    for (const substantive of [
      '别用分号',
      '用 pnpm',
      '用中文',
      'pgvector',
      '代理',
      '端口',
      '24',
      '测试',
      'test',
      'm-234abc',
      '继续查下代理端口问题',
      '好的，帮我查下部署配置',
      'ok check nginx 502',
    ]) {
      expect(isTrivialRecallPrompt(substantive), `不应跳过：${JSON.stringify(substantive)}`).toBe(
        false,
      )
    }
  })

  it('MCP tools/list 对 kioku_create 与 kioku_update 清楚说明主机边界、envs 交集语义与主对话纠偏', async () => {
    const dummyKey: KeyPrincipal = {
      kind: 'key',
      keyId: '00000000-0000-4000-8000-000000000010',
      name: 'Test Terminal',
      prefix: 'kk_test',
      runtimeFamily: 'claudecode',
      envs: ['mac', 'home-24'],
      allowedRealms: null,
      canWrite: true,
      canResolveCredentials: false,
      canRevealCredentials: false,
    }
    const req = new Request('http://127.0.0.1/v1/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })

    const res = await handleMcpRequest(
      {} as Deps,
      dummyKey,
      {} as EntryService,
      {} as CredentialService,
      req,
    )
    expect(res.status).toBe(200)
    const payload = (await res.json()) as {
      result: {
        tools: Array<{
          name: string
          description?: string
          inputSchema?: { properties?: Record<string, { description?: string }> }
        }>
      }
    }

    const createTool = payload.result.tools.find((t) => t.name === 'kioku_create')
    const updateTool = payload.result.tools.find((t) => t.name === 'kioku_update')
    expect(createTool?.description).toContain('单机特例须写清适用主机与前提')
    expect(createTool?.inputSchema?.properties?.envs?.description).toContain('home-24')
    expect(createTool?.inputSchema?.properties?.envs?.description).toContain('交集匹配')
    expect(createTool?.inputSchema?.properties?.envs?.description).toContain('仅标主机标识')
    expect(updateTool?.description).toContain('主对话中根据用户纠偏收紧记忆适用范围')
    expect(updateTool?.description).toContain('patch')
    expect(updateTool?.description).toContain('envs/projects/disclosure')
    expect(updateTool?.inputSchema?.properties?.envs?.description).toContain('home-24')
  })

  it('MCP tools/list 在三语下对 kioku_create 与 kioku_update（含 patch 子字段）一致约束只写现行状态、不写变更过渡语', async () => {
    const dummyKey: KeyPrincipal = {
      kind: 'key',
      keyId: '00000000-0000-4000-8000-000000000010',
      name: 'Test Terminal',
      prefix: 'kk_test',
      runtimeFamily: 'claudecode',
      envs: ['mac', 'home-24'],
      allowedRealms: null,
      canWrite: true,
      canResolveCredentials: false,
      canRevealCredentials: false,
    }

    type JsonSchemaProp = {
      description?: string
      properties?: Record<string, JsonSchemaProp>
    }
    type McpToolListPayload = {
      result: {
        tools: Array<{
          name: string
          description?: string
          inputSchema?: { properties?: Record<string, JsonSchemaProp> }
        }>
      }
    }

    const cases = [
      {
        acceptLanguage: 'zh-CN',
        stateCue: '现行状态',
        transitionCue: '过渡语',
      },
      {
        acceptLanguage: 'zh-TW',
        stateCue: '現行狀態',
        transitionCue: '過渡語',
      },
      {
        acceptLanguage: 'en-US,en;q=0.9',
        stateCue: 'current state',
        transitionCue: 'transition phrasing',
      },
    ] as const

    for (const tc of cases) {
      const req = new Request('http://127.0.0.1/v1/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'accept-language': tc.acceptLanguage,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      })
      const locale = resolveRequestLocale(req.headers.get('accept-language'))
      const res = await handleMcpRequest(
        {} as Deps,
        dummyKey,
        {} as EntryService,
        {} as CredentialService,
        req,
        locale,
      )
      expect(res.status).toBe(200)
      const payload = (await res.json()) as McpToolListPayload
      const createTool = payload.result.tools.find((t) => t.name === 'kioku_create')
      const updateTool = payload.result.tools.find((t) => t.name === 'kioku_update')
      const updateProps = updateTool?.inputSchema?.properties
      const patchProps = updateProps?.patch?.properties

      const createTexts = [
        createTool?.description ?? '',
        createTool?.inputSchema?.properties?.content?.description ?? '',
      ]
      for (const text of createTexts) {
        expect(text, `${locale} create`).toContain(tc.stateCue)
        expect(text, `${locale} create`).toContain(tc.transitionCue)
      }

      const updateDesc = updateTool?.description ?? ''
      const contentDesc = updateProps?.content?.description ?? ''
      const patchDesc = updateProps?.patch?.description ?? ''
      const patchNewTextDesc = patchProps?.new_text?.description ?? ''
      const patchTextDesc = patchProps?.text?.description ?? ''
      const summaryDesc = updateProps?.summary?.description ?? ''

      for (const [label, text] of [
        ['update.description', updateDesc],
        ['update.summary', summaryDesc],
        ['update.content', contentDesc],
        ['update.patch', patchDesc],
        ['update.patch.new_text', patchNewTextDesc],
        ['update.patch.text', patchTextDesc],
      ] as const) {
        expect(text, `${locale} ${label}`).toContain(tc.stateCue)
        expect(text, `${locale} ${label}`).toContain(tc.transitionCue)
      }
      expect(updateDesc, `${locale} update.description`).toContain('change_summary')
      expect(contentDesc, `${locale} update.content`).toContain('change_summary')
      expect(patchDesc, `${locale} update.patch`).toContain('change_summary')

      if (locale === 'en') {
        for (const text of [
          ...createTexts,
          updateDesc,
          contentDesc,
          patchDesc,
          patchNewTextDesc,
          patchTextDesc,
          summaryDesc,
        ]) {
          expect(text).not.toMatch(/[\u4e00-\u9fff]/)
        }
      }
    }
  })

  it('SERVER_MESSAGES 三语下全部整理、随手记与修订系统提示词均要求只写现行状态、不写变更过渡语', () => {
    const promptKeys: ServerMessageKey[] = [
      'agent.prompt.dreamSystem',
      'agent.prompt.clusterAuditSystem',
      'agent.prompt.episodeReconcileSystem',
      'agent.prompt.habitDistillSystem',
      'agent.prompt.tidySystem',
      'agent.prompt.reconcilePatchSystem',
      'agent.prompt.captureSystem',
      'agent.prompt.refineSystem',
      'agent.prompt.reviseSystem',
    ]

    const localeExpectations = [
      { locale: 'zh-CN', stateCue: '现行有效状态', transitionCue: '过渡语' },
      { locale: 'zh-TW', stateCue: '現行有效狀態', transitionCue: '過渡語' },
      { locale: 'en', stateCue: 'current active state', transitionCue: 'transition phrasing' },
    ] as const

    for (const { locale, stateCue, transitionCue } of localeExpectations) {
      for (const key of promptKeys) {
        const prompt = SERVER_MESSAGES[locale][key]
        expect(prompt, `${locale}.${key}`).toContain(stateCue)
        expect(prompt, `${locale}.${key}`).toContain(transitionCue)
        if (key === 'agent.prompt.tidySystem') {
          expect(prompt, `${locale}.${key}`).toContain('archived_notes')
        }
        if (locale === 'en') {
          expect(prompt, `${locale}.${key}`).not.toMatch(/[\u4e00-\u9fff]/)
        }
      }
    }
  })
})
