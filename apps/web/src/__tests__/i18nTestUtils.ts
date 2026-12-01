import type { Locale } from '@kioku/contracts'

import { WEB_MESSAGES, type WebMessageKey } from '../i18n'

const PREFIX_ARROW_RE =
  /const\s+(\w+)\s*=\s*\([^)]*\)\s*(?::\s*string\s*)?=>\s*\n?\s*t\(`([^`$]+)\$\{/g
const PREFIX_FN_RE = /function\s+(\w+)\([^)]*\)[^{]*\{\s*return\s+t\(`([^`$]+)\$\{/g

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// 将 SFC 源码中的 t('...') 与局部前缀包装调用展开为指定语言的实际文案，
// 使既有静态约束单测在多语言化后仍同时校验组件绑定与目标语言文案。
export function resolveRawI18n(source: string, locale: Locale = 'zh-CN'): string {
  const dict = WEB_MESSAGES[locale] as Record<string, string>
  const lookup = (key: string): string | null => (Object.hasOwn(dict, key) ? dict[key]! : null)

  const aliases: Array<[string, string]> = [['t', '']]
  for (const re of [PREFIX_ARROW_RE, PREFIX_FN_RE]) {
    re.lastIndex = 0
    for (const match of source.matchAll(re)) {
      if (match[1] && match[2]) aliases.push([match[1], match[2]])
    }
  }

  let out = source
  // 先展开带冒号绑定的单属性（如 :label="t('...')" / :aria-label="tk('...')"）
  for (const [fn, prefix] of aliases) {
    const attrRe = new RegExp(
      `:([a-z][a-z0-9-]*)="${escapeRegex(fn)}\\('([^']+)'(?:,\\s*\\{[^}]*\\})?\\)"`,
      'g',
    )
    out = out.replace(attrRe, (full, attr: string, key: string) => {
      const value = lookup(`${prefix}${key}`)
      return value === null ? full : `${attr}="${value}"`
    })
  }
  // 再展开模板插值与脚本调用中的 t('...') / alias('...')
  for (const [fn, prefix] of aliases) {
    const callRe = new RegExp(
      `(?<![\\w.])\\b${escapeRegex(fn)}\\('([^']+)'(?:,\\s*\\{[^}]*\\})?\\)`,
      'g',
    )
    out = out.replace(callRe, (full, key: string) => {
      const value = lookup(`${prefix}${key}`)
      return value === null ? full : `'${value}'`
    })
  }
  // 展开纯字符串键映射（如 labelKey: 'common.xxx' / key: 'memories.xxx'）
  out = out.replace(/'([a-z][a-zA-Z0-9]*(?:\.[a-zA-Z0-9_]+)+)'/g, (full, key: string) => {
    const value = lookup(key)
    return value === null ? full : `'${value}'`
  })
  // 还原简单模板插值 {{ '文案' }} 为内联文本
  out = out.replace(/\{\{\s*'([^']*)'\s*\}\}/g, '$1')
  return out
}

export function getWebMessage(key: WebMessageKey, locale: Locale = 'zh-CN'): string {
  return WEB_MESSAGES[locale][key]
}
