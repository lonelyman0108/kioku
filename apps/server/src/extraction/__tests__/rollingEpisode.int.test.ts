import { KiokuExportBundle, parseEpisodeSignals } from '@kioku/contracts'
import { asc, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { dreamSuggestions, entries, entryEvents, turnBuffer } from '../../db/schema'
import type { Deps, KeyPrincipal } from '../../http/env'
import { EntryService } from '../../memory/service'
import {
  consoleHeaders,
  createOwnerSession,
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
import { bufferTurn, pruneIdleTurnBuffers, type BufferedBucket } from '../buffer'
import { insertDreamProposal } from '../dream'
import type { ParsedDreamProposal } from '../dreamPrompt'
import { extractEpisodeBatch } from '../extract'
import {
  computeTurnHash,
  resetRecentTurnHashCacheForTest,
  RollingEpisodeConflictError,
} from '../rollingEpisode'

describe.skipIf(!testDatabaseUrl)('源头去重、跨场域安全拆组与同 Session 滚动摘要集成测试', () => {
  let database: Database
  let fakeAi: FakeOpenAiServer
  const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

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
      runtimeFamily: 'agy',
      envs: options.envs ?? ['mac'],
      allowedRealms: options.allowedRealms ?? null,
      focusRealms: options.focusRealms ?? null,
      canWrite: true,
      canResolveCredentials: false,
    }
  }

  function makeDeps(
    masterKey: ReturnType<typeof testMasterKey>,
    enqueued: Array<BufferedBucket & { delay: number }> = [],
    embedIds: string[] = [],
  ): { deps: Deps; entrySvc: EntryService } {
    const jobs: Deps['jobs'] = {
      enqueueEmbed: (id) => {
        embedIds.push(id)
      },
      enqueueBackfill: async () => true,
      enqueueExtraction: async (target, delay) => {
        enqueued.push({ ...target, delay })
      },
      enqueueDream: async () => ({
        started: false,
        status: 'rejected',
        position: 0,
        jobId: null,
        runId: null,
      }),
      isDreamRunning: async () => false,
      enqueueCleanup: async () => true,
    }
    const deps: Deps = {
      db: database.db,
      cookieSecure: false,
      masterKey,
      jobs,
    }
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      jobs,
    )
    return { deps, entrySvc }
  }

  it('全桶安全拆组堵死跨场域越权：同桶不同密钥按 (sessionId, realms) 严格隔离，且滚动锚点 fail-closed 不跨场域覆盖', async () => {
    const masterKey = await setupFastModel()
    const { deps, entrySvc } = makeDeps(masterKey)
    const workKey = await makeKeyPrincipal({ name: 'Work Terminal', allowedRealms: ['work'] })
    const personalKey = await makeKeyPrincipal({
      name: 'Personal Terminal',
      allowedRealms: ['personal'],
    })

    // 同一 (deviceKey, projectSlug, sessionId) 下混入两个场域密钥的轮次
    expect(
      await bufferTurn(deps, workKey, {
        event: 'turn.end',
        sessionId: 'sess-shared',
        deviceKey: 'dev-mac',
        project: { repoName: 'kioku' },
        user: '工作内网部署端口改成 19000',
        reply: '已记录工作部署端口 19000。',
      }),
    ).toBe(true)
    expect(
      await bufferTurn(deps, personalKey, {
        event: 'turn.end',
        sessionId: 'sess-shared',
        deviceKey: 'dev-mac',
        project: { repoName: 'kioku' },
        user: '个人笔记：周末升级 NAS 硬盘',
        reply: '已记录个人升级安排。',
      }),
    ).toBe(true)

    const seenPrompts: string[] = []
    fakeAi.setChatHandler((messages) => {
      const prompt = messages[1]?.content ?? ''
      seenPrompts.push(prompt)
      if (prompt.includes('19000')) {
        return JSON.stringify({
          title: '工作部署端口调整',
          summary: '工作内网部署端口已调整为 19000。',
          facts: ['工作部署端口为 19000'],
          directives: [],
        })
      }
      return JSON.stringify({
        title: '个人 NAS 升级计划',
        summary: '计划周末升级个人 NAS 硬盘。',
        facts: ['周末升级个人 NAS 硬盘'],
        directives: [],
      })
    })

    const outcome = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-shared',
    })
    expect(outcome.turns).toBe(2)
    expect(seenPrompts).toHaveLength(2)
    // 严禁跨场域内容混入同一次模型提示词
    expect(seenPrompts[0]).toContain('19000')
    expect(seenPrompts[0]).not.toContain('NAS')
    expect(seenPrompts[1]).toContain('NAS')
    expect(seenPrompts[1]).not.toContain('19000')

    const rows = await database.db.select().from(entries).orderBy(asc(entries.createdAt))
    expect(rows).toHaveLength(2)
    const workEp = rows.find((r) => r.realms.includes('work'))!
    const personalEp = rows.find((r) => r.realms.includes('personal'))!
    expect(workEp.realms).toEqual(['work'])
    expect(personalEp.realms).toEqual(['personal'])
    expect(workEp.sessionId).toBe('sess-shared')
    expect(personalEp.sessionId).toBe('sess-shared')

    // 双方互相不可见
    await expect(entrySvc.get(personalKey, workEp.shortId)).rejects.toThrow()
    await expect(entrySvc.get(workKey, personalEp.shortId)).rejects.toThrow()
  })

  it('并发双发、跨 flush（含软删后）与 trivial/empty 内存 TTL 去重均拦截重放且不重置去抖，HTTP 静默回 200', async () => {
    const masterKey = await setupFastModel()
    const enqueued: Array<BufferedBucket & { delay: number }> = []
    const { deps, entrySvc } = makeDeps(masterKey, enqueued)
    const key = await makeKeyPrincipal({ name: 'Agy Key', allowedRealms: ['work'] })

    const event = {
      event: 'turn.end' as const,
      sessionId: '  sess-dedup  ',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      user: '排查数据库连接池泄漏问题',
      reply: '已修复事务连接未归还的问题。',
    }

    // 1. 并发双发同轮对话，由咨询锁串行化：仅 1 次成功入桶、1 次跳过
    const [firstBuf, secondBuf] = await Promise.all([
      bufferTurn(deps, key, event),
      bufferTurn(deps, key, event),
    ])
    expect([firstBuf, secondBuf].filter(Boolean)).toHaveLength(1)
    expect(enqueued).toHaveLength(1)
    expect(enqueued[0]?.sessionId).toBe('sess-dedup')
    expect(await database.db.select().from(turnBuffer)).toHaveLength(1)

    // 2. 经 HTTP /v1/lifecycle/event 再次重放同轮：仍返回 200 none，不新增 turn_buffer
    const issuedForHttp = await issueTestApiKey(database, {
      name: 'HTTP Key',
      allowedRealms: ['work'],
      canWrite: true,
    })
    const app = createTestApp(database, { masterKey, jobs: deps.jobs })
    const httpRes = await app.request('/v1/lifecycle/event', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${issuedForHttp.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(event),
    })
    expect(httpRes.status).toBe(200)
    expect(await httpRes.json()).toEqual({
      hostOutput: { mode: 'none', value: null },
      shortIds: [],
    })
    expect(await database.db.select().from(turnBuffer)).toHaveLength(1)

    // 3. 首次抽取落盘 episode（记录 episode_turn_hashes）
    let llmCalls = 0
    fakeAi.setChatHandler(() => {
      llmCalls++
      return JSON.stringify({
        title: '修复连接池泄漏',
        summary: '定位并修复事务连接未归还导致的连接池泄漏。',
        facts: ['事务异常分支需确保释放数据库连接'],
        directives: [],
      })
    })
    const firstOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-dedup',
    })
    expect(firstOut.createdShortId).toMatch(/^m-/)
    expect(llmCalls).toBe(1)

    // 4. 清空内存缓存模拟重启，且将原 episode 软删（模拟已被 distill_episode 提炼），跨 flush 重放仍被数据库 24h 索引拦截
    resetRecentTurnHashCacheForTest()
    await entrySvc.remove(consoleScope, firstOut.createdShortId!)
    expect(await bufferTurn(deps, key, event)).toBe(false)
    expect(enqueued).toHaveLength(1)
    expect(await database.db.select().from(turnBuffer)).toHaveLength(0)

    // 5. 若绕过 bufferTurn 直接写入重复行到 turn_buffer，extractEpisodeBatch 喂模型前二次复核仍直接跳过 LLM 并清理 turn_buffer
    await database.db.insert(turnBuffer).values({
      keyId: key.keyId,
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-dedup',
      turnHash: computeTurnHash(event.user, event.reply),
      userText: event.user,
      replyText: event.reply,
    })
    const dupOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-dedup',
    })
    expect(dupOut).toEqual({
      turns: 1,
      createdShortId: null,
      skippedReason: 'duplicate_turn',
    })
    expect(llmCalls).toBe(1)
    expect(await database.db.select().from(turnBuffer)).toHaveLength(0)

    // 6. trivial_turn 消费后记入 6h 内存 TTL 缓存，再次重放直接拦截不入表
    const trivialEvent = {
      event: 'turn.end' as const,
      sessionId: 'sess-trivial',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      user: '好的，谢谢',
      reply: '不客气！',
    }
    expect(await bufferTurn(deps, key, trivialEvent)).toBe(true)
    const trivialOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-trivial',
    })
    expect(trivialOut.skippedReason).toBe('trivial_turn')
    expect(await bufferTurn(deps, key, trivialEvent)).toBe(false)
    expect(await database.db.select().from(turnBuffer)).toHaveLength(0)
  })

  it('三元组分桶隔离 BATCH_TURNS 与 pruneIdleTurnBuffers：会话甲不干扰会话乙', async () => {
    const masterKey = await setupFastModel()
    const enqueued: Array<BufferedBucket & { delay: number }> = []
    const { deps } = makeDeps(masterKey, enqueued)
    const key = await makeKeyPrincipal({ name: 'Bucket Key', allowedRealms: ['work'] })

    for (let i = 0; i < 6; i++) {
      await bufferTurn(deps, key, {
        event: 'turn.end',
        sessionId: 'sess-alpha',
        deviceKey: 'dev-mac',
        project: { repoName: 'kioku' },
        user: `会话甲第 ${i} 轮讨论细节`,
        reply: `回复甲 ${i}`,
      })
      await bufferTurn(deps, key, {
        event: 'turn.end',
        sessionId: 'sess-beta',
        deviceKey: 'dev-mac',
        project: { repoName: 'kioku' },
        user: `会话乙第 ${i} 轮讨论细节`,
        reply: `回复乙 ${i}`,
      })
    }
    // 两会话各自 6 轮（合计 12 轮 >= 10），均未达单会话 BATCH_TURNS=10，不应提前 0 秒触发
    expect(enqueued.every((item) => item.delay === 600)).toBe(true)

    // 把会话甲标为 25 小时前空闲，会话乙保持最新；pruneIdleTurnBuffers 仅清理会话甲
    await database.db
      .update(turnBuffer)
      .set({ createdAt: sql`now() - interval '25 hours'` })
      .where(eq(turnBuffer.sessionId, 'sess-alpha'))
    const removed = await pruneIdleTurnBuffers(database.db)
    expect(removed).toBe(6)
    const remaining = await database.db.select().from(turnBuffer)
    expect(remaining).toHaveLength(6)
    expect(remaining.every((r) => r.sessionId === 'sess-beta')).toBe(true)

    // 同一 (deviceKey, projectSlug) 总量保护帽 500 行，防止异常随机 sessionId 刷爆缓冲表
    const bulkRows = Array.from({ length: 505 }, (_, i) => ({
      keyId: key.keyId,
      deviceKey: 'dev-flood',
      projectSlug: 'kioku',
      sessionId: `rand-sess-${i}`,
      turnHash: `hash-${String(i).padStart(10, '0')}`,
      userText: `随机轮次 ${i}`,
      replyText: `随机回复 ${i}`,
    }))
    await database.db.insert(turnBuffer).values(bulkRows)
    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'rand-sess-final',
      deviceKey: 'dev-flood',
      project: { repoName: 'kioku' },
      user: '触发总量保护帽的最新轮次',
      reply: '已触发总量裁剪。',
    })
    const floodRemaining = await database.db
      .select({ id: turnBuffer.id })
      .from(turnBuffer)
      .where(eq(turnBuffer.deviceKey, 'dev-flood'))
    expect(floodRemaining.length).toBeLessThanOrEqual(500)
  })

  it('同 Session 滚动重写压缩、信号单调保底、无信号直通、empty 不刷 updated_at，且失效 pending 建议统一 DELETE', async () => {
    const masterKey = await setupFastModel()
    const embedIds: string[] = []
    const { deps, entrySvc } = makeDeps(masterKey, [], embedIds)
    const key = await makeKeyPrincipal({ name: 'Roll Key', allowedRealms: ['work'] })

    // 阶段 1：首轮无信号 -> 新建即 dreamCheckedVersion = 1（直通已整理），不入队向量化
    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-roll',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      user: '我们今天先看看服务日志排障进度',
      reply: '已查看最近一小时的接口延迟曲线。',
    })
    fakeAi.setChatHandler(() =>
      JSON.stringify({
        title: '接口延迟排查初探',
        summary: '初步查看最近一小时接口延迟曲线，暂未确认根因。',
        facts: [],
        directives: [],
      }),
    )
    const first = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-roll',
    })
    expect(first.createdShortId).toMatch(/^m-/)
    expect(embedIds).toHaveLength(0)

    const [afterFirst] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.shortId, first.createdShortId!))
    expect(afterFirst?.version).toBe(1)
    expect(afterFirst?.dreamCheckedVersion).toBe(1)
    const initialCreatedAt = afterFirst!.createdAt.getTime()

    // 阶段 2：同 session 新轮次确认事实与偏好 -> 原位滚动升级至 version 2，dreamCheckedVersion 保持 1（进入待整理）并触发向量化
    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-roll',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      user: '查出来了，上游超时是 5s，以后改动都要先跑本地测试库',
      reply: '已确认上游超时 5s 且牢记本地先跑测试库。',
    })
    let sawExistingSummaryPrompt = false
    fakeAi.setChatHandler((messages) => {
      const prompt = messages[1]?.content ?? ''
      if (prompt.includes('已有会话摘要') && prompt.includes('初步查看最近一小时接口延迟曲线')) {
        sawExistingSummaryPrompt = true
      }
      return JSON.stringify({
        title: '延迟排查定位与测试约定',
        summary: '甲'.repeat(950),
        facts: ['上游 HTTP 超时阈值为 5 秒'],
        directives: ['改动前先运行本地测试库验证'],
      })
    })
    const second = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-roll',
    })
    expect(second.createdShortId).toBe(first.createdShortId)
    expect(sawExistingSummaryPrompt).toBe(true)
    expect(embedIds).toEqual([afterFirst!.id])

    const [afterSecond] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, afterFirst!.id))
    expect(afterSecond?.version).toBe(2)
    expect(afterSecond?.dreamCheckedVersion).toBe(1)
    expect(afterSecond?.content.length).toBeLessThanOrEqual(800)
    expect(afterSecond?.createdAt.getTime()).toBe(initialCreatedAt)
    expect(parseEpisodeSignals(afterSecond?.disclosure)).toEqual({
      facts: ['上游 HTTP 超时阈值为 5 秒'],
      directives: ['改动前先运行本地测试库验证'],
    })

    // 插入单目标 pending 建议、多目标 Task E pending 建议、无关正式词条 pending 建议与历史 rejected 建议
    const peerEp = await entrySvc.writeEpisode({
      title: '另一次会话摘要',
      content: '另一条会话摘要内容。',
      realms: ['work'],
      directives: ['改动前先运行本地测试库验证'],
    })
    const formal = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '无关正式词条',
        content: '保持原样的正式记忆。',
        realms: ['work'],
      }),
    )
    const [singlePending] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'distill_episode',
        entryIds: [afterSecond!.id],
        entryVersions: [2],
        proposedTitle: '旧版提炼卡',
        proposedContent: '旧内容',
        reason: '待清理单目标卡',
        fingerprint: 'fp-roll-single-pending',
        status: 'pending',
      })
      .returning()
    const [multiPending] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'distill_episode',
        entryIds: [afterSecond!.id, peerEp.id],
        entryVersions: [2, 1],
        proposedTitle: '多目标偏好提炼卡',
        proposedContent: '多目标旧内容',
        reason: '待清理多目标卡',
        fingerprint: 'fp-roll-multi-pending',
        status: 'pending',
      })
      .returning()
    const [unrelatedPending] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'mark_stale',
        entryIds: [formal.entry.id],
        entryVersions: [1],
        reason: '无关词条建议应保留',
        fingerprint: 'fp-roll-unrelated',
        status: 'pending',
      })
      .returning()
    const [histRejected] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'distill_episode',
        entryIds: [afterSecond!.id],
        entryVersions: [1],
        reason: '历史已驳回保留',
        fingerprint: 'fp-roll-hist-rejected',
        status: 'rejected',
        decidedAt: new Date(),
      })
      .returning()

    // 阶段 3：模型漏抄 facts 返回 [] 且仅输出新 directive -> 代码层单调保底保留旧 facts 并合并 directives，同时 DELETE 失效 pending 建议（绝不标 rejected）
    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-roll',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      user: '另外记得按职责拆分 PR 提交',
      reply: '好的，会按职责拆 PR。',
    })
    fakeAi.setChatHandler(() =>
      JSON.stringify({
        title: '延迟排查定位与研发规范',
        summary: '确认上游超时 5 秒，并约定先跑本地测试库及按职责拆分 PR。',
        facts: [],
        directives: ['按职责拆分 PR 提交'],
      }),
    )
    const third = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-roll',
    })
    expect(third.createdShortId).toBe(first.createdShortId)

    const [afterThird] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, afterFirst!.id))
    expect(afterThird?.version).toBe(3)
    expect(afterThird?.dreamCheckedVersion).toBe(1)
    expect(parseEpisodeSignals(afterThird?.disclosure)).toEqual({
      facts: ['上游 HTTP 超时阈值为 5 秒'],
      directives: ['改动前先运行本地测试库验证', '按职责拆分 PR 提交'],
    })

    // 验证失效 pending 建议已被物理 DELETE（非 rejected），无关与历史记录保持不变
    const remainingSugs = await database.db.select().from(dreamSuggestions)
    const remainingIds = new Set(remainingSugs.map((s) => s.id))
    expect(remainingIds.has(singlePending!.id)).toBe(false)
    expect(remainingIds.has(multiPending!.id)).toBe(false)
    expect(remainingIds.has(unrelatedPending!.id)).toBe(true)
    expect(remainingIds.has(histRejected!.id)).toBe(true)

    // 阶段 4：模型返回 empty（no_summary）-> 不改内容/版本，绝不刷新 updated_at，仅删 turn_buffer 并记录去重哈希
    const beforeEmptyUpdatedAt = afterThird!.updatedAt.getTime()
    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-roll',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      user: '我先去倒杯水马上回来继续看',
      reply: '好的，等你回来继续。',
    })
    fakeAi.setChatHandler(() =>
      JSON.stringify({ title: '', summary: '', facts: [], directives: [] }),
    )
    const emptyOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-roll',
    })
    expect(emptyOut.skippedReason).toBe('no_summary')
    const [afterEmpty] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, afterFirst!.id))
    expect(afterEmpty?.version).toBe(3)
    expect(afterEmpty?.updatedAt.getTime()).toBe(beforeEmptyUpdatedAt)
    expect(afterEmpty?.episodeTurnHashes).toContain(
      computeTurnHash('我先去倒杯水马上回来继续看', '好的，等你回来继续。'),
    )

    // 验证历史事件已记录 create + 2 次 update
    const events = await database.db
      .select()
      .from(entryEvents)
      .where(eq(entryEvents.entryId, afterFirst!.id))
      .orderBy(asc(entryEvents.id))
    expect(events.map((e) => e.eventType)).toEqual(['create', 'update', 'update'])
  })

  it('锚定 24h 最大生命周期与 12h 静默切段：超窗后自动另起新摘要，杜绝跨周永生', async () => {
    const masterKey = await setupFastModel()
    const { deps, entrySvc } = makeDeps(masterKey)
    const key = await makeKeyPrincipal({ name: 'OpenClaw Key', allowedRealms: ['work'] })

    const oldAgeEp = await entrySvc.writeEpisode({
      title: '昨日持久会话摘要',
      content: '昨天讨论的配置内容。',
      deviceKey: 'dev-openclaw',
      projectSlug: 'webchat',
      sessionId: 'sess-evergreen',
      realms: ['work'],
    })
    // created_at = 25h 前、updated_at = 1h 前（超 24h 硬窗）
    await database.db
      .update(entries)
      .set({
        createdAt: sql`now() - interval '25 hours'`,
        updatedAt: sql`now() - interval '1 hour'`,
      })
      .where(eq(entries.id, oldAgeEp.id))

    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-evergreen',
      deviceKey: 'dev-openclaw',
      project: { repoName: 'webchat' },
      user: '第二天的新任务：上线新网关限流规则',
      reply: '已确认网关限流配置方案。',
    })
    fakeAi.setChatHandler(() =>
      JSON.stringify({
        title: '次日网关限流规则',
        summary: '确认新网关限流规则配置方案。',
        facts: ['新网关启用令牌桶限流'],
        directives: [],
      }),
    )
    const rolloverOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-openclaw',
      projectSlug: 'webchat',
      sessionId: 'sess-evergreen',
    })
    expect(rolloverOut.createdShortId).toBeTruthy()
    expect(rolloverOut.createdShortId).not.toBe(oldAgeEp.shortId)

    // 把新摘要设为 created_at = 15h 前、updated_at = 13h 前（超 12h 静默窗）
    await database.db
      .update(entries)
      .set({
        createdAt: sql`now() - interval '15 hours'`,
        updatedAt: sql`now() - interval '13 hours'`,
      })
      .where(eq(entries.shortId, rolloverOut.createdShortId!))

    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-evergreen',
      deviceKey: 'dev-openclaw',
      project: { repoName: 'webchat' },
      user: '隔夜继续讨论证书自动续签方案',
      reply: '改为每日定时校验证书有效期。',
    })
    fakeAi.setChatHandler(() =>
      JSON.stringify({
        title: '隔夜证书续签方案',
        summary: '确认每日定时校验并自动续签证书。',
        facts: ['每日定时校验证书有效期'],
        directives: [],
      }),
    )
    const idleSplitOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-openclaw',
      projectSlug: 'webchat',
      sessionId: 'sess-evergreen',
    })
    expect(idleSplitOut.createdShortId).toBeTruthy()
    expect(idleSplitOut.createdShortId).not.toBe(rolloverOut.createdShortId)
    expect(idleSplitOut.createdShortId).not.toBe(oldAgeEp.shortId)
  })

  it('TOCTOU 闭环：LLM 期间锚点被转正或软删时绝不复活也不回灌旧文本，仅用本批新轮次重抽新建；版本漂移则保留缓冲并抛可重试错', async () => {
    const masterKey = await setupFastModel()
    const { deps, entrySvc } = makeDeps(masterKey)
    const key = await makeKeyPrincipal({ name: 'Race Key', allowedRealms: ['work'] })

    const anchorEp = await entrySvc.writeEpisode({
      title: '初始锚点摘要',
      content: '旧摘要绝不能被回灌的独特标记内容。',
      deviceKey: 'dev-race',
      projectSlug: 'kioku',
      sessionId: 'sess-race-promote',
      realms: ['work'],
      facts: ['旧锚点事实'],
    })

    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-race-promote',
      deviceKey: 'dev-race',
      project: { repoName: 'kioku' },
      user: '新轮次讨论 Redis 淘汰策略改为 allkeys-lru',
      reply: '已确认将缓存淘汰策略调整为 allkeys-lru。',
    })

    const calls: string[] = []
    let promotedDuringLlm = false
    fakeAi.setChatHandler(async (messages) => {
      const prompt = messages[1]?.content ?? ''
      calls.push(prompt)
      if (!promotedDuringLlm) {
        promotedDuringLlm = true
        // 在 LLM 调用进行期间并发将锚点转正为正式记忆
        await entrySvc.update(consoleScope, anchorEp.shortId, {
          promoteToEntry: true,
          expectedVersion: 1,
        })
        return JSON.stringify({
          title: '不应落盘的融合摘要',
          summary: '融合了旧锚点内容与新轮次，绝不可直接插入新行。',
          facts: ['旧锚点事实', 'Redis 使用 allkeys-lru'],
          directives: [],
        })
      }
      return JSON.stringify({
        title: '独立新摘要：Redis 淘汰策略',
        summary: '仅基于本批新轮次确认 Redis 淘汰策略改为 allkeys-lru。',
        facts: ['Redis 使用 allkeys-lru'],
        directives: [],
      })
    })

    const promotedOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-race',
      projectSlug: 'kioku',
      sessionId: 'sess-race-promote',
    })
    expect(calls).toHaveLength(2)
    expect(calls[0]).toContain('旧摘要绝不能被回灌的独特标记内容')
    expect(calls[1]).not.toContain('旧摘要绝不能被回灌的独特标记内容')
    expect(promotedOut.createdShortId).toBeTruthy()
    expect(promotedOut.createdShortId).not.toBe(anchorEp.shortId)

    // 原锚点保持已转正为正式记忆，且清空了 session_id 与 episode_turn_hashes
    const [promotedRow] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, anchorEp.id))
    expect(promotedRow?.kind).toBe('entry')
    expect(promotedRow?.deviceKey).toBeNull()
    expect(promotedRow?.projectSlug).toBeNull()
    expect(promotedRow?.sessionId).toBeNull()
    expect(promotedRow?.episodeTurnHashes).toBeNull()

    // 新建的独立摘要不含旧融合文案
    const [freshRow] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.shortId, promotedOut.createdShortId!))
    expect(freshRow?.title).toBe('独立新摘要：Redis 淘汰策略')
    expect(freshRow?.content).not.toContain('不应落盘')
    expect(await database.db.select().from(turnBuffer)).toHaveLength(0)

    // 场景 B：LLM 期间锚点遭人工编辑导致 version 漂移 -> 抛 RollingEpisodeConflictError 且保留 turn_buffer，重试后正常收敛
    const driftEp = await entrySvc.writeEpisode({
      title: '版本漂移锚点',
      content: '初始版本正文。',
      deviceKey: 'dev-race',
      projectSlug: 'kioku',
      sessionId: 'sess-race-drift',
      realms: ['work'],
    })
    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-race-drift',
      deviceKey: 'dev-race',
      project: { repoName: 'kioku' },
      user: '补充记录告警 webhook 地址',
      reply: '已确认告警通知链路。',
    })
    let driftedOnce = false
    fakeAi.setChatHandler(async () => {
      if (!driftedOnce) {
        driftedOnce = true
        await entrySvc.update(consoleScope, driftEp.shortId, {
          content: '人工在 LLM 期间编辑了正文。',
          expectedVersion: 1,
        })
      }
      return JSON.stringify({
        title: '版本漂移锚点（已合并）',
        summary: '融合人工编辑后的正文与告警通知链路结论。',
        facts: ['已接入告警通知链路'],
        directives: [],
      })
    })

    await expect(
      extractEpisodeBatch(database.db, masterKey, entrySvc, {
        deviceKey: 'dev-race',
        projectSlug: 'kioku',
        sessionId: 'sess-race-drift',
      }),
    ).rejects.toBeInstanceOf(RollingEpisodeConflictError)
    // 缓冲轮次完好保留，供队列重试
    expect(await database.db.select().from(turnBuffer)).toHaveLength(1)

    const retryOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-race',
      projectSlug: 'kioku',
      sessionId: 'sess-race-drift',
    })
    expect(retryOut.createdShortId).toBe(driftEp.shortId)
    expect(await database.db.select().from(turnBuffer)).toHaveLength(0)

    // 场景 C：LLM 期间锚点被软删除 -> 绝不复活原锚点，且仅用本批新轮次重抽新建独立摘要
    const deletedAnchor = await entrySvc.writeEpisode({
      title: '即将软删的锚点',
      content: '软删锚点专属旧文不可回灌。',
      deviceKey: 'dev-race',
      projectSlug: 'kioku',
      sessionId: 'sess-race-delete',
      realms: ['work'],
    })
    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-race-delete',
      deviceKey: 'dev-race',
      project: { repoName: 'kioku' },
      user: '将健康检查超时调至 3 秒',
      reply: '已更新健康检查超时配置为 3 秒。',
    })
    let deletedDuringLlm = false
    const deletePrompts: string[] = []
    fakeAi.setChatHandler(async (messages) => {
      const prompt = messages[1]?.content ?? ''
      deletePrompts.push(prompt)
      if (!deletedDuringLlm) {
        deletedDuringLlm = true
        await entrySvc.remove(consoleScope, deletedAnchor.shortId)
        return JSON.stringify({
          title: '陈旧融合文本',
          summary: '软删锚点专属旧文不可回灌与新配置合并。',
          facts: [],
          directives: [],
        })
      }
      return JSON.stringify({
        title: '健康检查超时配置',
        summary: '健康检查超时配置已调整为 3 秒。',
        facts: ['健康检查超时为 3 秒'],
        directives: [],
      })
    })
    const afterDeleteOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-race',
      projectSlug: 'kioku',
      sessionId: 'sess-race-delete',
    })
    expect(deletePrompts).toHaveLength(2)
    expect(deletePrompts[1]).not.toContain('软删锚点专属旧文不可回灌')
    expect(afterDeleteOut.createdShortId).toBeTruthy()
    expect(afterDeleteOut.createdShortId).not.toBe(deletedAnchor.shortId)
    const [stillDeleted] = await database.db
      .select({ deletedAt: entries.deletedAt })
      .from(entries)
      .where(eq(entries.id, deletedAnchor.id))
    expect(stillDeleted?.deletedAt).not.toBeNull()

    // 场景 D：占位 sessionId（如 unknown / default）优雅退化新建独立摘要且落库 sessionId = null
    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'unknown',
      deviceKey: 'dev-placeholder',
      project: { repoName: 'kioku' },
      user: '占位会话测试日志归档路径',
      reply: '已确认日志归档目录。',
    })
    fakeAi.setChatHandler(() =>
      JSON.stringify({
        title: '日志归档路径确认',
        summary: '确认服务日志归档目录位置。',
        facts: ['日志归档路径已配置'],
        directives: [],
      }),
    )
    const placeholderOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-placeholder',
      projectSlug: 'kioku',
      sessionId: '',
    })
    expect(placeholderOut.createdShortId).toMatch(/^m-/)
    const [placeholderRow] = await database.db
      .select({ sessionId: entries.sessionId })
      .from(entries)
      .where(eq(entries.shortId, placeholderOut.createdShortId!))
    expect(placeholderRow?.sessionId).toBeNull()
  })

  it('insertDreamProposal 锁行后强校版本号，拦截并发版本漂移写入死建议', async () => {
    const masterKey = testMasterKey()
    const { entrySvc } = makeDeps(masterKey)

    const ep = await entrySvc.writeEpisode({
      title: '待审摘要',
      content: '初始版本内容。',
      realms: ['work'],
      facts: ['初始事实'],
    })
    // 模拟 standard 整理期间发生 Rolling Upsert 将版本推至 2
    await entrySvc.update(consoleScope, ep.shortId, {
      content: '滚动更新后的新版本内容。',
      expectedVersion: 1,
    })

    const staleProposal: ParsedDreamProposal = {
      kind: 'distill_episode',
      entryIds: [ep.id],
      keepId: null,
      proposedTitle: '陈旧版本提炼卡',
      proposedSummary: null,
      proposedContent: '基于旧版本提炼的内容。',
      proposedDisclosure: null,
      proposedChangeSummary: null,
      archivedNotes: null,
      proposedTopics: null,
      proposedEnvs: null,
      proposedRealms: null,
      proposedProjects: null,
      proposedRuntimes: null,
      proposedLinks: null,
      proposedBootMode: null,
      proposedPatch: null,
      secretWarnings: null,
      reason: '旧版本建议',
    }
    const rejectedByVersion = await insertDreamProposal(
      database.db,
      staleProposal,
      new Map([[ep.id, { id: ep.id, version: 1 }]]),
    )
    expect(rejectedByVersion).toBeNull()
    expect(await database.db.select().from(dreamSuggestions)).toHaveLength(0)

    // 版本一致时正常写入
    const acceptedId = await insertDreamProposal(
      database.db,
      staleProposal,
      new Map([[ep.id, { id: ep.id, version: 2 }]]),
    )
    expect(acceptedId).toBeTruthy()
  })

  it('导入导出可选保留 episode.sessionId、绝不泄露 episode_turn_hashes，并兼容无 sessionId 旧备份', async () => {
    const masterKey = testMasterKey()
    const { entrySvc } = makeDeps(masterKey)
    const app = createTestApp(database, { masterKey })
    const { cookie } = await createOwnerSession(database)

    const ep = await entrySvc.writeEpisode({
      title: '带会话标识的摘要',
      content: '确认导出保留 sessionId。',
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-export-keep',
      episodeTurnHashes: ['deadbeef01234567'],
      realms: ['work'],
    })

    const exportRes = await app.request('/v1/console/export', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({ format: 'json', includeCredentials: false }),
    })
    expect(exportRes.status).toBe(200)
    const exportedText = await exportRes.text()
    expect(exportedText).not.toContain('deadbeef01234567')
    expect(exportedText).not.toContain('episodeTurnHashes')

    const bundle = KiokuExportBundle.parse(JSON.parse(exportedText))
    expect(bundle.entries).toHaveLength(1)
    expect(bundle.entries[0]?.sessionId).toBe('sess-export-keep')

    // 模拟旧备份（不含 sessionId 字段）与新备份共同导入到干净实例
    const legacyEntry = { ...bundle.entries[0]!, shortId: 'm-234abc' }
    delete legacyEntry.sessionId
    const combinedBundle = {
      ...bundle,
      count: 2,
      entries: [bundle.entries[0]!, legacyEntry],
    }

    await resetDatabase(database)
    const { cookie: cookieNew } = await createOwnerSession(database)
    const importRes = await app.request('/v1/console/import/apply', {
      method: 'POST',
      headers: consoleHeaders(cookieNew, true),
      body: JSON.stringify({
        source: { kind: 'kioku', bundle: combinedBundle, includeCredentials: false },
        conflictStrategy: 'skip',
        excludeKeys: [],
        excludeCredentialSlugs: [],
      }),
    })
    expect(importRes.status).toBe(200)

    const imported = await database.db.select().from(entries)
    const withSid = imported.find((r) => r.shortId === ep.shortId)
    const withoutSid = imported.find((r) => r.shortId === 'm-234abc')
    expect(withSid?.sessionId).toBe('sess-export-keep')
    expect(withSid?.episodeTurnHashes).toBeNull()
    expect(withoutSid?.sessionId).toBeNull()
    expect(withoutSid?.episodeTurnHashes).toBeNull()
  })
})
