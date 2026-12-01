import {
  analyzeSecretsInContent,
  ExtractCredentialRequest,
  type CredentialMeta,
  type DreamSecretWarning,
  type DreamSuggestionView,
  type ExtractCredentialResponse,
  type SecretMatch,
} from '@kioku/contracts'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSSRApp, h, nextTick, type Component, type SetupContext } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

const toastAddMock = vi.fn()

vi.mock('@nuxt/ui/composables', () => ({
  useToast: () => ({ add: toastAddMock }),
}))

import { api } from '../api/endpoints'
import DreamSuggestionCard from '../components/DreamSuggestionCard.vue'
import SecretAlertBox from '../components/SecretAlertBox.vue'
import SecretWarningList from '../components/SecretWarningList.vue'
import SingleTidyDrawer from '../components/SingleTidyDrawer.vue'
import TypedCredentialCaptureModal, {
  type TypedCredentialCaptureCompletedPayload,
} from '../components/TypedCredentialCaptureModal.vue'
import TypedCredentialFieldsList from '../components/TypedCredentialFieldsList.vue'
import TypedCredentialPreview from '../components/TypedCredentialPreview.vue'
import { SLOT_CHOICE_NEW, type CaptureAssignRow } from '../components/typedCredentialCaptureModel'
import DiffViewer from '../components/ui/DiffViewer.vue'
import { resolveNextSuggestionCaptureStep } from '../composables/useWarningCaptureQueue'
import { setLocalePreference, syncLocaleFromStorage } from '../i18n'
import { dreamKindIcons, dreamKindLabels } from '../labels'
import {
  computeSuggestionIntegrity,
  isHighRiskSuggestion,
  isSafeForBatchSuggestion,
  ORGANIZE_KIND_ORDER,
  suggestionRiskLevel,
} from '../organize'
import { recommendCredentialAction } from '../utils/credentialRecommend'

async function renderWithRouter(comp: Component, props: Record<string, unknown> = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      { path: '/memories', name: 'memories', component: { render: () => null } },
    ],
  })
  await router.push('/')
  await router.isReady()
  const app = createSSRApp({ render: () => h(comp as never, props as never) })
  app.use(router)
  app.use(VueQueryPlugin, { queryClient: new QueryClient() })
  const ctx: { teleports?: Record<string, string> } = {}
  const html = await renderToString(app, ctx)
  const teleportHtml = Object.values(ctx.teleports ?? {}).join('\n')
  return { html, fullHtml: `${html}\n${teleportHtml}` }
}

function makeCred(overrides: Partial<CredentialMeta> = {}): CredentialMeta {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'prod-db',
    label: '生产主库',
    description: null,
    kind: 'secret',
    primaryField: 'url',
    fieldMeta: [
      { name: 'url', label: '连接串', secret: true },
      { name: 'host', label: '主机', secret: false },
    ],
    allowedRealms: ['work'],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

function makeExtractSuggestion(overrides: Partial<DreamSuggestionView> = {}): DreamSuggestionView {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    kind: 'extract_credential',
    entryIds: ['33333333-3333-4333-8333-333333333333'],
    entryVersions: [2],
    keepId: null,
    entries: [],
    proposedTitle: null,
    proposedContent: null,
    proposedDisclosure: null,
    proposedTopics: null,
    proposedEnvs: null,
    proposedRealms: null,
    proposedProjects: null,
    proposedRuntimes: null,
    secretWarnings: [
      {
        label: 'GitHub 令牌',
        credentialKind: 'api',
        suggestedSlug: 'github-token',
        lineStart: 3,
        lineEnd: 3,
        maskedSnippet: 'ghp_12…90ab',
        source: 'deterministic',
      },
    ],
    reason: '正文含疑似明文凭据',
    status: 'pending',
    createdAt: '2026-11-01T00:00:00.000Z',
    decidedAt: null,
    ...overrides,
  }
}

async function runModalSetup(
  props: Record<string, unknown>,
  onEmit?: (event: string, payload: unknown) => void,
) {
  const setupFn = (
    TypedCredentialCaptureModal as unknown as {
      setup: (p: Record<string, unknown>, ctx: SetupContext) => Record<string, unknown>
    }
  ).setup
  let state: Record<string, unknown> = {}
  const app = createSSRApp({
    setup() {
      state = setupFn(props, {
        attrs: {},
        slots: {},
        emit: (event: string, payload: unknown) => onEmit?.(event, payload),
        expose: () => {},
      } as unknown as SetupContext)
      return () => h('div')
    },
  })
  app.use(VueQueryPlugin, { queryClient: new QueryClient() })
  await renderToString(app)
  return state
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  toastAddMock.mockReset()
  syncLocaleFromStorage()
})

describe('凭据提取接口与建议风险分类', () => {
  it('extractSuggestionCredential 与 extractEntryCredential 调用正确端点并校验响应', async () => {
    const responsePayload: ExtractCredentialResponse = {
      credential: makeCred({ slug: 'github-token', primaryField: 'token' }),
      entryShortId: 'm-ab2345',
      entryVersion: 3,
      replacedContent: 'token: {{cred:github-token}}',
      autoApplied: true,
    }
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
      Response.json(responsePayload),
    )
    vi.stubGlobal('fetch', fetchMock)

    const body: ExtractCredentialRequest = {
      mode: 'create',
      slug: 'github-token',
      label: 'GitHub 令牌',
      fields: { token: 'ghp_1234567890abcdef1234567890abcdef1234' }, // gitleaks:allow
      replacements: [{ start: 7, end: 47, placeholder: '{{cred:github-token}}' }],
      warningIndex: 0,
    }

    const res1 = await api.extractSuggestionCredential('sug-123', body)
    expect(res1.credential.slug).toBe('github-token')
    expect(res1.autoApplied).toBe(true)
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      '/v1/console/inbox/sug-123/extract-credential',
    )

    const res2 = await api.extractEntryCredential('m-ab2345', body)
    expect(res2.entryShortId).toBe('m-ab2345')
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      '/v1/console/entries/m-ab2345/extract-credential',
    )
  })

  it('extract_credential 类型在 labels 与 organize 中始终标记为高风险且不可批量应用', () => {
    expect(ORGANIZE_KIND_ORDER).toContain('extract_credential')
    expect(dreamKindIcons.extract_credential).toBeTruthy()
    expect(dreamKindLabels.extract_credential).toBe('提取凭据')

    setLocalePreference('en')
    expect(dreamKindLabels.extract_credential).toBe('Extract credential')
    setLocalePreference('zh-TW')
    expect(dreamKindLabels.extract_credential).toBe('提取憑證')
    setLocalePreference('zh-CN')

    const s = makeExtractSuggestion({ secretWarnings: [] })
    expect(computeSuggestionIntegrity(s)).toBeNull()
    expect(isHighRiskSuggestion(s)).toBe(true)
    expect(isSafeForBatchSuggestion(s)).toBe(false)
    expect(suggestionRiskLevel(s)).toBe('high')
  })
})

