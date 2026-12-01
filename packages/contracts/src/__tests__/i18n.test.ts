import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import {
  AllowedRealms,
  ChangePasswordRequest,
  CreateCredentialRequest,
  CREDENTIAL_KINDS,
  CREDENTIAL_TEMPLATES,
  CredentialContentReplacement,
  CredentialFieldLabel,
  CredentialFieldMetaList,
  CredentialFieldName,
  CredentialLabel,
  CredentialSecretValue,
  CredentialSlug,
  DatabaseConnection,
  DatabaseIdentifier,
  DEFAULT_LOCALE,
  DeviceAuthorizeRequest,
  DeviceUserCode,
  DisplayName,
  DREAM_KINDS,
  EntryContent,
  EntryPatchInput,
  EntrySummary,
  EntryTitle,
  ExportDataRequest,
  ExportPassphrase,
  ExtractCredentialRequest,
  formatBuildInfoText,
  formatFirstIssue,
  getCredentialFieldLabel,
  getCredentialKindLabel,
  getDreamKindName,
  getHygieneFixLabel,
  HYGIENE_SWEEP_FIX_KINDS,
  ImportSource,
  KeyName,
  KiokuExportBundle,
  lintEntryHygiene,
  LOCALE_NATIVE_NAMES,
  LOCALE_PREFERENCES,
  LocaleSchema,
  LocaleSettingsResponse,
  localizeContractMessage,
  LoreBackupUpload,
  MeResponse,
  ModelPricingRule,
  ModelProviderInput,
  NewEntryTitle,
  normalizeLocale,
  parseAcceptLanguage,
  Password,
  resolveBrowserLocale,
  ResolveCredentialsRequest,
  RevealCredentialRequest,
  ReviseSuggestionRequest,
  SceneSlug,
  SceneSlugList,
  SetupCode,
  SetupRequest,
  SetupStatusResponse,
  ShortId,
  SUPPORTED_LOCALES,
  TestModelRequest,
  TopicList,
  TopicTag,
  UpdateEntryRequest,
  UpdateLocaleSettingsRequest,
  UpdateModelsSettingsRequest,
  Username,
  WhoAmIResponse,
} from '../index'

const HAS_CJK_RE = /[\u4e00-\u9fff]/

describe('语言常量与归一化', () => {
  it('导出受支持语言、默认语言、偏好枚举与原生名称', () => {
    expect(SUPPORTED_LOCALES).toEqual(['zh-CN', 'zh-TW', 'en'])
    expect(DEFAULT_LOCALE).toBe('zh-CN')
    expect(LOCALE_PREFERENCES).toEqual(['system', 'zh-CN', 'zh-TW', 'en'])
    expect(LOCALE_NATIVE_NAMES).toEqual({
      'zh-CN': '简体中文',
      'zh-TW': '繁體中文',
      en: 'English',
    })
    expect(LocaleSchema.parse('zh-CN')).toBe('zh-CN')
    expect(LocaleSchema.parse('zh-TW')).toBe('zh-TW')
    expect(LocaleSchema.parse('en')).toBe('en')
    expect(LocaleSchema.safeParse('ja').success).toBe(false)
  })

  it('normalizeLocale 正确处理 BCP-47、POSIX 编码后缀与繁简变体', () => {
    for (const raw of [
      'zh-TW',
      'zh_TW',
      'zh_TW.UTF-8',
      'zh-tw',
      'zh-HK',
      'zh_HK.utf8',
      'zh-MO',
      'zh-Hant',
      'zh-Hant-TW',
      'zh-Hant-HK',
      'zh_Hant_US@traditional',
    ]) {
      expect(normalizeLocale(raw), raw).toBe('zh-TW')
    }

    for (const raw of [
      'zh',
      'zh-CN',
      'zh_CN.UTF-8',
      'zh-SG',
      'zh-Hans',
      'zh-Hans-CN',
      'zh-Hans-SG',
      '  ZH_CN.utf-8@pinyin  ',
    ]) {
      expect(normalizeLocale(raw), raw).toBe('zh-CN')
    }

    for (const raw of ['en', 'EN', 'en-US', 'en_US.UTF-8', 'en-GB', 'en-AU@euro']) {
      expect(normalizeLocale(raw), raw).toBe('en')
    }

    for (const raw of [
      null,
      undefined,
      '',
      '   ',
      'auto',
      'system',
      'C',
      'C.UTF-8',
      'POSIX',
      'ja',
      'ja-JP',
      'ko-KR',
      'fr-FR',
    ]) {
      expect(normalizeLocale(raw), String(raw)).toBeNull()
    }
  })

  it('parseAcceptLanguage 按 RFC 9110 q 权重降序解析', () => {
    expect(parseAcceptLanguage('en-US,en;q=0.9,zh-CN;q=0.8')).toBe('en')
    expect(parseAcceptLanguage('ja-JP,ja;q=0.9,zh-TW;q=0.8,en;q=0.7')).toBe('zh-TW')
    expect(parseAcceptLanguage('zh-CN;q=0.5,en;q=0.9')).toBe('en')
    expect(parseAcceptLanguage('zh-HK;q=0.9,zh-CN;q=0.9')).toBe('zh-TW')
    expect(parseAcceptLanguage('en;q=0,zh-CN;q=0.5')).toBe('zh-CN')
    expect(parseAcceptLanguage('*,ja;q=0.8')).toBeNull()
    expect(parseAcceptLanguage('en;q=invalid,zh-TW;q=0.6')).toBe('zh-TW')
    expect(parseAcceptLanguage('')).toBeNull()
    expect(parseAcceptLanguage(null)).toBeNull()
  })

  it('resolveBrowserLocale 按顺序匹配浏览器语言并按约定回退', () => {
    expect(resolveBrowserLocale(['ja-JP', 'zh-HK', 'en-US'])).toBe('zh-TW')
    expect(resolveBrowserLocale(['zh-CN', 'en-US'])).toBe('zh-CN')
    expect(resolveBrowserLocale(['fr-FR', 'de-DE'])).toBe('en')
    expect(resolveBrowserLocale(['fr-FR'], 'zh-CN')).toBe('zh-CN')
    expect(resolveBrowserLocale(undefined)).toBe('en')
  })
})

