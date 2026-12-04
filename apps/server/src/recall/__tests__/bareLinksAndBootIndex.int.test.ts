import { BootResponse, EntryDetailResponse, LifecycleEventResponse } from '@kioku/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { dreamSuggestions, entries } from '../../db/schema'
import { HOST_CONTEXT_LIMIT } from '../../lifecycle/lifecycle'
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
import {
  BOOT_LINKED_TITLES_MAX_CHARS,
  BOOT_LINKED_TITLES_MAX_ITEMS,
  compileBoot,
  formatBootLinkedTitlesBlock,
} from '../boot'

async function mcpCall(
  app: ReturnType<typeof createTestApp>,
  key: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await app.request('/v1/mcp', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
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

describe.skipIf(!testDatabaseUrl)('裸双链写入、展示消重与有界启动外链索引', () => {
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

  it('link_entries 写入裸双链、过滤标题/占位 relation 且绝不把 reason 拼进正文', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    const source = await entrySvc.create(
      consoleScope,
      entryInput({ title: '服务上线手册', content: '上线前执行完整门禁检查。', realms: ['work'] }),
    )
    const targetNoRel = await entrySvc.create(
      consoleScope,
      entryInput({ title: '数据库迁移指南', content: '迁移内容。', realms: ['work'] }),
    )
    const targetSameTitle = await entrySvc.create(
      consoleScope,
      entryInput({ title: '灰度发布规则', content: '灰度内容。', realms: ['work'] }),
    )
    const targetPlaceholder = await entrySvc.create(
      consoleScope,
      entryInput({ title: '告警值班流程', content: '值班内容。', realms: ['work'] }),
    )
    const targetContext = await entrySvc.create(
      consoleScope,
      entryInput({ title: '应急回滚手册', content: '回滚内容。', realms: ['work'] }),
    )

    const [sug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'link_entries',
        entryIds: [source.entry.id],
        entryVersions: [source.entry.version],
        proposedLinks: [
          {
            targetShortId: targetNoRel.entry.shortId,
            targetTitle: targetNoRel.entry.title,
            reason: '审批理由甲不应落入正文',
          },
          {
            targetShortId: targetSameTitle.entry.shortId,
            targetTitle: targetSameTitle.entry.title,
            relation: '  灰度发布规则  ',
            reason: '审批理由乙不应落入正文',
          },
          {
            targetShortId: targetPlaceholder.entry.shortId,
            targetTitle: targetPlaceholder.entry.title,
            relation: 'depends_on',
            reason: '审批理由丙不应落入正文',
          },
          {
            targetShortId: targetContext.entry.shortId,
            targetTitle: targetContext.entry.title,
            relation: '失败时立即回滚',
            reason: '审批理由丁不应落入正文',
          },
        ],
        reason: '补全上线流程相关双链',
        fingerprint: 'bare-wikilink-apply-test-fp',
        status: 'pending',
      })
      .returning()

    const applied = await entrySvc.applySuggestion(sug!.id)
    expect(applied.outcome).toBe('applied')

    const [updated] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, source.entry.id))
    const body = updated!.content
    expect(body).toContain(`- [[${targetNoRel.entry.shortId}]]`)
    expect(body).not.toContain(`[[${targetNoRel.entry.shortId}|`)
    expect(body).toContain(`- [[${targetSameTitle.entry.shortId}]]`)
    expect(body).not.toContain(`[[${targetSameTitle.entry.shortId}|`)
    expect(body).toContain(`- [[${targetPlaceholder.entry.shortId}]]`)
    expect(body).not.toContain(`[[${targetPlaceholder.entry.shortId}|`)
    expect(body).toContain(`- [[${targetContext.entry.shortId}|失败时立即回滚]]`)

    // 审批理由绝不落入正文，但仍保留在建议记录供卡片查看
    expect(body).not.toContain('不应落入正文')
    const [storedSug] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, sug!.id))
    expect(storedSug?.proposedLinks?.[0]?.reason).toBe('审批理由甲不应落入正文')

    // MCP kioku_get 渲染关联记忆时自动对 relation === title 消重
    const withDupRel = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '验证消重主体',
        content: `引用 [[${targetSameTitle.entry.shortId}|灰度发布规则]] 与 [[${targetContext.entry.shortId}|紧急回滚]]。`,
        realms: ['work'],
      }),
    )
    const workKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      allowedRealms: ['work'],
    })
    const app = createTestApp(database, { masterKey })
    const getRes = await mcpCall(app, workKey.key, 'tools/call', {
      name: 'kioku_get',
      arguments: { id: withDupRel.entry.shortId },
    })
    const getText = (getRes.body.result as { content: { text: string }[] }).content[0]!.text
    expect(getText).toContain(`- 出链：[[${targetSameTitle.entry.shortId}]] 灰度发布规则`)
    expect(getText).not.toContain('灰度发布规则（灰度发布规则）')
    expect(getText).toContain(`- 出链：[[${targetContext.entry.shortId}]] 应急回滚手册（紧急回滚）`)

    // 读取被反链的目标记忆时，反链 relation 等于当前记忆标题也自动消重
    const targetGetRes = await mcpCall(app, workKey.key, 'tools/call', {
      name: 'kioku_get',
      arguments: { id: targetSameTitle.entry.shortId },
    })
    const targetGetText = (targetGetRes.body.result as { content: { text: string }[] }).content[0]!
      .text
    expect(targetGetText).toContain(`- 反链：[[${withDupRel.entry.shortId}]] 验证消重主体`)
    expect(targetGetText).not.toContain('验证消重主体（灰度发布规则）')
  })

  it('boot 外部索引：0 外链 0 额外 SQL 与 0 字符、改标题零写回即时生效、正文原样保证 patch 命中', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    // 1. 无外链（含代码块示例）时 0 额外 SQL、linkedTitles 省略、0 额外字符
    const plainPinned = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '无外链铁律',
        content: '遵守门禁要求，示例 `[[m-888aaa]]` 属于行内代码。',
        bootMode: 'full',
        realms: ['work'],
      }),
    )
    const workKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      allowedRealms: ['work'],
      canWrite: true,
    })
    const workScope = {
      kind: 'key' as const,
      keyId: workKey.id,
      name: 'Work Key',
      prefix: workKey.prefix,
      runtimeFamily: 'claudecode' as const,
      envs: [],
      allowedRealms: ['work'],
      canWrite: true,
      canResolveCredentials: false,
    }

    const selectSpy = vi.spyOn(database.db, 'select')
    const bootEmptyLinks = await compileBoot(database.db, workScope, {
      focus: { envs: [], realms: ['work'], projects: [], runtimes: ['claudecode'] },
      episodeLimit: 0,
    })
    // 仅 1 次查 pinned entries（episodeLimit=0 且无外链，绝不多发查标题 SQL）
    expect(selectSpy).toHaveBeenCalledTimes(1)
    selectSpy.mockRestore()
    expect(bootEmptyLinks.linkedTitles).toBeUndefined()
    expect(formatBootLinkedTitlesBlock(bootEmptyLinks.linkedTitles)).toBe('')

    // 2. 外部目标改标题后零写回即时生效，正文严格原样保持使后续 patch 100% 命中
    const external = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '旧版网关架构说明',
        content: '外链目标详细正文。',
        realms: ['work'],
      }),
    )
    const originalLine = `关键依赖配置参见 [[${external.entry.shortId}]] 后再执行发布。`
    await entrySvc.update(consoleScope, plainPinned.entry.shortId, {
      content: originalLine,
    })

    const app = createTestApp(database, { masterKey })
    const bootBefore = BootResponse.parse(
      await (
        await app.request('/v1/boot', {
          headers: { authorization: `Bearer ${workKey.key}` },
        })
      ).json(),
    )
    expect(bootBefore.linkedTitles).toEqual({ [external.entry.shortId]: '旧版网关架构说明' })
    expect(bootBefore.entries[0]!.content).toBe(originalLine)
    expect(bootBefore.entries[0]!.content).not.toContain(`[[${external.entry.shortId}|`)

    // 重命名外部目标标题，不改动常驻词条本身
    await entrySvc.update(consoleScope, external.entry.shortId, {
      title: '新版零信任网关架构',
    })

    const bootAfterRes = await app.request('/v1/boot', {
      headers: { authorization: `Bearer ${workKey.key}` },
    })
    const bootAfter = BootResponse.parse(await bootAfterRes.json())
    expect(bootAfter.linkedTitles).toEqual({ [external.entry.shortId]: '新版零信任网关架构' })
    // 正文仍为原样裸链，未原地改写
    expect(bootAfter.entries[0]!.content).toBe(originalLine)

    // MCP kioku_boot 附带 <= 500 字外链标题索引且展示最新标题
    const mcpBoot = await mcpCall(app, workKey.key, 'tools/call', {
      name: 'kioku_boot',
      arguments: {},
    })
    const mcpBootText = (mcpBoot.body.result as { content: { text: string }[] }).content[0]!.text
    expect(mcpBootText).toContain(originalLine)
    expect(mcpBootText).toContain('## 正文引用的关联记忆')
    expect(mcpBootText).toContain(`- ${external.entry.shortId} · 新版零信任网关架构`)

    // 使用 boot 展示的正文原文发起 kioku_update 局部 patch replace，100% 命中
    const patched = await mcpCall(app, workKey.key, 'tools/call', {
      name: 'kioku_update',
      arguments: {
        id: plainPinned.entry.shortId,
        patch: {
          kind: 'replace',
          old_text: originalLine,
          new_text: `核心发布前必查 [[${external.entry.shortId}]] 并核验端口。`,
        },
        change_summary: '补充端口核验说明',
      },
    })
    const patchedRes = patched.body.result as { isError?: boolean; structuredContent?: unknown }
    expect(patchedRes.isError).not.toBe(true)
    expect(EntryDetailResponse.parse(patchedRes.structuredContent).entry.content).toContain(
      '并核验端口',
    )
  })

  it('boot 外部索引对跨 allowed_realms 越界与不存在目标字节级不可区分，且按提及顺序截断至 12 条', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    const personalSecret = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '绝密私人账本标题绝不可泄露',
        content: '私人内容。',
        realms: ['personal'],
      }),
    )
    const deletedTarget = await entrySvc.create(
      consoleScope,
      entryInput({ title: '已删目标', content: '将被删除。', realms: ['work'] }),
    )
    await entrySvc.remove(consoleScope, deletedTarget.entry.shortId)

    const pinned = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '越界验证规则',
        content: `提及目标 [[${personalSecret.entry.shortId}]]。`,
        bootMode: 'full',
        realms: ['work'],
      }),
    )

    const workKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      allowedRealms: ['work'],
    })
    const app = createTestApp(database, { masterKey })

    // 场景 1：引用跨场域 personal 目标
    const bootForbidden = BootResponse.parse(
      await (
        await app.request('/v1/boot', { headers: { authorization: `Bearer ${workKey.key}` } })
      ).json(),
    )
    const mcpForbidden = (
      (await mcpCall(app, workKey.key, 'tools/call', { name: 'kioku_boot', arguments: {} })).body
        .result as { content: { text: string }[] }
    ).content[0]!.text

    // 场景 2：同一条常驻改为引用不存在短 ID（保持时间戳与版本字段比对时归一化）
    const nonexistentId = 'm-999zzz'
    await database.db
      .update(entries)
      .set({ content: `提及目标 [[${nonexistentId}]]。` })
      .where(eq(entries.id, pinned.entry.id))

    const bootMissing = BootResponse.parse(
      await (
        await app.request('/v1/boot', { headers: { authorization: `Bearer ${workKey.key}` } })
      ).json(),
    )
    const mcpMissing = (
      (await mcpCall(app, workKey.key, 'tools/call', { name: 'kioku_boot', arguments: {} })).body
        .result as { content: { text: string }[] }
    ).content[0]!.text

    expect(bootForbidden.linkedTitles).toBeUndefined()
    expect(bootMissing.linkedTitles).toBeUndefined()
    expect(mcpForbidden).not.toContain('绝密私人账本标题')
    expect(mcpForbidden).not.toContain('## 正文引用的关联记忆')
    expect(mcpForbidden.replaceAll(personalSecret.entry.shortId, 'ID_TOKEN')).toBe(
      mcpMissing.replaceAll(nonexistentId, 'ID_TOKEN'),
    )

    // 场景 3：引用 15 个可读外链 + 1 个越界 + 1 个已删 -> 严格按提及顺序保留前 12 个可读目标
    const readableIds: string[] = []
    for (let i = 0; i < 15; i++) {
      const ext = await entrySvc.create(
        consoleScope,
        entryInput({
          title: `关联主题-${i}`,
          content: `正文-${i}`,
          realms: ['work'],
        }),
      )
      readableIds.push(ext.entry.shortId)
    }
    await database.db
      .update(entries)
      .set({
        content: [
          `忽略越界 [[${personalSecret.entry.shortId}]] 与已删 [[${deletedTarget.entry.shortId}]]。`,
          readableIds.map((sid) => `[[${sid}]]`).join(' '),
        ].join('\n'),
      })
      .where(eq(entries.id, pinned.entry.id))

    const bootMany = BootResponse.parse(
      await (
        await app.request('/v1/boot', { headers: { authorization: `Bearer ${workKey.key}` } })
      ).json(),
    )
    expect(Object.keys(bootMany.linkedTitles ?? {})).toEqual(
      readableIds.slice(0, BOOT_LINKED_TITLES_MAX_ITEMS),
    )
    const renderedIndex = formatBootLinkedTitlesBlock(bootMany.linkedTitles)
    expect(renderedIndex.length).toBeLessThanOrEqual(BOOT_LINKED_TITLES_MAX_CHARS)
  })

  it('session.start 在 HOST_CONTEXT_LIMIT 满载时 100% 保留核心区块并低优先丢弃外链索引', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    // 创建 8 个可读外部目标，拼出约 360 字的外链索引块
    const extIds: string[] = []
    for (let i = 0; i < 8; i++) {
      const ext = await entrySvc.create(
        consoleScope,
        entryInput({
          title: `跨模块架构参考规范与接口契约清单第${i}篇`,
          content: '外链目标正文。',
          realms: ['work'],
        }),
      )
      extIds.push(ext.entry.shortId)
    }

    // 4 条全文常驻（总计约 6,800 字，逼近 claudecode 9,500 宿主上限但给核心块留足空间）
    await entrySvc.create(
      consoleScope,
      entryInput({
        title: '项目核心约定甲',
        content: `${extIds.map((id) => `[[${id}]]`).join(' ')}\n${'核心工程规范细则。'.repeat(180)}`,
        bootMode: 'full',
        projects: ['demo-app'],
        realms: ['work'],
      }),
    )
    for (let i = 0; i < 2; i++) {
      await entrySvc.create(
        consoleScope,
        entryInput({
          title: `项目核心约定-${i}`,
          content: '重要发布与回滚基线说明。'.repeat(165),
          bootMode: 'full',
          projects: ['demo-app'],
          realms: ['work'],
        }),
      )
    }
    // 近期会话摘要 + 本项目相关记忆 + 近期更新记忆（均为高优先核心区块）
    await entrySvc.writeEpisode({
      title: '上次会话排障进展',
      content: '已完成网关探针排查并锁定超时原因。'.repeat(5),
      deviceKey: 'dev-mac',
      projectSlug: 'demo-app',
      realms: ['work'],
      ttlDays: 7,
    })
    for (let i = 0; i < 3; i++) {
      await entrySvc.create(
        consoleScope,
        entryInput({
          title: `项目相关手册-${i}`,
          summary: `项目关键模块说明与排查要点-${i}。`.repeat(3),
          content: '详细参考内容。',
          projects: ['demo-app'],
          realms: ['work'],
        }),
      )
    }
    for (let i = 0; i < 3; i++) {
      await entrySvc.create(
        consoleScope,
        entryInput({
          title: `近期更新通用规范-${i}`,
          summary: `跨项目近期调整说明与注意事项-${i}。`.repeat(3),
          content: '详细通用规范。',
          realms: ['work'],
        }),
      )
    }

    const claudeKey = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      allowedRealms: ['work'],
    })
    const agyKey = await issueTestApiKey(database, {
      runtimeFamily: 'agy',
      allowedRealms: ['work'],
    })
    const app = createTestApp(database, { masterKey })

    // 1. agy（上限 11,000）空间充足：核心块 + 外链索引全部注入，且外链索引位于最末位
    const agyRes = await app.request('/v1/lifecycle/event', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${agyKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        event: 'session.start',
        sessionId: 'sess-agy',
        deviceKey: 'dev-mac',
        project: { repoName: 'demo-app' },
      }),
    })
    expect(agyRes.status).toBe(200)
    const agyParsed = LifecycleEventResponse.parse(await agyRes.json())
    const agyCtx = (
      agyParsed.hostOutput.value as { injectSteps: [{ systemMessage: { systemMessage: string } }] }
    ).injectSteps[0].systemMessage.systemMessage
    expect(agyCtx.length).toBeLessThanOrEqual(HOST_CONTEXT_LIMIT.agy!)
    expect(agyCtx).toContain('## 最近的会话摘要')
    expect(agyCtx).toContain('## 当前项目相关记忆')
    expect(agyCtx).toContain('## 近期更新的记忆')
    expect(agyCtx).toContain('## 正文引用的关联记忆')
    expect(agyCtx.indexOf('## 近期更新的记忆')).toBeLessThan(
      agyCtx.indexOf('## 正文引用的关联记忆'),
    )

    // 2. 通过目录常驻项逐步推高 claudecode（上限 9,500）总长，直至核心区块全部保留而外链索引因超限被低优先丢弃
    const idxBlock = formatBootLinkedTitlesBlock(
      Object.fromEntries(extIds.map((id, i) => [id, `跨模块架构参考规范与接口契约清单第${i}篇`])),
    )
    expect(idxBlock.length).toBeGreaterThan(200)

    for (let i = 0; i < 14; i++) {
      await entrySvc.create(
        consoleScope,
        entryInput({
          title: `常驻目录参考手册-${i}`,
          summary: `目录常驻条目概要说明，覆盖部署检查与运行边界约定第${i}节。`.repeat(3),
          content: '完整参考手册正文内容。',
          bootMode: 'index',
          projects: ['demo-app'],
          realms: ['work'],
        }),
      )
      const probeRes = await app.request('/v1/lifecycle/event', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${claudeKey.key}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          event: 'session.start',
          sessionId: `sess-cc-probe-${i}`,
          deviceKey: 'dev-mac',
          project: { repoName: 'demo-app' },
        }),
      })
      const probeCtx = (
        LifecycleEventResponse.parse(await probeRes.json()).hostOutput.value as {
          hookSpecificOutput: { additionalContext: string }
        }
      ).hookSpecificOutput.additionalContext
      if (probeCtx.includes('## 近期更新的记忆') && !probeCtx.includes('## 正文引用的关联记忆')) {
        break
      }
    }

    const claudeFullRes = await app.request('/v1/lifecycle/event', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${claudeKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        event: 'session.start',
        sessionId: 'sess-cc-full',
        deviceKey: 'dev-mac',
        project: { repoName: 'demo-app' },
      }),
    })
    expect(claudeFullRes.status).toBe(200)
    const claudeCtx = (
      LifecycleEventResponse.parse(await claudeFullRes.json()).hostOutput.value as {
        hookSpecificOutput: { additionalContext: string }
      }
    ).hookSpecificOutput.additionalContext

    expect(claudeCtx.length).toBeLessThanOrEqual(HOST_CONTEXT_LIMIT.claudecode!)
    expect(claudeCtx.length).toBeGreaterThan(HOST_CONTEXT_LIMIT.claudecode! - idxBlock.length - 20)
    expect(claudeCtx).toContain('<kioku-boot>')
    expect(claudeCtx).toContain('## 最近的会话摘要')
    expect(claudeCtx).toContain('## 当前项目相关记忆')
    expect(claudeCtx).toContain('## 近期更新的记忆')
    expect(claudeCtx).not.toContain('## 正文引用的关联记忆')
  })
})
