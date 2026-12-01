import { z } from 'zod'

import type { CredentialKind } from './credentials'
import type { DreamSuggestionKind } from './dream'
import type { HygieneSweepFixKind } from './entries'

export const SUPPORTED_LOCALES = ['zh-CN', 'zh-TW', 'en'] as const
export type Locale = (typeof SUPPORTED_LOCALES)[number]
export const DEFAULT_LOCALE: Locale = 'zh-CN'
export const LocaleSchema = z.enum(SUPPORTED_LOCALES).meta({ id: 'Locale' })

export const LOCALE_PREFERENCES = ['system', ...SUPPORTED_LOCALES] as const
export type LocalePreference = (typeof LOCALE_PREFERENCES)[number]
export const LocalePreferenceSchema = z.enum(LOCALE_PREFERENCES)

export const LOCALE_NATIVE_NAMES: Readonly<Record<Locale, string>> = {
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  en: 'English',
}

// 归一化任意 BCP-47、POSIX LANG/LC_* 或用户输入，映射到受支持语言；不支持时返回 null
export function normalizeLocale(input: string | null | undefined): Locale | null {
  if (!input) return null
  const stripped = input
    .trim()
    .replace(/@.*$/, '')
    .replace(/\..*$/, '')
    .trim()
    .toLowerCase()
    .replace(/_/g, '-')
  if (!stripped) return null

  if (
    stripped === 'zh-tw' ||
    stripped.startsWith('zh-tw-') ||
    stripped === 'zh-hk' ||
    stripped.startsWith('zh-hk-') ||
    stripped === 'zh-mo' ||
    stripped.startsWith('zh-mo-') ||
    stripped === 'zh-hant' ||
    stripped.startsWith('zh-hant-')
  ) {
    return 'zh-TW'
  }
  if (
    stripped === 'zh' ||
    stripped === 'zh-cn' ||
    stripped.startsWith('zh-cn-') ||
    stripped === 'zh-sg' ||
    stripped.startsWith('zh-sg-') ||
    stripped === 'zh-hans' ||
    stripped.startsWith('zh-hans-')
  ) {
    return 'zh-CN'
  }
  if (stripped === 'en' || stripped.startsWith('en-')) {
    return 'en'
  }
  return null
}

const QVALUE_RE = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/

// 按 RFC 9110 解析 Accept-Language：按 q 权重降序（同权保留原序）返回首个受支持语言
export function parseAcceptLanguage(header: string | null | undefined): Locale | null {
  if (!header?.trim()) return null
  const ranked: { tag: string; q: number; index: number }[] = []
  const parts = header.split(',')

  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i]!.trim()
    if (!raw) continue
    const segments = raw.split(';')
    const tag = segments[0]?.trim() ?? ''
    if (!tag || tag === '*') continue

    let q = 1
    let valid = true
    for (let j = 1; j < segments.length; j++) {
      const param = segments[j]!.trim()
      if (!param) continue
      const eqIdx = param.indexOf('=')
      if (eqIdx === -1) continue
      const key = param.slice(0, eqIdx).trim().toLowerCase()
      const val = param.slice(eqIdx + 1).trim()
      if (key === 'q') {
        if (!QVALUE_RE.test(val)) {
          valid = false
          break
        }
        q = Number(val)
      }
    }
    if (!valid || q <= 0) continue
    ranked.push({ tag, q, index: i })
  }

  ranked.sort((a, b) => b.q - a.q || a.index - b.index)
  for (const item of ranked) {
    const resolved = normalizeLocale(item.tag)
    if (resolved) return resolved
  }
  return null
}

// 从浏览器首选语言列表解析界面语言；未命中受支持语言时回退 fallback（默认英文）
export function resolveBrowserLocale(
  languages: readonly string[] | undefined,
  fallback: Locale = 'en',
): Locale {
  if (languages?.length) {
    for (const lang of languages) {
      const resolved = normalizeLocale(lang)
      if (resolved) return resolved
    }
  }
  return fallback
}

// ---- 契约枚举标签多语映射 ----

