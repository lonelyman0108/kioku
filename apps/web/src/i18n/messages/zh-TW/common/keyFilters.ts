import type { zhCNCommonKeyFiltersMessages } from '../../zh-CN/common/keyFilters'

export const zhTWCommonKeyFiltersMessages = {
  'keyFilters.pill.runtime': '用戶端：{value}',
  'keyFilters.pill.env': '環境：{value}',
  'keyFilters.pill.realm': '場域：{value}',
  'keyFilters.pill.permission': '權限：{value}',
  'keyFilters.realm.unrestricted': '不限場域',
  'keyFilters.realm.unrestrictedCount': '不限場域（{count}）',
  'keyFilters.realm.generic': '僅通用記憶',
  'keyFilters.realm.genericCount': '僅通用記憶（{count}）',
  'keyFilters.permission.credentials': '允許憑證注入',
  'keyFilters.permission.credentialsCount': '允許憑證注入（{count}）',
  'keyFilters.permission.readonly': '唯讀',
  'keyFilters.permission.readonlyCount': '唯讀（{count}）',
  'keyFilters.allRuntimes': '全部用戶端',
  'keyFilters.allRuntimesCount': '全部用戶端（{count}）',
  'keyFilters.allEnvs': '全部環境',
  'keyFilters.allRealms': '全部場域',
  'keyFilters.allPermissions': '全部權限',
  'keyFilters.itemCount': '{label}（{count}）',
} as const satisfies Record<keyof typeof zhCNCommonKeyFiltersMessages, string>
