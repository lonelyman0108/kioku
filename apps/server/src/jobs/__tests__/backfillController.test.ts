import type { PgBoss } from 'pg-boss'
import { describe, expect, it } from 'vitest'

import type { Db } from '../../db/client'
import { createBackfillController } from '../backfillController'

interface MockJob {
  id: string
  state: 'created' | 'retry' | 'active' | 'completed' | 'cancelled' | 'failed'
}

function createMockBoss() {
  let seq = 0
  const jobs = new Map<string, MockJob>()
  const upsertCalls: number[] = []
  const cancelCalls: string[][] = []

  const boss = {
    async findJobs(_name: string, opts?: { id?: string; queued?: boolean; limit?: number }) {
      if (opts?.id) {
        const hit = jobs.get(opts.id)
        return hit ? [hit] : []
      }
      if (opts?.queued) {
        return [...jobs.values()].filter((j) => j.state === 'created' || j.state === 'retry')
      }
      return [...jobs.values()]
    },
    async upsert() {
      upsertCalls.push(Date.now())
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

describe('createBackfillController pending 窗口过期去重与配置序号协调', () => {
  it('15 秒 pending 窗口过期后再次入队复用既有等待任务，且 cancel 彻底取消不会漏项', async () => {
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

    // 再过 20 秒并模拟进程外部残留另一 created 任务后调用 cancel：须全部取消并标记 cancelled
    fakeNow += 20_000
    mock.jobs.set('job-external', { id: 'job-external', state: 'created' })
    expect(await ctrl.cancel()).toBe(true)
    expect(mock.jobs.get('job-1')?.state).toBe('cancelled')
    expect(mock.jobs.get('job-external')?.state).toBe('cancelled')
    expect(ctrl.getState().lastOutcome).toBe('cancelled')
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

    // seq=2（B → C 兼容，无需清库）先到达
    await ctrl.applyTransition({
      seq: 2,
      cancelRunning: false,
      triggerBackfill: false,
      embeddingActive: true,
    })
    expect(mock.jobs.size).toBe(0)

    // seq=1（A → B 不兼容已清库，需要补齐）随后到达：仍须为当前生效配置 C 启动补齐
    await ctrl.applyTransition({
      seq: 1,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })
    expect(mock.jobs.size).toBe(1)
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
  })
})
