const FENCE_LINE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/

export interface MarkdownFenceTracker {
  // 消费单行（不含换行符），推进围栏状态并返回该行是否处于围栏代码块内（含起止围栏行本身）
  step(line: string): boolean
  reset(): void
}

export function createMarkdownFenceTracker(): MarkdownFenceTracker {
  let fence: string | null = null
  return {
    step(line: string): boolean {
      const [, marker, info = ''] = FENCE_LINE_RE.exec(line) ?? []
      if (fence !== null) {
        const closes =
          marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length
        if (closes && /^[ \t]*$/.test(info)) fence = null
        return true
      }
      if (marker && !(marker[0] === '`' && info.includes('`'))) {
        fence = marker
        return true
      }
      return false
    },
    reset(): void {
      fence = null
    },
  }
}

// 按 CommonMark 等长反引号规则遍历单行中位于行内代码之外的片段，附带行内起始偏移
function forEachPlainSegmentInLine(
  line: string,
  lineOffset: number,
  visitor: (segment: string, offset: number) => void,
): void {
  if (!line.includes('`')) {
    if (line.length) visitor(line, lineOffset)
    return
  }
  let plainStart = 0
  let i = 0
  const n = line.length

  while (i < n) {
    if (line[i] !== '`') {
      i++
      continue
    }
    const tickStart = i
    while (i < n && line[i] === '`') i++
    const tickLen = i - tickStart

    let closeStart = -1
    let j = i
    while (j < n) {
      if (line[j] !== '`') {
        j++
        continue
      }
      const runStart = j
      while (j < n && line[j] === '`') j++
      if (j - runStart === tickLen) {
        closeStart = runStart
        break
      }
    }

    if (closeStart !== -1) {
      const closeEnd = closeStart + tickLen
      if (tickStart > plainStart) {
        visitor(line.slice(plainStart, tickStart), lineOffset + plainStart)
      }
      i = closeEnd
      plainStart = closeEnd
    }
  }

  if (plainStart < n) {
    visitor(line.slice(plainStart), lineOffset + plainStart)
  }
}

// 遍历 Markdown 正文中位于围栏代码块与行内代码之外的普通片段，保留原文精确偏移量
export function forEachPlainMarkdownSegment(
  content: string,
  visitor: (segment: string, offset: number) => void,
): void {
  if (!content) return
  const fence = createMarkdownFenceTracker()
  let pos = 0
  const n = content.length

  while (pos < n) {
    const nl = content.indexOf('\n', pos)
    const rawLineEnd = nl === -1 ? n : nl
    const lineEnd =
      rawLineEnd > pos && content[rawLineEnd - 1] === '\r' ? rawLineEnd - 1 : rawLineEnd
    const line = content.slice(pos, lineEnd)

    if (!fence.step(line)) {
      forEachPlainSegmentInLine(line, pos, visitor)
    }

    pos = nl === -1 ? n : nl + 1
  }
}

// 仅转换 Markdown 正文中位于围栏代码块与行内代码之外的片段，未变更时原样返回
export function mapMarkdownOutsideCode(
  content: string,
  transform: (segment: string) => string,
): string {
  if (!content) return content
  const chunks: string[] = []
  let cursor = 0
  let changed = false

  forEachPlainMarkdownSegment(content, (segment, offset) => {
    const replaced = transform(segment)
    if (replaced !== segment) {
      changed = true
      chunks.push(content.slice(cursor, offset), replaced)
      cursor = offset + segment.length
    }
  })

  if (!changed) return content
  chunks.push(content.slice(cursor))
  return chunks.join('')
}
