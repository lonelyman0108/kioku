import type { zhCNSettingsMessages } from '../zh-CN/settings'
import { enSettingsAccountMessages } from './settings/account'
import { enSettingsAuditMessages } from './settings/audit'
import { enSettingsKeysMessages } from './settings/keys'
import { enSettingsModelsMessages } from './settings/models'
import { enSettingsPageMessages } from './settings/page'
import { enSettingsTransferMessages } from './settings/transfer'
import { enSettingsUsageMessages } from './settings/usage'

export const enSettingsMessages = {
  ...enSettingsPageMessages,
  ...enSettingsKeysMessages,
  ...enSettingsModelsMessages,
  ...enSettingsUsageMessages,
  ...enSettingsAccountMessages,
  ...enSettingsAuditMessages,
  ...enSettingsTransferMessages,
} as const satisfies Record<keyof typeof zhCNSettingsMessages, string>
