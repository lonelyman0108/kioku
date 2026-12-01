import type { zhCNOrganizeMessages } from '../zh-CN/organize'
import { zhTWOrganizeCardMessages } from './organize/card'
import { zhTWOrganizeHygieneMessages } from './organize/hygiene'
import { zhTWOrganizeInboxMessages } from './organize/inbox'
import { zhTWOrganizeTasksMessages } from './organize/tasks'

export const zhTWOrganizeMessages = {
  'organize.pageTitle': '整理',
  ...zhTWOrganizeInboxMessages,
  ...zhTWOrganizeCardMessages,
  ...zhTWOrganizeHygieneMessages,
  ...zhTWOrganizeTasksMessages,
} as const satisfies Record<keyof typeof zhCNOrganizeMessages, string>
