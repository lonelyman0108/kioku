import type { zhCNSettingsMessages } from '../zh-CN/settings'
import { zhTWSettingsAccountMessages } from './settings/account'
import { zhTWSettingsKeysMessages } from './settings/keys'
import { zhTWSettingsModelsMessages } from './settings/models'
import { zhTWSettingsPageMessages } from './settings/page'
import { zhTWSettingsTransferMessages } from './settings/transfer'
import { zhTWSettingsUsageMessages } from './settings/usage'

export const zhTWSettingsMessages = {
  'settings.pageTitle': '設定',
  ...zhTWSettingsPageMessages,
  ...zhTWSettingsKeysMessages,
  ...zhTWSettingsModelsMessages,
  ...zhTWSettingsUsageMessages,
  ...zhTWSettingsAccountMessages,
  ...zhTWSettingsTransferMessages,
} as const satisfies Record<keyof typeof zhCNSettingsMessages, string>
