import type { CredentialMeta, EntryDetailResponse, EntryListItem } from '@kioku/contracts'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { describe, expect, it, vi } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

vi.mock('../markdown', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../markdown')>()
  return {
    ...actual,
    renderMarkdown: (source: string) => `<p>${source}</p>`,
  }
})

import CredentialReadRail from '../components/CredentialReadRail.vue'
import MemoryEditor from '../components/MemoryEditor.vue'
import MemoryListRow from '../components/MemoryListRow.vue'
import MemoryReadMeta from '../components/MemoryReadMeta.vue'
import SceneScopePicker from '../components/SceneScopePicker.vue'
import PropertyList from '../components/ui/PropertyList.vue'
import SaveBar from '../components/ui/SaveBar.vue'
import TopicTagList from '../components/ui/TopicTagList.vue'
import { ME_KEY } from '../composables/useSession'

async function renderSsr(
  component: unknown,
  props: Record<string, unknown>,
  seedQueryCache?: (qc: QueryClient) => void,
): Promise<string> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/memories', name: 'memories', component: { render: () => null } },
      { path: '/organize', name: 'organize', component: { render: () => null } },
      { path: '/credentials', name: 'credentials', component: { render: () => null } },
      { path: '/settings/:tab?', name: 'settings', component: { render: () => null } },
    ],
  })
  await router.push('/memories')
  await router.isReady()

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        enabled: false,
      },
    },
  })
  seedQueryCache?.(queryClient)

  const app = createSSRApp({
    render: () => h(component as never, props as never),
  })
  app.use(router)
  app.use(VueQueryPlugin, { queryClient })
  return renderToString(app)
}

describe('全仓属性账本、窄栏防溢出与芯片提示渲染行为', () => {
  it('SceneScopePicker 为可选 slug 芯片渲染截断类、客户端图标与完整 :title 提示', async () => {
    const longProject = 'enterprise-platform-observability-core-prod'
    const longRealm = 'platform-security-boundary-prod'
    const html = await renderSsr(SceneScopePicker, {
      modelValue: {
        projects: [longProject],
        envs: ['mac'],
        realms: [longRealm],
        runtimes: ['claudecode'],
      },
      facets: {
        projects: [longProject],
        envs: ['mac'],
        realms: [longRealm],
        runtimes: ['claudecode'],
        topics: [],
      },
    })

    expect(html).toContain('scope-grid')
    expect(html).toContain(`title="${longProject}"`)
    expect(html).toContain(`title="${longRealm}"`)
    expect(html).toContain('max-w-full')
    expect(html).toContain('truncate')
    expect(html).toContain('Claude Code')
  })

  it('CredentialReadRail 侧栏使用不堆叠的紧凑 PropertyList 并保护引用字段标签', async () => {
    const credential: CredentialMeta = {
      id: '22222222-2222-4222-8222-222222222222',
      slug: 'prod-postgres-primary-connection-string',
      label: '生产主库凭据',
      kind: 'database',
      description: '用于读写主库',
      tags: ['db'],
      allowedRealms: ['infra-prod'],
      fieldMeta: [
        { name: 'dsn', label: '连接串', secret: true },
        { name: 'readonly_replica_dsn', label: '只读从库', secret: true },
      ],
      primaryField: 'dsn',
      lastUsedAt: null,
      createdAt: '2026-11-20T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    }
    const html = await renderSsr(CredentialReadRail, {
      credential,
      references: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          shortId: 'm-9a8b7c',
          title: '主库运维手册',
          fields: ['readonly_replica_dsn'],
          updatedAt: '2026-12-01T00:00:00Z',
        },
      ],
      apiKeys: [],
    })

    expect(html).toContain('prop-list-wrap')
    expect(html).toContain('is-compact')
    expect(html).toContain('stack-never')
    expect(html).toContain('title="#readonly_replica_dsn"')
  })

  it('MemoryListRow 为项目与场景标签统一补充 :title 提示', async () => {
    const item: EntryListItem = {
      id: '44444444-4444-4444-8444-444444444444',
      shortId: 'm-123abc',
      kind: 'entry',
      title: '前端排版约定',
      summary: '摘要',
      disclosure: null,
      isPinned: false,
      bootMode: 'none',
      envs: ['mac'],
      realms: ['personal-long-realm'],
      projects: ['super-long-project-identifier'],
      runtimes: [],
      topics: ['frontend'],
      validTo: null,
      verifiedAt: null,
      lastChangeSummary: null,
      charCount: 320,
      version: 1,
      dreamChecked: true,
      createdAt: '2026-11-30T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      deletedAt: null,
    }
    const html = await renderSsr(MemoryListRow, {
      item,
      tab: 'all',
      selectedId: null,
      batchMode: false,
      batchEligible: false,
      batchSelected: false,
      batchAtMax: false,
    })

    expect(html).toContain('title="super-long-project-identifier"')
    expect(html).toContain('title="personal-long-realm"')
  })

  it('PropertyList 支持 stack 策略，TopicTagList 支持删除线，SaveBar 渲染变更条', async () => {
    const widePropHtml = await renderSsr(PropertyList, {
      density: 'compact',
      stack: 'wide',
      groups: [[{ key: 'displayName', label: '显示名', value: 'LM' }]],
    })
    expect(widePropHtml).toContain('stack-wide')

    const strikeTopicsHtml = await renderSsr(TopicTagList, {
      topics: ['legacy-tag'],
      strikethrough: true,
    })
    expect(strikeTopicsHtml).toContain('is-strikethrough')
    expect(strikeTopicsHtml).toContain('k-tag-topic-text')

    const saveBarHtml = await renderSsr(SaveBar, {
      count: 1,
      changes: [
        {
          label: '接口地址',
          before: 'https://old.example.com/v1',
          after: 'https://new-very-long-gateway.example.com/openai/v1',
        },
      ],
    })
    expect(saveBarHtml).toContain('save-bar')
    expect(saveBarHtml).toContain('1 项未保存')
    expect(saveBarHtml).toContain('查看变更')
  })
})