const DREAM_KIND_LABELS: Readonly<Record<Locale, Readonly<Record<DreamSuggestionKind, string>>>> = {
  'zh-CN': {
    distill_episode: '提炼摘要',
    merge_duplicates: '合并重复',
    mark_stale: '标记过时',
    update: '更新内容',
    tidy: '规范精简',
    link_entries: '补全双链',
    adjust_boot_mode: '调整常驻',
    extract_credential: '提取凭据',
  },
  'zh-TW': {
    distill_episode: '提煉摘要',
    merge_duplicates: '合併重複',
    mark_stale: '標記過時',
    update: '更新內容',
    tidy: '規範精簡',
    link_entries: '補全雙鏈',
    adjust_boot_mode: '調整常駐',
    extract_credential: '提取憑證',
  },
  en: {
    distill_episode: 'Distill summary',
    merge_duplicates: 'Merge duplicates',
    mark_stale: 'Mark stale',
    update: 'Update content',
    tidy: 'Tidy & refine',
    link_entries: 'Link memories',
    adjust_boot_mode: 'Adjust pinned mode',
    extract_credential: 'Extract credential',
  },
}

export function getDreamKindName(
  kind: DreamSuggestionKind,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return DREAM_KIND_LABELS[locale][kind]
}

const CREDENTIAL_KIND_LABELS: Readonly<Record<Locale, Readonly<Record<CredentialKind, string>>>> = {
  'zh-CN': {
    secret: '通用单值',
    login: '账号与密码',
    api: 'API 凭据',
    database: '数据库连接',
    ssh: 'SSH 密钥',
  },
  'zh-TW': {
    secret: '通用單值',
    login: '帳號與密碼',
    api: 'API 憑證',
    database: '資料庫連線',
    ssh: 'SSH 金鑰',
  },
  en: {
    secret: 'Single secret',
    login: 'Login',
    api: 'API credential',
    database: 'Database',
    ssh: 'SSH key',
  },
}

export function getCredentialKindLabel(
  kind: CredentialKind,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return CREDENTIAL_KIND_LABELS[locale][kind]
}

const CREDENTIAL_FIELD_LABELS: Readonly<
  Record<Locale, Readonly<Record<CredentialKind, Readonly<Record<string, string>>>>>
> = {
  'zh-CN': {
    secret: { value: '凭据值' },
    login: { url: '登录地址', username: '用户名', password: '密码', recovery_codes: '恢复码' },
    api: { endpoint: '接口地址', token: '访问令牌', api_secret: '签名密钥' },
    database: {
      url: '连接串',
      host: '主机',
      port: '端口',
      database: '数据库名',
      username: '用户名',
      password: '密码',
    },
    ssh: {
      host: '主机',
      username: '用户名',
      public_key: '公钥',
      private_key: '私钥',
      passphrase: '私钥口令',
    },
  },
  'zh-TW': {
    secret: { value: '憑證值' },
    login: { url: '登入位址', username: '使用者名稱', password: '密碼', recovery_codes: '還原碼' },
    api: { endpoint: '介面位址', token: '存取權杖', api_secret: '簽章金鑰' },
    database: {
      url: '連線字串',
      host: '主機',
      port: '連接埠',
      database: '資料庫名稱',
      username: '使用者名稱',
      password: '密碼',
    },
    ssh: {
      host: '主機',
      username: '使用者名稱',
      public_key: '公鑰',
      private_key: '私鑰',
      passphrase: '私鑰口令',
    },
  },
  en: {
    secret: { value: 'Secret value' },
    login: {
      url: 'Login URL',
      username: 'Username',
      password: 'Password',
      recovery_codes: 'Recovery codes',
    },
    api: { endpoint: 'Endpoint URL', token: 'Access token', api_secret: 'Signing secret' },
    database: {
      url: 'Connection URL',
      host: 'Host',
      port: 'Port',
      database: 'Database',
      username: 'Username',
      password: 'Password',
    },
    ssh: {
      host: 'Host',
      username: 'Username',
      public_key: 'Public key',
      private_key: 'Private key',
      passphrase: 'Passphrase',
    },
  },
}

export function getCredentialFieldLabel(
  kind: CredentialKind,
  fieldName: string,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return CREDENTIAL_FIELD_LABELS[locale][kind][fieldName] ?? fieldName
}

const HYGIENE_FIX_LABELS: Readonly<Record<Locale, Readonly<Record<HygieneSweepFixKind, string>>>> =
  {
    'zh-CN': {
      strip_duplicate_heading: '移除首行重复标题',
      strip_legacy_glossary: '清理旧版关键词行',
      rewrite_legacy_links: '修复旧路径引用为双链',
    },
    'zh-TW': {
      strip_duplicate_heading: '移除首行重複標題',
      strip_legacy_glossary: '清理舊版關鍵字行',
      rewrite_legacy_links: '修復舊路徑參照為雙鏈',
    },
    en: {
      strip_duplicate_heading: 'Remove duplicate leading heading',
      strip_legacy_glossary: 'Remove legacy glossary line',
      rewrite_legacy_links: 'Rewrite legacy references to wiki links',
    },
  }

