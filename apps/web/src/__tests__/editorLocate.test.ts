import {
  checkCaptureIntegrity,
  type DreamSecretWarning,
  type DreamSuggestionView,
  type SingleTidyPreviewResponse,
} from '@kioku/contracts'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSSRApp, h, nextTick, type Component, type SetupContext } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

vi.mock('@nuxt/ui/composables', () => ({
  useToast: () => ({ add: vi.fn() }),
}))

import DreamSuggestionCard from '../components/DreamSuggestionCard.vue'
import SourceLinesViewer from '../components/ui/SourceLinesViewer.vue'
import {
  buildFindingFromSelection,
  computeRemainingLlmWarnings,
  isTruthyQueryFlag,
  parsePositiveIntQuery,
  resolveEditorSelection,
  syncTidyPreviewAfterExtract,
} from '../utils/editorLocate'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('editorLocate 选区定位、告警校验与单条规范重基', () => {
  const sampleSecret = 'ghp_1234567890abcdef1234567890abcdef1234' // gitleaks:allow
  const sampleContent = [
    '# 部署说明',
    '服务运行在 127.0.0.1:8080',
    `GITHUB_TOKEN=${sampleSecret}`,
    '备注：按季度轮换',
  ].join('\n')

  it('resolveEditorSelection 优先选中目标行上的精确敏感片段，无敏感片段时回退选中整行，越界返回 null', () => {
    const onSecretLine = resolveEditorSelection(sampleContent, { line: 3 })
    expect(onSecretLine).not.toBeNull()
    expect(onSecretLine?.line).toBe(3)
    expect(onSecretLine?.matchedSecret).toBe(true)
    expect(sampleContent.slice(onSecretLine!.start, onSecretLine!.end)).toBe(sampleSecret)

    const onPlainLine = resolveEditorSelection(sampleContent, { line: 2 })
    expect(onPlainLine).not.toBeNull()
    expect(onPlainLine?.line).toBe(2)
    expect(onPlainLine?.matchedSecret).toBe(false)
    expect(sampleContent.slice(onPlainLine!.start, onPlainLine!.end)).toBe(
      '服务运行在 127.0.0.1:8080',
    )

    const explicitStart = sampleContent.indexOf('127.0.0.1')
    const explicit = resolveEditorSelection(sampleContent, {
      start: explicitStart,
      end: explicitStart + 9,
    })
    expect(explicit).toEqual({
      start: explicitStart,
      end: explicitStart + 9,
      line: 2,
      matchedSecret: true,
    })

    expect(resolveEditorSelection(sampleContent, { line: 99 })).toBeNull()
    expect(resolveEditorSelection(sampleContent, { line: 0 })).toBeNull()
  })

  it('buildFindingFromSelection 严格限定在手动框选区间内，仅按选区推导单字段键而不吞并相邻行', () => {
    const start = sampleContent.indexOf(sampleSecret)
    const structured = buildFindingFromSelection(sampleContent, start, start + sampleSecret.length)
    expect(structured).not.toBeNull()
    expect(structured?.credentialKind).toBe('api')
    expect(structured?.primaryField).toBe('token')
    expect(Object.keys(structured?.fields ?? {})).toEqual(['token'])
    expect(structured?.blockStart).toBe(start)
    expect(structured?.blockEnd).toBe(start + sampleSecret.length)
    expect(structured?.defaultReplacementMode).toBe('secret_only')
    expect(structured?.secretSpans).toHaveLength(1)
    expect(structured?.secretSpans[0]).toMatchObject({
      field: 'token',
      start,
      end: start + sampleSecret.length,
    })

    // 回归校验：第 9 行为 endpoint，仅框选第 10 行的 sk-proj-... 时绝不扩展至第 9 行或附带 endpoint 字段
    const apiSecret = 'sk-proj-DemoToken1234567890abcdef123456'
    const multiLineDoc = [
      '# 研发联调接口配置说明',
      '说明 2',
      '说明 3',
      '说明 4',
      '说明 5',
      '说明 6',
      '说明 7',
      '## 模型接入',
      '- endpoint: https://api.example.com/v1',
      `- token: ${apiSecret}`,
    ].join('\n')
    const selStart = multiLineDoc.indexOf(apiSecret)
    const selEnd = selStart + apiSecret.length
    const selectedOnly = buildFindingFromSelection(multiLineDoc, selStart, selEnd)
    expect(selectedOnly).not.toBeNull()
    expect(selectedOnly?.lineStart).toBe(10)
    expect(selectedOnly?.lineEnd).toBe(10)
    expect(selectedOnly?.blockStart).toBe(selStart)
    expect(selectedOnly?.blockEnd).toBe(selEnd)
    expect(selectedOnly?.defaultReplacementMode).toBe('secret_only')
    expect(selectedOnly?.primaryField).toBe('token')
    expect(Object.keys(selectedOnly?.fields ?? {})).toEqual(['token'])
    expect(selectedOnly?.fields.endpoint).toBeUndefined()
    expect(selectedOnly?.fields.token).toBe(apiSecret)

    // PEM、数据库连接串与普通自定义选区均严格保留单字段且不扩展区间
    const pemText = '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----'
    const pemFinding = buildFindingFromSelection(pemText, 0, pemText.length)
    expect(pemFinding?.primaryField).toBe('private_key')
    expect(Object.keys(pemFinding?.fields ?? {})).toEqual(['private_key'])

    const dbText = 'postgres://svc:S3cur3Pass99@db.prod.internal:5432/orders'
    const dbFinding = buildFindingFromSelection(dbText, 0, dbText.length)
    expect(dbFinding?.primaryField).toBe('url')
    expect(Object.keys(dbFinding?.fields ?? {})).toEqual(['url'])

    const customStart = sampleContent.indexOf('按季度轮换')
    const custom = buildFindingFromSelection(sampleContent, customStart, customStart + 5)
    expect(custom).not.toBeNull()
    expect(custom?.credentialKind).toBe('secret')
    expect(custom?.primaryField).toBe('value')
    expect(custom?.fields.value).toBe('按季度轮换')
    expect(custom?.blockStart).toBe(customStart)
    expect(custom?.blockEnd).toBe(customStart + 5)
    expect(custom?.secretSpans[0]).toMatchObject({ start: customStart, end: customStart + 5 })
  })

  it('computeRemainingLlmWarnings 在仅改动其他行时不绕过 LLM 告警，替换为凭据占位符后自动解除', () => {
    const original = ['第一行说明', '内部口令：s3cr3t-pass-987654321', '第三行'].join('\n')
    const warnings: DreamSecretWarning[] = [
      {
        label: '内部口令',
        lineStart: 2,
        lineEnd: 2,
        maskedSnippet: 's3cr…4321',
        source: 'llm',
      },
    ]

    const editedOtherLine = ['第一行补充说明', '内部口令：s3cr3t-pass-987654321', '第三行'].join(
      '\n',
    )
    expect(
      computeRemainingLlmWarnings({
        warnings,
        draftContent: editedOtherLine,
        initialContent: original,
        deterministicFindings: [],
        resolvedWarnings: new Set(),
      }),
    ).toHaveLength(1)

    const replaced = ['第一行补充说明', '内部口令：{{cred:internal-pass}}', '第三行'].join('\n')
    expect(
      computeRemainingLlmWarnings({
        warnings,
        draftContent: replaced,
        initialContent: original,
        deterministicFindings: [],
        resolvedWarnings: new Set(),
      }),
    ).toHaveLength(0)
  })

  it('syncTidyPreviewAfterExtract 同步更新前后正文、版本号、完整性指标并移除已处理告警', () => {
    const beforeContent = sampleContent
    const proposedContent = `${sampleContent}\n补充一行规范`
    const preview: SingleTidyPreviewResponse = {
      shortId: 'm-ab2345',
      needed: true,
      baseVersion: 4,
      reason: '结构待整理',
      before: {
        title: '部署说明',
        summary: null,
        content: beforeContent,
        topics: ['deploy'],
        disclosure: null,
      },
      proposed: {
        title: '部署说明',
        summary: '部署摘要',
        content: proposedContent,
        topics: ['deploy'],
        disclosure: null,
        changeSummary: '整理结构',
        archivedNotes: [],
      },
      preCleanedFixes: [],
      integrity: checkCaptureIntegrity(beforeContent, proposedContent),
      secretWarnings: [
        {
          label: 'GitHub 令牌',
          credentialKind: 'api',
          suggestedSlug: 'github-token',
          lineStart: 3,
          lineEnd: 3,
          maskedSnippet: 'ghp_12…1234',
          source: 'deterministic',
        },
      ],
    }

    const start = beforeContent.indexOf(sampleSecret)
    const end = start + sampleSecret.length
    const replaced = `${beforeContent.slice(0, start)}{{cred:github-token}}${beforeContent.slice(end)}`

    const next = syncTidyPreviewAfterExtract(preview, {
      replacedContent: replaced,
      nextVersion: 5,
      replacements: [{ start, end, placeholder: '{{cred:github-token}}' }],
      warningIndex: 0,
    })

    expect(next.baseVersion).toBe(5)
    expect(next.before.content).toContain('{{cred:github-token}}')
    expect(next.before.content).not.toContain(sampleSecret)
    expect(next.proposed.content).toContain('{{cred:github-token}}')
    expect(next.proposed.content).not.toContain(sampleSecret)
    expect(next.secretWarnings).toEqual([])
    expect(next.integrity.credsAfter).toBe(1)
  })

  it('query 参数解析严格校验正整数行号与布尔标志', () => {
    expect(parsePositiveIntQuery('12')).toBe(12)
    expect(parsePositiveIntQuery(['7', '8'])).toBe(7)
    expect(parsePositiveIntQuery('0')).toBeNull()
    expect(parsePositiveIntQuery('-3')).toBeNull()
    expect(parsePositiveIntQuery('12px')).toBeNull()
    expect(parsePositiveIntQuery(undefined)).toBeNull()

    expect(isTruthyQueryFlag('1')).toBe(true)
    expect(isTruthyQueryFlag('true')).toBe(true)
    expect(isTruthyQueryFlag(['1'])).toBe(true)
    expect(isTruthyQueryFlag('0')).toBe(false)
    expect(isTruthyQueryFlag(undefined)).toBe(false)
  })
})

