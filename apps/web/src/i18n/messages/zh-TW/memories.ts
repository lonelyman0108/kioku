import type { zhCNMemoriesMessages } from '../zh-CN/memories'

export const zhTWMemoriesMessages = {
  'memories.pageTitle': '記憶',
} as const satisfies Record<keyof typeof zhCNMemoriesMessages, string>