describe('DiffViewer.scrollToLine 行定位与折叠展开', () => {
  it('定位到被折叠的未改动行时自动展开省略段、容器内局部滚动并在 2600ms 后清除高亮', async () => {
    vi.useFakeTimers()
    const beforeLines = Array.from({ length: 24 }, (_, i) => `line ${i + 1}`)
    const afterLines = [...beforeLines]
    afterLines[0] = 'line 1 updated'
    afterLines[23] = 'line 24 updated'

    const { html } = await renderWithRouter(DiffViewer, {
      before: beforeLines.join('\n'),
      after: afterLines.join('\n'),
      context: 2,
    })
    expect(html).toContain('line 1')
    expect(html).toContain('updated')

    type DiffExposed = {
      scrollToLine: (line: number, preferredSide?: 'new' | 'old') => boolean
      highlightedLineIdx: { value: number | null }
      manualExpanded: { value: boolean }
      hasFoldableGaps: { value: boolean }
    }

    const setupFn = (
      DiffViewer as unknown as {
        setup: (p: Record<string, unknown>, ctx: SetupContext) => Record<string, unknown>
      }
    ).setup

    const scrollTo = vi.fn()
    const mockRow = {
      getBoundingClientRect: () => ({ top: 460, bottom: 484, height: 24 }),
    }
    const mockRoot = {
      clientWidth: 900,
      querySelector: vi.fn(() => mockRow),
    }
    const mockScroll = {
      scrollTop: 0,
      scrollHeight: 1200,
      clientHeight: 300,
      parentElement: null,
      getBoundingClientRect: () => ({ top: 100, bottom: 400, height: 300 }),
      scrollTo,
    }

    let capturedExpose: DiffExposed | null = null
    const Probe: Component = {
      props: (DiffViewer as unknown as { props: Record<string, unknown> }).props,
      setup(p: Record<string, unknown>, ctx: SetupContext) {
        const inner = setupFn(p, {
          ...ctx,
          expose: (obj: unknown) => {
            capturedExpose = obj as DiffExposed
          },
        } as unknown as SetupContext)
        ;(inner.rootRef as { value: unknown }).value = mockRoot
        ;(inner.scrollRef as { value: unknown }).value = mockScroll
        return () => h('div')
      },
    }
    const probeApp = createSSRApp({
      render: () =>
        h(Probe, {
          before: beforeLines.join('\n'),
          after: afterLines.join('\n'),
          context: 2,
          expandStep: 10,
          defaultLayout: 'unified',
          showToolbar: true,
          allowSplit: true,
          maxHeight: '300px',
          syncFocusOnScroll: false,
        }),
    })
    await renderToString(probeApp)

    expect(capturedExpose).not.toBeNull()
    expect(capturedExpose!.hasFoldableGaps.value).toBe(true)
    expect(capturedExpose!.manualExpanded.value).toBe(false)

    expect(capturedExpose!.scrollToLine(12, 'new')).toBe(true)
    expect(capturedExpose!.manualExpanded.value).toBe(true)
    expect(capturedExpose!.highlightedLineIdx.value).toBeTypeOf('number')

    await nextTick()
    expect(mockRoot.querySelector).toHaveBeenCalled()
    expect(scrollTo).toHaveBeenCalledWith({ top: 222, behavior: 'smooth' })

    vi.advanceTimersByTime(2600)
    expect(capturedExpose!.highlightedLineIdx.value).toBeNull()

    expect(capturedExpose!.scrollToLine(999)).toBe(false)
    expect(capturedExpose!.scrollToLine(0)).toBe(false)
  })
})

describe('SecretAlertBox 与 SecretWarningList 双行布局与安全边界', () => {
  const secretToken = 'ghp_1234567890abcdef1234567890abcdef1234' // gitleaks:allow
  const sampleContent = [
    '## 部署配置',
    '服务地址：https://api.acme.internal',
    `GitHub Token: ${secretToken}`,
    '备注：仅用于发布流水线',
  ].join('\n')

  it('SecretAlertBox 去除冗余类型徽章并保持双行摘要结构，兼容 legacy matches', async () => {
    const findings = analyzeSecretsInContent(sampleContent)
    expect(findings.length).toBeGreaterThanOrEqual(1)

    const { html } = await renderWithRouter(SecretAlertBox, {
      findings,
      canLocate: true,
    })
    expect(html).not.toContain('API 凭据')
    expect(html).toContain('GitHub 令牌')
    expect(html).toContain('第 3 行')
    expect(html).toContain('secret-match-snippet-row')
    expect(html).toContain('定位')
    expect(html).toContain('转为凭据')
    expect(html).not.toContain(secretToken)

    const legacyMatch: SecretMatch = {
      label: '私钥块',
      kind: 'ssh',
      start: 0,
      end: 27,
      match: '-----BEGIN PRIVATE KEY-----',
      suggestedField: 'private_key',
    }
    const { html: legacyHtml } = await renderWithRouter(SecretAlertBox, { matches: [legacyMatch] })
    expect(legacyHtml).not.toContain('SSH 密钥')
    expect(legacyHtml).toContain('私钥块')
    expect(legacyHtml).toContain('转存为凭据并替换')
    expect(legacyHtml).not.toContain('>定位<')
  })

  it('SecretWarningList 采用固定两行布局、去重类型胶囊、不暴露明文并跨类型推荐追加', async () => {
    const warnings: DreamSecretWarning[] = [
      {
        label: 'GitHub 令牌',
        credentialKind: 'api',
        suggestedSlug: 'github-token',
        location: '## 部署配置',
        lineStart: 3,
        lineEnd: 3,
        maskedSnippet: 'ghp_12…1234',
        source: 'deterministic',
      },
    ]

    const { html } = await renderWithRouter(SecretWarningList, {
      warnings,
      sourceContent: sampleContent,
      sourceTitle: '发布配置',
      sourceRealms: ['work'],
      existingCredentials: [],
    })

    expect(html).not.toContain('API 凭据')
    expect(html).toContain('secret-warn-title-row')
    expect(html).toContain('secret-warn-snippet-row')
    expect(html).toContain('GitHub 令牌')
    expect(html).toContain('## 部署配置 · 第 3 行')
    expect(html).toContain('ghp_12…1234')
    expect(html).toContain('推荐新建')
    expect(html).toContain('定位')
    expect(html).toContain('转为凭据')
    expect(html).not.toContain(secretToken)

    // 即使已有凭据 kind 为通用 secret，统一对象推荐仍能识别 github-api
    const { html: appendHtml } = await renderWithRouter(SecretWarningList, {
      warnings,
      sourceContent: sampleContent,
      sourceTitle: '发布配置',
      sourceRealms: ['work'],
      existingCredentials: [
        makeCred({
          slug: 'github-api',
          label: 'GitHub 发布凭据',
          kind: 'secret',
          primaryField: 'endpoint',
          allowedRealms: ['work'],
          fieldMeta: [{ name: 'endpoint', label: '接口地址', secret: false }],
        }),
      ],
    })
    expect(appendHtml).toContain('推荐追加')
    expect(appendHtml).toContain('github-api')
    expect(appendHtml).not.toContain(secretToken)
  })
})

