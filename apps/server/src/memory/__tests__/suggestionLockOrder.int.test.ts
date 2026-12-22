import { and, eq, inArray, sql } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { connect, type Database, type Db, type Tx } from '../../db/client'
import { dreamSuggestions, entries, entryEvents, entryLinks, settings } from '../../db/schema'
import {
  commitDreamBatchProposalsAndWatermarks,
  DreamRunProposalTracker,
  filterHabitCrossProposals,
  normalizeEpisodeCrossProposals,
  toPromptItem,
} from '../../extraction/dreamBatch'
import {
  evaluateDreamResponse,
  type DreamPromptItem,
  type ParsedDreamProposal,
} from '../../extraction/dreamPrompt'
import { DIRECTIVE_CONFLICT_PRIORITY } from '../../extraction/directiveConflict'
import { recordRecallAttribution } from '../../extraction/recallAttribution'
import {
  insertDreamProposal,
  loadExistingCrossSuggestions,
  prelockProposalSuggestionsInTx,
  reorganizePendingSuggestions,
  suggestionFingerprint,
} from '../../extraction/reorganizeSuggestions'
import {
  classifySameSourceUpdate,
  habitClusterDiscriminator,
} from '../../extraction/suggestionDedup'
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
import { applyHygieneSweep } from '../hygieneSweep'
import { permanentDeleteEntry } from '../permanentDelete'
import { EntryService } from '../service'
import {
  EPISODE_MANUAL_CHECKED_SETTING_KEY,
  getLockSetDriftRetryCountForTest,
  loadManualCheckedEpisodeVersions,
  resetLockSetDriftRetryCountForTest,
  uuidArraySql,
} from '../suggestionLocking'

const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

async function getBackendPid(db: Db): Promise<number> {
  const [row] = await db.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)
  return row!.pid
}

async function holdEntryLock(
  barrierDb: Db,
  entryId: string,
): Promise<{
  holderPid: number
  release: (beforeCommit?: (tx: Tx) => Promise<void>) => Promise<void>
}> {
  let releaseFn!: (beforeCommit?: (tx: Tx) => Promise<void>) => void
  let released = false
  const releasePromise = new Promise<((tx: Tx) => Promise<void>) | undefined>((resolve) => {
    releaseFn = resolve
  })
  let readySettled = false
  let readyFn!: (pid: number) => void
  let rejectReady!: (err: unknown) => void
  const readyPromise = new Promise<number>((resolve, reject) => {
    readyFn = resolve
    rejectReady = reject
  })
  const txPromise = barrierDb
    .transaction(async (tx) => {
      const [pidRow] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)
      await tx.select({ id: entries.id }).from(entries).where(eq(entries.id, entryId)).for('update')
      readySettled = true
      readyFn(pidRow!.pid)
      const beforeCommit = await releasePromise
      if (beforeCommit) await beforeCommit(tx)
    })
    .catch((err) => {
      if (!readySettled) {
        readySettled = true
        rejectReady(err)
        return
      }
      throw err
    })
  const holderPid = await readyPromise
  return {
    holderPid,
    release: async (beforeCommit?: (tx: Tx) => Promise<void>) => {
      if (released) return
      released = true
      releaseFn(beforeCommit)
      await txPromise
    },
  }
}

