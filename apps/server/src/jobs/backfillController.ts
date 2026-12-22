import type { EmbeddingBackfillRunSummary, EmbeddingBackfillState } from '@kioku/contracts'
import type { PgBoss } from 'pg-boss'

import type { MasterKey } from '../crypto/keyring'
import { loggableError, type Db } from '../db/client'
import type { EmbeddingTransitionNotice } from '../embedding/catalogTransition'
import { runBackfillEmbeddings } from '../embedding/jobs'

export const EMBED_BACKFILL_QUEUE = 'embed-backfill'
const RECENT_BACKFILL_RUNS_LIMIT = 20
const BACKFILL_PENDING_WINDOW_MS = 15_000
const BACKFILL_PENDING_WATCHDOG_MS = 14_000
const QUEUED_SCAN_LIMIT = 20
const BACKFILL_RETRY_DELAYS_MS = [2_000, 6_000, 15_000, 30_000] as const

export type BackfillEnqueueStatus = 'enqueued' | 'already_running' | 'failed'

export interface BackfillEnqueueOptions {
  total?: number | undefined
  model?: string | null | undefined
  rescanOnConflict?: boolean | undefined
}

export interface BackfillController {
  enqueue(options?: BackfillEnqueueOptions): Promise<boolean>
  enqueueWithStatus(options?: BackfillEnqueueOptions): Promise<BackfillEnqueueStatus>
  applyTransition(notice: EmbeddingTransitionNotice): Promise<void>
  getState(): EmbeddingBackfillState
  cancel(): Promise<boolean>
  handleJob(job: { id: string } | undefined): Promise<void>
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
}): BackfillController {
  const now = deps.now ?? Date.now
  const retryDelaysMs = deps.retryDelaysMs ?? BACKFILL_RETRY_DELAYS_MS
  let running = false
  let pendingId: string | null = null
  let pendingUntil = 0
  let rescanRequested = false
  let latestConfigSeq = 0
  let latestEmbeddingActive = true
  let latestBackfillTriggeredSeq = 0
  let activeBackfillSeq = 0
  let retryAttempts = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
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

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    retryAttempts = 0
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
      clearRetryTimer()
      clearPendingWatchdog()
    },
    { once: true },
  )

  const schedulePendingWatchdog = () => {
    clearPendingWatchdog()
    if (deps.stopSignal.aborted || pendingId === null) return
    pendingWatchdogTimer = setTimeout(() => {
      pendingWatchdogTimer = null
      void withLock(async () => {
        if (deps.stopSignal.aborted || running || pendingId === null || handledIds.has(pendingId)) {
          return
        }
        const [job] = await deps.boss
          .findJobs(EMBED_BACKFILL_QUEUE, { id: pendingId })
          .catch(() => [])
        if (job && (job.state === 'created' || job.state === 'retry' || job.state === 'active')) {
          pendingUntil = now() + BACKFILL_PENDING_WINDOW_MS
          schedulePendingWatchdog()
        } else {
          pendingId = null
          pendingUntil = 0
        }
      })
    }, BACKFILL_PENDING_WATCHDOG_MS)
    pendingWatchdogTimer.unref?.()
  }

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

  const cancelQueuedJobsInBoss = async (knownPendingId: string | null): Promise<string[]> => {
    const ids = new Set<string>()
    if (knownPendingId && !handledIds.has(knownPendingId)) {
      ids.add(knownPendingId)
    }
    let after: string | undefined
    while (true) {
      const queuedJobs = await deps.boss
        .findJobs(EMBED_BACKFILL_QUEUE, {
          queued: true,
          limit: QUEUED_SCAN_LIMIT,
          ...(after ? { after } : {}),
        })
        .catch(() => null)
      if (!queuedJobs || queuedJobs.length === 0) break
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
      await deps.boss.cancel(EMBED_BACKFILL_QUEUE, toCancel)
      // 仅在 pg-boss 真正取消成功后登记 cancelledIds，防止取消失败后原任务被复用时遭到误杀
      for (const id of toCancel) deps.trackIdSet(cancelledIds, id)
      return toCancel
    } catch (err: unknown) {
      console.error('取消等待中的向量补齐任务失败', loggableError(err))
      return []
    }
  }

  const enqueueUnlocked = async (opts?: BackfillEnqueueOptions): Promise<BackfillEnqueueStatus> => {
    if (deps.stopSignal.aborted) return 'failed'
    const targetSeq = latestConfigSeq
    const currentMs = now()
    if (running || pendingUntil > currentMs) {
      if (pendingId !== null) {
        cancelledIds.delete(pendingId)
        activeBackfillSeq = Math.max(activeBackfillSeq, targetSeq)
      }
      if (opts?.rescanOnConflict) {
        rescanRequested = true
      }
      return 'already_running'
    }

    // 15 秒窗口到期后核实原 pending 任务在 pg-boss 中的实际状态，避免慢调度下重复入队
    if (pendingId !== null && !handledIds.has(pendingId)) {
      let existingState: string | null
      try {
        const [job] = await deps.boss.findJobs(EMBED_BACKFILL_QUEUE, { id: pendingId })
        existingState = job?.state ?? null
      } catch (err: unknown) {
        console.error('查询向量补齐任务状态失败', loggableError(err))
        return 'failed'
      }
      if (existingState === 'created' || existingState === 'retry' || existingState === 'active') {
        cancelledIds.delete(pendingId)
        activeBackfillSeq = Math.max(activeBackfillSeq, targetSeq)
        pendingUntil = now() + BACKFILL_PENDING_WINDOW_MS
        schedulePendingWatchdog()
        if (opts?.rescanOnConflict) {
          rescanRequested = true
        }
        return 'already_running'
      }
      pendingId = null
      pendingUntil = 0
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

    if (upserted.inserted === 0) {
      if (jobId !== null && !handledIds.has(jobId)) {
        pendingId = jobId
        pendingUntil = now() + BACKFILL_PENDING_WINDOW_MS
        schedulePendingWatchdog()
      }
      if (opts?.rescanOnConflict) {
        rescanRequested = true
      }
      return 'already_running'
    }

    if (jobId !== null && !handledIds.has(jobId)) {
      pendingId = jobId
      pendingUntil = now() + BACKFILL_PENDING_WINDOW_MS
      schedulePendingWatchdog()
      progress = {
        processed: 0,
        total: Math.max(0, opts?.total ?? 0),
        model: opts?.model ?? null,
      }
    }
    clearRetryTimer()
    return 'enqueued'
  }

  const scheduleBackfillRetry = (targetSeq: number) => {
    if (deps.stopSignal.aborted || !latestEmbeddingActive) return
    if (retryTimer !== null || retryAttempts >= retryDelaysMs.length) return
    const delayMs = retryDelaysMs[retryAttempts]!
    retryAttempts += 1
    retryTimer = setTimeout(() => {
      retryTimer = null
      void withLock(async () => {
        if (deps.stopSignal.aborted || !latestEmbeddingActive) {
          clearRetryTimer()
          return
        }
        const status = await enqueueUnlocked({ rescanOnConflict: true })
        if (status === 'enqueued' || status === 'already_running') {
          latestBackfillTriggeredSeq = Math.max(latestBackfillTriggeredSeq, targetSeq)
          clearRetryTimer()
        } else {
          scheduleBackfillRetry(targetSeq)
        }
      })
    }, delayMs)
    retryTimer.unref?.()
  }

  const enqueueWithStatus = (opts?: BackfillEnqueueOptions): Promise<BackfillEnqueueStatus> =>
    withLock(() => enqueueUnlocked(opts))

  const enqueue = async (opts?: BackfillEnqueueOptions): Promise<boolean> =>
    (await enqueueWithStatus(opts)) === 'enqueued'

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
      clearRetryTimer()
    }
    if (options.minSeqExclusive !== undefined && activeBackfillSeq >= options.minSeqExclusive) {
      return { cancelled: false, promise: null }
    }

    if (running && abortController) {
      abortController.abort('user_cancelled')
      await cancelQueuedJobsInBoss(pendingId)
      pendingId = null
      pendingUntil = 0
      clearPendingWatchdog()
      return { cancelled: true, promise: runPromise }
    }

    const total = progress.total
    const model = progress.model
    const cancelledList = await cancelQueuedJobsInBoss(pendingId)
    if (cancelledList.length > 0) {
      pendingId = null
      pendingUntil = 0
      clearPendingWatchdog()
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
    const action = await withLock(() => cancelUnlocked({ clearRescan: true }))
    if (action.promise) {
      await deps.waitBriefly(action.promise)
    }
    return action.cancelled
  }

  // 按事务提交序号有序应用配置切换后的取消与回填副作用，禁止过期停用取消较新启用模型的补齐任务
  const applyTransition = async (notice: EmbeddingTransitionNotice): Promise<void> => {
    const cancelAction = await withLock(async () => {
      if (notice.seq > latestConfigSeq) {
        latestConfigSeq = notice.seq
        latestEmbeddingActive = notice.embeddingActive
      }
      if (!notice.cancelRunning) {
        return { promise: null as Promise<void> | null }
      }
      const isLatest = notice.seq === latestConfigSeq
      const res = await cancelUnlocked({
        minSeqExclusive: notice.seq,
        clearRescan: isLatest && !notice.triggerBackfill,
      })
      return { promise: res.promise }
    })

    if (cancelAction.promise) {
      await deps.waitBriefly(cancelAction.promise)
    }

    if (!notice.triggerBackfill) return

    await withLock(async () => {
      if (!latestEmbeddingActive) return
      if (notice.seq < latestConfigSeq && latestBackfillTriggeredSeq >= latestConfigSeq) {
        return
      }
      const targetSeq = latestConfigSeq
      const status = await enqueueUnlocked({ rescanOnConflict: true })
      if (status === 'enqueued' || status === 'already_running') {
        latestBackfillTriggeredSeq = Math.max(latestBackfillTriggeredSeq, targetSeq)
        clearRetryTimer()
      } else {
        // 入队瞬时失败时不推进已触发序号，挂载有限退避重试防清库后永久漏补齐
        scheduleBackfillRetry(targetSeq)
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
      const updated = await runBackfillEmbeddings(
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
        // cancel() 会先清空 rescanRequested；若此处仍为 true 说明在取消后又收到新一轮后台重扫请求
        shouldRescanAfter = rescanRequested && !deps.stopSignal.aborted
        rescanRequested = false
        running = false
        abortController = null
        runPromise = null
        pendingId = null
        pendingUntil = 0
        clearPendingWatchdog()
        if (
          !shouldRescanAfter &&
          requeueFailed &&
          latestEmbeddingActive &&
          !runAbort.signal.aborted
        ) {
          // 延迟重试投递失败时自动挂载有限退避补偿重扫，避免 retryLimit=0 导致跳过项永久漏嵌
          scheduleBackfillRetry(latestConfigSeq)
        }
      })
      resolveRunDone()
    }

    if (shouldRescanAfter && latestEmbeddingActive) {
      void enqueue({ rescanOnConflict: false })
    }
  }

  return { enqueue, enqueueWithStatus, applyTransition, getState, cancel, handleJob }
}
