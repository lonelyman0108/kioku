import type { BootResponse, RecallCandidate, RecentEntry } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import type { CredentialService } from '../../credential/service'
import type { Deps, KeyPrincipal } from '../../http/env'
import { GUIDANCE, isTrivialRecallPrompt } from '../../lifecycle/lifecycle'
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
  it('GUIDANCE 保持精简并涵盖单机边界写入规范与主对话顺口纠偏指引', () => {
    expect(GUIDANCE.length).toBeLessThanOrEqual(420)
    expect(GUIDANCE).toContain('单机专属配置')
    expect(GUIDANCE).toContain('适用机器和前提')
    expect(GUIDANCE).toContain('避免泛化为全局规则')
    expect(GUIDANCE).toContain('主对话纠偏')
    expect(GUIDANCE).toContain('kioku_get')
    expect(GUIDANCE).toContain('kioku_update')
    expect(GUIDANCE).toContain('patch')
    expect(GUIDANCE).toContain('change_summary')
    expect(GUIDANCE).toContain('view="outline"')
    expect(GUIDANCE).toContain('kioku_list_credentials')
    expect(GUIDANCE).toContain('kioku run -e VAR=<标识> -- <命令>')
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

    const renderedBoot = formatBootBlock(boot, GUIDANCE)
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
})
