import { zhCNAgentDreamMessages } from './agent/dream'
import { zhCNAgentMcpMessages } from './agent/mcp'
import { zhCNAgentPromptMessages } from './agent/prompts'
import { zhCNAgentRecallMessages } from './agent/recall'

export const zhCNAgentMessages = {
  ...zhCNAgentMcpMessages,
  ...zhCNAgentRecallMessages,
  ...zhCNAgentDreamMessages,
  ...zhCNAgentPromptMessages,
} as const
