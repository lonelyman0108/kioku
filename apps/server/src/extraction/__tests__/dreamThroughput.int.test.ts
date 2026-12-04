import { InboxResponse, TriggerDreamResponse } from '@kioku/contracts'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import {
  dreamSuggestions,
  EMBEDDING_DIMENSIONS,
  entries,
  entryEmbeddings,
  entryEvents,
  settings,
} from '../../db/schema'
import { cleanupExpired } from '../../jobs/cleanup'
import { startJobs, type Jobs } from '../../jobs/queue'
import { EntryService } from '../../memory/service'
import {
  DREAM_FAILED_COOLDOWN_SETTING_KEY,
  loadDreamState,
  loadStoredDreamState,
  loadTidyCheckedVersions,
  mergeTidyCheckedVersions,
  recordDreamRun,
  TIDY_CHECKED_SETTING_KEY,
  updateDreamConfig,
  updateDreamFailedCooldown,
} from '../../models/store'
import {
  consoleHeaders,
  createOwnerSession,
  createTestApp,
  entryInput,
  openTestDatabase,
  resetDatabase,
  saveTestModelEndpoint,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { startFakeOpenAi, type FakeOpenAiServer } from '../../testing/fakeOpenAi'
import { loadInbox, runDream } from '../dream'
import { countStandardPending, planScheduledDreamRuns } from '../dreamCatchup'
import { findRelevantNeighbors } from '../dreamNeighbors'

function unitVec(x: number, y: number, z = 0, w = 0): number[] {
  const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
  const norm = Math.hypot(x, y, z, w) || 1
  vec[0] = x / norm
  vec[1] = y / norm
  vec[2] = z / norm
  vec[3] = w / norm
  return vec
}

async function clearPgBossJobs(database: Database): Promise<void> {
  await database.db.execute(sql`
    do $$
    begin
      if exists (
        select 1 from information_schema.tables
        where table_schema = 'pgboss' and table_name = 'job'
      ) then
        execute 'truncate table pgboss.job cascade';
      end if;
    end $$;
  `)
}

async function waitFor(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  throw new Error(`等待条件超时（${timeoutMs}ms）`)
}

describe.skipIf(!testDatabaseUrl)(
  '整理吞吐、同场域权重装批、信号向量近邻、自动追赶与过期摘要清理集成测试',
  () => {
    let database: Database
    let fakeAi: FakeOpenAiServer
    let activeJobs: (Jobs & { stop: () => Promise<void> }) | null = null
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    beforeAll(async () => {
      database = await openTestDatabase()
      fakeAi = await startFakeOpenAi()
    })

    beforeEach(async () => {
      await resetDatabase(database)
      await clearPgBossJobs(database)
      fakeAi.requests.length = 0
    })

    afterEach(async () => {
      if (activeJobs) {
        await activeJobs.stop()
        activeJobs = null
      }
      await clearPgBossJobs(database)
    })

    afterAll(async () => {
      await fakeAi.close()
      await database.close()
    })

    async function setupChat() {
      const masterKey = testMasterKey()
      await saveTestModelEndpoint(database.db, masterKey, 'chat_llm', {
        baseUrl: fakeAi.baseUrl,
        model: 'fake-chat',
        apiKey: 'sk-chat',
        enabled: true,
      })
      const entrySvc = new EntryService(
        database.db,
        masterKey,
        new CredentialService(database.db, masterKey),
        null,
      )
      return { masterKey, entrySvc }
    }

    it('SQL 两步同场域装批防非规范场域自旋、单批装满 16 条摘要并批量推进水位', async () => {
      const { masterKey, entrySvc } = await setupChat()

      // 构造历史未规范大写 realms 行的最老条目，验证首步起批直接入 attemptedIds 不会自旋死循环
      const legacyRow = await entrySvc.create(
        consoleScope,
        entryInput({ title: '历史大写场域词条', content: '测试非规范场域防自旋。' }),
      )
      await database.db
        .update(entries)
        .set({
          realms: ['LegacyUpper'],
          updatedAt: new Date('2026-10-01T00:00:00.000Z'),
        })
        .where(eq(entries.id, legacyRow.entry.id))

      // 交错插入 16 条 personal 摘要与 3 条 work 正式词条，验证同场域一次装满 16 条摘要而非残次批
      const personalEpIds: string[] = []
      for (let i = 0; i < 16; i++) {
        const ep = await entrySvc.writeEpisode({
          title: `个人会话摘要 ${i}`,
          content: `记录第 ${i} 条个人排查要点。`,
          deviceKey: 'dev-mac',
          projectSlug: 'kioku',
          realms: ['personal'],
          facts: [`事实要点 ${i}`],
        })
        personalEpIds.push(ep.id)
        await database.db
          .update(entries)
          .set({ updatedAt: new Date(Date.parse('2026-10-02T00:00:00.000Z') + i * 2_000) })
          .where(eq(entries.id, ep.id))

        if (i < 3) {
          const workEntry = await entrySvc.create(
            consoleScope,
            entryInput({
              title: `工作词条 ${i}`,
              content: `工作场域说明 ${i}。`,
              realms: ['work'],
            }),
          )
          await database.db
            .update(entries)
            .set({ updatedAt: new Date(Date.parse('2026-10-02T00:00:01.000Z') + i * 2_000) })
            .where(eq(entries.id, workEntry.entry.id))
        }
      }

      const batchesObserved: { system: string; changedShortIds: string[] }[] = []
      fakeAi.setChatHandler((messages) => {
        const system = messages.find((m) => m.role === 'system')?.content ?? ''
        const user = messages.find((m) => m.role === 'user')?.content ?? ''
        const changedSection = user.split('## 相关已有记忆')[0] ?? user
        const matches = [...changedSection.matchAll(/\[(m-[2-9a-hjkmnp-tv-z]{6,8})\]/g)].map(
          (m) => m[1]!,
        )
        batchesObserved.push({ system, changedShortIds: matches })
        return JSON.stringify({ suggestions: [] })
      })

      const run = await runDream(database.db, masterKey, {
        runId: 'batch-same-realm-1',
        trigger: 'manual',
        mode: 'standard',
      })

      expect(run.outcome).toBe('ok')
      expect(run.considered).toBe(20)
      // 严格 3 次模型调用：1 次历史大写场域（1 条）+ 1 次 personal 满批（16 条摘要）+ 1 次 work 批（3 条）
      expect(batchesObserved).toHaveLength(3)
      expect(batchesObserved[0]?.changedShortIds).toEqual([legacyRow.entry.shortId])
      expect(batchesObserved[1]?.changedShortIds).toHaveLength(16)
      expect(batchesObserved[1]?.system).toContain('最多输出 8 条')
      expect(batchesObserved[1]?.system).not.toContain('留待后续批次')
      expect(batchesObserved[2]?.changedShortIds).toHaveLength(3)

      // 验证全部 16 条摘要均经单条 unnest SQL 推进 dreamCheckedVersion
      const checkedRows = await database.db
        .select({ version: entries.version, dreamCheckedVersion: entries.dreamCheckedVersion })
        .from(entries)
        .where(inArray(entries.id, personalEpIds))
      expect(checkedRows.every((r) => r.dreamCheckedVersion === r.version)).toBe(true)
    })

    it('findRelevantNeighbors 支持 episode 信号向量 HNSW 分区召回、轮询防饥饿与去 projects 的 FTS 兜底', async () => {
      const { entrySvc } = await setupChat()

      // 创建 4 条与 formalSeed 高度相似（0.95）的正式词条，以及 1 条与 epSignal 余弦约 0.68 的正式词条
      const formalSeed = await entrySvc.create(
        consoleScope,
        entryInput({
          title: '核心网关架构',
          content: '网关集群主节点部署架构。',
          realms: ['work'],
        }),
      )
      const formalNeighbors = []
      for (let i = 0; i < 4; i++) {
        formalNeighbors.push(
          await entrySvc.create(
            consoleScope,
            entryInput({
              title: `网关子模块 ${i}`,
              content: `网关子模块 ${i} 说明。`,
              realms: ['work'],
            }),
          ),
        )
      }
      // 目标正式词条：与 epSignal 余弦 0.68（低于 formal 0.72 门槛，但高于 episode 0.62 门槛）
      const epVectorTarget = await entrySvc.create(
        consoleScope,
        entryInput({
          title: '定时任务锁策略',
          content: '后台队列采用串行锁与退避重试。',
          realms: ['work'],
        }),
      )
      // 高相似正式词条（cos = 0.80 >= episode highSim 0.74）：应进入 expandableIds
      const epHighSimTarget = await entrySvc.create(
        consoleScope,
        entryInput({
          title: '连接池超时参数',
          content: '数据库空闲超时固定为 30 秒。',
          realms: ['work'],
        }),
      )
      // 异场域（personal）与已过期正式词条：SQL 侧必须过滤掉
      const personalBlocked = await entrySvc.create(
        consoleScope,
        entryInput({
          title: '个人连接池笔记',
          content: '个人环境连接池。',
          realms: ['personal'],
        }),
      )
      const expiredFormal = await entrySvc.create(
        consoleScope,
        entryInput({
          title: '已过期连接池旧文档',
          content: '已过期的旧配置。',
          realms: ['work'],
        }),
      )
      await database.db
        .update(entries)
        .set({ validTo: sql`now() - interval '1 hour'` })
        .where(eq(entries.id, expiredFormal.entry.id))

      // 两条带信号向量的 episode
      const epMid = await entrySvc.writeEpisode({
        title: '排查队列串行锁',
        content: '核对了任务串行锁策略。',
        deviceKey: 'dev-1',
        projectSlug: 'kioku',
        realms: ['work'],
        facts: ['队列串行锁开启退避重试'],
      })
      const epHigh = await entrySvc.writeEpisode({
        title: '确认连接池空闲超时',
        content: '确认连接池空闲超时 30 秒。',
        deviceKey: 'dev-1',
        projectSlug: 'kioku',
        realms: ['work'],
        facts: ['连接池空闲超时 30 秒'],
      })

      // 未向量化的 episode + 两条正式记忆：验证 FTS 兜底使用 facts/directives 而非 projects
      const ftsFactTarget = await entrySvc.create(
        consoleScope,
        entryInput({
          title: '量子密钥轮换操作规程',
          content: '量子密钥轮换必须双人复核签名。',
          realms: ['work'],
          projects: ['other-proj'],
        }),
      )
      const ftsProjectNoise = await entrySvc.create(
        consoleScope,
        entryInput({
          title: '无关视觉配色备忘',
          content: '只包含普通配色记录，与安全操作完全无关。',
          realms: ['work'],
          projects: ['alpha-noise-proj'],
        }),
      )
      const epFtsOnly = await entrySvc.writeEpisode({
        title: '日常会话',
        content: '简要讨论流程。',
        deviceKey: 'dev-1',
        projectSlug: 'alpha-noise-proj',
        realms: ['work'],
        facts: ['量子密钥轮换需双人复核签名'],
      })

      const insertVec = (entryId: string, vec: number[]) =>
        database.db.insert(entryEmbeddings).values({
          entryId,
          model: 'test-embed',
          contentHash: `h-${entryId}`,
          embedding: vec,
        })

      await insertVec(formalSeed.entry.id, unitVec(1, 0, 0, 0))
      for (const n of formalNeighbors) {
        await insertVec(n.entry.id, unitVec(0.96, 0.28, 0, 0))
      }
      // epMid 与 epVectorTarget 余弦 = 0.68
      await insertVec(epMid.id, unitVec(0, 0, 1, 0))
      await insertVec(epVectorTarget.entry.id, unitVec(0, 0, 0.68, Math.sqrt(1 - 0.68 * 0.68)))
      // epHigh 与 epHighSimTarget / personalBlocked / expiredFormal 余弦 = 0.90
      await insertVec(epHigh.id, unitVec(0, 0, 0, 1))
      await insertVec(epHighSimTarget.entry.id, unitVec(0, 0.43, 0, 0.9))
      await insertVec(personalBlocked.entry.id, unitVec(0, 0, 0, 1))
      await insertVec(expiredFormal.entry.id, unitVec(0, 0, 0, 1))

      const seedRows = await database.db
        .select()
        .from(entries)
        .where(inArray(entries.id, [formalSeed.entry.id, epMid.id, epHigh.id, epFtsOnly.id]))

      const res = await findRelevantNeighbors(
        database.db,
        seedRows,
        seedRows.map((r) => r.id),
        ['work'],
      )
      const foundIds = new Set(res.neighbors.map((n) => n.id))

      // 两路 HNSW 分区召回均命中，且过滤异场域与过期正式记忆
      expect(foundIds.has(epVectorTarget.entry.id)).toBe(true)
      expect(foundIds.has(epHighSimTarget.entry.id)).toBe(true)
      expect(res.expandableIds.has(epHighSimTarget.entry.id)).toBe(true)
      expect(foundIds.has(personalBlocked.entry.id)).toBe(false)
      expect(foundIds.has(expiredFormal.entry.id)).toBe(false)

      // 向量零命中的 epFtsOnly 通过 facts 精确命中 ftsFactTarget，不被同项目噪音词条污染
      expect(foundIds.has(ftsFactTarget.entry.id)).toBe(true)
      expect(foundIds.has(ftsProjectNoise.entry.id)).toBe(false)
    })

    it('cross_memory 仅对未审或显式指定摘要执行兜底对账（上限 3 条）并在成功后推进水位', async () => {
      const { masterKey, entrySvc } = await setupChat()

      // 1 条已审摘要 + 4 条未审摘要
      const checkedEp = await entrySvc.writeEpisode({
        title: '已审旧摘要',
        content: '这条摘要已经被常规整理审过。',
        deviceKey: 'dev-1',
        projectSlug: 'proj-c',
        facts: ['已审旧事实'],
      })
      await database.db
        .update(entries)
        .set({ dreamCheckedVersion: 1 })
        .where(eq(entries.id, checkedEp.id))

      const uncheckedEps = []
      for (let i = 0; i < 4; i++) {
        uncheckedEps.push(
          await entrySvc.writeEpisode({
            title: `未审兜底摘要 ${i}`,
            content: `未审摘要正文 ${i}。`,
            deviceKey: 'dev-1',
            projectSlug: 'proj-c',
            facts: [`未审事实 ${i}`],
          }),
        )
      }

      const reconciledEpisodeShorts: string[] = []
      fakeAi.setChatHandler((messages) => {
        const user = messages.find((m) => m.role === 'user')?.content ?? ''
        if (user.includes('## 近期会话摘要（待对账）')) {
          const m = /\[(m-[2-9a-hjkmnp-tv-z]{6,8})\]/.exec(user)
          if (m?.[1]) reconciledEpisodeShorts.push(m[1])
        }
        return JSON.stringify({ suggestions: [] })
      })

      const run = await runDream(database.db, masterKey, {
        runId: 'cross-task-c-cap',
        trigger: 'manual',
        mode: 'cross_memory',
        scope: 'full_corpus',
      })
      expect(run.outcome).toBe('ok')
      // 已审摘要绝不被 full_corpus 重复回扫，且未审摘要严格封顶 3 条
      expect(reconciledEpisodeShorts).not.toContain(checkedEp.shortId)
      expect(reconciledEpisodeShorts).toHaveLength(3)

      // 成功处理的那 3 条摘要已条件推进 dreamCheckedVersion = version，第 4 条仍未审
      const afterRows = await database.db
        .select({
          shortId: entries.shortId,
          version: entries.version,
          dreamCheckedVersion: entries.dreamCheckedVersion,
        })
        .from(entries)
        .where(
          inArray(
            entries.id,
            uncheckedEps.map((e) => e.id),
          ),
        )
      const checkedCount = afterRows.filter((r) => r.dreamCheckedVersion === r.version).length
      expect(checkedCount).toBe(3)

      // 显式 targetShortIds 指定已审摘要时仍可触发对账
      reconciledEpisodeShorts.length = 0
      const targetedRun = await runDream(database.db, masterKey, {
        runId: 'cross-task-c-targeted',
        trigger: 'manual',
        mode: 'cross_memory',
        targetShortIds: [checkedEp.shortId],
      })
      expect(targetedRun.outcome).toBe('ok')
      expect(reconciledEpisodeShorts).toEqual([checkedEp.shortId])
    })

    it('支持手动 limit、all=true 软墙收尾不触发失败熔断、loadInbox 积压拆分与自动追赶熔断', async () => {
      const { masterKey, entrySvc } = await setupChat()

      // 创建 18 条未整理项（2 条正式记忆 + 16 条活跃摘要）+ 1 条已过期摘要（绝不计入待整理）
      const formalA = await entrySvc.create(
        consoleScope,
        entryInput({ title: '积压正式一', content: '正文一', realms: ['work'] }),
      )
      await entrySvc.create(
        consoleScope,
        entryInput({ title: '积压正式二', content: '正文二', realms: ['work'] }),
      )
      for (let i = 0; i < 16; i++) {
        await entrySvc.writeEpisode({
          title: `积压摘要 ${i}`,
          content: `积压正文 ${i}`,
          deviceKey: 'dev-1',
          projectSlug: 'kioku',
          realms: ['personal'],
          facts: [`积压事实 ${i}`],
        })
      }
      const expiredEp = await entrySvc.writeEpisode({
        title: '已过期不应计入积压',
        content: '过期正文',
        deviceKey: 'dev-1',
        projectSlug: 'kioku',
        realms: ['personal'],
      })
      await database.db
        .update(entries)
        .set({ validTo: sql`now() - interval '2 hours'` })
        .where(eq(entries.id, expiredEp.id))

      // 把 formalA 放入冷却表，核对 countStandardPending 与 loadInbox.standardPending 口径
      await updateDreamFailedCooldown(database.db, {
        failed: [{ id: formalA.entry.id, version: formalA.entry.version }],
      })
      const pendingBefore = await countStandardPending(database.db)
      expect(pendingBefore).toEqual({ total: 17, entries: 1, episodes: 16, cooldown: 1 })

      // 开启定时整理并设上次完成在 40 分钟前：满足自动追赶触发条件（>= 16 且距上次完成 >= 30 分钟）
      const now = new Date()
      await updateDreamConfig(database.db, { enabled: true, intervalHours: 24 })
      await recordDreamRun(database.db, {
        id: 'prev-ok',
        trigger: 'scheduled',
        mode: 'standard',
        outcome: 'ok',
        considered: 2,
        suggested: 0,
        error: null,
        createdAt: new Date(now.getTime() - 40 * 60_000).toISOString(),
      })

      const inboxActive = InboxResponse.parse(await loadInbox(database.db))
      expect(inboxActive.standardPending).toEqual({
        total: 17,
        entries: 1,
        episodes: 16,
        cooldown: 1,
      })
      expect(inboxActive.dreamState.schedules?.standard.catchupActive).toBe(true)
      expect(inboxActive.dreamState.schedules?.standard.catchupPausedReason).toBeNull()

      const plansReady = await planScheduledDreamRuns(database.db, now)
      expect(plansReady).toEqual([{ mode: 'standard', isCatchup: true }])

      // 距上次完成仅 15 分钟时，不触发自动追赶
      const plansTooSoon = await planScheduledDreamRuns(
        database.db,
        new Date(now.getTime() - 25 * 60_000),
      )
      expect(plansTooSoon).toEqual([])

      // 手动指定 limit=5：仅处理 5 条即止
      fakeAi.setChatHandler(async () => {
        await new Promise((r) => setTimeout(r, 15))
        return JSON.stringify({ suggestions: [] })
      })
      const limitRun = await runDream(database.db, masterKey, {
        runId: 'manual-limit-5',
        trigger: 'manual',
        mode: 'standard',
        limit: 5,
      })
      expect(limitRun.outcome).toBe('ok')
      expect(limitRun.considered).toBe(5)

      // 补足一条新场域项让 all=true 至少跨越 2 批，注入极短 softWallMs=5 触发软时间墙
      await entrySvc.create(
        consoleScope,
        entryInput({ title: '软墙测试跨场域项', content: '跨场域内容', realms: ['other'] }),
      )
      const softWallRun = await runDream(database.db, masterKey, {
        runId: 'drain-soft-wall',
        trigger: 'manual',
        mode: 'standard',
        all: true,
        softWallMs: 5,
      })
      expect(softWallRun.outcome).toBe('partial')
      expect(softWallRun.abortedReason).toContain('时间上限')
      expect(softWallRun.error).toBeNull()
      const storedAfterSoftWall = await loadStoredDreamState(database.db)
      expect(storedAfterSoftWall.stored.catchupPausedByFailure).toBe(false)

      // 失败运行后不推进定时周期时钟，且置 catchupPausedByFailure=true 暂停自动追赶
      const prevScheduleLast = storedAfterSoftWall.stored.schedules.standard.lastRunAt
      await recordDreamRun(database.db, {
        id: 'std-fail-pause',
        trigger: 'manual',
        mode: 'standard',
        outcome: 'failed',
        considered: 2,
        suggested: 0,
        error: 'upstream timeout',
        createdAt: new Date(Date.now() + 60_000).toISOString(),
      })
      const stateAfterFail = await loadDreamState(database.db)
      expect(stateAfterFail.schedules?.standard.lastRunAt).toBe(prevScheduleLast)
      const storedAfterFail = await loadStoredDreamState(database.db)
      expect(storedAfterFail.stored.catchupPausedByFailure).toBe(true)
    })

    it('queue 包容去重：all=true 阻塞常规 standard、普通 standard 运行中允许排队 1 个 all=true 升级', async () => {
      const { masterKey, entrySvc } = await setupChat()
      await entrySvc.create(
        consoleScope,
        entryInput({ title: '队列包容去重测试词条', content: '用于测试包容去重。' }),
      )

      let releaseFirst!: () => void
      let enteredFirst!: () => void
      const firstEntered = new Promise<void>((r) => {
        enteredFirst = r
      })
      const firstGate = new Promise<void>((r) => {
        releaseFirst = r
      })
      let blocked = true

      fakeAi.setChatHandler(async () => {
        if (blocked) {
          blocked = false
          enteredFirst()
          await firstGate
        }
        return JSON.stringify({ suggestions: [] })
      })

      const jobs = await startJobs({
        connectionString: testDatabaseUrl!,
        db: database.db,
        masterKey,
        dreamPollingIntervalSeconds: 0.5,
      })
      activeJobs = jobs
      const app = createTestApp(database, { masterKey, jobs })
      const { cookie } = await createOwnerSession(database)

      // 1) 启动普通 standard
      const rNormal = TriggerDreamResponse.parse(
        await (
          await app.request('/v1/console/dream/run', {
            method: 'POST',
            headers: consoleHeaders(cookie, true),
            body: JSON.stringify({ mode: 'standard' }),
          })
        ).json(),
      )
      expect(rNormal.status).toBe('started')
      await firstEntered

      // 2) 普通 standard 运行中允许排队 1 个 all=true 升级追平
      const rUpgrade = TriggerDreamResponse.parse(
        await (
          await app.request('/v1/console/dream/run', {
            method: 'POST',
            headers: consoleHeaders(cookie, true),
            body: JSON.stringify({ mode: 'standard', all: true }),
          })
        ).json(),
      )
      expect(rUpgrade.started).toBe(true)
      expect(rUpgrade.status).toBe('queued')

      // 3) 已有 all=true 在排队中时，拒绝再入队普通 standard 或带 limit 的 standard
      const rBlockedLimit = TriggerDreamResponse.parse(
        await (
          await app.request('/v1/console/dream/run', {
            method: 'POST',
            headers: consoleHeaders(cookie, true),
            body: JSON.stringify({ mode: 'standard', limit: 300 }),
          })
        ).json(),
      )
      expect(rBlockedLimit.started).toBe(false)
      expect(rBlockedLimit.status).toBe('rejected')
      expect(rBlockedLimit.reason).toContain('追平全部')

      // 4) 移出 all=true 后，支持 limit=300（> 200 新上限）正常入队且 targetCount=300
      await jobs.removeQueuedDream?.(rUpgrade.jobId!)
      const rLimit300 = TriggerDreamResponse.parse(
        await (
          await app.request('/v1/console/dream/run', {
            method: 'POST',
            headers: consoleHeaders(cookie, true),
            body: JSON.stringify({ mode: 'standard', limit: 300 }),
          })
        ).json(),
      )
      expect(rLimit300.started).toBe(true)
      expect(rLimit300.status).toBe('queued')
      expect(jobs.getDreamQueueSnapshot?.().queued[0]?.targetCount).toBe(300)

      releaseFirst()
      await waitFor(() => {
        const snap = jobs.getDreamQueueSnapshot?.()
        return !snap?.running && (snap?.queued.length ?? 0) === 0
      })
    })

    it('cleanupExpired 按无环锁序 DELETE 过期摘要 pending 建议（不标 rejected）、满 30 天物理删除并裁剪失效 JSONB 键', async () => {
      const { entrySvc } = await setupChat()

      const liveFormal = await entrySvc.create(
        consoleScope,
        entryInput({ title: '保留的正式记忆', content: '持续有效。' }),
      )
      // 1) 过期 2 小时的摘要（在 30 天宽限期内）：清信号向量 + 物理 DELETE 引用它的多目标 pending 建议，但保留 entries 行且不进回收站
      const recentExpiredEp = await entrySvc.writeEpisode({
        title: '刚过期的多目标簇摘要',
        content: '过期 2 小时。',
        deviceKey: 'dev-1',
        projectSlug: 'kioku',
        directives: ['保持提交前检查'],
      })
      const activeSiblingEp = await entrySvc.writeEpisode({
        title: '同簇仍活跃摘要',
        content: '仍有效。',
        deviceKey: 'dev-1',
        projectSlug: 'kioku',
        directives: ['保持提交前检查'],
      })
      // 2) 过期 35 天的摘要：物理删除 entries 行（级联清 entry_events），绝不污染回收站
      const oldExpiredEp = await entrySvc.writeEpisode({
        title: '超 30 天应物理删除的摘要',
        content: '超过宽限期。',
        deviceKey: 'dev-1',
        projectSlug: 'kioku',
        facts: ['旧事件'],
      })

      await database.db
        .update(entries)
        .set({ validTo: sql`now() - interval '2 hours'` })
        .where(eq(entries.id, recentExpiredEp.id))
      await database.db
        .update(entries)
        .set({ validTo: sql`now() - interval '35 days'` })
        .where(eq(entries.id, oldExpiredEp.id))

      await database.db.insert(entryEmbeddings).values([
        {
          entryId: recentExpiredEp.id,
          model: 'test-embed',
          contentHash: 'h-recent-exp',
          embedding: unitVec(1, 0, 0),
        },
        {
          entryId: activeSiblingEp.id,
          model: 'test-embed',
          contentHash: 'h-active-sib',
          embedding: unitVec(1, 0, 0),
        },
        {
          entryId: oldExpiredEp.id,
          model: 'test-embed',
          contentHash: 'h-old-exp',
          embedding: unitVec(0, 1, 0),
        },
      ])

      // 挂一条多目标 pending 建议 [recentExpiredEp, activeSiblingEp]
      const [pendingClusterSug] = await database.db
        .insert(dreamSuggestions)
        .values({
          kind: 'distill_episode',
          entryIds: [recentExpiredEp.id, activeSiblingEp.id],
          entryVersions: [1, 1],
          keepId: null,
          proposedTitle: '多目标习惯建议',
          proposedContent: '保持提交前检查。',
          reason: '测试多目标过期摘要清理',
          fingerprint: 'fp-cleanup-multi-ep-pending',
          status: 'pending',
        })
        .returning({ id: dreamSuggestions.id })

      // 写入含失效键与有效键的 tidy_checked_versions 及含过期键与有效键的 dream_failed_cooldown
      const goneUuid = '99999999-9999-4999-8999-999999999999'
      await mergeTidyCheckedVersions(
        database.db,
        new Map([
          [liveFormal.entry.id, 1],
          [oldExpiredEp.id, 1],
          [goneUuid, 2],
        ]),
      )
      await database.db
        .insert(settings)
        .values({
          key: DREAM_FAILED_COOLDOWN_SETTING_KEY,
          value: {
            expiredKey: { version: 1, retryAfter: '2020-01-01T00:00:00.000Z' },
            activeKey: { version: 2, retryAfter: '2099-01-01T00:00:00.000Z' },
          },
        })
        .onConflictDoUpdate({
          target: settings.key,
          set: {
            value: {
              expiredKey: { version: 1, retryAfter: '2020-01-01T00:00:00.000Z' },
              activeKey: { version: 2, retryAfter: '2099-01-01T00:00:00.000Z' },
            },
          },
        })

      const counts = await cleanupExpired(database.db)
      expect(counts.entries).toBe(1)
      expect(counts.suggestions).toBe(1)

      // 验证多目标 pending 建议已被物理 DELETE（库中完全不存在，绝非 status='rejected'）
      const remainingSug = await database.db
        .select()
        .from(dreamSuggestions)
        .where(eq(dreamSuggestions.id, pendingClusterSug!.id))
      expect(remainingSug).toHaveLength(0)

      // 验证信号向量：仅保留 activeSiblingEp
      const remainingEmbs = await database.db
        .select({ entryId: entryEmbeddings.entryId })
        .from(entryEmbeddings)
      expect(remainingEmbs.map((r) => r.entryId)).toEqual([activeSiblingEp.id])

      // 验证 entries：oldExpiredEp 已物理删除（连带 entry_events 级联清除），recentExpiredEp 仍在库且未进回收站
      const remainingEpRows = await database.db
        .select({ id: entries.id, deletedAt: entries.deletedAt })
        .from(entries)
        .where(inArray(entries.id, [recentExpiredEp.id, oldExpiredEp.id, activeSiblingEp.id]))
      expect(remainingEpRows.map((r) => r.id).sort()).toEqual(
        [recentExpiredEp.id, activeSiblingEp.id].sort(),
      )
      expect(remainingEpRows.every((r) => r.deletedAt === null)).toBe(true)

      const oldEvents = await database.db
        .select({ id: entryEvents.id })
        .from(entryEvents)
        .where(eq(entryEvents.entryId, oldExpiredEp.id))
      expect(oldEvents).toHaveLength(0)

      // 验证 tidy_checked_versions 已裁剪 goneUuid 与刚物理删除的 oldExpiredEp，仅留 liveFormal
      const tidyAfter = await loadTidyCheckedVersions(database.db)
      expect(tidyAfter).toEqual({ [liveFormal.entry.id]: 1 })

      // 验证 dream_failed_cooldown JSONB 原行已裁剪 expiredKey，仅留 activeKey
      const [cooldownRow] = await database.db
        .select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, DREAM_FAILED_COOLDOWN_SETTING_KEY))
      expect(Object.keys((cooldownRow?.value ?? {}) as Record<string, unknown>)).toEqual([
        'activeKey',
      ])
      expect(TIDY_CHECKED_SETTING_KEY).toBe('tidy_checked_versions')
    })
  },
)
