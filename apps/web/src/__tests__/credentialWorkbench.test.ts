import type { CredentialMeta } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import CredentialWorkbench from '../components/CredentialWorkbench.vue'

async function renderWorkbench(
  props: InstanceType<typeof CredentialWorkbench>['$props'],
): Promise<string> {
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
    render: () => h(CredentialWorkbench, props),
  })
  app.use(router)
  return renderToString(app)
}

function makeLoginCredential(overrides: Partial<CredentialMeta> = {}): CredentialMeta {
  return {
    id: '00000000-0000-4000-8000-000000000020',
    slug: 'router-admin',
    kind: 'login',
    label: '路由器管理后台',
    description: '家庭主路由管理入口',
    primaryField: 'password',
    fieldMeta: [
      { name: 'url', secret: false },
      { name: 'username', secret: false },
      { name: 'password', secret: true },
    ],
    tags: ['home'],
    uris: ['https://router.example.com', '192.0.2.1:8443', 'javascript:alert(1)'],
    username: 'admin-ops',
    allowedRealms: ['personal'],
    lastUsedAt: null,
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    ...overrides,
  }
}

describe('凭据工作台精简交互与明文直显', () => {
  it('阅读态明文直显安全可点网址与用户名，拦截非法协议链接且机密字段维持遮蔽', async () => {
    const html = await renderWorkbench({
      mode: 'read',
      credential: makeLoginCredential(),
      hasMasterKey: true,
      knownRealms: ['personal'],
      apiKeys: [],
    })

    expect(html).toContain('连接信息')
    expect(html).toContain('href="https://router.example.com"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).toContain('192.0.2.1:8443')
    expect(html).not.toContain('href="javascript:alert(1)"')
    expect(html).toContain('admin-ops')
    expect(html).toContain('password')
    expect(html).toContain('机密字段')
    expect(html.match(/k-secret-mask/g)?.length ?? 0).toBe(1)
    expect(html).not.toContain('命令行注入')
  })

  it('新建与编辑态合并为统一凭据字段列表，支持多网址、只读标识盒且去除冗余文案', async () => {
    const newHtml = await renderWorkbench({
      mode: 'new',
      credential: null,
      hasMasterKey: true,
      knownRealms: ['work'],
      apiKeys: [],
    })
    expect(newHtml).toContain('网址')
    expect(newHtml).toContain('添加网址')
    expect(newHtml).toContain('用户名')
    expect(newHtml).toContain('凭据字段')
    expect(newHtml).not.toContain('（可选）')
    expect(newHtml).not.toContain('主秘密值')
    expect(newHtml).not.toContain('附加字段')

    const editHtml = await renderWorkbench({
      mode: 'edit',
      credential: makeLoginCredential(),
      hasMasterKey: true,
      knownRealms: ['personal'],
      apiKeys: [],
    })
    expect(editHtml).toContain('编辑凭据 · router-admin')
    expect(editHtml).toContain('k-readonly-field')
    expect(editHtml).toContain('创建后不可修改')
    expect(editHtml).toContain('网址')
    expect(editHtml).toContain('添加网址')
    expect(editHtml).toContain('用户名')
    expect(editHtml).toContain('凭据字段')
    expect(editHtml).toContain('读取并显示已有值')
    expect(editHtml).not.toContain('（可选）')
    expect(editHtml).not.toContain('主秘密值')
    expect(editHtml).not.toContain('附加字段')
    expect(editHtml).not.toContain('加载已有值')
  })
})
