import type { PgBoss } from 'pg-boss'
import { describe, expect, it } from 'vitest'

import type { Db } from '../../db/client'
import { createBackfillController } from '../backfillController'

interface MockJob {
  id: string
  state: 'created' | 'retry' | 'active' | 'completed' | 'cancelled' | 'failed'
}

function createMockBoss(options?: {
  failUpsertTimes?: number
  failCancelTimes?: number
  onFindJobs?: () => Promise<void> | void
}) {
  let seq = 0
  let upsertFailsLeft = options?.failUpsertTimes ?? 0
  let cancelFailsLeft = options?.failCancelTimes ?? 0
  const jobs = new Map<string, MockJob>()
  const upsertCalls: number[] = []
  const cancelCalls: string[][] = []

  const boss = {
    async findJobs(
      _name: string,
      opts?: { id?: string; queued?: boolean; limit?: number; after?: string },
    ) {
      await options?.onFindJobs?.()
      if (opts?.id) {
        const hit = jobs.get(opts.id)
        return hit ? [hit] : []
      }
      let list = [...jobs.values()]
      if (opts?.queued) {
        list = list.filter((j) => j.state === 'created' || j.state === 'retry')
      }
      if (opts?.after) {
        const idx = list.findIndex((j) => j.id === opts.after)
        list = idx >= 0 ? list.slice(idx + 1) : []
      }
      if (opts?.limit !== undefined) {
        list = list.slice(0, opts.limit)
      }
      return list
    },
    async upsert() {
      upsertCalls.push(Date.now())
      if (upsertFailsLeft > 0) {
        upsertFailsLeft -= 1
        throw new Error('transient pg-boss failure')
      }
      const existing = [...jobs.values()].find((j) => j.state === 'created')
      if (existing) {
        return { jobs: [existing.id], updated: 1, inserted: 0 }
      }
      const id = `job-${++seq}`
      jobs.set(id, { id, state: 'created' })
      return { jobs: [id], updated: 0, inserted: 1 }
    },
    async cancel(_name: string, idOrIds: string | string[]) {
      const ids = Array.isArray(idOrIds) ? idOrIds : [idOrIds]
      cancelCalls.push(ids)
      if (cancelFailsLeft > 0) {
        cancelFailsLeft -= 1
        throw new Error('transient cancel failure')
      }
      for (const id of ids) {
        const hit = jobs.get(id)
        if (hit && (hit.state === 'created' || hit.state === 'retry')) {
          hit.state = 'cancelled'
        }
      }
    },
  }

  return { boss: boss as unknown as PgBoss, jobs, upsertCalls, cancelCalls }
}

