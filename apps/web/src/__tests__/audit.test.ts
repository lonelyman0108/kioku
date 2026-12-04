import { AUDIT_ACTIONS, type AuditLogItem, type CredentialMeta } from '@kioku/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import {
  auditActionIcon,
  auditActionLabel,
  auditCategoryParam,
  auditOutcomeBadge,
  formatAuditActor,
  formatAuditSummary,
  formatAuditTarget,
} from '../audit'
import AccountAuditSection from '../components/AccountAuditSection.vue'
import AuditEventList from '../components/AuditEventList.vue'
import CredentialReadRail from '../components/CredentialReadRail.vue'
import { setLocalePreference } from '../i18n'
import { icons } from '../icons'
import { queryClient } from '../query'

function makeItem(overrides: Partial<AuditLogItem> = {}): AuditLogItem {
  return {
    id: 1,
    category: 'credential',
    action: 'credential.resolve',
    outcome: 'ok',
    actorType: 'key',
    actorId: '11111111-1111-4111-8111-111111111111',
    actorKeyPrefix: 'kioku_abc123',
    actorName: 'Mac Terminal',
    actorRuntime: 'claudecode',
    targetType: 'credential',
    targetId: 'prod-db',
    clientIp: '198.51.100.10',
    meta: { fields: ['dsn'], purpose: 'migration', batchSize: 2 },
    createdAt: '2026-12-04T00:00:00.000Z',
    ...overrides,
  }
}

async function renderSsrBare(
  component: unknown,
  props: Record<string, unknown> = {},
): Promise<string> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/memories', name: 'memories', component: { render: () => null } },
      { path: '/credentials', name: 'credentials', component: { render: () => null } },
      { path: '/settings/:tab?', name: 'settings', component: { render: () => null } },
    ],
  })
  await router.push('/credentials')
  await router.isReady()

  const app = createSSRApp({
    render: () => h(component as never, props as never),
  })
  app.use(router)
  return renderToString(app)
}

