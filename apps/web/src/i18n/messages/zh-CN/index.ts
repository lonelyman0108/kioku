import { zhCNCommonMessages } from './common'
import { zhCNCredentialsMessages } from './credentials'
import { zhCNMemoriesMessages } from './memories'
import { zhCNOrganizeMessages } from './organize'
import { zhCNSettingsMessages } from './settings'

export const zhCNMessages = {
  ...zhCNCommonMessages,
  ...zhCNMemoriesMessages,
  ...zhCNOrganizeMessages,
  ...zhCNCredentialsMessages,
  ...zhCNSettingsMessages,
} as const

export type WebMessageKey = keyof typeof zhCNMessages
