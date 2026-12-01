import type { WebMessageKey } from '../zh-CN'
import { enCommonMessages } from './common'
import { enCredentialsMessages } from './credentials'
import { enMemoriesMessages } from './memories'
import { enOrganizeMessages } from './organize'
import { enSettingsMessages } from './settings'

export const enMessages = {
  ...enCommonMessages,
  ...enMemoriesMessages,
  ...enOrganizeMessages,
  ...enCredentialsMessages,
  ...enSettingsMessages,
} as const satisfies Record<WebMessageKey, string>
