import type { zhCNAgentMessages } from '../zh-CN/agent'
import { zhTWAgentDreamMessages } from './agent/dream'
import { zhTWAgentMcpMessages } from './agent/mcp'
import { zhTWAgentPromptMessages } from './agent/prompts'
import { zhTWAgentRecallMessages } from './agent/recall'

export const zhTWAgentMessages = {
  'agent.bootHeader': 'Kioku 常駐記憶',
  'agent.recallEmpty': '未找到相關記憶',
  ...zhTWAgentMcpMessages,
  ...zhTWAgentRecallMessages,
  ...zhTWAgentDreamMessages,
  ...zhTWAgentPromptMessages,
} as const satisfies Record<keyof typeof zhCNAgentMessages, string>
