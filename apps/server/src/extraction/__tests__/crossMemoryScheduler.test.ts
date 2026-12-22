import { describe, expect, it } from 'vitest'

import {
  computeInitialStageFloors,
  CROSS_MEMORY_STAGE_ORDER,
  CrossMemoryBudgetScheduler,
  formatCrossMemoryScheduleLog,
  type CrossMemoryStageKind,
} from '../crossMemoryScheduler'

interface MockTask {
  kind: CrossMemoryStageKind
  label: string
}

function makeTasks(spec: Partial<Record<CrossMemoryStageKind, number>>): MockTask[] {
  const out: MockTask[] = []
  for (const kind of CROSS_MEMORY_STAGE_ORDER) {
    const count = spec[kind] ?? 0
    for (let i = 1; i <= count; i++) {
      out.push({ kind, label: `${kind}-${i}` })
    }
  }
  return out
}

describe('CrossMemoryBudgetScheduler 动态保底预算调度', () => {
  it('computeInitialStageFloors 按非空阶段预留保底（reconcile=2，其余=1），空阶段零占位且总保底不超 maxCalls', () => {
    // 全部 6 阶段非空、预算充足：1+1+2+1+1+1 = 7
    expect(
      computeInitialStageFloors(
        { cluster: 5, habit: 2, reconcile: 3, episode: 2, links: 4, boot_trim: 1 },
        12,
        true,
      ),
    ).toEqual({
      cluster: 1,
      habit: 1,
      reconcile: 2,
      episode: 1,
      links: 1,
      boot_trim: 1,
    })

    // 空阶段零占位
    expect(
      computeInitialStageFloors(
        { cluster: 4, habit: 0, reconcile: 0, episode: 2, links: 0, boot_trim: 1 },
        12,
        true,
      ),
    ).toEqual({
      cluster: 1,
      habit: 0,
      reconcile: 0,
      episode: 1,
      links: 0,
      boot_trim: 1,
    })

    // maxCalls=4 时前 3 阶段（1+1+2=4）拿满保底，后 3 阶段为 0
    expect(
      computeInitialStageFloors(
        { cluster: 3, habit: 1, reconcile: 2, episode: 1, links: 2, boot_trim: 1 },
        4,
        true,
      ),
    ).toEqual({
      cluster: 1,
      habit: 1,
      reconcile: 2,
      episode: 0,
      links: 0,
      boot_trim: 0,
    })

    // maxCalls=2 且 cluster/reconcile/links 非空：reconcile 需 2 放不下时跳过，余下 1 给 links，不浪费保底
    expect(
      computeInitialStageFloors(
        { cluster: 3, habit: 0, reconcile: 2, episode: 0, links: 2, boot_trim: 0 },
        2,
        true,
      ),
    ).toEqual({
      cluster: 1,
      habit: 0,
      reconcile: 0,
      episode: 0,
      links: 1,
      boot_trim: 0,
    })

    // 关闭动态保底时全部保底为 0
    expect(
      computeInitialStageFloors(
        { cluster: 3, habit: 1, reconcile: 2, episode: 1, links: 2, boot_trim: 1 },
        12,
        false,
      ),
    ).toEqual({
      cluster: 0,
      habit: 0,
      reconcile: 0,
      episode: 0,
      links: 0,
      boot_trim: 0,
    })
  })

  it('全库多阶段巡检防饿死：10 个 cluster 不饿死后续 5 阶段，剩余自由额度按原优先级分配', () => {
    const scheduler = new CrossMemoryBudgetScheduler(
      makeTasks({ cluster: 10, habit: 1, reconcile: 2, episode: 2, links: 3, boot_trim: 1 }),
      { maxCalls: 12, dynamicFloor: true },
    )
    const executed: string[] = []
    while (true) {
      const task = scheduler.pickNextTask()
      if (!task) break
      executed.push(task.label)
      scheduler.consumeCall(task.kind)
      if (task.kind === 'reconcile') {
        // 模拟 reconcile 有 2 条冲突，但此时自由额度已归零，仅允许跑第 1 条补丁
        expect(scheduler.canConsumeCall('reconcile')).toBe(true)
        scheduler.consumeCall('reconcile')
        expect(scheduler.canConsumeCall('reconcile')).toBe(false)
      }
      scheduler.finishTask(task.kind)
    }

    // 自由额度 12 - 7 = 5 全部分配给最高优先级的 cluster（共 6 个），随后其余 5 个阶段各执行 1 个
    expect(executed).toEqual([
      'cluster-1',
      'cluster-2',
      'cluster-3',
      'cluster-4',
      'cluster-5',
      'cluster-6',
      'habit-1',
      'reconcile-1',
      'episode-1',
      'links-1',
      'boot_trim-1',
    ])
    expect(scheduler.estimateRemainingTasks()).toBe(0)

    const summary = scheduler.summarize(false)
    expect(summary.callsUsed).toBe(12)
    expect(summary.executedTasks).toBe(11)
    expect(summary.skippedByBudget).toBe(8)
    expect(summary.skippedByCoverage).toBe(0)
    expect(summary.skippedByAbort).toBe(0)
    for (const stage of CROSS_MEMORY_STAGE_ORDER) {
      const s = summary.stages[stage]
      expect(s.executedTasks + s.skippedByCoverage + s.skippedByBudget + s.skippedByAbort).toBe(
        s.queued,
      )
    }
  })

  it('reconcile 第二次 patch 仅消耗自由额度；无冲突时未用完的保底即时回流给更高优先级待执行任务', () => {
    // 1. maxCalls=8（自由额度 1）：reconcile 允许跑满 2 次 patch，同时不挤占 episode/links/boot_trim
    const withFree = new CrossMemoryBudgetScheduler(
      makeTasks({ cluster: 1, habit: 1, reconcile: 1, episode: 1, links: 1, boot_trim: 1 }),
      { maxCalls: 8, dynamicFloor: true },
    )
    let reconcilePatches = 0
    while (true) {
      const task = withFree.pickNextTask()
      if (!task) break
      withFree.consumeCall(task.kind)
      if (task.kind === 'reconcile') {
        for (let p = 0; p < 2; p++) {
          if (withFree.canConsumeCall('reconcile')) {
            withFree.consumeCall('reconcile')
            reconcilePatches++
          }
        }
      }
      withFree.finishTask(task.kind)
    }
    expect(reconcilePatches).toBe(2)
    const freeSummary = withFree.summarize(false)
    expect(freeSummary.callsUsed).toBe(8)
    expect(freeSummary.stages.episode.executedTasks).toBe(1)
    expect(freeSummary.stages.links.executedTasks).toBe(1)
    expect(freeSummary.stages.boot_trim.executedTasks).toBe(1)

    // 2. reconcile 无冲突仅用 1 次调用时，多出的 1 次保底回流给等待中的高优先级 cluster
    const refund = new CrossMemoryBudgetScheduler(
      makeTasks({ cluster: 3, reconcile: 1, links: 1 }),
      { maxCalls: 4, dynamicFloor: true },
    )
    const ran: string[] = []
    while (true) {
      const task = refund.pickNextTask()
      if (!task) break
      ran.push(task.label)
      refund.consumeCall(task.kind)
      // reconcile 无冲突直接结束，不消费第 2 次调用
      refund.finishTask(task.kind)
    }
    // 初始保底 cluster:1, reconcile:2, links:1（自由=0）：cluster-1 -> reconcile-1(1调用,回流1) -> cluster-2 -> links-1
    expect(ran).toEqual(['cluster-1', 'reconcile-1', 'cluster-2', 'links-1'])
    expect(refund.summarize(false).callsUsed).toBe(4)
  })

  it('links 覆盖去重跳过：仍有后续 links 时保留保底，全部跳过时回流保底给高优先级任务', () => {
    // 场景 A：links-1 被覆盖跳过，links-2 仍必须保留保底不被 cluster-2 抢占
    const keepFloor = new CrossMemoryBudgetScheduler(makeTasks({ cluster: 3, links: 2 }), {
      maxCalls: 2,
      dynamicFloor: true,
    })
    const ranA: string[] = []
    while (true) {
      const task = keepFloor.pickNextTask()
      if (!task) break
      if (task.label === 'links-1') {
        keepFloor.markTaskSkippedByCoverage('links')
        continue
      }
      ranA.push(task.label)
      keepFloor.consumeCall(task.kind)
      keepFloor.finishTask(task.kind)
    }
    expect(ranA).toEqual(['cluster-1', 'links-2'])
    const sumA = keepFloor.summarize(false)
    expect(sumA.stages.links.skippedByCoverage).toBe(1)
    expect(sumA.stages.links.executedTasks).toBe(1)

    // 场景 B：唯一 links-1 被覆盖跳过，保底即时回流给 cluster-2
    const releaseFloor = new CrossMemoryBudgetScheduler(makeTasks({ cluster: 3, links: 1 }), {
      maxCalls: 2,
      dynamicFloor: true,
    })
    const ranB: string[] = []
    while (true) {
      const task = releaseFloor.pickNextTask()
      if (!task) break
      if (task.label === 'links-1') {
        releaseFloor.markTaskSkippedByCoverage('links')
        continue
      }
      ranB.push(task.label)
      releaseFloor.consumeCall(task.kind)
      releaseFloor.finishTask(task.kind)
    }
    expect(ranB).toEqual(['cluster-1', 'cluster-2'])
    expect(releaseFloor.summarize(false).stages.links.skippedByCoverage).toBe(1)
  })

  it('关闭动态保底（定向/强制重整）维持原线性顺序，且中止/熔断保持各阶段精确计数守恒', () => {
    const linear = new CrossMemoryBudgetScheduler(
      makeTasks({ cluster: 4, reconcile: 1, links: 2 }),
      { maxCalls: 3, dynamicFloor: false },
    )
    const ranLinear: string[] = []
    while (true) {
      const task = linear.pickNextTask()
      if (!task) break
      ranLinear.push(task.label)
      linear.consumeCall(task.kind)
      linear.finishTask(task.kind)
    }
    expect(ranLinear).toEqual(['cluster-1', 'cluster-2', 'cluster-3'])
    expect(linear.summarize(false).skippedByBudget).toBe(4)

    // 中止时已取出未调用任务与队列剩余任务均记入 skippedByAbort，日志仅包含非空阶段
    const aborted = new CrossMemoryBudgetScheduler(makeTasks({ cluster: 2, links: 2 }), {
      maxCalls: 4,
      dynamicFloor: true,
    })
    const first = aborted.pickNextTask()!
    aborted.consumeCall(first.kind)
    aborted.finishTask(first.kind)
    const second = aborted.pickNextTask()!
    aborted.recordAbortedTask(second.kind)

    const abortSum = aborted.summarize(true)
    expect(abortSum.executedTasks).toBe(1)
    expect(abortSum.skippedByAbort).toBe(3)
    expect(abortSum.skippedByBudget).toBe(0)
    const logObj = formatCrossMemoryScheduleLog(abortSum)
    expect(Object.keys(logObj.stages as Record<string, unknown>)).toEqual(['cluster', 'links'])
  })

  it('pruneStageByCoverage 及时清理已覆盖双链并释放保底，且进度估算 total 全程单调不反弹', () => {
    // 1. 复现：maxCalls=12，9 个 cluster 覆盖全部 18 个 links 后，reconcile 必须能用满第 2 次 patch
    const covered = new CrossMemoryBudgetScheduler(
      makeTasks({ cluster: 9, reconcile: 1, links: 18 }),
      { maxCalls: 12, dynamicFloor: true },
    )
    let reconcilePatches = 0
    while (true) {
      const task = covered.pickNextTask()
      if (!task) break
      covered.consumeCall(task.kind)
      if (task.kind === 'cluster') {
        // 第 9 个 cluster 完成后全部 18 个 links 均被覆盖，主动剪枝释放 links 保底
        if (task.label === 'cluster-9') {
          const pruned = covered.pruneStageByCoverage('links', () => true)
          expect(pruned).toBe(18)
        }
      } else if (task.kind === 'reconcile') {
        for (let p = 0; p < 2; p++) {
          if (covered.canConsumeCall('reconcile')) {
            covered.consumeCall('reconcile')
            reconcilePatches++
          }
        }
      }
      covered.finishTask(task.kind)
    }
    expect(reconcilePatches).toBe(2)
    const coveredSum = covered.summarize(false)
    expect(coveredSum.callsUsed).toBe(12)
    expect(coveredSum.stages.links.skippedByCoverage).toBe(18)
    expect(coveredSum.stages.reconcile.executedCalls).toBe(3)

    // 2. 仅覆盖部分 links 时保留保底，未覆盖项仍被执行
    const partialCover = new CrossMemoryBudgetScheduler(makeTasks({ cluster: 3, links: 2 }), {
      maxCalls: 2,
      dynamicFloor: true,
    })
    const partialRan: string[] = []
    while (true) {
      const task = partialCover.pickNextTask()
      if (!task) break
      partialRan.push(task.label)
      partialCover.consumeCall(task.kind)
      if (task.label === 'cluster-1') {
        expect(partialCover.pruneStageByCoverage('links', (t) => t.label === 'links-1')).toBe(1)
      }
      partialCover.finishTask(task.kind)
    }
    expect(partialRan).toEqual(['cluster-1', 'links-2'])

    // 3. 进度 total 单调性校验：maxCalls=4，cluster 3 + reconcile 1(无冲突) + links 1
    //    此前 0/4 -> 1/4 -> 1/3 -> 2/4 的反弹必须消失，全程单调不升且收尾收敛至 processed===total
    const mono = new CrossMemoryBudgetScheduler(makeTasks({ cluster: 3, reconcile: 1, links: 1 }), {
      maxCalls: 4,
      dynamicFloor: true,
    })
    const ticks: Array<[number, number]> = []
    while (true) {
      const task = mono.pickNextTask()
      if (!task) break
      ticks.push([mono.completedTasks, mono.completedTasks + 1 + mono.estimateRemainingTasks(1)])
      mono.consumeCall(task.kind)
      mono.finishTask(task.kind)
      ticks.push([mono.completedTasks, mono.completedTasks + mono.estimateRemainingTasks(0)])
    }
    expect(ticks).toEqual([
      [0, 4],
      [1, 4],
      [1, 4],
      [2, 4],
      [2, 4],
      [3, 4],
      [3, 4],
      [4, 4],
    ])
    for (let i = 1; i < ticks.length; i++) {
      expect(ticks[i]![1]).toBeLessThanOrEqual(ticks[i - 1]![1])
      expect(ticks[i]![0]).toBeLessThanOrEqual(ticks[i]![1])
    }
  })
})
