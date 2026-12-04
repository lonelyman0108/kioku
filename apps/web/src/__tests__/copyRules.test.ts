import { describe, expect, it } from 'vitest'
import { parse } from 'vue/compiler-sfc'

// 核心文案底线检查：拦截内部实现黑话、人称口语与未翻译中文，避免把工程术语直接暴露给界面
const ENGLISH_TERMS = /(?<![\w/`.])(disclosure|priority|secret|boot|domains?)(?![\w/:`])/i
const URI = /(?<![\w/`.])URI(?![\w`])/
const ACCESS_KEY = /(?<![\w/`.])Keys?(?![\w`])/i

// 上游模型接口的 API Key 字段仅在模型库设置组件与模型配置/本地化契约中允许出现
const UPSTREAM_KEYS: [file: string, names: RegExp][] = [
  ['/components/ModelLibrarySettings.vue', /API Key/g],
  ['/packages/contracts/src/settings.ts', /API Key/g],
  ['/packages/contracts/src/i18n.ts', /API Key/g],
]

const BANNED_ZH_CN: [RegExp, string][] = [
  [/读得到|读不到|看得到|看不到/, '不讲权限逻辑：写「可见」「有权读取」「无权读取」，或省略'],
  [/你/, '不用第二人称：写「当前账号」或省略'],
  [/我已/, '不使用第一人称「我」'],
  [/像有|像凭据/, '写「疑似」'],
  [
    /[一这那每几]把|共 ?\S* ?把|^\s*把\s*(有效|可用|未吊销)\S*\s*(Key|访问密钥)|\d\s*把/,
    '访问密钥的量词用「个」',
  ],
  [/删不掉|用不了|没做成|占着|放不下|读不出|存不成|列不出|解不开|去看看/, '口语，换成产品用语'],
  [/策展|词条/, '界面可见文案写「记忆」'],
  [/节点|分区|回溯/, '不再使用历史架构术语'],
  [/坐标/, '写「短 ID」'],
  [/宿主/, '写「客户端」'],
  [/槽位|目录槽/, '改用「功能选用」「项」「目录常驻区」'],
  [/快照|当时内容/, '历史正文写「正文」「历史正文」'],
  [/安全重放/, '写「可兼容应用」「兼容应用」'],
  [/reasoning_effort/i, '界面不直译底层协议字段 reasoning_effort'],
  [/日汇总表|明细表/, '不暴露数据库表名，写「按日汇总」「调用明细」'],
  [/透镜/, '不再使用旧术语「透镜」，写「访问密钥」或「场域边界」'],
  [/记忆圈/, '不再使用旧术语「记忆圈」'],
  [/地层/, '界面文案不使用内部视觉代号「地层」'],
  [/切面/, '界面文案不使用旧术语「切面」'],
  [/复合(?:托管)?凭据/, '托管凭据已统一为键值对模型，写「托管凭据」'],
  [/\bpasskeys?\b/i, '界面文案不提及已移除的 Passkey'],
  [/……/, '省略号统一使用单个「…」，不使用六点「……」'],
  [URI, '界面正文不使用 URI'],
  [ENGLISH_TERMS, '使用中文产品术语'],
  [ACCESS_KEY, '写「访问密钥」；上游 API Key 仅在模型库配置中允许'],
  [/(?<![\w/`.])Dream(?![\w`])/i, '写「整理」'],
]

