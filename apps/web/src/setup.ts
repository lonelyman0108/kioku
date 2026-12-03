import {
  DatabaseSetupError,
  type DatabaseCheck,
  type DatabaseFailure,
  type DatabaseProblem,
  type DatabaseProblemCode,
  type DatabaseSource,
  type DatabaseSslMode,
  type DatabaseSummary,
  type ExistingData,
  type ExtensionState,
  type ProvisionProblem,
  type StartupProblem,
} from '@kioku/contracts'

import { ApiError } from './api/client'
import type { Property } from './components/ui/PropertyList.vue'
import { t, type WebMessageKey } from './i18n'

export const SSL_MODE_ITEMS: { value: DatabaseSslMode; label: string }[] = [
  {
    value: 'disable',
    get label() {
      return t('setup.ssl.disable')
    },
  },
  {
    value: 'require',
    get label() {
      return t('setup.ssl.require')
    },
  },
  {
    value: 'verify-full',
    get label() {
      return t('setup.ssl.verifyFull')
    },
  },
]

const FAILURE_NAME_KEYS: Readonly<Record<DatabaseFailure, WebMessageKey>> = {
  unreachable: 'setup.failureName.unreachable',
  host_not_found: 'setup.failureName.host_not_found',
  timeout: 'setup.failureName.timeout',
  auth_failed: 'setup.failureName.auth_failed',
  not_allowed: 'setup.failureName.not_allowed',
  database_missing: 'setup.failureName.database_missing',
  permission_denied: 'setup.failureName.permission_denied',
  ssl_unsupported: 'setup.failureName.ssl_unsupported',
  ssl_failed: 'setup.failureName.ssl_failed',
  busy: 'setup.failureName.busy',
  unknown: 'setup.failureName.unknown',
}

const FAILURE_HINT_KEYS: Readonly<Record<DatabaseFailure, WebMessageKey>> = {
  unreachable: 'setup.failureHint.unreachable',
  host_not_found: 'setup.failureHint.host_not_found',
  timeout: 'setup.failureHint.timeout',
  auth_failed: 'setup.failureHint.auth_failed',
  not_allowed: 'setup.failureHint.not_allowed',
  database_missing: 'setup.failureHint.database_missing',
  permission_denied: 'setup.failureHint.permission_denied',
  ssl_unsupported: 'setup.failureHint.ssl_unsupported',
  ssl_failed: 'setup.failureHint.ssl_failed',
  busy: 'setup.failureHint.busy',
  unknown: 'setup.failureHint.unknown',
}

const SOURCE_NAME_KEYS: Readonly<Record<DatabaseSource, WebMessageKey>> = {
  env: 'setup.source.env',
  file: 'setup.source.file',
}

const EXTENSION_STATE_KEYS: Readonly<Record<ExtensionState, WebMessageKey>> = {
  installed: 'setup.extensionState.installed',
  available: 'setup.extensionState.available',
  missing: 'setup.extensionState.missing',
}

const EXISTING_DATA_KEYS: Readonly<Record<ExistingData, WebMessageKey>> = {
  empty: 'setup.existing.empty',
  migrated: 'setup.existing.migrated',
  kioku: 'setup.existing.kioku',
  pre_baseline: 'setup.existing.pre_baseline',
  newer: 'setup.existing.newer',
}

const PROBLEM_NAME_KEYS: Readonly<Record<DatabaseProblemCode, WebMessageKey>> = {
  connection: 'setup.problemName.connection',
  invalid_url: 'setup.problemName.invalid_url',
  extension_not_installed: 'setup.problemName.extension_not_installed',
  extension_missing: 'setup.problemName.extension_missing',
  pre_baseline: 'setup.problemName.pre_baseline',
  newer: 'setup.problemName.newer',
  insufficient_privilege: 'setup.problemName.insufficient_privilege',
  insufficient_write_privilege: 'setup.problemName.insufficient_write_privilege',
  inspect_failed: 'setup.problemName.inspect_failed',
}

const STARTUP_PROBLEM_NAME_KEYS: Readonly<Record<StartupProblem, WebMessageKey>> = {
  master_key_missing: 'setup.problemName.master_key_missing',
  master_key_mismatch: 'setup.problemName.master_key_mismatch',
  migrate_failed: 'setup.problemName.migrate_failed',
  jobs_failed: 'setup.problemName.jobs_failed',
}

