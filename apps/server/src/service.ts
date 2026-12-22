import { DEFAULT_LOCALE, type Locale } from '@kioku/contracts'
import { count, DrizzleQueryError, sql } from 'drizzle-orm'
import postgres from 'postgres'

import { createApp } from './app'
import type { Config } from './config'
import { backfillCredentialIndex } from './credential/backfill'
import { prepareMasterKey } from './crypto/rotation'
import { connect, errorText, loggableError, type Database } from './db/client'
import { databaseFailureLabel } from './db/labels'
import { MigrationStateError, runMigrations } from './db/migrate'
import { failureOf } from './db/probe'
import { accounts } from './db/schema'
import type { SetupHost } from './http/env'
import { createLogger, type ServerLogger } from './http/logger'
import { t } from './i18n'
import { startJobs, type Jobs } from './jobs/queue'
import { ModelCallRecorder } from './models/telemetry'

// 完整服务启动入口：连库、迁移、核对并同步重封主密钥、起后台任务、组装路由。
// 冷启动、断线重试与初始化页接入均走此同一路径
export interface Service {
  app: ReturnType<typeof createApp>
  database: Database
  jobs: Jobs & { stop: () => Promise<void> }
  modelCallRecorder: ModelCallRecorder
  accounts: () => Promise<number>
}

type Step = 'connect' | 'migrate' | 'master_key' | 'jobs'

export class StartupError extends Error {
  constructor(
    readonly step: Step,
    override readonly cause: unknown,
    locale: Locale = DEFAULT_LOCALE,
  ) {
    super(t(locale, 'setup.startupFailed', { step }))
  }
}

const isDatabaseError = (err: unknown) =>
  err instanceof DrizzleQueryError || err instanceof postgres.PostgresError

export function startupText(err: StartupError, locale: Locale = DEFAULT_LOCALE): string {
  const { step, cause } = err
  const own = cause instanceof Error && !isDatabaseError(cause) && !('code' in cause)
  switch (step) {
    case 'connect':
      return t(locale, 'setup.connectFailed', {
        reason: databaseFailureLabel(failureOf(cause), locale),
      })
    case 'migrate':
      return cause instanceof MigrationStateError ? cause.message : t(locale, 'setup.migrateFailed')
    case 'master_key':
      return own
        ? cause.message
        : t(locale, 'setup.masterKeyCheckFailed', { detail: errorText(cause, locale) })
    case 'jobs':
      return t(locale, 'setup.jobsStartFailed')
  }
}

export async function startService(
  config: Config,
  url: string,
  extra: { setup?: SetupHost; locale?: Locale; logger?: ServerLogger } = {},
): Promise<Service> {
  const locale = extra.locale ?? DEFAULT_LOCALE
  const logger = extra.logger ?? createLogger({ level: config.logLevel })
  const database = connect(url)
  let jobs: Service['jobs'] | null = null
  let modelCallRecorder: ModelCallRecorder | null = null
  const step = async <T>(name: Step, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn()
    } catch (err) {
      throw new StartupError(name, err, locale)
    }
  }
  try {
    await step('connect', () => database.db.execute(sql`select 1`))
    await step('migrate', () => runMigrations(database, config.migrationsFolder, locale))
    const rotated = await step('master_key', () =>
      prepareMasterKey(database.db, config.masterKey, locale),
    )
    if (rotated.rewrappedCredentials + rotated.rewrappedSettings > 0) {
      console.log(
        `主密钥轮换完成：重封凭据 ${rotated.rewrappedCredentials} 条、模型设置 ${rotated.rewrappedSettings} 项`,
      )
    }

    // 独立于主密钥校验之外的幂等索引回填：单行坏载荷仅跳过记 warn，绝不抛 StartupError
    try {
      const backfilled = await backfillCredentialIndex(database.db, config.masterKey, { logger })
      if (backfilled.updated > 0 || backfilled.skipped > 0) {
        logger.job({
          job: 'credential_index_backfill',
          counts: { updated: backfilled.updated, skipped: backfilled.skipped },
          total: backfilled.updated + backfilled.skipped,
          level: backfilled.skipped > 0 ? 'warn' : 'info',
        })
      }
    } catch (err) {
      logger.warn('credential_index_backfill_failed', { error: loggableError(err) })
    }

    modelCallRecorder = new ModelCallRecorder(database.db)

    const started = await step('jobs', () =>
      startJobs({
        connectionString: url,
        db: database.db,
        masterKey: config.masterKey,
        logger,
      }),
    )
    jobs = started
    void started.enqueueBackfill({ rescanOnConflict: true })

    const app = createApp({
      db: database.db,
      cookieSecure: config.cookieSecure,
      masterKey: config.masterKey,
      trustedProxies: config.trustedProxies,
      ...(config.recallMinScore !== undefined ? { recallMinScore: config.recallMinScore } : {}),
      webDir: config.webDir,
      jobs: started,
      modelCallRecorder,
      logger,
      ...(extra.setup ? { setup: extra.setup } : {}),
    })
    return {
      app,
      database,
      jobs: started,
      modelCallRecorder,
      accounts: async () => {
        const [row] = await database.db.select({ n: count() }).from(accounts)
        return row?.n ?? 0
      },
    }
  } catch (err) {
    await jobs?.stop().catch(() => {})
    await modelCallRecorder?.stop().catch(() => {})
    await database.close().catch(() => {})
    throw err
  }
}