describe('TypedCredentialCaptureModal 值优先字段指派与实时替换预览', () => {
  const tokenSecret = 'ghp_DemoToken1234567890abcdef1234561234'
  const tokenContent = ['## 发布脚本', `GitHub 令牌：${tokenSecret}`].join('\n')

  const nasContent = [
    '## NAS 管理',
    '- 管理地址：https://nas.example.com:5001',
    '- 用户名：admin',
    '- 密码：Syn0logy_TestPass88',
  ].join('\n')

  const sshContent = [
    '## 跳板机访问',
    '- 主机：bastion.example.com',
    '- 用户名：ops',
    '- 私钥口令：BastionPass#2026',
    '```',
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW',
    '-----END OPENSSH PRIVATE KEY-----',
    '```',
  ].join('\n')

  it('新建模式：单值仅展示提取行、改字段名保持短占位符，多值 SSH 切换整段与显式 #field', async () => {
    const tokenFinding = analyzeSecretsInContent(tokenContent)[0]!
    const state = await runModalSetup({
      open: true,
      finding: tokenFinding,
      sourceContent: tokenContent,
      sourceTitle: '发布脚本',
      sourceRealms: ['work'],
      existingCredentials: [],
      hasMasterKey: true,
    })

    const form = state.form as {
      mode: string
      slug: string
      scopeMode: string
      allowedRealms: string[]
      replacementMode: string
    }
    const rows = state.fieldRows as { value: CaptureAssignRow[] }

    expect(form.mode).toBe('create')
    expect(form.scopeMode).toBe('scoped')
    expect(form.allowedRealms).toEqual(['work'])
    // 仅渲染实际提取的 1 个值，单值不预填混淆显示名且隐藏无意义整段切换开关
    expect(rows.value).toHaveLength(1)
    expect(rows.value[0]!.sourceField).toBe('token')
    expect(rows.value[0]!.targetField).toBe('token')
    expect(rows.value[0]!.displayLabel).toBe('')
    expect(rows.value[0]!.value).toBe(tokenSecret)
    expect((state.canToggleReplaceMode as { value: boolean }).value).toBe(false)

    const singlePlan = (
      state.replacementPlan as {
        value: { replacements: Array<{ placeholder: string }>; previewAfter: string } | null
      }
    ).value
    expect(singlePlan?.replacements).toHaveLength(1)
    expect(singlePlan?.replacements[0]?.placeholder).toBe(`{{cred:${form.slug}}}`)

    // 重命名字段 token -> api_key：仍为单字段对象，占位符保持短格式
    rows.value[0]!.targetField = 'api_key'
    const renamedPlan = (
      state.replacementPlan as { value: { replacements: Array<{ placeholder: string }> } | null }
    ).value
    expect(renamedPlan?.replacements[0]?.placeholder).toBe(`{{cred:${form.slug}}}`)

    // 手动补充第二个字段后自动切换为显式 #api_key，并支持可选显示名
    ;(state.addExtraField as () => void)()
    rows.value[1]!.targetField = 'endpoint'
    rows.value[1]!.displayLabel = '接口地址'
    rows.value[1]!.secret = false
    rows.value[1]!.value = 'https://api.github.com'
    const multiPlan = (
      state.replacementPlan as { value: { replacements: Array<{ placeholder: string }> } | null }
    ).value
    expect(multiPlan?.replacements[0]?.placeholder).toBe(`{{cred:${form.slug}#api_key}}`)

    // 多值 SSH 块：仅包含提取出的 4 个字段，不含空 public_key，且允许切换整段与仅换密文
    const sshFinding = analyzeSecretsInContent(sshContent)[0]!
    const sshState = await runModalSetup({
      open: true,
      finding: sshFinding,
      sourceContent: sshContent,
      sourceTitle: '跳板机访问',
      sourceRealms: ['work'],
      existingCredentials: [],
      hasMasterKey: true,
    })
    const sshForm = sshState.form as { slug: string; replacementMode: string }
    const sshRows = (sshState.fieldRows as { value: CaptureAssignRow[] }).value
    expect(sshRows.map((r) => r.sourceField)).toEqual([
      'host',
      'username',
      'private_key',
      'passphrase',
    ])
    expect(sshRows.map((r) => r.displayLabel)).toEqual(['主机', '用户名', '私钥', '私钥口令'])
    expect((sshState.canToggleReplaceMode as { value: boolean }).value).toBe(true)
    expect(sshForm.replacementMode).toBe('whole_block')
    const sshWholePlan = (
      sshState.replacementPlan as {
        value: { replacements: Array<{ placeholder: string }>; previewAfter: string } | null
      }
    ).value
    expect(sshWholePlan?.replacements).toHaveLength(1)
    expect(sshWholePlan?.replacements[0]?.placeholder).toBe(`{{cred:${sshForm.slug}}}`)
    expect(sshWholePlan?.previewAfter).toContain(`- {{cred:${sshForm.slug}}}`)

    // 切换为仅替换密文值：同时输出 #passphrase 与 #private_key
    sshForm.replacementMode = 'secret_only'
    const sshSecretPlan = (
      sshState.replacementPlan as {
        value: { replacements: Array<{ placeholder: string }> } | null
      }
    ).value
    expect(sshSecretPlan?.replacements.map((r) => r.placeholder)).toEqual([
      `{{cred:${sshForm.slug}#passphrase}}`,
      `{{cred:${sshForm.slug}#private_key}}`,
    ])

    // 取消勾选 passphrase 后仅替换 private_key
    const passRow = sshRows.find((r) => r.sourceField === 'passphrase')!
    ;(sshState.toggleIncludeRow as (uid: string, checked: boolean) => void)(passRow.uid, false)
    const sshOnlyKeyPlan = (
      sshState.replacementPlan as {
        value: { replacements: Array<{ placeholder: string }> } | null
      }
    ).value
    expect(sshOnlyKeyPlan?.replacements.map((r) => r.placeholder)).toEqual([
      `{{cred:${sshForm.slug}#private_key}}`,
    ])
  })

  it('放入已有凭据：单值在新增字段（#token）与覆盖原值（短占位符）间实时切换预览', async () => {
    const tokenFinding = analyzeSecretsInContent(tokenContent)[0]!
    const vaultBase = makeCred({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      slug: 'homelab-vault-base',
      label: '家庭基线密库',
      kind: 'secret',
      primaryField: 'value',
      fieldMeta: [{ name: 'value', label: '凭据值', secret: true }],
      allowedRealms: ['personal'],
    })

    const state = await runModalSetup({
      open: true,
      finding: tokenFinding,
      sourceContent: tokenContent,
      sourceTitle: '发布脚本',
      sourceRealms: ['personal'],
      existingCredentials: [vaultBase],
      hasMasterKey: true,
    })

    const form = state.form as {
      mode: string
      targetCredentialId: string
      replacementMode: string
    }
    const rows = state.fieldRows as { value: CaptureAssignRow[] }

    // 切换为写入已有凭据 homelab-vault-base：默认以新增字段 token 写入，实时预览 #token 且隐藏切换开关
    form.mode = 'update'
    form.targetCredentialId = vaultBase.id
    expect(rows.value).toHaveLength(1)
    expect(rows.value[0]!.include).toBe(true)
    expect(rows.value[0]!.slotChoice).toBe(SLOT_CHOICE_NEW)
    expect(rows.value[0]!.targetField).toBe('token')
    expect((state.canToggleReplaceMode as { value: boolean }).value).toBe(false)

    const newFieldPlan = (
      state.replacementPlan as {
        value: { replacements: Array<{ placeholder: string }>; previewAfter: string } | null
      }
    ).value
    expect(newFieldPlan?.replacements[0]?.placeholder).toBe('{{cred:homelab-vault-base#token}}')

    // 即使切到 whole_block 也依然指向 #token，不误指向 value
    form.replacementMode = 'whole_block'
    const newFieldWholePlan = (
      state.replacementPlan as { value: { replacements: Array<{ placeholder: string }> } | null }
    ).value
    expect(newFieldWholePlan?.replacements[0]?.placeholder).toBe(
      '{{cred:homelab-vault-base#token}}',
    )

    // 单下拉切换为覆盖已有字段 value：目标总字段数为 1，实时切回短占位符 {{cred:homelab-vault-base}}
    form.replacementMode = 'secret_only'
    ;(state.onSelectRowSlot as (r: CaptureAssignRow, slot: string) => void)(rows.value[0]!, 'value')
    expect(rows.value[0]!.slotChoice).toBe('value')
    expect(rows.value[0]!.targetField).toBe('value')
    expect((state.overwrittenFieldNames as { value: string[] }).value).toEqual(['value'])
    expect((state.footStatusText as { value: string }).value).toContain('将覆盖 1 个已有字段')

    const overwritePlan = (
      state.replacementPlan as { value: { replacements: Array<{ placeholder: string }> } | null }
    ).value
    expect(overwritePlan?.replacements[0]?.placeholder).toBe('{{cred:homelab-vault-base}}')

    // 单下拉切回新增字段并改名为 backup_token：实时预览 {{cred:homelab-vault-base#backup_token}}
    ;(state.onSelectRowSlot as (r: CaptureAssignRow, slot: string) => void)(
      rows.value[0]!,
      SLOT_CHOICE_NEW,
    )
    expect(rows.value[0]!.slotChoice).toBe(SLOT_CHOICE_NEW)
    expect(rows.value[0]!.targetField).toBe('token')
    rows.value[0]!.targetField = 'backup_token'
    const customNewPlan = (
      state.replacementPlan as { value: { replacements: Array<{ placeholder: string }> } | null }
    ).value
    expect(customNewPlan?.replacements[0]?.placeholder).toBe(
      '{{cred:homelab-vault-base#backup_token}}',
    )
  })

  it('放入已有凭据：多值 NAS 块自动跳过已有明文字段、仅勾选新增 password，提交载荷只发送勾选字段且省略 kind/primaryField', async () => {
    const nasFinding = analyzeSecretsInContent(nasContent)[0]!
    const existingNas = makeCred({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      slug: 'nas',
      label: '群晖 NAS 后台',
      kind: 'secret',
      primaryField: 'url',
      fieldMeta: [
        { name: 'url', label: '管理地址', secret: false },
        { name: 'username', label: '用户名', secret: false },
      ],
      allowedRealms: ['personal'],
    })

    const submitted: ExtractCredentialRequest[] = []
    const completedEvents: TypedCredentialCaptureCompletedPayload[] = []

    const state = await runModalSetup(
      {
        open: true,
        finding: nasFinding,
        warningIndex: 0,
        sourceContent: nasContent,
        sourceTitle: '家庭服务器',
        sourceRealms: ['personal'],
        existingCredentials: [existingNas],
        hasMasterKey: true,
        targetShortId: 'm-ab2345',
        expectedVersion: 4,
        submitHandler: async (payload: ExtractCredentialRequest) => {
          submitted.push(payload)
          return {
            credential: makeCred({
              ...existingNas,
              fieldMeta: payload.fieldMeta ?? existingNas.fieldMeta,
            }),
            entryShortId: 'm-ab2345',
            entryVersion: 5,
            autoApplied: true,
          }
        },
      },
      (event, payload) => {
        if (event === 'completed') {
          completedEvents.push(payload as TypedCredentialCaptureCompletedPayload)
        }
      },
    )

    const form = state.form as {
      mode: string
      targetCredentialId: string
      replacementMode: string
    }
    const rows = (state.fieldRows as { value: CaptureAssignRow[] }).value

    // 自动推荐并预选写入已有凭据 nas
    expect(form.mode).toBe('update')
    expect(form.targetCredentialId).toBe(existingNas.id)
    const urlRow = rows.find((r) => r.sourceField === 'url')!
    expect(urlRow.include).toBe(false)
    expect(urlRow.slotChoice).toBe('url')
    expect(rows.find((r) => r.sourceField === 'username')?.include).toBe(false)
    const pwdRow = rows.find((r) => r.sourceField === 'password')!
    expect(pwdRow.include).toBe(true)
    expect(pwdRow.slotChoice).toBe(SLOT_CHOICE_NEW)
    expect(pwdRow.targetField).toBe('password')
    expect((state.canToggleReplaceMode as { value: boolean }).value).toBe(true)

    // 勾选暂不写入的 url 后立即移入待写入并选中同名已有槽位，取消勾选恢复原状
    ;(state.toggleIncludeRow as (uid: string, checked: boolean) => void)(urlRow.uid, true)
    expect(urlRow.include).toBe(true)
    expect(urlRow.slotChoice).toBe('url')
    ;(state.toggleIncludeRow as (uid: string, checked: boolean) => void)(urlRow.uid, false)
    expect(urlRow.include).toBe(false)

    // 整段替换：3 行块替换为 - {{cred:nas}}
    expect(form.replacementMode).toBe('whole_block')
    const wholePlan = (
      state.replacementPlan as {
        value: { replacements: Array<{ placeholder: string }>; previewAfter: string } | null
      }
    ).value
    expect(wholePlan?.replacements).toHaveLength(1)
    expect(wholePlan?.replacements[0]?.placeholder).toBe('{{cred:nas}}')
    expect(wholePlan?.previewAfter).toContain('- {{cred:nas}}')

    // 仅替换密文值：仅替换 password 为 {{cred:nas#password}}
    form.replacementMode = 'secret_only'
    const secretOnlyPlan = (
      state.replacementPlan as {
        value: { replacements: Array<{ placeholder: string }>; previewAfter: string } | null
      }
    ).value
    expect(secretOnlyPlan?.replacements).toHaveLength(1)
    expect(secretOnlyPlan?.replacements[0]?.placeholder).toBe('{{cred:nas#password}}')
    expect(secretOnlyPlan?.previewAfter).toContain('- 密码：{{cred:nas#password}}')

    // 提交后仅发送 password 字段、合并后的 fieldMeta 保留原 url/username，且不传 kind/primaryField
    await (state.submit as () => Promise<void>)()
    expect(submitted).toHaveLength(1)
    const req = submitted[0]!
    expect(ExtractCredentialRequest.safeParse(req).success).toBe(true)
    expect(req.mode).toBe('update')
    expect(req.credentialId).toBe(existingNas.id)
    expect(req.kind).toBeUndefined()
    expect(req.primaryField).toBeUndefined()
    expect(req.fields).toEqual({ password: 'Syn0logy_TestPass88' }) // gitleaks:allow
    expect(req.fieldMeta?.map((f) => f.name)).toEqual(['url', 'username', 'password'])
    expect(req.fieldMeta?.find((f) => f.name === 'url')?.label).toBe('管理地址')
    expect(req.replacements[0]?.placeholder).toBe('{{cred:nas#password}}')
    expect(completedEvents).toHaveLength(1)
    expect((state.fieldRows as { value: unknown[] }).value).toEqual([])
  })

  it('无主密钥时阻断提交，模糊告警提供上下文并在手动原文替换时按总字段数输出占位符', async () => {
    const approxContent = ['## 测试环境', '自定义入口口令 = 临时未规则命中的秘钥串', '结束'].join(
      '\n',
    )
    const approxWarning: DreamSecretWarning = {
      label: '测试环境口令',
      credentialKind: 'login',
      suggestedSlug: 'admin-panel',
      location: '## 测试环境',
      lineStart: 2,
      lineEnd: 2,
      maskedSnippet: '临时…秘钥串',
      source: 'llm',
    }
    const existingSecret = makeCred({
      id: '55555555-5555-4555-8555-555555555555',
      slug: 'legacy-secret',
      label: '旧通用凭据',
      kind: 'secret',
      primaryField: 'value',
      fieldMeta: [{ name: 'value', label: '凭据值', secret: true }],
    })

    const noKeyState = await runModalSetup({
      open: true,
      warning: approxWarning,
      sourceContent: approxContent,
      existingCredentials: [],
      hasMasterKey: false,
    })
    const excerpt = (
      noKeyState.contextExcerpt as { value: { from: number; to: number; lines: unknown[] } | null }
    ).value
    expect((noKeyState.showContextExcerpt as { value: boolean }).value).toBe(true)
    expect(excerpt?.from).toBe(1)
    expect(excerpt?.to).toBe(3)
    expect((noKeyState.form as { replacementMode: string }).replacementMode).toBe('whole_block')
    expect((noKeyState.validationProblem as { value: string | null }).value).toContain(
      'KIOKU_MASTER_KEY',
    )

    // 放入已有凭据并手动指定原文片段时输出显式 #password
    const submitted: ExtractCredentialRequest[] = []
    const state = await runModalSetup({
      open: true,
      warning: approxWarning,
      sourceContent: approxContent,
      sourceRealms: ['work'],
      existingCredentials: [existingSecret],
      hasMasterKey: true,
      targetShortId: 'm-ab2345',
      expectedVersion: 2,
      submitHandler: async (payload: ExtractCredentialRequest) => {
        submitted.push(payload)
        return {
          credential: makeCred({
            ...existingSecret,
            fieldMeta: payload.fieldMeta ?? existingSecret.fieldMeta,
          }),
          entryShortId: 'm-ab2345',
          entryVersion: 3,
          autoApplied: true,
        }
      },
    })

    const form = state.form as {
      mode: string
      targetCredentialId: string
      replacementMode: string
    }
    const rows = (state.fieldRows as { value: CaptureAssignRow[] }).value
    expect(rows).toHaveLength(1)
    rows[0]!.value = '临时未规则命中的秘钥串'

    form.mode = 'update'
    form.targetCredentialId = existingSecret.id
    form.replacementMode = 'secret_only'
    ;(state.manualReplaceText as { value: string }).value = '临时未规则命中的秘钥串'

    const plan = (
      state.replacementPlan as { value: { replacements: Array<{ placeholder: string }> } | null }
    ).value
    expect(plan?.replacements).toHaveLength(1)
    expect(plan?.replacements[0]?.placeholder).toBe('{{cred:legacy-secret#password}}')
    expect((state.validationProblem as { value: string | null }).value).toBeNull()

    await (state.submit as () => Promise<void>)()
    expect(submitted).toHaveLength(1)
    expect(ExtractCredentialRequest.safeParse(submitted[0]).success).toBe(true)
    expect(submitted[0]!.replacements[0]?.placeholder).toBe('{{cred:legacy-secret#password}}')
  })

  it('数据库连接串放入含无关旧密文的凭据时整段替换指向 #url，未传来源场域时省略 allowedRealms', async () => {
    const dbContent = [
      '## 主库连接',
      'DATABASE_URL=postgres://svc_orders:S3cur3DbPass99@db.prod.internal:5432/orders',
    ].join('\n')
    const dbFinding = analyzeSecretsInContent(dbContent)[0]!
    const existingSecret = makeCred({
      id: '44444444-4444-4444-8444-444444444444',
      slug: 'legacy-secret',
      label: '旧通用凭据',
      kind: 'secret',
      primaryField: 'value',
      fieldMeta: [{ name: 'value', label: '凭据值', secret: true }],
    })
    const submitted: ExtractCredentialRequest[] = []

    const state = await runModalSetup({
      open: true,
      finding: dbFinding,
      sourceContent: dbContent,
      sourceTitle: '主库连接',
      sourceRealms: ['work'],
      existingCredentials: [existingSecret],
      hasMasterKey: true,
      targetShortId: 'm-ab2345',
      expectedVersion: 2,
      submitHandler: async (payload: ExtractCredentialRequest) => {
        submitted.push(payload)
        return {
          credential: makeCred({
            ...existingSecret,
            fieldMeta: payload.fieldMeta ?? existingSecret.fieldMeta,
          }),
          entryShortId: 'm-ab2345',
          entryVersion: 3,
          autoApplied: true,
        }
      },
    })

    const form = state.form as {
      mode: string
      targetCredentialId: string
      replacementMode: string
    }
    form.mode = 'update'
    form.targetCredentialId = existingSecret.id
    expect(form.replacementMode).toBe('whole_block')
    const plan = (
      state.replacementPlan as { value: { replacements: Array<{ placeholder: string }> } | null }
    ).value
    expect(plan?.replacements[0]?.placeholder).toBe('{{cred:legacy-secret#url}}')

    await (state.submit as () => Promise<void>)()
    expect(submitted[0]!.replacements[0]?.placeholder).toBe('{{cred:legacy-secret#url}}')

    // 未显式传入来源场域且未手动切换范围时省略 allowedRealms，避免覆盖服务端 fail-closed 继承
    const createSubmitted: ExtractCredentialRequest[] = []
    const createState = await runModalSetup({
      open: true,
      finding: dbFinding,
      sourceContent: dbContent,
      existingCredentials: [],
      hasMasterKey: true,
      targetShortId: 'm-ab2345',
      expectedVersion: 1,
      submitHandler: async (payload: ExtractCredentialRequest) => {
        createSubmitted.push(payload)
        return {
          credential: makeCred({ slug: payload.slug ?? 'orders-db', allowedRealms: ['work'] }),
          entryShortId: 'm-ab2345',
          entryVersion: 2,
          autoApplied: true,
        }
      },
    })
    await (createState.submit as () => Promise<void>)()
    expect(createSubmitted).toHaveLength(1)
    expect(createSubmitted[0]!.allowedRealms).toBeUndefined()
    expect(createSubmitted[0]!.kind).toBeUndefined()
    expect(createSubmitted[0]!.primaryField).toBeUndefined()

    // 显式选择不限场域时才提交 allowedRealms: null
    const explicitState = await runModalSetup({
      open: true,
      finding: dbFinding,
      sourceContent: dbContent,
      sourceRealms: ['work'],
      existingCredentials: [],
      hasMasterKey: true,
      targetShortId: 'm-ab2345',
      expectedVersion: 1,
      submitHandler: async (payload: ExtractCredentialRequest) => {
        createSubmitted.push(payload)
        return {
          credential: makeCred({ slug: payload.slug ?? 'orders-db', allowedRealms: null }),
          entryShortId: 'm-ab2345',
          entryVersion: 2,
          autoApplied: true,
        }
      },
    })
    ;(explicitState.onScopeModeChange as (m: 'scoped' | 'unscoped') => void)('unscoped')
    await (explicitState.submit as () => Promise<void>)()
    expect(createSubmitted[1]!.allowedRealms).toBeNull()
  })
})

