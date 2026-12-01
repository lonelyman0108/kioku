import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

import { COMMIT_SHA, DEFAULT_LOCALE, versionLabel, type Locale } from '@kioku/contracts'

import { loadConfig, type Config } from '../../config'
import { keyIdOf } from '../../crypto/keyring'
import { checkMasterKey } from '../../crypto/rotation'
import { connect } from '../../db/client'
import {
  databaseFailureLabel,
  databaseProblemLabel,
  databaseSourceLabel,
  existingDataLabel,
  extensionStateLabel,
  isDatabaseFailure,
  isExistingData,
  isExtensionState,
} from '../../db/labels'
import { pendingMigrations } from '../../db/migrate'
import { probeDatabase, summarize } from '../../db/probe'
import { t, type ServerMessageKey } from '../../i18n'
import { BUILD } from '../../version'
import {
  detectCliEnvLocale,
  extractLocaleOption,
  getDatabaseEnvHelp,
  runCli,
  UsageError,
} from '../common'
import { dim, formatRows, green, red, renderStrataBox, yellow } from '../format'

type WebUiState = 'served' | 'missing' | 'off'

const WEB_UI_KEYS: Record<WebUiState, ServerMessageKey> = {
  served: 'cli.statusWebUiServed',
  missing: 'cli.statusWebUiMissing',
  off: 'cli.statusWebUiOff',
}

export function getStatusHelp(locale: Locale = DEFAULT_LOCALE): string {
  return t(locale, 'cli.statusHelp', { databaseEnvHelp: getDatabaseEnvHelp(locale) })
}

export const STATUS_HELP = getStatusHelp(DEFAULT_LOCALE)

function parseStatusOptions(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      options: {
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    }).values
  } catch (err) {
    throw new UsageError((err as Error).message)
  }
}

export interface StatusReport {
  ready: boolean
  version: string
  commit: string | null
  configError: string | null
  database: {
    configured: boolean
    source: string | null
    summary: ReturnType<typeof summarize>
    ready: boolean
    failure: string | null
    existing: string | null
    role: { name: string; superuser: boolean } | null
    extensions: { name: string; state: string }[]
    problems: string[]
    pendingMigrations: number | null
    accounts: number | null
    unrelatedTables: number
  } | null
  masterKey: {
    configured: boolean
    currentId: string | null
    previousId: string | null
    matched: boolean | null
    error: string | null
  } | null
  webUi: WebUiState | null
}

export async function collectStatus(
  locale: Locale = DEFAULT_LOCALE,
  env: NodeJS.ProcessEnv = process.env,
): Promise<StatusReport> {
  let config: Config
  try {
    config = loadConfig(env, locale)
  } catch (err) {
    return {
      ready: false,
      version: BUILD.version,
      commit: BUILD.commit,
      configError: err instanceof Error ? err.message : String(err),
      database: null,
      masterKey: null,
      webUi: null,
    }
  }

  const webUi: WebUiState = !config.webDir
    ? 'off'
    : existsSync(join(config.webDir, 'index.html'))
      ? 'served'
      : 'missing'

  const currentId = config.masterKey ? keyIdOf(config.masterKey.current) : null
  const previousId = config.masterKey?.previous ? keyIdOf(config.masterKey.previous) : null

  if (!config.database) {
    return {
      ready: false,
      version: BUILD.version,
      commit: BUILD.commit,
      configError: null,
      database: {
        configured: false,
        source: null,
        summary: null,
        ready: false,
        failure: null,
        existing: null,
        role: null,
        extensions: [],
        problems: [],
        pendingMigrations: null,
        accounts: null,
        unrelatedTables: 0,
      },
      masterKey: {
        configured: config.masterKey !== null,
        currentId,
        previousId,
        matched: null,
        error: null,
      },
      webUi,
    }
  }

  const summary = summarize(config.database.url)
  const probe = await probeDatabase(config.database.url, config.migrationsFolder, locale)
  const problems = probe.problems.map((p) => databaseProblemLabel(p, probe.failure, locale))

  let pending: number | null = null
  let matched: boolean | null = null
  let masterKeyError: string | null = null

  const canInspectTables =
    probe.failure === null &&
    (probe.existing === 'kioku' || probe.existing === 'migrated') &&
    !probe.problems.some((p) => p.code === 'insufficient_privilege' || p.code === 'inspect_failed')

  if (canInspectTables) {
    const database = connect(config.database.url, { max: 1 })
    try {
      pending = await pendingMigrations(database.db, config.migrationsFolder)
      try {
        await checkMasterKey(database.db, config.masterKey, locale)
        matched = true
      } catch (err) {
        matched = false
        masterKeyError = err instanceof Error ? err.message : String(err)
      }
    } finally {
      await database.close().catch(() => {})
    }
  }

  const ready = probe.ready && (pending === null || pending === 0) && matched !== false

  return {
    ready,
    version: BUILD.version,
    commit: BUILD.commit,
    configError: null,
    database: {
      configured: true,
      source: config.database.source,
      summary,
      ready: probe.ready,
      failure: probe.failure,
      existing: probe.existing,
      role: probe.role,
      extensions: probe.extensions,
      problems,
      pendingMigrations: pending,
      accounts: probe.accounts,
      unrelatedTables: probe.unrelatedTables,
    },
    masterKey: {
      configured: config.masterKey !== null,
      currentId,
      previousId,
      matched,
      error: masterKeyError,
    },
    webUi,
  }
}

