import type { EmbeddingBackfillRunSummary, EmbeddingBackfillState } from '@kioku/contracts'
import type { PgBoss } from 'pg-boss'

import type { MasterKey } from '../crypto/keyring'
import { loggableError, type Db } from '../db/client'
import type { EmbeddingTransitionNotice } from '../embedding/catalogTransition'
import { runBackfillEmbeddings } from '../embedding/jobs'

export const EMBED_BACKFILL_QUEUE = 'embed-backfill'
const RECENT_BACKFILL_RUNS_LIMIT = 20
const BACKFILL_PENDING_WINDOW_MS = 15_000
const BACKFILL_PENDING_WATCHDOG_MS = 10_000
const BACKFILL_PENDING_WATCHDOG_RETRY_MS = 3_000
const QUEUED_SCAN_LIMIT = 20
const BACKFILL_RETRY_DELAYS_MS = [2_000, 6_000, 15_000, 30_000] as const

export type BackfillEnqueueStatus = 'enqueued' | 'already_running' | 'failed'
type RetryReason = 'enqueue' | 'requeue'

export interface BackfillEnqueueOptions {
  total?: number | undefined
  model?: string | null | undefined
  rescanOnConflict?: boolean | undefined
}

export interface BackfillController {
  enqueue(options?: BackfillEnqueueOptions): Promise<boolean>
  enqueueWithStatus(options?: BackfillEnqueueOptions): Promise<BackfillEnqueueStatus>
  applyTransition(notice: EmbeddingTransitionNotice): Promise<void>
  isDefinitelyRunning(): boolean
  getState(): EmbeddingBackfillState
  cancel(): Promise<boolean>
  handleJob(job: { id: string } | undefined): Promise<void>
}

interface CancelResponseShape {
  affected?: unknown
  settled?: unknown
}

function extractDeliveredIds(err: unknown): readonly string[] {
  if (!err || typeof err !== 'object') return []
  const delivered = (err as { deliveredIds?: unknown }).deliveredIds
  if (!Array.isArray(delivered)) return []
  return delivered.filter((item): item is string => typeof item === 'string')
}