const STARTUP_PROBLEM_HINT_KEYS: Readonly<Record<StartupProblem, WebMessageKey>> = {
  master_key_missing: 'setup.problemHint.master_key_missing',
  master_key_mismatch: 'setup.problemHint.master_key_mismatch',
  migrate_failed: 'setup.problemHint.migrate_failed',
  jobs_failed: 'setup.problemHint.jobs_failed',
}

export function databaseFailureName(failure: DatabaseFailure): string {
  return t(FAILURE_NAME_KEYS[failure])
}

export function databaseFailureHint(
  failure: DatabaseFailure,
  source: DatabaseSource | null = null,
): string {
  if (failure === 'database_missing' && source === 'env') {
    return t('setup.failureHint.database_missing_env')
  }
  return t(FAILURE_HINT_KEYS[failure])
}

export function databaseSourceName(source: DatabaseSource): string {
  return t(SOURCE_NAME_KEYS[source])
}

export type CheckVerdict = 'passed' | 'notice' | 'blocked'

export const VERDICT_NAMES: Record<CheckVerdict, string> = {
  get passed() {
    return t('setup.verdict.passed')
  },
  get notice() {
    return t('setup.verdict.notice')
  },
  get blocked() {
    return t('setup.verdict.blocked')
  },
}

export interface CheckRow {
  key: string
  label: string
  value: string
  verdict: CheckVerdict
  detail?: string
}

export interface CheckRowsOptions {
  locked?: boolean
  database?: string
  startupProblem?: StartupProblem | null
}

function problemHint(
  problem: DatabaseProblem,
  context: { locked: boolean; database: string; role: string },
): string {
  switch (problem.code) {
    case 'invalid_url':
      return t('setup.problemHint.invalid_url')
    case 'extension_not_installed':
      return t(
        context.locked
          ? 'setup.problemHint.extension_not_installed_locked'
          : 'setup.problemHint.extension_not_installed',
        { extension: problem.extension ?? '' },
      )
    case 'extension_missing':
      return t('setup.problemHint.extension_missing')
    case 'pre_baseline':
      return t('setup.problemHint.pre_baseline')
    case 'newer':
      return t('setup.problemHint.newer')
    case 'insufficient_privilege':
      return t('setup.problemHint.insufficient_privilege')
    case 'insufficient_write_privilege':
      return t('setup.problemHint.insufficient_write_privilege', {
        database: context.database,
        role: context.role,
      })
    case 'inspect_failed':
      return t('setup.problemHint.inspect_failed')
    case 'connection':
      return t('setup.failureHint.unknown')
  }
}

function existingRow(
  check: DatabaseCheck,
  locked: boolean,
): Pick<CheckRow, 'value' | 'verdict' | 'detail'> {
  if (check.existing === 'kioku' && check.accounts) {
    return {
      value: t('setup.existing.kiokuWithAccounts', {
        label: t(EXISTING_DATA_KEYS.kioku),
        count: check.accounts,
      }),
      verdict: locked ? 'passed' : 'notice',
      ...(locked ? {} : { detail: t('setup.existing.kiokuNotice') }),
    }
  }
  return { value: t(EXISTING_DATA_KEYS[check.existing!]), verdict: 'passed' }
}

