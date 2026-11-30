import type { zhCNSettingsMessages } from '../zh-CN/settings'

export const enSettingsMessages = {
  'settings.pageTitle': 'Settings',
} as const satisfies Record<keyof typeof zhCNSettingsMessages, string>
