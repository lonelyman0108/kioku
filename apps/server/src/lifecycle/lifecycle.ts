import type { HostOutput, LifecycleEventRequest, LifecycleProject } from '@kioku/contracts'

export const PROMPT_SEMANTIC_TIMEOUT_MS = 2_000
export const HOST_CONTEXT_LIMIT: Record<string, number> = {
  claudecode: 9_500,
  codex: 9_500,
  zcode: 9_500,
  agy: 11_000,
  gemini: 11_000,
  opencode: 11_000,
  pi: 11_000,
}
export const CONTEXT_RESERVE = 2_000

export const GUIDANCE = [
  'Kioku 是长期记忆：会话结束上下文消失，Kioku 里的不会。',
  '- 主动查：查历史决定、约定或偏好用 kioku_search / kioku_browse；<recall> 与目录只是线索，引用前先 kioku_get（长文先 view="outline" 再按 section 读）。',
  '- 主动记与边界：跨会话偏好、纠正或踩坑当场 kioku_create / kioku_update；只维护现行状态，单机专属配置写明适用机器和前提，避免泛化为全局规则。',
  '- 主对话纠偏：记忆有误或过宽时，先 kioku_get 再 kioku_update（优先 patch）并填 change_summary；查历史用 kioku_history。',
  '- 凭据：禁明文写秘密；用 kioku_list_credentials 查标识，正文写 {{cred:<标识>}}，经 `kioku run -e VAR=<标识> -- <命令>` 注入。',
].join('\n')

const TRIVIAL_RECALL_MAX_RAW_CHARS = 48
const HAS_MEANINGFUL_CHAR_RE = /[^\s\p{P}\p{S}\p{Cf}\ufe0e\ufe0f]/u
const TRIVIAL_RECALL_OUTER_PUNCT_RE =
  /^[\p{P}\p{S}\p{Cf}\ufe0e\ufe0f\s]+|[\p{P}\p{S}\p{Cf}\ufe0e\ufe0f\s]+$/gu
const TRIVIAL_RECALL_UNIT =
  '(?:thank\\s+you|got\\s+it|go\\s+ahead|carry\\s+on|no\\s+problem|sounds\\s+good|all\\s+good|looks\\s+good|makes\\s+sense|好的|好呀|好吧|好嘞|好哒|好|行吧|行|嗯+|哦+|噢+|啊+|收到|明白了|明白|了解|知道了|可以|没问题|谢谢你|谢谢|多谢|感谢|辛苦了|辛苦|不客气|拜拜|再见|请继续|继续吧|继续|开始吧|开始|来吧|你好|您好|嗨|哈喽|在吗|okay|ok|yes|yep|yeah|yup|no|nope|sure|thanks|thx|ty|continue|proceed|hi|hello|hey|bye|lgtm|cool|nice|great|done)'
const TRIVIAL_RECALL_SEP = '[\\s,.!?;:~\'"`()\\[\\]{}，。！？；：、～…·—\\-_/\\\\]+'
const TRIVIAL_RECALL_TEXT_RE = new RegExp(
  `^${TRIVIAL_RECALL_UNIT}(?:${TRIVIAL_RECALL_SEP}${TRIVIAL_RECALL_UNIT}){0,3}$`,
  'i',
)

// 过滤无检索信号的空白、纯符号或极短纯确认/继续/寒暄句，避免无效嵌入请求与无关召回注入
export function isTrivialRecallPrompt(prompt: string): boolean {
  const trimmed = prompt.trim()
  if (!trimmed || !HAS_MEANINGFUL_CHAR_RE.test(trimmed)) return true
  if (trimmed.length > TRIVIAL_RECALL_MAX_RAW_CHARS) return false
  const cleaned = trimmed.replace(TRIVIAL_RECALL_OUTER_PUNCT_RE, '')
  if (!cleaned) return true
  return TRIVIAL_RECALL_TEXT_RE.test(cleaned)
}

export function projectQuery(project: LifecycleProject | undefined): string {
  const seen = new Set<string>()
  const parts: string[] = []
  for (const value of [project?.dirName, project?.repoName]) {
    const text = value?.trim()
    if (!text || seen.has(text.toLowerCase())) continue
    seen.add(text.toLowerCase())
    parts.push(text)
  }
  return parts.join(' ')
}

export function hostOutput(
  runtimeFamily: string,
  event: LifecycleEventRequest['event'],
  context: string,
): HostOutput {
  if (!context.trim()) return { mode: 'none', value: null }
  const hookEventName = event === 'session.start' ? 'SessionStart' : 'UserPromptSubmit'
  switch (runtimeFamily) {
    case 'claudecode':
      return event === 'session.start'
        ? {
            mode: 'stdout_json',
            value: { hookSpecificOutput: { hookEventName, additionalContext: context } },
          }
        : { mode: 'stdout_text', value: context }
    case 'codex':
    case 'zcode':
      return {
        mode: 'stdout_json',
        value: { hookSpecificOutput: { hookEventName, additionalContext: context } },
      }
    case 'gemini':
      return {
        mode: 'stdout_json',
        value: {
          hookSpecificOutput: {
            hookEventName: event === 'session.start' ? 'SessionStart' : 'BeforeAgent',
            additionalContext: context,
          },
        },
      }
    case 'agy':
      return {
        mode: 'stdout_json',
        value: { injectSteps: [{ systemMessage: { systemMessage: context } }] },
      }
    default:
      return { mode: 'return_value', value: { context } }
  }
}