async function waitForBlockedPids(
  observerDb: Db,
  holderPid: number,
  expectedPids: readonly number[],
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    // 沿 pg_blocking_pids 传递链查询阻塞中的连接，并精确核实目标业务连接 PID 全部进入锁等待
    const rows = await observerDb.execute<{ pid: number }>(sql`
      with recursive chain(pid) as (
        select a.pid
        from pg_stat_activity a
        where ${holderPid} = any(pg_blocking_pids(a.pid))
        union
        select a.pid
        from pg_stat_activity a
        join chain c on c.pid = any(pg_blocking_pids(a.pid))
      )
      select distinct pid from chain
    `)
    const blocked = new Set([...rows].map((r) => r.pid))
    if (expectedPids.every((pid) => blocked.has(pid))) return
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  throw new Error(
    `Timed out waiting for PIDs [${expectedPids.join(', ')}] blocked behind PID ${holderPid}`,
  )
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
  let pidA: number
  let pidB: number

  beforeAll(async () => {
    database = await openTestDatabase()
    connA = connect(testDatabaseUrl!, { max: 1 })
    connB = connect(testDatabaseUrl!, { max: 1 })
    barrierConn = connect(testDatabaseUrl!, { max: 1 })
    observerConn = connect(testDatabaseUrl!, { max: 1 })
    pidA = await getBackendPid(connA.db)
    pidB = await getBackendPid(connB.db)
  })

  beforeEach(async () => {
    await resetDatabase(database)
    resetLockSetDriftRetryCountForTest()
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
    const sessionId = overrides.sessionId ?? `sess-${idx}`
    const view = await svc.writeEpisode({
      title: `会话摘要 ${idx}`,
      content: `第 ${idx} 次调试记录：统一执行 pnpm test。`,
      deviceKey: overrides.deviceKey ?? 'dev-mac',
      projectSlug: overrides.projectSlug ?? 'kioku',
      sessionId,
      envs: ['mac'],
      realms: ['work'],
      projects: ['kioku'],
      facts: [`事实 ${idx}`],
      directives: ['始终运行 pnpm test'],
      ttlDays: 14,
    })
    return { ...view, sessionId }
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

      // 屏障连接先锁住双方共同待锁的最小 UUID 词条，核实两条业务连接精确 PID 齐步阻塞在 entries.id ASC 加锁点
      const firstCommonId = variant === 'rolling_high_uuid' ? mid.id : low.id
      const barrier = await holdEntryLock(barrierConn.db, firstCommonId)
      let applyPromise!: ReturnType<EntryService['applySuggestion']>
      let rollingPromise!: ReturnType<typeof commitRollingEpisodeUpdate>
      try {
        applyPromise = svcA.applySuggestion(s1Id!)
        rollingPromise = commitRollingEpisodeUpdate(connB.db, {
          anchorId: rollingTarget.id,
          expectedVersion: 1,
          deviceKey: 'dev-mac',
          projectSlug: 'kioku',
          sessionId: rollingTarget.sessionId,
          realms: ['work'],
          envs: ['mac'],
          title: `滚动更新后的摘要 ${variant}`,
          content: '补充新轮次内容后的摘要正文。',
          facts: ['新增事实'],
          directives: ['始终运行 pnpm test'],
          turnHashes: ['h-new-1'],
          consumeTurnBufferIds: [],
        })

        await waitForBlockedPids(observerConn.db, barrier.holderPid, [pidA, pidB])
      } finally {
        await barrier.release()
      }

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

  it('预读后并发新增重叠建议真实触发 LockSetDriftError 整事务重试，严守全局锁序并回退新关联存活摘要水位', async () => {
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
    let applyPromise!: ReturnType<EntryService['applySuggestion']>
    let sNewId!: string | null
    try {
      applyPromise = svcA.applySuggestion(s1Id!)
      await waitForBlockedPids(observerConn.db, barrier.holderPid, [pidA])

      sNewId = await insertDreamProposal(
        connB.db,
        makeDistillProposal([ep2.id, ep3.id], { proposedTitle: '并发晚到的重叠建议' }),
        rowById,
      )
      expect(sNewId).toBeTruthy()
    } finally {
      await barrier.release()
    }

    const applyRes = await applyPromise
    expect(applyRes.outcome).toBe('applied')
    expect(getLockSetDriftRetryCountForTest()).toBeGreaterThanOrEqual(1)

    // 重试后的事务已将 ep3 纳入 entries.id ASC 预锁，物理删除新建议并回退 ep3 水位至 0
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

  it('commitDreamBatchProposalsAndWatermarks 在并发删除、目标漂移、同版本回退及双顺序交错下原子保护水位', async () => {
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
          actionDiscriminator: `from:${ep3.shortId}:v${1}`,
          sourceRefs: [{ id: ep3.id, version: 1 }],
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

    // 场景四之一（先 commit 后 apply）：锁住最小 UUID epX 让 apply 阻塞，期间 commit 先完成 [epA, epB] 建议与水位推进，释放后 apply 触发漂移重试并回退 epB
    const d1Eps = [
      await writeSignalEpisode(svc, 60),
      await writeSignalEpisode(svc, 61),
      await writeSignalEpisode(svc, 62),
    ].sort((a, b) => a.id.localeCompare(b.id))
    const [epX, epA, epB] = d1Eps as [
      (typeof d1Eps)[number],
      (typeof d1Eps)[number],
      (typeof d1Eps)[number],
    ]
    await setChecked([epX.id], 1)
    const sXId = await insertDreamProposal(
      database.db,
      makeDistillProposal([epX.id, epA.id], { proposedTitle: '先行采纳提炼-先提交' }),
      new Map([
        [epX.id, { id: epX.id, version: 1 }],
        [epA.id, { id: epA.id, version: 1 }],
      ]),
    )
    resetLockSetDriftRetryCountForTest()
    const barrierD1 = await holdEntryLock(barrierConn.db, epX.id)
    let applyPromiseD1!: ReturnType<EntryService['applySuggestion']>
    let commitResD1!: Awaited<ReturnType<typeof commitDreamBatchProposalsAndWatermarks>>
    try {
      applyPromiseD1 = makeService(connB.db).applySuggestion(sXId!)
      await waitForBlockedPids(observerConn.db, barrierD1.holderPid, [pidB])

      commitResD1 = await commitDreamBatchProposalsAndWatermarks(connA.db, {
        watermarkRows: [
          { id: epA.id, shortId: epA.shortId, kind: 'episode', version: 1, dreamCheckedVersion: 0 },
          { id: epB.id, shortId: epB.shortId, kind: 'episode', version: 1, dreamCheckedVersion: 0 },
        ],
        proposals: [makeDistillProposal([epA.id, epB.id], { proposedTitle: '先落库批次提炼' })],
        rowById: new Map([
          [epA.id, { id: epA.id, version: 1 }],
          [epB.id, { id: epB.id, version: 1 }],
        ]),
      })
      expect(commitResD1.insertedIds).toHaveLength(1)
      expect(commitResD1.advancedCount).toBe(2)
      expect(await readWatermark(epB.id)).toMatchObject({ version: 1, dreamCheckedVersion: 1 })
    } finally {
      await barrierD1.release()
    }
    const applyResD1 = await applyPromiseD1
    expect(applyResD1.outcome).toBe('applied')
    expect(getLockSetDriftRetryCountForTest()).toBeGreaterThanOrEqual(1)
    expect(
      await database.db
        .select({ id: dreamSuggestions.id })
        .from(dreamSuggestions)
        .where(
          and(
            eq(dreamSuggestions.status, 'pending'),
            sql`${epA.id}::uuid = any(${dreamSuggestions.entryIds})`,
          ),
        ),
    ).toHaveLength(0)
    expect(await readWatermark(epB.id)).toMatchObject({ version: 1, dreamCheckedVersion: 0 })

    // 场景四之二（先 apply 后 commit）：锁住最小 UUID epB2 让 commit 阻塞，期间 apply 先软删 epA2，释放后 commit 放弃写入并阻止 epB2 推进
    const d2Eps = [
      await writeSignalEpisode(svc, 63),
      await writeSignalEpisode(svc, 64),
      await writeSignalEpisode(svc, 65),
    ].sort((a, b) => a.id.localeCompare(b.id))
    const [epB2, epX2, epA2] = d2Eps as [
      (typeof d2Eps)[number],
      (typeof d2Eps)[number],
      (typeof d2Eps)[number],
    ]
    await setChecked([epX2.id], 1)
    const sX2Id = await insertDreamProposal(
      database.db,
      makeDistillProposal([epX2.id, epA2.id], { proposedTitle: '先行采纳提炼-先应用' }),
      new Map([
        [epX2.id, { id: epX2.id, version: 1 }],
        [epA2.id, { id: epA2.id, version: 1 }],
      ]),
    )
    const barrierD2 = await holdEntryLock(barrierConn.db, epB2.id)
    let commitPromiseD2!: ReturnType<typeof commitDreamBatchProposalsAndWatermarks>
    try {
      commitPromiseD2 = commitDreamBatchProposalsAndWatermarks(connA.db, {
        watermarkRows: [
          {
            id: epA2.id,
            shortId: epA2.shortId,
            kind: 'episode',
            version: 1,
            dreamCheckedVersion: 0,
          },
          {
            id: epB2.id,
            shortId: epB2.shortId,
            kind: 'episode',
            version: 1,
            dreamCheckedVersion: 0,
          },
        ],
        proposals: [makeDistillProposal([epA2.id, epB2.id], { proposedTitle: '后落库批次提炼' })],
        rowById: new Map([
          [epA2.id, { id: epA2.id, version: 1 }],
          [epB2.id, { id: epB2.id, version: 1 }],
        ]),
      })
      await waitForBlockedPids(observerConn.db, barrierD2.holderPid, [pidA])

      const applyResD2 = await makeService(connB.db).applySuggestion(sX2Id!)
      expect(applyResD2.outcome).toBe('applied')
    } finally {
      await barrierD2.release()
    }
    const commitResD2 = await commitPromiseD2
    expect(commitResD2.insertedIds).toHaveLength(0)
    expect(commitResD2.advancedCount).toBe(0)
    expect(await readWatermark(epB2.id)).toMatchObject({ version: 1, dreamCheckedVersion: 0 })
  })

  it('merge_duplicates 预锁反链源并真实触发漂移重试，避免反链重定向倒置锁序死锁', async () => {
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
    let mergePromise!: ReturnType<EntryService['applySuggestion']>
    try {
      mergePromise = svcA.applySuggestion(mergeSugId!)
      await waitForBlockedPids(observerConn.db, barrier.holderPid, [pidA])

      await makeService(connB.db).update(consoleScope, refEntry.shortId, {
        content: `请先阅读 [[${dropEntry.shortId}]] 再操作。`,
      })
    } finally {
      await barrier.release()
    }

    const mergeRes = await mergePromise
    expect(mergeRes.outcome).toBe('applied')
    expect(mergeRes.redirectedBacklinkCount).toBe(1)
    expect(getLockSetDriftRetryCountForTest()).toBeGreaterThanOrEqual(1)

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

  it('双连接同步屏障：过期词条上批量应用与重新整理严守 entries -> dream_suggestions ASC 锁序无死锁', async () => {
    const masterKey = testMasterKey()
    const svc = new EntryService(database.db, masterKey, null)
    const target = (
      await svc.create(consoleScope, entryInput({ title: '到期规则', content: '旧规则正文。' }))
    ).entry
    const peer = (
      await svc.create(consoleScope, entryInput({ title: '关联规范', content: '补充说明。' }))
    ).entry

    await saveTestModelEndpoint(database.db, masterKey, 'chat_llm', {
      baseUrl: 'https://api.example.com/v1',
      model: 'fake-chat',
      apiKey: 'sk-test',
      enabled: true,
    })

    // 令 link_entries 的 UUID 严格小于 adjust_boot_mode 的 UUID，且词条在建议生成后自然过期
    const linkSugId = '10000000-0000-4000-8000-000000000001'
    const bootSugId = '20000000-0000-4000-8000-000000000002'
    await database.db.insert(dreamSuggestions).values([
      {
        id: linkSugId,
        kind: 'link_entries',
        entryIds: [target.id],
        entryVersions: [1],
        proposedLinks: [{ targetShortId: peer.shortId, relation: 'related', reason: '关联' }],
        reason: '补全双链',
        fingerprint: 'fp-batch-reorg-link',
        status: 'pending',
      },
      {
        id: bootSugId,
        kind: 'adjust_boot_mode',
        entryIds: [target.id],
        entryVersions: [1],
        proposedBootMode: 'index',
        reason: '调整启动方式',
        fingerprint: 'fp-batch-reorg-boot',
        status: 'pending',
      },
    ])
    await database.db
      .update(entries)
      .set({ validTo: sql`now() - interval '1 hour'` })
      .where(eq(entries.id, target.id))

    const fakeJobs = {
      enqueueDream: async () => ({ status: 'queued' as const, jobId: 'job-reorg', position: 1 }),
    } as unknown as Jobs

    // 两条事务均必须先在过期词条 target.id 上排队，再按 dream_suggestions.id ASC 锁齐两条建议
    const barrier = await holdEntryLock(barrierConn.db, target.id)
    let batchPromise!: ReturnType<EntryService['applySuggestionsBatch']>
    let reorgPromise!: ReturnType<typeof reorganizePendingSuggestions>
    try {
      batchPromise = makeService(connA.db).applySuggestionsBatch({
        items: [{ id: bootSugId }, { id: linkSugId }],
      })
      reorgPromise = reorganizePendingSuggestions(
        { db: connB.db, jobs: fakeJobs },
        { suggestionIds: [linkSugId, bootSugId] },
      )
      await waitForBlockedPids(observerConn.db, barrier.holderPid, [pidA, pidB])
    } finally {
      await barrier.release()
    }

    const [batchRes, reorgRes] = await Promise.all([batchPromise, reorgPromise])
    expect(batchRes.results).toHaveLength(2)
    // 严禁出现死锁或事务中止；必为「重跑先删两条 -> 批量报 404」或「批量先应用两条 -> 重跑删 0 条」之一
    expect(batchRes.results.some((r) => r.code === 'batch_transaction_aborted')).toBe(false)
    const reorgWon =
      reorgRes.deletedCount === 2 && batchRes.appliedCount + batchRes.rebasedCount === 0
    const batchWon =
      batchRes.appliedCount + batchRes.rebasedCount === 2 && reorgRes.deletedCount === 0
    expect(reorgWon || batchWon).toBe(true)
  })

  it('双连接同步屏障：结构清理、召回归因与批次提交统一按 entries.id ASC 加锁，shortId 倒序无死锁', async () => {
    const svc = makeService()
    const created = [
      (
        await svc.create(
          consoleScope,
          entryInput({ title: '重复标题甲', content: '# 重复标题甲\n\n正文甲。' }),
        )
      ).entry,
      (
        await svc.create(
          consoleScope,
          entryInput({ title: '重复标题乙', content: '# 重复标题乙\n\n正文乙。' }),
        )
      ).entry,
    ].sort((a, b) => a.id.localeCompare(b.id))
    const [lowUuid, highUuid] = created as [(typeof created)[number], (typeof created)[number]]

    // 刻意令 lowUuid.shortId > highUuid.shortId，构造与 shortId 排序相反的 UUID 序
    await database.db.update(entries).set({ shortId: 'm-zzz234' }).where(eq(entries.id, lowUuid.id))
    await database.db
      .update(entries)
      .set({ shortId: 'm-aaa234' })
      .where(eq(entries.id, highUuid.id))

    const barrier = await holdEntryLock(barrierConn.db, lowUuid.id)
    let commitPromise!: ReturnType<typeof commitDreamBatchProposalsAndWatermarks>
    let sweepPromise!: ReturnType<typeof applyHygieneSweep>
    try {
      commitPromise = commitDreamBatchProposalsAndWatermarks(connA.db, {
        watermarkRows: [
          {
            id: lowUuid.id,
            shortId: 'm-zzz234',
            kind: 'entry',
            version: 1,
            dreamCheckedVersion: 0,
          },
          {
            id: highUuid.id,
            shortId: 'm-aaa234',
            kind: 'entry',
            version: 1,
            dreamCheckedVersion: 0,
          },
        ],
        proposals: [],
        rowById: new Map([
          [lowUuid.id, { id: lowUuid.id, version: 1 }],
          [highUuid.id, { id: highUuid.id, version: 1 }],
        ]),
      })
      sweepPromise = applyHygieneSweep(connB.db, null)
      await waitForBlockedPids(observerConn.db, barrier.holderPid, [pidA, pidB])
    } finally {
      await barrier.release()
    }

    const [commitRes, sweepRes] = await Promise.all([commitPromise, sweepPromise])
    expect(sweepRes.appliedShortIds).toEqual(['m-aaa234', 'm-zzz234'])
    expect(sweepRes.skipped).toBe(0)
    const wmLow = await readWatermark(lowUuid.id)
    const wmHigh = await readWatermark(highUuid.id)
    expect(wmLow?.version).toBe(2)
    expect(wmHigh?.version).toBe(2)
    // 必为「先提交水位再清理顺延 -> 水位均为 2」或「先清理升版再提交跳过 -> 水位均为 0」之一
    const commitFirst =
      commitRes.advancedCount === 2 &&
      wmLow?.dreamCheckedVersion === 2 &&
      wmHigh?.dreamCheckedVersion === 2
    const sweepFirst =
      commitRes.advancedCount === 0 &&
      wmLow?.dreamCheckedVersion === 0 &&
      wmHigh?.dreamCheckedVersion === 0
    expect(commitFirst || sweepFirst).toBe(true)

    // 校验 recordRecallAttribution 与批次提交在倒序 shortId 上并发交错无死锁，并核实落库归因计数
    await setChecked([lowUuid.id, highUuid.id], 0)
    const attrBarrier = await holdEntryLock(barrierConn.db, lowUuid.id)
    let attrPromise!: ReturnType<typeof recordRecallAttribution>
    let commitAttrPromise!: ReturnType<typeof commitDreamBatchProposalsAndWatermarks>
    try {
      attrPromise = recordRecallAttribution(connA.db, ['m-zzz234', 'm-aaa234'], ['m-aaa234'])
      commitAttrPromise = commitDreamBatchProposalsAndWatermarks(connB.db, {
        watermarkRows: [
          {
            id: lowUuid.id,
            shortId: 'm-zzz234',
            kind: 'entry',
            version: 2,
            dreamCheckedVersion: 0,
          },
          {
            id: highUuid.id,
            shortId: 'm-aaa234',
            kind: 'entry',
            version: 2,
            dreamCheckedVersion: 0,
          },
        ],
        proposals: [],
        rowById: new Map([
          [lowUuid.id, { id: lowUuid.id, version: 2 }],
          [highUuid.id, { id: highUuid.id, version: 2 }],
        ]),
      })
      await waitForBlockedPids(observerConn.db, attrBarrier.holderPid, [pidA, pidB])
    } finally {
      await attrBarrier.release()
    }
    const [attrRes, commitAttrRes] = await Promise.all([attrPromise, commitAttrPromise])
    expect(attrRes).toEqual({ injected: 2, used: 1 })
    expect(commitAttrRes.advancedCount).toBe(2)
    const persistedCounts = await database.db
      .select({
        shortId: entries.shortId,
        injected: entries.recallInjectedCount,
        used: entries.recallUsedCount,
      })
      .from(entries)
      .where(inArray(entries.id, [lowUuid.id, highUuid.id]))
    const countMap = new Map(persistedCounts.map((r) => [r.shortId, r]))
    expect(countMap.get('m-zzz234')).toMatchObject({ injected: 1, used: 0 })
    expect(countMap.get('m-aaa234')).toMatchObject({ injected: 1, used: 1 })
  })

  it('源摘要漂移拦截旧版 update、新版带版本区分符平滑替代旧建议，省略来源与 habit 簇漂移均严防误推水位', async () => {
    const svc = makeService()
    const targetDoc = (
      await svc.create(
        consoleScope,
        entryInput({ title: '构建规范', content: '当前使用 pnpm build 构建。', realms: ['work'] }),
      )
    ).entry
    const ep = await writeSignalEpisode(svc, 70, { sessionId: 'src-drift-ep' })

    const loadRow = async (id: string) =>
      (await database.db.select().from(entries).where(eq(entries.id, id)).limit(1))[0]!

    // 1. 摘要首版解析出带 sourceRefs 与带版本区分符的 update；提交前摘要滚动升级到第 2 版 -> 放弃写入旧版建议
    const epRowV1 = await loadRow(ep.id)
    const targetRowV1 = await loadRow(targetDoc.id)
    const catalogV1 = new Map<string, DreamPromptItem>([
      [epRowV1.shortId, toPromptItem(epRowV1)],
      [targetRowV1.shortId, toPromptItem(targetRowV1)],
    ])
    const evalV1 = evaluateDreamResponse(
      JSON.stringify({
        suggestions: [
          {
            kind: 'update',
            target_short_ids: [targetRowV1.shortId],
            source_short_id: epRowV1.shortId,
            content: '旧版首轮推导的构建规范。',
            reason: '来自摘要首版',
          },
        ],
      }),
      catalogV1,
      { changedShortIds: new Set([epRowV1.shortId]) },
    )
    expect(evalV1.status).toBe('ok')
    if (evalV1.status !== 'ok') throw new Error('expected ok')
    expect(evalV1.proposals[0]?.actionDiscriminator).toBe(`from:${epRowV1.shortId}:v${1}`)
    expect(evalV1.proposals[0]?.sourceRefs).toEqual([{ id: epRowV1.id, version: 1 }])

    await commitRollingEpisodeUpdate(database.db, {
      anchorId: ep.id,
      expectedVersion: 1,
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: ep.sessionId,
      realms: ['work'],
      envs: ['mac'],
      title: '会话摘要第二版',
      content: '补充最新构建结论第二版。',
      facts: ['事实二'],
      directives: ['使用 pnpm build && pnpm test'],
      turnHashes: ['h-second'],
      consumeTurnBufferIds: [],
    })

    const droppedStale = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [epRowV1],
      proposals: evalV1.proposals,
      rowById: new Map([
        [epRowV1.id, { id: epRowV1.id, version: 1 }],
        [targetRowV1.id, { id: targetRowV1.id, version: 1 }],
      ]),
    })
    expect(droppedStale.insertedIds).toHaveLength(0)
    expect(droppedStale.advancedCount).toBe(0)

    // 2. 下一轮摘要第二版正常提交内容 B，再滚动到第三版提交内容 C 应淘汰旧待确认建议而不是被重复指纹吞掉
    const epRowV2 = await loadRow(ep.id)
    const catalogV2 = new Map<string, DreamPromptItem>([
      [epRowV2.shortId, toPromptItem(epRowV2)],
      [targetRowV1.shortId, toPromptItem(targetRowV1)],
    ])
    const evalV2 = evaluateDreamResponse(
      JSON.stringify({
        suggestions: [
          {
            kind: 'update',
            target_short_ids: [targetRowV1.shortId],
            source_short_id: epRowV2.shortId,
            content: '第二版推导的构建规范。',
            reason: '来自摘要第二版',
          },
        ],
      }),
      catalogV2,
      { changedShortIds: new Set([epRowV2.shortId]) },
    )
    if (evalV2.status !== 'ok') throw new Error('expected ok')
    const commitV2 = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [epRowV2],
      proposals: evalV2.proposals,
      rowById: new Map([
        [epRowV2.id, { id: epRowV2.id, version: 2 }],
        [targetRowV1.id, { id: targetRowV1.id, version: 1 }],
      ]),
    })
    expect(commitV2.insertedIds).toHaveLength(1)
    expect(commitV2.advancedCount).toBe(1)
    expect(await readWatermark(ep.id)).toMatchObject({ version: 2, dreamCheckedVersion: 2 })

    await commitRollingEpisodeUpdate(database.db, {
      anchorId: ep.id,
      expectedVersion: 2,
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: ep.sessionId,
      realms: ['work'],
      envs: ['mac'],
      title: '会话摘要第三版',
      content: '补充最新构建结论第三版。',
      facts: ['事实三'],
      directives: ['使用 pnpm check'],
      turnHashes: ['h-third'],
      consumeTurnBufferIds: [],
    })
    const epRowV3 = await loadRow(ep.id)
    const catalogV3 = new Map<string, DreamPromptItem>([
      [epRowV3.shortId, toPromptItem(epRowV3)],
      [targetRowV1.shortId, toPromptItem(targetRowV1)],
    ])
    const evalV3 = evaluateDreamResponse(
      JSON.stringify({
        suggestions: [
          {
            kind: 'update',
            target_short_ids: [targetRowV1.shortId],
            source_short_id: epRowV3.shortId,
            content: '最新第三版推导的构建规范。',
            reason: '来自摘要第三版',
          },
        ],
      }),
      catalogV3,
      { changedShortIds: new Set([epRowV3.shortId]) },
    )
    if (evalV3.status !== 'ok') throw new Error('expected ok')
    const commitV3 = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [epRowV3],
      proposals: evalV3.proposals,
      rowById: new Map([
        [epRowV3.id, { id: epRowV3.id, version: 3 }],
        [targetRowV1.id, { id: targetRowV1.id, version: 1 }],
      ]),
    })
    expect(commitV3.insertedIds).toHaveLength(1)
    expect(commitV3.advancedCount).toBe(1)
    const pendingForTarget = await database.db
      .select({ proposedContent: dreamSuggestions.proposedContent })
      .from(dreamSuggestions)
      .where(
        and(
          eq(dreamSuggestions.status, 'pending'),
          sql`${targetDoc.id}::uuid = any(${dreamSuggestions.entryIds})`,
        ),
      )
    expect(pendingForTarget).toEqual([{ proposedContent: '最新第三版推导的构建规范。' }])

    // 3. standard 省略 source_short_id 时目标漂移 -> 保守阻止批次内摘要推进水位
    const epOmit = await writeSignalEpisode(svc, 71, { sessionId: 'omit-src-ep' })
    const epOmitRow = await loadRow(epOmit.id)
    const catalogOmit = new Map<string, DreamPromptItem>([
      [epOmitRow.shortId, toPromptItem(epOmitRow)],
      [targetRowV1.shortId, toPromptItem(targetRowV1)],
    ])
    const evalOmit = evaluateDreamResponse(
      JSON.stringify({
        suggestions: [
          {
            kind: 'update',
            target_short_ids: [targetRowV1.shortId],
            content: '省略来源时的更新建议。',
            reason: '补充规范',
          },
        ],
      }),
      catalogOmit,
      { changedShortIds: new Set([epOmitRow.shortId]) },
    )
    if (evalOmit.status !== 'ok') throw new Error('expected ok')
    await svc.update(consoleScope, targetDoc.shortId, { content: '目标正式记忆已并发修改。' })
    const omitRes = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [epOmitRow],
      proposals: evalOmit.proposals,
      rowById: new Map([
        [epOmitRow.id, { id: epOmitRow.id, version: 1 }],
        [targetRowV1.id, { id: targetRowV1.id, version: 1 }],
      ]),
    })
    expect(omitRes.insertedIds).toHaveLength(0)
    expect(omitRes.advancedCount).toBe(0)
    expect(await readWatermark(epOmit.id)).toMatchObject({ version: 1, dreamCheckedVersion: 0 })

    // 4. habit 的 update 携带簇内全部摘要 sourceRefs：任一簇摘要并发删除后放弃写入过期建议
    const h1 = await writeSignalEpisode(svc, 72, { sessionId: 'habit-s1' })
    const h2 = await writeSignalEpisode(svc, 73, { sessionId: 'habit-s2' })
    const h1Row = await loadRow(h1.id)
    const h2Row = await loadRow(h2.id)
    const targetRowV2 = await loadRow(targetDoc.id)
    const habitProps = filterHabitCrossProposals(
      [
        {
          kind: 'update',
          entryIds: [targetRowV2.id],
          keepId: null,
          proposedTitle: targetRowV2.title,
          proposedSummary: null,
          proposedContent: '由跨会话习惯簇推导的更新内容。',
          proposedDisclosure: null,
          proposedChangeSummary: '习惯合并',
          archivedNotes: null,
          proposedTopics: null,
          proposedEnvs: null,
          proposedRealms: null,
          proposedProjects: null,
          proposedRuntimes: null,
          proposedLinks: null,
          proposedBootMode: null,
          reason: '跨会话重复偏好',
        },
      ],
      new Map([
        [targetRowV2.id, targetRowV2],
        [h1Row.id, h1Row],
        [h2Row.id, h2Row],
      ]),
      ['work'],
      'habit:test-cluster',
      2,
      [h1Row, h2Row],
    )
    expect(habitProps).toHaveLength(1)
    await svc.remove(consoleScope, h1.shortId, { permanent: true })
    const habitCommit = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [],
      proposals: habitProps,
      rowById: new Map([
        [targetRowV2.id, { id: targetRowV2.id, version: targetRowV2.version }],
        [h1Row.id, { id: h1Row.id, version: 1 }],
        [h2Row.id, { id: h2Row.id, version: 1 }],
      ]),
    })
    expect(habitCommit.insertedIds).toHaveLength(0)
  })

  it('单参数 uuid[] 消除 65535 参数上限、同批同目标补链合并且不互相覆盖、大写 UUID 统一归一化生效', async () => {
    // 1. 66,000 个 UUID 编译为单参数 uuid[] 绑定，绝不触发驱动 MAX_PARAMETERS_EXCEEDED
    const dialect = new PgDialect()
    const bigIds = Array.from(
      { length: 66_000 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    )
    const compiled = dialect.sqlToQuery(
      sql`select id from entries where ${entries.id} = any(${uuidArraySql(bigIds)})`,
    )
    expect(compiled.params).toHaveLength(1)
    expect(Array.isArray(compiled.params[0])).toBe(true)
    expect((compiled.params[0] as string[]).length).toBe(66_000)

    // 2. 同批向同一目标提交两条 link_entries：普通与 forceRegenerate 均合并全部链接且返回去重后的单条 ID
    const svc = makeService()
    const docA = (
      await svc.create(consoleScope, entryInput({ title: '文档 A', content: '正文 A' }))
    ).entry
    const docB = (
      await svc.create(consoleScope, entryInput({ title: '文档 B', content: '正文 B' }))
    ).entry
    const docC = (
      await svc.create(consoleScope, entryInput({ title: '文档 C', content: '正文 C' }))
    ).entry

    const makeLinkProp = (targetShortId: string, reason: string): ParsedDreamProposal => ({
      kind: 'link_entries',
      entryIds: [docA.id],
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
      proposedLinks: [{ targetShortId, relation: 'related', reason }],
      proposedBootMode: null,
      reason,
    })

    const normalLinkRes = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [],
      proposals: [makeLinkProp(docB.shortId, '关联 B'), makeLinkProp(docC.shortId, '关联 C')],
      rowById: new Map([[docA.id, { id: docA.id, version: 1 }]]),
      forceRegenerate: false,
    })
    expect(normalLinkRes.insertedIds).toHaveLength(1)
    expect(normalLinkRes.committedLinks).toEqual([
      { entryId: docA.id, targetShortIds: [docB.shortId, docC.shortId] },
    ])

    const forceLinkRes = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [],
      proposals: [
        makeLinkProp(docB.shortId, '强制重跑 B'),
        makeLinkProp(docC.shortId, '强制重跑 C'),
      ],
      rowById: new Map([[docA.id, { id: docA.id, version: 1 }]]),
      forceRegenerate: true,
    })
    expect(forceLinkRes.insertedIds).toHaveLength(1)
    const [linkRow] = await database.db
      .select({ proposedLinks: dreamSuggestions.proposedLinks })
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, forceLinkRes.insertedIds[0]!))
    expect(linkRow?.proposedLinks?.map((l) => l.targetShortId).sort()).toEqual(
      [docB.shortId, docC.shortId].sort(),
    )

    // 3. 大写 UUID 传入 applySuggestion、applySuggestionsBatch 与 reorganizePendingSuggestions 均正常生效
    const upperApplyRes = await svc.applySuggestion(forceLinkRes.insertedIds[0]!.toUpperCase())
    expect(upperApplyRes.outcome).toBe('applied')

    const bootSugId = await insertDreamProposal(
      database.db,
      {
        kind: 'adjust_boot_mode',
        entryIds: [docB.id],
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
        proposedBootMode: 'index',
        reason: '大写批量应用测试',
      },
      new Map([[docB.id, { id: docB.id, version: 1 }]]),
    )
    const upperBatchRes = await svc.applySuggestionsBatch({
      items: [{ id: bootSugId!.toUpperCase() }],
    })
    expect(upperBatchRes.appliedCount).toBe(1)

    const masterKey = testMasterKey()
    await saveTestModelEndpoint(database.db, masterKey, 'chat_llm', {
      baseUrl: 'https://api.example.com/v1',
      model: 'fake-chat',
      apiKey: 'sk-test',
      enabled: true,
    })
    const reorgSugId = await insertDreamProposal(
      database.db,
      {
        kind: 'adjust_boot_mode',
        entryIds: [docC.id],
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
        proposedBootMode: 'index',
        reason: '大写重跑测试',
      },
      new Map([[docC.id, { id: docC.id, version: 1 }]]),
    )
    const fakeJobs = {
      enqueueDream: async () => ({ status: 'queued' as const, jobId: 'job-upper', position: 1 }),
    } as unknown as Jobs
    const upperReorgRes = await reorganizePendingSuggestions(
      { db: database.db, jobs: fakeJobs },
      { suggestionIds: [reorgSugId!.toUpperCase()] },
    )
    expect(upperReorgRes.deletedCount).toBe(1)
  })

  it('省略来源同批漂移与跨版本推进、同来源单调淘汰与高优指令冲突保护、跨子任务补链追踪与参数上限收口', async () => {
    const svc = makeService()
    const loadRow = async (id: string) =>
      (await database.db.select().from(entries).where(eq(entries.id, id)).limit(1))[0]!

    // 1. 正式记忆与摘要同属变更批次且模型省略 source_short_id：摘要滚动升版后必须丢弃旧 update
    const docSameBatch = (
      await svc.create(
        consoleScope,
        entryInput({ title: '同批正式词条', content: '同批初始正文。', realms: ['work'] }),
      )
    ).entry
    const epSameBatch = await writeSignalEpisode(svc, 80, { sessionId: 'same-batch-ep' })
    const docSameRow = await loadRow(docSameBatch.id)
    const epSameRow1 = await loadRow(epSameBatch.id)
    await commitRollingEpisodeUpdate(database.db, {
      anchorId: epSameBatch.id,
      expectedVersion: 1,
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: epSameBatch.sessionId,
      realms: ['work'],
      envs: ['mac'],
      title: '同批摘要第二版',
      content: '新轮次内容。',
      facts: ['新事实'],
      directives: [],
      turnHashes: ['sb-2'],
      consumeTurnBufferIds: [],
    })
    const omittedUpdateProp: ParsedDreamProposal = {
      kind: 'update',
      entryIds: [docSameRow.id],
      keepId: null,
      proposedTitle: docSameRow.title,
      proposedSummary: null,
      proposedContent: '旧摘要推导的同批修改。',
      proposedDisclosure: null,
      proposedChangeSummary: '同批修订',
      archivedNotes: null,
      proposedTopics: null,
      proposedEnvs: null,
      proposedRealms: null,
      proposedProjects: null,
      proposedRuntimes: null,
      proposedLinks: null,
      proposedBootMode: null,
      reason: '省略来源测试',
    }
    const droppedSameBatch = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [docSameRow, epSameRow1],
      proposals: [omittedUpdateProp],
      rowById: new Map([
        [docSameRow.id, { id: docSameRow.id, version: 1 }],
        [epSameRow1.id, { id: epSameRow1.id, version: 1 }],
      ]),
    })
    expect(droppedSameBatch.insertedIds).toHaveLength(0)

    // 2. 同一摘要首版与第二版先后省略 source_short_id 更新同一邻居：第二版带隐式版本区分符替代首版而非撞指纹跳过
    const epOmitRoll = await writeSignalEpisode(svc, 81, { sessionId: 'omit-roll-ep' })
    const epOmit1 = await loadRow(epOmitRoll.id)
    const firstOmit = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [epOmit1],
      proposals: [{ ...omittedUpdateProp, proposedContent: '省略来源首版内容。' }],
      rowById: new Map([
        [docSameRow.id, { id: docSameRow.id, version: 1 }],
        [epOmit1.id, { id: epOmit1.id, version: 1 }],
      ]),
    })
    expect(firstOmit.insertedIds).toHaveLength(1)
    expect(firstOmit.advancedCount).toBe(1)

    await commitRollingEpisodeUpdate(database.db, {
      anchorId: epOmitRoll.id,
      expectedVersion: 1,
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: epOmitRoll.sessionId,
      realms: ['work'],
      envs: ['mac'],
      title: '省略来源摘要第二版',
      content: '新增决定。',
      facts: ['决定二'],
      directives: [],
      turnHashes: ['omit-2'],
      consumeTurnBufferIds: [],
    })
    const epOmit2 = await loadRow(epOmitRoll.id)
    const secondOmit = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [epOmit2],
      proposals: [{ ...omittedUpdateProp, proposedContent: '省略来源第二版内容。' }],
      rowById: new Map([
        [docSameRow.id, { id: docSameRow.id, version: 1 }],
        [epOmit2.id, { id: epOmit2.id, version: 2 }],
      ]),
    })
    expect(secondOmit.insertedIds).toHaveLength(1)
    expect(secondOmit.advancedCount).toBe(1)
    const pendingSameBatch = await database.db
      .select({ content: dreamSuggestions.proposedContent })
      .from(dreamSuggestions)
      .where(
        and(
          eq(dreamSuggestions.status, 'pending'),
          sql`${docSameRow.id}::uuid = any(${dreamSuggestions.entryIds})`,
        ),
      )
    expect(pendingSameBatch).toEqual([{ content: '省略来源第二版内容。' }])

    // 3. 同来源 update 单调版本淘汰（含跨 55 版）与高优先级指令冲突保护（迟到旧版与同版低优均不得覆盖）
    const docPrio = (
      await svc.create(
        consoleScope,
        entryInput({ title: '优先级保护词条', content: '使用 npm。', realms: ['work'] }),
      )
    ).entry
    const makeSrcUpdate = (disc: string, content: string, priority = 0): ParsedDreamProposal => ({
      ...omittedUpdateProp,
      entryIds: [docPrio.id],
      proposedTitle: docPrio.title,
      proposedContent: content,
      actionDiscriminator: disc,
      priority,
    })
    const prioMap = new Map([[docPrio.id, { id: docPrio.id, version: 1 }]])
    const conflictId = await insertDreamProposal(
      database.db,
      makeSrcUpdate(`from:m-dqr234:v${2}`, '指令冲突高优修订。', DIRECTIVE_CONFLICT_PRIORITY),
      prioMap,
    )
    expect(conflictId).toBeTruthy()
    // 同版本低优整理建议与迟到的无版本/旧版本建议均被拦下，不得淘汰高优指令冲突建议
    expect(
      await insertDreamProposal(
        database.db,
        makeSrcUpdate(`reconcile:m-dqr234:v${2}`, '同版低优建议。', 0),
        prioMap,
      ),
    ).toBeNull()
    expect(
      await insertDreamProposal(
        database.db,
        makeSrcUpdate('from:m-dqr234', '迟到无版本旧建议。', DIRECTIVE_CONFLICT_PRIORITY),
        prioMap,
      ),
    ).toBeNull()
    expect(
      await insertDreamProposal(
        database.db,
        makeSrcUpdate(`from:m-dqr234:v${1}`, '迟到更旧版本建议。', DIRECTIVE_CONFLICT_PRIORITY),
        prioMap,
      ),
    ).toBeNull()
    // 跨越 55 个版本的新版建议仍可正确淘汰旧版（突破原 50 版窗口限制）
    const newerId = await insertDreamProposal(
      database.db,
      makeSrcUpdate(`from:m-dqr234:v${57}`, '新版跨度淘汰修订。', 0),
      prioMap,
    )
    expect(newerId).toBeTruthy()
    const [conflictAfter] = await database.db
      .select({ status: dreamSuggestions.status })
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, conflictId!))
    expect(conflictAfter?.status).toBe('rejected')

    // 4. 跨子任务 forceRegenerate 共享 DreamRunProposalTracker 不互相覆盖补链且不重复计数，超 12 条上限时 committedLinks 仅报实际落库项
    const linkHost = (
      await svc.create(consoleScope, entryInput({ title: '补链主词条', content: '主正文。' }))
    ).entry
    const linkTargets = []
    for (let i = 0; i < 13; i++) {
      linkTargets.push(
        (
          await svc.create(
            consoleScope,
            entryInput({ title: `补链目标 ${i}`, content: `目标正文 ${i}` }),
          )
        ).entry,
      )
    }
    const tracker = new DreamRunProposalTracker()
    const makeLink = (targets: readonly { shortId: string }[]): ParsedDreamProposal => ({
      kind: 'link_entries',
      entryIds: [linkHost.id],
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
      proposedLinks: targets.map((t) => ({
        targetShortId: t.shortId,
        relation: 'related',
        reason: '关联',
      })),
      proposedBootMode: null,
      reason: '补全双链',
    })
    const hostMap = new Map([[linkHost.id, { id: linkHost.id, version: 1 }]])
    const task1Res = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [],
      proposals: [makeLink(linkTargets.slice(0, 11))],
      rowById: hostMap,
      forceRegenerate: true,
      proposalTracker: tracker,
    })
    expect(task1Res.insertedIds).toHaveLength(1)
    expect(task1Res.committedLinks[0]?.targetShortIds).toHaveLength(11)

    // 第二个子任务同样带 forceRegenerate=true 追加 2 条：合并保留前 11 条且截断在 12 条上限，不重复计数且 committedLinks 精确为 12 条
    const task2Res = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [],
      proposals: [makeLink(linkTargets.slice(11, 13))],
      rowById: hostMap,
      forceRegenerate: true,
      proposalTracker: tracker,
    })
    expect(task2Res.insertedIds).toHaveLength(0)
    expect(task2Res.committedLinks[0]?.targetShortIds).toHaveLength(12)
    expect(task2Res.committedLinks[0]?.targetShortIds).not.toContain(linkTargets[12]!.shortId)

    // 5. prelockProposalSuggestionsInTx 面对 25,000 条单目标 update 提议仍归并成单参数数组绑定，不触发参数上限
    const dialect = new PgDialect()
    const capturedQueries: { params: unknown[] }[] = []
    const fakeTx = {
      select: () => ({
        from: () => ({
          where: (expr: unknown) => {
            capturedQueries.push(
              dialect.sqlToQuery(sql`select id from dream_suggestions where ${expr}`),
            )
            return {
              orderBy: () => ({
                for: async () => [],
              }),
            }
          },
        }),
      }),
    }
    const manyUpdates = Array.from({ length: 25_000 }, (_, i) => ({
      prop: {
        ...omittedUpdateProp,
        entryIds: [`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`],
      },
      concreteVersions: [1],
    }))
    await prelockProposalSuggestionsInTx(
      fakeTx as unknown as Parameters<typeof prelockProposalSuggestionsInTx>[0],
      manyUpdates,
    )
    expect(capturedQueries).toHaveLength(1)
    expect(capturedQueries[0]!.params.length).toBeLessThanOrEqual(6)
  })

  it('结构清理持锁后重建旧链索引拦截并发场域收紧，并准确统计并发物理删除导致的 skipped', async () => {
    const svc = makeService()
    const targetRef = (
      await svc.create(
        consoleScope,
        entryInput({ title: '目标参考手册', content: '参考正文。', realms: [] }),
      )
    ).entry
    const globalDoc = (
      await svc.create(
        consoleScope,
        entryInput({
          title: '全局引用词条',
          content: '详见 [[目标参考手册]] 说明。',
          realms: [],
        }),
      )
    ).entry
    const doomedDoc = (
      await svc.create(
        consoleScope,
        entryInput({ title: '待删重复标题', content: '# 待删重复标题\n\n正文。' }),
      )
    ).entry

    // 1. 锁住 globalDoc 使 applyHygieneSweep 阻塞在加锁前，期间收紧 targetRef 场域至 work -> 锁后重建索引拒绝跨场域改写
    const barrier1 = await holdEntryLock(barrierConn.db, globalDoc.id)
    let sweepPromise1!: ReturnType<typeof applyHygieneSweep>
    try {
      sweepPromise1 = applyHygieneSweep(connA.db, null, { shortIds: [globalDoc.shortId] })
      await waitForBlockedPids(observerConn.db, barrier1.holderPid, [pidA])
      await makeService(connB.db).update(consoleScope, targetRef.shortId, { realms: ['work'] })
    } finally {
      await barrier1.release()
    }
    const sweepRes1 = await sweepPromise1
    expect(sweepRes1.appliedShortIds).toEqual([])
    expect(sweepRes1.skipped).toBe(1)

    // 2. 锁住 doomedDoc，预读匹配后由屏障事务物理删除再提交 -> applyHygieneSweep 准确将消失的候选项计入 skipped
    const barrier2 = await holdEntryLock(barrierConn.db, doomedDoc.id)
    let sweepPromise2!: ReturnType<typeof applyHygieneSweep>
    try {
      sweepPromise2 = applyHygieneSweep(connA.db, null, { shortIds: [doomedDoc.shortId] })
      await waitForBlockedPids(observerConn.db, barrier2.holderPid, [pidA])
      await barrier2.release(async (tx) => {
        await tx.delete(entries).where(eq(entries.id, doomedDoc.id))
      })
    } finally {
      await barrier2.release()
    }
    const sweepRes2 = await sweepPromise2
    expect(sweepRes2.appliedShortIds).toEqual([])
    expect(sweepRes2.skipped).toBe(1)
  })

  it('统一同指纹高优裁决、正式来源版本化、多摘要批量淘汰、跨子任务明文告警合并及摘要区分符覆盖', async () => {
    const svc = makeService()
    const baseUpdate: ParsedDreamProposal = {
      kind: 'update',
      entryIds: [],
      keepId: null,
      proposedTitle: null,
      proposedSummary: null,
      proposedContent: '修订正文。',
      proposedDisclosure: null,
      proposedChangeSummary: '更新正文',
      archivedNotes: null,
      proposedTopics: null,
      proposedEnvs: null,
      proposedRealms: null,
      proposedProjects: null,
      proposedRuntimes: null,
      proposedLinks: null,
      proposedBootMode: null,
      reason: '来源更新',
    }

    // 1. 同指纹优先级裁决：普通建议先落库 -> 迟到高优指令冲突升级替换；高优先落库 -> forceRegenerate 低优不降级；无版本历史高优不受低优淘汰
    const docSameFp = (
      await svc.create(
        consoleScope,
        entryInput({ title: '同指纹优先级目标', content: '旧正文。', realms: ['work'] }),
      )
    ).entry
    const sameFpMap = new Map([[docSameFp.id, { id: docSameFp.id, version: 1 }]])
    const sameDisc = `from:m-dqr345:v${2}`
    const lowFirstId = await insertDreamProposal(
      database.db,
      {
        ...baseUpdate,
        entryIds: [docSameFp.id],
        proposedTitle: docSameFp.title,
        proposedContent: '低优修订。',
        actionDiscriminator: sameDisc,
        priority: 0,
      },
      sameFpMap,
    )
    expect(lowFirstId).toBeTruthy()
    const upgradedId = await insertDreamProposal(
      database.db,
      {
        ...baseUpdate,
        entryIds: [docSameFp.id],
        proposedTitle: docSameFp.title,
        proposedContent: '指令冲突高优修订。',
        actionDiscriminator: sameDisc,
        priority: DIRECTIVE_CONFLICT_PRIORITY,
      },
      sameFpMap,
    )
    expect(upgradedId).toBeTruthy()
    expect(upgradedId).not.toBe(lowFirstId)
    // 强制重跑低优同指纹或同版本 reconcile 均不得覆盖高优指令冲突待确认建议
    expect(
      await insertDreamProposal(
        database.db,
        {
          ...baseUpdate,
          entryIds: [docSameFp.id],
          proposedTitle: docSameFp.title,
          proposedContent: '强制低优覆盖尝试。',
          actionDiscriminator: sameDisc,
          priority: 0,
        },
        sameFpMap,
        { forceRegenerate: true },
      ),
    ).toBeNull()
    expect(
      await insertDreamProposal(
        database.db,
        {
          ...baseUpdate,
          entryIds: [docSameFp.id],
          proposedTitle: docSameFp.title,
          proposedContent: '强制同版对账覆盖尝试。',
          actionDiscriminator: `reconcile:m-dqr345:v${2}`,
          priority: 0,
        },
        sameFpMap,
        { forceRegenerate: true },
      ),
    ).toBeNull()
    const [keptHigh] = await database.db
      .select({ priority: dreamSuggestions.priority, content: dreamSuggestions.proposedContent })
      .from(dreamSuggestions)
      .where(
        and(eq(dreamSuggestions.status, 'pending'), sql`${docSameFp.id}::uuid = any(entry_ids)`),
      )
    expect(keptHigh).toEqual({
      priority: DIRECTIVE_CONFLICT_PRIORITY,
      content: '指令冲突高优修订。',
    })

    // 升级前遗留的无版本高优建议：即使来源已到第二版，低优普通建议也不得淘汰它
    const docLegacyHigh = (
      await svc.create(
        consoleScope,
        entryInput({ title: '历史无版本高优目标', content: '旧正文。', realms: ['work'] }),
      )
    ).entry
    const legacyHighMap = new Map([[docLegacyHigh.id, { id: docLegacyHigh.id, version: 1 }]])
    const legacyHighId = await insertDreamProposal(
      database.db,
      {
        ...baseUpdate,
        entryIds: [docLegacyHigh.id],
        proposedTitle: docLegacyHigh.title,
        proposedContent: '历史无版本指令冲突建议。',
        actionDiscriminator: 'from:m-dqr456',
        priority: DIRECTIVE_CONFLICT_PRIORITY,
      },
      legacyHighMap,
    )
    expect(legacyHighId).toBeTruthy()
    expect(
      await insertDreamProposal(
        database.db,
        {
          ...baseUpdate,
          entryIds: [docLegacyHigh.id],
          proposedTitle: docLegacyHigh.title,
          proposedContent: '第二版普通整理建议。',
          actionDiscriminator: `from:m-dqr456:v${2}`,
          priority: 0,
        },
        legacyHighMap,
      ),
    ).toBeNull()

    // 2. 正式记忆来源统一带版本区分符：reconcile 第二版后来源升至第三版，常规整理生成带三版区分符修订并淘汰旧建议
    const formalSrc = (
      await svc.create(
        consoleScope,
        entryInput({ title: '正式来源规范', content: '初始端口 7890。', realms: ['work'] }),
      )
    ).entry
    const formalTarget = (
      await svc.create(
        consoleScope,
        entryInput({ title: '正式目标手册', content: '使用端口 7890。', realms: ['work'] }),
      )
    ).entry
    await svc.update(consoleScope, formalSrc.shortId, { content: '更新为端口 7891。' })
    const [srcVer2] = await database.db.select().from(entries).where(eq(entries.id, formalSrc.id))
    expect(srcVer2?.version).toBe(2)
    const [tgtRow] = await database.db.select().from(entries).where(eq(entries.id, formalTarget.id))
    const reconcileVer2Id = await insertDreamProposal(
      database.db,
      {
        ...baseUpdate,
        entryIds: [formalTarget.id],
        proposedTitle: formalTarget.title,
        proposedContent: '按第二版更新端口 7891。',
        actionDiscriminator: `reconcile:${formalSrc.shortId}:v${2}`,
        sourceRefs: [{ id: formalSrc.id, version: 2 }],
      },
      new Map([[formalTarget.id, { id: formalTarget.id, version: tgtRow!.version }]]),
    )
    expect(reconcileVer2Id).toBeTruthy()

    await svc.update(consoleScope, formalSrc.shortId, { content: '再次更新为端口 7892。' })
    const [srcVer3] = await database.db.select().from(entries).where(eq(entries.id, formalSrc.id))
    expect(srcVer3?.version).toBe(3)
    const formalCatalog = new Map<string, DreamPromptItem>([
      [srcVer3!.shortId, toPromptItem(srcVer3!, 2_000)],
      [tgtRow!.shortId, toPromptItem(tgtRow!, 2_000)],
    ])
    const evalVer3 = evaluateDreamResponse(
      JSON.stringify({
        suggestions: [
          {
            kind: 'update',
            target_short_ids: [tgtRow!.shortId],
            source_short_id: srcVer3!.shortId,
            content: '按第三版更新端口 7892。',
            reason: '跟随正式来源第三版更新',
          },
        ],
      }),
      formalCatalog,
      { changedShortIds: new Set([srcVer3!.shortId]) },
    )
    expect(evalVer3.status).toBe('ok')
    if (evalVer3.status === 'ok') {
      expect(evalVer3.proposals[0]?.actionDiscriminator).toBe(`from:${formalSrc.shortId}:v${3}`)
      const commitVer3 = await commitDreamBatchProposalsAndWatermarks(database.db, {
        watermarkRows: [srcVer3!],
        proposals: evalVer3.proposals,
        rowById: new Map([
          [srcVer3!.id, srcVer3!],
          [tgtRow!.id, tgtRow!],
        ]),
      })
      expect(commitVer3.insertedIds).toHaveLength(1)
      expect(commitVer3.advancedCount).toBe(1)
    }
    const pendingFormal = await database.db
      .select({ content: dreamSuggestions.proposedContent })
      .from(dreamSuggestions)
      .where(
        and(eq(dreamSuggestions.status, 'pending'), sql`${formalTarget.id}::uuid = any(entry_ids)`),
      )
    expect(pendingFormal).toEqual([{ content: '按第三版更新端口 7892。' }])

    // 3. 多摘要隐式来源 from_batch 单调版本淘汰（单摘要升版与全批次升版均淘汰旧 pending，且拒绝迟到旧批次）
    const batchDoc = (
      await svc.create(
        consoleScope,
        entryInput({ title: '多摘要省略来源目标', content: '初始内容。', realms: ['work'] }),
      )
    ).entry
    const [batchEpA] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-bta234',
        kind: 'episode',
        title: '多摘要首条',
        summary: '首条摘要',
        content: '首条内容',
        realms: ['work'],
        envs: [],
        projects: [],
        runtimes: [],
        topics: [],
        searchTags: '',
        version: 1,
        dreamCheckedVersion: 0,
      })
      .returning()
    const [batchEpB] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-btb234',
        kind: 'episode',
        title: '多摘要次条',
        summary: '次条摘要',
        content: '次条内容',
        realms: ['work'],
        envs: [],
        projects: [],
        runtimes: [],
        topics: [],
        searchTags: '',
        version: 1,
        dreamCheckedVersion: 0,
      })
      .returning()
    const commitBatchRound = (epA: typeof batchEpA, epB: typeof batchEpB, content: string) =>
      commitDreamBatchProposalsAndWatermarks(database.db, {
        watermarkRows: [epA!, epB!],
        proposals: [
          {
            ...baseUpdate,
            entryIds: [batchDoc.id],
            proposedTitle: batchDoc.title,
            proposedContent: content,
          },
        ],
        rowById: new Map([
          [batchDoc.id, { id: batchDoc.id, version: 1 }],
          [epA!.id, { id: epA!.id, version: epA!.version }],
          [epB!.id, { id: epB!.id, version: epB!.version }],
        ]),
      })
    expect(
      (await commitBatchRound(batchEpA, batchEpB, '双摘要首版修订。')).insertedIds,
    ).toHaveLength(1)
    // 仅 epA 升至第二版 -> 淘汰首版 from_batch 建议
    await database.db
      .update(entries)
      .set({ version: 2, dreamCheckedVersion: 1 })
      .where(eq(entries.id, batchEpA!.id))
    const [epAVer2] = await database.db.select().from(entries).where(eq(entries.id, batchEpA!.id))
    expect((await commitBatchRound(epAVer2, batchEpB, '单条升版修订。')).insertedIds).toHaveLength(
      1,
    )
    // epB 也升至第二版 -> 淘汰上一版，仅留最新一条
    await database.db
      .update(entries)
      .set({ version: 2, dreamCheckedVersion: 1 })
      .where(eq(entries.id, batchEpB!.id))
    const [epBVer2] = await database.db.select().from(entries).where(eq(entries.id, batchEpB!.id))
    expect((await commitBatchRound(epAVer2, epBVer2, '双条升版修订。')).insertedIds).toHaveLength(1)
    // 迟到的旧批次组合被分类为 newer 而拒绝
    const lateOldBatch = await insertDreamProposal(
      database.db,
      {
        ...baseUpdate,
        entryIds: [batchDoc.id],
        proposedTitle: batchDoc.title,
        proposedContent: '迟到旧组合修订。',
        actionDiscriminator: `from_batch:${batchEpA!.shortId}:v${1},${batchEpB!.shortId}:v${1}`,
      },
      new Map([[batchDoc.id, { id: batchDoc.id, version: 1 }]]),
    )
    expect(lateOldBatch).toBeNull()
    const pendingBatchDocs = await database.db
      .select({ content: dreamSuggestions.proposedContent })
      .from(dreamSuggestions)
      .where(
        and(eq(dreamSuggestions.status, 'pending'), sql`${batchDoc.id}::uuid = any(entry_ids)`),
      )
    expect(pendingBatchDocs).toEqual([{ content: '双条升版修订。' }])

    // 4. 跨子任务补链合并保留后续明文告警并去重，且批量快批准确拒绝
    const warnHost = (
      await svc.create(consoleScope, entryInput({ title: '补链告警宿主', content: '宿主正文。' }))
    ).entry
    const warnTgt1 = (
      await svc.create(consoleScope, entryInput({ title: '补链告警目标甲', content: '目标甲。' }))
    ).entry
    const warnTgt2 = (
      await svc.create(consoleScope, entryInput({ title: '补链告警目标乙', content: '目标乙。' }))
    ).entry
    const warnTracker = new DreamRunProposalTracker()
    const warnRowMap = new Map([[warnHost.id, { id: warnHost.id, version: 1 }]])
    const firstLinkRes = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [],
      proposals: [
        {
          kind: 'link_entries',
          entryIds: [warnHost.id],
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
          proposedLinks: [{ targetShortId: warnTgt1.shortId, relation: 'related', reason: '甲' }],
          proposedBootMode: null,
          secretWarnings: null,
          reason: '首轮补链',
        },
      ],
      rowById: warnRowMap,
      forceRegenerate: true,
      proposalTracker: warnTracker,
    })
    expect(firstLinkRes.insertedIds).toHaveLength(1)
    const linkSugId = firstLinkRes.insertedIds[0]!
    const secondLinkRes = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [],
      proposals: [
        {
          kind: 'link_entries',
          entryIds: [warnHost.id],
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
          proposedLinks: [{ targetShortId: warnTgt2.shortId, relation: 'related', reason: '乙' }],
          proposedBootMode: null,
          secretWarnings: [
            { label: 'API Key', location: '## 认证' },
            { label: 'api key', location: '## 认证' },
          ],
          reason: '次轮补链',
        },
      ],
      rowById: warnRowMap,
      forceRegenerate: true,
      proposalTracker: warnTracker,
    })
    expect(secondLinkRes.insertedIds).toHaveLength(0)
    const [mergedLinkRow] = await database.db
      .select({
        links: dreamSuggestions.proposedLinks,
        warnings: dreamSuggestions.secretWarnings,
      })
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, linkSugId))
    expect(mergedLinkRow?.links).toHaveLength(2)
    expect(mergedLinkRow?.warnings).toEqual([{ label: 'API Key', location: '## 认证' }])
    const batchWarnRes = await svc.applySuggestionsBatch({
      items: [{ id: linkSugId }],
    })
    expect(batchWarnRes.failedCount).toBe(1)
    expect(batchWarnRes.results[0]?.code).toBe('unsafe_for_batch')

    // 5. normalizeEpisodeCrossProposals 强制覆盖非任务摘要区分符，防跨版本摘要任务指纹碰撞误推水位
    const epNormDoc = (
      await svc.create(
        consoleScope,
        entryInput({ title: '跨记忆摘要覆盖目标', content: '原始正文。', realms: ['work'] }),
      )
    ).entry
    const [normEp] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-epn234',
        kind: 'episode',
        title: '单条跨记忆摘要',
        summary: '单条摘要',
        content: '首版摘要内容',
        realms: ['work'],
        envs: [],
        projects: [],
        runtimes: [],
        topics: [],
        searchTags: '',
        version: 1,
        dreamCheckedVersion: 0,
      })
      .returning()
    const normPropsVer1 = normalizeEpisodeCrossProposals(
      [
        {
          ...baseUpdate,
          entryIds: [epNormDoc.id],
          proposedTitle: epNormDoc.title,
          proposedContent: '摘要首版修订。',
          actionDiscriminator: `from:${formalSrc.shortId}:v${3}`,
          sourceRefs: [{ id: formalSrc.id, version: 3 }],
        },
      ],
      normEp!,
    )
    expect(normPropsVer1[0]?.actionDiscriminator).toBe(`from:${normEp!.shortId}:v${1}`)
    const normCommit1 = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [normEp!],
      proposals: normPropsVer1,
      rowById: new Map([
        [epNormDoc.id, { id: epNormDoc.id, version: 1 }],
        [normEp!.id, { id: normEp!.id, version: 1 }],
      ]),
      blockAllWatermarkEpisodesOnDrop: true,
    })
    expect(normCommit1.insertedIds).toHaveLength(1)
    expect(normCommit1.advancedCount).toBe(1)

    await database.db
      .update(entries)
      .set({ version: 2, content: '第二版摘要内容' })
      .where(eq(entries.id, normEp!.id))
    const [normEpVer2] = await database.db.select().from(entries).where(eq(entries.id, normEp!.id))
    const normPropsVer2 = normalizeEpisodeCrossProposals(
      [
        {
          ...baseUpdate,
          entryIds: [epNormDoc.id],
          proposedTitle: epNormDoc.title,
          proposedContent: '摘要第二版修订。',
          actionDiscriminator: `from:${formalSrc.shortId}:v${3}`,
          sourceRefs: [{ id: formalSrc.id, version: 3 }],
        },
      ],
      normEpVer2!,
    )
    expect(normPropsVer2[0]?.actionDiscriminator).toBe(`from:${normEp!.shortId}:v${2}`)
    const normCommit2 = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [normEpVer2!],
      proposals: normPropsVer2,
      rowById: new Map([
        [epNormDoc.id, { id: epNormDoc.id, version: 1 }],
        [normEpVer2!.id, { id: normEpVer2!.id, version: 2 }],
      ]),
      blockAllWatermarkEpisodesOnDrop: true,
    })
    expect(normCommit2.insertedIds).toHaveLength(1)
    expect(normCommit2.advancedCount).toBe(1)
    const pendingNorm = await database.db
      .select({ content: dreamSuggestions.proposedContent })
      .from(dreamSuggestions)
      .where(
        and(eq(dreamSuggestions.status, 'pending'), sql`${epNormDoc.id}::uuid = any(entry_ids)`),
      )
    expect(pendingNorm).toEqual([{ content: '摘要第二版修订。' }])

    // 6. holdEntryLock 初始化异常时干净拒绝且不产生未处理 Promise rejection
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      const brokenDb = {
        transaction: async () => {
          throw new Error('barrier-init-boom')
        },
      } as unknown as Db
      await expect(holdEntryLock(brokenDb, epNormDoc.id)).rejects.toThrow('barrier-init-boom')
      await new Promise((r) => setTimeout(r, 20))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('自描述多源指纹 O(k) 淘汰混合升版与习惯簇、重复补链补录明文告警、首版兼容历史驳回且同批收敛不重复计数', async () => {
    const svc = makeService()
    const baseUpdate: ParsedDreamProposal = {
      kind: 'update',
      entryIds: [],
      keepId: null,
      proposedTitle: null,
      proposedSummary: null,
      proposedContent: '修订正文。',
      proposedDisclosure: null,
      proposedChangeSummary: '更新正文',
      archivedNotes: null,
      proposedTopics: null,
      proposedEnvs: null,
      proposedRealms: null,
      proposedProjects: null,
      proposedRuntimes: null,
      proposedLinks: null,
      proposedBootMode: null,
      reason: '来源更新',
    }

    // 1. 六条摘要混合升版 [2,2,2,2,2,2] -> [3,3,3,3,3,4] 精确淘汰旧 pending，且迟到旧批次被拒；16 源 x 100 无关行毫秒级完成
    const sixTarget = (
      await svc.create(
        consoleScope,
        entryInput({ title: '六摘要混合升版目标', content: '初始内容。', realms: ['work'] }),
      )
    ).entry
    const sixShortIds = [
      'm-sxa234',
      'm-sxb234',
      'm-sxc234',
      'm-sxd234',
      'm-sxe234',
      'm-sxf234',
    ] as const
    const sixEps: (typeof entries.$inferSelect)[] = []
    for (const sid of sixShortIds) {
      const [ep] = await database.db
        .insert(entries)
        .values({
          shortId: sid,
          kind: 'episode',
          title: `摘要 ${sid}`,
          summary: '摘要',
          content: '内容',
          realms: ['work'],
          envs: [],
          projects: [],
          runtimes: [],
          topics: [],
          searchTags: '',
          version: 2,
          dreamCheckedVersion: 1,
        })
        .returning()
      sixEps.push(ep!)
    }
    const commitSix = async (eps: readonly (typeof sixEps)[number][], content: string) =>
      commitDreamBatchProposalsAndWatermarks(database.db, {
        watermarkRows: eps,
        proposals: [
          {
            ...baseUpdate,
            entryIds: [sixTarget.id],
            proposedTitle: sixTarget.title,
            proposedContent: content,
          },
        ],
        rowById: new Map([
          [sixTarget.id, { id: sixTarget.id, version: 1 }],
          ...eps.map((ep) => [ep.id, { id: ep.id, version: ep.version }] as const),
        ]),
      })
    expect((await commitSix(sixEps, '六摘要全二版修订。')).insertedIds).toHaveLength(1)
    const sixBumped: (typeof entries.$inferSelect)[] = []
    for (let i = 0; i < sixEps.length; i++) {
      const nextVer = i === sixEps.length - 1 ? 4 : 3
      const [updated] = await database.db
        .update(entries)
        .set({ version: nextVer })
        .where(eq(entries.id, sixEps[i]!.id))
        .returning()
      sixBumped.push(updated!)
    }
    const bumpedCommit = await commitSix(sixBumped, '六摘要混合升版修订。')
    expect(bumpedCommit.insertedIds).toHaveLength(1)
    expect(bumpedCommit.advancedCount).toBe(6)
    const pendingSix = await database.db
      .select({ content: dreamSuggestions.proposedContent })
      .from(dreamSuggestions)
      .where(
        and(eq(dreamSuggestions.status, 'pending'), sql`${sixTarget.id}::uuid = any(entry_ids)`),
      )
    expect(pendingSix).toEqual([{ content: '六摘要混合升版修订。' }])
    const lateSix = await insertDreamProposal(
      database.db,
      {
        ...baseUpdate,
        entryIds: [sixTarget.id],
        proposedTitle: sixTarget.title,
        proposedContent: '迟到旧六摘要修订。',
        actionDiscriminator: `from_batch:${sixShortIds.map((sid) => `${sid}:v${2}`).join(',')}`,
      },
      new Map([[sixTarget.id, { id: sixTarget.id, version: 1 }]]),
    )
    expect(lateSix).toBeNull()

    // 16 源对 100 条无关 pending 分类无组合枚举开销
    const b30 = '23456789abcdefghjkmnpqrstvwxyz'
    const makeB30 = (prefix: string, n: number) =>
      `m-${prefix}${b30[Math.floor(n / b30.length) % b30.length]}${b30[n % b30.length]}ab`
    const sixteenDisc = `from_batch:${Array.from({ length: 16 }, (_, i) => `${makeB30('pa', i)}:v${3}`).join(',')}`
    const unrelatedRows = Array.from({ length: 100 }, (_, i) => ({
      entryIds: [sixTarget.id],
      entryVersions: [1],
      fingerprint: suggestionFingerprint(
        'update',
        [sixTarget.id],
        [1],
        `from_batch:${makeB30('qa', i)}:v${2},${makeB30('ra', i)}:v${2}`,
      ),
    }))
    const startMs = Date.now()
    for (const row of unrelatedRows) {
      expect(classifySameSourceUpdate(row, sixteenDisc)).toBe('unrelated')
    }
    expect(Date.now() - startMs).toBeLessThan(100)

    // 习惯簇 update 升版后同样通过 habit_set 精确淘汰旧 pending
    const habitTarget = (
      await svc.create(
        consoleScope,
        entryInput({ title: '习惯簇更新目标', content: '旧规范。', realms: ['work'] }),
      )
    ).entry
    const [habitTargetRow] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, habitTarget.id))
    const [habEp1] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-hba234',
        kind: 'episode',
        title: '习惯甲',
        summary: '习惯甲',
        content: '偏好甲',
        realms: ['work'],
        envs: [],
        projects: [],
        runtimes: [],
        topics: [],
        searchTags: '',
        version: 1,
        dreamCheckedVersion: 0,
      })
      .returning()
    const [habEp2] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-hbb234',
        kind: 'episode',
        title: '习惯乙',
        summary: '习惯乙',
        content: '偏好乙',
        realms: ['work'],
        envs: [],
        projects: [],
        runtimes: [],
        topics: [],
        searchTags: '',
        version: 1,
        dreamCheckedVersion: 0,
      })
      .returning()
    const habProps1 = filterHabitCrossProposals(
      [{ ...baseUpdate, entryIds: [habitTarget.id], proposedContent: '习惯首版修订。' }],
      new Map([
        [habitTargetRow!.id, habitTargetRow!],
        [habEp1!.id, habEp1!],
        [habEp2!.id, habEp2!],
      ]),
      ['work'],
      'habit:legacy-placeholder',
      2,
      [habEp1!, habEp2!],
    )
    expect(
      (
        await commitDreamBatchProposalsAndWatermarks(database.db, {
          watermarkRows: [],
          proposals: habProps1,
          rowById: new Map([[habitTarget.id, { id: habitTarget.id, version: 1 }]]),
        })
      ).insertedIds,
    ).toHaveLength(1)
    const [habEp1Bumped] = await database.db
      .update(entries)
      .set({ version: 2 })
      .where(eq(entries.id, habEp1!.id))
      .returning()
    const habProps2 = filterHabitCrossProposals(
      [{ ...baseUpdate, entryIds: [habitTarget.id], proposedContent: '习惯升版修订。' }],
      new Map([
        [habitTargetRow!.id, habitTargetRow!],
        [habEp1Bumped!.id, habEp1Bumped!],
        [habEp2!.id, habEp2!],
      ]),
      ['work'],
      'habit:legacy-placeholder-2',
      2,
      [habEp1Bumped!, habEp2!],
    )
    expect(
      (
        await commitDreamBatchProposalsAndWatermarks(database.db, {
          watermarkRows: [],
          proposals: habProps2,
          rowById: new Map([[habitTarget.id, { id: habitTarget.id, version: 1 }]]),
        })
      ).insertedIds,
    ).toHaveLength(1)
    const pendingHabit = await database.db
      .select({ content: dreamSuggestions.proposedContent })
      .from(dreamSuggestions)
      .where(
        and(eq(dreamSuggestions.status, 'pending'), sql`${habitTarget.id}::uuid = any(entry_ids)`),
      )
    expect(pendingHabit).toEqual([{ content: '习惯升版修订。' }])

    // 2. 重复补链（无新增链接）仍合并新增明文告警，保持指纹与计数幂等，且批量快批拒绝
    const dupWarnHost = (
      await svc.create(consoleScope, entryInput({ title: '重复补链告警宿主', content: '宿主。' }))
    ).entry
    const dupWarnTgt = (
      await svc.create(consoleScope, entryInput({ title: '重复补链目标', content: '目标。' }))
    ).entry
    const dupTracker = new DreamRunProposalTracker()
    const dupRowMap = new Map([[dupWarnHost.id, { id: dupWarnHost.id, version: 1 }]])
    const makeDupLink = (
      secretWarnings: { label: string; location?: string }[] | null,
    ): ParsedDreamProposal => ({
      kind: 'link_entries',
      entryIds: [dupWarnHost.id],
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
      proposedLinks: [{ targetShortId: dupWarnTgt.shortId, relation: 'related', reason: '关联' }],
      proposedBootMode: null,
      secretWarnings,
      reason: '重复补链',
    })
    const dupFirst = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [],
      proposals: [makeDupLink(null)],
      rowById: dupRowMap,
      forceRegenerate: true,
      proposalTracker: dupTracker,
    })
    expect(dupFirst.insertedIds).toHaveLength(1)
    const dupSugId = dupFirst.insertedIds[0]!
    const [beforeDup] = await database.db
      .select({
        fp: dreamSuggestions.fingerprint,
        warnings: dreamSuggestions.secretWarnings,
      })
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, dupSugId))
    expect(beforeDup?.warnings).toBeNull()

    const dupSecond = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [],
      proposals: [makeDupLink([{ label: 'API Key', location: '## 密钥' }])],
      rowById: dupRowMap,
      forceRegenerate: true,
      proposalTracker: dupTracker,
    })
    expect(dupSecond.insertedIds).toHaveLength(0)
    expect(dupSecond.committedLinks).toEqual([])
    const [afterDup] = await database.db
      .select({
        fp: dreamSuggestions.fingerprint,
        warnings: dreamSuggestions.secretWarnings,
      })
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, dupSugId))
    expect(afterDup?.fp).toBe(beforeDup?.fp)
    expect(afterDup?.warnings).toEqual([{ label: 'API Key', location: '## 密钥' }])
    const dupBatchRes = await svc.applySuggestionsBatch({ items: [{ id: dupSugId }] })
    expect(dupBatchRes.failedCount).toBe(1)
    expect(dupBatchRes.results[0]?.code).toBe('unsafe_for_batch')

    // 3. 正式来源首版兼容升级前历史已驳回无版本指纹，显式 forceRegenerate 与来源升版均可重新生成
    const legacySrc = (
      await svc.create(consoleScope, entryInput({ title: '历史驳回来源', content: '首版。' }))
    ).entry
    const legacyTgt = (
      await svc.create(consoleScope, entryInput({ title: '历史驳回目标', content: '目标。' }))
    ).entry
    const legacyRejectedFp = suggestionFingerprint(
      'update',
      [legacyTgt.id],
      [1],
      `from:${legacySrc.shortId}`,
    )
    await database.db.insert(dreamSuggestions).values({
      kind: 'update',
      entryIds: [legacyTgt.id],
      entryVersions: [1],
      proposedTitle: legacyTgt.title,
      proposedContent: '升级前已驳回内容。',
      reason: '旧修订',
      fingerprint: legacyRejectedFp,
      status: 'rejected',
      decidedAt: new Date(),
    })
    const legacyRowMap = new Map([[legacyTgt.id, { id: legacyTgt.id, version: 1 }]])
    const version1Prop: ParsedDreamProposal = {
      ...baseUpdate,
      entryIds: [legacyTgt.id],
      proposedTitle: legacyTgt.title,
      proposedContent: '升级后首版重复建议。',
      actionDiscriminator: `from:${legacySrc.shortId}:v${1}`,
    }
    // 来源仍在首版且未强制重跑 -> 命中历史驳回墓碑返回 null
    expect(await insertDreamProposal(database.db, version1Prop, legacyRowMap)).toBeNull()
    // 来源升至第二版 -> 不受旧首版驳回阻塞，可写入新建议
    const version2Id = await insertDreamProposal(
      database.db,
      {
        ...version1Prop,
        proposedContent: '来源升二版后的新建议。',
        actionDiscriminator: `from:${legacySrc.shortId}:v${2}`,
      },
      legacyRowMap,
    )
    expect(version2Id).toBeTruthy()
    await database.db.delete(dreamSuggestions).where(eq(dreamSuggestions.id, version2Id!))
    // 显式 forceRegenerate -> 清理历史驳回墓碑并允许重新生成首版建议
    const forcedVer1Id = await insertDreamProposal(database.db, version1Prop, legacyRowMap, {
      forceRegenerate: true,
    })
    expect(forcedVer1Id).toBeTruthy()

    // 4. 摘要任务归一化后同批两条同指纹 update 在 forceRegenerate 下收敛为单条且不重复计数
    const collTarget = (
      await svc.create(
        consoleScope,
        entryInput({ title: '同批碰撞目标', content: '正文。', realms: ['work'] }),
      )
    ).entry
    const [collEp] = await database.db
      .insert(entries)
      .values({
        shortId: 'm-cpa234',
        kind: 'episode',
        title: '同批碰撞摘要',
        summary: '摘要',
        content: '内容',
        realms: ['work'],
        envs: [],
        projects: [],
        runtimes: [],
        topics: [],
        searchTags: '',
        version: 1,
        dreamCheckedVersion: 0,
      })
      .returning()
    const normalizedDupProps = normalizeEpisodeCrossProposals(
      [
        {
          ...baseUpdate,
          entryIds: [collTarget.id],
          proposedTitle: collTarget.title,
          proposedContent: '第一条修订。',
          actionDiscriminator: `from:${legacySrc.shortId}:v${1}`,
        },
        {
          ...baseUpdate,
          entryIds: [collTarget.id],
          proposedTitle: collTarget.title,
          proposedContent: '第二条修订。',
          actionDiscriminator: `from:${legacyTgt.shortId}:v${1}`,
        },
      ],
      collEp!,
    )
    const collCommit = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [collEp!],
      proposals: normalizedDupProps,
      rowById: new Map([
        [collTarget.id, { id: collTarget.id, version: 1 }],
        [collEp!.id, { id: collEp!.id, version: 1 }],
      ]),
      forceRegenerate: true,
    })
    expect(collCommit.insertedIds).toHaveLength(1)
    const [survivingColl] = await database.db
      .select({ id: dreamSuggestions.id, status: dreamSuggestions.status })
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, collCommit.insertedIds[0]!))
    expect(survivingColl).toEqual({ id: collCommit.insertedIds[0], status: 'pending' })

    // 5. 升级前旧版习惯簇超 200 条历史事件截断且多轴升版 [2,40,40,40,40,40] -> [2,41,41,40,40,40] 仍能通过倒序回放精确淘汰旧 pending
    const legacyHabTarget = (
      await svc.create(
        consoleScope,
        entryInput({ title: '旧版习惯簇升级目标', content: '旧规范。', realms: ['work'] }),
      )
    ).entry
    const [legacyHabTargetRow] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, legacyHabTarget.id))
    const truncSids = [
      'm-hbc234',
      'm-hbd234',
      'm-hbe234',
      'm-hbf234',
      'm-hbg234',
      'm-hbh234',
    ] as const
    const finalVers = [2, 41, 41, 40, 40, 40] as const
    const oldVers = [2, 40, 40, 40, 40, 40] as const
    const truncEps: (typeof entries.$inferSelect)[] = []
    for (let i = 0; i < truncSids.length; i++) {
      const [ep] = await database.db
        .insert(entries)
        .values({
          shortId: truncSids[i]!,
          kind: 'episode',
          title: `旧习惯 ${i}`,
          summary: `摘要 ${i}`,
          content: `偏好 ${i}`,
          realms: ['work'],
          envs: [],
          projects: [],
          runtimes: [],
          topics: [],
          searchTags: '',
          version: finalVers[i]!,
          dreamCheckedVersion: 1,
        })
        .returning()
      truncEps.push(ep!)
    }
    const baseTimeMs = new Date('2026-11-20T00:00:00.000Z').getTime()
    let tick = 0
    const nextTs = () => new Date(baseTimeMs + ++tick * 1_000)
    const truncEvents: (typeof entryEvents.$inferInsert)[] = []
    // 先创建成员 0 并升至第二版，再创建其余 5 个成员并逐步升至 40 版，最后成员 1、2 双轴升至 41 版：成员 0 之后有 202 条事件，彻底落出 200 条截断窗口
    truncEvents.push(
      {
        entryId: truncEps[0]!.id,
        eventType: 'create',
        actor: 'extraction',
        snapshot: { realms: ['work'], version: 1 } as never,
        createdAt: nextTs(),
      },
      {
        entryId: truncEps[0]!.id,
        eventType: 'update',
        actor: 'extraction',
        snapshot: { realms: ['work'], version: 2 } as never,
        createdAt: nextTs(),
      },
    )
    for (let m = 1; m < truncEps.length; m++) {
      truncEvents.push({
        entryId: truncEps[m]!.id,
        eventType: 'create',
        actor: 'extraction',
        snapshot: { realms: ['work'], version: 1 } as never,
        createdAt: nextTs(),
      })
    }
    for (let ver = 2; ver <= 40; ver++) {
      for (let m = 1; m < truncEps.length; m++) {
        truncEvents.push({
          entryId: truncEps[m]!.id,
          eventType: 'update',
          actor: 'extraction',
          snapshot: { realms: ['work'], version: ver } as never,
          createdAt: nextTs(),
        })
      }
    }
    const legacyCreatedAt = nextTs()
    truncEvents.push(
      {
        entryId: truncEps[1]!.id,
        eventType: 'update',
        actor: 'extraction',
        snapshot: { realms: ['work'], version: 41 } as never,
        createdAt: nextTs(),
      },
      {
        entryId: truncEps[2]!.id,
        eventType: 'update',
        actor: 'extraction',
        snapshot: { realms: ['work'], version: 41 } as never,
        createdAt: nextTs(),
      },
    )
    expect(truncEvents.length).toBe(204)
    expect(truncEvents.slice(-200).some((ev) => ev.entryId === truncEps[0]!.id)).toBe(false)
    await database.db.insert(entryEvents).values(truncEvents)

    const legacyMixedDisc = habitClusterDiscriminator(
      truncEps.map((ep, i) => ({ id: ep.id, version: oldVers[i]! })),
    )
    const legacyMixedFp = suggestionFingerprint(
      'update',
      [legacyHabTarget.id],
      [1],
      legacyMixedDisc,
    )
    const [legacyMixedSug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'update',
        entryIds: [legacyHabTarget.id],
        entryVersions: [1],
        proposedTitle: legacyHabTarget.title,
        proposedContent: '旧版截断混合建议。',
        reason: '旧习惯簇',
        fingerprint: legacyMixedFp,
        status: 'pending',
        createdAt: legacyCreatedAt,
      })
      .returning()
    const upgradedHabProps = filterHabitCrossProposals(
      [{ ...baseUpdate, entryIds: [legacyHabTarget.id], proposedContent: '新版双轴升版建议。' }],
      new Map([
        [legacyHabTargetRow!.id, legacyHabTargetRow!],
        ...truncEps.map((ep) => [ep.id, ep] as const),
      ]),
      ['work'],
      habitClusterDiscriminator(truncEps),
      2,
      truncEps,
    )
    expect(
      (
        await commitDreamBatchProposalsAndWatermarks(database.db, {
          watermarkRows: [],
          proposals: upgradedHabProps,
          rowById: new Map([[legacyHabTarget.id, { id: legacyHabTarget.id, version: 1 }]]),
        })
      ).insertedIds,
    ).toHaveLength(1)
    const [legacyMixedAfter] = await database.db
      .select({ status: dreamSuggestions.status })
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, legacyMixedSug!.id))
    expect(legacyMixedAfter?.status).toBe('rejected')
    const pendingLegacyHab = await database.db
      .select({ content: dreamSuggestions.proposedContent })
      .from(dreamSuggestions)
      .where(
        and(
          eq(dreamSuggestions.status, 'pending'),
          sql`${legacyHabTarget.id}::uuid = any(entry_ids)`,
        ),
      )
    expect(pendingLegacyHab).toEqual([{ content: '新版双轴升版建议。' }])

    // 6. 同批与跨批同指纹 adjust_boot_mode 均合并 secretWarnings，批量快批返回 unsafe_for_batch
    const bootWarnDoc = (
      await svc.create(consoleScope, entryInput({ title: '同批告警去重目标', content: '正文。' }))
    ).entry
    const makeBootProp = (
      targetId: string,
      secretWarnings: { label: string; location?: string }[] | null,
    ): ParsedDreamProposal => ({
      kind: 'adjust_boot_mode',
      entryIds: [targetId],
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
      proposedBootMode: 'index',
      actionDiscriminator: 'boot:index',
      secretWarnings,
      reason: '收敛常驻',
    })
    const bootCommit = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [],
      proposals: [
        makeBootProp(bootWarnDoc.id, null),
        makeBootProp(bootWarnDoc.id, [{ label: 'API Key', location: '## 凭据' }]),
      ],
      rowById: new Map([[bootWarnDoc.id, { id: bootWarnDoc.id, version: 1 }]]),
    })
    expect(bootCommit.insertedIds).toHaveLength(1)
    const bootBatchRes = await svc.applySuggestionsBatch({
      items: [{ id: bootCommit.insertedIds[0]! }],
    })
    expect(bootBatchRes.failedCount).toBe(1)
    expect(bootBatchRes.results[0]?.code).toBe('unsafe_for_batch')

    // 跨批次：已落库无告警同指纹 pending，后续普通重跑带新告警时原位补录告警并拦截批量快批
    const crossBootDoc = (
      await svc.create(consoleScope, entryInput({ title: '跨批告警补录目标', content: '正文。' }))
    ).entry
    const crossBootMap = new Map([[crossBootDoc.id, { id: crossBootDoc.id, version: 1 }]])
    const firstCrossBoot = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [],
      proposals: [makeBootProp(crossBootDoc.id, null)],
      rowById: crossBootMap,
    })
    expect(firstCrossBoot.insertedIds).toHaveLength(1)
    const crossBootSugId = firstCrossBoot.insertedIds[0]!
    const secondCrossBoot = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [],
      proposals: [makeBootProp(crossBootDoc.id, [{ label: 'Token', location: '## 认证' }])],
      rowById: crossBootMap,
    })
    expect(secondCrossBoot.insertedIds).toHaveLength(0)
    const [crossBootAfter] = await database.db
      .select({ warnings: dreamSuggestions.secretWarnings })
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, crossBootSugId))
    expect(crossBootAfter?.warnings).toEqual([{ label: 'Token', location: '## 认证' }])
    const crossBootBatchRes = await svc.applySuggestionsBatch({
      items: [{ id: crossBootSugId }],
    })
    expect(crossBootBatchRes.failedCount).toBe(1)
    expect(crossBootBatchRes.results[0]?.code).toBe('unsafe_for_batch')

    // 7. 升级前已处于第二版的正式来源：未变时历史无版本驳回继续生效，升至第三版后正常放行
    const legacyV2Src = (
      await svc.create(consoleScope, entryInput({ title: '历史二版来源', content: '初始。' }))
    ).entry
    await svc.update(consoleScope, legacyV2Src.shortId, { content: '升级前已到第二版。' })
    const [srcAtVer2] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, legacyV2Src.id))
    expect(srcAtVer2?.version).toBe(2)
    const legacyV2Tgt = (
      await svc.create(consoleScope, entryInput({ title: '历史二版目标', content: '目标。' }))
    ).entry
    const legacyV2RejFp = suggestionFingerprint(
      'update',
      [legacyV2Tgt.id],
      [1],
      `from:${legacyV2Src.shortId}`,
    )
    const rejCreatedAt = new Date(srcAtVer2!.updatedAt.getTime() + 1_000)
    await database.db.insert(dreamSuggestions).values({
      kind: 'update',
      entryIds: [legacyV2Tgt.id],
      entryVersions: [1],
      proposedTitle: legacyV2Tgt.title,
      proposedContent: '升级前第二版已被驳回。',
      reason: '旧修订',
      fingerprint: legacyV2RejFp,
      status: 'rejected',
      createdAt: rejCreatedAt,
      decidedAt: rejCreatedAt,
    })
    const v2TargetMap = new Map([[legacyV2Tgt.id, { id: legacyV2Tgt.id, version: 1 }]])
    // 来源仍停在第二版未变化 -> 命中历史无版本驳回墓碑
    expect(
      await insertDreamProposal(
        database.db,
        {
          ...baseUpdate,
          entryIds: [legacyV2Tgt.id],
          proposedTitle: legacyV2Tgt.title,
          proposedContent: '升级后重复第二版建议。',
          actionDiscriminator: `from:${legacyV2Src.shortId}:v${2}`,
          sourceRefs: [{ id: legacyV2Src.id, version: 2 }],
        },
        v2TargetMap,
      ),
    ).toBeNull()
    // 来源升级至第三版（新版本事件晚于旧驳回时间）-> 不受历史驳回阻塞，允许插入第三版建议
    await database.db
      .update(dreamSuggestions)
      .set({ createdAt: new Date(srcAtVer2!.updatedAt.getTime() - 10_000) })
      .where(eq(dreamSuggestions.fingerprint, legacyV2RejFp))
    await svc.update(consoleScope, legacyV2Src.shortId, { content: '升级后编辑至第三版。' })
    const [srcAtVer3] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, legacyV2Src.id))
    expect(srcAtVer3?.version).toBe(3)
    const ver3InsertedId = await insertDreamProposal(
      database.db,
      {
        ...baseUpdate,
        entryIds: [legacyV2Tgt.id],
        proposedTitle: legacyV2Tgt.title,
        proposedContent: '来源升三版后的新建议。',
        actionDiscriminator: `from:${legacyV2Src.shortId}:v${3}`,
        sourceRefs: [{ id: legacyV2Src.id, version: 3 }],
      },
      v2TargetMap,
    )
    expect(ver3InsertedId).toBeTruthy()

    // 8. 习惯簇归一化保留并去重已有簇外 sourceRefs：未漂移对照组可成功写入，漂移后拦截写入
    const extraTargetOk = (
      await svc.create(
        consoleScope,
        entryInput({ title: '簇外来源未漂移对照目标', content: '正文。', realms: ['work'] }),
      )
    ).entry
    const extraTargetDrift = (
      await svc.create(
        consoleScope,
        entryInput({ title: '簇外来源漂移拦截目标', content: '正文。', realms: ['work'] }),
      )
    ).entry
    const [extraTargetOkRow] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, extraTargetOk.id))
    const [extraTargetDriftRow] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, extraTargetDrift.id))
    const extraRefDoc = (
      await svc.create(
        consoleScope,
        entryInput({ title: '簇外引用正式记忆', content: '初始。', realms: ['work'] }),
      )
    ).entry
    const habPair = [truncEps[0]!, truncEps[1]!]
    const habWithExtraOk = filterHabitCrossProposals(
      [
        {
          ...baseUpdate,
          entryIds: [extraTargetOk.id],
          proposedContent: '含簇外来源未漂移修订。',
          sourceRefs: [{ id: extraRefDoc.id, version: 1 }],
        },
      ],
      new Map([
        [extraTargetOkRow!.id, extraTargetOkRow!],
        [habPair[0]!.id, habPair[0]!],
        [habPair[1]!.id, habPair[1]!],
      ]),
      ['work'],
      habitClusterDiscriminator(habPair),
      2,
      habPair,
    )
    expect(habWithExtraOk[0]?.sourceRefs?.map((r) => r.id).sort()).toEqual(
      [extraRefDoc.id, habPair[0]!.id, habPair[1]!.id].sort(),
    )
    const okExtraCommit = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [],
      proposals: habWithExtraOk,
      rowById: new Map([[extraTargetOk.id, { id: extraTargetOk.id, version: 1 }]]),
    })
    expect(okExtraCommit.insertedIds).toHaveLength(1)

    const habWithExtraDrift = filterHabitCrossProposals(
      [
        {
          ...baseUpdate,
          entryIds: [extraTargetDrift.id],
          proposedContent: '含簇外来源漂移修订。',
          sourceRefs: [{ id: extraRefDoc.id, version: 1 }],
        },
      ],
      new Map([
        [extraTargetDriftRow!.id, extraTargetDriftRow!],
        [habPair[0]!.id, habPair[0]!],
        [habPair[1]!.id, habPair[1]!],
      ]),
      ['work'],
      habitClusterDiscriminator(habPair),
      2,
      habPair,
    )
    await svc.update(consoleScope, extraRefDoc.shortId, { content: '簇外引用已漂移。' })
    const driftedExtraCommit = await commitDreamBatchProposalsAndWatermarks(database.db, {
      watermarkRows: [],
      proposals: habWithExtraDrift,
      rowById: new Map([[extraTargetDrift.id, { id: extraTargetDrift.id, version: 1 }]]),
    })
    expect(driftedExtraCommit.insertedIds).toHaveLength(0)
  })
})