describe('createBackfillController pending 窗口过期去重、取消竞态与配置序号协调', () => {
  it('15 秒 pending 窗口过期后再次入队复用既有等待任务，且 cancel 分页全量取消超 20 条等待任务', async () => {
    let fakeNow = 1_000_000
    const mock = createMockBoss()
    const stop = new AbortController()
    const ctrl = createBackfillController({
      boss: mock.boss,
      db: {} as Db,
      masterKey: null,
      stopSignal: stop.signal,
      requeueDrifted: async () => undefined,
      trackIdSet: (set, id) => set.add(id),
      waitBriefly: async () => undefined,
      now: () => fakeNow,
    })

    // 首次入队创建 job-1
    expect(await ctrl.enqueueWithStatus({ total: 10, model: 'm1' })).toBe('enqueued')
    expect(mock.jobs.size).toBe(1)

    // 超过 15 秒窗口后 job-1 仍处于 created 等待态：二次入队应核实状态并返回 already_running，绝不新建 job-2
    fakeNow += 20_000
    expect(await ctrl.enqueueWithStatus({ total: 10, model: 'm1' })).toBe('already_running')
    expect(mock.jobs.size).toBe(1)
    expect(mock.upsertCalls.length).toBe(1)

    // 注入 24 条遗留等待任务（合计 25 条，超过单页 20 条上限），验证 cancel 分页全部取消
    for (let i = 1; i <= 24; i++) {
      mock.jobs.set(`job-legacy-${i}`, { id: `job-legacy-${i}`, state: 'created' })
    }
    expect(await ctrl.cancel()).toBe(true)
    for (const job of mock.jobs.values()) {
      expect(job.state).toBe('cancelled')
    }
    expect(ctrl.getState().lastOutcome).toBe('cancelled')
    stop.abort()
  })

  it('清库后首次补齐入队瞬时失败时自动退避重试，绝不因提前推进序号而永久漏补齐', async () => {
    const mock = createMockBoss({ failUpsertTimes: 1 })
    const stop = new AbortController()
    const ctrl = createBackfillController({
      boss: mock.boss,
      db: {} as Db,
      masterKey: null,
      stopSignal: stop.signal,
      requeueDrifted: async () => undefined,
      trackIdSet: (set, id) => set.add(id),
      waitBriefly: async () => undefined,
      retryDelaysMs: [15, 30],
    })

    await ctrl.applyTransition({
      seq: 2,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })
    expect(mock.jobs.size).toBe(0)

    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(mock.jobs.size).toBe(1)
    expect(mock.upsertCalls.length).toBe(2)
    stop.abort()
  })

  it('取消等待任务失败后复用原任务 ID 时，不误杀该任务且同步更新所属配置序号', async () => {
    const mock = createMockBoss({ failCancelTimes: 1 })
    const stop = new AbortController()
    const ctrl = createBackfillController({
      boss: mock.boss,
      db: {} as Db,
      masterKey: null,
      stopSignal: stop.signal,
      requeueDrifted: async () => undefined,
      trackIdSet: (set, id) => set.add(id),
      waitBriefly: async () => undefined,
    })

    // 1. 原任务 job-1 处于 created
    expect(await ctrl.enqueueWithStatus({ total: 1, model: 'old' })).toBe('enqueued')
    expect(mock.jobs.get('job-1')?.state).toBe('created')

    // 2. seq=2 切换新模型时 cancel 失败，随后复用 job-1
    await ctrl.applyTransition({
      seq: 2,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })
    expect(mock.jobs.get('job-1')?.state).toBe('created')

    // 3. 滞后停用 seq=1 不得取消被 seq=2 复用的 job-1
    await ctrl.applyTransition({
      seq: 1,
      cancelRunning: true,
      triggerBackfill: false,
      embeddingActive: false,
    })
    expect(mock.jobs.get('job-1')?.state).toBe('created')
    stop.abort()
  })

  it('取消等待 findJobs 期间收到 handleJob 领取时串行互斥，不会重复记录或漏中止', async () => {
    const gate: {
      pauseOnce: boolean
      notifyEntered: (() => void) | null
      release: (() => void) | null
    } = { pauseOnce: true, notifyEntered: null, release: null }
    const findEntered = new Promise<void>((resolve) => {
      gate.notifyEntered = resolve
    })
    const findGate = new Promise<void>((resolve) => {
      gate.release = resolve
    })

    const mock = createMockBoss({
      onFindJobs: async () => {
        if (gate.pauseOnce) {
          gate.pauseOnce = false
          gate.notifyEntered?.()
          await findGate
        }
      },
    })
    const stop = new AbortController()
    const ctrl = createBackfillController({
      boss: mock.boss,
      db: {} as Db,
      masterKey: null,
      stopSignal: stop.signal,
      requeueDrifted: async () => undefined,
      trackIdSet: (set, id) => set.add(id),
      waitBriefly: async () => undefined,
    })

    expect(await ctrl.enqueueWithStatus({ total: 1, model: 'm1' })).toBe('enqueued')

    // 发起 cancel 并在 findJobs 处暂停，期间模拟 worker 试图领取 job-1
    const cancelPromise = ctrl.cancel()
    await findEntered
    const handlePromise = ctrl.handleJob({ id: 'job-1' })

    // 放行 cancel：先完成取消并登记 cancelledIds，随后 handleJob 进入锁看到已取消直接跳过
    gate.release?.()
    expect(await cancelPromise).toBe(true)
    await handlePromise

    const state = ctrl.getState()
    expect(state.recentRuns).toHaveLength(1)
    expect(state.recentRuns?.[0]?.outcome).toBe('cancelled')
    stop.abort()
  })

  it('先收到 B → C 兼容切换（seq=2）再收到滞后 A → B 清库通知（seq=1）时仍按最新配置触发补齐', async () => {
    const mock = createMockBoss()
    const stop = new AbortController()
    const ctrl = createBackfillController({
      boss: mock.boss,
      db: {} as Db,
      masterKey: null,
      stopSignal: stop.signal,
      requeueDrifted: async () => undefined,
      trackIdSet: (set, id) => set.add(id),
      waitBriefly: async () => undefined,
    })

    await ctrl.applyTransition({
      seq: 2,
      cancelRunning: false,
      triggerBackfill: false,
      embeddingActive: true,
    })
    expect(mock.jobs.size).toBe(0)

    await ctrl.applyTransition({
      seq: 1,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })
    expect(mock.jobs.size).toBe(1)
    stop.abort()
  })

  it('先收到停用（seq=2）再收到滞后启用通知（seq=1）时不触发无效补齐', async () => {
    const mock = createMockBoss()
    const stop = new AbortController()
    const ctrl = createBackfillController({
      boss: mock.boss,
      db: {} as Db,
      masterKey: null,
      stopSignal: stop.signal,
      requeueDrifted: async () => undefined,
      trackIdSet: (set, id) => set.add(id),
      waitBriefly: async () => undefined,
    })

    await ctrl.applyTransition({
      seq: 2,
      cancelRunning: true,
      triggerBackfill: false,
      embeddingActive: false,
    })
    await ctrl.applyTransition({
      seq: 1,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })
    expect(mock.jobs.size).toBe(0)
    stop.abort()
  })
})
