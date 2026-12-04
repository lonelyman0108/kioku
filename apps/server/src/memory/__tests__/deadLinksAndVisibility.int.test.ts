import {
  EntryDetailResponse,
  HygieneSweepApplyResponse,
  HygieneSweepPreviewResponse,
} from '@kioku/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { dreamSuggestions, entries } from '../../db/schema'
import { hydrateDreamSuggestions } from '../../extraction/dream'
import { extractUnresolvedWikiLinks, formatDeleteResult, formatEntryDetail } from '../../mcp/format'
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
import { EntryService } from '../service'

const CONSOLE = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

function entryInput(overrides: {
  title: string
  content: string
  realms?: string[]
  summary?: string | null
  topics?: string[]
}) {
  return {
    title: overrides.title,
    content: overrides.content,
    isPinned: false,
    envs: [],
    realms: overrides.realms ?? [],
    projects: [],
    runtimes: [],
    topics: overrides.topics ?? [],
    ...(overrides.summary !== undefined ? { summary: overrides.summary } : {}),
  }
}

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
  const jsonText = text.startsWith('event:')
    ? (text
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => l.slice(6))
        .pop() ?? '{}')
    : text
  return { status: res.status, body: JSON.parse(jsonText) as Record<string, unknown> }
}

describe('MCP 断链格式化与反链删除提示纯函数', () => {
  it('extractUnresolvedWikiLinks 排除自链与已解析出链，formatEntryDetail 按作用域区分文案', () => {
    const selfId = 'm-234aaa'
    const liveId = 'm-234bbb'
    const deadId = 'm-234ccc'
    const unresolved = extractUnresolvedWikiLinks(
      selfId,
      `自链 [[${selfId}]]，活链 [[${liveId}]]，断链 [[${deadId}]]，代码块 \`[[m-234ddd]]\`，重复 [[${deadId}|旧标题]]。`,
      [{ shortId: liveId }],
    )
    expect(unresolved).toEqual([deadId])

    const sampleDetail: EntryDetailResponse = {
      entry: {
        id: '10000000-0000-4000-8000-000000000001',
        shortId: selfId,
        kind: 'entry',
        title: '网络拓扑说明',
        summary: null,
        content: `自链 [[${selfId}]] 与活链 [[${liveId}]] 及断链 [[${deadId}]]。`,
        disclosure: null,
        isPinned: false,
        bootMode: 'none',
        envs: [],
        realms: [],
        projects: [],
        runtimes: [],
        topics: [],
        deviceKey: null,
        projectSlug: null,
        validTo: null,
        verifiedAt: null,
        lastChangeSummary: null,
        version: 1,
        deletedAt: null,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
      outboundLinks: [
        { shortId: liveId, title: '主路由配置', kind: 'entry', direction: 'outgoing' },
      ],
      backlinks: [],
      credentialRefs: [],
    }

    const fullZh = formatEntryDetail(sampleDetail, { locale: 'zh-CN', isRestrictedScope: false })
    expect(fullZh).toContain(`- 未解析：[[${deadId}]]（目标不存在或已删除）`)
    expect(fullZh).not.toContain(`- 未解析：[[${selfId}]]`)

    const restrictedZh = formatEntryDetail(sampleDetail, {
      locale: 'zh-CN',
      isRestrictedScope: true,
    })
    expect(restrictedZh).toContain(`- 未解析：[[${deadId}]]（当前范围未解析）`)
    expect(restrictedZh).not.toContain('目标不存在或已删除')

    const restrictedEn = formatEntryDetail(sampleDetail, { locale: 'en', isRestrictedScope: true })
    expect(restrictedEn).toContain(`- Unresolved: [[${deadId}]] (unresolved in current scope)`)

    expect(formatDeleteResult(selfId, [], 'zh-CN')).toBe(`已将 ${selfId} 移入回收站。`)
    const withBacklinks = formatDeleteResult(
      selfId,
      [{ shortId: liveId, title: '主路由配置' }],
      'zh-CN',
    )
    expect(withBacklinks).toContain(`- [[${liveId}]] 主路由配置`)
    expect(withBacklinks).toContain('以下 1 条记忆仍引用此记忆')

    const many = Array.from({ length: 22 }, (_, i) => ({
      shortId: `m-234a${String(i + 20)}`,
      title: `关联项 ${i + 1}`,
    }))
    const truncated = formatDeleteResult(selfId, many, 'en')
    expect(truncated).toContain('2 more omitted')
  })
})

describe.skipIf(!testDatabaseUrl)('死链清理豁免、软删反链隔离与断链可见性集成校验', () => {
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

  it('全权更新与合并豁免已死双链、保持存活双链拦截，受限密钥杜绝跨场域存在性预言机且不破坏 target_deleted', async () => {
    const masterKey = testMasterKey()
    const credSvc = new CredentialService(database.db, masterKey)
    const entrySvc = new EntryService(database.db, masterKey, credSvc, null)

    const liveTarget = await entrySvc.create(
      CONSOLE,
      entryInput({ title: '存活网络基准', content: '存活内容。' }),
    )
    const deadTarget = await entrySvc.create(
      CONSOLE,
      entryInput({ title: '待下线旧方案', content: '即将移入回收站。' }),
    )
    const expiredTarget = await entrySvc.create(
      CONSOLE,
      entryInput({ title: '已过期临时通告', content: '有效期已过的历史通告。' }),
    )
    await database.db
      .update(entries)
      .set({ validTo: new Date(Date.now() - 60_000) })
      .where(eq(entries.id, expiredTarget.entry.id))
    const personalTarget = await entrySvc.create(
      CONSOLE,
      entryInput({ title: '个人专属记录', content: '仅个人场域可见。', realms: ['personal'] }),
    )
    const missingId = 'm-zzzz88'
    await entrySvc.remove(CONSOLE, deadTarget.entry.shortId)

    const source = await entrySvc.create(
      CONSOLE,
      entryInput({
        title: '网关部署说明',
        content: `参考存活 [[${liveTarget.entry.shortId}]]、已删 [[${deadTarget.entry.shortId}]]、已过期 [[${expiredTarget.entry.shortId}]] 与缺失 [[${missingId}]]。`,
      }),
    )

    // 控制台更新：仅删已删/已过期/缺失死链不触发 severe_shrink_or_lost_refs
    const cleaned = await entrySvc.update(CONSOLE, source.entry.shortId, {
      content: `参考存活 [[${liveTarget.entry.shortId}]]，其余已清理。`,
      changeSummary: '清理已下线与已过期断链',
    })
    expect(cleaned.warnings?.some((w) => w.code === 'severe_shrink_or_lost_refs')).toBeFalsy()

    // 控制台更新：删除存活双链仍触发告警
    const droppedLive = await entrySvc.update(CONSOLE, source.entry.shortId, {
      content: '正文不再包含任何双链。',
      changeSummary: '测试删除活链',
    })
    expect(droppedLive.warnings?.some((w) => w.code === 'severe_shrink_or_lost_refs')).toBe(true)

    // 受限密钥：删除指向不可见场域活链与删除不存在短 ID 均保守告警，不存在跨场域预言机
    const workKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      allowedRealms: ['work'],
      canWrite: true,
    })
    const workScope = {
      kind: 'key' as const,
      keyId: workKey.id,
      name: 'work-key',
      prefix: workKey.prefix,
      runtimeFamily: 'claudecode' as const,
      envs: [],
      allowedRealms: ['work'],
      focusRealms: [],
      canWrite: true,
      canResolveCredentials: false,
    }
    const workEntryA = await entrySvc.create(
      workScope,
      entryInput({
        title: '工作配置甲',
        content: `引用个人活链 [[${personalTarget.entry.shortId}]]。`,
        realms: ['work'],
      }),
    )
    const workEntryB = await entrySvc.create(
      workScope,
      entryInput({
        title: '工作配置乙',
        content: '引用不存在 [[m-zzzz77]]。',
        realms: ['work'],
      }),
    )
    const updWorkA = await entrySvc.update(workScope, workEntryA.entry.shortId, {
      content: '已移除引用。',
      changeSummary: '清理引用',
    })
    const updWorkB = await entrySvc.update(workScope, workEntryB.entry.shortId, {
      content: '已移除引用。',
      changeSummary: '清理引用',
    })
    expect(updWorkA.warnings?.some((w) => w.code === 'severe_shrink_or_lost_refs')).toBe(true)
    expect(updWorkB.warnings?.some((w) => w.code === 'severe_shrink_or_lost_refs')).toBe(true)

    // 合并重复与 inbox 水合：deadLinkShortIds 透传，应用合并豁免死链但仍拦活链
    const mergeA = await entrySvc.create(
      CONSOLE,
      entryInput({
        title: '代理配置主条',
        content: `主配置依赖 [[${liveTarget.entry.shortId}]] 与死链 [[${deadTarget.entry.shortId}]]。`,
      }),
    )
    const mergeB = await entrySvc.create(
      CONSOLE,
      entryInput({
        title: '代理配置副条',
        content: `副配置互链 [[${mergeA.entry.shortId}]]，引用已过期 [[${expiredTarget.entry.shortId}]] 与缺失 [[${missingId}]]。`,
      }),
    )
    const [mergeSug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'merge_duplicates',
        entryIds: [mergeA.entry.id, mergeB.entry.id],
        entryVersions: [mergeA.entry.version, mergeB.entry.version],
        keepId: mergeA.entry.id,
        proposedTitle: '代理统一配置',
        proposedContent: `合并后仅保留活链 [[${liveTarget.entry.shortId}]]。`,
        reason: '合并重复配置并清理失效引用',
        fingerprint: 'fp-merge-dead-link-exempt',
        status: 'pending',
      })
      .returning()

    const hydrated = await hydrateDreamSuggestions(database.db, [mergeSug!])
    expect(hydrated[0]?.deadLinkShortIds).toEqual(
      [deadTarget.entry.shortId, expiredTarget.entry.shortId, missingId].sort(),
    )

    // 丢弃活链必须被 400 拒绝
    await expect(
      entrySvc.applySuggestion(mergeSug!.id, { content: '合并后把活链也删掉了。' }),
    ).rejects.toMatchObject({ status: 400 })

    // 仅丢弃死链放行应用
    const applied = await entrySvc.applySuggestion(mergeSug!.id, {})
    expect(applied.entry?.shortId).toBe(mergeA.entry.shortId)

    // 版本漂移后的局部 proposedPatch：删死链保持 replayable 且可重放应用，删活链判 conflicted 并 409 拒绝
    const patchTarget = await entrySvc.create(
      CONSOLE,
      entryInput({
        title: '漂移补丁验证',
        content: [
          '## 关联引用',
          `- 存活引用 [[${liveTarget.entry.shortId}]]`,
          `- 失效引用 [[${deadTarget.entry.shortId}]]`,
        ].join('\n'),
      }),
    )
    const [deadPatchSug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'update',
        entryIds: [patchTarget.entry.id],
        entryVersions: [patchTarget.entry.version],
        proposedPatch: {
          sectionHeading: '关联引用',
          oldText: `- 存活引用 [[${liveTarget.entry.shortId}]]\n- 失效引用 [[${deadTarget.entry.shortId}]]`,
          newText: `- 存活引用 [[${liveTarget.entry.shortId}]]`,
        },
        reason: '补丁移除已失效双链',
        fingerprint: 'fp-patch-drop-dead-link',
        status: 'pending',
      })
      .returning()
    const [livePatchSug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'update',
        entryIds: [patchTarget.entry.id],
        entryVersions: [patchTarget.entry.version],
        proposedPatch: {
          sectionHeading: '关联引用',
          oldText: `- 存活引用 [[${liveTarget.entry.shortId}]]\n- 失效引用 [[${deadTarget.entry.shortId}]]`,
          newText: `- 失效引用 [[${deadTarget.entry.shortId}]]`,
        },
        reason: '误删存活双链补丁',
        fingerprint: 'fp-patch-drop-live-link',
        status: 'pending',
      })
      .returning()
    // 推进目标版本触发漂移
    await entrySvc.update(CONSOLE, patchTarget.entry.shortId, { summary: '补充概要引发版本漂移' })
    const hydratedPatches = await hydrateDreamSuggestions(database.db, [
      deadPatchSug!,
      livePatchSug!,
    ])
    const syncBySugId = new Map(hydratedPatches.map((s) => [s.id, s.syncState]))
    expect(syncBySugId.get(deadPatchSug!.id)).toBe('replayable')
    expect(syncBySugId.get(livePatchSug!.id)).toBe('conflicted')

    await expect(entrySvc.applySuggestion(livePatchSug!.id, {})).rejects.toMatchObject({
      status: 409,
    })
    const rebasedDead = await entrySvc.applySuggestion(deadPatchSug!.id, {})
    expect(rebasedDead.outcome).toBe('rebased')

    // 软删保持现有 target_deleted 语义，不自动将待确认建议标为 rejected
    const toSoftDelete = await entrySvc.create(
      CONSOLE,
      entryInput({ title: '即将软删测试记忆', content: '测试回收站挂起建议语义。' }),
    )
    const [pendingOnDeleted] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'tidy',
        entryIds: [toSoftDelete.entry.id],
        entryVersions: [toSoftDelete.entry.version],
        proposedTitle: '精简后标题',
        reason: '规范标题',
        fingerprint: 'fp-soft-delete-target-deleted',
        status: 'pending',
      })
      .returning()
    await entrySvc.remove(CONSOLE, toSoftDelete.entry.shortId)
    const [afterSoftDelete] = await hydrateDreamSuggestions(database.db, [pendingOnDeleted!])
    expect(afterSoftDelete?.status).toBe('pending')
    expect(afterSoftDelete?.syncState).toBe('target_deleted')
  })

  it('kioku_delete 仅提醒可读反链，kioku_get 零 SQL 提示未解析双链且排除自链、受限密钥中性提示', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const credSvc = new CredentialService(database.db, masterKey)
    const entrySvc = new EntryService(database.db, masterKey, credSvc, null)

    const fullKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      allowedRealms: null,
      canWrite: true,
    })
    const workKey = await issueTestApiKey(database, {
      runtimeFamily: 'codex',
      allowedRealms: ['work'],
      canWrite: true,
    })

    const workTarget = await entrySvc.create(
      CONSOLE,
      entryInput({ title: '工作区基准服务', content: '工作区核心服务。', realms: ['work'] }),
    )
    const personalTarget = await entrySvc.create(
      CONSOLE,
      entryInput({ title: '个人笔记目标', content: '个人场域内容。', realms: ['personal'] }),
    )
    const deletedTarget = await entrySvc.create(
      CONSOLE,
      entryInput({ title: '已下线旧服务', content: '已退场。', realms: ['work'] }),
    )
    await entrySvc.remove(CONSOLE, deletedTarget.entry.shortId)
    const expiredTarget = await entrySvc.create(
      CONSOLE,
      entryInput({ title: '已过期旧接口', content: '已过期。', realms: ['work'] }),
    )
    await database.db
      .update(entries)
      .set({ validTo: new Date(Date.now() - 60_000) })
      .where(eq(entries.id, expiredTarget.entry.id))
    const missingId = 'm-zzzz66'
    const { cookie } = await createOwnerSession(database)

    // 构造含自链、可见活链、跨场域活链、已删链、已过期链与缺失链的记忆
    const inspector = await entrySvc.create(
      CONSOLE,
      entryInput({
        title: '综合引用检查页',
        content: '初始化占位内容。',
        realms: ['work'],
      }),
    )
    const updatedInspector = await entrySvc.update(CONSOLE, inspector.entry.shortId, {
      content: [
        '## 引用列表',
        `自链 [[${inspector.entry.shortId}]]`,
        `工作活链 [[${workTarget.entry.shortId}]]`,
        `个人活链 [[${personalTarget.entry.shortId}]]`,
        `已删链 [[${deletedTarget.entry.shortId}]]`,
        `已过期链 [[${expiredTarget.entry.shortId}]]`,
        `缺失链 [[${missingId}]]`,
      ].join('\n'),
      changeSummary: '写入多类测试双链',
    })
    expect(updatedInspector.unresolvedLinks).toEqual([
      deletedTarget.entry.shortId,
      expiredTarget.entry.shortId,
      missingId,
    ])

    // REST 控制台详情、MCP kioku_create 与 kioku_update 统一经 hydrateDetail 填充 unresolvedLinks
    const restDetailRes = await app.request(`/v1/console/entries/${inspector.entry.shortId}`, {
      headers: consoleHeaders(cookie),
    })
    expect(restDetailRes.status).toBe(200)
    expect(EntryDetailResponse.parse(await restDetailRes.json()).unresolvedLinks).toEqual([
      deletedTarget.entry.shortId,
      expiredTarget.entry.shortId,
      missingId,
    ])

    const mcpCreated = await mcpRpc(app, fullKey.key, 'tools/call', {
      name: 'kioku_create',
      arguments: {
        title: '新建带断链验证',
        content: `直接引用缺失 [[${missingId}]]。`,
        realms: ['work'],
      },
    })
    const createdDetail = EntryDetailResponse.parse(
      (mcpCreated.body.result as { structuredContent: unknown }).structuredContent,
    )
    expect(createdDetail.unresolvedLinks).toEqual([missingId])

    const mcpUpdated = await mcpRpc(app, fullKey.key, 'tools/call', {
      name: 'kioku_update',
      arguments: {
        id: createdDetail.entry.shortId,
        content: `更新后引用已过期 [[${expiredTarget.entry.shortId}]] 与缺失 [[${missingId}]]。`,
        change_summary: '补充过期引用',
      },
    })
    expect(
      EntryDetailResponse.parse(
        (mcpUpdated.body.result as { structuredContent: unknown }).structuredContent,
      ).unresolvedLinks,
    ).toEqual([expiredTarget.entry.shortId, missingId])

    // 全权密钥调用 kioku_get（含 full / outline / section）：自链不误报，工作/个人活链均解析，已删/已过期/缺失标「目标不存在或已删除」
    const fullGet = await mcpRpc(app, fullKey.key, 'tools/call', {
      name: 'kioku_get',
      arguments: { id: inspector.entry.shortId },
    })
    const fullGetRes = fullGet.body.result as {
      content: { text: string }[]
      structuredContent: EntryDetailResponse
    }
    const fullText = fullGetRes.content[0]!.text
    expect(fullText).toContain(`- 出链：[[${workTarget.entry.shortId}]] 工作区基准服务`)
    expect(fullText).toContain(`- 出链：[[${personalTarget.entry.shortId}]] 个人笔记目标`)
    expect(fullText).toContain(`- 未解析：[[${deletedTarget.entry.shortId}]]（目标不存在或已删除）`)
    expect(fullText).toContain(`- 未解析：[[${expiredTarget.entry.shortId}]]（目标不存在或已删除）`)
    expect(fullText).toContain(`- 未解析：[[${missingId}]]（目标不存在或已删除）`)
    expect(fullText).not.toContain(`- 未解析：[[${inspector.entry.shortId}]]`)
    expect(EntryDetailResponse.parse(fullGetRes.structuredContent).unresolvedLinks).toEqual([
      deletedTarget.entry.shortId,
      expiredTarget.entry.shortId,
      missingId,
    ])

    const outlineGet = await mcpRpc(app, fullKey.key, 'tools/call', {
      name: 'kioku_get',
      arguments: { id: inspector.entry.shortId, view: 'outline' },
    })
    expect(
      (outlineGet.body.result as { structuredContent?: { unresolvedLinks?: string[] } })
        .structuredContent?.unresolvedLinks,
    ).toEqual([deletedTarget.entry.shortId, expiredTarget.entry.shortId, missingId])

    // 受限工作密钥调用 kioku_get：自链不误报，跨场域活链/已删链/已过期链/缺失链统一中性文案（零存在性预言机）
    const workGet = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_get',
      arguments: { id: inspector.entry.shortId },
    })
    const workGetRes = workGet.body.result as {
      content: { text: string }[]
      structuredContent: EntryDetailResponse
    }
    const workText = workGetRes.content[0]!.text
    expect(workText).toContain(`- 出链：[[${workTarget.entry.shortId}]] 工作区基准服务`)
    expect(workText).not.toContain('个人笔记目标')
    expect(workText).not.toContain('目标不存在或已删除')
    expect(workText).not.toContain(`- 未解析：[[${inspector.entry.shortId}]]`)
    expect(workText).toContain(`- 未解析：[[${personalTarget.entry.shortId}]]（当前范围未解析）`)
    expect(workText).toContain(`- 未解析：[[${deletedTarget.entry.shortId}]]（当前范围未解析）`)
    expect(workText).toContain(`- 未解析：[[${expiredTarget.entry.shortId}]]（当前范围未解析）`)
    expect(workText).toContain(`- 未解析：[[${missingId}]]（当前范围未解析）`)
    expect(EntryDetailResponse.parse(workGetRes.structuredContent).unresolvedLinks).toEqual([
      personalTarget.entry.shortId,
      deletedTarget.entry.shortId,
      expiredTarget.entry.shortId,
      missingId,
    ])

    // 软删带跨场域反链、回收站反链与活跃会话摘要反链的目标：workKey 仅看到工作区可读活跃正式记忆反链，排除 episode 且不泄露跨场域
    const personalBacklinker = await entrySvc.create(
      CONSOLE,
      entryInput({
        title: '个人机密引用方',
        content: `指向工作服务 [[${workTarget.entry.shortId}]]。`,
        realms: ['personal'],
      }),
    )
    const trashedBacklinker = await entrySvc.create(
      CONSOLE,
      entryInput({
        title: '已删除工作引用方',
        content: `指向工作服务 [[${workTarget.entry.shortId}]]。`,
        realms: ['work'],
      }),
    )
    await entrySvc.remove(CONSOLE, trashedBacklinker.entry.shortId)
    const episodeBacklinker = await entrySvc.writeEpisode({
      title: '会话摘要反链干扰项',
      content: `临时摘要提及 [[${workTarget.entry.shortId}]]。`,
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      realms: ['work'],
      ttlDays: 7,
    })
    await entrySvc.update(CONSOLE, episodeBacklinker.shortId, {
      content: `更新摘要提及 [[${workTarget.entry.shortId}]]。`,
    })

    const delWithBacklinks = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_delete',
      arguments: { id: workTarget.entry.shortId, change_summary: '服务退场' },
    })
    const delRes = delWithBacklinks.body.result as {
      isError?: boolean
      content: { text: string }[]
      structuredContent: {
        deleted: boolean
        id: string
        affectedBacklinks?: Array<{ shortId: string; title: string }>
      }
    }
    expect(delRes.isError).not.toBe(true)
    expect(delRes.structuredContent.affectedBacklinks).toEqual([
      { shortId: inspector.entry.shortId, title: '综合引用检查页' },
    ])
    expect(delRes.content[0]!.text).toContain('以下 1 条记忆仍引用此记忆')
    expect(delRes.content[0]!.text).toContain(inspector.entry.shortId)
    expect(delRes.content[0]!.text).not.toContain(personalBacklinker.entry.shortId)
    expect(delRes.content[0]!.text).not.toContain('个人机密引用方')
    expect(delRes.content[0]!.text).not.toContain(trashedBacklinker.entry.shortId)
    expect(delRes.content[0]!.text).not.toContain(episodeBacklinker.shortId)

    // 软删无反链目标：不附 affectedBacklinks 且文案与原行为完全一致
    const standalone = await entrySvc.create(
      CONSOLE,
      entryInput({ title: '孤立测试记忆', content: '无任何外部反链。', realms: ['work'] }),
    )
    const delClean = await mcpRpc(app, workKey.key, 'tools/call', {
      name: 'kioku_delete',
      arguments: { id: standalone.entry.shortId },
    })
    const delCleanRes = delClean.body.result as {
      content: { text: string }[]
      structuredContent: Record<string, unknown>
    }
    expect(delCleanRes.structuredContent).toEqual({ deleted: true, id: standalone.entry.shortId })
    expect(delCleanRes.content[0]!.text).toBe(`已将 ${standalone.entry.shortId} 移入回收站。`)
  })

  it('hygieneSweep 检出仅含未解析旧引用的记忆且绝不将其误标为可自动应用', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const { cookie } = await createOwnerSession(database)
    const credSvc = new CredentialService(database.db, masterKey)
    const entrySvc = new EntryService(database.db, masterKey, credSvc, null)

    const expiredTarget = await entrySvc.create(
      CONSOLE,
      entryInput({
        title: '已过期旧配置',
        content: '临时配置已失效。',
        topics: ['expired-only-topic', 'shared-deploy-topic'],
      }),
    )
    await database.db
      .update(entries)
      .set({ validTo: new Date(Date.now() - 60_000) })
      .where(eq(entries.id, expiredTarget.entry.id))
    const activeTarget = await entrySvc.create(
      CONSOLE,
      entryInput({
        title: '现行部署配置',
        content: '当前生效的部署配置。',
        topics: ['shared-deploy-topic'],
      }),
    )
    const expiredLinker = await entrySvc.create(
      CONSOLE,
      entryInput({
        title: '引用过期目标记录',
        content: `正文指向已过期目标 [[${expiredTarget.entry.shortId}]]，另含 [[expired-only-topic]] 与 [[shared-deploy-topic|上线前核对]]。`,
      }),
    )

    const pureUnresolved = await entrySvc.create(
      CONSOLE,
      entryInput({
        title: '历史遗留引用说明',
        content: '仍残留无法匹配的 [[unmatched_slug]] 与 infra://legacy_cluster/unknown。',
      }),
    )

    const previewRes = await app.request('/v1/console/entries/hygiene/preview', {
      method: 'POST',
      headers: consoleHeaders(cookie),
    })
    expect(previewRes.status).toBe(200)
    const preview = HygieneSweepPreviewResponse.parse(await previewRes.json())
    expect(
      preview.deterministicCandidates.some((c) => c.shortId === pureUnresolved.entry.shortId),
    ).toBe(false)
    const reported = preview.unresolvedLegacyRefs?.find(
      (item) => item.shortId === pureUnresolved.entry.shortId,
    )
    expect(reported).toBeTruthy()
    expect(reported?.refs).toEqual(
      expect.arrayContaining(['[[unmatched_slug]]', 'infra://legacy_cluster/unknown']),
    )
    const brokenExpired = preview.brokenLinks?.find(
      (item) => item.shortId === expiredLinker.entry.shortId,
    )
    expect(brokenExpired?.targets).toEqual([
      {
        targetShortId: expiredTarget.entry.shortId,
        status: 'deleted',
        targetTitle: '已过期旧配置',
      },
    ])
    // 过期词条既不作为自动改写目标，也不因同主题名阻断改写到活跃词条
    const rewriteCandidate = preview.deterministicCandidates.find(
      (item) => item.shortId === expiredLinker.entry.shortId,
    )
    expect(rewriteCandidate?.rewrites).toEqual([
      {
        raw: '[[shared-deploy-topic|上线前核对]]',
        replacement: `[[${activeTarget.entry.shortId}|上线前核对]]`,
        targetShortId: activeTarget.entry.shortId,
        targetTitle: '现行部署配置',
      },
    ])
    expect(rewriteCandidate?.unresolvedRefs).toEqual(['[[expired-only-topic]]'])

    const applyRes = await app.request('/v1/console/entries/hygiene/apply', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({ shortIds: [pureUnresolved.entry.shortId] }),
    })
    expect(applyRes.status).toBe(200)
    const applied = HygieneSweepApplyResponse.parse(await applyRes.json())
    expect(applied).toEqual({ applied: 0, skipped: 1, appliedShortIds: [] })
  })
})
