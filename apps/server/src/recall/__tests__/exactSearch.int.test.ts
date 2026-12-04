import { ErrorResponse, RecallResponse } from '@kioku/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { entries } from '../../db/schema'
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

    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )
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
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )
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
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )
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
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )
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
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )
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
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )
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
})
