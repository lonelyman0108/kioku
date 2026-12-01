import { zhCNAgentDreamMessages } from './agent/dream'
import { zhCNAgentMcpMessages } from './agent/mcp'
import { zhCNAgentPromptMessages } from './agent/prompts'
import { zhCNAgentRecallMessages } from './agent/recall'

export const zhCNAgentMessages = {
  'agent.bootHeader': 'Kioku 常驻记忆',
  'agent.recallEmpty': '未找到相关记忆',
  ...zhCNAgentMcpMessages,
  ...zhCNAgentRecallMessages,
  ...zhCNAgentDreamMessages,
  ...zhCNAgentPromptMessages,
} as const