describe('契约枚举标签多语映射', () => {
  it('覆盖全部整理建议类型、凭据模板类型/字段与结构检查修复项', () => {
    for (const kind of DREAM_KINDS) {
      const zhCN = getDreamKindName(kind, 'zh-CN')
      const zhTW = getDreamKindName(kind, 'zh-TW')
      const en = getDreamKindName(kind, 'en')
      expect(zhCN.length).toBeGreaterThan(0)
      expect(zhTW.length).toBeGreaterThan(0)
      expect(en.length).toBeGreaterThan(0)
      expect(HAS_CJK_RE.test(en), `dream kind ${kind}`).toBe(false)
    }

    for (const kind of CREDENTIAL_KINDS) {
      expect(getCredentialKindLabel(kind, 'zh-CN')).toBe(CREDENTIAL_TEMPLATES[kind].label)
      expect(getCredentialKindLabel(kind, 'zh-TW').length).toBeGreaterThan(0)
      const enKind = getCredentialKindLabel(kind, 'en')
      expect(enKind.length).toBeGreaterThan(0)
      expect(HAS_CJK_RE.test(enKind), `cred kind ${kind}`).toBe(false)

      for (const field of CREDENTIAL_TEMPLATES[kind].fields) {
        expect(getCredentialFieldLabel(kind, field.name, 'zh-CN')).toBe(field.label)
        expect(getCredentialFieldLabel(kind, field.name, 'zh-TW').length).toBeGreaterThan(0)
        const enField = getCredentialFieldLabel(kind, field.name, 'en')
        expect(enField.length).toBeGreaterThan(0)
        expect(HAS_CJK_RE.test(enField), `cred field ${kind}.${field.name}`).toBe(false)
      }
      expect(getCredentialFieldLabel(kind, 'custom_extra', 'en')).toBe('custom_extra')
    }

    for (const kind of HYGIENE_SWEEP_FIX_KINDS) {
      expect(getHygieneFixLabel(kind, 'zh-CN').length).toBeGreaterThan(0)
      expect(getHygieneFixLabel(kind, 'zh-TW').length).toBeGreaterThan(0)
      const enFix = getHygieneFixLabel(kind, 'en')
      expect(enFix.length).toBeGreaterThan(0)
      expect(HAS_CJK_RE.test(enFix), `hygiene fix ${kind}`).toBe(false)
    }
  })
})