export function getHygieneFixLabel(
  kind: HygieneSweepFixKind,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return HYGIENE_FIX_LABELS[locale][kind]
}

// ---- 契约校验消息多语本地化 ----

interface LocalizedPair {
  'zh-TW': string
  en: string
}

const FIELD_NAMES: Readonly<Record<string, LocalizedPair & { enLower?: string }>> = {
  显示名: { 'zh-TW': '顯示名稱', en: 'Display name', enLower: 'a display name' },
  显示名称: { 'zh-TW': '顯示名稱', en: 'Display name', enLower: 'a display name' },
  密钥名称: { 'zh-TW': '金鑰名稱', en: 'Key name', enLower: 'a key name' },
  当前密码: { 'zh-TW': '目前密碼', en: 'Current password', enLower: 'the current password' },
  允许场域: { 'zh-TW': '允許場域', en: 'Allowed realms' },
  名称: { 'zh-TW': '名稱', en: 'Name', enLower: 'a name' },
  凭据标识: {
    'zh-TW': '憑證識別碼',
    en: 'Credential identifier',
    enLower: 'a credential identifier',
  },
  字段显示名: { 'zh-TW': '欄位顯示名稱', en: 'Field label', enLower: 'a field label' },
  说明: { 'zh-TW': '說明', en: 'Description', enLower: 'a description' },
  凭据值: { 'zh-TW': '憑證值', en: 'Secret value' },
  字段: { 'zh-TW': '欄位', en: 'Fields' },
  附加字段: { 'zh-TW': '附加欄位', en: 'Extra fields' },
  修订说明: { 'zh-TW': '修訂說明', en: 'Revision instruction' },
  主题标签: { 'zh-TW': '主題標籤', en: 'Topic tag' },
  标题: { 'zh-TW': '標題', en: 'Title' },
  新建标题: { 'zh-TW': '新建標題', en: 'New title' },
  现行概要: { 'zh-TW': '現行概要', en: 'Summary' },
  变更说明: { 'zh-TW': '變更說明', en: 'Change summary' },
  召回时机: { 'zh-TW': '召回時機', en: 'Recall hint' },
  正文: { 'zh-TW': '正文', en: 'Content' },
  历史说明: { 'zh-TW': '歷史說明', en: 'History note' },
  待替换片段: { 'zh-TW': '待替換片段', en: 'Text to replace' },
  替换内容: { 'zh-TW': '替換內容', en: 'Replacement text' },
  目标小节: { 'zh-TW': '目標小節', en: 'Target section' },
  插入内容: { 'zh-TW': '插入內容', en: 'Text to insert' },
  追加内容: { 'zh-TW': '追加內容', en: 'Text to append' },
  随手记内容: { 'zh-TW': '隨手記內容', en: 'Capture text' },
  模型名称: { 'zh-TW': '模型名稱', en: 'Model name', enLower: 'a model name' },
  渠道标识: { 'zh-TW': '通道識別碼', en: 'Provider ID' },
  模型标识: { 'zh-TW': '模型識別碼', en: 'Model ID' },
  渠道名称: { 'zh-TW': '通道名稱', en: 'Provider name', enLower: 'a provider name' },
  接口地址: { 'zh-TW': '介面位址', en: 'Base URL', enLower: 'a base URL' },
  '模型 ID': { 'zh-TW': '模型 ID', en: 'Model ID', enLower: 'a model ID' },
  'API Key': { 'zh-TW': 'API Key', en: 'API key' },
  初始化码: { 'zh-TW': '初始化碼', en: 'Setup code', enLower: 'the setup code' },
  主机: { 'zh-TW': '主機', en: 'Host', enLower: 'a host' },
  库名: { 'zh-TW': '資料庫名稱', en: 'Database name', enLower: 'a database name' },
  用户名: { 'zh-TW': '使用者名稱', en: 'Username', enLower: 'a username' },
  密码: { 'zh-TW': '密碼', en: 'Password', enLower: 'a password' },
  加密口令: { 'zh-TW': '加密口令', en: 'Passphrase', enLower: 'a passphrase' },
  'Lore 地址': { 'zh-TW': 'Lore 位址', en: 'Lore URL', enLower: 'the Lore URL' },
}

