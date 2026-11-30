import { describe, expect, it } from 'vitest'
import { parse } from 'vue/compiler-sfc'

// 界面文字禁用词检查：避免把内部字段名、口语、实现黑话或废弃术语写进界面
const ENGLISH_TERMS = /(?<![\w/`.])(disclosure|priority|secret|boot)(?![\w/:`])/i
const URI = /(?<![\w/`.])URI(?![\w`])/
const ACCESS_KEY = /(?<![\w/`.])Keys?(?![\w`])/i
const ALL_REALMS = /全部场域/

// 上游模型接口的 API Key 字段仅在模型库设置组件与模型配置契约中允许出现
const UPSTREAM_KEYS: [file: string, names: RegExp][] = [
  ['/components/ModelLibrarySettings.vue', /API Key/g],
  ['/packages/contracts/src/settings.ts', /API Key/g],
]

// 密钥筛选下拉中的「全部场域」为全选占位项，与下方「不限场域」并列区分
const FILTER_ALL_REALMS: [file: string, names: RegExp][] = [['/keyFilters.ts', /全部场域/g]]

const BANNED: [RegExp, string][] = [
  [/读得到|读不到|看得到|看不到/, '不讲权限逻辑：写「可见」「有权读取」「无权读取」，或者不写'],
  [/你/, '不用第二人称：写「当前账号」或省略'],
  [/像有|像凭据/, '写「疑似」'],
  [
    /[一这那每几]把|共 ?\S* ?把|^\s*把\s*(有效|可用|未吊销)\S*\s*(Key|访问密钥)|\d\s*把/,
    '访问密钥的量词用「个」',
  ],
  [/从没/, '写「从未」'],
  [/还没/, '写「暂无」或「尚未」'],
  [/删不掉|用不了|没做成|占着|放不下|读不出|存不成|列不出|解不开|去看看/, '口语，换成产品用语'],
  [/策展/, '写「记忆」'],
  [/词条/, '界面可见文案写「记忆」'],
  [/节点/, '不再使用「节点」'],
  [/坐标/, '写「短 ID」'],
  [/宿主/, '写「客户端」'],
  [/主人/, '写「本人」或「所有者」'],
  [/待审/, '写「待确认」'],
  [/待处理/, '统一使用「整理」「整理页」「待确认建议」'],
  [/触发场景/, '正式记忆写「召回时机」，会话摘要写「信号要点」'],
  [/查重\/关联|跨记忆查重与关联/, '写「查重与关联」'],
  [/预清洗|结构体检/, '写「结构检查」或「自动修复」'],
  [/脏标题|待规范存量|历史流水账/, '使用中性产品用语（标题、待规范记忆、旧日志）'],
  [/所有环境|全部通用/, '写「全局通用」'],
  [ALL_REALMS, '权限与范围语义写「不限场域」（筛选下拉全选占位项除外）'],
  [/按说明微调/, '写「按说明修订」'],
  [/反向链接/, '写「反链」'],
  [/撤销删除/, '写「恢复」'],
  [/重新生效/, '写「恢复生效」'],
  [/权限矩阵/, '写「权限范围」'],
  [/启动上下文|启动节点/, '写「启动加载」'],
  [/有效到|有效至/, '写「有效期」或「有效期至」'],
  [/设备码|设备授权|授权码/, '写「浏览器授权」「确认码」'],
  [/分区/, '不再使用「分区」'],
  [URI, '界面正文不使用 URI'],
  [/情节/, '写「会话」或「会话摘要」'],
  [/画像/, '写「本人」'],
  [/手工/, '统一禁用「手工」（与自动/定时对照时写「手动」，无对照时省略）'],
  [/槽位|目录槽/, '改用「功能选用」「项」「使用中」「目录常驻区」'],
  [/快照/, '写「当时内容」「历史正文」，计价说明不写「快照」'],
  [/安全重放/, '写「可兼容应用」「兼容应用」「已自动合并并应用」'],
  [/分片/, '写「自动分批」「后续批次」'],
  [/重封/, '写「将加密导入」'],
  [/底账|定时与运行记录/, '写「运行详情」'],
  [/功能占用|未占用/, '写「关联功能」「未使用」'],
  [/受控读取/, '写「仅在查看或编辑时读取非敏感字段」'],
  [/脱敏/, '写「排障内容预览」「已隐藏密钥与凭据」'],
  [/回溯/, '不再使用「回溯」'],
  [/透传/, '使用自然产品语言，不写「透传」'],
  [/已有密文/, '回填的是解密后的明文值，写「加载已有值」'],
  [/内存\s*Provider/i, '写「记忆插件 · 工具转发」'],
  [/reasoning_effort/i, '界面不直译底层协议字段 reasoning_effort'],
  [/清空筛选|重置筛选|重置全部/, '清除筛选按钮统一写「清除筛选」'],
  [/查看用量与日志|查看调用日志/, '统一用量入口称谓为「查看调用与用量」或「调用与用量」'],
  [/近改/, '写「最近变更」'],
  [/渲染预览|预计总渲染/, '写「排版预览」「预计注入总量」'],
  [
    /回退探测|流式中断|上下文超长|退避重试|参数降级/,
    '使用产品用语（兼容重试、输出中断、内容超出长度限制、自动重试、降级参数重试）',
  ],
  [/日汇总表|明细表/, '不暴露数据库表名，写「按日汇总」「调用明细」'],
  [/本地单价|本地模型|纯本地估算|本地字符参考/, '不把服务端配置或估算误称为「本地」'],
  [/已激活筛选/, '写「当前筛选」'],
  [/橙色标记|实线轨|虚线轨|浅墨输入|深墨输出|砖红微点/, '不用颜色名或线型描述视觉编码'],
  [
    /点击(?:任意行|展开|切换|可切换|可查看|修改|直接调整|定位|复制|筛选|就地补建)|悬停查看/,
    '去掉显而易见的冗余交互提示',
  ],
  [/（(?:点击|由|仅)[^）]*）/, '括号仅放计数、单位或快捷键，不塞机制或交互说明'],
  [/支持\s*\d+\s*秒内撤销/, '不写临时撤销窗口时长'],
  [/可随时(?:从|在)?回收站中?恢复/, '不写回收站可恢复安抚废话'],
  [/所有字段值均加密存储/, '不重复炫耀加密存储机制'],
  [/不会写入(?:服务器|记忆)/, '不写放弃草稿后的冗余免责提示'],
  [/确认后才写入记忆/, '不写机械流程预告'],
  [/预览确认后再写入/, '不写机械流程预告'],
  [/支持\s*Markdown/, '不写「支持 Markdown」自夸'],
  [ENGLISH_TERMS, '使用中文产品术语'],
  [ACCESS_KEY, '写「访问密钥」；上游模型字段名只在 ModelLibrarySettings.vue 中允许'],
  [/(?<![\w/`.])domains?(?![\w`])/i, '不再使用 domain'],
  [/(?<![\w/`.])Dream(?![\w`])/i, '写「整理」'],
  [/(?<![\w/`.])Bots?(?![\w`])/i, '写「机器人」'],
  [/(?<![\w/`.])(?<!API )Token(?![\w`])/, '写「令牌」（外部 Lore 导入的 API Token 除外）'],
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
  'fallback',
])

