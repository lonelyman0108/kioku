const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
])

interface ElementLike {
  tagName?: unknown
  type?: unknown
  isContentEditable?: unknown
  closest?: (selector: string) => unknown
}

// 区分真正占用字符/方向键输入的控件与复选框、单选框、按钮等非文本控件
export function isTextInputTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as ElementLike
  if (el.isContentEditable === true) return true
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : ''
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag === 'INPUT') {
    const type = typeof el.type === 'string' && el.type ? el.type.toLowerCase() : 'text'
    return !NON_TEXT_INPUT_TYPES.has(type)
  }
  return typeof el.closest === 'function' && Boolean(el.closest('[contenteditable="true"]'))
}

// 中文/日文等输入法组词期间忽略全局快捷键与回车提交
export function isImeComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229
}