type LocalizedTuple = readonly [zhTW: string, en: string]

const EXACT_CONTRACT_MESSAGES: Readonly<Record<string, LocalizedTuple>> = {
  请求格式错误: ['請求格式錯誤', 'Invalid request format'],
  私钥块: ['私鑰區塊', 'Private key block'],
  'AWS 访问凭证': ['AWS 存取憑證', 'AWS access key'],
  'GitHub 令牌': ['GitHub 權杖', 'GitHub token'],
  'Slack 令牌': ['Slack 權杖', 'Slack token'],
  'OpenAI / 服务密钥': ['OpenAI / 服務金鑰', 'OpenAI / service key'],
  'Anthropic 密钥': ['Anthropic 金鑰', 'Anthropic key'],
  'Kioku 访问密钥': ['Kioku 存取金鑰', 'Kioku access key'],
  数据库连接串: ['資料庫連線字串', 'Database connection URL'],
  'Bearer JWT 令牌': ['Bearer JWT 權杖', 'Bearer JWT token'],
  数据库密码: ['資料庫密碼', 'Database password'],
  数据库连接凭据: ['資料庫連線憑證', 'Database credential'],
  'SSH 密钥口令': ['SSH 金鑰口令', 'SSH key passphrase'],
  'SSH 密钥': ['SSH 金鑰', 'SSH key'],
  'API 访问令牌': ['API 存取權杖', 'API access token'],
  'API 签名密钥': ['API 簽章金鑰', 'API signing secret'],
  账号与密码: ['帳號與密碼', 'Login credential'],
  疑似凭据: ['疑似憑證', 'Suspected credential'],
  替换区间结束位置必须大于起始位置: [
    '替換區間結束位置必須大於起始位置',
    'Replacement end offset must be greater than start offset',
  ],
  替换内容必须为合法的凭据占位符: [
    '替換內容必須為合法的憑證預留位置',
    'Replacement must be a valid credential placeholder',
  ],
  请至少提供一处替换区间: ['請至少提供一處替換區間', 'Provide at least one replacement range'],
  请选择已有凭据: ['請選擇既有憑證', 'Select an existing credential'],
  替换区间不能重叠: ['替換區間不可重疊', 'Replacement ranges cannot overlap'],
  '用户名只能包含小写字母、数字和 _.-，长度 2 到 32 位': [
    '使用者名稱僅可包含小寫字母、數字與 _.-，長度 2 到 32 個字元',
    'Username must be 2–32 characters using lowercase letters, digits, or _.-',
  ],
  '标识只能包含小写字母、数字和 ._-，须以字母或数字开头，最长 64 个字符': [
    '識別碼僅可包含小寫字母、數字與 ._-，須以字母或數字開頭，最多 64 個字元',
    'Identifier must start with a letter or digit, use lowercase letters, digits, or ._-, and be at most 64 characters',
  ],
  '字段名只能包含小写字母、数字、_ 和 -，须以字母或数字开头，最长 64 个字符': [
    '欄位名稱僅可包含小寫字母、數字、_ 與 -，須以字母或數字開頭，最多 64 個字元',
    'Field name must start with a letter or digit, use lowercase letters, digits, _ or -, and be at most 64 characters',
  ],
  字段名不能重复: ['欄位名稱不可重複', 'Field names must be unique'],
  请至少填写一个凭据字段值: [
    '請至少填寫一個憑證欄位值',
    'Provide at least one credential field value',
  ],
  'scope 与 field 不能同时指定': [
    'scope 與 field 不可同時指定',
    'Cannot specify both scope and field',
  ],
  '解密响应至少包含 value 或 fields': [
    '解密回應至少須包含 value 或 fields',
    'Decrypted response must include value or fields',
  ],
  至少请求一条凭据: ['至少請求一條憑證', 'Request at least one credential'],
  同一个标识与字段不能重复: [
    '相同的識別碼與欄位不可重複',
    'Duplicate credential identifier and field',
  ],
  '确认码是 8 个字母': ['確認碼為 8 個字母', 'Confirmation code must be 8 letters'],
  不能包含控制字符: ['不可包含控制字元', 'Cannot contain control characters'],
  'runtimeFamily 与 platforms 二选一': [
    'runtimeFamily 與 platforms 須二選一',
    'Specify either runtimeFamily or platforms',
  ],
  运行时不能重复: ['執行環境不可重複', 'Duplicate runtime family'],
  请输入修订说明: ['請輸入修訂說明', 'Please enter a revision instruction'],
  '标签只能包含小写字母、数字、中文、._-，长度 1 到 64 个字符': [
    '標籤僅可包含小寫字母、數字、中文與 ._-，長度 1 到 64 個字元',
    'Tag must be 1–64 characters using lowercase letters, digits, CJK characters, or ._-',
  ],
  标签不能包含凭据占位符: [
    '標籤不可包含憑證預留位置',
    'Tags cannot contain credential placeholders',
  ],
  主题标签不能包含空白或控制字符: [
    '主題標籤不可包含空白或控制字元',
    'Topic tags cannot contain whitespace or control characters',
  ],
  凭据占位符只能写在正文里: [
    '憑證預留位置僅可寫在正文內',
    'Credential placeholders can only appear in content',
  ],
  正文整体替换与局部补丁不能同时传入: [
    '正文整體替換與局部修補不可同時傳入',
    'Cannot provide both full content and a local patch',
  ],
  请输入要记录的内容: ['請輸入要記錄的內容', 'Please enter content to capture'],
  按说明修订必须指定目标记忆: [
    '按說明修訂必須指定目標記憶',
    'A target memory is required for refine mode',
  ],
  修改后正文与原文一致: ['修改後正文與原文一致', 'Patched content is identical to the original'],
  待替换片段为空: ['待替換片段為空', 'Text to replace is empty'],
  替换内容为空: ['替換內容為空', 'Replacement text is empty'],
  未匹配到待替换片段: ['未符合待替換片段', 'Text to replace was not found'],
  追加内容为空: ['追加內容為空', 'Text to append is empty'],
  插入内容为空: ['插入內容為空', 'Text to insert is empty'],
  '正文包含二级小节，必须指定目标小节标题': [
    '正文包含二級小節，必須指定目標小節標題',
    'Content has level-2 sections; specify a target section heading',
  ],
  '短 ID 格式应为 m- 后接 6 到 8 位无歧义小写字母或数字': [
    '短 ID 格式應為 m- 後接 6 到 8 位無歧義小寫字母或數字',
    'Short ID must start with m- followed by 6–8 unambiguous lowercase letters or digits',
  ],
  '渠道标识仅支持字母、数字、下划线与连字符': [
    '通道識別碼僅支援字母、數字、底線與連字號',
    'Provider ID may only contain letters, digits, underscores, and hyphens',
  ],
  '模型标识仅支持字母、数字、下划线与连字符': [
    '模型識別碼僅支援字母、數字、底線與連字號',
    'Model ID may only contain letters, digits, underscores, and hyphens',
  ],
  '接口地址须以 http:// 或 https:// 开头，不含查询参数与 #': [
    '介面位址須以 http:// 或 https:// 開頭，不含查詢參數與 #',
    'Base URL must start with http:// or https:// without query parameters or #',
  ],
  同一渠道下的模型标识不能重复: [
    '同一通道下的模型識別碼不可重複',
    'Model IDs within a provider must be unique',
  ],
  渠道标识不能重复: ['通道識別碼不可重複', 'Provider IDs must be unique'],
  复用已保存密钥时须指定渠道标识: [
    '沿用已儲存金鑰時須指定通道識別碼',
    'Provider ID is required when reusing a saved key',
  ],
  '主机只能是主机名或 IP 地址': [
    '主機僅可為主機名稱或 IP 位址',
    'Host must be a valid hostname or IP address',
  ],
  '只能包含小写字母、数字和下划线，以字母或下划线开头，最多 63 位': [
    '僅可包含小寫字母、數字與底線，以字母或底線開頭，最多 63 個字元',
    'Must start with a lowercase letter or underscore, use lowercase letters, digits, or underscores, and be at most 63 characters',
  ],
  '端口在 1 到 65535 之间': ['連接埠須在 1 到 65535 之間', 'Port must be between 1 and 65535'],
  '不是合法的 Base64 字符串': ['不是合法的 Base64 字串', 'Invalid Base64 string'],
  '不是 Kioku 导出文件': ['不是 Kioku 匯出檔案', 'Not a Kioku export file'],
  不支持的导出文件格式版本: ['不支援的匯出檔案格式版本', 'Unsupported export file format version'],
  '包含加密凭据的导出仅支持 JSON 格式': [
    '包含加密憑證的匯出僅支援 JSON 格式',
    'Exporting encrypted credentials is only supported in JSON format',
  ],
  请设置加密口令: ['請設定加密口令', 'Please set an encryption passphrase'],
  '导出文件含多余内容：只接受裁剪后的五张表': [
    '匯出檔案含多餘內容：只接受裁剪後的五張表',
    'Export file contains unexpected fields; only the five trimmed tables are accepted',
  ],
  '不是 Lore 的导出文件': ['不是 Lore 匯出檔案', 'Not a Lore export file'],
  'Lore 地址过长': ['Lore 位址過長', 'Lore URL is too long'],
  'API Token 过长': ['API Token 過長', 'API token is too long'],
}

