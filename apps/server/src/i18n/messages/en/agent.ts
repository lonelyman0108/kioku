import type { zhCNAgentMessages } from '../zh-CN/agent'
import { enAgentDreamMessages } from './agent/dream'
import { enAgentMcpMessages } from './agent/mcp'
import { enAgentPromptMessages } from './agent/prompts'
import { enAgentRecallMessages } from './agent/recall'

export const enAgentMessages = {
  'agent.bootHeader': 'Kioku pinned memories',
  'agent.recallEmpty': 'No relevant memories found',
  ...enAgentMcpMessages,
  ...enAgentRecallMessages,
  ...enAgentDreamMessages,
  ...enAgentPromptMessages,
} as const satisfies Record<keyof typeof zhCNAgentMessages, string>
