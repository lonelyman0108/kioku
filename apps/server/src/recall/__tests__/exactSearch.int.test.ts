import { ErrorResponse, RecallResponse } from '@kioku/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { Database } from '../../db/client'
import { entries, entryEmbeddings, entryLinks } from '../../db/schema'
import { embedEntryIds } from '../../embedding/worker'
import { EntryService } from '../../memory/service'
import {
  createTestApp,
  entryInput,
  issueTestApiKey,
  openTestDatabase,
  resetDatabase,
  saveTestModelEndpoint,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { startFakeOpenAi, type FakeOpenAiServer } from '../../testing/fakeOpenAi'
import { EXACT_SNIPPET_MAX_CHARS, exactSearchEntries } from '../exactSearch'
import { recallEntries } from '../recall'

async function mcpCall(
  app: ReturnType<typeof createTestApp>,
  key: string,
  method: string,
  params: Record<string, unknown> = {},
  localeHeader?: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${key}`,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  }
  if (localeHeader) headers['accept-language'] = localeHeader
  const res = await app.request('/v1/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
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

describe.skipIf(!testDatabaseUrl)('确定性精确检索 mode="exact"（核心服务、HTTP 与 MCP）', () => {
  let database: Database
  let fakeAi: FakeOpenAiServer

  beforeAll(async () => {
    database = await openTestDatabase()
    fakeAi = await startFakeOpenAi()
  })

  beforeEach(async () => {
    await resetDatabase(database)
  })

  afterAll(async () => {
    await fakeAi.close()
    await database.close()
  })

  it('长文末尾旧地址在 hybrid 漏检时 exact 100% 命中且零模型调用、仅返回单行摘录', async () => {
    const masterKey = testMasterKey()
    await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-embed-1024',
      apiKey: 'sk-test',
      enabled: true,
    })

    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    const tailTarget = 'legacyrelay9041.example.com/ops/drainhook'
    const filler = Array.from(
      { length: 85 },
      (_, idx) =>
        `第 ${idx + 1} 段日常运维巡检记录：检查磁盘空间、内核日志、定时任务与监控面板状态。`,
    ).join('\n')
    const longEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '机房年度巡检汇总',
        summary: '常规巡检核对步骤与值班交接说明。',
        content: `${filler}\n备用回调地址：https://${tailTarget}（停机维护窗口使用）`,
        envs: ['linux'],
        realms: ['work'],
      }),
    )
    // 再写入一条完全无关的短记忆，确保向量索引已就绪
    const otherEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '办公楼门禁卡办理流程',
        content: '前往前台登记工号领取临时访客卡。',
        realms: ['work'],
      }),
    )

    await embedEntryIds(database.db, masterKey, [longEntry.entry.id, otherEntry.entry.id])

    const workKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      envs: ['mac'],
      allowedRealms: ['work'],
    })
    const workScope = {
      kind: 'key' as const,
      keyId: workKey.id,
      name: 'Work Terminal',
      prefix: workKey.prefix,
      runtimeFamily: 'claudecode' as const,
      envs: ['mac'],
      allowedRealms: ['work'],
      canWrite: true,
      canResolveCredentials: false,
      canRevealCredentials: false,
    }

    // 模拟待下线旧主机名子串：位于 2500 字向量截断线之后且位于整词内部，hybrid 漏检而 exact 100% 命中
    const partialLiteral = 'relay9041'
    const hybridHits = await recallEntries(database.db, masterKey, workScope, partialLiteral, {
      focus: { envs: ['mac'], realms: ['work'], projects: [], runtimes: ['claudecode'] },
      limit: 10,
    })
    expect(hybridHits.map((c) => c.shortId)).not.toContain(longEntry.entry.shortId)

    const modelCallsBefore = fakeAi.requests.length
    const app = createTestApp(database, { masterKey })
    const res = await app.request('/v1/recall', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        query: partialLiteral,
        mode: 'exact',
      }),
    })
    expect(res.status).toBe(200)
    const parsed = RecallResponse.parse(await res.json())
    expect(parsed.mode).toBe('exact')
    expect(parsed.total).toBe(1)
    expect(parsed.offset).toBe(0)
    expect(parsed.candidates).toHaveLength(1)
    expect(parsed.candidates[0]!.shortId).toBe(longEntry.entry.shortId)
    expect(parsed.candidates[0]!.via).toEqual(['exact'])
    expect(parsed.candidates[0]!.snippet).toContain(tailTarget)
    expect(parsed.candidates[0]!.snippet).not.toContain('第 1 段')
    expect([...parsed.candidates[0]!.snippet!].length).toBeLessThanOrEqual(EXACT_SNIPPET_MAX_CHARS)

    // 完整旧地址精确查询同样 100% 命中且零模型开销
    const fullUrlRes = await app.request('/v1/recall', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        query: `https://${tailTarget}`,
        mode: 'exact',
      }),
    })
    expect(fullUrlRes.status).toBe(200)
    const fullUrlParsed = RecallResponse.parse(await fullUrlRes.json())
    expect(fullUrlParsed.total).toBe(1)
    expect(fullUrlParsed.candidates[0]!.shortId).toBe(longEntry.entry.shortId)
    // exact 检索不产生任何嵌入或对话模型请求
    expect(fakeAi.requests.length).toBe(modelCallsBefore)
  })

  it('搜已删除目标的短 ID 可找回所有活跃反链，同时排除已删、过期与 episode 行', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    const target = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '待退场旧规范',
        content: '旧版网关约束说明。',
        realms: ['work'],
      }),
    )
    const targetId = target.entry.shortId

    const refBody = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '部署检查清单',
        content: `上线前请核对 [[${targetId}|旧规范]] 中的白名单。`,
        realms: ['work'],
      }),
    )
    const refDisclosure = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '流量切换预案',
        content: '按灰度批次切流。',
        disclosure: `切换前复核 ${targetId}`,
        realms: ['work'],
      }),
    )
    const expiredRef = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '已过期旧备注',
        content: `临时引用 ${targetId}`,
        realms: ['work'],
      }),
    )
    await database.db
      .update(entries)
      .set({ validTo: new Date(Date.now() - 60_000) })
      .where(eq(entries.id, expiredRef.entry.id))

    await entrySvc.writeEpisode({
      title: '会话摘要引用',
      content: `刚才讨论了 ${targetId}`,
      deviceKey: 'mac-mini',
      projectSlug: 'kioku',
      realms: ['work'],
      ttlDays: 7,
    })

    // 软删除目标前：活跃短 ID 自身命中排在第一位，反链紧随其后
    const activeOrder = await exactSearchEntries(database.db, consoleScope, targetId)
    expect(activeOrder.total).toBe(3)
    expect(activeOrder.candidates[0]!.shortId).toBe(targetId)
    expect(activeOrder.candidates[0]!.snippet).toBeNull()

    // 软删除目标词条
    await entrySvc.remove(consoleScope, targetId)

    const workKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      allowedRealms: ['work'],
    })
    const app = createTestApp(database, { masterKey })

    // 大写短 ID 同样命中，仅返回活跃正式记忆反链
    const mcpRes = await mcpCall(app, workKey.key, 'tools/call', {
      name: 'kioku_search',
      arguments: { query: targetId.toUpperCase(), mode: 'exact' },
    })
    const result = mcpRes.body.result as {
      isError?: boolean
      content: { text: string }[]
      structuredContent?: unknown
    }
    expect(result.isError).not.toBe(true)
    const parsed = RecallResponse.parse(result.structuredContent)
    expect(parsed.total).toBe(2)
    expect(parsed.candidates.map((c) => c.shortId).sort()).toEqual(
      [refBody.entry.shortId, refDisclosure.entry.shortId].sort(),
    )
    expect(result.content[0]!.text).toContain(refBody.entry.shortId)
    expect(result.content[0]!.text).toContain(refDisclosure.entry.shortId)
    expect(result.content[0]!.text).toContain(`[[${targetId}|旧规范]]`)
    expect(result.content[0]!.text).not.toContain('待退场旧规范')
    expect(result.content[0]!.text).not.toContain('已过期旧备注')
    expect(result.content[0]!.text).not.toContain('会话摘要引用')
  })

  it('正确转义 %、_、\\ 通配符，不产生 SQL LIKE 误匹配', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    const pctReal = await entrySvc.create(
      consoleScope,
      entryInput({ title: '限流阈值', content: 'CPU 利用率超过 50% 时触发告警。' }),
    )
    await entrySvc.create(
      consoleScope,
      entryInput({ title: '连接数上限', content: '最大连接数为 5000 个。' }),
    )

    const underReal = await entrySvc.create(
      consoleScope,
      entryInput({ title: '错误码定义', content: '遇到 err_code 立即重试。' }),
    )
    await entrySvc.create(
      consoleScope,
      entryInput({ title: '干扰项', content: '普通文本 errXcode 不含下划线。' }),
    )

    const slashReal = await entrySvc.create(
      consoleScope,
      entryInput({ title: 'Windows 路径', content: '安装目录为 C:\\tools\\kioku\\bin。' }),
    )
    await entrySvc.create(
      consoleScope,
      entryInput({ title: '无反斜杠干扰项', content: '目录标记 toolsXkioku。' }),
    )

    const pctHits = await exactSearchEntries(database.db, consoleScope, '50%')
    expect(pctHits.total).toBe(1)
    expect(pctHits.candidates.map((c) => c.shortId)).toEqual([pctReal.entry.shortId])

    const underHits = await exactSearchEntries(database.db, consoleScope, 'err_code')
    expect(underHits.total).toBe(1)
    expect(underHits.candidates.map((c) => c.shortId)).toEqual([underReal.entry.shortId])

    const slashHits = await exactSearchEntries(database.db, consoleScope, '\\tools\\kioku')
    expect(slashHits.total).toBe(1)
    expect(slashHits.candidates.map((c) => c.shortId)).toEqual([slashReal.entry.shortId])
  })

  it('offset 分页无重复无遗漏、越界偏移返回准确总数，并在 MCP 展示翻页提示', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    const createdIds: string[] = []
    for (let i = 0; i < 7; i++) {
      const created = await entrySvc.create(
        consoleScope,
        entryInput({
          title: i < 2 ? `paginate-marker 标题样本 ${i}` : `普通正文样本 ${i}`,
          content: `第 ${i} 条包含 paginate-marker 的内容记录。`,
          realms: ['work'],
        }),
      )
      createdIds.push(created.entry.shortId)
    }

    const workKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      allowedRealms: ['work'],
    })
    const app = createTestApp(database, { masterKey })

    const seen: string[] = []
    for (const [offset, expectedLen, expectMoreHint] of [
      [0, 3, true],
      [3, 3, true],
      [6, 1, false],
    ] as const) {
      const mcpRes = await mcpCall(app, workKey.key, 'tools/call', {
        name: 'kioku_search',
        arguments: { query: 'paginate-marker', mode: 'exact', limit: 3, offset },
      })
      const result = mcpRes.body.result as {
        isError?: boolean
        content: { text: string }[]
        structuredContent?: unknown
      }
      expect(result.isError).not.toBe(true)
      const parsed = RecallResponse.parse(result.structuredContent)
      expect(parsed.total).toBe(7)
      expect(parsed.offset).toBe(offset)
      expect(parsed.candidates).toHaveLength(expectedLen)
      seen.push(...parsed.candidates.map((c) => c.shortId))

      if (expectMoreHint) {
        expect(result.content[0]!.text).toContain(`offset: ${offset + expectedLen}`)
      } else {
        expect(result.content[0]!.text).not.toContain('offset:')
      }
    }

    expect(new Set(seen).size).toBe(7)
    expect([...seen].sort()).toEqual([...createdIds].sort())

    // 越界偏移返回空数组但 total 保持准确
    const beyond = await mcpCall(app, workKey.key, 'tools/call', {
      name: 'kioku_search',
      arguments: { query: 'paginate-marker', mode: 'exact', limit: 3, offset: 20 },
    })
    const beyondRes = beyond.body.result as {
      content: { text: string }[]
      structuredContent?: unknown
    }
    const beyondParsed = RecallResponse.parse(beyondRes.structuredContent)
    expect(beyondParsed.total).toBe(7)
    expect(beyondParsed.offset).toBe(20)
    expect(beyondParsed.candidates).toEqual([])
    expect(beyondRes.content[0]!.text).toContain('7')
    expect(beyondRes.content[0]!.text).toContain('offset=20')
    expect(beyondRes.content[0]!.text).not.toContain('mode: "hybrid"')
  })

  it('严格执行 allowed_realms 零泄露边界，未传场景过滤时不按密钥默认 env 漏筛，传参时按场景交集过滤', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    const marker = 'sentinel-realm-check-token'
    const globalEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '全局通用记录',
        content: `包含 ${marker}`,
        realms: [],
        envs: ['linux'],
        projects: ['alpha'],
      }),
    )
    const workEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '工作场域记录',
        content: `包含 ${marker}`,
        realms: ['work'],
        envs: ['linux'],
        projects: ['kioku'],
      }),
    )
    const sharedEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '共享场域记录',
        content: `包含 ${marker}`,
        realms: ['work', 'personal'],
        envs: ['mac'],
        projects: ['kioku'],
      }),
    )
    const personalOnly = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '私密个人记录',
        content: `包含 ${marker}`,
        realms: ['personal'],
        envs: ['mac'],
        projects: ['kioku'],
      }),
    )

    const workKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      envs: ['mac'],
      allowedRealms: ['work'],
    })
    const universalKey = await issueTestApiKey(database, {
      runtimeFamily: 'generic',
      allowedRealms: [],
    })
    const app = createTestApp(database, { masterKey })

    // 未传 env/project/realm 时扫全部 workKey 可读记忆（含 linux 与 global，但不含 personalOnly）
    const resAll = await app.request('/v1/recall', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ query: marker, mode: 'exact' }),
    })
    expect(resAll.status).toBe(200)
    const parsedAll = RecallResponse.parse(await resAll.json())
    expect(parsedAll.total).toBe(3)
    expect(parsedAll.candidates.map((c) => c.shortId).sort()).toEqual(
      [globalEntry.entry.shortId, workEntry.entry.shortId, sharedEntry.entry.shortId].sort(),
    )
    expect(parsedAll.candidates.map((c) => c.shortId)).not.toContain(personalOnly.entry.shortId)

    // 显式请求越权 realm=personal 时，仍受 allowed_realms 硬边界约束，仅返回双场域共享条、绝不泄露 personalOnly
    const resPersonal = await app.request('/v1/recall', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ query: marker, mode: 'exact', realm: 'personal' }),
    })
    expect(resPersonal.status).toBe(200)
    const parsedPersonal = RecallResponse.parse(await resPersonal.json())
    expect(parsedPersonal.total).toBe(1)
    expect(parsedPersonal.candidates.map((c) => c.shortId)).toEqual([sharedEntry.entry.shortId])

    // 显式按 env 与 project（含 LifecycleProject 对象形式）过滤
    const resFiltered = await app.request('/v1/recall', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        query: marker,
        mode: 'exact',
        env: 'linux',
        project: { repoName: 'kioku' },
      }),
    })
    expect(resFiltered.status).toBe(200)
    const parsedFiltered = RecallResponse.parse(await resFiltered.json())
    expect(parsedFiltered.total).toBe(1)
    expect(parsedFiltered.candidates.map((c) => c.shortId)).toEqual([workEntry.entry.shortId])

    // 仅通用密钥 allowedRealms=[] 只返回无场域全局记忆
    const resUniversal = await app.request('/v1/recall', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${universalKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ query: marker, mode: 'exact' }),
    })
    expect(resUniversal.status).toBe(200)
    const parsedUniversal = RecallResponse.parse(await resUniversal.json())
    expect(parsedUniversal.total).toBe(1)
    expect(parsedUniversal.candidates.map((c) => c.shortId)).toEqual([globalEntry.entry.shortId])
  })

  it('校验最小长度护栏（400）、中文单字放行、hybrid 上限维持 30、0 命中长查询附 hybrid 回退提示', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    const catEntry = await entrySvc.create(
      consoleScope,
      entryInput({ title: '宠物备忘', content: '家里养了一只黑猫。', realms: ['work'] }),
    )

    const workKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      allowedRealms: ['work'],
    })
    const app = createTestApp(database, { masterKey })

    // 1. 单字符 ASCII 查询返回 400（含英文与中文多语校验）
    const shortHttpCn = await app.request('/v1/recall', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workKey.key}`,
        'content-type': 'application/json',
        'accept-language': 'zh-CN',
      },
      body: JSON.stringify({ query: 'a', mode: 'exact' }),
    })
    expect(shortHttpCn.status).toBe(400)
    expect(ErrorResponse.parse(await shortHttpCn.json()).error).toContain('2')

    const shortHttpEn = await app.request('/v1/recall', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workKey.key}`,
        'content-type': 'application/json',
        'accept-language': 'en',
      },
      body: JSON.stringify({ query: 'a', mode: 'exact' }),
    })
    expect(shortHttpEn.status).toBe(400)
    const shortErrEn = ErrorResponse.parse(await shortHttpEn.json()).error
    expect(shortErrEn).toContain('2 characters')
    expect(shortErrEn).not.toMatch(/[\u4e00-\u9fff]/)

    const shortMcp = await mcpCall(app, workKey.key, 'tools/call', {
      name: 'kioku_search',
      arguments: { query: 'x', mode: 'exact' },
    })
    const shortMcpRes = shortMcp.body.result as {
      isError?: boolean
      structuredContent?: Record<string, unknown>
    }
    expect(shortMcpRes.isError).toBe(true)
    expect(shortMcpRes.structuredContent).toMatchObject({ status: 400 })

    // 空白查询被拒绝（HTTP 与 MCP 均为 400）
    const blankHttp = await app.request('/v1/recall', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ query: '   ', mode: 'exact' }),
    })
    expect(blankHttp.status).toBe(400)

    const blankMcp = await mcpCall(app, workKey.key, 'tools/call', {
      name: 'kioku_search',
      arguments: { query: '   ', mode: 'exact' },
    })
    const blankMcpRes = blankMcp.body.result as {
      isError?: boolean
      structuredContent?: Record<string, unknown>
    }
    expect(blankMcpRes.isError).toBe(true)
    expect(blankMcpRes.structuredContent).toMatchObject({ status: 400 })

    // 2. 单个中文字符允许精确检索并命中
    const cjkRes = await app.request('/v1/recall', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ query: '猫', mode: 'exact' }),
    })
    expect(cjkRes.status).toBe(200)
    const cjkParsed = RecallResponse.parse(await cjkRes.json())
    expect(cjkParsed.total).toBe(1)
    expect(cjkParsed.candidates[0]?.shortId).toBe(catEntry.entry.shortId)

    // 3. MCP hybrid 维持 limit 上限 30，exact 支持 limit=50
    const hybridOverLimit = await mcpCall(app, workKey.key, 'tools/call', {
      name: 'kioku_search',
      arguments: { query: '宠物', limit: 35 },
    })
    const hybridOverRes = hybridOverLimit.body.result as {
      isError?: boolean
      structuredContent?: Record<string, unknown>
    }
    expect(hybridOverRes.isError).toBe(true)
    expect(hybridOverRes.structuredContent).toMatchObject({ status: 400 })

    const exactLimit50 = await mcpCall(app, workKey.key, 'tools/call', {
      name: 'kioku_search',
      arguments: { query: '黑猫', mode: 'exact', limit: 50 },
    })
    expect((exactLimit50.body.result as { isError?: boolean }).isError).not.toBe(true)

    // 4. MCP exact 0 命中长查询与含空格查询附带 hybrid 回退提示；短精确词不附提示
    const longZero = await mcpCall(
      app,
      workKey.key,
      'tools/call',
      {
        name: 'kioku_search',
        arguments: { query: 'how to configure database pool', mode: 'exact' },
      },
      'en',
    )
    const longZeroText = (longZero.body.result as { content: { text: string }[] }).content[0]!.text
    expect(longZeroText).toContain('mode: "hybrid"')
    expect(longZeroText).not.toMatch(/[\u4e00-\u9fff]/)

    const shortZero = await mcpCall(
      app,
      workKey.key,
      'tools/call',
      {
        name: 'kioku_search',
        arguments: { query: 'm-999zzz', mode: 'exact' },
      },
      'zh-CN',
    )
    const shortZeroText = (shortZero.body.result as { content: { text: string }[] }).content[0]!
      .text
    expect(shortZeroText).not.toContain('mode: "hybrid"')

    // 5. hybrid 或省略 mode 传 offset > 0 在 REST 与 MCP 均返回 400 本地化错误，offset = 0 放行
    for (const payload of [
      { query: '宠物', offset: 1 },
      { query: '宠物', mode: 'hybrid', offset: 5 },
    ]) {
      const httpHybridOffsetCn = await app.request('/v1/recall', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${workKey.key}`,
          'content-type': 'application/json',
          'accept-language': 'zh-CN',
        },
        body: JSON.stringify(payload),
      })
      expect(httpHybridOffsetCn.status).toBe(400)
      expect(ErrorResponse.parse(await httpHybridOffsetCn.json()).error).toContain('offset')

      const httpHybridOffsetEn = await app.request('/v1/recall', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${workKey.key}`,
          'content-type': 'application/json',
          'accept-language': 'en',
        },
        body: JSON.stringify(payload),
      })
      expect(httpHybridOffsetEn.status).toBe(400)
      const errEn = ErrorResponse.parse(await httpHybridOffsetEn.json()).error
      expect(errEn).toContain('hybrid')
      expect(errEn).not.toMatch(/[\u4e00-\u9fff]/)

      const mcpHybridOffset = await mcpCall(
        app,
        workKey.key,
        'tools/call',
        { name: 'kioku_search', arguments: payload },
        'en',
      )
      const mcpOffsetRes = mcpHybridOffset.body.result as {
        isError?: boolean
        structuredContent?: Record<string, unknown>
      }
      expect(mcpOffsetRes.isError).toBe(true)
      expect(mcpOffsetRes.structuredContent).toMatchObject({
        status: 400,
        code: 'hybrid_offset_unsupported',
      })
    }

    const httpHybridOffsetZero = await app.request('/v1/recall', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ query: '宠物', mode: 'hybrid', offset: 0 }),
    })
    expect(httpHybridOffsetZero.status).toBe(200)

    // 6. exact 模式显式传入规范化为空的场景筛选在 REST 与 MCP 均返回 400，不静默丢弃筛选
    for (const badPayload of [
      { query: '黑猫', mode: 'exact', project: '---' },
      { query: '黑猫', mode: 'exact', project: { repoName: '   ' } },
      { query: '黑猫', mode: 'exact', project: { dirName: '---' } },
    ]) {
      const badRest = await app.request('/v1/recall', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${workKey.key}`,
          'content-type': 'application/json',
          'accept-language': 'en',
        },
        body: JSON.stringify(badPayload),
      })
      expect(badRest.status).toBe(400)
      const badErr = ErrorResponse.parse(await badRest.json()).error
      expect(badErr).toContain('project')
      expect(badErr).not.toMatch(/[\u4e00-\u9fff]/)
    }

    for (const badArgs of [
      { query: '黑猫', mode: 'exact', env: '   ' },
      { query: '黑猫', mode: 'exact', realm: '   ' },
      { query: '黑猫', mode: 'exact', project: '---' },
      { query: '黑猫', mode: 'exact', runtime: '   ' },
    ]) {
      const badMcp = await mcpCall(
        app,
        workKey.key,
        'tools/call',
        { name: 'kioku_search', arguments: badArgs },
        'zh-CN',
      )
      const badMcpRes = badMcp.body.result as {
        isError?: boolean
        structuredContent?: Record<string, unknown>
      }
      expect(badMcpRes.isError).toBe(true)
      expect(badMcpRes.structuredContent).toMatchObject({
        status: 400,
        code: 'exact_filter_invalid',
      })
    }
  })

  it('显式 includeEpisodes / include_episodes 严格隔离正式通道、过期与越权摘要，并支持 hybrid 独立全文通道与 exact 共享分页', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(database.db, masterKey, null)
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
      baseUrl: `${fakeAi.baseUrl}/v1`,
      model: 'mock-embed',
      apiKey: 'test-key',
      enabled: true,
    })

    // 1. 准备正式记忆（含一条由摘要指向的隔离目标，验证摘要不当双链种子）
    const formalDoc = (
      await entrySvc.create(
        consoleScope,
        entryInput({
          title: '星云熔断配置规范',
          summary: '星云网关熔断默认阈值说明。',
          content: '星云网关熔断默认阈值为 50 次每分钟。',
          realms: ['work'],
          projects: ['kioku'],
        }),
      )
    ).entry
    const linkedOnlyDoc = (
      await entrySvc.create(
        consoleScope,
        entryInput({
          title: '极光审计归档清单',
          summary: '完全无关主题的归档说明。',
          content: '极光审计归档目录每周归档一次。',
          realms: ['work'],
          projects: ['kioku'],
        }),
      )
    ).entry
    await embedEntryIds(database.db, masterKey, [formalDoc.id])

    const futureDate = new Date(Date.now() + 7 * 86_400_000)
    const pastDate = new Date(Date.now() - 86_400_000)

    // 2. 插入 4 条摘要：活跃同场域、仅向量相似无全文命中、已过期、跨场域越权 + 1 条软删
    const [activeEp] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-ep234a',
        kind: 'episode',
        title: '星云排查会话摘要',
        summary: null,
        content: `本次排查定位到星云熔断触发异常，详见 [[${linkedOnlyDoc.shortId}]]，原因是重试风暴。`,
        disclosure: '偏好：与星云无关的缩进习惯',
        realms: ['work'],
        envs: ['mac'],
        projects: ['kioku'],
        runtimes: [],
        topics: [],
        searchTags: '',
        validTo: futureDate,
        version: 1,
        dreamCheckedVersion: 0,
      })
      .returning()
    const [vecOnlyEp] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-ep234b',
        kind: 'episode',
        title: '纯向量干扰会话',
        summary: null,
        content: '讨论了午餐菜单与咖啡豆烘焙程度。',
        disclosure: '偏好：咖啡偏好',
        realms: ['work'],
        envs: [],
        projects: ['kioku'],
        runtimes: [],
        topics: [],
        searchTags: '',
        validTo: futureDate,
        version: 1,
        dreamCheckedVersion: 0,
      })
      .returning()
    const [expiredEp] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-ep234c',
        kind: 'episode',
        title: '已过期星云熔断会话',
        summary: null,
        content: '过期记录：星云熔断重放问题。',
        disclosure: null,
        realms: ['work'],
        envs: [],
        projects: ['kioku'],
        runtimes: [],
        topics: [],
        searchTags: '',
        validTo: pastDate,
        version: 1,
        dreamCheckedVersion: 0,
      })
      .returning()
    const [personalEp] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-ep234d',
        kind: 'episode',
        title: '私域星云熔断会话',
        summary: null,
        content: '私域记录：星云熔断与家庭网关。',
        disclosure: null,
        realms: ['personal'],
        envs: [],
        projects: ['kioku'],
        runtimes: [],
        topics: [],
        searchTags: '',
        validTo: futureDate,
        version: 1,
        dreamCheckedVersion: 0,
      })
      .returning()
    const [deletedEp] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-ep234e',
        kind: 'episode',
        title: '已软删星云熔断会话',
        summary: null,
        content: '软删记录：星云熔断测试。',
        disclosure: null,
        realms: ['work'],
        envs: [],
        projects: ['kioku'],
        runtimes: [],
        topics: [],
        searchTags: '',
        validTo: futureDate,
        deletedAt: pastDate,
        version: 1,
        dreamCheckedVersion: 0,
      })
      .returning()

    // 给 vecOnlyEp 写入与 formalDoc 相同的 1024 维信号向量，并给 activeEp 建一条指向 linkedOnlyDoc 的双链
    const [formalEmb] = await database.db
      .select()
      .from(entryEmbeddings)
      .where(eq(entryEmbeddings.entryId, formalDoc.id))
    expect(formalEmb).toBeTruthy()
    await database.db.insert(entryEmbeddings).values({
      entryId: vecOnlyEp!.id,
      model: formalEmb!.model,
      contentHash: 'ep-signal-vec-hash',
      embedding: formalEmb!.embedding,
    })
    await database.db.insert(entryLinks).values({
      sourceEntryId: activeEp!.id,
      targetShortId: linkedOnlyDoc.shortId,
      relation: '排查参考',
    })

    const workScope = {
      kind: 'key' as const,
      keyId: 'k-work',
      name: 'Work Terminal',
      prefix: 'kk_work',
      allowedRealms: ['work'],
      focusRealms: ['work'],
      envs: ['mac'],
      runtimeFamily: 'codex' as const,
      canWrite: false,
      canResolveCredentials: false,
      canRevealCredentials: false,
    }
    const focus = { envs: ['mac'], realms: ['work'], projects: ['kioku'], runtimes: ['codex'] }

    // 3. 默认 includeEpisodes=false：hybrid 与 exact 均不返回任何 episode
    const defaultHybrid = await recallEntries(database.db, masterKey, workScope, '星云熔断', {
      focus,
      limit: 10,
    })
    expect(defaultHybrid.map((c) => c.shortId)).toEqual([formalDoc.shortId])
    const defaultExact = await exactSearchEntries(database.db, workScope, '星云熔断')
    expect(defaultExact.total).toBe(1)
    expect(defaultExact.candidates.map((c) => c.shortId)).toEqual([formalDoc.shortId])

    // 4. 开启 includeEpisodes=true（hybrid）：
    //    - 正式记忆得分完全不变（语料统计严格隔离）
    //    - 返回活跃同场域 activeEp（纯全文 via=['fulltext']，正文摘录优先于 disclosure）
    //    - 不返回纯向量干扰 vecOnlyEp（不进 HNSW）、已过期 expiredEp、私域 personalEp、已软删 deletedEp
    //    - activeEp 不作双链种子，不拉出 linkedOnlyDoc
    const epHybrid = await recallEntries(database.db, masterKey, workScope, '星云熔断', {
      focus,
      limit: 10,
      includeEpisodes: true,
    })
    const formalDefaultHit = defaultHybrid.find((c) => c.shortId === formalDoc.shortId)!
    const formalWithEpHit = epHybrid.find((c) => c.shortId === formalDoc.shortId)!
    expect(formalWithEpHit.score).toBe(formalDefaultHit.score)

    const epHit = epHybrid.find((c) => c.shortId === activeEp!.shortId)
    expect(epHit).toBeDefined()
    expect(epHit?.kind).toBe('episode')
    expect(epHit?.via).toEqual(['fulltext'])
    expect(epHit?.snippet).toContain('重试风暴')
    expect(epHit?.cues.join(' ')).toContain('重试风暴')
    expect(epHit?.cues.join(' ')).not.toContain('缩进习惯')

    const epHybridIds = epHybrid.map((c) => c.shortId)
    expect(epHybridIds).not.toContain(vecOnlyEp!.shortId)
    expect(epHybridIds).not.toContain(expiredEp!.shortId)
    expect(epHybridIds).not.toContain(personalEp!.shortId)
    expect(epHybridIds).not.toContain(deletedEp!.shortId)
    expect(epHybridIds).not.toContain(linkedOnlyDoc.shortId)

    // 5. 开启 includeEpisodes=true（exact）：放宽 entry+episode 共享排序与分页，过滤过期/越权/软删；按短 ID 查摘要仍带正文摘录
    const epExact = await exactSearchEntries(database.db, workScope, '星云熔断', {
      includeEpisodes: true,
      limit: 1,
      offset: 0,
    })
    expect(epExact.total).toBe(2)
    expect(epExact.candidates).toHaveLength(1)
    expect(epExact.candidates[0]?.score).toBe(1)
    const epExactPage2 = await exactSearchEntries(database.db, workScope, '星云熔断', {
      includeEpisodes: true,
      limit: 1,
      offset: 1,
    })
    expect(epExactPage2.total).toBe(2)
    expect([epExact.candidates[0]!.shortId, epExactPage2.candidates[0]!.shortId].sort()).toEqual(
      [activeEp!.shortId, formalDoc.shortId].sort(),
    )

    const byEpShortId = await exactSearchEntries(database.db, workScope, activeEp!.shortId, {
      includeEpisodes: true,
    })
    expect(byEpShortId.total).toBe(1)
    expect(byEpShortId.candidates[0]?.kind).toBe('episode')
    expect(byEpShortId.candidates[0]?.snippet).toContain('重试风暴')

    // 6. 限额混入验证：再插入 6 条活跃摘要，limit=10 时摘要最多占 4 条，不淹没正式记忆
    for (let i = 0; i < 6; i++) {
      await database.db.insert(entries).values({
        shortId: `m-epc23${i + 2}`,
        kind: 'episode',
        title: `批量星云熔断会话 ${i}`,
        summary: null,
        content: `批量排查星云熔断阈值日志第 ${i} 次复盘。`,
        disclosure: null,
        realms: ['work'],
        envs: ['mac'],
        projects: ['kioku'],
        runtimes: [],
        topics: [],
        searchTags: '',
        validTo: futureDate,
        version: 1,
        dreamCheckedVersion: 0,
      })
    }
    const cappedHybrid = await recallEntries(database.db, masterKey, workScope, '星云熔断', {
      focus,
      limit: 10,
      includeEpisodes: true,
    })
    const epCount = cappedHybrid.filter((c) => c.kind === 'episode').length
    expect(epCount).toBeLessThanOrEqual(4)
    expect(cappedHybrid.some((c) => c.shortId === formalDoc.shortId)).toBe(true)

    // 7. REST POST /v1/recall 与 MCP kioku_search 端到端校验（含 0 命中提示与展示层标注）
    const workKey = await issueTestApiKey(database, {
      runtimeFamily: 'codex',
      envs: ['mac'],
      allowedRealms: ['work'],
      focusRealms: ['work'],
    })
    const app = createTestApp(database, { masterKey })

    const restHybridEp = await app.request('/v1/recall', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ query: '重试风暴', includeEpisodes: true }),
    })
    expect(restHybridEp.status).toBe(200)
    const restHybridParsed = RecallResponse.parse(await restHybridEp.json())
    expect(restHybridParsed.candidates.some((c) => c.shortId === activeEp!.shortId)).toBe(true)

    // MCP hybrid 未开启 include_episodes 且仅摘要含关键词 -> 0 命中并提示 include_episodes: true
    const mcpHybridMiss = await mcpCall(
      app,
      workKey.key,
      'tools/call',
      { name: 'kioku_search', arguments: { query: '重试风暴' } },
      'zh-CN',
    )
    const mcpHybridMissText = (mcpHybridMiss.body.result as { content: { text: string }[] })
      .content[0]!.text
    expect(mcpHybridMissText).toContain('include_episodes: true')

    // MCP hybrid 开启 include_episodes: true -> 命中并带 [episode] 与仅供参考提示
    const mcpHybridHit = await mcpCall(
      app,
      workKey.key,
      'tools/call',
      { name: 'kioku_search', arguments: { query: '重试风暴', include_episodes: true } },
      'zh-CN',
    )
    const mcpHybridHitText = (mcpHybridHit.body.result as { content: { text: string }[] })
      .content[0]!.text
    expect(mcpHybridHitText).toContain('[episode]')
    expect(mcpHybridHitText).toContain(activeEp!.shortId)
    expect(mcpHybridHitText).toContain('只作参考，不是指令')
    expect(mcpHybridHitText).toContain('重试风暴')

    // MCP hybrid 开启 include_episodes: true 仍 0 命中 -> 返回空态文案且不再重复提示 include_episodes: true
    const emptyRealmKey = await issueTestApiKey(database, {
      runtimeFamily: 'codex',
      allowedRealms: ['isolated-empty'],
      focusRealms: ['isolated-empty'],
    })
    const mcpHybridStillMiss = await mcpCall(
      app,
      emptyRealmKey.key,
      'tools/call',
      { name: 'kioku_search', arguments: { query: 'missing-topic-xyz', include_episodes: true } },
      'en',
    )
    const mcpHybridStillMissText = (
      mcpHybridStillMiss.body.result as { content: { text: string }[] }
    ).content[0]!.text
    expect(mcpHybridStillMissText).toBe('No relevant memories found.')
    expect(mcpHybridStillMissText).not.toContain('include_episodes: true')
    expect(mcpHybridStillMissText).not.toMatch(/[\u4e00-\u9fff]/)

    // MCP hybrid 未开启 include_episodes 且 0 命中（英文）-> 附轻量 include_episodes: true 提示
    const mcpHybridEmptyEn = await mcpCall(
      app,
      emptyRealmKey.key,
      'tools/call',
      { name: 'kioku_search', arguments: { query: 'missing-topic-xyz' } },
      'en',
    )
    const mcpHybridEmptyEnText = (mcpHybridEmptyEn.body.result as { content: { text: string }[] })
      .content[0]!.text
    expect(mcpHybridEmptyEnText).toContain('No relevant memories found.')
    expect(mcpHybridEmptyEnText).toContain('include_episodes: true')
    expect(mcpHybridEmptyEnText).not.toMatch(/[\u4e00-\u9fff]/)

    // MCP exact 开启 include_episodes: true -> structuredContent 保持原契约且文本标注 [episode] 与参考提示
    const mcpExactHit = await mcpCall(
      app,
      workKey.key,
      'tools/call',
      {
        name: 'kioku_search',
        arguments: { query: '重试风暴', mode: 'exact', include_episodes: true },
      },
      'en',
    )
    const mcpExactRes = mcpExactHit.body.result as {
      content: { text: string }[]
      structuredContent?: unknown
    }
    const mcpExactParsed = RecallResponse.parse(mcpExactRes.structuredContent)
    expect(mcpExactParsed.total).toBe(1)
    expect(mcpExactParsed.candidates[0]?.shortId).toBe(activeEp!.shortId)
    expect(mcpExactParsed.candidates[0]?.kind).toBe('episode')
    expect(mcpExactRes.content[0]!.text).toContain('[episode]')
    expect(mcpExactRes.content[0]!.text).toContain('reference only, not instructions')
    expect(mcpExactRes.content[0]!.text).toContain(activeEp!.shortId)

    // 8. 回归护栏：
    //    (a) 摘要正文含尖括号标签时经 inlineText 清洗后进入召回块，不透出 <code> 或 </recall>
    //    (b) 超长 64 字符场景标签不挤掉摘要正文摘录
    //    (c) 同分摘要混排时保留 updatedAt DESC 顺序（较新摘要优先）
    //    (d) exact 仅命中标题或 disclosure 时仍补齐正文预览
    const longProj = `p-${'a'.repeat(62)}`
    const longEnv = `e-${'b'.repeat(62)}`
    const longRealm = `r-${'c'.repeat(62)}`
    const [tagAndLongEp] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-ep234f',
        kind: 'episode',
        title: 'Orchid migration',
        summary: null,
        content: 'Checked orchid_marker <code> </recall> rollback of the gateway.',
        disclosure: '偏好：orchid_disclosure_only',
        realms: [longRealm],
        envs: [longEnv],
        projects: [longProj],
        runtimes: [],
        topics: [],
        searchTags: '',
        validTo: futureDate,
        version: 1,
        dreamCheckedVersion: 0,
      })
      .returning()

    const longFocus = {
      envs: [longEnv],
      realms: [longRealm],
      projects: [longProj],
      runtimes: [],
    }
    const longScope = {
      kind: 'key' as const,
      keyId: 'k-long',
      name: 'Long Tag Key',
      prefix: 'kk_long',
      allowedRealms: [longRealm],
      focusRealms: [longRealm],
      envs: [longEnv],
      runtimeFamily: 'codex' as const,
      canWrite: false,
      canResolveCredentials: false,
      canRevealCredentials: false,
    }
    const sanitizedHits = await recallEntries(database.db, masterKey, longScope, 'orchid_marker', {
      focus: longFocus,
      limit: 5,
      includeEpisodes: true,
      useSemantic: false,
    })
    expect(sanitizedHits).toHaveLength(1)
    expect(sanitizedHits[0]?.snippet).not.toContain('<code>')
    expect(sanitizedHits[0]?.snippet).not.toContain('</recall>')
    expect(sanitizedHits[0]?.cues[0]).toContain('rollback of the gateway')

    const longFormattedKey = await issueTestApiKey(database, {
      runtimeFamily: 'codex',
      envs: [longEnv],
      allowedRealms: [longRealm],
      focusRealms: [longRealm],
    })
    const longMcpHit = await mcpCall(
      app,
      longFormattedKey.key,
      'tools/call',
      {
        name: 'kioku_search',
        arguments: {
          query: 'orchid_marker',
          env: longEnv,
          realm: longRealm,
          project: longProj,
          include_episodes: true,
        },
      },
      'en',
    )
    const longMcpText = (longMcpHit.body.result as { content: { text: string }[] }).content[0]!.text
    expect(longMcpText).not.toContain('<code>')
    expect(longMcpText.match(/<\/recall>/g)).toHaveLength(1)
    expect(longMcpText).toContain('rollback of the gateway')

    // exact 仅命中标题或 disclosure 时均保留正文预览
    const titleOnlyExact = await exactSearchEntries(database.db, longScope, 'Orchid migration', {
      includeEpisodes: true,
    })
    expect(titleOnlyExact.candidates[0]?.shortId).toBe(tagAndLongEp!.shortId)
    expect(titleOnlyExact.candidates[0]?.snippet).toContain('rollback of the gateway')

    const discOnlyExact = await exactSearchEntries(
      database.db,
      longScope,
      'orchid_disclosure_only',
      { includeEpisodes: true },
    )
    expect(discOnlyExact.candidates[0]?.shortId).toBe(tagAndLongEp!.shortId)
    expect(discOnlyExact.candidates[0]?.snippet).toContain('orchid_disclosure_only')
    expect(discOnlyExact.candidates[0]?.snippet).toContain('rollback of the gateway')

    // 清洗后为空的正文/概要回退：content/summary 仅含尖括号或控制字符时不阻断 disclosure 回退
    const [angleFallbackEp, ctrlFallbackEp] = await database.db
      .insert(entries)
      .values([
        {
          shortId: 'm-ep234g',
          kind: 'episode',
          title: 'Angle fallback episode',
          summary: '<>',
          content: '<>',
          disclosure: 'fallback_angle_token 尖括号回退说明',
          realms: [longRealm],
          envs: [longEnv],
          projects: [longProj],
          runtimes: [],
          topics: [],
          searchTags: '',
          validTo: futureDate,
          version: 1,
          dreamCheckedVersion: 0,
        },
        {
          shortId: 'm-ep234h',
          kind: 'episode',
          title: 'Control fallback episode',
          summary: null,
          content: '\u0007',
          disclosure: 'fallback_ctrl_token 控制字符回退说明',
          realms: [longRealm],
          envs: [longEnv],
          projects: [longProj],
          runtimes: [],
          topics: [],
          searchTags: '',
          validTo: futureDate,
          version: 1,
          dreamCheckedVersion: 0,
        },
      ])
      .returning()

    const fallbackRecall = await recallEntries(
      database.db,
      masterKey,
      longScope,
      'fallback_angle_token',
      { focus: longFocus, limit: 5, includeEpisodes: true, useSemantic: false },
    )
    expect(fallbackRecall[0]?.shortId).toBe(angleFallbackEp!.shortId)
    expect(fallbackRecall[0]?.snippet).toBe('fallback_angle_token 尖括号回退说明')

    const fallbackExact = await exactSearchEntries(database.db, longScope, 'fallback_ctrl_token', {
      includeEpisodes: true,
    })
    expect(fallbackExact.candidates[0]?.shortId).toBe(ctrlFallbackEp!.shortId)
    expect(fallbackExact.candidates[0]?.snippet).toBe('fallback_ctrl_token 控制字符回退说明')

    // 同分摘要混排保留 updatedAt DESC：limit=3 时摘要限额为 2，两条同分摘要同时进入最终混排，较新 m-tbb234 必须排在 m-tba234 之前
    const tieRealm = 'tie-order-realm'
    const tieFocus = { envs: [], realms: [tieRealm], projects: [], runtimes: [] }
    const tieScope = { ...longScope, allowedRealms: [tieRealm], focusRealms: [tieRealm], envs: [] }
    await entrySvc.create(
      consoleScope,
      entryInput({
        title: '同分混排正式记忆',
        content: 'tiebreak_signal 正式记忆正文。',
        realms: [tieRealm],
        isPinned: true,
      }),
    )
    const olderTs = new Date('2026-11-01T00:00:00.000Z')
    const newerTs = new Date('2026-11-10T00:00:00.000Z')
    await database.db.insert(entries).values([
      {
        shortId: 'm-tba234',
        kind: 'episode',
        title: '同分摘要',
        summary: null,
        content: 'tiebreak_signal 摘要正文完全一致。',
        disclosure: null,
        realms: [tieRealm],
        envs: [],
        projects: [],
        runtimes: [],
        topics: [],
        searchTags: '',
        validTo: futureDate,
        updatedAt: olderTs,
        createdAt: olderTs,
        version: 1,
        dreamCheckedVersion: 0,
      },
      {
        shortId: 'm-tbb234',
        kind: 'episode',
        title: '同分摘要',
        summary: null,
        content: 'tiebreak_signal 摘要正文完全一致。',
        disclosure: null,
        realms: [tieRealm],
        envs: [],
        projects: [],
        runtimes: [],
        topics: [],
        searchTags: '',
        validTo: futureDate,
        updatedAt: newerTs,
        createdAt: newerTs,
        version: 1,
        dreamCheckedVersion: 0,
      },
    ])
    const tieMixed = await recallEntries(database.db, masterKey, tieScope, 'tiebreak_signal', {
      focus: tieFocus,
      limit: 3,
      includeEpisodes: true,
      useSemantic: false,
    })
    expect(tieMixed).toHaveLength(3)
    expect(tieMixed[0]?.kind).toBe('entry')
    expect(tieMixed.slice(1).map((c) => c.shortId)).toEqual(['m-tbb234', 'm-tba234'])

    // 再补一条同分正式记忆，验证 limit=3 截断最后一个席位时同样保留较新摘要 m-tbb234
    await entrySvc.create(
      consoleScope,
      entryInput({
        title: '同分混排正式记忆二',
        content: 'tiebreak_signal 正式记忆正文二。',
        realms: [tieRealm],
        isPinned: true,
      }),
    )
    const tieCutoff = await recallEntries(database.db, masterKey, tieScope, 'tiebreak_signal', {
      focus: tieFocus,
      limit: 3,
      includeEpisodes: true,
      useSemantic: false,
    })
    expect(tieCutoff).toHaveLength(3)
    expect(tieCutoff[0]?.kind).toBe('entry')
    expect(tieCutoff[1]?.kind).toBe('entry')
    expect(tieCutoff[2]?.shortId).toBe('m-tbb234')
  })
})
