import type { zhCNSettingsMessages } from '../zh-CN/settings'
import { zhTWSettingsAccountMessages } from './settings/account'
import { zhTWSettingsAuditMessages } from './settings/audit'
import { zhTWSettingsKeysMessages } from './settings/keys'
import { zhTWSettingsModelsMessages } from './settings/models'
import { zhTWSettingsPageMessages } from './settings/page'
import { zhTWSettingsTransferMessages } from './settings/transfer'
import { zhTWSettingsUsageMessages } from './settings/usage'

export const zhTWSettingsMessages = {
  ...zhTWSettingsPageMessages,
  ...zhTWSettingsKeysMessages,
  ...zhTWSettingsModelsMessages,
  ...zhTWSettingsUsageMessages,
  ...zhTWSettingsAccountMessages,
  ...zhTWSettingsAuditMessages,
  ...zhTWSettingsTransferMessages,
} as const satisfies Record<keyof typeof zhCNSettingsMessages, string>