describe('契约校验文案本地化与 formatFirstIssue', () => {
  const realSchemaFailures: [string, z.ZodType, unknown][] = [
    ['auth.Username', Username, '!'],
    ['auth.Password.min', Password, 'short'],
    ['auth.Password.max', Password, 'a'.repeat(300)],
    ['auth.DisplayName.min', DisplayName, ''],
    ['auth.DisplayName.max', DisplayName, 'a'.repeat(100)],
    ['auth.DisplayName.ctrl', DisplayName, 'a\u0000b'],
    ['auth.KeyName.min', KeyName, ''],
    ['auth.KeyName.max', KeyName, 'a'.repeat(100)],
    ['auth.KeyName.ctrl', KeyName, 'a\u0000b'],
    [
      'auth.ChangePassword',
      ChangePasswordRequest,
      { currentPassword: '', newPassword: 'abcdefghij' },
    ],
    ['auth.AllowedRealms', AllowedRealms, Array.from({ length: 40 }, (_, i) => `r${i}`)],
    ['cred.Slug', CredentialSlug, 'BAD!'],
    ['cred.FieldName', CredentialFieldName, 'BAD!'],
    ['cred.Label.min', CredentialLabel, ''],
    ['cred.Label.max', CredentialLabel, 'a'.repeat(80)],
    ['cred.Label.ctrl', CredentialLabel, 'a\u0000'],
    ['cred.FieldLabel.min', CredentialFieldLabel, ''],
    ['cred.FieldLabel.max', CredentialFieldLabel, 'a'.repeat(80)],
    ['cred.FieldLabel.ctrl', CredentialFieldLabel, 'a\u0000'],
    ['cred.SecretValue.min', CredentialSecretValue, ''],
    ['cred.SecretValue.max', CredentialSecretValue, 'a'.repeat(20_000)],
    [
      'cred.FieldMeta.dup',
      CredentialFieldMetaList,
      [
        { name: 'a', secret: true },
        { name: 'a', secret: false },
      ],
    ],
    ['cred.Create.empty', CreateCredentialRequest, { slug: 'my-cred', label: 'My Cred' }],
    ['cred.Reveal.both', RevealCredentialRequest, { scope: 'all', field: 'token' }],
    ['cred.Resolve.empty', ResolveCredentialsRequest, { refs: [] }],
    [
      'cred.Resolve.dup',
      ResolveCredentialsRequest,
      { refs: [{ identifier: 'a' }, { identifier: 'a' }] },
    ],
    ['device.UserCode', DeviceUserCode, '1234'],
    ['device.Auth.xor', DeviceAuthorizeRequest, {}],
    [
      'device.Auth.dup',
      DeviceAuthorizeRequest,
      { platforms: [{ runtimeFamily: 'codex' }, { runtimeFamily: 'codex' }] },
    ],
    ['dream.Revise.min', ReviseSuggestionRequest, { instruction: '' }],
    ['dream.Revise.max', ReviseSuggestionRequest, { instruction: 'a'.repeat(600) }],
    [
      'dream.CredReplace.range',
      CredentialContentReplacement,
      { start: 5, end: 5, placeholder: '{{cred:db}}' },
    ],
    [
      'dream.CredReplace.placeholder',
      CredentialContentReplacement,
      { start: 0, end: 5, placeholder: 'not-a-placeholder' },
    ],
    [
      'dream.ExtractCred.slug',
      ExtractCredentialRequest,
      {
        mode: 'create',
        label: 'Prod DB',
        fields: { value: 'abc12345' },
        replacements: [{ start: 0, end: 8, placeholder: '{{cred:prod-db}}' }],
      },
    ],
    [
      'dream.ExtractCred.credId',
      ExtractCredentialRequest,
      {
        mode: 'update',
        fields: { value: 'abc12345' },
        replacements: [{ start: 0, end: 8, placeholder: '{{cred:prod-db}}' }],
      },
    ],
    [
      'dream.ExtractCred.overlap',
      ExtractCredentialRequest,
      {
        mode: 'update',
        credentialId: '00000000-0000-4000-8000-000000000001',
        fields: { value: 'abc12345' },
        replacements: [
          { start: 0, end: 10, placeholder: '{{cred:prod-db}}' },
          { start: 5, end: 12, placeholder: '{{cred:prod-db#password}}' },
        ],
      },
    ],
    [
      'dream.ExtractCred.emptyReplacements',
      ExtractCredentialRequest,
      {
        mode: 'create',
        slug: 'prod-db',
        label: 'Prod DB',
        fields: { value: 'abc12345' },
        replacements: [],
      },
    ],
    ['entries.SceneSlug.regex', SceneSlug, 'BAD TAG!'],
    ['entries.SceneSlugList.max', SceneSlugList, Array.from({ length: 20 }, (_, i) => `s${i}`)],
    ['entries.TopicTag.min', TopicTag, ''],
    ['entries.TopicTag.max', TopicTag, 'a'.repeat(80)],
    ['entries.TopicTag.ws', TopicTag, 'a b'],
    ['entries.TopicTag.cred', TopicTag, '{{cred:foo}}'],
    ['entries.TopicList.max', TopicList, Array.from({ length: 40 }, (_, i) => `t${i}`)],
    ['entries.Title.min', EntryTitle, ''],
    ['entries.Title.max', EntryTitle, 'a'.repeat(250)],
    ['entries.Title.ctrl', EntryTitle, 'a\u0000'],
    ['entries.Title.cred', EntryTitle, 'use {{cred:db}}'],
    ['entries.NewTitle.max', NewEntryTitle, 'a'.repeat(100)],
    ['entries.Summary.max', EntrySummary, 'a'.repeat(400)],
    ['entries.Content.min', EntryContent, ''],
    ['entries.Content.max', EntryContent, 'a'.repeat(120_000)],
    ['entries.Patch.replace', EntryPatchInput, { kind: 'replace', oldText: '', newText: 'x' }],
    [
      'entries.Update.both',
      UpdateEntryRequest,
      { content: 'a', patch: { kind: 'append', text: 'b' } },
    ],
    ['links.ShortId', ShortId, 'bad-id'],
    [
      'modelUsage.Pricing.min',
      ModelPricingRule,
      { modelKind: 'chat_llm', model: '', currency: 'USD', inputPerMillion: 1 },
    ],
    [
      'settings.Provider.url',
      ModelProviderInput,
      { id: 'prov-a', name: 'Provider A', baseUrl: 'ftp://example.com', models: [] },
    ],
    [
      'settings.Provider.dupModels',
      ModelProviderInput,
      {
        id: 'prov-a',
        name: 'Provider A',
        baseUrl: 'https://example.com',
        models: [
          { id: 'm1', kind: 'chat_llm', model: 'gpt' },
          { id: 'm1', kind: 'chat_llm', model: 'gpt' },
        ],
      },
    ],
    [
      'settings.UpdateModels.dupProviders',
      UpdateModelsSettingsRequest,
      {
        providers: [
          { id: 'prov-a', name: 'Provider A', baseUrl: 'https://example.com', models: [] },
          { id: 'prov-a', name: 'Provider B', baseUrl: 'https://example.com', models: [] },
        ],
      },
    ],
    [
      'settings.TestModel.savedKey',
      TestModelRequest,
      { kind: 'chat_llm', baseUrl: 'https://example.com', model: 'm', useSavedKey: true },
    ],
    ['setup.Code.min', SetupCode, ''],
    ['setup.Identifier', DatabaseIdentifier, '1bad'],
    [
      'setup.Conn.port',
      DatabaseConnection,
      {
        host: '127.0.0.1',
        port: 0,
        database: 'kioku',
        username: 'kioku',
        password: '',
        ssl: 'disable',
      },
    ],
    ['transfer.Passphrase.min', ExportPassphrase, 'short'],
    [
      'transfer.Export.mdCreds',
      ExportDataRequest,
      { format: 'markdown', includeCredentials: true, passphrase: 'long-passphrase' },
    ],
    [
      'transfer.KiokuBundle.format',
      KiokuExportBundle,
      { format: 'wrong', exportedAt: '', count: 0, entries: [] },
    ],
    [
      'transfer.LoreBackup.format',
      LoreBackupUpload,
      {
        format: 'wrong',
        created_at: '',
        tables: { nodes: [], memories: [], edges: [], paths: [], glossary_keywords: [] },
      },
    ],
    ['transfer.ImportLoreUrl', ImportSource, { kind: 'lore-url', url: '' }],
  ]

  it('所有契约 Zod 校验失败消息均能干净翻译为繁中与英文且英文无残留中文', () => {
    for (const [name, schema, sample] of realSchemaFailures) {
      const parsed = schema.safeParse(sample)
      expect(parsed.success, `${name} should fail`).toBe(false)
      if (parsed.success) continue
      const rawMsg = parsed.error.issues[0]!.message

      expect(localizeContractMessage(rawMsg, 'zh-CN'), `${name} zh-CN`).toBe(rawMsg)

      const tw = localizeContractMessage(rawMsg, 'zh-TW')
      expect(tw.length, `${name} zh-TW`).toBeGreaterThan(0)

      const en = localizeContractMessage(rawMsg, 'en')
      expect(en.length, `${name} en`).toBeGreaterThan(0)
      expect(HAS_CJK_RE.test(en), `${name} en still has CJK: "${rawMsg}" -> "${en}"`).toBe(false)
    }
  })

  it('支持通用参数化规则与常见 Zod 内置错误翻译', () => {
    expect(localizeContractMessage('最多 12 个字符', 'zh-TW')).toBe('最多 12 個字元')
    expect(localizeContractMessage('最多 12 个字符', 'en')).toBe('At most 12 characters')
    expect(localizeContractMessage('至少 6 个字符', 'zh-TW')).toBe('至少 6 個字元')
    expect(localizeContractMessage('至少 6 个字符', 'en')).toBe('At least 6 characters')
    expect(localizeContractMessage('不能超过 20 条', 'zh-TW')).toBe('不可超過 20 條')
    expect(localizeContractMessage('不能超过 20 条', 'en')).toBe('Cannot exceed 20 items')
    expect(localizeContractMessage('不能超过 500 个字符', 'en')).toBe(
      'Cannot exceed 500 characters',
    )

    expect(localizeContractMessage('Invalid UUID', 'zh-TW')).toBe('無效的 UUID')
    expect(localizeContractMessage('Invalid UUID', 'en')).toBe('Invalid UUID')
    expect(localizeContractMessage('Invalid ISO datetime', 'zh-TW')).toBe('無效的 ISO 日期時間格式')
    expect(
      localizeContractMessage('Invalid input: expected string, received number', 'zh-TW'),
    ).toBe('輸入格式不正確：預期為 字串，實際為 數字')
    expect(
      localizeContractMessage('Too small: expected string to have >=3 characters', 'zh-TW'),
    ).toBe('長度過短：至少需要 3 個字元')
    expect(localizeContractMessage('Too big: expected array to have <=5 items', 'zh-TW')).toBe(
      '數量過多：最多 5 項',
    )
    expect(localizeContractMessage('Unrecognized key: "extra"', 'zh-TW')).toBe(
      '包含無法識別的欄位："extra"',
    )
  })

  it('formatFirstIssue 按语言选择分隔符并本地化兜底提示', () => {
    const err = { issues: [{ path: ['user', 'name'], message: '名称不能为空' }] }
    expect(formatFirstIssue(err)).toBe('user.name：名称不能为空')
    expect(formatFirstIssue(err, 'zh-CN')).toBe('user.name：名称不能为空')
    expect(formatFirstIssue(err, 'zh-TW')).toBe('user.name：名稱不可為空')
    expect(formatFirstIssue(err, 'en')).toBe('user.name: Name cannot be empty')

    const empty = { issues: [] }
    expect(formatFirstIssue(empty, 'zh-CN')).toBe('请求格式错误')
    expect(formatFirstIssue(empty, 'zh-TW')).toBe('請求格式錯誤')
    expect(formatFirstIssue(empty, 'en')).toBe('Invalid request format')
  })
})