const ZOD_TYPE_LABELS_TW: Readonly<Record<string, string>> = {
  string: '字串',
  number: '數字',
  int: '整數',
  boolean: '布林值',
  array: '陣列',
  object: '物件',
  null: 'null',
  undefined: '空值',
}

interface PatternTranslator {
  pattern: RegExp
  translate: (match: RegExpExecArray, locale: Exclude<Locale, 'zh-CN'>) => string
}

function fieldText(raw: string, locale: Exclude<Locale, 'zh-CN'>, lower = false): string {
  const key = raw.trim()
  const entry = FIELD_NAMES[key]
  if (!entry) return key
  if (locale === 'zh-TW') return entry['zh-TW']
  return lower && entry.enLower ? entry.enLower : entry.en
}

function localizeScope(scope: string, locale: Exclude<Locale, 'zh-CN'>): string {
  if (scope === '正文') return locale === 'zh-TW' ? '正文' : 'content'
  const sec = /^小节「(.+)」$/.exec(scope)
  if (sec?.[1]) {
    return locale === 'zh-TW' ? `小節「${sec[1]}」` : `section "${sec[1]}"`
  }
  return scope
}

const PARAMETERIZED_TRANSLATORS: readonly PatternTranslator[] = [
  {
    pattern: /^密码至少\s*(\d+)\s*位$/,
    translate: (m, locale) =>
      locale === 'zh-TW'
        ? `密碼至少 ${m[1]} 個字元`
        : `Password must be at least ${m[1]} characters`,
  },
  {
    pattern: /^密码最多\s*(\d+)\s*位$/,
    translate: (m, locale) =>
      locale === 'zh-TW'
        ? `密碼最多 ${m[1]} 個字元`
        : `Password must be at most ${m[1]} characters`,
  },
  {
    pattern: /^(.+?)(?:最多|不超过)\s*(\d+)\s*个字符$/,
    translate: (m, locale) =>
      locale === 'zh-TW'
        ? `${fieldText(m[1]!, locale)}最多 ${m[2]} 個字元`
        : `${fieldText(m[1]!, locale)} must be at most ${m[2]} characters`,
  },
  {
    pattern: /^最多\s*(\d+)\s*个字符$/,
    translate: (m, locale) =>
      locale === 'zh-TW' ? `最多 ${m[1]} 個字元` : `At most ${m[1]} characters`,
  },
  {
    pattern: /^(.+?)至少\s*(\d+)\s*个字符$/,
    translate: (m, locale) =>
      locale === 'zh-TW'
        ? `${fieldText(m[1]!, locale)}至少 ${m[2]} 個字元`
        : `${fieldText(m[1]!, locale)} must be at least ${m[2]} characters`,
  },
  {
    pattern: /^至少\s*(\d+)\s*个字符$/,
    translate: (m, locale) =>
      locale === 'zh-TW' ? `至少 ${m[1]} 個字元` : `At least ${m[1]} characters`,
  },
  {
    pattern: /^不能超过\s*(\d+)\s*(条|个|项|个字符)$/,
    translate: (m, locale) => {
      const unit = m[2]!
      if (locale === 'zh-TW') {
        const twUnit = unit === '条' ? '條' : unit === '个' ? '個' : unit === '项' ? '項' : '個字元'
        return `不可超過 ${m[1]} ${twUnit}`
      }
      return unit === '个字符' ? `Cannot exceed ${m[1]} characters` : `Cannot exceed ${m[1]} items`
    },
  },
  {
    pattern: /^单个渠道最多配置\s*(\d+)\s*个模型$/,
    translate: (m, locale) =>
      locale === 'zh-TW'
        ? `單一通道最多設定 ${m[1]} 個模型`
        : `At most ${m[1]} models per provider`,
  },
  {
    pattern: /^最多配置\s*(\d+)\s*个渠道$/,
    translate: (m, locale) =>
      locale === 'zh-TW' ? `最多設定 ${m[1]} 個通道` : `At most ${m[1]} providers allowed`,
  },
  {
    pattern: /^最多填写\s*(\d+)\s*项$/,
    translate: (m, locale) =>
      locale === 'zh-TW' ? `最多填寫 ${m[1]} 項` : `At most ${m[1]} items allowed`,
  },
  {
    pattern: /^一次最多\s*(\d+)\s*项$/,
    translate: (m, locale) =>
      locale === 'zh-TW' ? `一次最多 ${m[1]} 項` : `At most ${m[1]} items per request`,
  },
  {
    pattern: /^(.+?)最多\s*(\d+)\s*(个|项)$/,
    translate: (m, locale) => {
      const field = m[1]!
      const n = m[2]!
      if (locale === 'zh-TW') {
        return `${fieldText(field, locale)}最多 ${n} ${m[3] === '个' ? '個' : '項'}`
      }
      const enField = field === '主题标签' ? 'Topics' : fieldText(field, locale)
      return `${enField} can have at most ${n} items`
    },
  },
  {
    pattern: /^归并后正文超过\s*(\d+)\s*字符上限$/,
    translate: (m, locale) =>
      locale === 'zh-TW'
        ? `歸併後正文超過 ${m[1]} 字元上限`
        : `Merged content exceeds the ${m[1]}-character limit`,
  },
  {
    pattern: /^(.+?)不能为空$/,
    translate: (m, locale) =>
      locale === 'zh-TW'
        ? `${fieldText(m[1]!, locale)}不可為空`
        : `${fieldText(m[1]!, locale)} cannot be empty`,
  },
  {
    pattern: /^(.+?)不能含控制字符$/,
    translate: (m, locale) =>
      locale === 'zh-TW'
        ? `${fieldText(m[1]!, locale)}不可包含控制字元`
        : `${fieldText(m[1]!, locale)} cannot contain control characters`,
  },
  {
    pattern: /^请填写\s*(.+)$/,
    translate: (m, locale) => {
      const label = fieldText(m[1]!, locale, true)
      if (locale === 'zh-TW') {
        const space = /^[A-Za-z0-9]/.test(label) ? ' ' : ''
        return `請填寫${space}${label}`
      }
      return `Please enter ${label}`
    },
  },
  {
    pattern: /^未找到小节「(.+)」$/,
    translate: (m, locale) =>
      locale === 'zh-TW' ? `找不到小節「${m[1]}」` : `Section "${m[1]}" not found`,
  },
  {
    pattern: /^小节「(.+)」存在\s*(\d+)\s*处歧义匹配，无法唯一定位$/,
    translate: (m, locale) =>
      locale === 'zh-TW'
        ? `小節「${m[1]}」存在 ${m[2]} 處歧義符合，無法唯一定位`
        : `Section "${m[1]}" matched ${m[2]} headings ambiguously`,
  },
  {
    pattern: /^补丁破坏或移除了小节「(.+)」的二级标题行$/,
    translate: (m, locale) =>
      locale === 'zh-TW'
        ? `修補破壞或移除了小節「${m[1]}」的二級標題行`
        : `Patch altered or removed the level-2 heading for section "${m[1]}"`,
  },
  {
    pattern: /^待替换片段在(.+)中出现多处，无法唯一定位$/,
    translate: (m, locale) =>
      locale === 'zh-TW'
        ? `待替換片段在${localizeScope(m[1]!, locale)}中出現多處，無法唯一定位`
        : `Text to replace appears multiple times in ${localizeScope(m[1]!, locale)}`,
  },
  {
    pattern: /^未在(.+)中找到待替换片段$/,
    translate: (m, locale) =>
      locale === 'zh-TW'
        ? `未在${localizeScope(m[1]!, locale)}中找到待替換片段`
        : `Text to replace was not found in ${localizeScope(m[1]!, locale)}`,
  },
  {
    pattern: /^待替换片段在(.+)中存在多处匹配$/,
    translate: (m, locale) =>
      locale === 'zh-TW'
        ? `待替換片段在${localizeScope(m[1]!, locale)}中存在多處符合`
        : `Text to replace matched multiple locations in ${localizeScope(m[1]!, locale)}`,
  },
]

