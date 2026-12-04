import { ENTRY_CONTENT_MAX, ENTRY_PATCHES_MAX, EntryDetailResponse } from '@kioku/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { entryEvents, entryLinks } from '../../db/schema'
import {
  consoleHeaders,
  createOwnerSession,
  createTestApp,
  issueTestApiKey,
  openTestDatabase,
  resetDatabase,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { applyEntryContentPatches } from '../patchHelpers'
import { EntryService } from '../service'

const CONSOLE = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

async function mcpRpc(
  app: ReturnType<typeof createTestApp>,
  key: string,
  method: string,
  params: Record<string, unknown> = {},
  options: { id?: number; acceptLanguage?: string } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${key}`,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  }
  if (options.acceptLanguage) {
    headers['accept-language'] = options.acceptLanguage
  }
  const res = await app.request('/v1/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: options.id ?? 1, method, params }),
  })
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

describe('applyEntryContentPatches 顺序原子补丁纯函数', () => {
  it('按数组顺序串行生效，后续补丁可见前序结果并支持空串删行', () => {
    const initial = ['## 服务清单', '- 旧节点 alpha', '- 保留节点 beta'].join('\n')
    const result = applyEntryContentPatches(initial, {
      patches: [
        { kind: 'replace', oldText: '- 旧节点 alpha', newText: '- 过渡节点 gamma\n- 临时注记' },
        { kind: 'replace', oldText: '- 临时注记', newText: '' },
        { kind: 'insert_under_heading', heading: '服务清单', text: '- 新增节点 delta' },
        { kind: 'append', text: '## 补充说明\n- 所有节点共用统一端口' },
      ],
    })
    expect(result).toBe(
      [
        '## 服务清单',
        '- 过渡节点 gamma',
        '- 保留节点 beta',
        '- 新增节点 delta',
        '## 补充说明',
        '- 所有节点共用统一端口',
      ].join('\n'),
    )
  })

  it('任一补丁失败时返回 1-based 序号与本地化原因，单块补丁保持无序号文案', () => {
    const doc = '## 规则\n- 第一条\n- 第二条'
    const patches = [
      { kind: 'replace' as const, oldText: '- 第一条', newText: '- 新第一条' },
      { kind: 'replace' as const, oldText: '- 不存在的行', newText: '- 新行' },
    ]

    expect(() => applyEntryContentPatches(doc, { patches }, 'zh-CN')).toThrow(
      /第 2 处局部补丁应用失败：未在正文中找到待替换片段/,
    )
    expect(() => applyEntryContentPatches(doc, { patches }, 'zh-TW')).toThrow(
      /第 2 處局部修補套用失敗：未在正文中找到待替換片段/,
    )
    expect(() => applyEntryContentPatches(doc, { patches }, 'en')).toThrow(
      /Failed to apply local patch #2: Text to replace was not found in content/, // lint-comments: allow
    )

    expect(() =>
      applyEntryContentPatches(
        doc,
        { patch: { kind: 'replace', oldText: '- 不存在的行', newText: '- 新行' } },
        'en',
      ),
    ).toThrow(/Failed to apply local patch: Text to replace was not found in content/)
  })

  it('拦截最终空正文与超长结果，同时允许先增后删与先删后补的合法中间态', () => {
    expect(() =>
      applyEntryContentPatches(
        '唯一一行正文',
        { patch: { kind: 'replace', oldText: '唯一一行正文', newText: '' } },
        'zh-CN',
      ),
    ).toThrow(/应用局部补丁后正文不能为空/)

    expect(() =>
      applyEntryContentPatches(
        '甲行\n乙行',
        {
          patches: [
            { kind: 'replace', oldText: '甲行', newText: '' },
            { kind: 'replace', oldText: '乙行', newText: '' },
          ],
        },
        'en',
      ),
    ).toThrow(/Content cannot be empty after applying local patch/)

    // 先删空再追加新正文，最终非空应放行
    expect(
      applyEntryContentPatches('唯一旧行', {
        patches: [
          { kind: 'replace', oldText: '唯一旧行', newText: '' },
          { kind: 'append', text: '重建后的新正文' },
        ],
      }),
    ).toBe('- 重建后的新正文')

    // 单块与多块最终长度超过 ENTRY_CONTENT_MAX 均拦截
    const nearMax = `${'主'.repeat(ENTRY_CONTENT_MAX - 50)}\n旧段落：${'旧'.repeat(30)}`
    expect(() =>
      applyEntryContentPatches(
        nearMax,
        { patch: { kind: 'append', text: '溢'.repeat(200) } },
        'zh-CN',
      ),
    ).toThrow(/应用局部补丁后正文超过 100000 字符上限/)

    expect(() =>
      applyEntryContentPatches(
        nearMax,
        { patches: [{ kind: 'append', text: '溢'.repeat(200) }] },
        'en',
      ),
    ).toThrow(/Patched content exceeds the 100000-character limit/)

    // 先追加短文本导致中间态略超上限、随后删去旧长段落使最终结果回落上限以内应放行
    const longOldBlock = `旧块_${'废'.repeat(400)}`
    const nearLimitDoc = `${'稳'.repeat(ENTRY_CONTENT_MAX - longOldBlock.length - 20)}\n${longOldBlock}`
    const balanced = applyEntryContentPatches(nearLimitDoc, {
      patches: [
        { kind: 'append', text: `新块_${'新'.repeat(80)}` },
        { kind: 'replace', oldText: longOldBlock, newText: '' },
      ],
    })
    expect(balanced.length).toBeLessThanOrEqual(ENTRY_CONTENT_MAX)
    expect(balanced).toContain('新块_')
    expect(balanced).not.toContain('旧块_')
  })
})

describe.skipIf(!testDatabaseUrl)('多块原子 patches 与删行替换集成校验', () => {
  let database: Database

  beforeAll(async () => {
    database = await openTestDatabase()
  })

  beforeEach(async () => {
    await resetDatabase(database)
  })

  afterAll(async () => {
    await database.close()
  })

  it('单次 MCP kioku_update 对 5,000+ 字长文原子应用 5 处补丁，版本号仅增一次且反链与事件准确同步', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const credSvc = new CredentialService(database.db, masterKey)
    const entrySvc = new EntryService(database.db, masterKey, credSvc, null)
    const apiKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      allowedRealms: null,
      canWrite: true,
    })

    const oldRef = await entrySvc.create(CONSOLE, {
      title: '已归档部署说明',
      content: '旧文档内容。',
      isPinned: false,
      envs: [],
      realms: [],
      projects: [],
      runtimes: [],
      topics: [],
    })
    const newRef = await entrySvc.create(CONSOLE, {
      title: '现行发布手册',
      content: '新文档内容。',
      isPinned: false,
      envs: [],
      realms: [],
      projects: [],
      runtimes: [],
      topics: [],
    })

    const filler = Array.from(
      { length: 140 },
      (_, idx) =>
        `- 常规巡检记录条目 ${idx + 1}：保持数据库连接池、缓存与指标采集处于稳定运行状态。`,
    ).join('\n')
    const longContent = [
      '## 拓扑概览',
      `- 入口网关：gateway-old.example.com（待下线注记）`,
      `- 已废弃引用：[[${oldRef.entry.shortId}]]`,
      '- 保留核心路由：core-router.example.com',
      '',
      '已废弃的临时迁移提醒段落，整段需要清理。',
      '',
      '## 巡检明细',
      filler,
      '',
      '## 变更安排',
      '- 保留既有发布窗口：周三晚间',
    ].join('\n')
    expect(longContent.length).toBeGreaterThan(5000)

    const created = await entrySvc.create(CONSOLE, {
      title: '生产集群维护手册',
      content: longContent,
      isPinned: false,
      envs: [],
      realms: [],
      projects: ['kioku'],
      runtimes: [],
      topics: ['ops'],
    })

    const res = await mcpRpc(app, apiKey.key, 'tools/call', {
      name: 'kioku_update',
      arguments: {
        id: created.entry.shortId,
        expected_version: 1,
        change_summary: '集中清理废弃节点并关联现行发布手册',
        patches: [
          {
            kind: 'replace',
            old_text: '（待下线注记）',
            new_text: '',
          },
          {
            kind: 'replace',
            old_text: `- 已废弃引用：[[${oldRef.entry.shortId}]]`,
            new_text: '',
          },
          {
            kind: 'replace',
            old_text: '已废弃的临时迁移提醒段落，整段需要清理。',
            new_text: '',
          },
          {
            kind: 'insert_under_heading',
            heading: '变更安排',
            text: `- 发布流程改按 [[${newRef.entry.shortId}]] 执行`,
          },
          {
            kind: 'append',
            text: '## 补充备忘\n- 维护窗口结束后核对监控告警',
          },
        ],
      },
    })

    const toolRes = res.body.result as {
      isError?: boolean
      structuredContent?: unknown
    }
    expect(toolRes.isError).not.toBe(true)
    const detail = EntryDetailResponse.parse(toolRes.structuredContent)
    expect(detail.entry.version).toBe(2)
    expect(detail.entry.content).toContain('- 入口网关：gateway-old.example.com\n- 保留核心路由')
    expect(detail.entry.content).not.toContain('待下线注记')
    expect(detail.entry.content).not.toContain(oldRef.entry.shortId)
    expect(detail.entry.content).not.toContain('已废弃的临时迁移提醒段落')
    expect(detail.entry.content).not.toContain('\n\n\n')
    expect(detail.entry.content).toContain(`- 发布流程改按 [[${newRef.entry.shortId}]] 执行`)
    expect(detail.entry.content).toContain('## 补充备忘\n- 维护窗口结束后核对监控告警')

    // 事件表仅有 1 条 create 与 1 条 update，出链仅保留新引用
    const events = await database.db
      .select()
      .from(entryEvents)
      .where(eq(entryEvents.entryId, created.entry.id))
    expect(events.map((e) => e.eventType)).toEqual(['create', 'update'])

    const links = await database.db
      .select()
      .from(entryLinks)
      .where(eq(entryLinks.sourceEntryId, created.entry.id))
    expect(links.map((l) => l.targetShortId)).toEqual([newRef.entry.shortId])
  })

  it('多块 patches 中第 3 处失败时整事务原子回滚，版本号与正文零残留', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const credSvc = new CredentialService(database.db, masterKey)
    const entrySvc = new EntryService(database.db, masterKey, credSvc, null)
    const apiKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      allowedRealms: null,
      canWrite: true,
    })

    const originalContent = [
      '## 配置项',
      '- 端口：8080',
      '- 模式：标准',
      '',
      '## 备注',
      '- 初始状态',
    ].join('\n')
    const created = await entrySvc.create(CONSOLE, {
      title: '原子回滚验证',
      content: originalContent,
      isPinned: false,
      envs: [],
      realms: [],
      projects: [],
      runtimes: [],
      topics: [],
    })

    // 前两块补丁可命中，但第三块引用被第一块已改写的旧文本，触发失败并整体回滚
    const failedZh = await mcpRpc(app, apiKey.key, 'tools/call', {
      name: 'kioku_update',
      arguments: {
        id: created.entry.shortId,
        patches: [
          { kind: 'replace', old_text: '- 端口：8080', new_text: '- 端口：9090' },
          { kind: 'insert_under_heading', heading: '备注', text: '- 已切换端口' },
          { kind: 'replace', old_text: '- 端口：8080', new_text: '- 端口：7070' },
        ],
      },
    })
    const zhRes = failedZh.body.result as {
      isError?: boolean
      content: { text: string }[]
      structuredContent?: Record<string, unknown>
    }
    expect(zhRes.isError).toBe(true)
    expect(zhRes.structuredContent).toMatchObject({ status: 400 })
    expect(zhRes.content[0]?.text).toContain('第 3 处局部补丁应用失败')

    // 英文 Accept-Language 返回英文 1-based 序号提示
    const failedEn = await mcpRpc(
      app,
      apiKey.key,
      'tools/call',
      {
        name: 'kioku_update',
        arguments: {
          id: created.entry.shortId,
          patches: [
            { kind: 'replace', old_text: '- 端口：8080', new_text: '- 端口：9090' },
            { kind: 'insert_under_heading', heading: '备注', text: '- 已切换端口' },
            { kind: 'replace', old_text: '- 不存在条目', new_text: '- 任意新值' },
          ],
        },
      },
      { id: 2, acceptLanguage: 'en-US,en;q=0.9' },
    )
    const enRes = failedEn.body.result as {
      isError?: boolean
      content: { text: string }[]
      structuredContent?: Record<string, unknown>
    }
    expect(enRes.isError).toBe(true)
    expect(enRes.structuredContent).toMatchObject({ status: 400 })
    expect(enRes.content[0]?.text).toContain('Failed to apply local patch #3:') // lint-comments: allow

    // 验证数据库状态完全未变
    const afterDetail = await entrySvc.get(CONSOLE, created.entry.shortId)
    expect(afterDetail.entry.version).toBe(1)
    expect(afterDetail.entry.content).toBe(originalContent)
    const events = await database.db
      .select()
      .from(entryEvents)
      .where(eq(entryEvents.entryId, created.entry.id))
    expect(events).toHaveLength(1)
  })

  it('防护边界全覆盖：遗漏 new_text 绝不静默删除、删空与超长拒绝、互斥与乐观锁、单 patch 向后兼容与控制台 REST', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const credSvc = new CredentialService(database.db, masterKey)
    const entrySvc = new EntryService(database.db, masterKey, credSvc, null)
    const apiKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      allowedRealms: null,
      canWrite: true,
    })
    const { cookie } = await createOwnerSession(database)

    const initialContent = '## 规则\n- 第一条\n- 第二条\n- 第三条'
    const created = await entrySvc.create(CONSOLE, {
      title: '补丁边界防线验证',
      content: initialContent,
      isPinned: false,
      envs: [],
      realms: [],
      projects: [],
      runtimes: [],
      topics: [],
    })

    // 遗漏 new_text 与 text 的 replace 必须被 400 拒绝，绝不静默删掉匹配片段
    const omittedNewText = await mcpRpc(app, apiKey.key, 'tools/call', {
      name: 'kioku_update',
      arguments: {
        id: created.entry.shortId,
        patch: { kind: 'replace', old_text: '- 第二条' },
      },
    })
    const omittedRes = omittedNewText.body.result as {
      isError?: boolean
      structuredContent?: Record<string, unknown>
    }
    expect(omittedRes.isError).toBe(true)
    expect(omittedRes.structuredContent).toMatchObject({ status: 400 })
    expect((await entrySvc.get(CONSOLE, created.entry.shortId)).entry.content).toBe(initialContent)

    // replace 遗漏 new_text 但附带空串 text=""（单 patch 与多块 patches）均必须 400 拒收，严禁静默删行
    for (const args of [
      {
        id: created.entry.shortId,
        patch: { kind: 'replace', old_text: '- 第二条', text: '' },
      },
      {
        id: created.entry.shortId,
        patches: [{ kind: 'replace', old_text: '- 第二条', text: '' }],
      },
    ]) {
      const emptyAliasRes = await mcpRpc(app, apiKey.key, 'tools/call', {
        name: 'kioku_update',
        arguments: args,
      })
      const emptyAliasBody = emptyAliasRes.body.result as {
        isError?: boolean
        structuredContent?: Record<string, unknown>
      }
      expect(emptyAliasBody.isError).toBe(true)
      expect(emptyAliasBody.structuredContent).toMatchObject({ status: 400 })
      expect((await entrySvc.get(CONSOLE, created.entry.shortId)).entry.content).toBe(
        initialContent,
      )
    }

    // 删空整篇正文必须被 400 拒绝
    const wipeWhole = await mcpRpc(app, apiKey.key, 'tools/call', {
      name: 'kioku_update',
      arguments: {
        id: created.entry.shortId,
        patch: { kind: 'replace', old_text: initialContent, new_text: '' },
      },
    })
    expect(
      (wipeWhole.body.result as { isError?: boolean; structuredContent?: Record<string, unknown> })
        .structuredContent,
    ).toMatchObject({ status: 400 })

    // 互斥组合（content+patches、patch+patches）与超数量 patches 均拒收
    for (const args of [
      {
        id: created.entry.shortId,
        content: '整篇重写',
        patches: [{ kind: 'append', text: '追加' }],
      },
      {
        id: created.entry.shortId,
        patch: { kind: 'append', text: '单块' },
        patches: [{ kind: 'append', text: '多块' }],
      },
    ]) {
      const conflictRes = await mcpRpc(app, apiKey.key, 'tools/call', {
        name: 'kioku_update',
        arguments: args,
      })
      expect(
        (
          conflictRes.body.result as {
            isError?: boolean
            structuredContent?: Record<string, unknown>
          }
        ).structuredContent,
      ).toMatchObject({ status: 400 })
    }

    const tooManyMcp = await mcpRpc(app, apiKey.key, 'tools/call', {
      name: 'kioku_update',
      arguments: {
        id: created.entry.shortId,
        patches: Array.from({ length: ENTRY_PATCHES_MAX + 1 }, (_, i) => ({
          kind: 'append',
          text: `超限项 ${i + 1}`,
        })),
      },
    })
    expect(
      Boolean(tooManyMcp.body.error) ||
        Boolean((tooManyMcp.body.result as { isError?: boolean } | undefined)?.isError),
    ).toBe(true)

    const emptyMcp = await mcpRpc(app, apiKey.key, 'tools/call', {
      name: 'kioku_update',
      arguments: {
        id: created.entry.shortId,
        patches: [],
      },
    })
    expect(
      Boolean(emptyMcp.body.error) ||
        Boolean((emptyMcp.body.result as { isError?: boolean } | undefined)?.isError),
    ).toBe(true)

    // 单 patch 与多块 patches 超长上限防线
    const nearLimit = await entrySvc.create(CONSOLE, {
      title: '长度上限测试',
      content: '正'.repeat(ENTRY_CONTENT_MAX - 10),
      isPinned: false,
      envs: [],
      realms: [],
      projects: [],
      runtimes: [],
      topics: [],
    })
    const singleOverflow = await mcpRpc(app, apiKey.key, 'tools/call', {
      name: 'kioku_update',
      arguments: {
        id: nearLimit.entry.shortId,
        patch: { kind: 'append', text: '超'.repeat(100) },
      },
    })
    expect(
      (
        singleOverflow.body.result as {
          isError?: boolean
          structuredContent?: Record<string, unknown>
        }
      ).structuredContent,
    ).toMatchObject({ status: 400 })
    expect((await entrySvc.get(CONSOLE, nearLimit.entry.shortId)).entry.version).toBe(1)

    const multiOverflow = await mcpRpc(app, apiKey.key, 'tools/call', {
      name: 'kioku_update',
      arguments: {
        id: nearLimit.entry.shortId,
        patches: [{ kind: 'append', text: '超'.repeat(100) }],
      },
    })
    expect(
      (
        multiOverflow.body.result as {
          isError?: boolean
          structuredContent?: Record<string, unknown>
        }
      ).structuredContent,
    ).toMatchObject({ status: 400 })
    expect((await entrySvc.get(CONSOLE, nearLimit.entry.shortId)).entry.version).toBe(1)

    // 单块 patch（含空串删行）100% 向后兼容
    const singleDelete = await mcpRpc(app, apiKey.key, 'tools/call', {
      name: 'kioku_update',
      arguments: {
        id: created.entry.shortId,
        patch: { kind: 'replace', old_text: '- 第二条', new_text: '' },
      },
    })
    const singleDeleteRes = singleDelete.body.result as {
      isError?: boolean
      structuredContent?: unknown
    }
    expect(singleDeleteRes.isError).not.toBe(true)
    const afterSingle = EntryDetailResponse.parse(singleDeleteRes.structuredContent)
    expect(afterSingle.entry.version).toBe(2)
    expect(afterSingle.entry.content).toBe('## 规则\n- 第一条\n- 第三条')

    // 乐观锁 expected_version 过期时返回 409 且不修改正文
    const staleLock = await mcpRpc(app, apiKey.key, 'tools/call', {
      name: 'kioku_update',
      arguments: {
        id: created.entry.shortId,
        expected_version: 1,
        patches: [{ kind: 'append', text: '- 冲突写入' }],
      },
    })
    expect(
      (staleLock.body.result as { isError?: boolean; structuredContent?: Record<string, unknown> })
        .structuredContent,
    ).toMatchObject({ status: 409, code: 'version_conflict' })

    // 控制台 REST PATCH 同样支持 patches 与空串删行，并拒绝非法互斥输入
    const restOk = await app.request(`/v1/console/entries/${created.entry.shortId}`, {
      method: 'PATCH',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        expectedVersion: 2,
        patches: [
          { kind: 'replace', oldText: '- 第三条', newText: '' },
          { kind: 'insert_under_heading', heading: '规则', text: '- 控制台补入新规则' },
        ],
      }),
    })
    expect(restOk.status).toBe(200)
    const restDetail = EntryDetailResponse.parse(await restOk.json())
    expect(restDetail.entry.version).toBe(3)
    expect(restDetail.entry.content).toBe('## 规则\n- 第一条\n- 控制台补入新规则')

    const restBad = await app.request(`/v1/console/entries/${created.entry.shortId}`, {
      method: 'PATCH',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        patch: { kind: 'append', text: '单块' },
        patches: [{ kind: 'append', text: '多块' }],
      }),
    })
    expect(restBad.status).toBe(400)
  })
})
