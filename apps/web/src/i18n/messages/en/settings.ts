import type { zhCNSettingsMessages } from '../zh-CN/settings'
import { enSettingsAccountMessages } from './settings/account'
import { enSettingsKeysMessages } from './settings/keys'
import { enSettingsModelsMessages } from './settings/models'
import { enSettingsPageMessages } from './settings/page'
import { enSettingsTransferMessages } from './settings/transfer'
import { enSettingsUsageMessages } from './settings/usage'

export const enSettingsMessages = {
  'settings.pageTitle': 'Settings',
  ...enSettingsPageMessages,
  ...enSettingsKeysMessages,
  ...enSettingsModelsMessages,
  ...enSettingsUsageMessages,
  ...enSettingsAccountMessages,
  ...enSettingsTransferMessages,
} as const satisfies Record<keyof typeof zhCNSettingsMessages, string>
