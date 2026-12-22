import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { connect, type Database, type Db } from '../../db/client'
import { dreamSuggestions, entries, entryLinks, settings } from '../../db/schema'
import { commitDreamBatchProposalsAndWatermarks } from '../../extraction/dreamBatch'
import type { ParsedDreamProposal } from '../../extraction/dreamPrompt'
import {
  insertDreamProposal,
  loadExistingCrossSuggestions,
  reorganizePendingSuggestions,
} from '../../extraction/reorganizeSuggestions'
import { commitRollingEpisodeUpdate } from '../../extraction/rollingEpisode'
import { cleanupExpired } from '../../jobs/cleanup'
import type { Jobs } from '../../jobs/queue'
import {
  entryInput,
  openTestDatabase,
  resetDatabase,
  saveTestModelEndpoint,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { markEpisodeDreamCheckedInDb } from '../entryViews'
import { permanentDeleteEntry } from '../permanentDelete'
import { EntryService } from '../service'
import {
  EPISODE_MANUAL_CHECKED_SETTING_KEY,
  loadManualCheckedEpisodeVersions,
} from '../suggestionLocking'

const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

async function holdEntryLock(
  barrierDb: Db,
  entryId: string,
): Promise<{ holderPid: number; release: () => Promise<void> }> {
  let releaseFn!: () => void
  const releasePromise = new Promise<void>((resolve) => {
    releaseFn = resolve
  })
  let readyFn!: (pid: number) => void
  const readyPromise = new Promise<number>((resolve) => {
    readyFn = resolve
  })
  const txPromise = barrierDb.transaction(async (tx) => {
    const [pidRow] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)
    await tx.select({ id: entries.id }).from(entries).where(eq(entries.id, entryId)).for('update')
    readyFn(pidRow!.pid)
    await releasePromise
  })
  const holderPid = await readyPromise
  return {
    holderPid,
    release: async () => {
      releaseFn()
      await txPromise
    },
  }
}

async function waitForBlockedWaiters(
  observerDb: Db,
  holderPid: number,
  expectedCount: number,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    // PostgreSQL 多个事务等待同一行锁时，第二个及后续等待者会排队在首个等待者的 tuple 锁之后，须沿 pg_blocking_pids 传递统计
    const [row] = await observerDb.execute<{ cnt: number }>(sql`
      with recursive chain(pid) as (
        select a.pid
        from pg_stat_activity a
        where ${holderPid} = any(pg_blocking_pids(a.pid))
        union
        select a.pid
        from pg_stat_activity a
        join chain c on c.pid = any(pg_blocking_pids(a.pid))
      )
      select count(distinct pid)::int as cnt from chain
    `)
    if ((row?.cnt ?? 0) >= expectedCount) return
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  throw new Error(`Timed out waiting for ${expectedCount} waiter(s) on PID ${holderPid}`)
}

function makeDistillProposal(
  entryIds: string[],
  overrides: Partial<ParsedDreamProposal> = {},
): ParsedDreamProposal {
  return {
    kind: 'distill_episode',
    entryIds,
    keepId: null,
    proposedTitle: overrides.proposedTitle ?? '提炼出的长期规则',
    proposedSummary: overrides.proposedSummary ?? '长期有效规范。',
    proposedContent: overrides.proposedContent ?? '统一使用 pnpm test 运行全部测试。',
    proposedDisclosure: overrides.proposedDisclosure ?? null,
    proposedChangeSummary: overrides.proposedChangeSummary ?? '由会话摘要提炼',
    archivedNotes: null,
    proposedTopics: overrides.proposedTopics ?? ['testing'],
    proposedEnvs: overrides.proposedEnvs ?? [],
    proposedRealms: overrides.proposedRealms ?? ['work'],
    proposedProjects: overrides.proposedProjects ?? ['kioku'],
    proposedRuntimes: overrides.proposedRuntimes ?? [],
    proposedLinks: null,
    proposedBootMode: overrides.proposedBootMode ?? 'none',
    reason: overrides.reason ?? '跨会话重复验证的规则',
    ...(overrides.actionDiscriminator
      ? { actionDiscriminator: overrides.actionDiscriminator }
      : {}),
  }
}

