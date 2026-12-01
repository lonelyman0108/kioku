import type { WebMessageKey } from '../zh-CN'
import { zhTWCommonMessages } from './common'
import { zhTWCredentialsMessages } from './credentials'
import { zhTWMemoriesMessages } from './memories'
import { zhTWOrganizeMessages } from './organize'
import { zhTWSettingsMessages } from './settings'

export const zhTWMessages = {
  ...zhTWCommonMessages,
  ...zhTWMemoriesMessages,
  ...zhTWOrganizeMessages,
  ...zhTWCredentialsMessages,
  ...zhTWSettingsMessages,
} as const satisfies Record<WebMessageKey, string>
