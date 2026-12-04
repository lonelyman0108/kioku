import { zhCNSettingsAccountMessages } from './settings/account'
import { zhCNSettingsAuditMessages } from './settings/audit'
import { zhCNSettingsKeysMessages } from './settings/keys'
import { zhCNSettingsModelsMessages } from './settings/models'
import { zhCNSettingsPageMessages } from './settings/page'
import { zhCNSettingsTransferMessages } from './settings/transfer'
import { zhCNSettingsUsageMessages } from './settings/usage'

export const zhCNSettingsMessages = {
  ...zhCNSettingsPageMessages,
  ...zhCNSettingsKeysMessages,
  ...zhCNSettingsModelsMessages,
  ...zhCNSettingsUsageMessages,
  ...zhCNSettingsAccountMessages,
  ...zhCNSettingsAuditMessages,
  ...zhCNSettingsTransferMessages,
} as const
