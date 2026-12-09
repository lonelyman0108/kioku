import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { entries, turnBuffer } from '../../db/schema'
import type { Deps, KeyPrincipal } from '../../http/env'
import { handleLifecycleEvent } from '../../lifecycle/handlers'
import { EntryService } from '../../memory/service'
import {
  createTestApp,
  databaseNow,
  entryInput,
  issueTestApiKey,
  openTestDatabase,
  resetDatabase,
  saveTestModelEndpoint,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { startFakeOpenAi, type FakeOpenAiServer } from '../../testing/fakeOpenAi'
import { bufferTurn } from '../buffer'
import { extractEpisodeBatch } from '../extract'
import {
  buildEpisodeMessages,
  buildRollingEpisodeMessages,
  evaluateEpisodeResponse,
  MAX_TRANSCRIPT_CHARS,
} from '../prompt'
import {
  clearAllPendingRecalledShortIdsForTest,
  clearPendingRecalledShortIds,
  loadReadableRecalledEntries,
  PENDING_RECALL_MAX_ENTRIES,
  PENDING_RECALL_SHORT_IDS_MAX,
  PENDING_RECALL_TTL_MS,
  peekPendingRecalledShortIds,
  recordPendingRecalledShortIds,
  recordRecallAttribution,
} from '../recallAttribution'
import { resetRecentTurnHashCacheForTest } from '../rollingEpisode'

describe('召回归因待提交存储、提示词零增量与解析边界', () => {
  beforeEach(() => {
    clearAllPendingRecalledShortIdsForTest()
  })

  it('pending 存储按规范化四元组对齐、去重限额 16、空列表清旧、30 分钟过期并按最旧项淘汰', () => {
    const baseNow = 1_700_000_000_000
    const upperShortId = 'm-234abc'.toUpperCase()
    const validCandidates = [
      upperShortId,
      'm-234abc',
      'invalid-id',
      'm-222222',
      'm-222223',
      'm-222224',
      'm-222225',
      'm-222226',
      'm-222227',
      'm-222228',
      'm-222229',
      'm-22222a',
      'm-22222b',
      'm-22222c',
      'm-22222d',
      'm-22222e',
      'm-22222f',
      'm-22222g',
      'm-22222h',
      'm-22222j',
    ]
    expect(validCandidates.length).toBeGreaterThan(16)

    recordPendingRecalledShortIds(
      {
        keyId: 'key-1',
        deviceKey: '  mac-home  ',
        project: { repoName: 'org/Kioku_Repo' },
        sessionId: '  sess-1  ',
      },
      validCandidates,
      baseNow,
    )

    // 用已归一化字符串形式回查必须精确命中同一键
    const peeked = peekPendingRecalledShortIds(
      {
        keyId: 'key-1',
        deviceKey: 'mac-home',
        project: 'kioku_repo',
        sessionId: 'sess-1',
      },
      baseNow + 1_000,
    )
    expect(peeked).toHaveLength(PENDING_RECALL_SHORT_IDS_MAX)
    expect(peeked[0]).toBe('m-234abc')
    expect(peeked).not.toContain('invalid-id')

    // 返回副本，修改返回值不得污染内部状态
    peeked.push('m-999999')
    expect(
      peekPendingRecalledShortIds(
        {
          keyId: 'key-1',
          deviceKey: 'mac-home',
          project: 'kioku_repo',
          sessionId: 'sess-1',
        },
        baseNow + 2_000,
      ),
    ).toHaveLength(PENDING_RECALL_SHORT_IDS_MAX)

    // 占位 sessionId（如 default）归一化为空串
    recordPendingRecalledShortIds(
      { keyId: 'key-1', deviceKey: 'mac-home', project: 'kioku', sessionId: 'default' },
      ['m-234abc'],
      baseNow,
    )
    expect(
      peekPendingRecalledShortIds(
        { keyId: 'key-1', deviceKey: 'mac-home', project: 'kioku', sessionId: '' },
        baseNow,
      ),
    ).toEqual(['m-234abc'])

    // 空列表或全非法列表会删除旧值，避免串轮
    recordPendingRecalledShortIds(
      { keyId: 'key-1', deviceKey: 'mac-home', project: 'kioku', sessionId: '' },
      [],
      baseNow,
    )
    expect(
      peekPendingRecalledShortIds(
        { keyId: 'key-1', deviceKey: 'mac-home', project: 'kioku', sessionId: '' },
        baseNow,
      ),
    ).toEqual([])

    // 超过 30 分钟 TTL 自动失效
    expect(
      peekPendingRecalledShortIds(
        {
          keyId: 'key-1',
          deviceKey: 'mac-home',
          project: 'kioku_repo',
          sessionId: 'sess-1',
        },
        baseNow + PENDING_RECALL_TTL_MS,
      ),
    ).toEqual([])

    // 超出 2,000 条容量帽时按最旧项淘汰
    clearAllPendingRecalledShortIdsForTest()
    for (let i = 0; i < PENDING_RECALL_MAX_ENTRIES + 5; i++) {
      recordPendingRecalledShortIds(
        { keyId: 'key-cap', deviceKey: 'dev', project: 'kioku', sessionId: `s-${i}` },
        ['m-234abc'],
        baseNow,
      )
    }
    expect(
      peekPendingRecalledShortIds(
        { keyId: 'key-cap', deviceKey: 'dev', project: 'kioku', sessionId: 's-0' },
        baseNow,
      ),
    ).toEqual([])
    expect(
      peekPendingRecalledShortIds(
        { keyId: 'key-cap', deviceKey: 'dev', project: 'kioku', sessionId: 's-4' },
        baseNow,
      ),
    ).toEqual([])
    expect(
      peekPendingRecalledShortIds(
        { keyId: 'key-cap', deviceKey: 'dev', project: 'kioku', sessionId: 's-5' },
        baseNow,
      ),
    ).toEqual(['m-234abc'])

    clearPendingRecalledShortIds({
      keyId: 'key-cap',
      deviceKey: 'dev',
      project: 'kioku',
      sessionId: 's-5',
    })
    expect(
      peekPendingRecalledShortIds(
        { keyId: 'key-cap', deviceKey: 'dev', project: 'kioku', sessionId: 's-5' },
        baseNow,
      ),
    ).toEqual([])
  })

  it('无召回候选时提示词逐字节不变；有召回候选时追加三语归因规则并严守 MAX_TRANSCRIPT_CHARS 预算', () => {
    const turns = [{ sessionId: 's1', userText: '测试库端口是多少？', replyText: '端口是 55432。' }]
    const anchor = {
      title: '测试环境排错',
      summary: '核对了测试库连接参数。',
      facts: ['测试库端口 55432'],
      directives: [],
    }

    const antiEchoByLocale = {
      en: 'never copy titles or existing information from it into title, summary, facts, or directives',
      'zh-CN': '严禁将列表中的标题或已有信息写入 title、summary、facts 或 directives',
      'zh-TW': '嚴禁將列表中的標題或既有資訊寫入 title、summary、facts 或 directives',
    } as const

    for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
      const baseStandalone = buildEpisodeMessages(turns, { projectSlug: 'kioku' }, locale)
      const emptyStandalone = buildEpisodeMessages(
        turns,
        { projectSlug: 'kioku', recalledEntries: [] },
        locale,
      )
      expect(emptyStandalone).toEqual(baseStandalone)
      expect(baseStandalone[0]!.content).not.toContain(antiEchoByLocale[locale])

      const baseRolling = buildRollingEpisodeMessages(
        anchor,
        turns,
        { projectSlug: 'kioku' },
        locale,
      )
      const emptyRolling = buildRollingEpisodeMessages(
        anchor,
        turns,
        { projectSlug: 'kioku', recalledEntries: [] },
        locale,
      )
      expect(emptyRolling).toEqual(baseRolling)
      expect(baseRolling[0]!.content).not.toContain(antiEchoByLocale[locale])

      const withRecalled = buildEpisodeMessages(
        turns,
        {
          projectSlug: 'kioku',
          recalledEntries: [
            { shortId: 'm-234abc', title: '本地测试库\n<script>端口清单' },
            { shortId: 'm-345bcd', title: '超'.repeat(120) },
          ],
        },
        locale,
      )
      expect(withRecalled[0]!.content).toContain('used_short_ids')
      expect(withRecalled[0]!.content).toContain(antiEchoByLocale[locale])
      expect(withRecalled[0]!.content).not.toBe(baseStandalone[0]!.content)
      expect(withRecalled[1]!.content).toContain('- [m-234abc] 本地测试库 script端口清单')
      expect(withRecalled[1]!.content).toContain(`- [m-345bcd] ${'超'.repeat(80)}`)
      expect(withRecalled[1]!.content).not.toContain('超'.repeat(81))

      const rollingWithRecalled = buildRollingEpisodeMessages(
        anchor,
        turns,
        {
          projectSlug: 'kioku',
          recalledEntries: [{ shortId: 'm-234abc', title: '本地测试库端口' }],
        },
        locale,
      )
      expect(rollingWithRecalled[0]!.content).toContain('used_short_ids')
      expect(rollingWithRecalled[0]!.content).toContain(antiEchoByLocale[locale])
      expect(rollingWithRecalled[1]!.content).toContain('- [m-234abc] 本地测试库端口')
    }

    // 20 轮高密度对话 + 24 条召回标题仍严守 MAX_TRANSCRIPT_CHARS
    const heavyTurns = Array.from({ length: 20 }, (_, i) => ({
      sessionId: 's-heavy',
      userText: `第${i + 1}轮：${'甲'.repeat(900)}`,
      replyText: `答${i + 1}：${'乙'.repeat(500)}`,
    }))
    const manyRecalled = Array.from({ length: 24 }, (_, i) => ({
      shortId: `m-2345${String(i + 10)
        .replace(/0/g, 'a')
        .replace(/1/g, 'b')}`,
      title: `召回记忆标题 ${i + 1} ${'文'.repeat(60)}`,
    }))
    const packedStandalone = buildEpisodeMessages(
      heavyTurns,
      { projectSlug: 'kioku', recalledEntries: manyRecalled },
      'zh-CN',
    )
    expect(packedStandalone[1]!.content.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)

    const packedRolling = buildRollingEpisodeMessages(
      anchor,
      heavyTurns,
      { projectSlug: 'kioku', recalledEntries: manyRecalled },
      'zh-CN',
    )
    expect(packedRolling[1]!.content.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)
  })

  it('evaluateEpisodeResponse 规范化去重 used_short_ids，在 empty 摘要时保留，空数组时省略键', () => {
    const upperShortId = 'm-234abc'.toUpperCase()
    expect(
      evaluateEpisodeResponse(
        JSON.stringify({
          title: '',
          summary: '',
          facts: [],
          directives: [],
          used_short_ids: [upperShortId, 'm-234abc', 'bad', 'm-345bcd'],
        }),
      ),
    ).toEqual({
      status: 'empty',
      usedShortIds: ['m-234abc', 'm-345bcd'],
    })

    // 无 used_short_ids 或仅非法值时完全省略该键，兼容既有断言
    expect(
      evaluateEpisodeResponse(
        JSON.stringify({
          title: '',
          summary: '',
          facts: [],
          directives: [],
          used_short_ids: ['invalid'],
        }),
      ),
    ).toEqual({ status: 'empty' })

    expect(
      evaluateEpisodeResponse(
        JSON.stringify({
          title: '确认端口',
          summary: '确认端口为 55432。',
          facts: ['测试端口 55432'],
          directives: [],
          used_short_ids: [upperShortId, 'm-234abc'],
        }),
      ),
    ).toEqual({
      status: 'summary',
      data: {
        title: '确认端口',
        summary: '确认端口为 55432。',
        facts: ['测试端口 55432'],
        directives: [],
        usedShortIds: ['m-234abc'],
      },
    })
  })
})