describe('SourceLinesViewer 与 extract_credential 卡片渲染', () => {
  it('SourceLinesViewer.scrollToLine 命中合法行号时局部滚动并高亮，越界返回 false', async () => {
    vi.useFakeTimers()
    const scrollTo = vi.fn()
    const mockRow = {
      getBoundingClientRect: () => ({ top: 240, bottom: 262, height: 22 }),
    }
    const mockRoot = {
      querySelector: vi.fn((selector: string) =>
        selector === 'tr[data-source-line="2"]' ? mockRow : null,
      ),
    }
    const mockScroll = {
      scrollTop: 0,
      scrollHeight: 600,
      clientHeight: 200,
      parentElement: null,
      getBoundingClientRect: () => ({ top: 100, bottom: 300, height: 200 }),
      scrollTo,
    }

    const setupFn = (
      SourceLinesViewer as unknown as {
        setup: (p: Record<string, unknown>, ctx: SetupContext) => Record<string, unknown>
      }
    ).setup
    let exposed: { scrollToLine: (line: number) => boolean } | null = null
    let state: Record<string, unknown> = {}

    const Probe: Component = {
      props: (SourceLinesViewer as unknown as { props: Record<string, unknown> }).props,
      setup(p: Record<string, unknown>, ctx: SetupContext) {
        state = setupFn(p, {
          ...ctx,
          expose: (obj: Record<string, unknown>) => {
            exposed = obj as { scrollToLine: (line: number) => boolean }
          },
        } as unknown as SetupContext)
        return () => h('div')
      },
    }

    const app = createSSRApp({
      render: () => h(Probe, { content: 'line 1\nline 2\nline 3' }),
    })
    await renderToString(app)

    expect(exposed).not.toBeNull()
    ;(state.rootRef as { value: unknown }).value = mockRoot
    ;(state.scrollRef as { value: unknown }).value = mockScroll

    expect(exposed!.scrollToLine(2)).toBe(true)
    expect((state.highlightedLine as { value: number | null }).value).toBe(2)
    await nextTick()
    expect(scrollTo).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(2600)
    expect((state.highlightedLine as { value: number | null }).value).toBeNull()

    expect(exposed!.scrollToLine(0)).toBe(false)
    expect(exposed!.scrollToLine(99)).toBe(false)
  })

  it('DreamSuggestionCard 在 extract_credential 模式下渲染告警列表、带行号源码与「转为凭据」主操作', async () => {
    vi.stubGlobal('window', {
      innerWidth: 1440,
      innerHeight: 900,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })

    const secret = 'ghp_1234567890abcdef1234567890abcdef1234' // gitleaks:allow
    const suggestion: DreamSuggestionView = {
      id: '44444444-4444-4444-8444-444444444444',
      kind: 'extract_credential',
      entryIds: ['55555555-5555-4555-8555-555555555555'],
      entryVersions: [2],
      keepId: null,
      entries: [
        {
          id: '55555555-5555-4555-8555-555555555555',
          shortId: 'm-cred01',
          kind: 'entry',
          title: '发布配置',
          summary: null,
          content: `## 令牌\ntoken=${secret}`,
          topics: ['release'],
          envs: ['prod'],
          realms: ['work'],
          projects: [],
          runtimes: [],
          version: 2,
          isPinned: false,
          bootMode: 'none',
          disclosure: null,
          updatedAt: '2026-11-01T00:00:00.000Z',
        },
      ],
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
          lineStart: 2,
          lineEnd: 2,
          maskedSnippet: 'ghp_12…1234',
          source: 'deterministic',
        },
      ],
      reason: '检测到正文含疑似明文凭据',
      status: 'pending',
      createdAt: '2026-11-01T00:00:00.000Z',
      decidedAt: null,
    }

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { render: () => null } },
        { path: '/memories', name: 'memories', component: { render: () => null } },
      ],
    })
    await router.push('/')
    await router.isReady()

    const app = createSSRApp({
      render: () => h(DreamSuggestionCard as never, { suggestion, layout: 'inspector' } as never),
    })
    app.use(router)
    app.use(VueQueryPlugin, { queryClient: new QueryClient() })
    const html = await renderToString(app)

    expect(html).toContain('提取凭据')
    expect(html).toContain('GitHub 令牌')
    expect(html).toContain('data-source-line="2"')
    expect(html).toContain('转为凭据')
    expect(html).toContain('定位')
  })
})