const normalizeAttr = (name: string) => name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)

// 捕获 <script> 与 .ts 中常见界面属性与 DOM 提示里的纯英文文案（跳过样式表与 TS 联合类型标注）
const SCRIPT_UI_PROPERTY =
  /(?:^|[{,\s])(?:label|title|description|placeholder|help|text|subtitle|emptyText|actionLabel|saveLabel|discardLabel|hint|message)\s*:\s*(?:'([^'\\]*(?:\\.[^'\\]*)*)'|"([^"\\]*(?:\\.[^"\\]*)*)"|`([^`\\]*(?:\\.[^`\\]*)*)`)(?!\s*\|)/g

const SCRIPT_UI_DOM_ASSIGN =
  /(?:\.(?:title|textContent)\s*=|setAttribute\(\s*['"](?:aria-label|title)['"]\s*,)\s*(?:'([^'\\]*(?:\\.[^'\\]*)*)'|"([^"\\]*(?:\\.[^"\\]*)*)"|`([^`\\]*(?:\\.[^`\\]*)*)`)/g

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
    const stripped = raw.replace(/(^|\s)\/\/.*$/, '').replace(/\$\{[^}]*\}/g, '…')
    const out: { line: number; text: string }[] = []
    const fragments = stripped.match(
      /[^<>"'`={}]*[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef][^<>"'`={}]*/g,
    )
    for (const text of fragments ?? []) {
      out.push({ line: lineOffset + i + 1, text })
    }
    if (scanEnglishUi) {
      for (const re of [SCRIPT_UI_PROPERTY, SCRIPT_UI_DOM_ASSIGN]) {
        re.lastIndex = 0
        for (const m of stripped.matchAll(re)) {
          const val = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, '…')
          if (val && !/[\u4e00-\u9fa5]/.test(val)) {
            out.push({ line: lineOffset + i + 1, text: val })
          }
        }
      }
    }
    return out
  })
}

interface TemplateNode {
  type: number
  content?: string | { content?: string }
  loc: { start: { line: number } }
  props?: {
    type: number
    name: string
    value?: { content: string }
    arg?: { content?: string }
    exp?: { content?: string }
  }[]
  children?: TemplateNode[]
}

const literals = (expression: string) =>
  [...expression.matchAll(/'([^']*)'|`([^`]*)`/g)].map((m) =>
    (m[1] ?? m[2] ?? '').replace(/\$\{[^}]*\}/g, '…'),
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

function findViolations(path: string, source: string): string[] {
  const upstreamKey = UPSTREAM_KEYS.find(([file]) => path.endsWith(file))?.[1]
  const filterAllRealms = FILTER_ALL_REALMS.find(([file]) => path.endsWith(file))?.[1]
  const found: string[] = []
  for (const { line, text } of visibleText(path, source)) {
    for (const [pattern, hint] of BANNED) {
      let checked = text
      if (pattern === ACCESS_KEY && upstreamKey) checked = checked.replace(upstreamKey, '')
      if (pattern === ALL_REALMS && filterAllRealms) checked = checked.replace(filterAllRealms, '')
      if (pattern.test(checked)) {
        found.push(`${path}:${line} ${hint}：${text.trim().slice(0, 60)}`)
      }
    }
  }
  return found
}

describe('界面文字', () => {
  const filterProd = (entries: [string, string][]) =>
    entries.filter(
      ([path]) =>
        !path.includes('.test.') && !path.includes('__tests__') && !path.endsWith('.d.ts'),
    )

  const webFiles = filterProd(Object.entries(webSources))
  const contractFiles = filterProd(Object.entries(contractSources))
  const files = [...webFiles, ...contractFiles]

  it('扫到了全部界面文件与契约文案文件', () => {
    expect(webFiles.length).toBeGreaterThan(25)
    expect(webFiles.filter(([path]) => path.endsWith('.vue')).length).toBeGreaterThan(15)
    expect(contractFiles.length).toBeGreaterThan(5)
  })

  it('扫描器覆盖自定义组件文案 prop 与脚本中的纯英文禁用词', () => {
    const vueSample = `
<script setup lang="ts">
const item = { label: 'Dream', title: 'URI', placeholder: 'Secret Key' }
const el = document.createElement('span')
el.title = 'Token'
const notes = [
  '支持 8 秒内撤销',
  '可随时在回收站中恢复',
  '所有字段值均加密存储',
  '不会写入服务器',
  '确认后才写入记忆',
  '预览确认后再写入',
  '支持 Markdown 编写',
]
</script>
<template>
  <ConsequenceModal action="手工清空" action-label="安全重放" />
  <SaveBar save-label="保存快照" discard-label="重置全部" />
  <DiffViewer empty-text="暂无槽位" />
  <PageHead subtitle="点击任意行查看" />
</template>`
    const hits = findViolations('/sample.vue', vueSample)
    expect(hits.some((h) => h.includes('Dream'))).toBe(true)
    expect(hits.some((h) => h.includes('URI'))).toBe(true)
    expect(hits.some((h) => h.includes('Secret Key'))).toBe(true)
    expect(hits.some((h) => h.includes('Token'))).toBe(true)
    expect(hits.some((h) => h.includes('手工清空'))).toBe(true)
    expect(hits.some((h) => h.includes('安全重放'))).toBe(true)
    expect(hits.some((h) => h.includes('保存快照'))).toBe(true)
    expect(hits.some((h) => h.includes('重置全部'))).toBe(true)
    expect(hits.some((h) => h.includes('暂无槽位'))).toBe(true)
    expect(hits.some((h) => h.includes('点击任意行查看'))).toBe(true)
    expect(hits.some((h) => h.includes('支持 8 秒内撤销'))).toBe(true)
    expect(hits.some((h) => h.includes('可随时在回收站中恢复'))).toBe(true)
    expect(hits.some((h) => h.includes('所有字段值均加密存储'))).toBe(true)
    expect(hits.some((h) => h.includes('不会写入服务器'))).toBe(true)
    expect(hits.some((h) => h.includes('确认后才写入记忆'))).toBe(true)
    expect(hits.some((h) => h.includes('预览确认后再写入'))).toBe(true)
    expect(hits.some((h) => h.includes('支持 Markdown 编写'))).toBe(true)
  })

  it('不再出现淘汰的写法', () => {
    const found: string[] = []
    for (const [path, source] of files) {
      found.push(...findViolations(path, source))
    }
    expect(found).toEqual([])
  })
})