describe.skipIf(!testDatabaseUrl)('无偏召回使用归因集成测试', () => {
  let database: Database
  let fakeAi: FakeOpenAiServer
  const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

  beforeAll(async () => {
    database = await openTestDatabase()
    fakeAi = await startFakeOpenAi()
  })

  beforeEach(async () => {
    await resetDatabase(database)
    resetRecentTurnHashCacheForTest()
    clearAllPendingRecalledShortIdsForTest()
  })

  afterAll(async () => {
    await fakeAi.close()
    await database.close()
  })

  async function setupFastModel() {
    const masterKey = testMasterKey()
    await saveTestModelEndpoint(database.db, masterKey, 'chat_llm', {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-chat',
      apiKey: 'sk-chat',
      enabled: true,
    })
    return masterKey
  }

  async function makeKeyPrincipal(options: {
    name: string
    envs?: string[]
    allowedRealms?: string[] | null
    focusRealms?: string[] | null
  }): Promise<KeyPrincipal> {
    const issued = await issueTestApiKey(database, {
      name: options.name,
      envs: options.envs ?? ['mac'],
      allowedRealms: options.allowedRealms ?? null,
      focusRealms: options.focusRealms ?? null,
      canWrite: true,
    })
    return {
      kind: 'key',
      keyId: issued.id,
      name: options.name,
      prefix: issued.prefix,
      runtimeFamily: 'claudecode',
      envs: options.envs ?? ['mac'],
      allowedRealms: options.allowedRealms ?? null,
      focusRealms: options.focusRealms ?? null,
      canWrite: true,
      canResolveCredentials: false,
    }
  }

  function makeDeps(masterKey: ReturnType<typeof testMasterKey>): {
    deps: Deps
    entrySvc: EntryService
  } {
    const deps: Deps = {
      db: database.db,
      cookieSecure: false,
      masterKey,
      jobs: null,
    }
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )
    return { deps, entrySvc }
  }

  it('完整闭环：prompt.submit -> turn.end -> extractEpisodeBatch 归因（含 empty、滚动更新、防幻觉与不改 version/updated_at）', async () => {
    const masterKey = await setupFastModel()
    const { deps, entrySvc } = makeDeps(masterKey)
    const key = await makeKeyPrincipal({ name: 'Work Mac', allowedRealms: ['work'] })

    const usedEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '星云网关超时配置说明',
        content: '星云网关超时阈值 nebula-gateway-timeout 固定为 15 秒，不可随意调低。',
        realms: ['work'],
      }),
    )
    const unusedEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '星云网关日志字段说明',
        content: '星云网关超时排查时可查看 nebula-gateway-timeout 对应的日志字段。',
        realms: ['work'],
      }),
    )
    const uninjectedEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '完全无关的未注入记忆',
        content: '用于验证模型幻觉输出未注入短 ID 时绝不被计数。',
        realms: ['work'],
      }),
    )

    const initialUpdatedAtUsed = usedEntry.entry.updatedAt
    const initialUpdatedAtUnused = unusedEntry.entry.updatedAt

    // 1. prompt.submit 召回两条候选并写入 pending store
    const submitRes = await handleLifecycleEvent(deps, key, {
      event: 'prompt.submit',
      sessionId: 'sess-attr',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      prompt: '星云网关超时配置 nebula-gateway-timeout 是多少？',
    })
    expect(submitRes.shortIds).toContain(usedEntry.entry.shortId)
    expect(submitRes.shortIds).toContain(unusedEntry.entry.shortId)

    // 2. turn.end 消费 pending store 写入 turn_buffer.recalled_short_ids，事务提交后清空 pending
    const buffered = await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-attr',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      user: '星云网关超时配置 nebula-gateway-timeout 是多少？',
      reply: '星云网关超时阈值固定为 15 秒，已在排查中核对。',
    })
    expect(buffered).toBe(true)
    expect(
      peekPendingRecalledShortIds({
        keyId: key.keyId,
        deviceKey: 'dev-mac',
        project: { repoName: 'kioku' },
        sessionId: 'sess-attr',
      }),
    ).toEqual([])

    const [bufRow] = await database.db.select().from(turnBuffer)
    expect(bufRow?.recalledShortIds).toContain(usedEntry.entry.shortId)
    expect(bufRow?.recalledShortIds).toContain(unusedEntry.entry.shortId)

    // 3. 首次 extractEpisodeBatch：模型返回空摘要但标出 used_short_ids（含 1 个未注入的幻觉 ID）
    const capturedPrompts: Array<{ sys: string; user: string }> = []
    fakeAi.setChatHandler((messages) => {
      capturedPrompts.push({ sys: messages[0]!.content, user: messages[1]!.content })
      return JSON.stringify({
        title: '',
        summary: '',
        facts: [],
        directives: [],
        used_short_ids: [usedEntry.entry.shortId, uninjectedEntry.entry.shortId, 'm-999999'],
      })
    })
    const emptyOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-attr',
    })
    expect(emptyOut.skippedReason).toBe('no_summary')
    expect(capturedPrompts).toHaveLength(1)
    expect(capturedPrompts[0]!.sys).toContain('used_short_ids')
    expect(capturedPrompts[0]!.user).toContain(
      `- [${usedEntry.entry.shortId}] 星云网关超时配置说明`,
    )
    expect(capturedPrompts[0]!.user).toContain(
      `- [${unusedEntry.entry.shortId}] 星云网关日志字段说明`,
    )

    const afterEmptyRows = await database.db.select().from(entries)
    const afterUsed1 = afterEmptyRows.find((r) => r.id === usedEntry.entry.id)!
    const afterUnused1 = afterEmptyRows.find((r) => r.id === unusedEntry.entry.id)!
    const afterUninjected1 = afterEmptyRows.find((r) => r.id === uninjectedEntry.entry.id)!
    expect(afterUsed1.recallInjectedCount).toBe(1)
    expect(afterUsed1.recallUsedCount).toBe(1)
    expect(afterUsed1.lastRecalledAt).toBeInstanceOf(Date)
    expect(afterUsed1.version).toBe(1)
    expect(afterUsed1.updatedAt.toISOString()).toBe(initialUpdatedAtUsed)

    expect(afterUnused1.recallInjectedCount).toBe(1)
    expect(afterUnused1.recallUsedCount).toBe(0)
    expect(afterUnused1.lastRecalledAt).toBeInstanceOf(Date)
    expect(afterUnused1.version).toBe(1)
    expect(afterUnused1.updatedAt.toISOString()).toBe(initialUpdatedAtUnused)

    expect(afterUninjected1.recallInjectedCount).toBe(0)
    expect(afterUninjected1.recallUsedCount).toBe(0)
    expect(afterUninjected1.lastRecalledAt).toBeNull()

    // 4. 新一轮 prompt.submit 命中后再发一次无结果 / 寒暄 prompt.submit，旧 pending 必须被清空不串轮
    await handleLifecycleEvent(deps, key, {
      event: 'prompt.submit',
      sessionId: 'sess-attr',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      prompt: '星云网关超时配置 nebula-gateway-timeout',
    })
    await handleLifecycleEvent(deps, key, {
      event: 'prompt.submit',
      sessionId: 'sess-attr',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      prompt: '好的',
    })
    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-attr',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      user: '继续排查其他无关问题，今天确认了构建脚本版本',
      reply: '已确认构建脚本升级到最新稳定版。',
    })
    const [cleanBufRow] = await database.db.select().from(turnBuffer)
    expect(cleanBufRow?.recalledShortIds).toEqual([])

    fakeAi.setChatHandler((messages) => {
      capturedPrompts.push({ sys: messages[0]!.content, user: messages[1]!.content })
      return JSON.stringify({
        title: '构建脚本版本核对',
        summary: '确认构建脚本已升级到最新稳定版。',
        facts: ['构建脚本已升级'],
        directives: [],
      })
    })
    const createdOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-attr',
    })
    expect(createdOut.createdShortId).toMatch(/^m-/)
    // 无召回候选时提示词不注入归因规则
    expect(capturedPrompts[1]!.sys).not.toContain('used_short_ids')

    // 5. 同会话滚动更新路径（commitRollingEpisodeUpdate）也准确记录归因
    await handleLifecycleEvent(deps, key, {
      event: 'prompt.submit',
      sessionId: 'sess-attr',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      prompt: '星云网关超时配置 nebula-gateway-timeout 调整确认',
    })
    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-attr',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      user: '顺便复核一下星云网关超时配置并新增重试说明',
      reply: '已结合星云网关超时 15 秒限制补充了重试间隔配置。',
    })
    fakeAi.setChatHandler((messages) => {
      capturedPrompts.push({ sys: messages[0]!.content, user: messages[1]!.content })
      return JSON.stringify({
        title: '构建脚本与网关重试核对',
        summary: '确认构建脚本升级，并基于星云网关 15 秒超时限制补充重试间隔配置。',
        facts: ['星云网关重试间隔需小于 15 秒超时'],
        directives: [],
        used_short_ids: [usedEntry.entry.shortId],
      })
    })
    const rollingOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-attr',
    })
    expect(rollingOut.createdShortId).toBe(createdOut.createdShortId)
    expect(capturedPrompts[2]!.sys).toContain('used_short_ids')

    const [afterUsed2] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, usedEntry.entry.id))
    const [afterUnused2] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, unusedEntry.entry.id))
    expect(afterUsed2?.recallInjectedCount).toBe(2)
    expect(afterUsed2?.recallUsedCount).toBe(2)
    expect(afterUsed2?.version).toBe(1)
    expect(afterUsed2?.updatedAt.toISOString()).toBe(initialUpdatedAtUsed)
    expect(afterUnused2?.recallInjectedCount).toBe(2)
    expect(afterUnused2?.recallUsedCount).toBe(0)

    // 6. trivial_turn 与 duplicate_turn 跳过模型调用，绝不累加归因计数
    await database.db.insert(turnBuffer).values({
      keyId: key.keyId,
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-skip-trivial',
      userText: '好的，谢谢',
      replyText: '不客气！',
      recalledShortIds: [usedEntry.entry.shortId],
    })
    const trivialOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-skip-trivial',
    })
    expect(trivialOut.skippedReason).toBe('trivial_turn')

    // 再次插入已消费过的轮次（duplicate_turn）
    await database.db.insert(turnBuffer).values({
      keyId: key.keyId,
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-attr',
      userText: '顺便复核一下星云网关超时配置并新增重试说明',
      replyText: '已结合星云网关超时 15 秒限制补充了重试间隔配置。',
      recalledShortIds: [usedEntry.entry.shortId],
    })
    const dupOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-attr',
    })
    expect(dupOut.skippedReason).toBe('duplicate_turn')

    const [afterSkips] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, usedEntry.entry.id))
    expect(afterSkips?.recallInjectedCount).toBe(2)
    expect(afterSkips?.recallUsedCount).toBe(2)
  })

  it('严格 fail-closed 权限边界：同组多密钥取交集拦截跨场域标题泄露，排除已删/过期/摘要行，且归因异常不阻断摘要落盘', async () => {
    const masterKey = await setupFastModel()
    const { deps, entrySvc } = makeDeps(masterKey)

    // 两个不同密钥落在同一 TurnGroup（effectiveRealms 均为 ['work']），但 keyBoth 允许读 personal
    const keyBoth = await makeKeyPrincipal({
      name: 'Both Realms Key',
      allowedRealms: ['work', 'personal'],
      focusRealms: ['work'],
    })
    const keyWorkOnly = await makeKeyPrincipal({
      name: 'Work Only Key',
      allowedRealms: ['work'],
    })

    const personalSecret = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '绝密个人财务账户标题',
        content: '个人场域私密内容。',
        realms: ['personal'],
      }),
    )
    const workEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '工作场域共享规范',
        content: '工作场域可见内容。',
        realms: ['work'],
      }),
    )
    const universalEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '全局通用约定',
        content: '无场域限制内容。',
        realms: [],
      }),
    )
    const deletedEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '已删除工作记忆',
        content: '稍后软删。',
        realms: ['work'],
      }),
    )
    await entrySvc.remove(consoleScope, deletedEntry.entry.shortId)
    const expiredEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '已过期工作记忆',
        content: '稍后过期。',
        realms: ['work'],
      }),
    )
    const dbNow = await databaseNow(database.db)
    await database.db
      .update(entries)
      .set({ validTo: new Date(dbNow.getTime() - 60_000) })
      .where(eq(entries.id, expiredEntry.entry.id))
    const episodeRow = await entrySvc.writeEpisode({
      title: '历史会话摘要不应进召回归因',
      content: '摘要正文。',
      realms: ['work'],
    })

    // 空 scopes 严格 fail-closed 返回空
    expect(await loadReadableRecalledEntries(database.db, [workEntry.entry.shortId], [])).toEqual(
      [],
    )

    // 多 scope 交集：personalSecret、deletedEntry、expiredEntry、episodeRow 全部被剔除
    const readable = await loadReadableRecalledEntries(
      database.db,
      [
        personalSecret.entry.shortId,
        workEntry.entry.shortId,
        universalEntry.entry.shortId,
        deletedEntry.entry.shortId,
        expiredEntry.entry.shortId,
        episodeRow.shortId,
      ],
      [keyBoth, keyWorkOnly],
    )
    expect(readable).toEqual([
      { shortId: workEntry.entry.shortId, title: '工作场域共享规范' },
      { shortId: universalEntry.entry.shortId, title: '全局通用约定' },
    ])

    // 同一 TurnGroup 中 keyBoth 携带了 personalSecret 短 ID，提取提示词绝不得泄露 personalSecret 标题，也不得改其计数
    recordPendingRecalledShortIds(
      { keyId: keyBoth.keyId, deviceKey: 'dev-mac', project: 'kioku', sessionId: 'sess-shared' },
      [personalSecret.entry.shortId, workEntry.entry.shortId],
    )
    await bufferTurn(deps, keyBoth, {
      event: 'turn.end',
      sessionId: 'sess-shared',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      user: '核对工作场域部署流程',
      reply: '已按工作场域规范完成部署。',
    })
    await bufferTurn(deps, keyWorkOnly, {
      event: 'turn.end',
      sessionId: 'sess-shared',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      user: '确认测试脚本命令参数',
      reply: '已核对测试脚本参数。',
    })

    let promptSeen = ''
    fakeAi.setChatHandler((messages) => {
      promptSeen = messages[1]!.content
      return JSON.stringify({
        title: '工作场域部署与测试核对',
        summary: '完成工作场域部署流程与测试参数核对。',
        facts: ['测试脚本参数已核对'],
        directives: [],
        used_short_ids: [personalSecret.entry.shortId, workEntry.entry.shortId],
      })
    })
    const out = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-shared',
    })
    expect(out.createdShortId).toMatch(/^m-/)
    expect(promptSeen).toContain(workEntry.entry.shortId)
    expect(promptSeen).not.toContain('绝密个人财务账户标题')
    expect(promptSeen).not.toContain(personalSecret.entry.shortId)

    const [personalAfter] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, personalSecret.entry.id))
    const [workAfter] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, workEntry.entry.id))
    expect(personalAfter?.recallInjectedCount).toBe(0)
    expect(personalAfter?.recallUsedCount).toBe(0)
    expect(workAfter?.recallInjectedCount).toBe(1)
    expect(workAfter?.recallUsedCount).toBe(1)

    // recordRecallAttribution 忽略 episode 与软删行
    await recordRecallAttribution(
      database.db,
      [deletedEntry.entry.shortId, episodeRow.shortId],
      [deletedEntry.entry.shortId, episodeRow.shortId],
    )
    const [deletedAfter] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, deletedEntry.entry.id))
    const [episodeAfter] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, episodeRow.id))
    expect(deletedAfter?.recallInjectedCount).toBe(0)
    expect(episodeAfter?.recallInjectedCount).toBe(0)

    // HTTP /v1/lifecycle/event 端到端验证：无命中 prompt.submit 清空旧 pending
    const issued = await issueTestApiKey(database, {
      name: 'HTTP Attr Key',
      allowedRealms: ['work'],
      canWrite: true,
    })
    const app = createTestApp(database, { masterKey })
    recordPendingRecalledShortIds(
      { keyId: issued.id, deviceKey: 'dev-http', project: 'kioku', sessionId: 'sess-http' },
      [workEntry.entry.shortId],
    )
    const zeroHitRes = await app.request('/v1/lifecycle/event', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${issued.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        event: 'prompt.submit',
        sessionId: 'sess-http',
        deviceKey: 'dev-http',
        project: { repoName: 'kioku' },
        prompt: '完全不存在的虚构火星协议标识 xyzzy-nonexistent-9981',
      }),
    })
    expect(zeroHitRes.status).toBe(200)
    expect(
      peekPendingRecalledShortIds({
        keyId: issued.id,
        deviceKey: 'dev-http',
        project: 'kioku',
        sessionId: 'sess-http',
      }),
    ).toEqual([])

    // 归因更新失败时 fail-open：不阻断会话摘要落盘
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const updateSpy = vi.spyOn(database.db, 'update').mockImplementationOnce(() => {
      throw new Error('simulated attribution write failure')
    })
    try {
      await database.db.insert(turnBuffer).values({
        keyId: keyWorkOnly.keyId,
        deviceKey: 'dev-failopen',
        projectSlug: 'kioku',
        sessionId: 'sess-failopen',
        userText: '排查队列背压配置与监控指标',
        replyText: '已按工作场域规范调整队列并发度。',
        recalledShortIds: [workEntry.entry.shortId],
      })
      fakeAi.setChatHandler(() =>
        JSON.stringify({
          title: '队列并发度调整记录',
          summary: '调整后台任务队列并发度并完成验证。',
          facts: ['队列并发度调整完成'],
          directives: [],
          used_short_ids: [workEntry.entry.shortId],
        }),
      )
      const failOpenOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
        deviceKey: 'dev-failopen',
        projectSlug: 'kioku',
        sessionId: 'sess-failopen',
      })
      expect(failOpenOut.createdShortId).toMatch(/^m-/)
      expect(warnSpy).toHaveBeenCalled()
    } finally {
      updateSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })

  it('bufferTurn 事务失败或重复轮次时不提前清空 pending 召回记录', async () => {
    const masterKey = await setupFastModel()
    const { deps } = makeDeps(masterKey)
    const key = await makeKeyPrincipal({ name: 'Tx Key', allowedRealms: ['work'] })
    const target = {
      keyId: key.keyId,
      deviceKey: 'dev-tx',
      project: { repoName: 'kioku' },
      sessionId: 'sess-tx',
    }
    const existing = await new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    ).create(
      consoleScope,
      entryInput({
        title: '事务保留测试记忆',
        content: '正文内容。',
        realms: ['work'],
      }),
    )

    // 先写入一条相同轮次触发 dupInBuffer 返回 null
    await database.db.insert(turnBuffer).values({
      keyId: key.keyId,
      deviceKey: 'dev-tx',
      projectSlug: 'kioku',
      sessionId: 'sess-tx',
      turnHash: (await import('../rollingEpisode')).computeTurnHash('重复问题', '重复答复'),
      userText: '重复问题',
      replyText: '重复答复',
    })
    recordPendingRecalledShortIds(target, [existing.entry.shortId])
    const dupBuffered = await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-tx',
      deviceKey: 'dev-tx',
      project: { repoName: 'kioku' },
      user: '重复问题',
      reply: '重复答复',
    })
    expect(dupBuffered).toBe(false)
    // 事务未新增行，pending 必须保留
    expect(peekPendingRecalledShortIds(target)).toEqual([existing.entry.shortId])

    // 模拟事务异常回滚时 pending 也必须保留
    const txSpy = vi.spyOn(database.db, 'transaction').mockRejectedValueOnce(new Error('tx failed'))
    try {
      await expect(
        bufferTurn(deps, key, {
          event: 'turn.end',
          sessionId: 'sess-tx',
          deviceKey: 'dev-tx',
          project: { repoName: 'kioku' },
          user: '事务回滚测试问题',
          reply: '事务回滚测试答复',
        }),
      ).rejects.toThrow('tx failed')
      expect(peekPendingRecalledShortIds(target)).toEqual([existing.entry.shortId])
    } finally {
      txSpy.mockRestore()
    }
    // 清理 turn_buffer 验证
    const remaining = await database.db.execute<{ c: number }>(
      sql`select count(*)::int as c from turn_buffer`,
    )
    expect([...remaining][0]?.c).toBe(1)
  })
})
