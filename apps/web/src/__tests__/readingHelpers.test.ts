import type { CredentialMeta } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import CredentialWorkbench from '../components/CredentialWorkbench.vue'
import MemoryCompactToc from '../components/MemoryCompactToc.vue'
import MemoryNotFoundState from '../components/MemoryNotFoundState.vue'

describe('阅读辅助组件渲染', () => {
  it('MemoryCompactToc 在常规三栏下渲染紧凑折叠小节目录，在宽屏轨模式下渲染平铺列表', async () => {
    const sections = [
      { heading: '架构概览', displayHeading: '架构概览', charCount: 420 },
      { heading: '权限边界', displayHeading: '权限边界', charCount: 310 },
    ]
    const compactHtml = await renderToString(
      createSSRApp({
        render: () => h(MemoryCompactToc, { sections, variant: 'compact' }),
      }),
    )
    expect(compactHtml).toContain('<details')
    expect(compactHtml).toContain('k-disclosure')
    expect(compactHtml).toContain('小节目录')
    expect(compactHtml).toContain('架构概览')
    expect(compactHtml).toContain('权限边界')

    const railHtml = await renderToString(
      createSSRApp({
        render: () => h(MemoryCompactToc, { sections, variant: 'rail' }),
      }),
    )
    expect(railHtml).not.toContain('<details')
    expect(railHtml).toContain('k-rail-heading')
    expect(railHtml).toContain('架构概览')
  })

  it('MemoryNotFoundState 为悬空断链提供返回上一条与结构检查入口', async () => {
    const html = await renderToString(
      createSSRApp({
        render: () => h(MemoryNotFoundState, { shortId: 'm-999999' }),
      }),
    )
    expect(html).toContain('未找到该记忆')
    expect(html).toContain('m-999999')
    expect(html).toContain('返回上一条')
    expect(html).toContain('打开结构检查')
  })

  it('CredentialWorkbench 阅读态采用舒展单栏布局，以锁图标区分明暗字段、移除命令行注入并展示关联访问密钥', async () => {
    const credential: CredentialMeta = {
      id: '00000000-0000-4000-8000-000000000010',
      slug: 'openai-prod',
      kind: 'api',
      label: 'OpenAI 生产密钥',
      description: '用于生产整理',
      primaryField: 'api_key',
      fieldMeta: [
        { name: 'endpoint', label: '接口地址', secret: false },
        { name: 'api_key', label: 'API Key', secret: true },
      ],
      tags: ['cloud', 'prod'],
      uris: [],
      username: null,
      allowedRealms: ['work'],
      lastUsedAt: null,
      createdAt: '2026-11-30T10:00:00Z',
      updatedAt: '2026-11-30T10:00:00Z',
    }
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/credentials', name: 'credentials', component: { render: () => null } },
        { path: '/settings/:tab?', name: 'settings', component: { render: () => null } },
      ],
    })
    await router.push('/credentials')
    await router.isReady()
    const app = createSSRApp({
      render: () =>
        h(CredentialWorkbench, {
          mode: 'read',
          credential,
          hasMasterKey: true,
          knownRealms: ['work'],
          apiKeys: [],
        }),
    })
    app.use(router)
    const html = await renderToString(app)
    expect(html).not.toContain('cred-read-rail')
    expect(html).not.toContain('read-below-only')
    expect(html).not.toContain('API 凭据')
    expect(html).not.toContain('命令行注入')
    expect(html).toContain('访问记录')
    expect(html).toContain('关联访问密钥')
    expect(html).toContain('明文字段')
    expect(html).toContain('机密字段')
    expect(html.match(/k-secret-mask/g)?.length ?? 0).toBe(1)
    expect(html).toContain('head-tags-row')
    expect(html).toContain('cloud')
    expect(html).toContain('prod')
  })
})
