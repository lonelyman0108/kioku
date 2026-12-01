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
  extension_not_installed: 'setup.problemName.extension_not_installed',
  extension_missing: 'setup.problemName.extension_missing',
  pre_baseline: 'setup.problemName.pre_baseline',
  newer: 'setup.problemName.newer',
  insufficient_privilege: 'setup.problemName.insufficient_privilege',
  inspect_failed: 'setup.problemName.inspect_failed',
}

export function databaseFailureName(failure: DatabaseFailure): string {
  return t(FAILURE_NAME_KEYS[failure])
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

function problemHint(problem: DatabaseProblem): string {
  switch (problem.code) {
    case 'extension_not_installed':
      return t('setup.problemHint.extension_not_installed', { extension: problem.extension ?? '' })
    case 'extension_missing':
      return t('setup.problemHint.extension_missing')
    case 'pre_baseline':
      return t('setup.problemHint.pre_baseline')
    case 'newer':
      return t('setup.problemHint.newer')
    case 'insufficient_privilege':
      return t('setup.problemHint.insufficient_privilege')
    case 'inspect_failed':
      return t('setup.problemHint.inspect_failed')
    case 'connection':
      return t('setup.failureHint.unknown')
  }
}

function existingRow(check: DatabaseCheck): Pick<CheckRow, 'value' | 'verdict' | 'detail'> {
  if (check.existing === 'kioku' && check.accounts) {
    return {
      value: t('setup.existing.kiokuWithAccounts', {
        label: t(EXISTING_DATA_KEYS.kioku),
        count: check.accounts,
      }),
      verdict: 'notice',
      detail: t('setup.existing.kiokuNotice'),
    }
  }
  return { value: t(EXISTING_DATA_KEYS[check.existing!]), verdict: 'passed' }
}

export function checkRows(check: DatabaseCheck): CheckRow[] {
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
  const problem = (match: (p: DatabaseProblem) => boolean) => check.problems.find(match)
  const verdictOf = (found: DatabaseProblem | undefined) =>
    found
      ? {
          verdict: 'blocked' as const,
          detail: problemHint(found),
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
  if (check.existing) {
    const found = problem((p) => p.code === 'pre_baseline' || p.code === 'newer')
    rows.push({
      key: 'existing',
      label: t('setup.row.existing'),
      ...(found
        ? { value: t(EXISTING_DATA_KEYS[check.existing]), ...verdictOf(found) }
        : existingRow(check)),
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
): { message: string; check: DatabaseCheck | null } {
  if (!(err instanceof ApiError)) return { message: fallback, check: null }
  const parsed = DatabaseSetupError.safeParse(err.payload)
  return { message: err.message, check: parsed.success ? (parsed.data.check ?? null) : null }
}
