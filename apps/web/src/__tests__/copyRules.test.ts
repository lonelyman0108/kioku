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
  [/我已/, '不使用第一人称「我」，写「已保存，关闭」等客观表述'],
  [/像有|像凭据/, '写「疑似」'],
  [
    /[一这那每几]把|共 ?\S* ?把|^\s*把\s*(有效|可用|未吊销)\S*\s*(Key|访问密钥)|\d\s*把/,
    '访问密钥的量词用「个」',
  ],
  [/从没/, '写「从未」'],
  [/还没/, '写「暂无」或「尚未」'],
  [/删不掉|用不了|没做成|占着|放不下|读不出|存不成|列不出|解不开|去看看/, '口语，换成产品用语'],
  [
    /(?<!查)看这\s*(?:\d+|□)?\s*条|补概要|安全快批|须逐条核对|常用场景直达|最近评估/,
    '使用专业简洁书面产品用语',
  ],
  [
    /(?:\d+|□)\s*错|(?<![\u4e00-\u9fff])入\s*\d+|(?<![\u4e00-\u9fff])出\s*\d+|\(缓|\+推/,
    '不使用单字缩写，写「失败 N 次」「输入 / 输出 / 缓存 / 推理」',
  ],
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
  [/仅无场域/, '统一使用「未限定场域」'],
  [/无项目归属/, '统一使用「无项目」'],
  [/按说明微调/, '写「按说明修订」'],
  [/反向链接/, '写「反链」'],
  [/撤销删除/, '写「恢复」'],
  [/重新生效/, '写「恢复生效」'],
  [
    /恢复此(?:历史)?版本|恢复历史版本|恢复至版本|恢复到版本/,
    '版本历史回滚统一使用「还原 / 还原此版本 / 还原至版本」，与回收站「恢复」区分',
  ],
  [/恢复默认/, '参数重置统一使用「重置默认」'],
  [/解密恢复/, '备份解密导入统一使用「解密导入」'],
  [/载入/, '统一使用「加载」或「刷新页面」，不再使用「载入」'],
  [/覆写/, '统一使用「覆盖保存」'],
  [/取消编辑/, '退出编辑模式统一使用「退出编辑」'],
  [/新增渠道/, '创建主实体统一使用「新建渠道」'],
  [/取消当前筛选/, '取消勾选写「取消勾选当前项」，避免与「清除筛选」混淆'],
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
  [/快照|当时内容/, '历史正文写「正文」「历史正文」，计价说明不写「快照」「当时内容」'],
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
    /点击(?:任意行|展开|切换|可切换|可查看|修改|直接调整|定位|复制|筛选|就地补建|底部|右上角|左上角|左侧|右侧|「|转存|或拖入|重新扫描)|悬停查看/,
    '去掉显而易见的冗余交互提示或方位指代',
  ],
  [
    /（(?:点击|由|仅|无上一版|不限定[^）]*|空|无|清空)）/,
    '括号仅放计数、单位或快捷键，不塞机制说明或空值占位',
  ],
  [/……/, '省略号统一使用单个「…」，不使用六点「……」'],
  [/每\s*(?:\d+|□)\s*h\b/i, '周期使用中文「每 N 小时」，经 formatScheduleInterval 格式化'],
  [/支持\s*\d+\s*秒内撤销/, '不写临时撤销窗口时长'],
  [/可随时(?:从|在)?回收站中?恢复/, '不写回收站可恢复安抚废话'],
  [/所有字段值均加密存储/, '不重复炫耀加密存储机制'],
  [/不会写入(?:服务器|记忆)/, '不写放弃草稿后的冗余免责提示'],
  [/确认后才写入记忆/, '不写机械流程预告'],
  [/预览确认后再写入/, '不写机械流程预告'],
  [/支持\s*Markdown/, '不写「支持 Markdown」自夸'],
  [/部分完成/, '整理结果状态词统一使用「部分失败」，以 labels.ts 为唯一真源'],
  [ENGLISH_TERMS, '使用中文产品术语'],
  [ACCESS_KEY, '写「访问密钥」；上游模型字段名只在 ModelLibrarySettings.vue 中允许'],
  [/(?<![\w/`.])domains?(?![\w`])/i, '不再使用 domain'],
  [/(?<![\w/`.])Dream(?![\w`])/i, '写「整理」'],
  [/(?<![\w/`.])Bots?(?![\w`])/i, '写「机器人」'],
  [
    /(?<![\w/`.])(?<!API )Token(?!\s*用量)(?![\w`])/,
    '写「令牌」（模型用量「Token 用量」与外部 Lore 导入的 API Token 除外）',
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
  'fallback',
])