describe('SingleTidyDrawer 场域透传与 extract_credential 检视去重', () => {
  it('SingleTidyDrawer 优先透传外部 entryRealms，未缓存且未传入时保持 undefined 而非空数组', async () => {
    const setupFn = (
      SingleTidyDrawer as unknown as {
        setup: (p: Record<string, unknown>, ctx: SetupContext) => Record<string, unknown>
      }
    ).setup
    const drawerProps = (SingleTidyDrawer as unknown as { props: Record<string, unknown> }).props

    const runDrawer = async (props: Record<string, unknown>) => {
      let state: Record<string, unknown> = {}
      const Probe: Component = {
        props: drawerProps,
        setup(p: Record<string, unknown>, ctx: SetupContext) {
          state = setupFn(p, ctx)
          return () => h('div')
        },
      }
      const app = createSSRApp({
        render: () => h(Probe, props),
      })
      app.use(VueQueryPlugin, { queryClient: new QueryClient() })
      await renderToString(app)
      return state
    }

    const withProp = await runDrawer({
      open: false,
      shortId: 'm-ab2345',
      entryTitle: '生产部署记录',
      entryRealms: ['work', 'ops'],
      mode: 'tidy',
    })
    expect(
      (withProp.resolvedEntryRealms as { value: readonly string[] | undefined }).value,
    ).toEqual(['work', 'ops'])

    const withoutProp = await runDrawer({
      open: false,
      shortId: 'm-ab2345',
      entryTitle: '生产部署记录',
      mode: 'tidy',
    })
    expect(
      (withoutProp.resolvedEntryRealms as { value: readonly string[] | undefined }).value,
    ).toBeUndefined()
  })

  it('extract_credential 检视态渲染 SecretWarningList 时不再重复展示下方赭黄影响条', async () => {
    vi.stubGlobal('window', {
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    const suggestion = makeExtractSuggestion({
      entries: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          shortId: 'm-ab2345',
          kind: 'entry',
          title: '发布配置',
          summary: null,
          content: 'GitHub Token: ghp_1234567890abcdef1234567890abcdef1234', // gitleaks:allow
          disclosure: null,
          isPinned: false,
          envs: [],
          realms: ['work'],
          projects: [],
          runtimes: [],
          topics: [],
          version: 2,
          updatedAt: '2026-11-01T00:00:00.000Z',
        },
      ],
      secretWarnings: [
        {
          label: 'GitHub 令牌',
          credentialKind: 'api',
          suggestedSlug: 'github-token',
          lineStart: 1,
          lineEnd: 1,
          maskedSnippet: 'ghp_12…1234',
          source: 'deterministic',
        },
        {
          label: '备用密钥',
          credentialKind: 'secret',
          suggestedSlug: 'backup-key',
          lineStart: 2,
          lineEnd: 2,
          maskedSnippet: 'sk_ab…9999',
          source: 'llm',
        },
      ],
    })

    const { html } = await renderWithRouter(DreamSuggestionCard, {
      suggestion,
      layout: 'inspector',
    })
    expect(html).toContain('GitHub 令牌')
    expect(html).toContain('转为凭据')
    expect(html).toContain('逐项处理凭据（共 2 处）')
    expect(html).not.toContain('编辑草稿')
    expect(html).not.toContain('待转为托管凭据')
    expect(html).not.toContain('impact-bar')
  })
})

