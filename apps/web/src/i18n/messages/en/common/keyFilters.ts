import type { zhCNCommonKeyFiltersMessages } from '../../zh-CN/common/keyFilters'

export const enCommonKeyFiltersMessages = {
  'keyFilters.pill.runtime': 'Client: {value}',
  'keyFilters.pill.env': 'Env: {value}',
  'keyFilters.pill.realm': 'Realm: {value}',
  'keyFilters.pill.permission': 'Permission: {value}',
  'keyFilters.realm.unrestricted': 'All realms',
  'keyFilters.realm.unrestrictedCount': 'All realms ({count})',
  'keyFilters.realm.generic': 'Shared only',
  'keyFilters.realm.genericCount': 'Shared only ({count})',
  'keyFilters.permission.credentials': 'Can resolve credentials',
  'keyFilters.permission.credentialsCount': 'Can resolve credentials ({count})',
  'keyFilters.permission.readonly': 'Read-only',
  'keyFilters.permission.readonlyCount': 'Read-only ({count})',
  'keyFilters.allRuntimes': 'All clients',
  'keyFilters.allRuntimesCount': 'All clients ({count})',
  'keyFilters.allEnvs': 'All environments',
  'keyFilters.allRealms': 'Any realm',
  'keyFilters.allPermissions': 'All permissions',
  'keyFilters.itemCount': '{label} ({count})',
} as const satisfies Record<keyof typeof zhCNCommonKeyFiltersMessages, string>