describe.skipIf(!testDatabaseUrl)('整理建议全局无环锁序、联带失效与水位一致性集成测试', () => {
  let database: Database
  let connA: Database
  let connB: Database
  let barrierConn: Database
  let observerConn: Database

  beforeAll(async () => {
    database = await openTestDatabase()
    connA = connect(testDatabaseUrl!, { max: 1 })
    connB = connect(testDatabaseUrl!, { max: 1 })
    barrierConn = connect(testDatabaseUrl!, { max: 1 })
    observerConn = connect(testDatabaseUrl!, { max: 1 })
  })

  beforeEach(async () => {
    await resetDatabase(database)
  })

  afterAll(async () => {
    await Promise.all([
      connA.close(),
      connB.close(),
      barrierConn.close(),
      observerConn.close(),
      database.close(),
    ])
  })

  function makeService(db: Db = database.db) {
    return new EntryService(db, testMasterKey(), null)
  }

  async function readWatermark(entryId: string) {
    const [row] = await database.db
      .select({
        version: entries.version,
        dreamCheckedVersion: entries.dreamCheckedVersion,
        deletedAt: entries.deletedAt,
      })
      .from(entries)
      .where(eq(entries.id, entryId))
      .limit(1)
    return row ?? null
  }

  async function setChecked(entryIds: string[], checkedVersion: number) {
    await database.db
      .update(entries)
      .set({ dreamCheckedVersion: checkedVersion })
      .where(inArray(entries.id, entryIds))
  }

  async function writeSignalEpisode(
    svc: EntryService,
    idx: number,
    overrides: { sessionId?: string; deviceKey?: string; projectSlug?: string } = {},
  ) {
    return svc.writeEpisode({
      title: `会话摘要 ${idx}`,
      content: `第 ${idx} 次调试记录：统一执行 pnpm test。`,
      deviceKey: overrides.deviceKey ?? 'dev-mac',
      projectSlug: overrides.projectSlug ?? 'kioku',
      sessionId: overrides.sessionId ?? `sess-${idx}`,
      envs: ['mac'],
      realms: ['work'],
      projects: ['kioku'],
      facts: [`事实 ${idx}`],
      directives: ['始终运行 pnpm test'],
      ttlDays: 14,
    })
  }

  it('应用多源提炼建议时物理删除含存活成员的重叠建议、回退存活摘要水位且不误抑制跨记忆重审，单源失效仍标 rejected', async () => {
    const entrySvc = makeService()
    const ep1 = await writeSignalEpisode(entrySvc, 1)
    const ep2 = await writeSignalEpisode(entrySvc, 2)
    const ep3 = await writeSignalEpisode(entrySvc, 3)
    const ep4 = await writeSignalEpisode(entrySvc, 4)

    await setChecked([ep1.id, ep2.id, ep3.id, ep4.id], 1)

    const rowById = new Map([
      [ep1.id, { id: ep1.id, version: 1 }],
      [ep2.id, { id: ep2.id, version: 1 }],
      [ep3.id, { id: ep3.id, version: 1 }],
      [ep4.id, { id: ep4.id, version: 1 }],
    ])

    const s1Id = await insertDreamProposal(
      database.db,
      makeDistillProposal([ep1.id, ep2.id], { proposedTitle: '提炼组合一' }),
      rowById,
    )
    const s2Id = await insertDreamProposal(
      database.db,
      makeDistillProposal([ep2.id, ep3.id], { proposedTitle: '重叠提炼组合二' }),
      rowById,
    )
    const singleOnEp1Id = await insertDreamProposal(
      database.db,
      {
        kind: 'mark_stale',
        entryIds: [ep1.id],
        keepId: null,
        proposedTitle: null,
        proposedSummary: null,
        proposedContent: null,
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
        reason: '单源摘要过期建议',
      },
      rowById,
    )
    const s3Id = await insertDreamProposal(
      database.db,
      makeDistillProposal([ep3.id, ep4.id], { proposedTitle: '独立提炼组合三' }),
      rowById,
    )
    expect(s1Id && s2Id && singleOnEp1Id && s3Id).toBeTruthy()

    // 应用首条建议：重叠建议含存活成员 ep3 -> 物理删除且回退 ep3 水位；单源建议无存活成员 -> 标为 rejected
    await entrySvc.applySuggestion(s1Id!)

    const [s2After] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, s2Id!))
    expect(s2After).toBeUndefined()

    const [singleAfter] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, singleOnEp1Id!))
    expect(singleAfter?.status).toBe('rejected')

    expect(await readWatermark(ep3.id)).toMatchObject({
      version: 1,
      dreamCheckedVersion: 0,
      deletedAt: null,
    })

    // 重叠建议被物理删除后不再出现在 loadExistingCrossSuggestions 中，不抑制 ep3 后续重审
    const crossBeforeDismiss = await loadExistingCrossSuggestions(database.db)
    expect(crossBeforeDismiss.distillRecords.some((d) => d.entryIdSet.has(ep2.id))).toBe(false)

    // 对照：人工显式驳回独立建议仍保留 rejected 状态并在跨记忆加载中生效
    await entrySvc.dismissSuggestion(s3Id!)
    const [s3After] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, s3Id!))
    expect(s3After?.status).toBe('rejected')
    const crossAfterDismiss = await loadExistingCrossSuggestions(database.db)
    expect(
      crossAfterDismiss.distillRecords.some(
        (d) => d.entryIdSet.has(ep3.id) && d.entryIdSet.has(ep4.id),
      ),
    ).toBe(true)
  })

  it('尊重用户手工 mark-checked 意图不回退水位，并发标记不丢键，重跑清空手工标记且定时清理裁剪已删摘要键', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(database.db, masterKey, null)
    const ep1 = await writeSignalEpisode(entrySvc, 1)
    const ep2 = await writeSignalEpisode(entrySvc, 2)
    const ep3 = await writeSignalEpisode(entrySvc, 3)
    const ep4 = await writeSignalEpisode(entrySvc, 4)

    // 首次并发调用 markEpisodeDreamCheckedInDb 写入全新 settings 行，绝不覆盖丢失另一条键
    await Promise.all([
      markEpisodeDreamCheckedInDb(connA.db, consoleScope, ep3.shortId),
      markEpisodeDreamCheckedInDb(connB.db, consoleScope, ep4.shortId),
    ])
    expect(await loadManualCheckedEpisodeVersions(database.db)).toEqual({
      [ep3.id]: 1,
      [ep4.id]: 1,
    })

    await setChecked([ep1.id, ep2.id], 1)
    const rowById = new Map([
      [ep1.id, { id: ep1.id, version: 1 }],
      [ep2.id, { id: ep2.id, version: 1 }],
      [ep3.id, { id: ep3.id, version: 1 }],
      [ep4.id, { id: ep4.id, version: 1 }],
    ])

    const s1Id = await insertDreamProposal(
      database.db,
      makeDistillProposal([ep1.id, ep2.id], { proposedTitle: '手工保护测试一' }),
      rowById,
    )
    const s2Id = await insertDreamProposal(
      database.db,
      makeDistillProposal([ep2.id, ep3.id], { proposedTitle: '手工保护测试二' }),
      rowById,
    )
    await entrySvc.applySuggestion(s1Id!)

    // 重叠建议被物理删除，但 ep3 因用户曾手工 mark-checked，水位维持 1 不被系统自动回退
    const [s2Row] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, s2Id!))
    expect(s2Row).toBeUndefined()
    expect(await readWatermark(ep3.id)).toMatchObject({ version: 1, dreamCheckedVersion: 1 })

    // 若用户显式发起 reorganizePendingSuggestions 重跑 ep4，则清除其手工标记并回退水位
    await saveTestModelEndpoint(database.db, masterKey, 'chat_llm', {
      baseUrl: 'https://api.example.com/v1',
      model: 'fake-chat',
      apiKey: 'sk-test',
      enabled: true,
    })
    const s4Id = await insertDreamProposal(
      database.db,
      makeDistillProposal([ep4.id], { proposedTitle: '待重跑提炼' }),
      rowById,
    )
    const fakeJobs = {
      enqueueDream: async () => ({ status: 'queued' as const, jobId: 'job-1', position: 1 }),
    } as unknown as Jobs
    const reorg = await reorganizePendingSuggestions(
      { db: database.db, jobs: fakeJobs },
      { suggestionIds: [s4Id!] },
    )
    expect(reorg.deletedCount).toBe(1)
    expect(reorg.rewoundCount).toBe(1)
    expect(await readWatermark(ep4.id)).toMatchObject({ version: 1, dreamCheckedVersion: 0 })
    expect(await loadManualCheckedEpisodeVersions(database.db)).toEqual({ [ep3.id]: 1 })

    // 永久删除 ep3 后运行 cleanupExpired，手工标记键自动裁剪干净
    await permanentDeleteEntry(database.db, ep3.shortId)
    await cleanupExpired(database.db)
    expect(await loadManualCheckedEpisodeVersions(database.db)).toEqual({})
    const [settingRow] = await database.db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, EPISODE_MANUAL_CHECKED_SETTING_KEY))
      .limit(1)
    expect(settingRow?.value).toEqual({})
  })

  it('双连接同步屏障：applySuggestion 与 commitRollingEpisodeUpdate 在两种 UUID 顺序下并发均无死锁且状态一致', async () => {
    const svcSetup = makeService()
    const svcA = makeService(connA.db)

    for (const variant of ['rolling_high_uuid', 'rolling_low_uuid'] as const) {
      await resetDatabase(database)
      const created = [
        await writeSignalEpisode(svcSetup, 1, { sessionId: `${variant}-1` }),
        await writeSignalEpisode(svcSetup, 2, { sessionId: `${variant}-2` }),
        await writeSignalEpisode(svcSetup, 3, { sessionId: `${variant}-3` }),
      ].sort((a, b) => a.id.localeCompare(b.id))

      const [low, mid, high] = created as [
        (typeof created)[number],
        (typeof created)[number],
        (typeof created)[number],
      ]
      const applyPair = variant === 'rolling_high_uuid' ? [low, mid] : [mid, high]
      const rollingTarget = variant === 'rolling_high_uuid' ? high : low
      const sharedEp = mid

      await setChecked([low.id, mid.id, high.id], 1)
      const rowById = new Map([
        [low.id, { id: low.id, version: 1 }],
        [mid.id, { id: mid.id, version: 1 }],
        [high.id, { id: high.id, version: 1 }],
      ])

      const s1Id = await insertDreamProposal(
        database.db,
        makeDistillProposal([applyPair[0]!.id, applyPair[1]!.id], {
          proposedTitle: `并发提炼-${variant}`,
        }),
        rowById,
      )
      const s2Id = await insertDreamProposal(
        database.db,
        makeDistillProposal([sharedEp.id, rollingTarget.id], {
          proposedTitle: `重叠建议-${variant}`,
        }),
        rowById,
      )

      // 屏障连接先锁住双方共同待锁的最小 UUID 词条，迫使两条业务事务均先完成无锁预读并在 entries.id ASC 加锁点齐步阻塞
      const firstCommonId = variant === 'rolling_high_uuid' ? mid.id : low.id
      const barrier = await holdEntryLock(barrierConn.db, firstCommonId)
      const applyPromise = svcA.applySuggestion(s1Id!)
      const rollingPromise = commitRollingEpisodeUpdate(connB.db, {
        anchorId: rollingTarget.id,
        expectedVersion: 1,
        deviceKey: 'dev-mac',
        projectSlug: 'kioku',
        sessionId: `${variant}-${variant === 'rolling_high_uuid' ? '3' : '1'}`,
        realms: ['work'],
        envs: ['mac'],
        title: `滚动更新后的摘要 ${variant}`,
        content: '补充新轮次内容后的摘要正文。',
        facts: ['新增事实'],
        directives: ['始终运行 pnpm test'],
        turnHashes: ['h-new-1'],
        consumeTurnBufferIds: [],
      })

      await waitForBlockedWaiters(observerConn.db, barrier.holderPid, 2)
      await barrier.release()

      const [applyRes, rollingRes] = await Promise.all([applyPromise, rollingPromise])
      expect(applyRes.outcome).toBe('applied')
      expect(rollingRes.status).toBe('updated')

      // 重叠建议必须已被物理删除，滚动更新后的摘要版本为 2 且无论两事务谁先获锁水位均严格未审（< 2）
      const [s2Row] = await database.db
        .select()
        .from(dreamSuggestions)
        .where(eq(dreamSuggestions.id, s2Id!))
      expect(s2Row).toBeUndefined()
      const rollingWm = await readWatermark(rollingTarget.id)
      expect(rollingWm).toMatchObject({ version: 2, deletedAt: null })
      expect(rollingWm!.dreamCheckedVersion).toBeLessThan(2)
    }
  })

  it('预读后并发新增重叠建议触发 LockSetDriftError 自动整事务重试，严守全局锁序并回退新关联存活摘要水位', async () => {
    const svcSetup = makeService()
    const svcA = makeService(connA.db)

    const eps = [
      await writeSignalEpisode(svcSetup, 1),
      await writeSignalEpisode(svcSetup, 2),
      await writeSignalEpisode(svcSetup, 3),
    ].sort((a, b) => a.id.localeCompare(b.id))
    const [ep1, ep2, ep3] = eps as [
      (typeof eps)[number],
      (typeof eps)[number],
      (typeof eps)[number],
    ]
    await setChecked([ep1.id, ep2.id, ep3.id], 1)

    const rowById = new Map([
      [ep1.id, { id: ep1.id, version: 1 }],
      [ep2.id, { id: ep2.id, version: 1 }],
      [ep3.id, { id: ep3.id, version: 1 }],
    ])
    const s1Id = await insertDreamProposal(
      database.db,
      makeDistillProposal([ep1.id, ep2.id], { proposedTitle: '首条提炼' }),
      rowById,
    )

    // 锁住 ep1 使 applySuggestion 预读时只能看到 [ep1, ep2]，随后在锁等待期间并发插入新重叠建议 [ep2, ep3]
    const barrier = await holdEntryLock(barrierConn.db, ep1.id)
    const applyPromise = svcA.applySuggestion(s1Id!)
    await waitForBlockedWaiters(observerConn.db, barrier.holderPid, 1)

    const sNewId = await insertDreamProposal(
      connB.db,
      makeDistillProposal([ep2.id, ep3.id], { proposedTitle: '并发晚到的重叠建议' }),
      rowById,
    )
    expect(sNewId).toBeTruthy()

    await barrier.release()
    const applyRes = await applyPromise
    expect(applyRes.outcome).toBe('applied')

    // 重试后的事务已将 ep3 纳入 entries.id ASC 预锁，物理删除 S_new 并回退 ep3 水位至 0
    const [sNewAfter] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, sNewId!))
    expect(sNewAfter).toBeUndefined()
    expect(await readWatermark(ep3.id)).toMatchObject({ version: 1, dreamCheckedVersion: 0 })
  })

  it('rollingEpisode、过期摘要清理、回收站超期清理、孤立建议清理与永久删除均物理删除重叠多源建议并回退存活摘要水位', async () => {
    const svc = makeService()

    // 1. commitRollingEpisodeUpdate 滚动重写源摘要 A -> 删除 [A, B] 并回退 B 水位
    const rA = await writeSignalEpisode(svc, 10, { sessionId: 'roll-a' })
    const rB = await writeSignalEpisode(svc, 11, { sessionId: 'roll-b' })
    await setChecked([rA.id, rB.id], 1)
    const sRollId = await insertDreamProposal(
      database.db,
      makeDistillProposal([rA.id, rB.id], { proposedTitle: '滚动联带测试' }),
      new Map([
        [rA.id, { id: rA.id, version: 1 }],
        [rB.id, { id: rB.id, version: 1 }],
      ]),
    )
    const rollRes = await commitRollingEpisodeUpdate(database.db, {
      anchorId: rA.id,
      expectedVersion: 1,
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'roll-a',
      realms: ['work'],
      envs: ['mac'],
      title: '滚动新标题',
      content: '滚动更新正文。',
      facts: ['更新后事实'],
      directives: ['新规则'],
      turnHashes: ['roll-h1'],
      consumeTurnBufferIds: [],
    })
    expect(rollRes.status).toBe('updated')
    expect(
      await database.db.select().from(dreamSuggestions).where(eq(dreamSuggestions.id, sRollId!)),
    ).toHaveLength(0)
    expect(await readWatermark(rB.id)).toMatchObject({ version: 1, dreamCheckedVersion: 0 })

    // 2. cleanupExpired 清理过期摘要 A -> 删除 [A, B] 并回退 B 水位
    const expA = await writeSignalEpisode(svc, 20, { sessionId: 'exp-a' })
    const expB = await writeSignalEpisode(svc, 21, { sessionId: 'exp-b' })
    await setChecked([expA.id, expB.id], 1)
    const sExpId = await insertDreamProposal(
      database.db,
      makeDistillProposal([expA.id, expB.id], { proposedTitle: '过期联带测试' }),
      new Map([
        [expA.id, { id: expA.id, version: 1 }],
        [expB.id, { id: expB.id, version: 1 }],
      ]),
    )
    await database.db
      .update(entries)
      .set({ validTo: sql`now() - interval '1 hour'` })
      .where(eq(entries.id, expA.id))
    await cleanupExpired(database.db)
    expect(
      await database.db.select().from(dreamSuggestions).where(eq(dreamSuggestions.id, sExpId!)),
    ).toHaveLength(0)
    expect(await readWatermark(expB.id)).toMatchObject({ version: 1, dreamCheckedVersion: 0 })

    // 3. cleanupExpired 清理超期回收站词条与历史孤立建议 -> 删除建议并回退存活摘要水位
    const trashA = await writeSignalEpisode(svc, 30, { sessionId: 'trash-a' })
    const trashB = await writeSignalEpisode(svc, 31, { sessionId: 'trash-b' })
    const orphanB = await writeSignalEpisode(svc, 32, { sessionId: 'orphan-b' })
    await setChecked([trashA.id, trashB.id, orphanB.id], 1)
    const sTrashId = await insertDreamProposal(
      database.db,
      makeDistillProposal([trashA.id, trashB.id], { proposedTitle: '回收站联带测试' }),
      new Map([
        [trashA.id, { id: trashA.id, version: 1 }],
        [trashB.id, { id: trashB.id, version: 1 }],
      ]),
    )
    const [sOrphan] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'distill_episode',
        entryIds: ['22222222-2222-4222-8222-222222222222', orphanB.id],
        entryVersions: [1, 1],
        proposedTitle: '孤立多源建议',
        proposedContent: '孤立正文',
        reason: '孤立测试',
        fingerprint: 'fp-orphan-rewind-test',
        status: 'pending',
      })
      .returning({ id: dreamSuggestions.id })
    await database.db
      .update(entries)
      .set({ deletedAt: sql`now() - interval '35 days'` })
      .where(eq(entries.id, trashA.id))
    await cleanupExpired(database.db)
    expect(
      await database.db
        .select()
        .from(dreamSuggestions)
        .where(inArray(dreamSuggestions.id, [sTrashId!, sOrphan!.id])),
    ).toHaveLength(0)
    expect(await readWatermark(trashB.id)).toMatchObject({ version: 1, dreamCheckedVersion: 0 })
    expect(await readWatermark(orphanB.id)).toMatchObject({ version: 1, dreamCheckedVersion: 0 })

    // 4. permanentDeleteEntry 与 service.remove({ permanent: true }) -> 物理删除多源建议并回退存活摘要水位
    const delA1 = await writeSignalEpisode(svc, 40, { sessionId: 'del-a1' })
    const delB1 = await writeSignalEpisode(svc, 41, { sessionId: 'del-b1' })
    const delA2 = await writeSignalEpisode(svc, 42, { sessionId: 'del-a2' })
    const delB2 = await writeSignalEpisode(svc, 43, { sessionId: 'del-b2' })
    await setChecked([delA1.id, delB1.id, delA2.id, delB2.id], 1)
    const sDel1 = await insertDreamProposal(
      database.db,
      makeDistillProposal([delA1.id, delB1.id], { proposedTitle: '彻底删除路径一' }),
      new Map([
        [delA1.id, { id: delA1.id, version: 1 }],
        [delB1.id, { id: delB1.id, version: 1 }],
      ]),
    )
    const sDel2 = await insertDreamProposal(
      database.db,
      makeDistillProposal([delA2.id, delB2.id], { proposedTitle: '彻底删除路径二' }),
      new Map([
        [delA2.id, { id: delA2.id, version: 1 }],
        [delB2.id, { id: delB2.id, version: 1 }],
      ]),
    )

    await permanentDeleteEntry(database.db, delA1.shortId)
    await svc.remove(consoleScope, delA2.shortId, { permanent: true })

    expect(
      await database.db
        .select()
        .from(dreamSuggestions)
        .where(inArray(dreamSuggestions.id, [sDel1!, sDel2!])),
    ).toHaveLength(0)
    expect(await readWatermark(delB1.id)).toMatchObject({ version: 1, dreamCheckedVersion: 0 })
    expect(await readWatermark(delB2.id)).toMatchObject({ version: 1, dreamCheckedVersion: 0 })
  })

  it('commitDreamBatchProposalsAndWatermarks 在并发删除、目标漂移与同版本水位回退下原子保护不误推进水位', async () => {
    const svc = makeService()
    const ep1 = await writeSignalEpisode(svc, 50)
    const ep2 = await writeSignalEpisode(svc, 51)
    const ep3 = await writeSignalEpisode(svc, 52)
    const doc = await svc.create(
      consoleScope,
      entryInput({
        title: '现有部署规范',
        content: '使用 docker compose 部署。',
        realms: ['work'],
      }),
    )

    // 场景 A：多源提议中的 ep1 在提交前被软删 -> 放弃写入提议，且存活的 ep2 水位不得推进
    await svc.remove(consoleScope, ep1.shortId, { permanent: false })
    const resA = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [
        { id: ep1.id, shortId: ep1.shortId, kind: 'episode', version: 1, dreamCheckedVersion: 0 },
        { id: ep2.id, shortId: ep2.shortId, kind: 'episode', version: 1, dreamCheckedVersion: 0 },
      ],
      proposals: [makeDistillProposal([ep1.id, ep2.id])],
      rowById: new Map([
        [ep1.id, { id: ep1.id, version: 1 }],
        [ep2.id, { id: ep2.id, version: 1 }],
      ]),
    })
    expect(resA.insertedIds).toHaveLength(0)
    expect(resA.advancedCount).toBe(0)
    expect(await readWatermark(ep2.id)).toMatchObject({ version: 1, dreamCheckedVersion: 0 })

    // 场景 B：由 ep3 触发的目标正式词条 update 因目标版本漂移被放弃 -> 阻止 ep3 推进水位
    await svc.update(consoleScope, doc.entry.shortId, { content: '改为使用 k8s 部署。' })
    const resB = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [
        { id: ep3.id, shortId: ep3.shortId, kind: 'episode', version: 1, dreamCheckedVersion: 0 },
      ],
      proposals: [
        {
          kind: 'update',
          entryIds: [doc.entry.id],
          keepId: null,
          proposedTitle: doc.entry.title,
          proposedSummary: null,
          proposedContent: '使用 docker compose 并补充健康检查。',
          proposedDisclosure: null,
          proposedChangeSummary: '吸收会话事实',
          archivedNotes: null,
          proposedTopics: null,
          proposedEnvs: null,
          proposedRealms: null,
          proposedProjects: null,
          proposedRuntimes: null,
          proposedLinks: null,
          proposedBootMode: null,
          actionDiscriminator: `from:${ep3.shortId}`,
          reason: '补充摘要新事实',
        },
      ],
      rowById: new Map([
        [doc.entry.id, { id: doc.entry.id, version: 1 }],
        [ep3.id, { id: ep3.id, version: 1 }],
      ]),
    })
    expect(resB.insertedIds).toHaveLength(0)
    expect(resB.advancedCount).toBe(0)
    expect(await readWatermark(ep3.id)).toMatchObject({ version: 1, dreamCheckedVersion: 0 })

    // 场景 C：拉取时观测到 version=2, dreamCheckedVersion=1，期间被并发回退为 0 -> 提交不得把水位写回 2
    await database.db
      .update(entries)
      .set({ version: 2, dreamCheckedVersion: 0 })
      .where(eq(entries.id, ep3.id))
    const resC = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [
        { id: ep3.id, shortId: ep3.shortId, kind: 'episode', version: 2, dreamCheckedVersion: 1 },
      ],
      proposals: [],
      rowById: new Map([[ep3.id, { id: ep3.id, version: 2 }]]),
    })
    expect(resC.advancedCount).toBe(0)
    expect(await readWatermark(ep3.id)).toMatchObject({ version: 2, dreamCheckedVersion: 0 })

    // 场景 D：双连接原子交错——批次提交 [epA, epB] 建议与水位推进后，排队中的 applySuggestion([epX, epA]) 必定观测到完整结果并回退 epB
    const epX = await writeSignalEpisode(svc, 60)
    const epA = await writeSignalEpisode(svc, 61)
    const epB = await writeSignalEpisode(svc, 62)
    await setChecked([epX.id], 1)
    const sXId = await insertDreamProposal(
      database.db,
      makeDistillProposal([epX.id, epA.id], { proposedTitle: '先行采纳提炼' }),
      new Map([
        [epX.id, { id: epX.id, version: 1 }],
        [epA.id, { id: epA.id, version: 1 }],
      ]),
    )
    const barrier = await holdEntryLock(barrierConn.db, epA.id)

    const commitPromise = commitDreamBatchProposalsAndWatermarks(connA.db, {
      watermarkRows: [
        { id: epA.id, shortId: epA.shortId, kind: 'episode', version: 1, dreamCheckedVersion: 0 },
        { id: epB.id, shortId: epB.shortId, kind: 'episode', version: 1, dreamCheckedVersion: 0 },
      ],
      proposals: [makeDistillProposal([epA.id, epB.id], { proposedTitle: '并发批次提炼' })],
      rowById: new Map([
        [epA.id, { id: epA.id, version: 1 }],
        [epB.id, { id: epB.id, version: 1 }],
      ]),
    })
    const applySvcB = makeService(connB.db)
    const applyPromise = applySvcB.applySuggestion(sXId!)

    await waitForBlockedWaiters(observerConn.db, barrier.holderPid, 2)
    await barrier.release()

    const [commitRes, applyRes] = await Promise.all([commitPromise, applyPromise])
    expect(applyRes.outcome).toBe('applied')
    // 无论两者谁先拿到锁，最终都不得出现「重叠建议消失但 epB 水位卡在 1」的漏检状态
    const remainingPending = await database.db
      .select({ id: dreamSuggestions.id })
      .from(dreamSuggestions)
      .where(
        and(
          eq(dreamSuggestions.status, 'pending'),
          sql`${epA.id}::uuid = any(${dreamSuggestions.entryIds})`,
        ),
      )
    expect(remainingPending).toHaveLength(0)
    expect(commitRes.insertedIds.length <= 1).toBe(true)
    expect(await readWatermark(epB.id)).toMatchObject({ version: 1, dreamCheckedVersion: 0 })
  })

  it('merge_duplicates 预锁反链源并支持并发新增反链触发漂移重试，避免反链重定向倒置锁序死锁', async () => {
    const svc = makeService()
    const svcA = makeService(connA.db)

    // 创建 3 条词条并按 UUID 排序，令反链源 ref 的 UUID 严格小于 keep 与 drop
    const created = [
      (await svc.create(consoleScope, entryInput({ title: '词条甲', content: '初始内容甲。' })))
        .entry,
      (await svc.create(consoleScope, entryInput({ title: '词条乙', content: '初始内容乙。' })))
        .entry,
      (await svc.create(consoleScope, entryInput({ title: '词条丙', content: '初始内容丙。' })))
        .entry,
    ].sort((a, b) => a.id.localeCompare(b.id))
    const [refEntry, keepEntry, dropEntry] = created as [
      (typeof created)[number],
      (typeof created)[number],
      (typeof created)[number],
    ]

    const mergeSugId = await insertDreamProposal(
      database.db,
      {
        kind: 'merge_duplicates',
        entryIds: [keepEntry.id, dropEntry.id],
        keepId: keepEntry.id,
        proposedTitle: keepEntry.title,
        proposedSummary: null,
        proposedContent: '合并后的统一内容。',
        proposedDisclosure: null,
        proposedChangeSummary: '合并重复词条',
        archivedNotes: null,
        proposedTopics: null,
        proposedEnvs: null,
        proposedRealms: null,
        proposedProjects: null,
        proposedRuntimes: null,
        proposedLinks: null,
        proposedBootMode: null,
        reason: '两条词条重复',
      },
      new Map([
        [keepEntry.id, { id: keepEntry.id, version: 1 }],
        [dropEntry.id, { id: dropEntry.id, version: 1 }],
      ]),
    )

    // 先锁住 keepEntry，使 merge_duplicates 预读反链时 refEntry 尚未指向 dropEntry；锁等待期间并发写入指向 dropEntry 的反链
    const barrier = await holdEntryLock(barrierConn.db, keepEntry.id)
    const mergePromise = svcA.applySuggestion(mergeSugId!)
    await waitForBlockedWaiters(observerConn.db, barrier.holderPid, 1)

    const svcB = makeService(connB.db)
    await svcB.update(consoleScope, refEntry.shortId, {
      content: `请先阅读 [[${dropEntry.shortId}]] 再操作。`,
    })

    await barrier.release()
    const mergeRes = await mergePromise
    expect(mergeRes.outcome).toBe('applied')
    expect(mergeRes.redirectedBacklinkCount).toBe(1)

    // 校验 refEntry 正文与 entry_links 均已安全重定向到 keepEntry
    const [refAfter] = await database.db
      .select({ content: entries.content })
      .from(entries)
      .where(eq(entries.id, refEntry.id))
      .limit(1)
    expect(refAfter?.content).toContain(`[[${keepEntry.shortId}]]`)
    expect(refAfter?.content).not.toContain(`[[${dropEntry.shortId}]]`)
    const linksAfter = await database.db
      .select({ targetShortId: entryLinks.targetShortId })
      .from(entryLinks)
      .where(eq(entryLinks.sourceEntryId, refEntry.id))
    expect(linksAfter.map((l) => l.targetShortId)).toEqual([keepEntry.shortId])
  })
})