function localizeZodBuiltinToZhTW(message: string): string | null {
  if (message === 'Invalid input') return '輸入格式不正確'
  if (message === 'Invalid UUID') return '無效的 UUID'
  if (message === 'Invalid ISO datetime') return '無效的 ISO 日期時間格式'

  const expectedReceived = /^Invalid input: expected ([a-z]+), received ([a-z]+)$/.exec(message)
  if (expectedReceived) {
    const exp = ZOD_TYPE_LABELS_TW[expectedReceived[1]!] ?? expectedReceived[1]!
    const rec = ZOD_TYPE_LABELS_TW[expectedReceived[2]!] ?? expectedReceived[2]!
    return `輸入格式不正確：預期為 ${exp}，實際為 ${rec}`
  }

  const expectedLiteral = /^Invalid input: expected (.+)$/.exec(message)
  if (expectedLiteral) {
    return `輸入格式不正確：預期為 ${expectedLiteral[1]}`
  }

  const tooSmall =
    /^Too small: expected (string|array|number|int) to (?:have|be) >(=?)(-?\d+(?:\.\d+)?)(?: (characters|items))?$/.exec(
      message,
    )
  if (tooSmall) {
    const kind = tooSmall[1]!
    const num = tooSmall[3]!
    if (kind === 'string') return `長度過短：至少需要 ${num} 個字元`
    if (kind === 'array') return `數量過少：至少需要 ${num} 項`
    return `數值過小：不可小於 ${num}`
  }

  const tooBig =
    /^Too big: expected (string|array|number|int) to (?:have|be) <(=?)(-?\d+(?:\.\d+)?)(?: (characters|items))?$/.exec(
      message,
    )
  if (tooBig) {
    const kind = tooBig[1]!
    const num = tooBig[3]!
    if (kind === 'string') return `長度過長：最多 ${num} 個字元`
    if (kind === 'array') return `數量過多：最多 ${num} 項`
    return `數值過大：不可大於 ${num}`
  }

  const invalidOption = /^Invalid option: expected one of (.+)$/.exec(message)
  if (invalidOption) {
    return `選項不合法：應為 ${invalidOption[1]} 之一`
  }

  const unrecKey = /^Unrecognized keys?: (.+)$/.exec(message)
  if (unrecKey) {
    return `包含無法識別的欄位：${unrecKey[1]}`
  }

  const patternMismatch = /^Invalid string: must match pattern (.+)$/.exec(message)
  if (patternMismatch) {
    return `格式不正確：須符合規則 ${patternMismatch[1]}`
  }

  const discriminator = /^Invalid discriminator value\. Expected (.+)$/.exec(message)
  if (discriminator) {
    return `類型值不合法：預期為 ${discriminator[1]}`
  }

  return null
}