export function createBackfillController(deps: {
  boss: PgBoss
  db: Db
  masterKey: MasterKey | null
  stopSignal: AbortSignal
  requeueDrifted: (entryIds: readonly string[]) => Promise<void>
  onEntriesCommitted?: ((entryIds: readonly string[]) => void) | undefined
  trackIdSet: (set: Set<string>, id: string) => void
  waitBriefly: (promise: Promise<void> | null, ms?: number) => Promise<void>
  now?: (() => number) | undefined
  retryDelaysMs?: readonly number[] | undefined
  pendingWatchdogMs?: number | undefined
  pendingWatchdogRetryMs?: number | undefined
  runBackfill?: typeof runBackfillEmbeddings | undefined
}): BackfillController {
  const now = deps.now ?? Date.now
  const retryDelaysMs = deps.retryDelaysMs ?? BACKFILL_RETRY_DELAYS_MS
  const pendingWatchdogMs = deps.pendingWatchdogMs ?? BACKFILL_PENDING_WATCHDOG_MS
  const pendingWatchdogRetryMs = deps.pendingWatchdogRetryMs ?? BACKFILL_PENDING_WATCHDOG_RETRY_MS
  const runBackfill = deps.runBackfill ?? runBackfillEmbeddings

  let running = false
  let pendingId: string | null = null
  let pendingUntil = 0
  let pendingStateUncertain = false
  let pendingNeedsBackfill = false
  let rescanRequested = false
  let latestConfigSeq = 0
  let latestEmbeddingActive = true
  let latestBackfillTriggeredSeq = 0
  let activeBackfillSeq = 0
  // 代际令牌：每次取消、停用、手动入队成功或关停时递增，防止已排入锁队列的旧重试回调死灰复燃
  let retryGen = 0
  // 用户显式取消代际：用于中断跨锁等待中的配置过渡，避免用户取消后仍创建新任务
  let userCancelGen = 0
  let enqueueRetry: { seq: number; attempts: number } = { seq: 0, attempts: 0 }
  let requeueRetry: { seq: number; attempts: number } = { seq: 0, attempts: 0 }
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let pendingRetryReason: RetryReason | null = null
  let pendingWatchdogTimer: ReturnType<typeof setTimeout> | null = null
  let abortController: AbortController | null = null
  let runPromise: Promise<void> | null = null
  const handledIds = new Set<string>()
  const cancelledIds = new Set<string>()
  let progress: { processed: number; total: number; model: string | null } = {
    processed: 0,
    total: 0,
    model: null,
  }
  let last: {
    finishedAt: string | null
    outcome: 'ok' | 'cancelled' | 'failed' | null
    updatedCount: number
    deferredCount: number
    error: string | null
  } = {
    finishedAt: null,
    outcome: null,
    updatedCount: 0,
    deferredCount: 0,
    error: null,
  }
  const recentRuns: EmbeddingBackfillRunSummary[] = []

  // 串行化入队、取消、领取与配置切换副作用判定，消除并发点击或连续切模型时的竞态
  let lockTail: Promise<void> = Promise.resolve()
  const withLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = lockTail
    let release!: () => void
    lockTail = new Promise<void>((resolve) => {
      release = resolve
    })
    return prev.then(fn).finally(release)
  }

  const invalidateRetriesUnlocked = (
    opts: {
      resetEnqueueBudget?: boolean
      resetRequeueBudget?: boolean
    } = {},
  ) => {
    retryGen += 1
    pendingRetryReason = null
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    if (opts.resetEnqueueBudget) {
      enqueueRetry = { seq: latestConfigSeq, attempts: 0 }
    }
    if (opts.resetRequeueBudget) {
      requeueRetry = { seq: latestConfigSeq, attempts: 0 }
    }
  }

  const clearPendingWatchdog = () => {
    if (pendingWatchdogTimer !== null) {
      clearTimeout(pendingWatchdogTimer)
      pendingWatchdogTimer = null
    }
  }

  deps.stopSignal.addEventListener(
    'abort',
    () => {
      invalidateRetriesUnlocked({ resetEnqueueBudget: true, resetRequeueBudget: true })
      clearPendingWatchdog()
    },
    { once: true },
  )

  const recordRun = (run: EmbeddingBackfillRunSummary) => {
    last = {
      finishedAt: run.finishedAt,
      outcome: run.outcome,
      updatedCount: run.updated,
      deferredCount: run.deferred ?? 0,
      error: run.error,
    }
    recentRuns.unshift(run)
    if (recentRuns.length > RECENT_BACKFILL_RUNS_LIMIT) {
      recentRuns.length = RECENT_BACKFILL_RUNS_LIMIT
    }
  }

  const scheduleRetryUnlocked = (reason: RetryReason, targetSeq: number) => {
    if (deps.stopSignal.aborted || !latestEmbeddingActive) return
    if (retryTimer !== null) return
    const budget = reason === 'enqueue' ? enqueueRetry : requeueRetry
    if (budget.seq !== targetSeq) {
      budget.seq = targetSeq
      budget.attempts = 0
    }
    if (budget.attempts >= retryDelaysMs.length) return
    const delayMs = retryDelaysMs[budget.attempts]!
    budget.attempts += 1
    pendingRetryReason = reason
    const myGen = retryGen
    retryTimer = setTimeout(() => {
      retryTimer = null
      void withLock(async () => {
        if (myGen !== retryGen || deps.stopSignal.aborted || !latestEmbeddingActive) {
          return
        }
        pendingRetryReason = null
        const status = await enqueueUnlocked({ rescanOnConflict: true })
        if (status === 'enqueued' || status === 'already_running') {
          latestBackfillTriggeredSeq = Math.max(latestBackfillTriggeredSeq, targetSeq)
          enqueueRetry = { seq: latestConfigSeq, attempts: 0 }
        } else {
          scheduleRetryUnlocked('enqueue', targetSeq)
        }
      })
    }, delayMs)
    retryTimer.unref?.()
  }

  const schedulePendingWatchdog = (delayMs = pendingWatchdogMs) => {
    clearPendingWatchdog()
    if (deps.stopSignal.aborted || pendingId === null) return
    pendingWatchdogTimer = setTimeout(() => {
      pendingWatchdogTimer = null
      void withLock(async () => {
        if (deps.stopSignal.aborted || running || pendingId === null || handledIds.has(pendingId)) {
          return
        }
        const checkedId = pendingId
        let jobState: string | null
        try {
          const [job] = await deps.boss.findJobs(EMBED_BACKFILL_QUEUE, { id: checkedId })
          jobState = job?.state ?? null
        } catch (err: unknown) {
          // 查询瞬时失败不清空 pending，保留等待态并缩短复查间隔防误显空闲
          console.error('看门狗查询向量补齐任务状态失败', loggableError(err))
          pendingStateUncertain = true
          pendingUntil = now() + BACKFILL_PENDING_WINDOW_MS
          schedulePendingWatchdog(pendingWatchdogRetryMs)
          return
        }

        if (jobState === 'created' || jobState === 'retry' || jobState === 'active') {
          pendingStateUncertain = false
          pendingUntil = now() + BACKFILL_PENDING_WINDOW_MS
          schedulePendingWatchdog(pendingWatchdogMs)
          return
        }

        const shouldReconcile = pendingNeedsBackfill
        pendingId = null
        pendingUntil = 0
        pendingStateUncertain = false
        pendingNeedsBackfill = false
        if (shouldReconcile && latestEmbeddingActive && !deps.stopSignal.aborted) {
          const status = await enqueueUnlocked({ rescanOnConflict: false })
          if (status === 'failed') {
            scheduleRetryUnlocked('enqueue', latestConfigSeq)
          }
        }
      })
    }, delayMs)
    pendingWatchdogTimer.unref?.()
  }

  const cancelQueuedJobsInBoss = async (knownPendingId: string | null): Promise<string[]> => {
    const ids = new Set<string>()
    if (knownPendingId && !handledIds.has(knownPendingId)) {
      ids.add(knownPendingId)
    }
    let after: string | undefined
    while (true) {
      let queuedJobs: Awaited<ReturnType<PgBoss['findJobs']>>
      try {
        queuedJobs = await deps.boss.findJobs(EMBED_BACKFILL_QUEUE, {
          queued: true,
          limit: QUEUED_SCAN_LIMIT,
          ...(after ? { after } : {}),
        })
      } catch (err: unknown) {
        console.error('扫描等待中的向量补齐任务失败', loggableError(err))
        pendingStateUncertain = true
        break
      }
      if (queuedJobs.length === 0) break
      for (const job of queuedJobs) {
        if ((job.state === 'created' || job.state === 'retry') && !handledIds.has(job.id)) {
          ids.add(job.id)
        }
      }
      if (queuedJobs.length < QUEUED_SCAN_LIMIT) break
      const lastId = queuedJobs[queuedJobs.length - 1]!.id
      if (lastId === after) break
      after = lastId
    }
    const toCancel = [...ids]
    if (toCancel.length === 0) return []
    try {
      const response = (await deps.boss.cancel(EMBED_BACKFILL_QUEUE, toCancel)) as
        CancelResponseShape | undefined
      let settledIds: string[]
      if (Array.isArray(response?.settled)) {
        settledIds = response.settled.filter((item): item is string => typeof item === 'string')
        if (settledIds.length < toCancel.length) {
          pendingStateUncertain = true
        }
      } else if (typeof response?.affected === 'number') {
        if (response.affected <= 0) {
          pendingStateUncertain = true
          return []
        }
        if (response.affected < toCancel.length) {
          pendingStateUncertain = true
        }
        settledIds = toCancel
      } else {
        settledIds = toCancel
      }
      // 仅在 pg-boss 真正取消成功后登记 cancelledIds，防止取消失败后原任务被复用时遭到误杀
      for (const id of settledIds) deps.trackIdSet(cancelledIds, id)
      return settledIds
    } catch (err: unknown) {
      console.error('取消等待中的向量补齐任务失败', loggableError(err))
      pendingStateUncertain = true
      return []
    }
  }

  const enqueueUnlocked = async (opts?: BackfillEnqueueOptions): Promise<BackfillEnqueueStatus> => {
    if (deps.stopSignal.aborted) return 'failed'
    const targetSeq = latestConfigSeq
    const currentMs = now()
    if (running || (pendingUntil > currentMs && !pendingStateUncertain)) {
      if (pendingId !== null) {
        cancelledIds.delete(pendingId)
        activeBackfillSeq = Math.max(activeBackfillSeq, targetSeq)
      }
      if (opts?.rescanOnConflict) {
        rescanRequested = true
        if (pendingId !== null) pendingNeedsBackfill = true
      }
      return 'already_running'
    }

    // pending 窗口到期或先前取消结果不确定时，必须向 pg-boss 核实原任务真实状态
    if (pendingId !== null && !handledIds.has(pendingId)) {
      let existingState: string | null
      try {
        const [job] = await deps.boss.findJobs(EMBED_BACKFILL_QUEUE, { id: pendingId })
        existingState = job?.state ?? null
      } catch (err: unknown) {
        console.error('查询向量补齐任务状态失败', loggableError(err))
        pendingStateUncertain = true
        return 'failed'
      }
      if (existingState === 'created' || existingState === 'retry' || existingState === 'active') {
        cancelledIds.delete(pendingId)
        activeBackfillSeq = Math.max(activeBackfillSeq, targetSeq)
        pendingStateUncertain = false
        pendingUntil = now() + BACKFILL_PENDING_WINDOW_MS
        schedulePendingWatchdog()
        if (opts?.rescanOnConflict) {
          rescanRequested = true
          pendingNeedsBackfill = true
        }
        return 'already_running'
      }
      pendingId = null
      pendingUntil = 0
      pendingStateUncertain = false
      pendingNeedsBackfill = false
      clearPendingWatchdog()
    }

    // 使用 upsert 借助 pg-boss 唯一索引保证等待中的补齐任务在数据库层最多一条
    let upserted: { jobs: string[]; updated: number; inserted: number }
    try {
      upserted = await deps.boss.upsert(
        EMBED_BACKFILL_QUEUE,
        {},
        { singletonKey: EMBED_BACKFILL_QUEUE },
      )
    } catch (err: unknown) {
      console.error('向量补齐入队失败', loggableError(err))
      return 'failed'
    }

    const jobId = upserted.jobs[0] ?? null
    if (jobId !== null) {
      cancelledIds.delete(jobId)
    }
    activeBackfillSeq = Math.max(activeBackfillSeq, targetSeq)
    pendingStateUncertain = false

    if (upserted.inserted === 0) {
      if (jobId !== null && !handledIds.has(jobId)) {
        pendingId = jobId
        pendingUntil = now() + BACKFILL_PENDING_WINDOW_MS
        schedulePendingWatchdog()
      }
      if (opts?.rescanOnConflict) {
        rescanRequested = true
        if (jobId !== null) pendingNeedsBackfill = true
      }
      return 'already_running'
    }

    if (jobId !== null && !handledIds.has(jobId)) {
      pendingId = jobId
      pendingUntil = now() + BACKFILL_PENDING_WINDOW_MS
      pendingNeedsBackfill = Boolean(opts?.rescanOnConflict)
      schedulePendingWatchdog()
      progress = {
        processed: 0,
        total: Math.max(0, opts?.total ?? 0),
        model: opts?.model ?? null,
      }
    }
    invalidateRetriesUnlocked({ resetEnqueueBudget: true })
    return 'enqueued'
  }

  const enqueueWithStatus = (opts?: BackfillEnqueueOptions): Promise<BackfillEnqueueStatus> =>
    withLock(() => enqueueUnlocked(opts))

  const enqueue = async (opts?: BackfillEnqueueOptions): Promise<boolean> =>
    (await enqueueWithStatus(opts)) === 'enqueued'

  const isDefinitelyRunning = (): boolean =>
    running || (pendingUntil > now() && !pendingStateUncertain)

  const getState = (): EmbeddingBackfillState => {
    const isRunning = running || pendingUntil > now()
    return {
      running: isRunning,
      processed: isRunning ? progress.processed : 0,
      total: isRunning ? progress.total : 0,
      model: isRunning ? progress.model : null,
      lastFinishedAt: last.finishedAt,
      lastOutcome: last.outcome,
      lastUpdatedCount: last.updatedCount,
      ...(last.deferredCount > 0 ? { lastDeferredCount: last.deferredCount } : {}),
      lastError: last.error,
      recentRuns: [...recentRuns],
    }
  }

  const cancelUnlocked = async (options: {
    minSeqExclusive?: number | undefined
    clearRescan: boolean
  }): Promise<{ cancelled: boolean; promise: Promise<void> | null }> => {
    if (options.clearRescan) {
      rescanRequested = false
      pendingNeedsBackfill = false
      invalidateRetriesUnlocked({ resetEnqueueBudget: true, resetRequeueBudget: true })
    }
    if (options.minSeqExclusive !== undefined && activeBackfillSeq >= options.minSeqExclusive) {
      return { cancelled: false, promise: null }
    }

    if (running && abortController) {
      abortController.abort('user_cancelled')
      await cancelQueuedJobsInBoss(pendingId)
      pendingId = null
      pendingUntil = 0
      pendingStateUncertain = false
      clearPendingWatchdog()
      return { cancelled: true, promise: runPromise }
    }

    const total = progress.total
    const model = progress.model
    const cancelledList = await cancelQueuedJobsInBoss(pendingId)
    if (cancelledList.length > 0) {
      if (!pendingStateUncertain) {
        pendingId = null
        pendingUntil = 0
        clearPendingWatchdog()
      }
      const nowIso = new Date().toISOString()
      recordRun({
        id: cancelledList[0]!,
        outcome: 'cancelled',
        processed: 0,
        total,
        updated: 0,
        model,
        error: null,
        startedAt: nowIso,
        finishedAt: nowIso,
      })
      return { cancelled: true, promise: null }
    }
    return { cancelled: false, promise: null }
  }

  const cancel = async (): Promise<boolean> => {
    const action = await withLock(() => {
      userCancelGen += 1
      return cancelUnlocked({ clearRescan: true })
    })
    if (action.promise) {
      await deps.waitBriefly(action.promise)
    }
    return action.cancelled
  }

  // 按事务提交序号有序应用配置切换后的取消与回填副作用，禁止过期停用取消较新启用模型的补齐任务
  const applyTransition = async (notice: EmbeddingTransitionNotice): Promise<void> => {
    const cancelAction = await withLock(async () => {
      const observedUserCancelGen = userCancelGen
      if (notice.seq > latestConfigSeq) {
        const carriedReason = pendingRetryReason
        latestConfigSeq = notice.seq
        latestEmbeddingActive = notice.embeddingActive
        const embeddingUnchangedAndActive =
          notice.embeddingActive && !notice.cancelRunning && !notice.triggerBackfill
        if (embeddingUnchangedAndActive) {
          // 嵌入配置未变时同步迁移两类预算序号并保留已消耗次数，防止无关保存重置补偿上限或赠送预算
          enqueueRetry.seq = latestConfigSeq
          requeueRetry.seq = latestConfigSeq
          if (carriedReason !== null) {
            invalidateRetriesUnlocked({
              resetEnqueueBudget: false,
              resetRequeueBudget: false,
            })
            const carriedBudget = carriedReason === 'enqueue' ? enqueueRetry : requeueRetry
            carriedBudget.attempts = Math.max(0, carriedBudget.attempts - 1)
            scheduleRetryUnlocked(carriedReason, latestConfigSeq)
          }
        } else {
          invalidateRetriesUnlocked({ resetEnqueueBudget: true, resetRequeueBudget: true })
        }
      }
      if (!notice.cancelRunning) {
        return { promise: null as Promise<void> | null, observedUserCancelGen }
      }
      const isLatest = notice.seq === latestConfigSeq
      const res = await cancelUnlocked({
        minSeqExclusive: notice.seq,
        clearRescan: isLatest && !notice.triggerBackfill,
      })
      return { promise: res.promise, observedUserCancelGen }
    })

    if (cancelAction.promise) {
      await deps.waitBriefly(cancelAction.promise)
    }

    if (!notice.triggerBackfill) return

    await withLock(async () => {
      if (userCancelGen !== cancelAction.observedUserCancelGen) return
      if (!latestEmbeddingActive) return
      if (notice.seq < latestConfigSeq && latestBackfillTriggeredSeq >= latestConfigSeq) {
        return
      }
      const targetSeq = latestConfigSeq
      const status = await enqueueUnlocked({ rescanOnConflict: true })
      if (status === 'enqueued' || status === 'already_running') {
        latestBackfillTriggeredSeq = Math.max(latestBackfillTriggeredSeq, targetSeq)
      } else {
        // 入队瞬时失败时不推进已触发序号，挂载有限退避重试防清库后永久漏补齐
        scheduleRetryUnlocked('enqueue', targetSeq)
      }
    })
  }

  const handleJob = async (job: { id: string } | undefined): Promise<void> => {
    if (!job) return
    const claimed = await withLock(async () => {
      deps.trackIdSet(handledIds, job.id)
      if (cancelledIds.delete(job.id)) return null
      if (pendingId === job.id || pendingId === null) {
        pendingId = null
        pendingUntil = 0
        pendingStateUncertain = false
        pendingNeedsBackfill = false
        clearPendingWatchdog()
      }
      const runAbort = new AbortController()
      let resolveRunDone!: () => void
      runPromise = new Promise<void>((resolve) => {
        resolveRunDone = resolve
      })
      abortController = runAbort
      running = true
      activeBackfillSeq = Math.max(activeBackfillSeq, latestConfigSeq)
      progress = {
        processed: 0,
        total: progress.total,
        model: progress.model,
      }
      return { runAbort, resolveRunDone }
    })
    if (!claimed) return

    const { runAbort, resolveRunDone } = claimed
    const combinedSignal = AbortSignal.any([deps.stopSignal, runAbort.signal])
    let reportedProgress = false
    let committedCount = 0
    const deferredIds = new Set<string>()
    let requeueFailed = false
    const startedAt = new Date().toISOString()
    let shouldRescanAfter = false

    try {
      const updated = await runBackfill(
        deps.db,
        deps.masterKey,
        combinedSignal,
        (next) => {
          reportedProgress = true
          progress = next
        },
        job.id,
        {
          onStaleSkipped: async (entryIds) => {
            try {
              await deps.requeueDrifted(entryIds)
              for (const id of entryIds) deferredIds.add(id)
            } catch (err) {
              requeueFailed = true
              for (const id of extractDeliveredIds(err)) deferredIds.add(id)
              throw err
            }
          },
          onChunkCommitted: (written, writtenIds) => {
            committedCount += written
            deps.onEntriesCommitted?.(writtenIds)
          },
        },
      )
      if (updated > 0) console.log(`向量补齐完成：更新 ${updated} 条`)
      recordRun({
        id: job.id,
        outcome: runAbort.signal.aborted ? 'cancelled' : 'ok',
        processed: reportedProgress ? progress.processed : updated,
        total: reportedProgress ? progress.total : updated,
        updated,
        ...(deferredIds.size > 0 ? { deferred: deferredIds.size } : {}),
        model: progress.model,
        error: null,
        startedAt,
        finishedAt: new Date().toISOString(),
      })
    } catch (err) {
      if (runAbort.signal.aborted) {
        recordRun({
          id: job.id,
          outcome: 'cancelled',
          processed: reportedProgress ? progress.processed : 0,
          total: reportedProgress ? progress.total : 0,
          updated: committedCount,
          ...(deferredIds.size > 0 ? { deferred: deferredIds.size } : {}),
          model: progress.model,
          error: null,
          startedAt,
          finishedAt: new Date().toISOString(),
        })
      } else {
        const message = err instanceof Error ? err.message : String(err)
        console.error('向量补齐失败', loggableError(err))
        recordRun({
          id: job.id,
          outcome: 'failed',
          processed: reportedProgress ? progress.processed : 0,
          total: reportedProgress ? progress.total : 0,
          updated: committedCount,
          ...(deferredIds.size > 0 ? { deferred: deferredIds.size } : {}),
          model: progress.model,
          error: message.slice(0, 300),
          startedAt,
          finishedAt: new Date().toISOString(),
        })
      }
    } finally {
      await withLock(async () => {
        shouldRescanAfter = rescanRequested && !deps.stopSignal.aborted
        rescanRequested = false
        running = false
        abortController = null
        runPromise = null
        pendingId = null
        pendingUntil = 0
        pendingStateUncertain = false
        pendingNeedsBackfill = false
        clearPendingWatchdog()
        if (!requeueFailed && !runAbort.signal.aborted) {
          requeueRetry = { seq: latestConfigSeq, attempts: 0 }
        }
        if (deps.stopSignal.aborted || !latestEmbeddingActive) return
        if (shouldRescanAfter) {
          const status = await enqueueUnlocked({ rescanOnConflict: false })
          if (status === 'failed') {
            scheduleRetryUnlocked('enqueue', latestConfigSeq)
          }
          return
        }
        if (requeueFailed && !runAbort.signal.aborted) {
          // 延迟重试投递失败时按独立补偿预算挂载有限退避重扫，避免无限循环或跨配置耗尽预算
          scheduleRetryUnlocked('requeue', latestConfigSeq)
        }
      })
      resolveRunDone()
    }
  }

  return {
    enqueue,
    enqueueWithStatus,
    applyTransition,
    isDefinitelyRunning,
    getState,
    cancel,
    handleJob,
  }
}
