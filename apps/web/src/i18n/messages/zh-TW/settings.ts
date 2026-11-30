import type { zhCNSettingsMessages } from '../zh-CN/settings'

export const zhTWSettingsMessages = {
  'settings.pageTitle': '設定',
} as const satisfies Record<keyof typeof zhCNSettingsMessages, string>