const BANNED_ZH_TW: [RegExp, string][] = [
  [
    /讀得到|讀不到|看得到|看不到|读得到|读不到|看得到|看不到/,
    '不講權限邏輯：寫「可見」「有權讀取」「無權讀取」，或省略',
  ],
  [/你/, '不用第二人稱：寫「目前帳號」或省略'],
  [/我已/, '不使用第一人稱「我」'],
  [/像有|像憑證|像凭据/, '寫「疑似」'],
  [
    /[一這那每幾这几]把|共 ?\S* ?把|^\s*把\s*(有效|可用|未撤銷|未吊销)\S*\s*(Key|存取金鑰|访问密钥)|\d\s*把/,
    '存取金鑰的量詞用「個」',
  ],
  [
    /刪不掉|用不了|沒做成|佔著|放不下|讀不出|存不成|列不出|解不開|去看看|删不掉|没做成|占着|读不出|解不开/,
    '口語，換成產品用語',
  ],
  [/詞條|词条|策展/, '介面可見文案寫「記憶」'],
  [/節點|节点|分區|分区|回溯/, '不再使用歷史架構術語'],
  [/座標|坐标/, '寫「短 ID」'],
  [/宿主/, '寫「用戶端」'],
  [/槽位|目錄槽|目录槽/, '改用「功能選用」「項」「目錄常駐區」'],
  [/快照|當時內容|当时内容/, '歷史正文寫「正文」「歷史正文」'],
  [/安全重放/, '寫「可相容套用」「相容套用」'],
  [/reasoning_effort/i, '介面不直譯底層協定欄位 reasoning_effort'],
  [/日彙總表|日汇总表|明細表|明细表/, '不暴露資料庫表名，寫「按日彙總」「呼叫明細」'],
  [/透鏡|透镜/, '不再使用舊術語「透鏡」'],
  [/記憶圈|记忆圈/, '不再使用舊術語「記憶圈」'],
  [/地層|地层/, '介面文案不使用內部視覺代號「地層」'],
  [/切面/, '介面文案不使用舊術語「切面」'],
  [/複合(?:託管)?憑證|复合(?:托管)?凭据/, '託管憑證已統一為鍵值對模型，寫「託管憑證」'],
  [/\bpasskeys?\b/i, '介面文案不提及已移除的 Passkey'],
  [/……/, '省略號統一使用單個「…」，不使用六點「……」'],
  [URI, '介面正文不使用 URI'],
  [ENGLISH_TERMS, '使用中文產品術語'],
  [ACCESS_KEY, '寫「存取金鑰」；上游 API Key 僅在模型庫設定中允許'],
  [/(?<![\w/`.])Dream(?![\w`])/i, '寫「整理」'],
]

const BANNED_EN: [RegExp, string][] = [
  [/……/, 'Use single ellipsis "…" instead of six-dot "……"'],
  [URI, 'Use URL instead of URI in UI copy'],
  [/(?<![\w/`.])Dream(?![\w`])/i, 'Use Organize instead of internal term Dream in UI copy'],
  [/\bboot mode\b/i, 'Use "startup loading" instead of internal term "boot mode"'],
  [/\bsession boot\b/i, 'Use "session start" instead of "session boot"'],
  [/\bboot index\b/i, 'Use "startup index" instead of "boot index"'],
  [/\bterminal lens\b/i, 'Retired term "terminal lens"; use "access key" or "scope"'],
  [/(?<![\w/`.])lens(?:es)?(?![\w`])/i, 'Retired term "lens"; use "access key" or "scope"'],
  [/\bmemory circles?\b/i, 'Retired term "memory circle"'],
  [/\bstrata\b/i, 'Internal style codename "strata" must not appear in UI copy'],
  [/\bpasskeys?\b/i, 'Retired feature "passkey" must not appear in UI copy'],
  [/\bsafe replay\b/i, 'Use "compatible apply" instead of internal term "safe replay"'],
  [/\breasoning_effort\b/i, 'Use "reasoning effort" instead of protocol field "reasoning_effort"'],
  [/\bmodel entries\b/i, 'Use "models" instead of "model entries"'],
  [
    /\bcomposite(?: managed)? credentials?\b/i,
    'Use "managed credentials" instead of retired "composite credentials"',
  ],
]

const VISIBLE_ATTRS = new Set([
  'label',
  'title',
  'placeholder',
  'description',
  'help',
  'text',
  'alt',
  'header',
  'aria-label',
  'action',
  'action-label',
  'save-label',
  'discard-label',
  'empty-text',
  'subtitle',
  'consequences',
])