describe('增量 locale 契约字段向后兼容', () => {
  it('LocaleSettingsResponse 与 UpdateLocaleSettingsRequest 校验受支持语言', () => {
    expect(LocaleSettingsResponse.parse({ locale: 'en' })).toEqual({ locale: 'en' })
    expect(UpdateLocaleSettingsRequest.parse({ locale: 'zh-TW' })).toEqual({ locale: 'zh-TW' })
    expect(UpdateLocaleSettingsRequest.safeParse({ locale: 'fr' }).success).toBe(false)
  })

  it('MeResponse、SetupStatusResponse、SetupRequest 与 WhoAmIResponse 可选携带 locale', () => {
    const baseMe = {
      id: '11111111-1111-4111-8111-111111111111',
      username: 'owner',
      displayName: 'Owner',
      hasMasterKey: true,
      hasEmbeddingModel: false,
      hasChatModel: false,
      version: '1.0.0',
    }
    expect(MeResponse.parse(baseMe).locale).toBeUndefined()
    expect(MeResponse.parse({ ...baseMe, locale: 'en' }).locale).toBe('en')

    const baseStatus = {
      needsSetup: false,
      database: { state: 'ready', source: 'env', failure: null, summary: null },
      masterKey: true,
    }
    expect(SetupStatusResponse.parse(baseStatus).locale).toBeUndefined()
    expect(SetupStatusResponse.parse({ ...baseStatus, locale: 'zh-TW' }).locale).toBe('zh-TW')

    expect(
      SetupRequest.parse({
        setupCode: 'abc',
        username: 'owner',
        displayName: 'Owner',
        password: 'correct horse battery',
        locale: 'en',
      }).locale,
    ).toBe('en')

    const baseWhoami = {
      accountName: 'Owner',
      key: {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Mac',
        prefix: 'kioku_abc',
        runtimeFamily: 'codex',
        envs: [],
        allowedRealms: null,
        canWrite: true,
        canResolveCredentials: false,
      },
      client: { slug: 'codex', name: 'Mac', runtimeFamily: 'codex' },
    }
    expect(WhoAmIResponse.parse(baseWhoami).locale).toBeUndefined()
    expect(WhoAmIResponse.parse({ ...baseWhoami, locale: 'zh-CN' }).locale).toBe('zh-CN')
  })

  it('lintEntryHygiene 按语言返回全部 11 类告警且英文不含汉字', () => {
    const noisyTitle =
      '主机分工与部署偏好（2026-10-21 迁移至新节点；2026-10-30 调整编排与网络结构）'
    const noisyInput = {
      title: noisyTitle,
      content: [
        `# ${noisyTitle}`,
        '',
        '## 变更记录',
        '- 2026-10-01 初始建立',
        '- 2026-10-15 调整结构',
        '- 2026-10-21 完成迁移，参见 infra://hosts/db',
        '详情'.repeat(800),
        'Glossary keywords: host, docker',
      ].join('\n'),
      summary: '',
      bootMode: 'full' as const,
      topics: ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9'],
      isUpdate: true,
      contentChanged: true,
      changeSummary: '',
      previousContent: `[[m-234abc]] {{cred:prod-db}} ${'y'.repeat(6000)}`,
    }

    const zhCN = lintEntryHygiene(noisyInput, 'zh-CN')
    const zhTW = lintEntryHygiene(noisyInput, 'zh-TW')
    const en = lintEntryHygiene(noisyInput, 'en')
    expect(zhCN.length).toBe(11)
    expect(zhTW.map((w) => w.code)).toEqual(zhCN.map((w) => w.code))
    expect(en.map((w) => w.code)).toEqual(zhCN.map((w) => w.code))
    for (const w of en) {
      expect(HAS_CJK_RE.test(w.message), `hygiene ${w.code}`).toBe(false)
    }

    const indexEn = lintEntryHygiene({ title: 'Guide', content: 'Body', bootMode: 'index' }, 'en')
    expect(indexEn.some((w) => w.code === 'pinned_missing_summary')).toBe(true)
    expect(HAS_CJK_RE.test(indexEn[0]!.message)).toBe(false)
  })

  it('formatBuildInfoText 与 SecretMatch 标签支持三语本地化', () => {
    const info = { version: '1.2.0', commit: 'abcdef123456', builtAt: '2026-12-01T00:00:00Z' }
    expect(formatBuildInfoText(info, 'zh-CN')).toContain('提交：abcdef123456')
    expect(formatBuildInfoText(info, 'zh-CN')).toContain('构建时间：2026-12-01T00:00:00Z')
    expect(formatBuildInfoText(info, 'zh-TW')).toContain('建置時間：2026-12-01T00:00:00Z')
    const enInfo = formatBuildInfoText(info, 'en')
    expect(enInfo).toContain('Commit: abcdef123456')
    expect(enInfo).toContain('Built: 2026-12-01T00:00:00Z')
    expect(HAS_CJK_RE.test(enInfo)).toBe(false)

    for (const label of [
      '私钥块',
      'AWS 访问凭证',
      'GitHub 令牌',
      'Slack 令牌',
      'OpenAI / 服务密钥',
      'Anthropic 密钥',
      'Kioku 访问密钥',
      '数据库连接串',
      'Bearer JWT 令牌',
    ]) {
      const enLabel = localizeContractMessage(label, 'en')
      const twLabel = localizeContractMessage(label, 'zh-TW')
      expect(enLabel).not.toBe(label)
      expect(HAS_CJK_RE.test(enLabel), `secret label ${label}`).toBe(false)
      expect(twLabel.length).toBeGreaterThan(0)
    }
  })
})
