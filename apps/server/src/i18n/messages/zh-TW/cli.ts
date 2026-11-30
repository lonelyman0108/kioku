import type { zhCNCliMessages } from '../zh-CN/cli'

export const zhTWCliMessages = {
  'cli.statusTitle': 'Kioku 服務狀態',
  'cli.unknownCommand': '未知命令：{command}',
} as const satisfies Record<keyof typeof zhCNCliMessages, string>
