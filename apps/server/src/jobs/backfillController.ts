import type { EmbeddingBackfillRunSummary, EmbeddingBackfillState } from '@kioku/contracts'
import type { PgBoss } from 'pg-boss'

import type { MasterKey } from '../crypto/keyring'
import { loggableError, type Db } from '../db/client'
import { runBackfillEmbeddings } from '../embedding/jobs'

export const EMBED_BACKFILL_QUEUE = 'embed-backfill'
const RECENT_BACKFILL_RUNS_LIMIT = 20
const BACKFILL_PENDING_WINDOW_MS = 15_000

export type BackfillEnqueueStatus = 'enqueued' | 'already_running' | 'failed'

export interface BackfillEnqueueOptions {
  total?: number | undefined
  model?: string | null | undefined
  rescanOnConflict?: boolean | undefined
}

export interface BackfillController {
  enqueue(options?: BackfillEnqueueOptions): Promise<boolean>
  enqueueWithStatus(options?: BackfillEnqueueOptions): Promise<BackfillEnqueueStatus>
  getState(): EmbeddingBackfillState
  cancel(): Promise<boolean>
  handleJob(job: { id: string } | undefined): Promise<void>
}

export function createBackfillController(deps: {
  boss: PgBoss
  db: Db
  masterKey: MasterKey | null
  stopSignal: AbortSignal
  requeueDrifted: (entryIds: readonly string[]) => void
  trackIdSet: (set: Set<string>, id: string) => void
  waitBriefly: (promise: Promise<void> | null, ms?: number) => Promise<void>
}): BackfillController {
  let running = false
  let pendingId: string | null = null
  let pendingUntil = 0
  let rescanRequested = false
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
    error: string | null
  } = {
    finishedAt: null,
    outcome: null,
    updatedCount: 0,
    error: null,
  }
  const recentRuns: EmbeddingBackfillRunSummary[] = []

  // 串行化入队与取消判定，消除并发点击或后台触发时的双重放行竞态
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
      error: run.error,
    }
    recentRuns.unshift(run)
    if (recentRuns.length > RECENT_BACKFILL_RUNS_LIMIT) {
      recentRuns.length = RECENT_BACKFILL_RUNS_LIMIT
    }
  }

  const enqueueWithStatus = (opts?: BackfillEnqueueOptions): Promise<BackfillEnqueueStatus> =>
    withLock(async () => {
      if (deps.stopSignal.aborted) return 'failed'
      if (running || pendingUntil > Date.now()) {
        // 导入或切模型等后台触发在已有任务运行时记录待重扫标记，待当前任务正常退出后补跑一次
        if (opts?.rescanOnConflict) {
          rescanRequested = true
        }
        return 'already_running'
      }
      let id: string | null
      try {
        id = await deps.boss.send(EMBED_BACKFILL_QUEUE, {}, { singletonKey: EMBED_BACKFILL_QUEUE })
      } catch (err: unknown) {
        console.error('向量补齐入队失败', loggableError(err))
        return 'failed'
      }
      if (id === null) {
        if (opts?.rescanOnConflict) {
          rescanRequested = true
        }
        return 'already_running'
      }
      if (!handledIds.has(id)) {
        pendingId = id
        pendingUntil = Date.now() + BACKFILL_PENDING_WINDOW_MS
        progress = {
          processed: 0,
          total: Math.max(0, opts?.total ?? 0),
          model: opts?.model ?? null,
        }
      }
      return 'enqueued'
    })

  const enqueue = async (opts?: BackfillEnqueueOptions): Promise<boolean> =>
    (await enqueueWithStatus(opts)) === 'enqueued'

  const getState = (): EmbeddingBackfillState => {
    const isRunning = running || pendingUntil > Date.now()
    return {
      running: isRunning,
      processed: isRunning ? progress.processed : 0,
      total: isRunning ? progress.total : 0,
      model: isRunning ? progress.model : null,
      lastFinishedAt: last.finishedAt,
      lastOutcome: last.outcome,
      lastUpdatedCount: last.updatedCount,
      lastError: last.error,
      recentRuns: [...recentRuns],
    }
  }

  const cancel = async (): Promise<boolean> => {
    const action = await withLock(async () => {
      rescanRequested = false
      if (running && abortController) {
        abortController.abort('user_cancelled')
        return { cancelled: true, promise: runPromise }
      }
      if (pendingId !== null && !handledIds.has(pendingId)) {
        const id = pendingId
        const total = progress.total
        const model = progress.model
        deps.trackIdSet(cancelledIds, id)
        pendingId = null
        pendingUntil = 0
        await deps.boss.cancel(EMBED_BACKFILL_QUEUE, id).catch(() => undefined)
        const nowIso = new Date().toISOString()
        recordRun({
          id,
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
    })
    if (action.promise) {
      await deps.waitBriefly(action.promise)
    }
    return action.cancelled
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
    progress = {
      processed: 0,
      total: progress.total,
      model: progress.model,
    }
    let reportedProgress = false
    let committedCount = 0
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
            onStaleSkipped: deps.requeueDrifted,
            onChunkCommitted: (written) => {
              committedCount += written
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

    if (shouldRescanAfter) {
      void enqueue({ rescanOnConflict: false })
    }
  }

  return { enqueue, enqueueWithStatus, getState, cancel, handleJob }
}
