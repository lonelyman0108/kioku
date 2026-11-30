import type { zhCNAgentMessages } from '../zh-CN/agent'

export const zhTWAgentMessages = {
  'agent.bootHeader': 'Kioku 常駐記憶',
  'agent.recallEmpty': '未找到相關記憶',
} as const satisfies Record<keyof typeof zhCNAgentMessages, string>
