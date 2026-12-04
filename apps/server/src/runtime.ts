import { join } from 'node:path'

import type {
  DatabaseCheck,
  DatabaseSource,
  DatabaseState,
  Locale,
  StartupProblem,
} from '@kioku/contracts'

import { createSetupApp } from './app'
import { SetupGate } from './auth/setupCode'
import type { Config } from './config'
import { MasterKeyError } from './crypto/rotation'
import { assertWritable, DATA_FILE, writeDataFile } from './dataDir'
import { logInternalError } from './db/client'
import { databaseFailureLabel, databaseProblemLabel, databaseSourceLabel } from './db/labels'
import { failedCheck, isFatal, probeDatabase, transientFailure } from './db/probe'
import type { SetupHost } from './http/env'
import { createLogger } from './http/logger'
import { getEnvDefaultLocale, t } from './i18n'
import { startService, startupText, StartupError, type Service } from './service'
import { ActivationError, SetupBusyError } from './setupErrors'

type Fetch = (request: Request, ...rest: unknown[]) => Response | Promise<Response>

export interface Runtime {
  fetch: Fetch
  state: () => DatabaseState
  gate: SetupGate
  stop: (drained?: Promise<void>) => Promise<void>
}

export interface RuntimeOptions {
  retryMs?: number
  maxRetryMs?: number
  recheckCooldownMs?: number
  log?: (line: string) => void
  start?: typeof startService
  probe?: typeof probeDatabase
}

interface DatabaseStatus {
  state: DatabaseState
  source: DatabaseSource | null
  url: string | null
  check: DatabaseCheck | null
  startupProblem: StartupProblem | null
}

function checkProblem(check: DatabaseCheck, locale: Locale): string {
  const sep = locale === 'en' ? '; ' : '；'
  return check.problems.map((p) => databaseProblemLabel(p, check.failure, locale)).join(sep)
}

function startupProblemOf(err: StartupError): StartupProblem {
  if (err.step === 'master_key') {
    return err.cause instanceof MasterKeyError && err.cause.reason === 'missing'
      ? 'master_key_missing'
      : 'master_key_mismatch'
  }
  if (err.step === 'jobs') return 'jobs_failed'
  return 'migrate_failed'
}

