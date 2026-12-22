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
  failCancelAfterCommit?: boolean
  failFindJobsTimes?: number
  onFindJobs?: () => Promise<void> | void
  onUpsert?: () => Promise<void> | void
}) {
  let seq = 0
  let upsertFailsLeft = options?.failUpsertTimes ?? 0
  let cancelFailsLeft = options?.failCancelTimes ?? 0
  let findFailsLeft = options?.failFindJobsTimes ?? 0
  const jobs = new Map<string, MockJob>()
  const upsertCalls: number[] = []
  const cancelCalls: string[][] = []

  const boss = {
    async findJobs(
      _name: string,
      opts?: { id?: string; queued?: boolean; limit?: number; after?: string },
    ) {
      await options?.onFindJobs?.()
      if (findFailsLeft > 0) {
        findFailsLeft -= 1
        throw new Error('transient findJobs failure')
      }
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
      await options?.onUpsert?.()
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
        if (options?.failCancelAfterCommit) {
          for (const id of ids) {
            const hit = jobs.get(id)
            if (hit && (hit.state === 'created' || hit.state === 'retry')) {
              hit.state = 'cancelled'
            }
          }
        }
        throw new Error('transient cancel failure')
      }
      const settled: string[] = []
      for (const id of ids) {
        const hit = jobs.get(id)
        if (hit && (hit.state === 'created' || hit.state === 'retry')) {
          hit.state = 'cancelled'
          settled.push(id)
        }
      }
      return { jobs: ids, requested: ids.length, affected: settled.length, settled }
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

    expect(await ctrl.enqueueWithStatus({ total: 10, model: 'm1' })).toBe('enqueued')
    expect(mock.jobs.size).toBe(1)

    fakeNow += 20_000
    expect(await ctrl.enqueueWithStatus({ total: 10, model: 'm1' })).toBe('already_running')
    expect(mock.jobs.size).toBe(1)
    expect(mock.upsertCalls.length).toBe(1)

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

  it('清库后首次补齐入队瞬时失败时自动退避重试，新配置独立拥有完整重试预算', async () => {
    const mock = createMockBoss({ failUpsertTimes: 3 })
    const stop = new AbortController()
    const ctrl = createBackfillController({
      boss: mock.boss,
      db: {} as Db,
      masterKey: null,
      stopSignal: stop.signal,
      requeueDrifted: async () => undefined,
      trackIdSet: (set, id) => set.add(id),
      waitBriefly: async () => undefined,
      retryDelaysMs: [10, 10],
    })

    // seq=1 首次失败 + 耗尽全部 2 次重试（共 3 次 upsert 均失败）
    await ctrl.applyTransition({
      seq: 1,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(mock.upsertCalls.length).toBe(3)
    expect(mock.jobs.size).toBe(0)

    // seq=2 新配置到来，独立重置预算并成功入队
    await ctrl.applyTransition({
      seq: 2,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })
    expect(mock.jobs.size).toBe(1)
    stop.abort()
  })

  it('旧任务超时退出后的收尾补跑若入队瞬时失败，须进入退避重试绝不永久漏补齐', async () => {
    const mock = createMockBoss({ failUpsertTimes: 0 })
    const stop = new AbortController()
    const oldRunGate: {
      started: (() => void) | null
      release: (() => void) | null
    } = { started: null, release: null }
    const oldRunStarted = new Promise<void>((resolve) => {
      oldRunGate.started = resolve
    })
    let failNextUpsert = false
    const rawBoss = mock.boss as unknown as {
      upsert: () => Promise<{ jobs: string[]; updated: number; inserted: number }>
    }
    const origUpsert = rawBoss.upsert.bind(rawBoss)
    rawBoss.upsert = async () => {
      if (failNextUpsert) {
        failNextUpsert = false
        throw new Error('transient follow-up upsert failure')
      }
      return origUpsert()
    }

    const ctrl = createBackfillController({
      boss: mock.boss,
      db: {} as Db,
      masterKey: null,
      stopSignal: stop.signal,
      requeueDrifted: async () => undefined,
      trackIdSet: (set, id) => set.add(id),
      // 模拟旧任务退出慢于 waitBriefly 等待上限
      waitBriefly: async () => undefined,
      retryDelaysMs: [15, 30],
      runBackfill: async () => {
        oldRunGate.started?.()
        await new Promise<void>((resolve) => {
          oldRunGate.release = resolve
        })
        return 0
      },
    })

    expect(await ctrl.enqueueWithStatus({ total: 1, model: 'old' })).toBe('enqueued')
    mock.jobs.get('job-1')!.state = 'active'
    const oldHandle = ctrl.handleJob({ id: 'job-1' })
    await oldRunStarted

    // 新配置提交：旧任务仍在运行，登记 rescanRequested；放行旧任务时模拟收尾入队失败 1 次
    await ctrl.applyTransition({
      seq: 2,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })
    failNextUpsert = true
    oldRunGate.release?.()
    await oldHandle
    mock.jobs.get('job-1')!.state = 'completed'

    // 收尾补跑失败后由退避重试自动补回新任务 job-2
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(mock.jobs.get('job-2')?.state).toBe('created')
    stop.abort()
  })

  it('延迟重试持续投递失败时，补偿重扫严格受重试上限约束，不会无限循环', async () => {
    const mock = createMockBoss()
    const stop = new AbortController()
    let runCount = 0
    const ctrl = createBackfillController({
      boss: mock.boss,
      db: {} as Db,
      masterKey: null,
      stopSignal: stop.signal,
      requeueDrifted: async () => {
        throw new Error('persistent embed-entry upsert failure')
      },
      trackIdSet: (set, id) => set.add(id),
      waitBriefly: async () => undefined,
      retryDelaysMs: [10, 10],
      runBackfill: async (_db, _mk, _sig, _onProg, _jobId, cbs) => {
        runCount += 1
        await cbs?.onStaleSkipped?.(['e-1'])
        return 0
      },
    })

    // 首次执行 + 最多 2 次补偿重扫 = 最多 3 次运行，之后必须停止
    expect(await ctrl.enqueueWithStatus({ total: 1, model: 'm1' })).toBe('enqueued')
    mock.jobs.get('job-1')!.state = 'active'
    await ctrl.handleJob({ id: 'job-1' })
    mock.jobs.get('job-1')!.state = 'completed'

    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25))
      const created = [...mock.jobs.values()].find((j) => j.state === 'created')
      if (created) {
        created.state = 'active'
        await ctrl.handleJob({ id: created.id })
        created.state = 'completed'
      }
    }

    expect(runCount).toBe(3)
    expect(ctrl.getState().lastDeferredCount).toBeUndefined()
    stop.abort()
  })

  it('已排入锁等待队列的旧重试回调在 cancel 之后失效，不会重新启动任务', async () => {
    const gate: {
      pauseSecondUpsert: boolean
      notifyEntered: (() => void) | null
      release: (() => void) | null
    } = { pauseSecondUpsert: false, notifyEntered: null, release: null }
    const secondUpsertEntered = new Promise<void>((resolve) => {
      gate.notifyEntered = resolve
    })
    const secondUpsertGate = new Promise<void>((resolve) => {
      gate.release = resolve
    })

    const mock = createMockBoss({
      failUpsertTimes: 1,
      onUpsert: async () => {
        if (gate.pauseSecondUpsert) {
          gate.pauseSecondUpsert = false
          gate.notifyEntered?.()
          await secondUpsertGate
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
      retryDelaysMs: [20],
    })

    // 1. 首次入队失败，挂载 20ms 重试定时器
    await ctrl.applyTransition({
      seq: 1,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })

    // 2. 手动入队持锁，随后用户 cancel 排队，等待 20ms 定时器到期排入锁队列
    gate.pauseSecondUpsert = true
    const manualPromise = ctrl.enqueueWithStatus({ total: 1, model: 'm1' })
    await secondUpsertEntered
    const cancelPromise = ctrl.cancel()
    await new Promise((resolve) => setTimeout(resolve, 35))

    // 3. 放行手动入队：手动入队成功 -> cancel 取消 -> 旧重试回调因代际令牌失效直接跳过
    gate.release?.()
    expect(await manualPromise).toBe('enqueued')
    expect(await cancelPromise).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect([...mock.jobs.values()].filter((j) => j.state === 'created')).toHaveLength(0)
    expect(mock.jobs.get('job-1')?.state).toBe('cancelled')
    stop.abort()
  })

  it('取消在库内已生效但响应异常时，后续切换不误信快速分支并重建新补齐任务', async () => {
    const mock = createMockBoss({ failCancelTimes: 1, failCancelAfterCommit: true })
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

    expect(await ctrl.enqueueWithStatus({ total: 1, model: 'old' })).toBe('enqueued')
    expect(mock.jobs.get('job-1')?.state).toBe('created')

    // seq=2 切换新模型：cancel 在 DB 内实际取消了 job-1 但抛异常；随后入队必须核实状态并新建 job-2
    await ctrl.applyTransition({
      seq: 2,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })
    expect(mock.jobs.get('job-1')?.state).toBe('cancelled')
    expect(mock.jobs.get('job-2')?.state).toBe('created')
    stop.abort()
  })

  it('看门狗查询瞬时异常时不清空 pending 误显空闲，并在恢复后持续续期', async () => {
    const mock = createMockBoss({ failFindJobsTimes: 1 })
    const stop = new AbortController()
    const ctrl = createBackfillController({
      boss: mock.boss,
      db: {} as Db,
      masterKey: null,
      stopSignal: stop.signal,
      requeueDrifted: async () => undefined,
      trackIdSet: (set, id) => set.add(id),
      waitBriefly: async () => undefined,
      pendingWatchdogMs: 15,
      pendingWatchdogRetryMs: 15,
    })

    expect(await ctrl.enqueueWithStatus({ total: 1, model: 'm1' })).toBe('enqueued')
    await new Promise((resolve) => setTimeout(resolve, 55))
    expect(ctrl.getState().running).toBe(true)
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

    expect(await ctrl.enqueueWithStatus({ total: 1, model: 'old' })).toBe('enqueued')
    expect(mock.jobs.get('job-1')?.state).toBe('created')

    await ctrl.applyTransition({
      seq: 2,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })
    expect(mock.jobs.get('job-1')?.state).toBe('created')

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

    const cancelPromise = ctrl.cancel()
    await findEntered
    const handlePromise = ctrl.handleJob({ id: 'job-1' })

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

  it('待触发的补齐重试期间保存无关对话模型配置，不得丢失待执行重试且保留补偿上限', async () => {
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
      retryDelaysMs: [25, 40],
    })

    // 1. 清库切换首次入队失败，挂载 25ms 重试
    await ctrl.applyTransition({
      seq: 1,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })
    expect(mock.jobs.size).toBe(0)

    // 2. 重试到期前插入一次仅改对话模型的无关保存通知（embeddingActive=true, cancelRunning=false, triggerBackfill=false）
    await ctrl.applyTransition({
      seq: 2,
      cancelRunning: false,
      triggerBackfill: false,
      embeddingActive: true,
    })

    // 3. 迁移后的重试到期仍须成功补齐入队
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(mock.jobs.size).toBe(1)
    stop.abort()
  })

  it('补偿任务已入队或执行期间保存无关配置，不得重置补偿重试计数突破上限', async () => {
    const mock = createMockBoss()
    const stop = new AbortController()
    let runCount = 0
    let seq = 1
    const ctrl = createBackfillController({
      boss: mock.boss,
      db: {} as Db,
      masterKey: null,
      stopSignal: stop.signal,
      requeueDrifted: async () => {
        throw new Error('persistent embed-entry upsert failure')
      },
      trackIdSet: (set, id) => set.add(id),
      waitBriefly: async () => undefined,
      retryDelaysMs: [10, 10],
      runBackfill: async (_db, _mk, _sig, _onProg, _jobId, cbs) => {
        runCount += 1
        // 每次执行期间都模拟一次无关对话模型配置保存，推进 latestConfigSeq
        await ctrl.applyTransition({
          seq: ++seq,
          cancelRunning: false,
          triggerBackfill: false,
          embeddingActive: true,
        })
        await cbs?.onStaleSkipped?.(['e-1'])
        return 0
      },
    })

    expect(await ctrl.enqueueWithStatus({ total: 1, model: 'm1' })).toBe('enqueued')
    mock.jobs.get('job-1')!.state = 'active'
    await ctrl.handleJob({ id: 'job-1' })
    mock.jobs.get('job-1')!.state = 'completed'

    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25))
      const created = [...mock.jobs.values()].find((j) => j.state === 'created')
      if (created) {
        // 已入队但尚未执行前再模拟一次无关保存
        await ctrl.applyTransition({
          seq: ++seq,
          cancelRunning: false,
          triggerBackfill: false,
          embeddingActive: true,
        })
        created.state = 'active'
        await ctrl.handleJob({ id: created.id })
        created.state = 'completed'
      }
    }

    // 首次执行 + 最多 2 次补偿 = 严格 3 次，无关配置保存不得突破上限
    expect(runCount).toBe(3)
    stop.abort()
  })

  it('旧模型耗尽重试预算后，若 seq=3 无关保存先于 seq=2 新模型切换到达，新模型仍独立获得完整重试与补偿预算', async () => {
    // 场景 A：新模型首次入队瞬时失败，随后恢复
    const mockA = createMockBoss({ failUpsertTimes: 4 })
    const stopA = new AbortController()
    const ctrlA = createBackfillController({
      boss: mockA.boss,
      db: {} as Db,
      masterKey: null,
      stopSignal: stopA.signal,
      requeueDrifted: async () => undefined,
      trackIdSet: (set, id) => set.add(id),
      waitBriefly: async () => undefined,
      retryDelaysMs: [10, 10],
    })

    // 1. seq=1 耗尽首次 + 2 次重试（前 3 次 upsert 均失败）
    await ctrlA.applyTransition({
      seq: 1,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(mockA.upsertCalls.length).toBe(3)
    expect(mockA.jobs.size).toBe(0)

    // 2. seq=3 无关对话配置保存先于 seq=2 到达
    await ctrlA.applyTransition({
      seq: 3,
      cancelRunning: false,
      triggerBackfill: false,
      embeddingActive: true,
    })

    // 3. seq=2 真实嵌入切换迟到：首次入队失败（第 4 次），须使用独立重置的预算在第 5 次成功入队
    await ctrlA.applyTransition({
      seq: 2,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(mockA.jobs.size).toBe(1)
    stopA.abort()

    // 场景 B：旧模型耗尽补偿预算后，seq=3 无关保存先到、seq=2 新模型切换后到，新模型仍享完整补偿次数
    const mockB = createMockBoss()
    const stopB = new AbortController()
    let runsB = 0
    const ctrlB = createBackfillController({
      boss: mockB.boss,
      db: {} as Db,
      masterKey: null,
      stopSignal: stopB.signal,
      requeueDrifted: async () => {
        throw new Error('persistent embed-entry upsert failure')
      },
      trackIdSet: (set, id) => set.add(id),
      waitBriefly: async () => undefined,
      retryDelaysMs: [10, 10],
      runBackfill: async (_db, _mk, _sig, _onProg, _jobId, cbs) => {
        runsB += 1
        await cbs?.onStaleSkipped?.(['e-1'])
        return 0
      },
    })

    // seq=1 耗尽 1 + 2 = 3 次执行
    await ctrlB.applyTransition({
      seq: 1,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25))
      const created = [...mockB.jobs.values()].find((j) => j.state === 'created')
      if (created) {
        created.state = 'active'
        await ctrlB.handleJob({ id: created.id })
        created.state = 'completed'
      }
    }
    expect(runsB).toBe(3)

    // seq=3 无关保存先到，seq=2 新模型切换后到
    await ctrlB.applyTransition({
      seq: 3,
      cancelRunning: false,
      triggerBackfill: false,
      embeddingActive: true,
    })
    await ctrlB.applyTransition({
      seq: 2,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25))
      const created = [...mockB.jobs.values()].find((j) => j.state === 'created')
      if (created) {
        created.state = 'active'
        await ctrlB.handleJob({ id: created.id })
        created.state = 'completed'
      }
    }
    // seq=2 独立获得完整 1 + 2 = 3 次执行，合计 6 次
    expect(runsB).toBe(6)
    stopB.abort()
  })

  it('配置过渡等待旧任务退出期间用户显式取消，过渡恢复后不得再次创建新任务', async () => {
    const mock = createMockBoss()
    const stop = new AbortController()
    const oldRunGate: {
      started: (() => void) | null
      release: (() => void) | null
    } = { started: null, release: null }
    const oldRunStarted = new Promise<void>((resolve) => {
      oldRunGate.started = resolve
    })
    const waitGate: {
      entered: (() => void) | null
      release: (() => void) | null
    } = { entered: null, release: null }
    const waitEntered = new Promise<void>((resolve) => {
      waitGate.entered = resolve
    })
    let pauseFirstWait = true

    const ctrl = createBackfillController({
      boss: mock.boss,
      db: {} as Db,
      masterKey: null,
      stopSignal: stop.signal,
      requeueDrifted: async () => undefined,
      trackIdSet: (set, id) => set.add(id),
      waitBriefly: async (promise) => {
        if (pauseFirstWait) {
          pauseFirstWait = false
          waitGate.entered?.()
          await new Promise<void>((resolve) => {
            waitGate.release = resolve
          })
        }
        await promise?.catch(() => undefined)
      },
      runBackfill: async () => {
        oldRunGate.started?.()
        await new Promise<void>((resolve) => {
          oldRunGate.release = resolve
        })
        return 0
      },
    })

    expect(await ctrl.enqueueWithStatus({ total: 1, model: 'old' })).toBe('enqueued')
    mock.jobs.get('job-1')!.state = 'active'
    const oldHandle = ctrl.handleJob({ id: 'job-1' })
    await oldRunStarted

    // 1. 模型切换发出中止并进入 waitBriefly
    const transitionPromise = ctrl.applyTransition({
      seq: 2,
      cancelRunning: true,
      triggerBackfill: true,
      embeddingActive: true,
    })
    await waitEntered

    // 2. 等待期间用户显式调用 cancel()，放行旧任务退出
    const userCancelPromise = ctrl.cancel()
    oldRunGate.release?.()
    await oldHandle
    mock.jobs.get('job-1')!.state = 'completed'
    expect(await userCancelPromise).toBe(true)

    // 3. 放行过渡第二段锁：因观察到用户取消代际变化，不得新建 job-2
    waitGate.release?.()
    await transitionPromise
    expect(mock.jobs.size).toBe(1)
    expect(ctrl.getState().running).toBe(false)
    stop.abort()
  })

  it('取消结果不确定时 isDefinitelyRunning 为 false，手动触发不短路并核实重建新任务', async () => {
    const mock = createMockBoss({ failCancelTimes: 1, failCancelAfterCommit: true })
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
    expect(ctrl.isDefinitelyRunning()).toBe(true)

    // cancel 在 DB 已生效但响应抛错：isDefinitelyRunning 须转为 false，避免路由层错误短路
    expect(await ctrl.cancel()).toBe(false)
    expect(ctrl.isDefinitelyRunning()).toBe(false)
    expect(await ctrl.enqueueWithStatus({ total: 1, model: 'm1' })).toBe('enqueued')
    expect(mock.jobs.get('job-1')?.state).toBe('cancelled')
    expect(mock.jobs.get('job-2')?.state).toBe('created')
    stop.abort()
  })
})