const normalizeAttr = (name: string) => name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)

// 捕获 <script> 与 .ts 中常见界面属性与 DOM 提示里的纯英文文案（跳过样式表与 TS 联合类型标注）
const SCRIPT_UI_PROPERTY =
  /(?:^|[{,\s])(?:label|title|description|placeholder|help|text|subtitle|emptyText|actionLabel|saveLabel|discardLabel|hint|message)\s*:\s*(?:'([^'\\]*(?:\\.[^'\\]*)*)'|"([^"\\]*(?:\\.[^"\\]*)*)"|`([^`\\]*(?:\\.[^`\\]*)*)`)(?!\s*\|)/g

const SCRIPT_UI_DOM_ASSIGN =
  /(?:\.(?:title|textContent)\s*=|setAttribute\(\s*['"](?:aria-label|title)['"]\s*,)\s*(?:'([^'\\]*(?:\\.[^'\\]*)*)'|"([^"\\]*(?:\\.[^"\\]*)*)"|`([^`\\]*(?:\\.[^`\\]*)*)`)/g

// 提取脚本中的字符串字面量，跳过正则字面量，供标点静态校验使用
const SCRIPT_STRING_LITERAL =
  /'([^'\\\n]*(?:\\.[^'\\\n]*)*)'|"([^"\\\n]*(?:\\.[^"\\\n]*)*)"|`([^`\\]*(?:\\.[^`\\]*)*)`/g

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
      for (const re of [SCRIPT_UI_PROPERTY, SCRIPT_UI_DOM_ASSIGN]) {
        re.lastIndex = 0
        for (const m of stripped.matchAll(re)) {
          const val = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, '□')
          if (val && !/[\u4e00-\u9fa5]/.test(val)) {
            out.push({ line: lineOffset + i + 1, text: val })
          }
        }
      }
    }
    return out
  })
}

function scriptChineseStrings(source: string, lineOffset = 0): { line: number; text: string }[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
  return code.split('\n').flatMap((raw, i) => {
    const stripped = raw.replace(/(^|\s)\/\/.*$/, '')
    const out: { line: number; text: string }[] = []
    SCRIPT_STRING_LITERAL.lastIndex = 0
    for (const m of stripped.matchAll(SCRIPT_STRING_LITERAL)) {
      const val = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, '□')
      if (/[\u4e00-\u9fa5]/.test(val)) {
        out.push({ line: lineOffset + i + 1, text: val })
      }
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
  tag?: string
  content?: string | { content?: string }
  loc: { start: { line: number } }
  props?: TemplateProp[]
  children?: TemplateNode[]
}

const literals = (expression: string) =>
  [...expression.matchAll(/'([^']*)'|`([^`]*)`/g)].map((m) =>
    (m[1] ?? m[2] ?? '').replace(/\$\{[^}]*\}/g, '□'),
  )

// 拼接元素内直接文本与插值占位，捕获跨插值拆分的半角括号或缩写片段（如 `({{ n }} 错)`）
function directElementInlineText(node: TemplateNode): string {
  const parts: string[] = []
  for (const child of node.children ?? []) {
    if (child.type === 2 && typeof child.content === 'string') {
      parts.push(child.content)
    } else if (child.type === 5) {
      parts.push('□')
    }
  }
  return parts.join('').replace(/\s+/g, ' ').trim()
}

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
    if (node.type === 1 && node.children?.some((c) => c.type === 5)) {
      const combined = directElementInlineText(node)
      if (combined) add(node, combined)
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

// 中文可见文案禁用半角括号与半角冒号（跳过代码片段、URL、凭据占位符与模型示例）
const HALFWIDTH_SAFE_TOKENS =
  /https?:\/\/\S+|\{\{cred:[^}]+\}\}|`[^`]+`|kioku\s+[^\u4e00-\u9fff]+/gi
const HALFWIDTH_PAREN_WITH_ZH = /[\u4e00-\u9fff]\s*\(|\([^()\n]*[\u4e00-\u9fff][^()\n]*\)/
const HALFWIDTH_COLON_WITH_ZH = /[\u4e00-\u9fff]:(?!\/\/)|\bID:/
const TEMPLATE_HALFWIDTH_COUNT_PAREN = /\(\s*□\s*\)/

function findHalfwidthPunctuationViolations(path: string, source: string): string[] {
  const entries: { line: number; text: string; isTemplate: boolean }[] = []
  if (!path.endsWith('.vue')) {
    for (const item of scriptChineseStrings(source)) {
      entries.push({ ...item, isTemplate: false })
    }
  } else {
    const { descriptor } = parse(source)
    if (descriptor.script) {
      for (const item of scriptChineseStrings(
        descriptor.script.content,
        descriptor.script.loc.start.line - 1,
      )) {
        entries.push({ ...item, isTemplate: false })
      }
    }
    if (descriptor.scriptSetup) {
      for (const item of scriptChineseStrings(
        descriptor.scriptSetup.content,
        descriptor.scriptSetup.loc.start.line - 1,
      )) {
        entries.push({ ...item, isTemplate: false })
      }
    }
    for (const item of templateText(source)) {
      entries.push({ ...item, isTemplate: true })
    }
  }

  const found: string[] = []
  const seen = new Set<string>()
  for (const { line, text, isTemplate } of entries) {
    const cleaned = text.replace(HALFWIDTH_SAFE_TOKENS, '')
    const hitParen =
      HALFWIDTH_PAREN_WITH_ZH.test(cleaned) ||
      (isTemplate && TEMPLATE_HALFWIDTH_COUNT_PAREN.test(cleaned))
    const hitColon = HALFWIDTH_COLON_WITH_ZH.test(cleaned)
    if (hitParen || hitColon) {
      const kind = hitParen && hitColon ? '半角括号与冒号' : hitParen ? '半角括号' : '半角冒号'
      const msg = `${path}:${line} 中文可见文案禁用${kind}，请改用全角（）/：：${text.trim().slice(0, 60)}`
      if (!seen.has(msg)) {
        seen.add(msg)
        found.push(msg)
      }
    }
  }
  return found
}

const BARE_OR_REDUNDANT_CONFIRM_ACTION = /^(?:确认|确定|(?:仍)?确认[\u4e00-\u9fff]+)$/
const SCRIPT_MODAL_ACTION_PROP =
  /(?:^|[{,\s])action\s*:\s*(?:'([^'\\\n]*)'|"([^"\\\n]*)"|`([^`\\\n]*)`)/g

function findConsequenceModalViolations(path: string, source: string): string[] {
  if (!path.endsWith('.vue')) return []
  const { descriptor } = parse(source)
  const ast = descriptor.template?.ast as TemplateNode | undefined
  if (!ast) return []
  const found: string[] = []
  let hasModal = false

  const walk = (node: TemplateNode) => {
    if (node.type === 1 && node.tag === 'ConsequenceModal') {
      hasModal = true
      const line = node.loc.start.line
      for (const prop of node.props ?? []) {
        const attr =
          prop.type === 6
            ? normalizeAttr(prop.name)
            : prop.type === 7 && prop.name === 'bind'
              ? normalizeAttr(prop.arg?.content ?? '')
              : ''
        if (attr === 'title') {
          if (prop.type === 6 && prop.value) {
            const val = prop.value.content.trim()
            if (val && !val.endsWith('？')) {
              found.push(`${path}:${line} ConsequenceModal 标题必须以全角「？」结尾：${val}`)
            }
          } else if (prop.type === 7 && prop.exp?.content) {
            // 对直接内联的字符串/模板字面量标题强制以全角「？」结尾（空字符串兜底除外）
            const expr = prop.exp.content.trim()
            if (/^['"`]/.test(expr) || /\?\s*['"`]/.test(expr)) {
              for (const lit of literals(expr)) {
                const trimmed = lit.trim()
                if (trimmed && /[\u4e00-\u9fff]/.test(trimmed) && !trimmed.endsWith('？')) {
                  found.push(
                    `${path}:${line} ConsequenceModal 标题必须以全角「？」结尾：${trimmed}`,
                  )
                }
              }
            }
          }
        }
        if (attr === 'action') {
          const candidates =
            prop.type === 6 && prop.value
              ? [prop.value.content.trim()]
              : prop.type === 7 && prop.exp?.content
                ? literals(prop.exp.content).map((s) => s.trim())
                : []
          for (const val of candidates) {
            if (val && BARE_OR_REDUNDANT_CONFIRM_ACTION.test(val)) {
              found.push(
                `${path}:${line} ConsequenceModal 主按钮须直述动作，禁用裸「确认」或「确认+动词」：${val}`,
              )
            }
          }
        }
      }
    }
    node.children?.forEach(walk)
  }
  walk(ast)
  if (hasModal) {
    for (const block of [descriptor.script, descriptor.scriptSetup]) {
      if (!block) continue
      const lines = block.content.split('\n')
      lines.forEach((raw, idx) => {
        const stripped = raw.replace(/(^|\s)\/\/.*$/, '')
        SCRIPT_MODAL_ACTION_PROP.lastIndex = 0
        for (const m of stripped.matchAll(SCRIPT_MODAL_ACTION_PROP)) {
          const val = (m[1] ?? m[2] ?? m[3] ?? '').trim()
          if (val && BARE_OR_REDUNDANT_CONFIRM_ACTION.test(val)) {
            found.push(
              `${path}:${block.loc.start.line + idx} ConsequenceModal 主按钮须直述动作，禁用裸「确认」或「确认+动词」：${val}`,
            )
          }
        }
      })
    }
  }
  return found
}

const DISALLOWED_BUTTON_LABELS: [RegExp, string][] = [
  [/^明细$/, '按钮不写裸名词「明细」，请写「查看详情」'],
  [/^显示全部$/, '成对显隐按钮保持词序对称，写「全部显示」'],
  [/^全部折叠$/, '展开/收起按钮统一写「全部收起」'],
]

function collectButtonLabels(node: TemplateNode): string[] {
  const out: string[] = []
  for (const prop of node.props ?? []) {
    if (prop.type === 6 && normalizeAttr(prop.name) === 'label' && prop.value) {
      out.push(prop.value.content.trim())
    }
    if (
      prop.type === 7 &&
      prop.name === 'bind' &&
      normalizeAttr(prop.arg?.content ?? '') === 'label' &&
      prop.exp?.content
    ) {
      for (const lit of literals(prop.exp.content)) out.push(lit.trim())
    }
  }
  const walkChildren = (cur: TemplateNode) => {
    for (const child of cur.children ?? []) {
      if (child.type === 2 && typeof child.content === 'string') {
        const trimmed = child.content.replace(/\s+/g, ' ').trim()
        if (trimmed) out.push(trimmed)
      } else if (child.type === 5 && typeof child.content === 'object') {
        for (const lit of literals(child.content.content ?? '')) {
          const trimmed = lit.trim()
          if (trimmed) out.push(trimmed)
        }
      } else if (child.type === 1) {
        walkChildren(child)
      }
    }
  }
  walkChildren(node)
  return out
}

function findButtonActionViolations(path: string, source: string): string[] {
  if (!path.endsWith('.vue')) return []
  const ast = parse(source).descriptor.template?.ast as TemplateNode | undefined
  if (!ast) return []
  const found: string[] = []
  const walk = (node: TemplateNode) => {
    if (node.type === 1 && (node.tag === 'UButton' || node.tag === 'button')) {
      for (const label of collectButtonLabels(node)) {
        for (const [pattern, hint] of DISALLOWED_BUTTON_LABELS) {
          if (pattern.test(label)) {
            found.push(`${path}:${node.loc.start.line} ${hint}：${label}`)
          }
        }
      }
    }
    node.children?.forEach(walk)
  }
  walk(ast)
  return found
}

// 整理运行结果文案必须以 labels.ts 为单一真源，禁止在业务组件中局部覆写 partial/skipped 映射
const LOCAL_DREAM_OUTCOME_OVERRIDE =
  /\boutcome\s*===\s*['"](?:partial|skipped)['"]\s*(?:\)\s*return|\?)\s*['"](?:部分完成|部分失败|无变更|跳过)['"]/g

function findDreamOutcomeOverrideViolations(path: string, source: string): string[] {
  if (path.endsWith('/labels.ts')) return []
  const found: string[] = []
  const lines = source.split('\n')
  lines.forEach((raw, idx) => {
    LOCAL_DREAM_OUTCOME_OVERRIDE.lastIndex = 0
    if (LOCAL_DREAM_OUTCOME_OVERRIDE.test(raw)) {
      found.push(
        `${path}:${idx + 1} 整理结果文案须直接读取 dreamOutcomeLabels，禁止局部覆写：${raw.trim().slice(0, 60)}`,
      )
    }
  })
  return found
}

const BANNED_ZH_TW: [RegExp, string][] = [
  [/你/, '不用第二人稱：寫「目前帳號」或省略'],
  [/我已/, '不使用第一人稱「我」'],
  [/……/, '省略號統一使用單個「…」，不使用六點「……」'],
  [/讀得到|讀不到|看得到|看不到/, '不講權限邏輯：寫「可見」「有權讀取」「無權讀取」，或省略'],
  [/詞條|词条/, '介面可見文案寫「記憶」'],
  [/節點|节点/, '不再使用「節點」'],
  [/座標|坐标/, '寫「短 ID」'],
  [/宿主/, '寫「用戶端」'],
  [/待審|待审/, '寫「待確認」'],
  [/分區|分区/, '不再使用「分區」'],
  [/槽位/, '不使用內部術語「槽位」'],
  [/快照/, '歷史正文不使用「快照」'],
  [/脫敏|脱敏/, '不使用「脫敏」'],
  [/回溯/, '不再使用「回溯」'],
  [/透傳|透传/, '不使用「透傳」'],
  [/策展/, '寫「記憶」'],
]

const BANNED_EN: [RegExp, string][] = [
  [/……/, 'Use single ellipsis "…" instead of six-dot "……"'],
  [/(?<![\w/`.])URI(?![\w`])/, 'Use URL instead of URI in UI copy'],
  [/(?<![\w/`.])Dream(?![\w`])/i, 'Use Organize instead of internal term Dream in UI copy'],
]

const NATIVE_LOCALE_NAME_VALUES = new Set(['简体中文', '繁體中文'])

function findZhTwViolations(path: string, source: string): string[] {
  const found: string[] = []
  for (const { line, text } of scriptChineseStrings(source)) {
    for (const [pattern, hint] of BANNED_ZH_TW) {
      if (pattern.test(text)) {
        found.push(`${path}:${line} ${hint}：${text.trim().slice(0, 60)}`)
      }
    }
  }
  return found
}

function findEnViolations(path: string, source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
  const found: string[] = []
  code.split('\n').forEach((raw, i) => {
    const stripped = raw.replace(/(^|\s)\/\/.*$/, '')
    // 跳过 import 语句，仅检查词典值字面量
    if (/^\s*import\b/.test(stripped)) return
    const colonIdx = stripped.indexOf(':')
    const valuePart = colonIdx >= 0 ? stripped.slice(colonIdx + 1) : stripped
    SCRIPT_STRING_LITERAL.lastIndex = 0
    for (const m of valuePart.matchAll(SCRIPT_STRING_LITERAL)) {
      const val = m[1] ?? m[2] ?? m[3] ?? ''
      if (!val || NATIVE_LOCALE_NAME_VALUES.has(val)) continue
      if (/[\u4e00-\u9fff]/.test(val)) {
        found.push(`${path}:${i + 1} 英文词典残留未翻译中文：${val.trim().slice(0, 60)}`)
      }
      for (const [pattern, hint] of BANNED_EN) {
        if (pattern.test(val)) {
          found.push(`${path}:${i + 1} ${hint}：${val.trim().slice(0, 60)}`)
        }
      }
    }
  })
  return found
}

describe('界面文字', () => {
  const filterProd = (entries: [string, string][]) =>
    entries.filter(
      ([path]) =>
        !path.includes('.test.') && !path.includes('__tests__') && !path.endsWith('.d.ts'),
    )

  const isZhTwCatalog = (path: string) => path.includes('/i18n/messages/zh-TW/')
  const isEnCatalog = (path: string) => path.includes('/i18n/messages/en/')
  const isContractI18n = (path: string) => path.endsWith('/packages/contracts/src/i18n.ts')

  const webFiles = filterProd(Object.entries(webSources))
  const contractFiles = filterProd(Object.entries(contractSources))
  const files = [...webFiles, ...contractFiles]

  const zhCnFiles = files.filter(
    ([path]) => !isZhTwCatalog(path) && !isEnCatalog(path) && !isContractI18n(path),
  )
  const zhTwFiles = webFiles.filter(([path]) => isZhTwCatalog(path))
  const enFiles = webFiles.filter(([path]) => isEnCatalog(path))

  it('扫到了全部界面文件、多语言词典与契约文案文件', () => {
    expect(webFiles.length).toBeGreaterThan(25)
    expect(webFiles.filter(([path]) => path.endsWith('.vue')).length).toBeGreaterThan(15)
    expect(contractFiles.length).toBeGreaterThan(5)
    expect(zhTwFiles.length).toBeGreaterThanOrEqual(5)
    expect(enFiles.length).toBeGreaterThanOrEqual(5)
  })

  it('扫描器覆盖自定义组件文案 prop、口语黑话与脚本中的纯英文禁用词', () => {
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
  '看这 3 条',
  '补概要',
  '安全快批',
  '须逐条核对',
  '常用场景直达',
  '最近评估',
  '载入最新内容',
  '以最新版本覆写保存',
  '恢复此版本',
  '恢复至版本 2',
  '恢复默认',
  '我已保存',
  '更多内容……',
  '每 24h',
  '取消当前筛选',
  '仅无场域',
  '入 123 (缓 45) / 出 67 +推 89',
  '点击底部「保存更改」后生效',
  '（空）',
]
</script>
<template>
  <ConsequenceModal action="手工清空" action-label="安全重放" />
  <SaveBar save-label="保存快照" discard-label="重置全部" />
  <DiffViewer empty-text="暂无槽位" />
  <PageHead subtitle="点击任意行查看" />
  <span>当时内容</span>
  <span>({{ count }} 错)</span>
</template>`
    const hits = findViolations('/sample.vue', vueSample)
    for (const needle of [
      'Dream',
      'URI',
      'Secret Key',
      'Token',
      '手工清空',
      '安全重放',
      '保存快照',
      '重置全部',
      '暂无槽位',
      '点击任意行查看',
      '支持 8 秒内撤销',
      '可随时在回收站中恢复',
      '所有字段值均加密存储',
      '不会写入服务器',
      '确认后才写入记忆',
      '预览确认后再写入',
      '支持 Markdown 编写',
      '当时内容',
      '看这 3 条',
      '补概要',
      '安全快批',
      '须逐条核对',
      '常用场景直达',
      '最近评估',
      '载入最新内容',
      '覆写保存',
      '恢复此版本',
      '恢复至版本 2',
      '恢复默认',
      '我已保存',
      '……',
      '每 24h',
      '取消当前筛选',
      '仅无场域',
      '入 123',
      '点击底部',
      '（空）',
      '错)',
    ]) {
      expect(
        hits.some((h) => h.includes(needle)),
        `应拦截：${needle}`,
      ).toBe(true)
    }

    // 合法业务词不应误报（输入/输出/导入/导出与 Token 用量）
    const safeSample = `
<script setup lang="ts">
const labels = ['Token 用量', '输入 123（缓存 45）', '输出 67（推理 89）', '导入 3 条记忆', '导出 5 条记忆']
</script>
<template><span>Token 用量 · 输入 10 · 输出 20</span></template>`
    expect(findViolations('/safe.vue', safeSample)).toEqual([])
  })

  it('结构级静态门禁能识别半角标点、确认弹窗违规、局部状态覆写与按钮词序错误', () => {
    const badSample = `
<script setup lang="ts">
function label(outcome: string) {
  if (outcome === 'partial') return '部分失败'
  return '场域:work'
}
const modalCfg = { action: '确认忽略' }
</script>
<template>
  <span>慢请求 (>3s)</span>
  <span>标识:</span>
  <span>({{ count }})</span>
  <ConsequenceModal title="清空全部调用日志" action="确认清空" />
  <ConsequenceModal :title="\`删除渠道\`" :action="ok ? '确认' : '仍确认应用'" />
  <UButton>明细</UButton>
  <UButton>{{ shown ? '全部隐藏' : '显示全部' }}</UButton>
  <UButton :label="open ? '全部折叠' : '全部展开'" />
</template>`
    expect(findHalfwidthPunctuationViolations('/bad.vue', badSample).length).toBeGreaterThanOrEqual(
      4,
    )
    const modalHits = findConsequenceModalViolations('/bad.vue', badSample)
    expect(modalHits.some((h) => h.includes('清空全部调用日志'))).toBe(true)
    expect(modalHits.some((h) => h.includes('删除渠道'))).toBe(true)
    expect(modalHits.some((h) => h.includes('确认清空'))).toBe(true)
    expect(modalHits.some((h) => h.includes('：确认'))).toBe(true)
    expect(modalHits.some((h) => h.includes('仍确认应用'))).toBe(true)
    expect(modalHits.some((h) => h.includes('确认忽略'))).toBe(true)

    const btnHits = findButtonActionViolations('/bad.vue', badSample)
    expect(btnHits.some((h) => h.includes('明细'))).toBe(true)
    expect(btnHits.some((h) => h.includes('显示全部'))).toBe(true)
    expect(btnHits.some((h) => h.includes('全部折叠'))).toBe(true)

    expect(findDreamOutcomeOverrideViolations('/bad.vue', badSample)).toHaveLength(1)
  })

  it('不再出现淘汰的写法', () => {
    const found: string[] = []
    for (const [path, source] of zhCnFiles) {
      found.push(...findViolations(path, source))
    }
    expect(found).toEqual([])
  })

  it('中文可见文案统一使用全角括号与全角冒号', () => {
    const found: string[] = []
    for (const [path, source] of [...zhCnFiles, ...zhTwFiles]) {
      found.push(...findHalfwidthPunctuationViolations(path, source))
    }
    expect(found).toEqual([])
  })

  it('繁中词典遵守禁用第二人称、省略号与术语规范', () => {
    const sample = `export const m = { a: '你可以看看……', b: '這是詞條' }`
    const sampleHits = findZhTwViolations('/sample-tw.ts', sample)
    expect(sampleHits.some((h) => h.includes('第二人稱'))).toBe(true)
    expect(sampleHits.some((h) => h.includes('省略號'))).toBe(true)
    expect(sampleHits.some((h) => h.includes('記憶'))).toBe(true)

    const found: string[] = []
    for (const [path, source] of zhTwFiles) {
      found.push(...findZhTwViolations(path, source))
    }
    expect(found).toEqual([])
  })

  it('英文词典无残留中文与内部黑话', () => {
    const sample = `export const m = { a: 'Run Dream now', b: 'Open URI', c: '仍有中文' }`
    const sampleHits = findEnViolations('/sample-en.ts', sample)
    expect(sampleHits.some((h) => h.includes('Organize'))).toBe(true)
    expect(sampleHits.some((h) => h.includes('URL'))).toBe(true)
    expect(sampleHits.some((h) => h.includes('残留未翻译中文'))).toBe(true)

    const found: string[] = []
    for (const [path, source] of enFiles) {
      found.push(...findEnViolations(path, source))
    }
    expect(found).toEqual([])
  })

  it('ConsequenceModal 严守问句标题与直述动作主按钮公式', () => {
    const found: string[] = []
    for (const [path, source] of webFiles) {
      found.push(...findConsequenceModalViolations(path, source))
    }
    expect(found).toEqual([])
  })

  it('整理运行结果文案以 labels.ts 为单一真源且按钮动作词序规范', () => {
    const found: string[] = []
    for (const [path, source] of webFiles) {
      found.push(...findDreamOutcomeOverrideViolations(path, source))
      found.push(...findButtonActionViolations(path, source))
    }
    expect(found).toEqual([])
  })
})