export async function startRuntime(config: Config, options: RuntimeOptions = {}): Promise<Runtime> {
  const runtimeLocale = getEnvDefaultLocale()
  const logger = createLogger({ level: config.logLevel })
  const log = options.log ?? ((line: string) => console.log(line))
  const firstRetryMs = options.retryMs ?? 5_000
  const maxRetryMs = options.maxRetryMs ?? 60_000
  const recheckCooldownMs = options.recheckCooldownMs ?? 2_000
  const start = options.start ?? startService
  const probe = options.probe ?? probeDatabase
  const gate = new SetupGate(config.setupCode)
  let service: Service | null = null
  let status: DatabaseStatus = config.database
    ? { state: 'unavailable', ...config.database, check: null, startupProblem: null }
    : { state: 'missing', source: null, url: null, check: null, startupProblem: null }
  let busy = false
  let retryTimer: NodeJS.Timeout | null = null
  let retryMs = firstRetryMs
  let stopped = false
  let lastProblem = ''
  let lastRecheckAt = 0
  let attemptInFlight: Promise<void> | null = null

  const announce = () => {
    const opened = gate.isOpen
    const code = gate.open()
    if (opened) return
    const source = config.setupCode ? t(runtimeLocale, 'runtime.setupCodeSource') : ''
    log('')
    log(t(runtimeLocale, 'runtime.setupCodeBanner', { code, source }))
    log(t(runtimeLocale, 'runtime.setupCodeHint'))
    log('')
  }

  const host: SetupHost = {
    gate,
    migrationsFolder: config.migrationsFolder,
    masterKey: Boolean(config.masterKey),
    database: () => status,
    exclusive: async (fn, locale) => {
      if (busy) throw new SetupBusyError(locale ?? runtimeLocale)
      busy = true
      try {
        return await fn()
      } finally {
        busy = false
      }
    },
    activate: (url, locale) => activate(url, locale ?? runtimeLocale),
    recheck: () => triggerRecheck(),
  }
  const setupApp = createSetupApp({
    host,
    trustedProxies: config.trustedProxies,
    webDir: config.webDir,
    logger,
  })

  const switchTo = (svc: Service, source: DatabaseSource, url: string, accountsCount: number) => {
    service = svc
    status = { state: 'ready', source, url, check: null, startupProblem: null }
    if (accountsCount === 0) announce()
    else gate.close()
  }

  const inflight = new Set<Promise<unknown>>()
  const track = <T>(work: Promise<T>): Promise<T> => {
    inflight.add(work)
    void work.then(
      () => inflight.delete(work),
      () => inflight.delete(work),
    )
    return work
  }

  const activate = (url: string, locale: Locale) => track(activateNow(url, locale))

  async function activateNow(url: string, locale: Locale): Promise<'switched'> {
    if (stopped) throw new ActivationError(t(locale, 'setup.stopping'))
    if (status.state !== 'missing')
      throw new ActivationError(t(locale, 'setup.dbAlreadyConfigured'))
    const file = join(config.dataDir, DATA_FILE)
    try {
      await assertWritable(config.dataDir)
    } catch (err) {
      console.error('数据目录无法写入', { code: (err as { code?: unknown }).code })
      throw new ActivationError(t(locale, 'setup.dataDirNotWritable', { dir: config.dataDir }))
    }
    let svc: Service
    try {
      svc = await start(config, url, { setup: host, locale, logger })
    } catch (err) {
      if (err instanceof StartupError) {
        logInternalError(`接入数据库失败（${err.step}）`, err.cause)
        throw new ActivationError(startupText(err, locale))
      }
      logInternalError('接入数据库失败', err)
      throw new ActivationError(t(locale, 'setup.activationFailed'))
    }
    let accountsCount: number
    try {
      accountsCount = await svc.accounts()
    } catch (err) {
      logInternalError('读取账号数失败', err)
      await stopService(svc)
      throw new ActivationError(t(locale, 'setup.activationReadAccountsFailed'))
    }
    if (stopped) {
      await stopService(svc)
      throw new ActivationError(t(locale, 'setup.activationStopping'))
    }
    try {
      await writeDataFile(config.dataDir, { databaseUrl: url })
    } catch (err) {
      console.error('写入数据库连接失败', { code: (err as { code?: unknown }).code })
      await stopService(svc)
      throw new ActivationError(t(locale, 'setup.activationWriteFileFailed', { file }))
    }
    switchTo(svc, 'file', url, accountsCount)
    log(`已接入数据库，连接保存在 ${file}`)
    return 'switched'
  }

  const report = (problem: string, mode: 'retrying' | 'diagnostic' = 'retrying') => {
    const key = `${mode}:${problem}`
    if (key === lastProblem) return
    lastProblem = key
    const from = status.source
      ? databaseSourceLabel(status.source, runtimeLocale)
      : t(runtimeLocale, 'db.source.config')
    console.error(
      t(
        runtimeLocale,
        mode === 'diagnostic' ? 'db.fatalDiagnosticMode' : 'db.tempUnavailableRetrying',
        { source: from, problem },
      ),
    )
  }

  const clearRetryTimer = () => {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const scheduleRetry = () => {
    if (stopped || status.state !== 'unavailable') return
    clearRetryTimer()
    retryTimer = setTimeout(() => {
      retryTimer = null
      void retry().catch((err: unknown) => {
        logInternalError('重试连接数据库出错', err)
        scheduleRetry()
      })
    }, retryMs)
    retryTimer.unref()
    retryMs = Math.min(retryMs * 2, maxRetryMs)
  }

  async function attempt(url: string, source: DatabaseSource): Promise<boolean> {
    const check = await probe(url, config.migrationsFolder, runtimeLocale)
    if (!check.ready) {
      if (isFatal(check)) {
        gate.close()
        status = { state: 'failed', source, url, check, startupProblem: null }
        report(checkProblem(check, runtimeLocale), 'diagnostic')
        return false
      }
      status = { state: 'unavailable', source, url, check, startupProblem: null }
      report(checkProblem(check, runtimeLocale), 'retrying')
      return false
    }
    let svc: Service
    try {
      svc = await start(config, url, { setup: host, locale: runtimeLocale, logger })
    } catch (err) {
      if (!(err instanceof StartupError)) throw err
      logInternalError(`启动失败（${err.step}）`, err.cause)
      const kind = transientFailure(err.cause)
      if (!kind) {
        gate.close()
        status = {
          state: 'failed',
          source,
          url,
          check,
          startupProblem: startupProblemOf(err),
        }
        report(startupText(err, runtimeLocale), 'diagnostic')
        return false
      }
      status = { state: 'unavailable', source, url, check: failedCheck(kind), startupProblem: null }
      report(databaseFailureLabel(kind, runtimeLocale), 'retrying')
      return false
    }
    let accountsCount: number
    try {
      accountsCount = await svc.accounts()
    } catch (err) {
      logInternalError('读取账号数失败', err)
      await stopService(svc)
      const kind = transientFailure(err) ?? 'unknown'
      status = { state: 'unavailable', source, url, check: failedCheck(kind), startupProblem: null }
      report(
        t(runtimeLocale, 'db.readAccountsFailed', {
          reason: databaseFailureLabel(kind, runtimeLocale),
        }),
        'retrying',
      )
      return false
    }
    if (stopped) {
      await stopService(svc)
      return false
    }
    clearRetryTimer()
    switchTo(svc, source, url, accountsCount)
    return true
  }

  function runAttemptOnce(): Promise<void> {
    if (attemptInFlight) return attemptInFlight
    const work = track(
      (async () => {
        if (
          stopped ||
          (status.state !== 'unavailable' && status.state !== 'failed') ||
          !status.url ||
          !status.source
        ) {
          return
        }
        if (await attempt(status.url, status.source)) {
          log('已接上数据库')
          return
        }
        if (status.state === 'unavailable') scheduleRetry()
      })(),
    ).finally(() => {
      attemptInFlight = null
    })
    attemptInFlight = work
    return work
  }

  function retry(): Promise<void> {
    if (stopped || status.state !== 'unavailable') return Promise.resolve()
    return runAttemptOnce()
  }

  // 诊断页或数据库不可用页点击「重新检查」时触发单次立即探测，与后台重试共享单飞锁并带短冷却防刷
  function triggerRecheck(): Promise<void> {
    if (
      stopped ||
      (status.state !== 'unavailable' && status.state !== 'failed') ||
      !status.url ||
      !status.source
    ) {
      return Promise.resolve()
    }
    if (attemptInFlight) return attemptInFlight
    const now = Date.now()
    if (recheckCooldownMs > 0 && now - lastRecheckAt < recheckCooldownMs) {
      return Promise.resolve()
    }
    clearRetryTimer()
    retryMs = firstRetryMs
    return runAttemptOnce().finally(() => {
      lastRecheckAt = Date.now()
    })
  }

  if (!config.database) {
    log(`没有配置数据库（DATABASE_URL 或 ${join(config.dataDir, DATA_FILE)}），只提供初始化页`)
    announce()
  } else if (!(await attempt(config.database.url, config.database.source))) {
    if (status.state === 'unavailable') scheduleRetry()
  }

  return {
    fetch: (request, ...rest) => (service ? service.app : setupApp).fetch(request, ...rest),
    state: () => status.state,
    gate,
    stop: async (drained = Promise.resolve()) => {
      stopped = true
      clearRetryTimer()
      await Promise.allSettled([...inflight])
      const svc = service
      await Promise.all([svc?.jobs.stop(), drained])
      await svc?.modelCallRecorder?.stop().catch(() => {})
      await svc?.database.close()
    },
  }
}

async function stopService(svc: Service): Promise<void> {
  await svc.jobs.stop().catch(() => {})
  await svc.modelCallRecorder?.stop().catch(() => {})
  await svc.database.close().catch(() => {})
}
