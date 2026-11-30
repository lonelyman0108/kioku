import type { zhCNCredentialsMessages } from '../zh-CN/credentials'

export const enCredentialsMessages = {
  'credentials.pageTitle': 'Credentials',
} as const satisfies Record<keyof typeof zhCNCredentialsMessages, string>