describe('统一对象模型推荐与多处告警逐项处理流', () => {
  const vaultBase = makeCred({
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    slug: 'homelab-vault-base',
    label: '家庭基线密库',
    kind: 'secret',
    primaryField: 'value',
    fieldMeta: [{ name: 'value', label: '凭据值', secret: true }],
    allowedRealms: ['personal'],
  })
  const nasObject = makeCred({
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    slug: 'nas',
    label: '群晖 NAS 后台',
    kind: 'secret',
    primaryField: 'url',
    fieldMeta: [
      { name: 'url', label: '管理地址', secret: false },
      { name: 'username', label: '用户名', secret: false },
    ],
    allowedRealms: ['personal'],
  })
  const workDb = makeCred({
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    slug: 'appdb',
    label: '业务主库',
    kind: 'secret',
    primaryField: 'url',
    fieldMeta: [{ name: 'url', label: '连接串', secret: true }],
    allowedRealms: ['work'],
  })
  const personalDb = makeCred({
    id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    slug: 'appdb',
    label: '家庭主库',
    kind: 'secret',
    primaryField: 'url',
    fieldMeta: [{ name: 'url', label: '连接串', secret: true }],
    allowedRealms: ['personal'],
  })

  it('recommendCredentialAction 基于统一键值对象匹配（不依赖 kind），严格场域隔离且不误命中', () => {
    // 1. 同段落已引用 {{cred:nas}} 时，后续恢复码强推荐放入 nas
    const recoveryContent = [
      '## NAS 管理',
      '后台密码：{{cred:nas}}',
      '恢复码：RCV-9988-7766-5544',
    ].join('\n')
    const recoveryWarning: DreamSecretWarning = {
      label: 'NAS 恢复码',
      credentialKind: 'secret',
      location: '## NAS 管理',
      lineStart: 3,
      lineEnd: 3,
      maskedSnippet: 'RCV-…5544',
      source: 'llm',
    }
    const refRec = recommendCredentialAction({
      finding: null,
      warning: recoveryWarning,
      sourceContent: recoveryContent,
      sourceTitle: '家庭服务器',
      sourceRealms: ['personal'],
      existingCredentials: [vaultBase, nasObject],
    })
    expect(refRec.mode).toBe('update')
    expect(refRec.reason).toBe('referenced')
    expect(refRec.credential?.slug).toBe('nas')

    // 2. 跨小节引用不误命中
    const crossSectionContent = [
      '## 数据库',
      '- 连接串：{{cred:appdb}}',
      '## 备用口令',
      '- 恢复口令：TempPin_884210',
    ].join('\n')
    const crossRec = recommendCredentialAction({
      finding: null,
      warning: {
        label: '恢复口令',
        credentialKind: 'secret',
        location: '## 备用口令',
        lineStart: 4,
        lineEnd: 4,
        source: 'llm',
      },
      sourceContent: crossSectionContent,
      sourceRealms: ['personal'],
      existingCredentials: [personalDb],
    })
    expect(crossRec.mode).toBe('create')
    expect(crossRec.reason).toBe('new')

    // 3. 即使已有凭据 kind='secret'，同场域数据库词干仍命中 appdb
    const dbContent = 'postgres://appuser:TestDbPass_9921@192.0.2.24:5432/appdb'
    const dbFinding = analyzeSecretsInContent(dbContent)[0]!
    const slugRec = recommendCredentialAction({
      finding: dbFinding,
      sourceContent: dbContent,
      sourceRealms: ['personal'],
      existingCredentials: [vaultBase, personalDb],
    })
    expect(slugRec.mode).toBe('update')
    expect(slugRec.reason).toBe('slug_match')
    expect(slugRec.credential?.id).toBe(personalDb.id)

    // 4. 场域严格隔离：personal 记忆绝不推荐放入 work-only 凭据
    const isolatedRec = recommendCredentialAction({
      finding: dbFinding,
      sourceContent: dbContent,
      sourceRealms: ['personal'],
      existingCredentials: [vaultBase, workDb],
    })
    expect(isolatedRec.mode).toBe('create')
    expect(isolatedRec.reason).toBe('new')

    // 5. 无关单值密库 homelab-vault-base 绝不误命中 database 或 NAS
    const nasBlock = [
      '## 家庭存储',
      '管理地址：https://nas.example.com:5001',
      '用户名：admin',
      '密码：Syn0logy_TestPass88',
    ].join('\n')
    const nasFinding = analyzeSecretsInContent(nasBlock)[0]!
    expect(
      recommendCredentialAction({
        finding: dbFinding,
        sourceContent: dbContent,
        sourceRealms: ['personal'],
        existingCredentials: [vaultBase],
      }),
    ).toEqual({ mode: 'create', reason: 'new' })
    expect(
      recommendCredentialAction({
        finding: nasFinding,
        sourceContent: nasBlock,
        sourceRealms: ['personal'],
        existingCredentials: [vaultBase],
      }),
    ).toEqual({ mode: 'create', reason: 'new' })

    // 6. 即使 nasObject 的 kind='secret'，主机名与共享字段 url/username 仍精准匹配 NAS
    const svcRec = recommendCredentialAction({
      finding: { ...nasFinding, suggestedSlug: 'synology-panel' },
      sourceContent: nasBlock,
      sourceRealms: ['personal'],
      existingCredentials: [vaultBase, nasObject],
    })
    expect(svcRec.mode).toBe('update')
    expect(svcRec.reason).toBe('service_match')
    expect(svcRec.credential?.id).toBe(nasObject.id)

    // 7. 同章节已存在另一服务的占位符 {{cred:appdb}}，不得误抢 NAS 块推荐
    const siblingSection = [
      '## 家庭服务器',
      '数据库：{{cred:appdb}}',
      '管理地址：https://nas.example.com:5001',
      '用户名：admin',
      '密码：Syn0logy_TestPass88',
    ].join('\n')
    const siblingNasFinding = analyzeSecretsInContent(siblingSection)[0]!
    expect(
      recommendCredentialAction({
        finding: siblingNasFinding,
        sourceContent: siblingSection,
        sourceRealms: ['personal'],
        existingCredentials: [vaultBase, personalDb],
      }),
    ).toEqual({ mode: 'create', reason: 'new' })
  })

  it('TypedCredentialCaptureModal 支持 saveAndNext 保持开启并流转至下一条告警', async () => {
    const entryContent = [
      '## 家庭服务器',
      '数据库：postgres://appuser:TestDbPass_9921@192.0.2.24:5432/appdb',
      '管理地址：https://nas.example.com:5001',
      '用户名：admin',
      '密码：Syn0logy_TestPass88',
    ].join('\n')
    const findings = analyzeSecretsInContent(entryContent)
    expect(findings.length).toBeGreaterThanOrEqual(2)
    const dbFinding = findings.find((f) => f.credentialKind === 'database')!
    const nasFinding = findings.find((f) => f.credentialKind === 'login')!

    const openEvents: boolean[] = []
    const completedEvents: TypedCredentialCaptureCompletedPayload[] = []

    const replacedAfterFirst = entryContent.replace(
      'postgres://appuser:TestDbPass_9921@192.0.2.24:5432/appdb',
      '{{cred:appdb}}',
    )
    const refreshedSuggestion = makeExtractSuggestion({
      entries: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          shortId: 'm-home01',
          kind: 'entry',
          title: '家庭服务器',
          summary: null,
          content: replacedAfterFirst,
          disclosure: null,
          isPinned: false,
          envs: [],
          realms: ['personal'],
          projects: [],
          runtimes: [],
          topics: [],
          version: 3,
          updatedAt: '2026-11-01T00:00:00.000Z',
        },
      ],
      secretWarnings: [
        {
          label: nasFinding.label,
          credentialKind: 'login',
          suggestedSlug: nasFinding.suggestedSlug,
          lineStart: 3,
          lineEnd: 5,
          maskedSnippet: nasFinding.maskedSnippet,
          source: 'deterministic',
        },
      ],
    })

    const state = await runModalSetup(
      {
        open: true,
        finding: dbFinding,
        warningIndex: 0,
        sourceContent: entryContent,
        sourceTitle: '家庭服务器',
        sourceRealms: ['personal'],
        existingCredentials: [vaultBase, personalDb, nasObject],
        queueTotal: 2,
        queueIndex: 0,
        hasNext: true,
        hasMasterKey: true,
        targetShortId: 'm-home01',
        expectedVersion: 2,
        submitHandler: async () => ({
          credential: personalDb,
          entryShortId: 'm-home01',
          entryVersion: 3,
          replacedContent: replacedAfterFirst,
          suggestion: refreshedSuggestion,
          autoApplied: false,
        }),
      },
      (event, payload) => {
        if (event === 'update:open') openEvents.push(Boolean(payload))
        if (event === 'completed') {
          completedEvents.push(payload as TypedCredentialCaptureCompletedPayload)
        }
      },
    )

    const form = state.form as { mode: string; targetCredentialId: string }
    expect(form.mode).toBe('update')
    expect(form.targetCredentialId).toBe(personalDb.id)

    await (state.submit as (intent?: 'saveOnly' | 'saveAndNext') => Promise<void>)('saveAndNext')
    expect(openEvents).toEqual([])
    expect(completedEvents).toHaveLength(1)
    expect(completedEvents[0]!.intent).toBe('saveAndNext')
    expect((state.fieldRows as { value: unknown[] }).value).toEqual([])

    const nextStep = resolveNextSuggestionCaptureStep({
      nextSuggestion: refreshedSuggestion,
      isDistillEpisode: false,
      effectiveRealms: ['personal'],
      fallbackContent: replacedAfterFirst,
      sourceTitle: '家庭服务器',
      existingCredentials: [vaultBase, nasObject],
      savedCredential: personalDb,
    })
    expect(nextStep).not.toBeNull()
    expect(nextStep!.index).toBe(0)
    expect(nextStep!.finding?.credentialKind).toBe('login')
    expect(nextStep!.recommendation.mode).toBe('update')
    expect(nextStep!.recommendation.credential?.id).toBe(nasObject.id)
  })

  it('TypedCredentialFieldsList 与 TypedCredentialPreview 渲染精修单下拉表单、保留抽屉、条件替换开关与写入摘要', async () => {
    const createRows: CaptureAssignRow[] = [
      {
        uid: 'r-1',
        sourceField: 'token',
        sourceFields: ['token'],
        include: true,
        slotChoice: SLOT_CHOICE_NEW,
        targetField: 'token',
        displayLabel: '',
        secret: true,
        multiline: false,
        value: 'ghp_DemoToken1234567890abcdef1234561234',
        revealed: false,
      },
    ]
    const { html: createHtml } = await renderWithRouter(TypedCredentialFieldsList, {
      rows: createRows,
      mode: 'create',
      existingFields: [],
    })
    expect(createHtml).toContain('凭据字段')
    expect(createHtml).toContain('字段键')
    expect(createHtml).toContain('显示名（选填）')
    expect(createHtml).toContain('字段值')
    expect(createHtml).toContain('添加字段')
    expect(createHtml).not.toContain('api_key')
    expect(createHtml).not.toContain('private_key')
    expect(createHtml).not.toContain('默认引用')
    expect(createHtml).not.toContain('设为默认')

    const updateRows: CaptureAssignRow[] = [
      {
        uid: 'r-url',
        sourceField: 'url',
        sourceFields: ['url'],
        include: false,
        slotChoice: 'url',
        targetField: 'url',
        displayLabel: '管理地址',
        secret: false,
        multiline: false,
        value: 'https://nas.example.com:5001',
        revealed: false,
      },
      {
        uid: 'r-pwd',
        sourceField: 'password',
        sourceFields: ['password'],
        include: true,
        slotChoice: SLOT_CHOICE_NEW,
        targetField: 'password',
        displayLabel: '密码',
        secret: true,
        multiline: false,
        value: 'Syn0logy_TestPass88',
        revealed: false,
      },
      {
        uid: 'r-user',
        sourceField: 'username',
        sourceFields: ['username'],
        include: true,
        slotChoice: 'username',
        targetField: 'username',
        displayLabel: '用户名',
        secret: false,
        multiline: false,
        value: 'admin',
        revealed: false,
      },
    ]
    const { html: updateHtml } = await renderWithRouter(TypedCredentialFieldsList, {
      rows: updateRows,
      mode: 'update',
      existingFields: [
        { name: 'url', label: '管理地址', secret: false },
        { name: 'username', label: '用户名', secret: false },
      ],
    })
    expect(updateHtml).toContain('待写入字段')
    expect(updateHtml).toContain('写入字段')
    expect(updateHtml).toContain('新增字段')
    expect(updateHtml).toContain('覆盖原值')
    expect(updateHtml).toContain('目标凭据已有字段（默认保留原值）')
    expect(updateHtml).toContain('1 项')
    expect(updateHtml).toContain('勾选覆盖')
    expect(updateHtml).not.toContain('默认引用')
    expect(updateHtml).not.toContain('设为默认')

    const samplePlan = {
      replacements: [{ start: 0, end: 10, placeholder: '{{cred:nas#password}}' }],
      replacedContent: '- 密码：{{cred:nas#password}}',
      previewBefore: '- 密码：Syn0logy_TestPass88',
      previewAfter: '- 密码：{{cred:nas#password}}',
      startLine: 3,
      endLine: 3,
    }
    const summary = {
      slug: 'nas',
      added: ['password'],
      overwrites: ['username'],
      totalFieldCount: 3,
    }

    const { html: hiddenToggleHtml } = await renderWithRouter(TypedCredentialPreview, {
      showContextExcerpt: false,
      contextExcerpt: null,
      canToggleReplaceMode: false,
      canUseWholeBlock: false,
      replacementMode: 'secret_only',
      manualReplaceText: '',
      replacementPlan: samplePlan,
      previewAfterSegments: [
        { text: '- 密码：', isPlaceholder: false },
        { text: '{{cred:nas#password}}', isPlaceholder: true },
      ],
      writeSummary: summary,
    })
    expect(hiddenToggleHtml).not.toContain('仅换密文')
    expect(hiddenToggleHtml).not.toContain('整段替换')
    expect(hiddenToggleHtml).toContain('写入摘要')
    expect(hiddenToggleHtml).toContain('保存后字段数')
    expect(hiddenToggleHtml).toContain('3 个字段')
    expect(hiddenToggleHtml).toContain('+ password')
    expect(hiddenToggleHtml).toContain('覆盖 username')

    const { html: visibleToggleHtml } = await renderWithRouter(TypedCredentialPreview, {
      showContextExcerpt: false,
      contextExcerpt: null,
      canToggleReplaceMode: true,
      canUseWholeBlock: true,
      replacementMode: 'secret_only',
      manualReplaceText: '',
      replacementPlan: samplePlan,
      previewAfterSegments: [
        { text: '- 密码：', isPlaceholder: false },
        { text: '{{cred:nas#password}}', isPlaceholder: true },
      ],
      writeSummary: summary,
    })
    expect(visibleToggleHtml).toContain('仅换密文')
    expect(visibleToggleHtml).toContain('整段替换')
  })
})
