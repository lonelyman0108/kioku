import { DEFAULT_LOCALE, type Locale } from '@kioku/contracts'

// 交给模型的文字压缩与安全处理：召回块与启动加载共用

// 压成单行：去掉控制字符，连续空白折叠为单个空格
export function oneLine(text: string): string {
  const printable = [...text].filter((ch) => {
    const code = ch.codePointAt(0)!
    return code >= 0x20 ? code !== 0x7f : /\s/.test(ch)
  })
  return printable.join('').replace(/\s+/g, ' ').trim()
}

// 召回与启动块注入客户端上下文，必须剔除尖括号防止伪造闭合标签注入
export function inlineText(text: string): string {
  return oneLine(text.replace(/[<>]/g, ''))
}

// 短 ID 后的可读标题附注（「标题」或 "Title"），标题与短 ID 相同时省去
export function titleSuffix(
  shortId: string,
  title: string,
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (locale === 'en') {
    const label = inlineText(title).replace(/"/g, '')
    return label && label !== shortId ? ` "${label}"` : ''
  }
  const label = inlineText(title).replace(/[「」]/g, '')
  return label && label !== shortId ? `「${label}」` : ''
}

// 按 Unicode 码点截断，避免拆开代理对，发生截断时拼上 suffix
export function clipChars(text: string, max: number, suffix = ''): string {
  const chars = [...text]
  return chars.length > max ? `${chars.slice(0, max).join('')}${suffix}` : text
}

// 按 Unicode 码点保留开头与结尾、省略中段；绝不拆开 UTF-16 代理对（ZWJ 复合表情或组合附加符可能拆分），截断后总码点数不超过 maxChars
export function clipHeadTail(text: string, maxChars: number, headRatio = 0.2): string {
  if (Number.isNaN(maxChars) || maxChars <= 0) return ''
  if (!Number.isFinite(maxChars)) return text
  const limit = Math.floor(maxChars)
  if (limit <= 0) return ''
  const chars = [...text]
  if (chars.length <= limit) return text
  if (limit === 1) return '…'
  const ratio = Number.isFinite(headRatio) ? Math.min(1, Math.max(0, headRatio)) : 0.2
  const available = limit - 1
  let head = Math.round(available * ratio)
  if (ratio > 0 && ratio < 1 && available >= 2) {
    head = Math.min(available - 1, Math.max(1, head))
  }
  const tail = available - head
  const headPart = head > 0 ? chars.slice(0, head).join('') : ''
  const tailPart = tail > 0 ? chars.slice(chars.length - tail).join('') : ''
  return `${headPart}…${tailPart}`
}
