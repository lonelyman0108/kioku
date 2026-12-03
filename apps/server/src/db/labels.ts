import {
  DEFAULT_LOCALE,
  type DatabaseFailure,
  type DatabaseProblem,
  type DatabaseProblemCode,
  type DatabaseSource,
  type ExistingData,
  type ExtensionState,
  type Locale,
  type ProvisionProblem,
} from '@kioku/contracts'

import { t, type ServerMessageKey } from '../i18n'

const FAILURE_KEYS: Readonly<Record<DatabaseFailure, ServerMessageKey>> = {
  unreachable: 'db.failure.unreachable',
  host_not_found: 'db.failure.host_not_found',
  timeout: 'db.failure.timeout',
  auth_failed: 'db.failure.auth_failed',
  not_allowed: 'db.failure.not_allowed',
  database_missing: 'db.failure.database_missing',
  permission_denied: 'db.failure.permission_denied',
  ssl_unsupported: 'db.failure.ssl_unsupported',
  ssl_failed: 'db.failure.ssl_failed',
  busy: 'db.failure.busy',
  unknown: 'db.failure.unknown',
}

const SOURCE_KEYS: Readonly<Record<DatabaseSource, ServerMessageKey>> = {
  env: 'db.source.env',
  file: 'db.source.file',
}

const EXTENSION_STATE_KEYS: Readonly<Record<ExtensionState, ServerMessageKey>> = {
  installed: 'db.ext.installed',
  available: 'db.ext.available',
  missing: 'db.ext.missing',
}

const EXISTING_DATA_KEYS: Readonly<Record<ExistingData, ServerMessageKey>> = {
  empty: 'db.existing.empty',
  migrated: 'db.existing.migrated',
  kioku: 'db.existing.kioku',
  pre_baseline: 'db.existing.pre_baseline',
  newer: 'db.existing.newer',
}

const PROVISION_PROBLEM_KEYS: Readonly<Record<ProvisionProblem, ServerMessageKey>> = {
  connection: 'db.provision.connection',
  not_superuser: 'db.provision.not_superuser',
  role_exists: 'db.provision.role_exists',
  database_exists: 'db.provision.database_exists',
  extension_missing: 'db.provision.extension_missing',
  failed: 'db.provision.failed',
}

const DATABASE_PROBLEM_KEYS: Readonly<Record<DatabaseProblemCode, ServerMessageKey>> = {
  connection: 'db.problem.connection',
  invalid_url: 'db.problem.invalid_url',
  extension_not_installed: 'db.problem.extension_not_installed',
  extension_missing: 'db.problem.extension_missing',
  pre_baseline: 'db.problem.pre_baseline',
  newer: 'db.problem.newer',
  insufficient_privilege: 'db.problem.insufficient_privilege',
  insufficient_write_privilege: 'db.problem.insufficient_write_privilege',
  inspect_failed: 'db.problem.inspect_failed',
}

export function isDatabaseFailure(value: string): value is DatabaseFailure {
  return Object.hasOwn(FAILURE_KEYS, value)
}

export function isExtensionState(value: string): value is ExtensionState {
  return Object.hasOwn(EXTENSION_STATE_KEYS, value)
}

export function isExistingData(value: string): value is ExistingData {
  return Object.hasOwn(EXISTING_DATA_KEYS, value)
}

export function databaseFailureLabel(
  failure: DatabaseFailure,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return t(locale, FAILURE_KEYS[failure])
}

export function databaseSourceLabel(
  source: DatabaseSource,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return t(locale, SOURCE_KEYS[source])
}

export function extensionStateLabel(
  state: ExtensionState,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return t(locale, EXTENSION_STATE_KEYS[state])
}

export function existingDataLabel(existing: ExistingData, locale: Locale = DEFAULT_LOCALE): string {
  return t(locale, EXISTING_DATA_KEYS[existing])
}

export function provisionProblemLabel(
  problem: ProvisionProblem,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return t(locale, PROVISION_PROBLEM_KEYS[problem])
}

export function databaseProblemLabel(
  problem: DatabaseProblem,
  failure?: DatabaseFailure | null,
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (problem.code === 'connection' && failure) {
    return databaseFailureLabel(failure, locale)
  }
  const base = t(locale, DATABASE_PROBLEM_KEYS[problem.code])
  return problem.extension
    ? t(locale, 'db.problemWithExtension', { problem: base, extension: problem.extension })
    : base
}