// 将契约 Zod 校验文案（含参数化消息与常见 Zod 内置错误）本地化到目标语言；zh-CN 保持原文
export function localizeContractMessage(message: string, locale: Locale): string {
  if (locale === 'zh-CN') return message

  const exact = EXACT_CONTRACT_MESSAGES[message]
  if (exact) return locale === 'zh-TW' ? exact[0] : exact[1]

  for (const rule of PARAMETERIZED_TRANSLATORS) {
    const match = rule.pattern.exec(message)
    if (match) return rule.translate(match, locale)
  }

  if (locale === 'zh-TW') {
    const builtin = localizeZodBuiltinToZhTW(message)
    if (builtin) return builtin
  }

  return message
}

const FALLBACK_ISSUE_MESSAGES: Readonly<Record<Locale, string>> = {
  'zh-CN': '请求格式错误',
  'zh-TW': '請求格式錯誤',
  en: 'Invalid request format',
}

// 格式化首条 Zod 校验错误，按语言使用全角/半角冒号并本地化消息体
export function formatFirstIssue(
  error: { issues: { path: PropertyKey[]; message: string }[] },
  locale: Locale = DEFAULT_LOCALE,
): string {
  const issue = error.issues[0]
  if (!issue) return FALLBACK_ISSUE_MESSAGES[locale]
  const sep = locale === 'en' ? ': ' : '：'
  const where = issue.path.length ? `${issue.path.map(String).join('.')}${sep}` : ''
  return `${where}${localizeContractMessage(issue.message, locale)}`
}
