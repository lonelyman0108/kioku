import { zhCNSettingsAccountMessages } from './settings/account'
import { zhCNSettingsKeysMessages } from './settings/keys'
import { zhCNSettingsModelsMessages } from './settings/models'
import { zhCNSettingsPageMessages } from './settings/page'
import { zhCNSettingsTransferMessages } from './settings/transfer'
import { zhCNSettingsUsageMessages } from './settings/usage'

export const zhCNSettingsMessages = {
  'settings.pageTitle': '设置',
  ...zhCNSettingsPageMessages,
  ...zhCNSettingsKeysMessages,
  ...zhCNSettingsModelsMessages,
  ...zhCNSettingsUsageMessages,
  ...zhCNSettingsAccountMessages,
  ...zhCNSettingsTransferMessages,
} as const
