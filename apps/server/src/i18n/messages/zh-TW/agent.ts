import type { zhCNAgentMessages } from '../zh-CN/agent'
import { zhTWAgentDreamMessages } from './agent/dream'
import { zhTWAgentMcpMessages } from './agent/mcp'
import { zhTWAgentPromptMessages } from './agent/prompts'
import { zhTWAgentRecallMessages } from './agent/recall'

export const zhTWAgentMessages = {
  ...zhTWAgentMcpMessages,
  ...zhTWAgentRecallMessages,
  ...zhTWAgentDreamMessages,
  ...zhTWAgentPromptMessages,
} as const satisfies Record<keyof typeof zhCNAgentMessages, string>
