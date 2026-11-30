import type { zhCNAgentMessages } from '../zh-CN/agent'

export const enAgentMessages = {
  'agent.bootHeader': 'Kioku pinned memories',
  'agent.recallEmpty': 'No relevant memories found',
} as const satisfies Record<keyof typeof zhCNAgentMessages, string>
