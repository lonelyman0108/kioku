import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { Database } from '../../db/client'
import { entries, turnBuffer } from '../../db/schema'
import {
  issueTestApiKey,
  openTestDatabase,
  resetDatabase,
  saveTestModelEndpoint,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { startFakeOpenAi, type FakeOpenAiServer } from '../../testing/fakeOpenAi'
import { runScheduledCleanup } from '../cleanup'
import { startJobs, type Jobs } from '../queue'

interface QueueRow extends Record<string, unknown> {
  name: string
  retry_limit: number
  retry_delay: number
  retry_backoff: boolean
  expire_seconds: number
  notify: boolean
}

interface JobRetryRow extends Record<string, unknown> {
  retry_limit: number
  retry_delay: number
  retry_backoff: boolean
}

async function waitFor(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 5_000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  throw new Error(`等待条件超时（${timeoutMs}ms）`)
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

describe.skipIf(!testDatabaseUrl)('后台队列启动参数收敛、通知消费与遗留桶补抽', () => {
  let database: Database
  let fakeAi: FakeOpenAiServer
  let activeJobs: (Jobs & { stop: () => Promise<void> }) | null = null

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

  it('启动时同步更新既有旧队列参数与 notify 开关，并为 extract-episode 写入非零指数退避配置', async () => {
    const masterKey = testMasterKey()
    // 首次启动确保 pgboss schema 与队列存在
    const first = await startJobs({
      connectionString: testDatabaseUrl!,
      db: database.db,
      masterKey,
    })
    await first.stop()

    // 模拟老实例遗留的陈旧队列参数与反向 notify 配置
    await database.db.execute(sql`
      update pgboss.queue
      set retry_limit = 2, retry_delay = 0, retry_backoff = false, expire_seconds = 900, notify = false
      where name in ('extract-episode', 'embed-backfill', 'embed-entry', 'dream')
    `)
    await database.db.execute(sql`
      update pgboss.queue
      set notify = true
      where name in ('dream-cron', 'cleanup-expired')
    `)

    // 重启后应通过 updateQueue 收敛到最新队列定义
    const restarted = await startJobs({
      connectionString: testDatabaseUrl!,
      db: database.db,
      masterKey,
    })
    activeJobs = restarted

    const queueRows = await database.db.execute<QueueRow>(sql`
      select name, retry_limit, retry_delay, retry_backoff, expire_seconds, notify
      from pgboss.queue
      where name in ('extract-episode', 'embed-backfill', 'embed-entry', 'dream', 'dream-cron', 'cleanup-expired')
      order by name
    `)
    const byName = new Map(queueRows.map((row) => [row.name, row]))

    expect(byName.get('extract-episode')).toMatchObject({
      retry_limit: 1,
      retry_delay: 15,
      retry_backoff: true,
      notify: true,
    })
    expect(byName.get('embed-backfill')).toMatchObject({
      retry_limit: 0,
      expire_seconds: 3600,
      notify: true,
    })
    expect(byName.get('embed-entry')).toMatchObject({
      retry_limit: 5,
      retry_delay: 5,
      retry_backoff: true,
      expire_seconds: 300,
      notify: true,
    })
    expect(byName.get('dream')).toMatchObject({
      retry_limit: 0,
      expire_seconds: 3600,
      notify: true,
    })
    expect(byName.get('dream-cron')?.notify).toBe(false)
    expect(byName.get('cleanup-expired')?.notify).toBe(false)

    // 校验 PgBoss 实例级连接池上限、LISTEN/NOTIFY 开关与 cron worker 周期已生效
    const [instanceRow] = await database.db.execute<{
      use_listen_notify: boolean
      pool_max: number
      cron_worker_interval: number
    }>(sql`
      select
        (config->>'useListenNotify')::boolean as use_listen_notify,
        (config->>'max')::int as pool_max,
        (config->>'cronWorkerIntervalSeconds')::int as cron_worker_interval
      from pgboss.instance
      where stopped_on is null
      order by started_on desc
      limit 1
    `)
    expect(instanceRow).toEqual({
      use_listen_notify: true,
      pool_max: 3,
      cron_worker_interval: 30,
    })

    // 投递摘要抽取任务时，任务行本身也携带退避参数（startAfter=3600 防止测试期间立即被消费）
    await restarted.enqueueExtraction(
      { deviceKey: 'dev-retry-test', projectSlug: 'kioku', sessionId: 'sess-retry' },
      3600,
    )

    const jobRows = await database.db.execute<JobRetryRow>(sql`
      select retry_limit, retry_delay, retry_backoff
      from pgboss.job
      where name = 'extract-episode'
    `)
    expect(jobRows).toHaveLength(1)
    expect(jobRows[0]).toMatchObject({
      retry_limit: 1,
      retry_delay: 15,
      retry_backoff: true,
    })
  })

  it('启用 LISTEN/NOTIFY 且不覆写轮询间隔时，队列顺序消费与取消仍即时唤醒不卡 30s 兜底轮询', async () => {
    const masterKey = testMasterKey()
    await saveTestModelEndpoint(database.db, masterKey, 'chat_llm', {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-chat',
      apiKey: 'sk-chat',
      enabled: true,
    })

    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let enteredFirst!: () => void
    const firstEntered = new Promise<void>((resolve) => {
      enteredFirst = resolve
    })
    let calls = 0
    fakeAi.setChatHandler(async () => {
      calls++
      if (calls === 1) {
        enteredFirst()
        await firstGate
      }
      return JSON.stringify({ suggestions: [] })
    })

    // 插入 1 条词条触发 standard 调用对话模型
    await database.db.insert(entries).values({
      shortId: 'm-ntf234',
      kind: 'entry',
      title: '通知队列测试词条',
      content: '用于验证默认通知模式下顺序排队的即时唤醒与取消。',
    })

    const jobs = await startJobs({
      connectionString: testDatabaseUrl!,
      db: database.db,
      masterKey,
    })
    activeJobs = jobs

    const first = await jobs.enqueueDream({ mode: 'standard' })
    expect(first.started).toBe(true)
    await firstEntered

    const second = await jobs.enqueueDream({ mode: 'tidy', limit: 10 })
    const third = await jobs.enqueueDream({ mode: 'tidy', limit: 20 })
    expect(second.status).toBe('queued')
    expect(third.status).toBe('queued')

    // 取消排在中间的第 2 项，再放行第 1 项，验证第 3 项即时续跑完成且不被 30s 兜底间隔拖慢
    expect(await jobs.removeQueuedDream?.(second.jobId!)).toBe(true)
    releaseFirst()

    await waitFor(() => {
      const snap = jobs.getDreamQueueSnapshot?.()
      return Boolean(snap && !snap.running && snap.queued.length === 0)
    }, 5_000)
  })

  it('定期清理先清超 24h 缓冲桶，再将滞留超 20 分钟的未抽取桶立即补发抽取并生成会话摘要', async () => {
    const masterKey = testMasterKey()
    await saveTestModelEndpoint(database.db, masterKey, 'chat_llm', {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-chat',
      apiKey: 'sk-chat',
      enabled: true,
    })
    fakeAi.setChatHandler(() =>
      JSON.stringify({
        title: '补抽恢复的故障排查摘要',
        summary: '通过定期扫描遗留缓冲桶完成补抽，避免失败后 24 小时静默丢轮。',
        facts: ['数据库连接池默认上限已收紧'],
        directives: [],
      }),
    )

    const key = await issueTestApiKey(database, {
      envs: ['mac'],
      allowedRealms: ['work'],
      canWrite: true,
    })

    await database.db.insert(turnBuffer).values([
      {
        keyId: key.id,
        deviceKey: 'mac-stale',
        projectSlug: 'kioku',
        sessionId: 'sess-stale',
        turnHash: 'hash-stale-1',
        userText: '队列任务为什么之前失败没抽出来？',
        replyText: '上游接口当时短暂超时，缓冲行仍保留在 turn_buffer 等待补抽。',
        createdAt: sql`now() - interval '35 minutes'`,
      },
      {
        keyId: key.id,
        deviceKey: 'mac-expired',
        projectSlug: 'kioku',
        sessionId: 'sess-expired',
        turnHash: 'hash-expired-1',
        userText: '超过 24 小时的旧轮次',
        replyText: '应直接被清理而非补抽。',
        createdAt: sql`now() - interval '25 hours'`,
      },
      {
        keyId: key.id,
        deviceKey: 'mac-fresh',
        projectSlug: 'kioku',
        sessionId: 'sess-fresh',
        turnHash: 'hash-fresh-1',
        userText: '刚刚聊完的新轮次',
        replyText: '仍在正常空闲去抖窗口内，不应提前补抽。',
        createdAt: sql`now() - interval '5 minutes'`,
      },
    ])

    const jobs = await startJobs({
      connectionString: testDatabaseUrl!,
      db: database.db,
      masterKey,
    })
    activeJobs = jobs

    const outcome = await runScheduledCleanup(database.db, jobs.enqueueExtraction)
    expect(outcome.counts.turnBuffer).toBe(1)
    expect(outcome.requeuedBuckets).toBe(1)

    await waitFor(async () => {
      const eps = await database.db
        .select({ id: entries.id, deviceKey: entries.deviceKey, title: entries.title })
        .from(entries)
        .where(eq(entries.kind, 'episode'))
      return eps.length === 1
    }, 5_000)

    const remainingTurns = await database.db.select().from(turnBuffer)
    expect(remainingTurns).toHaveLength(1)
    expect(remainingTurns[0]?.deviceKey).toBe('mac-fresh')
  })
})
