import type { ApiKeyView, CredentialMeta, EntryListItem } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import BootPreviewSidebar from '../components/BootPreviewSidebar.vue'
import CredentialReadRail from '../components/CredentialReadRail.vue'
import MemoryListRow from '../components/MemoryListRow.vue'
import SceneScopePicker from '../components/SceneScopePicker.vue'
import PropertyList from '../components/ui/PropertyList.vue'
import SaveBar from '../components/ui/SaveBar.vue'
import TopicTagList from '../components/ui/TopicTagList.vue'

async function renderSsr(component: unknown, props: Record<string, unknown>): Promise<string> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/memories', name: 'memories', component: { render: () => null } },
      { path: '/credentials', name: 'credentials', component: { render: () => null } },
      { path: '/settings/:tab?', name: 'settings', component: { render: () => null } },
    ],
  })
  await router.push('/memories')
  await router.isReady()

  const app = createSSRApp({
    render: () => h(component as never, props as never),
  })
  app.use(router)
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

  it('BootPreviewSidebar 按语义轻重分层渲染密钥特性、附带 :title 且不含易孤立的折行竖线', async () => {
    const key: ApiKeyView = {
      id: '11111111-1111-4111-8111-111111111111',
      name: '主力开发终端',
      prefix: 'kk_abc123',
      runtimeFamily: 'claudecode',
      envs: ['mac'],
      allowedRealms: ['alpha-platform', 'beta-security-team'],
      focusRealms: ['alpha-platform'],
      canWrite: true,
      canResolveCredentials: true,
      createdAt: '2026-11-28T00:00:00Z',
      lastUsedAt: '2026-12-01T00:00:00Z',
      revokedAt: null,
    }
    const html = await renderSsr(BootPreviewSidebar, {
      keys: [key],
      selectedKey: key,
      projectSuggestions: ['kioku'],
      envSuggestions: ['mac'],
      realmSuggestions: ['alpha-platform'],
      runtimeSuggestions: ['claudecode'],
      preview: null,
      loading: false,
      keyId: key.id,
      project: '',
      env: '',
      realm: '',
      runtime: '',
      advancedOpen: false,
    })

    expect(html).toContain('k-meta-kv')
    expect(html).toContain('trait-pill')
    expect(html).toContain('is-focus')
    expect(html).toContain('title="允许：alpha-platform/beta-security-team"')
    expect(html).not.toContain('k-meta-sep')
  })

  it('CredentialReadRail 侧栏使用不堆叠的紧凑 PropertyList 并保护引用字段标签', async () => {
    const credential: CredentialMeta = {
      id: '22222222-2222-4222-8222-222222222222',
      slug: 'prod-postgres-primary-connection-string',
      label: '生产主库凭据',
      kind: 'database',
      description: '用于读写主库',
      allowedRealms: ['infra-prod'],
      fieldMeta: [
        { name: 'dsn', label: '连接串', secret: true },
        { name: 'readonly_replica_dsn', label: '只读从库', secret: true },
      ],
      primaryField: 'dsn',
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
