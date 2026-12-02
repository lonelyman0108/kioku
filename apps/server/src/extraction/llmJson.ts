import { CREDENTIAL_PLACEHOLDER_PREFIX, normalizeSlugList } from '@kioku/contracts'

import { stripThinkTags } from '../models/client'
import { clipChars, inlineText, oneLine } from '../recall/text'

const CODE_FENCE_OPEN_RE = /^ {0,3}```(?:json)?[ \t]*$/gim
const CRED_PLACEHOLDER_STRIP_RE = /\{\{cred:[^}]*\}\}/gi
const CRED_PREFIX_STRIP_RE = /\{\{cred:/gi
const CONTROL_CHAR_RE = /\p{Cc}+/gu

// 字符串状态机括号配平提取首个完整合法 JSON 对象，跳过字符串内部花括号
export function scanFirstJsonObject(text: string): Record<string, unknown> | null {
  let pos = 0
  let attempts = 0
  while (pos < text.length && attempts < 64) {
    const start = text.indexOf('{', pos)
    if (start === -1) return null
    attempts++

    let depth = 0
    let inString = false
    let escaped = false
    let end = -1

    for (let i = start; i < text.length; i++) {
      const ch = text[i]!
      if (inString) {
        if (escaped) {
          escaped = false
        } else if (ch === '\\') {
          escaped = true
        } else if (ch === '"') {
          inString = false
        }
        continue
      }
      if (ch === '"') {
        inString = true
        continue
      }
      if (ch === '{') {
        depth++
      } else if (ch === '}') {
        depth--
        if (depth === 0) {
          end = i
          break
        }
      }
    }

    if (end === -1) {
      pos = start + 1
      continue
    }

    try {
      const parsed: unknown = JSON.parse(text.slice(start, end + 1))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // 当前平衡括号并非合法 JSON 对象（例如前置说明中的 {{cred:...}}），继续向后定位
    }
    pos = start + 1
  }
  return null
}

// 从模型原始响应提取首个合法 JSON 对象：剥离思考标签，优先解析直接对象与围栏代码块
export function extractLlmJsonObject(raw: string): Record<string, unknown> | null {
  const normalized = stripThinkTags(raw).replace(/\r\n/g, '\n')
  const trimmed = normalized.trim()
  if (trimmed.startsWith('{')) {
    const direct = scanFirstJsonObject(trimmed)
    if (direct) return direct
  }

  const fenceRe = new RegExp(CODE_FENCE_OPEN_RE.source, 'gim')
  let match: RegExpExecArray | null
  while ((match = fenceRe.exec(normalized)) !== null) {
    const fromFence = scanFirstJsonObject(normalized.slice(match.index + match[0].length))
    if (fromFence) return fromFence
  }

  return scanFirstJsonObject(normalized)
}

// 净化模型产出的非正文单行字段：剥离凭据占位符与控制字符，按需剔除尖括号并按码点截断
export function sanitizeLlmPlainText(
  raw: unknown,
  maxChars: number,
  options: { stripAngles?: boolean } = {},
): string | null {
  if (typeof raw !== 'string') return null
  const stripped = raw
    .replace(CRED_PLACEHOLDER_STRIP_RE, '')
    .replace(CRED_PREFIX_STRIP_RE, '')
    .replace(CONTROL_CHAR_RE, ' ')
  const normalized = options.stripAngles ? inlineText(stripped) : oneLine(stripped)
  if (normalized.toLowerCase().includes(CREDENTIAL_PLACEHOLDER_PREFIX)) return null
  return clipChars(normalized, maxChars).trim()
}

export interface SlugSchemaLike {
  safeParse(value: string): { success: true; data: string } | { success: false }
}

// 校验并归一化模型输出的标签/场景数组，按 emptyMode 区分「空数组清空」「仅显式 [] 清空」「拒绝空数组」语义
export function sanitizeValidatedSlugArray(
  raw: unknown,
  schema: SlugSchemaLike,
  options: { max: number; emptyMode: 'null' | 'allow_empty_only' | 'allow_all_invalid' },
): string[] | null {
  if (!Array.isArray(raw)) return null
  if (raw.length === 0) {
    return options.emptyMode === 'null' ? null : []
  }
  const valid: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const parsed = schema.safeParse(item)
    if (parsed.success) valid.push(parsed.data)
  }
  if (!valid.length) {
    return options.emptyMode === 'allow_all_invalid' ? [] : null
  }
  return normalizeSlugList(valid).slice(0, options.max)
}
