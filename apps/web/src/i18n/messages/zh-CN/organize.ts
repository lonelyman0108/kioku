import { zhCNOrganizeCardMessages } from './organize/card'
import { zhCNOrganizeHygieneMessages } from './organize/hygiene'
import { zhCNOrganizeInboxMessages } from './organize/inbox'
import { zhCNOrganizeTasksMessages } from './organize/tasks'

export const zhCNOrganizeMessages = {
  'organize.pageTitle': '整理',
  ...zhCNOrganizeInboxMessages,
  ...zhCNOrganizeCardMessages,
  ...zhCNOrganizeHygieneMessages,
  ...zhCNOrganizeTasksMessages,
} as const
