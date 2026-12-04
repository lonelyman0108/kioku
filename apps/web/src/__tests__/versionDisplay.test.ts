import { formatBuildInfoText, parseVersionDisplay } from '@kioku/contracts'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'

import AboutSettings from '../components/AboutSettings.vue'
import { ME_KEY } from '../composables/useSession'
import { setLocalePreference, syncLocaleFromStorage } from '../i18n'
import { buildUserMenuGroups } from '../layouts/ConsoleLayout.vue'

afterEach(() => {
  syncLocaleFromStorage()
})

describe('顶栏账号菜单与构建版本展示纯逻辑', () => {
  it('顶栏用户菜单包含身份头、账号与登录设备、主题、语言、退出登录 5 组且不含版本号', () => {
    const onSelectTheme = vi.fn()
    const onSelectLocale = vi.fn()
    const onLogout = vi.fn()

    const groups = buildUserMenuGroups({
      displayName: '林木',
      username: 'owner',
      currentTheme: 'dark',
      onSelectTheme,
      currentLocale: 'system',
      onSelectLocale,
      onLogout,
    })

    expect(groups).toHaveLength(5)
    expect(groups[0]).toEqual([{ type: 'label', label: '林木', description: 'owner' }])
    expect(groups[1]?.map((item) => item.label)).toEqual(['账号与登录设备'])

    const themeGroup = groups[2] ?? []
    expect(themeGroup[0]).toEqual({ type: 'label', label: '主题' })
    const darkItem = themeGroup.find((item) => item.label === '深色')
    const lightItem = themeGroup.find((item) => item.label === '浅色')
    expect(darkItem?.checked).toBe(true)
    expect(lightItem?.checked).toBe(false)
    lightItem?.onSelect?.(new Event('select'))
    expect(onSelectTheme).toHaveBeenCalledWith('light')

    const localeGroup = groups[3] ?? []
    expect(localeGroup[0]).toEqual({ type: 'label', label: '语言' })
    expect(localeGroup.slice(1).map((item) => item.label)).toEqual([
      '跟随系统',
      '简体中文',
      '繁體中文',
      'English',
    ])
    const systemLocaleItem = localeGroup.find((item) => item.label === '跟随系统')
    const enLocaleItem = localeGroup.find((item) => item.label === 'English')
    expect(systemLocaleItem?.checked).toBe(true)
    expect(enLocaleItem?.checked).toBe(false)
    enLocaleItem?.onSelect?.(new Event('select'))
    expect(onSelectLocale).toHaveBeenCalledWith('en')

    expect(groups[4]?.map((item) => item.label)).toEqual(['退出登录'])
    groups[4]?.[0]?.onSelect?.(new Event('select'))
    expect(onLogout).toHaveBeenCalledTimes(1)

    const allLabels = groups.flat().map((item) => item.label ?? '')
    expect(allLabels.some((label) => /kioku|v\d|edge|dirty/i.test(label))).toBe(false)
  })

  it('顶栏用户菜单在英文与繁中下同步本地化，同时保留语言原生名称', () => {
    setLocalePreference('en')
    const enGroups = buildUserMenuGroups({
      displayName: 'Owner',
      username: 'owner',
      currentTheme: 'system',
      onSelectTheme: vi.fn(),
      currentLocale: 'en',
      onSelectLocale: vi.fn(),
      onLogout: vi.fn(),
    })
    expect(enGroups[1]?.[0]?.label).toBe('Account & devices')
    expect(enGroups[2]?.[0]?.label).toBe('Theme')
    expect(enGroups[3]?.[0]?.label).toBe('Language')
    expect(enGroups[3]?.slice(1).map((item) => item.label)).toEqual([
      'System',
      '简体中文',
      '繁體中文',
      'English',
    ])
    expect(enGroups[4]?.[0]?.label).toBe('Sign out')

    setLocalePreference('zh-TW')
    const twGroups = buildUserMenuGroups({
      displayName: 'Owner',
      username: 'owner',
      currentTheme: 'light',
      onSelectTheme: vi.fn(),
      currentLocale: 'zh-TW',
      onSelectLocale: vi.fn(),
      onLogout: vi.fn(),
    })
    expect(twGroups[1]?.[0]?.label).toBe('帳號與登入裝置')
    expect(twGroups[2]?.[0]?.label).toBe('主題')
    expect(twGroups[3]?.[0]?.label).toBe('語言')
    expect(twGroups[3]?.slice(1).map((item) => item.label)).toEqual([
      '跟隨系統',
      '简体中文',
      '繁體中文',
      'English',
    ])
    expect(twGroups[4]?.[0]?.label).toBe('登出')
  })

  it('窄轨版本展示与构建信息复制文案保持一致', () => {
    const dirty = parseVersionDisplay('v0.7.0-39-ge702dfa-dirty', 'e702dfa1234567890')
    expect(dirty.primary).toBe('v0.7.0')
    expect(dirty.badge).toBe('dirty')
    expect(dirty.badgeTone).toBe('warn')
    expect(dirty.shortCommit).toBe('e702dfa')

    const edge = parseVersionDisplay('edge', '732203d89abcdef0123456789abcdef012345678')
    expect(edge.primary).toBe('edge')
    expect(edge.badge).toBe('732203d')
    expect(edge.badgeTone).toBe('neutral')

    const copyText = formatBuildInfoText({
      version: 'edge',
      commit: '732203d89abcdef0123456789abcdef012345678',
      builtAt: '2026-11-30T10:00:00.000Z',
    })
    expect(copyText).toContain('Kioku edge')
    expect(copyText).toContain('732203d89abcdef0123456789abcdef012345678')
    expect(copyText).toContain('2026-11-30T10:00:00.000Z')
  })

  it('AboutSettings 独立渲染服务版本、提交指纹、构建时间与复制按钮', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(ME_KEY, {
      accountId: 'acc-1',
      username: 'owner',
      displayName: 'Owner',
      locale: 'zh-CN',
      hasMasterKey: true,
      hasEmbeddingModel: false,
      hasChatModel: false,
      modelOnboardingPending: false,
      version: 'v0.8.0',
      commit: '732203d89abcdef0123456789abcdef012345678',
      builtAt: '2026-12-01T10:00:00.000Z',
    })
    const app = createSSRApp({ render: () => h(AboutSettings) })
    app.use(VueQueryPlugin, { queryClient: qc })
    const html = await renderToString(app)

    expect(html).toContain('关于')
    expect(html).toContain('v0.8.0')
    expect(html).toContain('732203d')
    expect(html).toContain('复制构建信息')
  })
})