export function renderReport(report: StatusReport, locale: Locale = DEFAULT_LOCALE): string {
  const out = process.stdout
  const badge = versionLabel(report.version)
  const boxTitle = t(locale, 'cli.statusBoxTitle')
  if (report.configError) {
    return renderStrataBox(
      boxTitle,
      [red(t(locale, 'cli.statusConfigError', { error: report.configError }), out)],
      {
        stream: out,
        badge,
      },
    )
  }

  const db = report.database!
  const mk = report.masterKey!
  const rows: [string, string][] = []

  const commitText =
    report.commit && COMMIT_SHA.test(report.commit) ? ` (${report.commit.slice(0, 7)})` : ''
  rows.push([t(locale, 'cli.statusRowVersion'), `${badge}${commitText}`])
  if (report.webUi)
    rows.push([t(locale, 'cli.statusRowWebUi'), t(locale, WEB_UI_KEYS[report.webUi])])

  if (!db.configured) {
    rows.push([
      t(locale, 'cli.statusRowDatabase'),
      yellow(t(locale, 'cli.statusDbNotConfigured'), out),
    ])
  } else {
    const sourceLabel =
      db.source === 'env' || db.source === 'file'
        ? databaseSourceLabel(db.source, locale)
        : (db.source ?? '')
    const host = db.summary
      ? `${db.summary.host}:${db.summary.port}/${db.summary.database}`
      : t(locale, 'cli.statusUnknown')
    rows.push([t(locale, 'cli.statusRowDatabase'), `${host} ${dim(`(${sourceLabel})`, out)}`])
    if (db.failure) {
      const text = isDatabaseFailure(db.failure)
        ? databaseFailureLabel(db.failure, locale)
        : db.failure
      rows.push([t(locale, 'cli.statusRowConnection'), red(text, out)])
    } else {
      rows.push([
        t(locale, 'cli.statusRowConnection'),
        db.ready
          ? green(t(locale, 'cli.statusConnOk'), out)
          : red(t(locale, 'cli.statusConnBlocked'), out),
      ])
    }
    if (db.role) {
      rows.push([
        t(locale, 'cli.statusRowRole'),
        `${db.role.name}${db.role.superuser ? t(locale, 'cli.statusSuperuserSuffix') : ''}`,
      ])
    }
    if (db.extensions.length) {
      const extText = db.extensions
        .map((e) => {
          const stateText = isExtensionState(e.state)
            ? extensionStateLabel(e.state, locale)
            : e.state
          return `${e.name}: ${stateText}`
        })
        .join(t(locale, 'cli.extJoiner'))
      rows.push([t(locale, 'cli.statusRowExtensions'), extText])
    }
    if (db.existing) {
      const text = isExistingData(db.existing)
        ? existingDataLabel(db.existing, locale)
        : db.existing
      rows.push([t(locale, 'cli.statusRowSchema'), text])
    }
    if (db.pendingMigrations !== null) {
      rows.push([
        t(locale, 'cli.statusRowPendingMigrations'),
        db.pendingMigrations === 0
          ? green(t(locale, 'cli.statusMigrationsUpToDate'), out)
          : yellow(t(locale, 'cli.statusMigrationsPending', { count: db.pendingMigrations }), out),
      ])
    }
    if (db.accounts !== null) rows.push([t(locale, 'cli.statusRowAccounts'), String(db.accounts)])
  }

  if (!mk.configured) {
    rows.push([
      t(locale, 'cli.statusRowMasterKey'),
      yellow(t(locale, 'cli.statusMasterKeyNotConfigured'), out),
    ])
  } else {
    const state =
      mk.matched === true
        ? green(t(locale, 'cli.statusMasterKeyMatched'), out)
        : mk.matched === false
          ? red(t(locale, 'cli.statusMasterKeyMismatched'), out)
          : t(locale, 'cli.statusMasterKeyConfigured')
    rows.push([t(locale, 'cli.statusRowMasterKey'), `${state} ${dim(`(${mk.currentId})`, out)}`])
  }

  const lines: (string | { divider: true })[] = [...formatRows(rows, { stream: out })]
  if (db.problems.length || mk.error) {
    lines.push({ divider: true })
    for (const p of db.problems) lines.push(red(`× ${p}`, out))
    if (mk.error) lines.push(red(`× ${mk.error}`, out))
  }
  lines.push({ divider: true })
  lines.push(
    report.ready
      ? green(t(locale, 'cli.statusReady'), out)
      : red(t(locale, 'cli.statusNotReady'), out),
  )

  return renderStrataBox(boxTitle, lines, { stream: out, badge })
}

export function runStatus(
  argv: string[],
  initialLocale?: Locale,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let locale = initialLocale ?? detectCliEnvLocale(env)
  let args: string[]
  try {
    const extracted = extractLocaleOption(argv, env, initialLocale)
    locale = extracted.locale
    args = extracted.args
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(`${err.message}\n\n${getStatusHelp(locale)}`)
      return Promise.resolve(2)
    }
    console.error(err instanceof Error ? err.message : err)
    return Promise.resolve(1)
  }
  return runCli(getStatusHelp(locale), async () => {
    const opts = parseStatusOptions(args)
    if (opts.help) {
      console.log(getStatusHelp(locale))
      return 0
    }
    const report = await collectStatus(locale, env)
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2))
    } else {
      console.log(renderReport(report, locale))
    }
    return report.ready ? 0 : 1
  })
}
