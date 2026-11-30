import type { zhCNCliMessages } from '../zh-CN/cli'

export const enCliMessages = {
  'cli.statusTitle': 'Kioku service status',
  'cli.unknownCommand': 'Unknown command: {command}',
} as const satisfies Record<keyof typeof zhCNCliMessages, string>