const SCRIPT_UI_PROPERTY =
  /(?:^|[{,\s])(?:label|title|description|placeholder|help|text|subtitle|emptyText|actionLabel|saveLabel|discardLabel|hint|message)\s*:\s*(?:'([^'\\]*(?:\\.[^'\\]*)*)'|"([^"\\]*(?:\\.[^"\\]*)*)"|`([^`\\]*(?:\\.[^`\\]*)*)`)(?!\s*\|)/g

const SCRIPT_STRING_LITERAL =
  /'([^'\\\n]*(?:\\.[^'\\\n]*)*)'|"([^"\\\n]*(?:\\.[^"\\\n]*)*)"|`([^`\\]*(?:\\.[^`\\]*)*)`/g

const NATIVE_LOCALE_NAME_VALUES = new Set(['简体中文', '繁體中文'])

const normalizeAttr = (name: string) => name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)

const webSources = import.meta.glob<string>('../**/*.{vue,ts}', {
  query: '?raw',
  import: 'default',
  eager: true,
})

const contractSources = import.meta.glob<string>('../../../../packages/contracts/src/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
})

function scriptFragments(
  path: string,
  source: string,
  lineOffset = 0,
): { line: number; text: string }[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
  const scanEnglishUi = !path.endsWith('/theme.ts')
  return code.split('\n').flatMap((raw, i) => {
    const stripped = raw.replace(/(^|\s)\/\/.*$/, '').replace(/\$\{[^}]*\}/g, '□')
    const out: { line: number; text: string }[] = []
    const fragments = stripped.match(
      /[^<>"'`={}]*[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef][^<>"'`={}]*/g,
    )
    for (const text of fragments ?? []) {
      out.push({ line: lineOffset + i + 1, text })
    }
    if (scanEnglishUi) {
      SCRIPT_UI_PROPERTY.lastIndex = 0
      for (const m of stripped.matchAll(SCRIPT_UI_PROPERTY)) {
        const val = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, '□')
        if (val && !/[\u4e00-\u9fa5]/.test(val)) {
          out.push({ line: lineOffset + i + 1, text: val })
        }
      }
    }
    return out
  })
}

const OBJECT_KEY_PREFIX = /^\s*(?:['"`][^'"`]+['"`]|[a-zA-Z_$][\w$]*)\s*:/
const PLACEHOLDER_RE = /\$\{[^}]*\}|\{[a-zA-Z0-9_]+\}/g

function dictionaryValueStrings(source: string): { line: number; text: string }[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
  const out: { line: number; text: string }[] = []
  code.split('\n').forEach((raw, i) => {
    const stripped = raw.replace(/(^|\s)\/\/.*$/, '')
    if (/^\s*import\b/.test(stripped)) return
    const keyMatch = OBJECT_KEY_PREFIX.exec(stripped)
    const valuePart = keyMatch ? stripped.slice(keyMatch[0].length) : stripped
    SCRIPT_STRING_LITERAL.lastIndex = 0
    for (const m of valuePart.matchAll(SCRIPT_STRING_LITERAL)) {
      const val = (m[1] ?? m[2] ?? m[3] ?? '').replace(PLACEHOLDER_RE, '□')
      if (val) out.push({ line: i + 1, text: val })
    }
  })
  return out
}

function contractZhTwStrings(source: string): { line: number; text: string }[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
  return code.split('\n').flatMap((raw, i) => {
    const stripped = raw.replace(/(^|\s)\/\/.*$/, '')
    if (/^\s*(?:import\b|pattern\s*:)/.test(stripped)) return []
    const keyMatch = OBJECT_KEY_PREFIX.exec(stripped)
    const valuePart = keyMatch ? stripped.slice(keyMatch[0].length) : stripped
    const out: { line: number; text: string }[] = []
    SCRIPT_STRING_LITERAL.lastIndex = 0
    for (const m of valuePart.matchAll(SCRIPT_STRING_LITERAL)) {
      const val = (m[1] ?? m[2] ?? m[3] ?? '').replace(PLACEHOLDER_RE, '□')
      if (/[\u4e00-\u9fa5]/.test(val)) out.push({ line: i + 1, text: val })
    }
    return out
  })
}

function scriptChineseStrings(source: string): { line: number; text: string }[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
  return code.split('\n').flatMap((raw, i) => {
    const stripped = raw.replace(/(^|\s)\/\/.*$/, '')
    if (/^\s*(?:import\b|pattern\s*:)/.test(stripped)) return []
    const out: { line: number; text: string }[] = []
    SCRIPT_STRING_LITERAL.lastIndex = 0
    for (const m of stripped.matchAll(SCRIPT_STRING_LITERAL)) {
      const val = (m[1] ?? m[2] ?? m[3] ?? '').replace(PLACEHOLDER_RE, '□')
      if (/[\u4e00-\u9fa5]/.test(val)) out.push({ line: i + 1, text: val })
    }
    return out
  })
}

interface TemplateProp {
  type: number
  name: string
  value?: { content: string }
  arg?: { content?: string }
  exp?: { content?: string }
}

interface TemplateNode {
  type: number
  content?: string | { content?: string }
  loc: { start: { line: number } }
  props?: TemplateProp[]
  children?: TemplateNode[]
}

const literals = (expression: string) =>
  [...expression.matchAll(/'([^']*)'|`([^`]*)`/g)].map((m) =>
    (m[1] ?? m[2] ?? '').replace(/\$\{[^}]*\}/g, '□'),
  )

function templateText(source: string): { line: number; text: string }[] {
  const ast = parse(source).descriptor.template?.ast as TemplateNode | undefined
  const out: { line: number; text: string }[] = []
  const add = (node: TemplateNode, text: string) =>
    out.push({ line: node.loc.start.line, text: text.replace(/\s+/g, ' ') })
  const walk = (node: TemplateNode) => {
    if (node.type === 2 && typeof node.content === 'string') add(node, node.content)
    if (node.type === 5 && typeof node.content === 'object') {
      for (const text of literals(node.content.content ?? '')) add(node, text)
    }
    for (const prop of node.props ?? []) {
      if (prop.type === 6 && prop.value && VISIBLE_ATTRS.has(normalizeAttr(prop.name))) {
        add(node, prop.value.content)
      }
      if (
        prop.type === 7 &&
        prop.name === 'bind' &&
        VISIBLE_ATTRS.has(normalizeAttr(prop.arg?.content ?? ''))
      ) {
        for (const text of literals(prop.exp?.content ?? '')) add(node, text)
      }
    }
    node.children?.forEach(walk)
  }
  if (ast) walk(ast)
  return out
}

function visibleText(path: string, source: string) {
  if (!path.endsWith('.vue')) return scriptFragments(path, source)
  const { descriptor } = parse(source)
  const scriptTexts: { line: number; text: string }[] = []
  if (descriptor.script) {
    scriptTexts.push(
      ...scriptFragments(path, descriptor.script.content, descriptor.script.loc.start.line - 1),
    )
  }
  if (descriptor.scriptSetup) {
    scriptTexts.push(
      ...scriptFragments(
        path,
        descriptor.scriptSetup.content,
        descriptor.scriptSetup.loc.start.line - 1,
      ),
    )
  }
  return [...scriptTexts, ...templateText(source)]
}

function findZhCnViolations(path: string, source: string): string[] {
  const upstreamKey = UPSTREAM_KEYS.find(([file]) => path.endsWith(file))?.[1]
  const items = path.includes('/i18n/messages/zh-CN/')
    ? dictionaryValueStrings(source)
    : path.endsWith('/packages/contracts/src/i18n.ts')
      ? scriptChineseStrings(source)
      : visibleText(path, source)
  const found: string[] = []
  for (const { line, text } of items) {
    for (const [pattern, hint] of BANNED_ZH_CN) {
      const checked = pattern === ACCESS_KEY && upstreamKey ? text.replace(upstreamKey, '') : text
      if (pattern.test(checked)) {
        found.push(`${path}:${line} ${hint}：${text.trim().slice(0, 60)}`)
      }
    }
  }
  return found
}

function findZhTwViolations(path: string, source: string): string[] {
  const upstreamKey = UPSTREAM_KEYS.find(([file]) => path.endsWith(file))?.[1]
  const items = path.endsWith('/packages/contracts/src/i18n.ts')
    ? contractZhTwStrings(source)
    : dictionaryValueStrings(source)
  const found: string[] = []
  for (const { line, text } of items) {
    for (const [pattern, hint] of BANNED_ZH_TW) {
      const checked = pattern === ACCESS_KEY && upstreamKey ? text.replace(upstreamKey, '') : text
      if (pattern.test(checked)) {
        found.push(`${path}:${line} ${hint}：${text.trim().slice(0, 60)}`)
      }
    }
  }
  return found
}

function findEnViolations(path: string, source: string, checkUntranslatedCjk = true): string[] {
  const found: string[] = []
  for (const { line, text } of dictionaryValueStrings(source)) {
    if (NATIVE_LOCALE_NAME_VALUES.has(text)) continue
    if (checkUntranslatedCjk && /[\u4e00-\u9fff]/.test(text)) {
      found.push(`${path}:${line} 英文词典残留未翻译中文：${text.trim().slice(0, 60)}`)
    }
    for (const [pattern, hint] of BANNED_EN) {
      if (pattern.test(text)) {
        found.push(`${path}:${line} ${hint}：${text.trim().slice(0, 60)}`)
      }
    }
  }
  return found
}

describe('核心界面文案底线', () => {
  const filterProd = (entries: [string, string][]) =>
    entries.filter(
      ([path]) =>
        !path.includes('.test.') && !path.includes('__tests__') && !path.endsWith('.d.ts'),
    )

  const webFiles = filterProd(Object.entries(webSources))
  const contractFiles = filterProd(Object.entries(contractSources))
  const contractI18nEntry = contractFiles.find(([path]) =>
    path.endsWith('/packages/contracts/src/i18n.ts'),
  )
  const zhCnFiles = [...webFiles, ...contractFiles].filter(
    ([path]) => !path.includes('/i18n/messages/zh-TW/') && !path.includes('/i18n/messages/en/'),
  )
  const zhTwFiles = [
    ...webFiles.filter(([path]) => path.includes('/i18n/messages/zh-TW/')),
    ...(contractI18nEntry ? [contractI18nEntry] : []),
  ]
  const enFiles = webFiles.filter(([path]) => path.includes('/i18n/messages/en/'))

  it('扫描范围覆盖全部前端、多语言词典与契约源文件', () => {
    expect(webFiles.length).toBeGreaterThan(25)
    expect(webFiles.filter(([path]) => path.endsWith('.vue')).length).toBeGreaterThan(15)
    expect(contractFiles.length).toBeGreaterThan(5)
    expect(contractI18nEntry).toBeDefined()
    expect(zhTwFiles.length).toBeGreaterThanOrEqual(6)
    expect(enFiles.length).toBeGreaterThanOrEqual(5)
  })

  it('扫描器能拦截核心内部黑话、人称口语与未翻译中文（含折行冒号字符串）', () => {
    const sample = `
<script setup lang="ts">
const item = { label: 'Dream', title: 'URI', placeholder: 'Secret Key' }
const text = [
  '你可以看看……',
  '删不掉这个词条',
  '安全重放快照',
  '终端透镜与记忆圈地层切面',
  '复合托管凭据和 passkey',
]
</script>
<template><SaveBar save-label="保存槽位" /><ConsequenceModal :consequences="['不要写词条']" /></template>`
    const hits = findZhCnViolations('/sample.vue', sample)
    for (const needle of [
      'Dream',
      'URI',
      'Secret Key',
      '……',
      '词条',
      '安全重放',
      '槽位',
      '透镜',
      '记忆圈',
      '地层',
      '切面',
      '复合托管凭据',
      'passkey',
    ]) {
      expect(
        hits.some((h) => h.includes(needle)),
        `应拦截：${needle}`,
      ).toBe(true)
    }

    const twSample = `export const m = {
  a: '你可以看詞條……',
  b: '安全重放當時內容與日彙總表',
  c: '透鏡、記憶圈、地層、切面、複合憑證與 2 把金鑰',
  d: 'URI',
  e: 'Dream',
  f: 'reasoning_effort',
  g: 'passkey',
}`
    const twHits = findZhTwViolations('/i18n/messages/zh-TW/sample.ts', twSample)
    for (const needle of [
      '詞條',
      '安全重放',
      '當時內容',
      '日彙總表',
      '透鏡',
      '記憶圈',
      '地層',
      '切面',
      '複合憑證',
      '2 把',
      'URI',
      'Dream',
      'reasoning_effort',
      'passkey',
    ]) {
      expect(
        twHits.some((h) => h.includes(needle)),
        `繁中应拦截：${needle}`,
      ).toBe(true)
    }

    const enHits = findEnViolations(
      '/sample-en.ts',
      `export const m = {
  a: 'Run Dream',
  b: 'Open URI',
  c:
    'Wrapped value with colon: 未翻译',
  d: 'Suggested boot mode on session boot with Boot index',
  e: 'Terminal lens in memory circle strata with passkey',
  f: 'Safe replay with reasoning_effort for 2 model entries and composite credentials',
}`,
    )
    for (const needle of [
      'Run Dream',
      'Open URI',
      '未翻译',
      'boot mode',
      'session boot',
      'boot index',
      'terminal lens',
      'memory circle',
      'strata',
      'passkey',
      'safe replay',
      'reasoning_effort',
      'model entries',
      'composite credentials',
    ]) {
      expect(
        enHits.some((h) => h.toLowerCase().includes(needle.toLowerCase())),
        `英文应拦截：${needle}`,
      ).toBe(true)
    }
  })

  it('简体中文界面与契约不包含内部黑话与口语', () => {
    const found: string[] = []
    for (const [path, source] of zhCnFiles) {
      found.push(...findZhCnViolations(path, source))
    }
    expect(found).toEqual([])
  })

  it('繁中词典与契约不包含第二人称、六点省略号与内部黑话', () => {
    const found: string[] = []
    for (const [path, source] of zhTwFiles) {
      found.push(...findZhTwViolations(path, source))
    }
    expect(found).toEqual([])
  })

  it('英文词典与契约无残留中文与内部黑话', () => {
    const found: string[] = []
    for (const [path, source] of enFiles) {
      found.push(...findEnViolations(path, source))
    }
    if (contractI18nEntry) {
      found.push(...findEnViolations(contractI18nEntry[0], contractI18nEntry[1], false))
    }
    expect(found).toEqual([])
  })
})
