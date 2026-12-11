import type { CredentialMeta } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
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

  it('CredentialWorkbench 阅读态采用舒展单栏布局，默认遮蔽机密字段、标识明文字段并提供抽屉历史与宽栏密钥区', async () => {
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
    const html = await renderToString(
      createSSRApp({
        render: () =>
          h(CredentialWorkbench, {
            mode: 'read',
            credential,
            hasMasterKey: true,
            knownRealms: ['work'],
            apiKeys: [],
          }),
      }),
    )
    expect(html).not.toContain('cred-read-rail')
    expect(html).not.toContain('read-below-only')
    expect(html).not.toContain('API 凭据')
    expect(html).toContain('访问记录')
    expect(html).toContain('有权解析的访问密钥')
    expect(html).toContain('命令行注入')
    expect(html).toContain('kioku run -e VAR=openai-prod -- &lt;命令&gt;')
    expect(html).toContain('未展开，点击显示读取')
    expect(html.match(/kv-val-mask/g)?.length ?? 0).toBe(1)
    expect(html.match(/kv-val-plain-hint/g)?.length ?? 0).toBe(1)
    expect(html).toContain('head-tags-row')
    expect(html).toContain('cloud')
    expect(html).toContain('prod')
  })
})