export function checkRows(check: DatabaseCheck | null, options: CheckRowsOptions = {}): CheckRow[] {
  const locked = Boolean(options.locked)
  const database = options.database?.trim() || 'kioku'
  const startupProblem = options.startupProblem ?? null

  if (!check) {
    if (!startupProblem) return []
    return [
      {
        key: 'startup',
        label: t('setup.row.startup'),
        value: t(STARTUP_PROBLEM_NAME_KEYS[startupProblem]),
        verdict: 'blocked',
        detail: t(STARTUP_PROBLEM_HINT_KEYS[startupProblem]),
      },
    ]
  }

  const invalidUrl = check.problems.find((p) => p.code === 'invalid_url')
  if (invalidUrl) {
    return [
      {
        key: 'url-format',
        label: t('setup.row.urlFormat'),
        value: t(PROBLEM_NAME_KEYS.invalid_url),
        verdict: 'blocked',
        detail: t('setup.problemHint.invalid_url'),
      },
    ]
  }

  if (check.failure) {
    return [
      {
        key: 'connection',
        label: t('setup.row.connection'),
        value: databaseFailureName(check.failure),
        verdict: 'blocked',
        detail: t(FAILURE_HINT_KEYS[check.failure]),
      },
    ]
  }

  const hintContext = { locked, database, role: check.role?.name || 'kioku' }
  const problem = (match: (p: DatabaseProblem) => boolean) => check.problems.find(match)
  const verdictOf = (found: DatabaseProblem | undefined) =>
    found
      ? {
          verdict: 'blocked' as const,
          detail: problemHint(found, hintContext),
        }
      : { verdict: 'passed' as const }

  const rows: CheckRow[] = [
    {
      key: 'connection',
      label: t('setup.row.connection'),
      value: t('setup.row.connectionOk'),
      verdict: 'passed',
    },
  ]
  if (check.role) {
    rows.push({
      key: 'role',
      label: t('setup.row.role'),
      value: check.role.name,
      verdict: 'passed',
    })
  }
  for (const { name, state } of check.extensions) {
    rows.push({
      key: `extension-${name}`,
      label: t('setup.row.extension', { name }),
      value: t(EXTENSION_STATE_KEYS[state]),
      ...verdictOf(problem((p) => p.extension === name)),
    })
  }
  const writeProblem = problem((p) => p.code === 'insufficient_write_privilege')
  if (writeProblem) {
    rows.push({
      key: 'write-privilege',
      label: t('setup.row.writePrivilege'),
      value: t(PROBLEM_NAME_KEYS.insufficient_write_privilege),
      ...verdictOf(writeProblem),
    })
  } else if (check.writable === true) {
    rows.push({
      key: 'write-privilege',
      label: t('setup.row.writePrivilege'),
      value: t('setup.row.writePrivilegeOk'),
      verdict: 'passed',
    })
  }
  if (check.existing) {
    const found = problem((p) => p.code === 'pre_baseline' || p.code === 'newer')
    rows.push({
      key: 'existing',
      label: t('setup.row.existing'),
      ...(found
        ? { value: t(EXISTING_DATA_KEYS[check.existing]), ...verdictOf(found) }
        : existingRow(check, locked)),
    })
  }
  const access = problem((p) => p.code === 'insufficient_privilege' || p.code === 'inspect_failed')
  if (access) {
    rows.push({
      key: 'access',
      label: t('setup.row.access'),
      value: t(PROBLEM_NAME_KEYS[access.code]),
      ...verdictOf(access),
    })
  }
  if (startupProblem) {
    rows.push({
      key: 'startup',
      label: t('setup.row.startup'),
      value: t(STARTUP_PROBLEM_NAME_KEYS[startupProblem]),
      verdict: 'blocked',
      detail: t(STARTUP_PROBLEM_HINT_KEYS[startupProblem]),
    })
  }
  if (check.unrelatedTables > 0) {
    rows.push({
      key: 'unrelated',
      label: t('setup.row.unrelated'),
      value: t('setup.row.unrelatedCount', { count: check.unrelatedTables }),
      verdict: 'notice',
      detail: t('setup.row.unrelatedDetail'),
    })
  }
  return rows
}

export function summaryFacts(
  summary: DatabaseSummary,
  source: DatabaseSource | null,
): Property[][] {
  return [
    [
      ...(source
        ? [{ key: 'source', label: t('setup.fact.source'), value: databaseSourceName(source) }]
        : []),
      { key: 'host', label: t('setup.fact.host'), value: summary.host },
      { key: 'port', label: t('setup.fact.port'), value: summary.port },
      { key: 'database', label: t('setup.fact.database'), value: summary.database },
      { key: 'username', label: t('setup.fact.username'), value: summary.username },
      {
        key: 'password',
        label: t('setup.fact.password'),
        value: summary.passwordSet ? t('setup.fact.passwordSet') : t('setup.fact.passwordUnset'),
      },
      { key: 'ssl', label: t('setup.fact.ssl'), value: summary.ssl },
    ],
  ]
}

export function lockedHint(source: DatabaseSource): string {
  return source === 'env' ? t('setup.lockedHint.env') : t('setup.lockedHint.file')
}

export function setupFailure(
  err: unknown,
  fallback: string,
): { message: string; check: DatabaseCheck | null; problem: ProvisionProblem | null } {
  if (!(err instanceof ApiError)) return { message: fallback, check: null, problem: null }
  const parsed = DatabaseSetupError.safeParse(err.payload)
  return {
    message: err.message,
    check: parsed.success ? (parsed.data.check ?? null) : null,
    problem: parsed.success ? (parsed.data.problem ?? null) : null,
  }
}
