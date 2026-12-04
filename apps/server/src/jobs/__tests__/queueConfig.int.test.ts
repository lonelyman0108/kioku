import { sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { Database } from '../../db/client'
import { openTestDatabase, resetDatabase, testDatabaseUrl, testMasterKey } from '../../testing/db'
import { startJobs, type Jobs } from '../queue'

interface QueueRow extends Record<string, unknown> {
  name: string
  retry_limit: number
  retry_delay: number
  retry_backoff: boolean
  expire_seconds: number
}

interface JobRetryRow extends Record<string, unknown> {
  retry_limit: number
  retry_delay: number
  retry_backoff: boolean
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

describe.skipIf(!testDatabaseUrl)('后台队列启动参数收敛与摘要抽取退避配置', () => {
  let database: Database
  let activeJobs: (Jobs & { stop: () => Promise<void> }) | null = null

  beforeAll(async () => {
    database = await openTestDatabase()
  })

  beforeEach(async () => {
    await resetDatabase(database)
    await clearPgBossJobs(database)
  })

  afterEach(async () => {
    if (activeJobs) {
      await activeJobs.stop()
      activeJobs = null
    }
    await clearPgBossJobs(database)
  })

  afterAll(async () => {
    await database.close()
  })

  it('启动时同步更新既有旧队列参数，并为 extract-episode 写入非零指数退避配置', async () => {
    const masterKey = testMasterKey()
    // 首次启动确保 pgboss schema 与队列存在
    const first = await startJobs({
      connectionString: testDatabaseUrl!,
      db: database.db,
      masterKey,
    })
    await first.stop()

    // 模拟老实例遗留的陈旧队列参数（retry_delay=0、retry_backoff=false 与旧 expire_seconds）
    await database.db.execute(sql`
      update pgboss.queue
      set retry_limit = 2, retry_delay = 0, retry_backoff = false, expire_seconds = 900
      where name in ('extract-episode', 'embed-backfill', 'embed-entry')
    `)

    // 重启后应通过 updateQueue 收敛到最新队列定义
    const restarted = await startJobs({
      connectionString: testDatabaseUrl!,
      db: database.db,
      masterKey,
    })
    activeJobs = restarted

    const queueRows = await database.db.execute<QueueRow>(sql`
      select name, retry_limit, retry_delay, retry_backoff, expire_seconds
      from pgboss.queue
      where name in ('extract-episode', 'embed-backfill', 'embed-entry')
      order by name
    `)
    const byName = new Map(queueRows.map((row) => [row.name, row]))

    expect(byName.get('extract-episode')).toMatchObject({
      retry_limit: 1,
      retry_delay: 15,
      retry_backoff: true,
    })
    expect(byName.get('embed-backfill')).toMatchObject({
      retry_limit: 0,
      expire_seconds: 3600,
    })
    expect(byName.get('embed-entry')).toMatchObject({
      retry_limit: 5,
      retry_delay: 5,
      retry_backoff: true,
      expire_seconds: 300,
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
})
