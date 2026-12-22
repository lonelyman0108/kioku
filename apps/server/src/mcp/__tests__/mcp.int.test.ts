import { CredentialMeta, EntryBrowseResponse, EntryDetailResponse } from '@kioku/contracts'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { EntryService } from '../../memory/service'
import {
  createTestApp,
  entryInput,
  issueTestApiKey,
  openTestDatabase,
  resetDatabase,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'

async function mcpRpc(
  app: ReturnType<typeof createTestApp>,
  key: string,
  method: string,
  params: Record<string, unknown> = {},
  id = 1,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await app.request('/v1/mcp', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  })
  const text = await res.text()
  // Streamable HTTP 可能回纯 JSON 或 SSE data 行，两种都解析
  const jsonText = text.startsWith('event:')
    ? (text
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => l.slice(6))
        .pop() ?? '{}')
    : text
  return { status: res.status, body: JSON.parse(jsonText) as Record<string, unknown> }
}

describe.skipIf(!testDatabaseUrl)('无状态 MCP 服务与 9 个扁平工具', () => {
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

  it('GET /v1/mcp 返回 405，tools/list 暴露 9 个工具且全链路 CRUD/检索/凭据元数据隔离生效', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const credSvc = new CredentialService(database.db, masterKey)

    await credSvc.create({
      slug: 'work-token',
      label: 'Work Token',
      description: '发布流水线凭据',
      value: 'SUPER_SECRET_NEVER_IN_MCP',
      allowedRealms: ['work'],
    })
    await credSvc.create({
      slug: 'prod-pg',
      label: '生产主库',
      description: '核心业务数据库',
      kind: 'database',
      fields: {
        host: 'pg-hidden-host.internal',
        username: 'svc_hidden_user',
        password: 'DB_SECRET_NEVER_IN_MCP',
        url: 'postgres://svc_hidden_user:DB_SECRET_NEVER_IN_MCP@pg-hidden-host.internal:5432/app',
      },
      allowedRealms: ['work'],
    })
    await credSvc.create({
      slug: 'github-login',
      label: 'GitHub 管理员',
      kind: 'login',
      fields: {
        url: 'https://github.com/login',
        username: 'admin-hidden-login',
      },
      allowedRealms: ['work'],
    })
    await credSvc.create({
      slug: 'personal-token',
      label: 'Personal Token',
      value: 'PERSONAL_SECRET',
      allowedRealms: ['personal'],
    })

    const workKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      envs: ['mac'],
      allowedRealms: ['work'],
      canWrite: true,
      canResolveCredentials: true,
    })
    const readOnlyKey = await issueTestApiKey(database, {
      runtimeFamily: 'mcp',
      allowedRealms: ['work'],
      canWrite: false,
      canResolveCredentials: false,
    })

    // GET /v1/mcp 不提供长连接 SSE，返回 405
    const getRes = await app.request('/v1/mcp', {
      headers: { authorization: `Bearer ${workKey.key}` },
    })
    expect(getRes.status).toBe(405)

    // 1. tools/list 暴露工具（默认 canRevealCredentials=false，含 list/save、不含 reveal）
    const listRes = await mcpRpc(app, workKey.key, 'tools/list')
    expect(listRes.status).toBe(200)
    const tools = (listRes.body.result as { tools: { name: string }[] }).tools
    expect(tools.map((t) => t.name).sort()).toEqual([
      'kioku_boot',
      'kioku_browse',
      'kioku_create',
      'kioku_delete',
      'kioku_get',
      'kioku_history',
      'kioku_list_credentials',
      'kioku_save_credential',
      'kioku_search',
      'kioku_update',
    ])

    // 2. kioku_create 创建常驻词条并附带 structuredContent
    const created = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_create',
      arguments: {
        title: '服务发布手册',
        content: '发布前先运行全量门禁，需要凭据时引用 {{cred:work-token}}。',
        is_pinned: true,
        envs: ['mac'],
        realms: ['work'],
        projects: ['kioku'],
        topics: ['release'],
      },
    })
    const createResult = created.body.result as {
      content: { text: string }[]
      structuredContent?: unknown
      isError?: boolean
    }
    const createText = createResult.content[0]!.text
    expect(createResult.isError).not.toBe(true)
    const createdDetail = EntryDetailResponse.parse(createResult.structuredContent)
    expect(createdDetail.entry.title).toBe('服务发布手册')
    expect(createdDetail.entry.version).toBe(1)
    const shortIdMatch = createText.match(/m-[2-9a-hjkmnp-tv-z]{6,8}/)
    expect(shortIdMatch).not.toBeNull()
    const shortId = shortIdMatch![0]!
    expect(createdDetail.entry.shortId).toBe(shortId)

    // 越权写入 personal 场域或显式写入无场域全局词条必须被拦截，省略 realms 时自动继承当前默认场域
    const autoInherited = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_create',
      arguments: {
        title: '默认场域继承验证',
        content: '省略 realms 时自动归入 work 场域。',
      },
    })
    const autoInheritedResult = autoInherited.body.result as {
      isError?: boolean
      structuredContent?: unknown
    }
    expect(autoInheritedResult.isError).not.toBe(true)
    expect(EntryDetailResponse.parse(autoInheritedResult.structuredContent).entry.realms).toEqual([
      'work',
    ])

    const explicitGlobal = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_create',
      arguments: {
        title: '显式空场域写穿',
        content: '受限密钥不得显式写入全局词条',
        realms: [],
      },
    })
    const explicitGlobalResult = explicitGlobal.body.result as {
      isError?: boolean
      structuredContent?: Record<string, unknown>
    }
    expect(explicitGlobalResult.isError).toBe(true)
    expect(explicitGlobalResult.structuredContent).toMatchObject({ status: 403 })

    const crossRealm = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_create',
      arguments: {
        title: '越权词条',
        content: '不应写入',
        realms: ['personal'],
      },
    })
    const crossRealmResult = crossRealm.body.result as {
      isError?: boolean
      structuredContent?: Record<string, unknown>
    }
    expect(crossRealmResult.isError).toBe(true)
    expect(crossRealmResult.structuredContent).toMatchObject({ status: 403 })
    expect(typeof crossRealmResult.structuredContent?.error).toBe('string')

    // 只读且无凭据权限密钥仅暴露 5 个只读记忆工具，且直接调用未注册写工具被拒绝
    const roListRes = await mcpRpc(app, readOnlyKey.key, 'tools/list')
    expect(roListRes.status).toBe(200)
    const roTools = (roListRes.body.result as { tools: { name: string }[] }).tools
    expect(roTools.map((t) => t.name).sort()).toEqual([
      'kioku_boot',
      'kioku_browse',
      'kioku_get',
      'kioku_history',
      'kioku_search',
    ])
    const roCreate = await mcpRpc(app, readOnlyKey.key, 'tools/call', {
      name: 'kioku_create',
      arguments: { title: '只读测试', content: '不应写入' },
    })
    const roCreateResult = roCreate.body.result as {
      isError?: boolean
      content?: { text: string }[]
    }
    expect(roCreateResult.isError).toBe(true)
    expect(roCreateResult.content?.[0]?.text).toContain('Tool kioku_create not found')

    // 3. kioku_boot / kioku_search / kioku_get / kioku_browse
    const bootRes = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_boot',
      arguments: { project: 'kioku' },
    })
    expect((bootRes.body.result as { content: { text: string }[] }).content[0]!.text).toContain(
      shortId,
    )

    const searchRes = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_search',
      arguments: { query: '发布门禁' },
    })
    expect((searchRes.body.result as { content: { text: string }[] }).content[0]!.text).toContain(
      shortId,
    )

    const getResTool = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_get',
      arguments: { id: shortId },
    })
    const getResult = getResTool.body.result as {
      content: { text: string }[]
      structuredContent?: unknown
    }
    expect(getResult.content[0]!.text).toContain('服务发布手册')
    const fetchedDetail = EntryDetailResponse.parse(getResult.structuredContent)
    expect(fetchedDetail.entry.shortId).toBe(shortId)
    expect(fetchedDetail.entry.content).toContain('{{cred:work-token}}')

    // 查询不存在的词条应返回 isError 与 404 结构化错误
    const notFoundRes = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_get',
      arguments: { id: 'm-222222' },
    })
    const notFoundResult = notFoundRes.body.result as {
      isError?: boolean
      structuredContent?: Record<string, unknown>
    }
    expect(notFoundResult.isError).toBe(true)
    expect(notFoundResult.structuredContent).toMatchObject({ status: 404 })
    expect(typeof notFoundResult.structuredContent?.error).toBe('string')

    const browseRes = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_browse',
      arguments: { group_by: 'project' },
    })
    const browseResult = browseRes.body.result as {
      content: { text: string }[]
      structuredContent?: unknown
    }
    expect(browseResult.content[0]!.text).toContain('kioku')
    const browsed = EntryBrowseResponse.parse(browseResult.structuredContent)
    expect(browsed.groupBy).toBe('project')
    expect(browsed.groups[0]?.items.map((item) => item.shortId)).toContain(shortId)

    // 4. kioku_list_credentials：只返回允许场域的元数据，永不泄露明文；无凭据权限密钥不注册该工具，直接调用返回未找到错误
    const credsRes = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_list_credentials',
      arguments: {},
    })
    const credsResult = credsRes.body.result as {
      content: { text: string }[]
      structuredContent?: { items?: unknown[] }
    }
    const credsText = credsResult.content[0]!.text
    expect(credsText).toContain('work-token')
    expect(credsText).toContain('`prod-pg`（生产主库）')
    expect(credsText).not.toContain('数据库连接')
    expect(credsText).not.toContain('通用单值')
    expect(credsText).toContain('`url`（机密，默认）')
    expect(credsText).toContain('`host`（明文）')
    expect(credsText).toContain('`password`（机密）')
    expect(credsText).toContain('github-login')
    expect(credsText).not.toContain('{{cred:')
    expect(credsText).toContain('kioku run -e VAR=<slug>#<field>')
    expect(credsText).not.toContain('personal-token')
    expect(credsText).not.toContain('SUPER_SECRET_NEVER_IN_MCP')
    expect(credsText).not.toContain('DB_SECRET_NEVER_IN_MCP')
    // 显式非机密字段（secret: false）派生的网址与用户名可作为检索元数据展示，机密连接串与密码绝不泄露
    expect(credsText).toContain('pg-hidden-host.internal')
    expect(credsText).toContain('svc_hidden_user')
    expect(credsText).toContain('admin-hidden-login')
    const credItems = (credsResult.structuredContent?.items ?? []).map((item) =>
      CredentialMeta.parse(item),
    )
    expect(credItems.map((c) => c.slug).sort()).toEqual(['github-login', 'prod-pg', 'work-token'])
    const pgMeta = credItems.find((c) => c.slug === 'prod-pg')!
    expect(pgMeta.kind).toBe('database')
    expect(pgMeta.primaryField).toBe('url')
    expect(pgMeta.fieldMeta.map((f) => f.name)).toEqual(['url', 'host', 'username', 'password'])

    const noCredPerm = await mcpRpc(app, readOnlyKey.key, 'tools/call', {
      name: 'kioku_list_credentials',
      arguments: {},
    })
    const noCredResult = noCredPerm.body.result as {
      isError?: boolean
      content?: { text: string }[]
    }
    expect(noCredResult.isError).toBe(true)
    expect(noCredResult.content?.[0]?.text).toContain('Tool kioku_list_credentials not found')

    // 5. kioku_update（含乐观锁冲突 409）与 kioku_delete
    const updRes = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_update',
      arguments: { id: shortId, expected_version: 1, title: '服务发布手册（已更新）' },
    })
    const updResult = updRes.body.result as {
      isError?: boolean
      structuredContent?: unknown
    }
    expect(updResult.isError).not.toBe(true)
    const updatedDetail = EntryDetailResponse.parse(updResult.structuredContent)
    expect(updatedDetail.entry.title).toBe('服务发布手册（已更新）')
    expect(updatedDetail.entry.version).toBe(2)

    const conflictRes = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_update',
      arguments: { id: shortId, expected_version: 1, title: '过期版本写入' },
    })
    const conflictResult = conflictRes.body.result as {
      isError?: boolean
      structuredContent?: Record<string, unknown>
    }
    expect(conflictResult.isError).toBe(true)
    expect(conflictResult.structuredContent).toMatchObject({ status: 409 })
    expect(typeof conflictResult.structuredContent?.error).toBe('string')

    const delRes = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_delete',
      arguments: { id: shortId },
    })
    const delResult = delRes.body.result as {
      isError?: boolean
      structuredContent?: Record<string, unknown>
    }
    expect(delResult.isError).not.toBe(true)
    expect(delResult.structuredContent).toEqual({ deleted: true, id: shortId })
  })

  it('支持 kioku_get 大纲/小节直取、kioku_update 局部 patch 与软提醒，以及带场域隔离的 kioku_history', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const workKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      allowedRealms: ['work'],
      canWrite: true,
    })
    const personalKey = await issueTestApiKey(database, {
      runtimeFamily: 'codex',
      allowedRealms: ['personal'],
      canWrite: true,
    })

    const created = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_create',
      arguments: {
        title: '网络架构手册',
        summary: '主路由负责拨号，核心交换负责万兆汇聚。',
        content: [
          '# 网络架构手册',
          '',
          '## 拓扑结构',
          '- 主路由 127.0.0.1',
          '',
          '## 关键禁令',
          '- 严禁破坏既有端口划分',
        ].join('\n'),
        realms: ['work'],
        change_summary: '初始化网络架构手册',
      },
    })
    const createRes = created.body.result as {
      content: { text: string }[]
      structuredContent?: unknown
    }
    const detail = EntryDetailResponse.parse(createRes.structuredContent)
    expect(detail.warnings?.some((w) => w.code === 'content_repeats_title')).toBe(true)
    expect(createRes.content[0]!.text).toContain('更新：')
    expect(createRes.content[0]!.text).toContain('现行概要：主路由负责拨号')

    // kioku_get view=outline 与 section 按需直取
    const outlineRes = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_get',
      arguments: { id: detail.entry.shortId, view: 'outline' },
    })
    const outlineText = (outlineRes.body.result as { content: { text: string }[] }).content[0]!.text
    expect(outlineText).toContain('## 正文大纲')
    expect(outlineText).toContain('拓扑结构')
    expect(outlineText).toContain('关键禁令')

    const secRes = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_get',
      arguments: { id: detail.entry.shortId, section: '关键禁令' },
    })
    const secText = (secRes.body.result as { content: { text: string }[] }).content[0]!.text
    expect(secText).toContain('严禁破坏既有端口划分')
    expect(secText).not.toContain('主路由 127.0.0.1')

    // kioku_update 局部 patch + change_summary
    const patched = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_update',
      arguments: {
        id: detail.entry.shortId,
        expected_version: 1,
        patch: {
          kind: 'insert_under_heading',
          heading: '关键禁令',
          text: '- 变更前先导出配置快照',
        },
        change_summary: '补充变更前导出快照要求',
      },
    })
    const patchedDetail = EntryDetailResponse.parse(
      (patched.body.result as { structuredContent?: unknown }).structuredContent,
    )
    expect(patchedDetail.entry.version).toBe(2)
    expect(patchedDetail.entry.content).toContain('变更前先导出配置快照')
    expect(patchedDetail.entry.lastChangeSummary).toBe('补充变更前导出快照要求')

    // kioku_history 默认轻量时间线不返回大 snapshot；传 version 返回快照；跨场域密钥被 404 隔离
    const histTimeline = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_history',
      arguments: { id: detail.entry.shortId },
    })
    const histResult = histTimeline.body.result as {
      content: { text: string }[]
      structuredContent?: { items: Array<{ snapshot?: unknown; changeSummary?: string | null }> }
    }
    expect(histResult.content[0]!.text).toContain('补充变更前导出快照要求')
    expect(histResult.structuredContent?.items).toHaveLength(2)
    expect(histResult.structuredContent?.items[0]?.snapshot).toBeUndefined()

    const histV1 = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_history',
      arguments: { id: detail.entry.shortId, version: 1 },
    })
    const histV1Result = histV1.body.result as {
      content: { text: string }[]
      structuredContent?: { items: Array<{ snapshot?: { version: number } }> }
    }
    expect(histV1Result.content[0]!.text).toContain('历史版本')
    expect(histV1Result.structuredContent?.items[0]?.snapshot?.version).toBe(1)

    const crossRealmHist = await mcpRpc(app, personalKey.key, 'tools/call', {
      name: 'kioku_history',
      arguments: { id: detail.entry.shortId },
    })
    const crossResult = crossRealmHist.body.result as {
      isError?: boolean
      structuredContent?: Record<string, unknown>
    }
    expect(crossResult.isError).toBe(true)
    expect(crossResult.structuredContent).toMatchObject({ status: 404 })

    // kioku_create 支持 boot_mode='index' 与自定义 runtimes，kioku_boot 支持 runtime 覆盖
    const indexCreated = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_create',
      arguments: {
        title: 'ZCode 索引参考',
        summary: '自定义客户端参考手册概要。',
        content: '详细参考内容。',
        realms: ['work'],
        runtimes: ['zcode'],
        boot_mode: 'index',
      },
    })
    const indexDetail = EntryDetailResponse.parse(
      (indexCreated.body.result as { structuredContent?: unknown }).structuredContent,
    )
    expect(indexDetail.entry.bootMode).toBe('index')
    expect(indexDetail.entry.isPinned).toBe(true)
    expect(indexDetail.entry.runtimes).toEqual(['zcode'])

    const zcodeBoot = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_boot',
      arguments: { runtime: 'zcode' },
    })
    const zcodeBootText = (zcodeBoot.body.result as { content: { text: string }[] }).content[0]!
      .text
    expect(zcodeBootText).toContain(indexDetail.entry.shortId)
    expect(zcodeBootText).toContain('## 常驻记忆目录')
  })

  it('kioku_search exact 仅在调用方显式传场景筛选且 total=0 时追加中性提示，密钥自带边界与翻页越界不触发', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }
    const entrySvc = new EntryService(database.db, masterKey, null)

    await entrySvc.create(
      consoleScope,
      entryInput({
        title: '精确筛选提示样本',
        content: '排查标识 exact-sentinel-token 位于此处。',
        envs: ['mac'],
        realms: ['work'],
        projects: ['kioku'],
        runtimes: ['codex'],
      }),
    )

    // 密钥自带 envs、allowedRealms 与 focusRealms，但不应触发显式筛选零命中提示
    const scopedKey = await issueTestApiKey(database, {
      name: 'exact-scoped-key',
      runtimeFamily: 'codex',
      envs: ['mac'],
      allowedRealms: ['work'],
      focusRealms: ['work'],
      canWrite: false,
      canResolveCredentials: false,
    })

    // 1. 未传显式场景筛选且 total=0：不出现移除筛选提示，structuredContent 结构不变
    const noFilterEmpty = await mcpRpc(app, scopedKey.key, 'tools/call', {
      name: 'kioku_search',
      arguments: { query: 'missing-exact-term', mode: 'exact' },
    })
    const noFilterRes = noFilterEmpty.body.result as {
      content: { text: string }[]
      structuredContent?: Record<string, unknown>
    }
    expect(noFilterRes.structuredContent).toEqual({
      mode: 'exact',
      total: 0,
      offset: 0,
      candidates: [],
    })
    expect(noFilterRes.content[0]!.text).not.toContain('当前场景筛选下没有匹配项')

    // 2. 分别显式传 env / realm / project / runtime 且 total=0：追加中性提示且 structuredContent 不变
    for (const filterArgs of [
      { env: 'linux' },
      { realm: 'personal' },
      { project: 'other-repo' },
      { runtime: 'claudecode' },
    ]) {
      const filteredEmpty = await mcpRpc(app, scopedKey.key, 'tools/call', {
        name: 'kioku_search',
        arguments: { query: 'exact-sentinel-token', mode: 'exact', ...filterArgs },
      })
      const filteredRes = filteredEmpty.body.result as {
        content: { text: string }[]
        structuredContent?: Record<string, unknown>
      }
      expect(filteredRes.structuredContent).toEqual({
        mode: 'exact',
        total: 0,
        offset: 0,
        candidates: [],
      })
      expect(filteredRes.content[0]!.text).toContain('当前场景筛选下没有匹配项')
    }

    // 3. 显式筛选命中 1 条但 offset 越界（total=1, offset=5）：维持原翻页越界提示，不追加场景筛选提示
    const outOfRange = await mcpRpc(app, scopedKey.key, 'tools/call', {
      name: 'kioku_search',
      arguments: {
        query: 'exact-sentinel-token',
        mode: 'exact',
        project: 'kioku',
        offset: 5,
      },
    })
    const outOfRangeRes = outOfRange.body.result as {
      content: { text: string }[]
      structuredContent?: Record<string, unknown>
    }
    expect(outOfRangeRes.structuredContent).toEqual({
      mode: 'exact',
      total: 1,
      offset: 5,
      candidates: [],
    })
    expect(outOfRangeRes.content[0]!.text).toContain('offset=5')
    expect(outOfRangeRes.content[0]!.text).not.toContain('当前场景筛选下没有匹配项')

    // 4. 显式筛选正常命中：返回结果且不附零命中提示
    const matched = await mcpRpc(app, scopedKey.key, 'tools/call', {
      name: 'kioku_search',
      arguments: {
        query: 'exact-sentinel-token',
        mode: 'exact',
        project: 'kioku',
      },
    })
    const matchedRes = matched.body.result as {
      content: { text: string }[]
      structuredContent?: { total: number; candidates: unknown[] }
    }
    expect(matchedRes.structuredContent?.total).toBe(1)
    expect(matchedRes.structuredContent?.candidates).toHaveLength(1)
    expect(matchedRes.content[0]!.text).not.toContain('当前场景筛选下没有匹配项')
  })
})
