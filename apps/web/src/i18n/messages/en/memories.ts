import type { zhCNMemoriesMessages } from '../zh-CN/memories'

export const enMemoriesMessages = {
  'memories.pageTitle': 'Memories',
} as const satisfies Record<keyof typeof zhCNMemoriesMessages, string>