describe('安全与变更记录前端辅助与组件渲染', () => {
  afterEach(() => {
    queryClient.clear()
  })

  it('四档筛选映射、19 个动作标签与图标及结果徽标符合规范', () => {
    setLocalePreference('zh-CN')

    expect(auditCategoryParam('all')).toBeUndefined()
    expect(auditCategoryParam('credential')).toBe('credential')
    expect(auditCategoryParam('auth_key')).toBe('auth,key')
    expect(auditCategoryParam('data_config')).toBe('data,config')

    const registeredIcons = new Set<string>(Object.values(icons))
    for (const action of AUDIT_ACTIONS) {
      expect(auditActionLabel(action)).not.toBe(action)
      expect(registeredIcons.has(auditActionIcon(action))).toBe(true)
    }

    expect(auditOutcomeBadge('ok')).toBeNull()
    expect(auditOutcomeBadge('denied')).toMatchObject({ toneClass: 'is-err' })
    expect(auditOutcomeBadge('error')).toMatchObject({ toneClass: 'is-warn' })
  })

  it('主体格式化剥离内部 key: 前缀，摘要仅走白名单绝不透出未知 meta 键', () => {
    setLocalePreference('zh-CN')

    const actor = formatAuditActor(makeItem({ actorName: 'key:Work CLI' }))
    expect(actor.primary).toBe('Work CLI')
    expect(actor.prefix).toBe('kioku_abc123')

    const summary = formatAuditSummary(
      makeItem({
        meta: {
          fields: ['token', 'secret'],
          purpose: 'ci deploy',
          unexpectedRawSecret: 'DO_NOT_RENDER_ME',
        },
      }),
    )
    expect(summary).toContain('token, secret')
    expect(summary).toContain('ci deploy')
    expect(summary).not.toContain('DO_NOT_RENDER_ME')

    const ipMismatchSummary = formatAuditSummary(
      makeItem({
        category: 'auth',
        action: 'device.claim',
        targetType: 'device_grant',
        targetId: 'grant-1',
        meta: {
          requestIp: '198.51.100.10',
          claimIp: '198.51.100.30',
          ipMismatch: true,
          issuedKeys: [{ id: '1', prefix: 'kioku_xyz', name: 'CLI', runtimeFamily: 'codex' }],
        },
      }),
    )
    expect(ipMismatchSummary).toContain('198.51.100.10')
    expect(ipMismatchSummary).toContain('198.51.100.30')

    expect(formatAuditTarget(makeItem(), { hideTarget: true })).toBeNull()
    expect(formatAuditTarget(makeItem())).toEqual({ label: null, code: 'prod-db' })
    expect(
      formatAuditTarget(
        makeItem({
          category: 'key',
          action: 'key.create',
          targetType: 'api_key',
          targetId: 'kioku_xyz',
          meta: { name: 'Mac CLI' },
        }),
      ),
    ).toEqual({ label: 'Mac CLI', code: 'kioku_xyz' })

    const approveSummary = formatAuditSummary(
      makeItem({
        category: 'auth',
        action: 'device.approve',
        targetType: 'device_grant',
        targetId: 'grant-2',
        meta: { platforms: ['claudecode', 'agy'], requestIp: '198.51.100.10' },
      }),
    )
    expect(approveSummary).toContain('Claude Code')
    expect(approveSummary).toContain('Antigravity')
    expect(approveSummary).not.toContain('claudecode')

    const noPermSummary = formatAuditSummary(
      makeItem({
        outcome: 'denied',
        targetId: null,
        meta: { reason: 'no_resolve_permission', requestedSlugs: ['prod-db', 'aws-token'] },
      }),
    )
    expect(noPermSummary).toContain('prod-db, aws-token')
  })

  it('AuditEventList 在 SSR 下正确渲染条目、拒绝标、加载更多与空态', async () => {
    setLocalePreference('zh-CN')

    const okItem = makeItem({ id: 10, outcome: 'ok' })
    const deniedItem = makeItem({
      id: 11,
      outcome: 'denied',
      targetId: 'restricted-secret',
      meta: { reason: 'realm_forbidden' },
    })
    const html = await renderSsrBare(AuditEventList, {
      items: [okItem, deniedItem],
      hasMore: true,
      emptyText: '暂无记录',
    })

    expect(html).toContain('prod-db')
    expect(html).toContain('restricted-secret')
    expect(html).toContain('is-err')
    expect(html).toContain('已拒绝')
    expect(html).toContain('超出允许场域')
    expect(html).toContain('kioku_abc123')
    expect(html).toContain('加载更多')

    const emptyHtml = await renderSsrBare(AuditEventList, {
      items: [],
      emptyText: '暂无该凭据的访问或变更记录。',
      compact: true,
      hideTarget: true,
    })
    expect(emptyHtml).toContain('暂无该凭据的访问或变更记录。')
  })

  it('CredentialReadRail 无 VueQueryPlugin 时默认折叠审计面板并展示最近取值', async () => {
    setLocalePreference('zh-CN')

    const baseCred: CredentialMeta = {
      id: '22222222-2222-4222-8222-222222222222',
      slug: 'prod-postgres',
      label: '生产数据库',
      description: null,
      kind: 'database',
      primaryField: 'dsn',
      fieldMeta: [{ name: 'dsn', secret: true }],
      tags: ['db'],
      allowedRealms: ['work'],
      lastUsedAt: null,
      createdAt: '2026-11-20T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    }

    const htmlNever = await renderSsrBare(CredentialReadRail, {
      credential: baseCred,
      references: [],
      apiKeys: [],
    })
    expect(htmlNever).toContain('最近取值')
    expect(htmlNever).toContain('尚未取值')
    expect(htmlNever).toContain('访问与变更记录')
    expect(htmlNever).toContain('aria-expanded="false"')

    const htmlUsed = await renderSsrBare(CredentialReadRail, {
      credential: { ...baseCred, lastUsedAt: '2026-12-04T00:00:00Z' },
      references: [],
      apiKeys: [],
    })
    expect(htmlUsed).toContain('datetime="2026-12-04T00:00:00Z"')
  })

  it('AccountAuditSection 渲染四档筛选、状态胶囊与 90 天保留说明且无原生复选框或下拉框', async () => {
    setLocalePreference('zh-CN')

    const html = await renderSsrBare(AccountAuditSection)
    expect(html).toContain('安全与变更记录')
    expect(html).toContain('认证与密钥')
    expect(html).toContain('数据与配置')
    expect(html).toContain('仅看拒绝与异常')
    expect(html).toContain('90')
    expect(html).not.toMatch(/type="checkbox"/)
    expect(html).not.toMatch(/<select\b/i)
  })
})
