import type { zhCNOrganizeMessages } from '../zh-CN/organize'
import { enOrganizeCardMessages } from './organize/card'
import { enOrganizeHygieneMessages } from './organize/hygiene'
import { enOrganizeInboxMessages } from './organize/inbox'
import { enOrganizeTasksMessages } from './organize/tasks'

export const enOrganizeMessages = {
  'organize.pageTitle': 'Organize',
  ...enOrganizeInboxMessages,
  ...enOrganizeCardMessages,
  ...enOrganizeHygieneMessages,
  ...enOrganizeTasksMessages,
} as const satisfies Record<keyof typeof zhCNOrganizeMessages, string>
