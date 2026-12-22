import type { EmbeddingBackfillRunSummary, EmbeddingBackfillState } from '@kioku/contracts'
import type { PgBoss } from 'pg-boss'

import type { MasterKey } from '../crypto/keyring'
import { loggableError, type Db } from '../db/client'
import type { EmbeddingTransitionNotice } from '../embedding/catalogTransition'
import { runBackfillEmbeddings } from '../embedding/jobs'

export const EMBED_BACKFILL_QUEUE = 'embed-backfill'
const RECENT_BACKFILL_RUNS_LIMIT = 20
const BACKFILL_PENDING_WINDOW_MS = 15_000
const QUEUED_SCAN_LIMIT = 20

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
}): BackfillController {
  const now = deps.now ?? Date.now
  let running = false
  let pendingId: string | null = null
  let pendingUntil = 0
  let rescanRequested = false
  let latestConfigSeq = 0
  let latestEmbeddingActive = true
  let latestBackfillTriggeredSeq = 0
  let activeBackfillSeq = 0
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

  // 串行化入队、取消与配置切换副作用判定，消除并发点击或连续切模型时的竞态
  let lockTail: Promise<void> = Promise.resolve()
  const withLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = lockTail
    let release!: () => void
    lockTail = new Promise<void>((resolve) => {
      release = resolve
    })
    return prev.then(fn).finally(release)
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
    const queuedJobs = await deps.boss
      .findJobs(EMBED_BACKFILL_QUEUE, { queued: true, limit: QUEUED_SCAN_LIMIT })
      .catch(() => [])
    for (const job of queuedJobs) {
      if ((job.state === 'created' || job.state === 'retry') && !handledIds.has(job.id)) {
        ids.add(job.id)
      }
    }
    const toCancel = [...ids]
    if (toCancel.length > 0) {
      for (const id of toCancel) deps.trackIdSet(cancelledIds, id)
      await deps.boss.cancel(EMBED_BACKFILL_QUEUE, toCancel).catch(() => undefined)
    }
    return toCancel
  }

  const enqueueUnlocked = async (opts?: BackfillEnqueueOptions): Promise<BackfillEnqueueStatus> => {
    if (deps.stopSignal.aborted) return 'failed'
    const currentMs = now()
    if (running || pendingUntil > currentMs) {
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
        pendingUntil = now() + BACKFILL_PENDING_WINDOW_MS
        if (opts?.rescanOnConflict) {
          rescanRequested = true
        }
        return 'already_running'
      }
      pendingId = null
      pendingUntil = 0
    }

    // 使用 upsert 借助 pg-boss 唯一索引保证等待中的补齐任务在数据库层最多一条
    const targetSeq = latestConfigSeq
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
    if (upserted.inserted === 0) {
      if (jobId !== null && !handledIds.has(jobId)) {
        pendingId = jobId
        pendingUntil = now() + BACKFILL_PENDING_WINDOW_MS
      }
      if (opts?.rescanOnConflict) {
        rescanRequested = true
      }
      return 'already_running'
    }

    activeBackfillSeq = Math.max(activeBackfillSeq, targetSeq)
    if (jobId !== null && !handledIds.has(jobId)) {
      pendingId = jobId
      pendingUntil = now() + BACKFILL_PENDING_WINDOW_MS
      progress = {
        processed: 0,
        total: Math.max(0, opts?.total ?? 0),
        model: opts?.model ?? null,
      }
    }
    return 'enqueued'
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
    }
    if (options.minSeqExclusive !== undefined && activeBackfillSeq >= options.minSeqExclusive) {
      return { cancelled: false, promise: null }
    }

    if (running && abortController) {
      abortController.abort('user_cancelled')
      await cancelQueuedJobsInBoss(pendingId)
      pendingId = null
      pendingUntil = 0
      return { cancelled: true, promise: runPromise }
    }

    const total = progress.total
    const model = progress.model
    const cancelledList = await cancelQueuedJobsInBoss(pendingId)
    pendingId = null
    pendingUntil = 0
    if (cancelledList.length > 0) {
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
      latestBackfillTriggeredSeq = latestConfigSeq
      await enqueueUnlocked({ rescanOnConflict: true })
    })
  }

  const handleJob = async (job: { id: string } | undefined): Promise<void> => {
    if (!job) return
    deps.trackIdSet(handledIds, job.id)
    if (cancelledIds.delete(job.id)) return
    if (pendingId === job.id || pendingId === null) {
      pendingId = null
      pendingUntil = 0
    }
    const runAbort = new AbortController()
    abortController = runAbort
    const combinedSignal = AbortSignal.any([deps.stopSignal, runAbort.signal])
    running = true
    activeBackfillSeq = Math.max(activeBackfillSeq, latestConfigSeq)
    progress = {
      processed: 0,
      total: progress.total,
      model: progress.model,
    }
    let reportedProgress = false
    let committedCount = 0
    const deferredIds = new Set<string>()
    const startedAt = new Date().toISOString()
    let shouldRescanAfter = false

    const run = (async () => {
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
              for (const id of entryIds) deferredIds.add(id)
              await deps.requeueDrifted(entryIds)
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
        // cancel() 会先清空 rescanRequested；若此处仍为 true 说明在取消后又收到新一轮后台重扫请求
        shouldRescanAfter = rescanRequested && !deps.stopSignal.aborted
        rescanRequested = false
        running = false
        abortController = null
        runPromise = null
        pendingId = null
        pendingUntil = 0
      }
    })()

    runPromise = run
    await run

    if (shouldRescanAfter && latestEmbeddingActive) {
      void enqueue({ rescanOnConflict: false })
    }
  }

  return { enqueue, enqueueWithStatus, applyTransition, getState, cancel, handleJob }
}