function makeEntry(
  overrides: Partial<EntryDetailResponse['entry']> = {},
): EntryDetailResponse['entry'] {
  return {
    id: '55555555-5555-4555-8555-555555555555',
    shortId: 'm-234abc',
    kind: 'entry',
    title: '前端布局与紧凑元信息约定',
    summary: '在阅读态保持元数据紧凑与通栏现行概要舒展展示。',
    content: '正文内容示例，用于验证详情阅读态结构与顺序。',
    disclosure: null,
    isPinned: false,
    bootMode: 'none',
    envs: [],
    realms: [],
    projects: [],
    runtimes: [],
    topics: [],
    deviceKey: null,
    projectSlug: null,
    validTo: null,
    verifiedAt: null,
    lastChangeSummary: null,
    version: 5,
    createdAt: '2026-11-28T08:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    deletedAt: null,
    ...overrides,
  }
}

describe('记忆阅读态紧凑元数据条与头部短 ID 排布渲染行为', () => {
  const fixedNow = new Date('2026-12-01T12:00:00Z')

  it('典型条目在桌面态呈现主题左、已核实右与独立通栏召回时机行', async () => {
    const html = await renderSsr(MemoryReadMeta, {
      entry: makeEntry({
        topics: ['frontend', 'layout'],
        verifiedAt: '2026-12-01T11:30:00Z',
        disclosure: '调整阅读态头部信息密度或元信息布局时召回此规范。',
      }),
      isPhone: false,
      now: fixedNow,
    })

    expect(html).toContain('read-meta-bar')
    expect(html).not.toContain('prop-list-wrap')
    expect(html).toContain('meta-top-row')
    expect(html).not.toContain('is-scalars-only')
    expect(html).toContain('meta-topics')
    expect(html).toContain('meta-scalars')
    expect(html).toContain('meta-disclosure-row')
    expect(html).not.toContain('meta-scope-row')
    expect(html).toContain('frontend')
    expect(html).toContain('layout')
    expect(html).toContain('已核实')
    expect(html).toContain('召回时机')
    expect(html).toContain('调整阅读态头部信息密度或元信息布局时召回此规范。')
    expect(html.indexOf('meta-topics')).toBeLessThan(html.indexOf('meta-scalars'))
    expect(html.indexOf('meta-top-row')).toBeLessThan(html.indexOf('meta-disclosure-row'))
  })

  it('仅含已核实或有效期且无主题时靠左自然排布、不悬空右漂，无元信息时不渲染空条', async () => {
    const scalarsOnlyHtml = await renderSsr(MemoryReadMeta, {
      entry: makeEntry({
        topics: [],
        validTo: '2026-11-30T08:00:00Z',
        verifiedAt: '2026-12-01T11:00:00Z',
        disclosure: null,
      }),
      isPhone: false,
      now: fixedNow,
      expiredNow: true,
    })

    expect(scalarsOnlyHtml).toContain('meta-top-row')
    expect(scalarsOnlyHtml).toContain('is-scalars-only')
    expect(scalarsOnlyHtml).not.toContain('meta-topics')
    expect(scalarsOnlyHtml).toContain('meta-scalars')
    expect(scalarsOnlyHtml).toContain('有效期')
    expect(scalarsOnlyHtml).toContain('已核实')
    expect(scalarsOnlyHtml).toContain('k-meta-sep')
    expect(scalarsOnlyHtml).toContain('text-warning')

    const emptyHtml = await renderSsr(MemoryReadMeta, {
      entry: makeEntry(),
      isPhone: false,
      now: fixedNow,
    })
    expect(emptyHtml).not.toContain('read-meta-bar')
  })

  it('会话摘要与回收站条目存在范围时渲染独立紧凑范围行、完整提示且不截断长范围值，并展示信号要点', async () => {
    const longProject = 'enterprise-platform-observability-core-prod'
    const longRealm = 'platform-security-boundary-prod'
    const episodeHtml = await renderSsr(MemoryReadMeta, {
      entry: makeEntry({
        kind: 'episode',
        topics: ['gateway'],
        projects: [longProject],
        envs: ['mac'],
        realms: [longRealm],
        runtimes: ['claudecode'],
        validTo: '2099-01-01T00:00:00Z',
        disclosure: '记录网关超时排查中的重试退避参数与连接池上限。',
      }),
      isPhone: false,
      now: fixedNow,
    })

    expect(episodeHtml).toContain('meta-scope-row')
    expect(episodeHtml).toContain(`title="项目 ${longProject}"`)
    expect(episodeHtml).toContain(`title="场域 ${longRealm}"`)
    expect(episodeHtml).not.toContain('k-meta-kv-val k-truncate')
    expect(episodeHtml).toContain('Claude Code')
    expect(episodeHtml).toContain('信号要点')
    expect(episodeHtml).toContain('记录网关超时排查中的重试退避参数与连接池上限。')
    expect(episodeHtml.indexOf('meta-top-row')).toBeLessThan(episodeHtml.indexOf('meta-scope-row'))
    expect(episodeHtml.indexOf('meta-scope-row')).toBeLessThan(
      episodeHtml.indexOf('meta-disclosure-row'),
    )

    const deletedGlobalHtml = await renderSsr(MemoryReadMeta, {
      entry: makeEntry({
        deletedAt: '2026-12-01T09:00:00Z',
      }),
      isPhone: false,
      now: fixedNow,
    })
    expect(deletedGlobalHtml).toContain('meta-scope-row')
    expect(deletedGlobalHtml).toContain('全局通用')
  })

  it('手机态保留内联主题预览与折叠元信息面板', async () => {
    const phoneHtml = await renderSsr(MemoryReadMeta, {
      entry: makeEntry({
        topics: ['alpha', 'beta', 'gamma', 'delta'],
        verifiedAt: '2026-12-01T11:30:00Z',
        disclosure: '移动端折叠在元信息详情内。',
      }),
      isPhone: true,
      now: fixedNow,
    })

    expect(phoneHtml).not.toContain('read-meta-bar')
    expect(phoneHtml).toContain('mobile-topics-inline')
    expect(phoneHtml).toContain('alpha')
    expect(phoneHtml).toContain('gamma')
    expect(phoneHtml).not.toContain('delta')
    expect(phoneHtml).toContain('k-disclosure mobile-meta-fold')
    expect(phoneHtml).toMatch(/class="mobile-meta-toggle"[^>]*aria-controls="[^"]+"/)
    expect(phoneHtml).toContain('mobile-meta-toggle')
    expect(phoneHtml).toContain('aria-expanded="false"')
    expect(phoneHtml).toContain('元信息详情')
    expect(phoneHtml).toContain('另有 1 个主题')
  })

  it('MemoryEditor 阅读态头部将短 ID 置于版本紧右侧、更新时间之前，并清理死分隔符', async () => {
    const detail: EntryDetailResponse = {
      entry: makeEntry({
        shortId: 'm-234abc',
        version: 5,
        isPinned: true,
        bootMode: 'full',
        topics: ['frontend'],
        verifiedAt: '2026-12-01T11:30:00Z',
        disclosure: '调整记忆详情页排版时触发。',
        summary: '通栏现行概要正文内容。',
      }),
      outboundLinks: [],
      backlinks: [],
      credentialRefs: [],
      pendingSuggestionCount: 2,
    }

    const html = await renderSsr(MemoryEditor, { shortId: 'm-234abc' }, (qc) => {
      qc.setQueryData(ME_KEY, {
        accountId: 'acc-1',
        username: 'owner',
        displayName: 'Owner',
        locale: 'zh-CN',
        hasMasterKey: true,
        hasEmbeddingModel: true,
        hasChatModel: true,
        modelOnboardingPending: false,
        version: 'edge',
        commit: 'abcdef1234567890',
        builtAt: '2026-12-01T00:00:00Z',
      })
      qc.setQueryData(['entry', 'm-234abc'], detail)
    })

    const statusStart = html.indexOf('class="head-status-line"')
    expect(statusStart).toBeGreaterThan(-1)
    const statusChunk = html.slice(statusStart, html.indexOf('</header>', statusStart))

    expect(statusChunk).not.toContain('status-sep')
    expect(statusChunk).toContain('ID：')
    expect(statusChunk).toContain('aria-label="复制短 ID m-234abc"')

    const idxVersion = statusChunk.indexOf('版本 5')
    const idxCopyId = statusChunk.indexOf('status-copy-id')
    const idxTime = statusChunk.indexOf('<time')
    const idxChars = statusChunk.indexOf('约 ')
    const idxPending = statusChunk.indexOf('待确认建议（2）')

    expect(idxVersion).toBeGreaterThan(-1)
    expect(idxCopyId).toBeGreaterThan(idxVersion)
    expect(idxTime).toBeGreaterThan(idxCopyId)
    expect(idxChars).toBeGreaterThan(idxTime)
    expect(idxPending).toBeGreaterThan(idxChars)

    const idxMetaBar = html.indexOf('read-meta-bar')
    const idxSummary = html.indexOf('summary-block')
    expect(idxMetaBar).toBeGreaterThan(-1)
    expect(idxSummary).toBeGreaterThan(idxMetaBar)
    expect(html).toContain('通栏现行概要正文内容。')
  })
})
