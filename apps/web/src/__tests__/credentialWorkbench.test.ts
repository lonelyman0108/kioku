import type { CredentialMeta } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'

import CredentialWorkbench from '../components/CredentialWorkbench.vue'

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
    const html = await renderToString(
      createSSRApp({
        render: () =>
          h(CredentialWorkbench, {
            mode: 'read',
            credential: makeLoginCredential(),
            hasMasterKey: true,
            knownRealms: ['personal'],
            apiKeys: [],
          }),
      }),
    )

    expect(html).toContain('连接信息')
    expect(html).toContain('href="https://router.example.com"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).toContain('192.0.2.1:8443')
    expect(html).not.toContain('href="javascript:alert(1)"')
    expect(html).toContain('admin-ops')
    expect(html).toContain('password')
    expect(html.match(/kv-val-mask/g)?.length ?? 0).toBe(1)
  })

  it('新建与编辑态首屏提供简洁标签的网址、用户名、密码 / 密钥与附加字段，并去除冗余「可选」与全局加载按钮', async () => {
    const newHtml = await renderToString(
      createSSRApp({
        render: () =>
          h(CredentialWorkbench, {
            mode: 'new',
            credential: null,
            hasMasterKey: true,
            knownRealms: ['work'],
            apiKeys: [],
          }),
      }),
    )
    expect(newHtml).toContain('网址')
    expect(newHtml).toContain('用户名')
    expect(newHtml).toContain('密码 / 密钥')
    expect(newHtml).toContain('附加字段')
    expect(newHtml).not.toContain('（可选）')
    expect(newHtml).not.toContain('主秘密值')

    const editHtml = await renderToString(
      createSSRApp({
        render: () =>
          h(CredentialWorkbench, {
            mode: 'edit',
            credential: makeLoginCredential(),
            hasMasterKey: true,
            knownRealms: ['personal'],
            apiKeys: [],
          }),
      }),
    )
    expect(editHtml).toContain('编辑凭据 · router-admin')
    expect(editHtml).toContain('网址')
    expect(editHtml).toContain('用户名')
    expect(editHtml).toContain('密码 / 密钥')
    expect(editHtml).toContain('附加字段')
    expect(editHtml).toContain('读取并显示已有值')
    expect(editHtml).not.toContain('（可选）')
    expect(editHtml).not.toContain('主秘密值')
    expect(editHtml).not.toContain('加载已有值')
  })
})
