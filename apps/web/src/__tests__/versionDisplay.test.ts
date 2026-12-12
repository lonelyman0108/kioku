import {
  API_GENERATION,
  formatBuildInfoText,
  formatDiagnosticInfoText,
  parseVersionDisplay,
  type SystemInfoResponse,
} from '@kioku/contracts'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'

import AboutSettings, { SYSTEM_INFO_KEY } from '../components/AboutSettings.vue'
import { ME_KEY } from '../composables/useSession'
import { setLocalePreference, syncLocaleFromStorage } from '../i18n'
import { buildUserMenuGroups, formatMenuVersionLabel } from '../layouts/ConsoleLayout.vue'
import { settingsRoute } from '../routes'

afterEach(() => {
  syncLocaleFromStorage()
})

describe('顶栏账号菜单与构建版本展示纯逻辑', () => {
  it('顶栏用户菜单在未传版本时保持 5 组，传入版本时底部追加跳转关于页的第 6 组', () => {
    const onSelectTheme = vi.fn()
    const onSelectLocale = vi.fn()
    const onLogout = vi.fn()

    const withoutVersion = buildUserMenuGroups({
      displayName: '林木',
      username: 'owner',
      currentTheme: 'dark',
      onSelectTheme,
      currentLocale: 'system',
      onSelectLocale,
      onLogout,
    })

    expect(withoutVersion).toHaveLength(5)
    expect(withoutVersion[0]).toEqual([{ type: 'label', label: '林木', description: 'owner' }])
    expect(withoutVersion[1]?.map((item) => item.label)).toEqual(['账号与登录设备'])

    const themeGroup = withoutVersion[2] ?? []
    expect(themeGroup[0]).toEqual({ type: 'label', label: '主题' })
    const darkItem = themeGroup.find((item) => item.label === '深色')
    const lightItem = themeGroup.find((item) => item.label === '浅色')
    expect(darkItem?.checked).toBe(true)
    expect(lightItem?.checked).toBe(false)
    lightItem?.onSelect?.(new Event('select'))
    expect(onSelectTheme).toHaveBeenCalledWith('light')

    const localeGroup = withoutVersion[3] ?? []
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

    expect(withoutVersion[4]?.map((item) => item.label)).toEqual(['退出登录'])
    withoutVersion[4]?.[0]?.onSelect?.(new Event('select'))
    expect(onLogout).toHaveBeenCalledTimes(1)

    // 正式版传入版本后在底部追加跳转关于页的入口
    const withRelease = buildUserMenuGroups({
      displayName: '林木',
      username: 'owner',
      currentTheme: 'dark',
      onSelectTheme,
      currentLocale: 'system',
      onSelectLocale,
      onLogout,
      version: parseVersionDisplay('v1.3.0', '732203d89abcdef0123456789abcdef012345678'),
    })
    expect(withRelease).toHaveLength(6)
    expect(withRelease[5]?.[0]).toMatchObject({
      label: 'Kioku v1.3.0',
      to: settingsRoute('about'),
    })

    // 非正式版菜单标签简洁呈现 dev/dirty，不重复 edge/dev
    expect(formatMenuVersionLabel(parseVersionDisplay('v1.3.0-5-gb6ea3e62'))).toBe(
      'Kioku v1.3.0 · dev',
    )
    expect(formatMenuVersionLabel(parseVersionDisplay('v1.3.0-5-gb6ea3e62-dirty'))).toBe(
      'Kioku v1.3.0 · dirty',
    )
    expect(formatMenuVersionLabel(parseVersionDisplay('edge', '732203d'))).toBe('Kioku edge')
    expect(formatMenuVersionLabel(parseVersionDisplay('dev'))).toBe('Kioku dev')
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
      version: parseVersionDisplay('v1.3.0'),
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
    expect(enGroups[5]?.[0]?.label).toBe('Kioku v1.3.0')

    setLocalePreference('zh-TW')
    const twGroups = buildUserMenuGroups({
      displayName: 'Owner',
      username: 'owner',
      currentTheme: 'light',
      onSelectTheme: vi.fn(),
      currentLocale: 'zh-TW',
      onSelectLocale: vi.fn(),
      onLogout: vi.fn(),
      version: parseVersionDisplay('v1.3.0-5-gb6ea3e62'),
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
    expect(twGroups[5]?.[0]?.label).toBe('Kioku v1.3.0 · dev')
  })

  it('非正式版标识与诊断信息复制文案保持一致', () => {
    const release = parseVersionDisplay('v1.3.0', '732203d89abcdef0123456789abcdef012345678')
    expect(release.nonReleaseTag).toBeNull()

    const dirty = parseVersionDisplay('v0.7.0-39-ge702dfa-dirty', 'e702dfa1234567890')
    expect(dirty.primary).toBe('v0.7.0')
    expect(dirty.aheadCount).toBe(39)
    expect(dirty.nonReleaseTag).toBe('dirty')
    expect(dirty.badgeTone).toBe('warn')
    expect(dirty.shortCommit).toBe('e702dfa')

    const edge = parseVersionDisplay('edge', '732203d89abcdef0123456789abcdef012345678')
    expect(edge.primary).toBe('edge')
    expect(edge.nonReleaseTag).toBe('edge')

    const copyText = formatBuildInfoText({
      version: 'edge',
      commit: '732203d89abcdef0123456789abcdef012345678',
      builtAt: '2026-11-30T10:00:00.000Z',
    })
    expect(copyText).toContain('Kioku edge')
    expect(copyText).toContain('732203d89abcdef0123456789abcdef012345678')
    expect(copyText).toContain('2026-11-30T10:00:00.000Z')
  })

  it('AboutSettings 渲染副标题、版本构建、运行环境、项目许可与可交互提交复制按钮', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const sysInfo: SystemInfoResponse = {
      build: {
        version: 'v1.3.0-5-gb6ea3e62',
        commit: 'b6ea3e62abcdef0123456789abcdef0123456789',
        builtAt: '2026-12-01T10:00:00.000Z',
        api: API_GENERATION,
      },
      runtime: {
        nodeVersion: 'v22.14.0',
        uptimeSeconds: 7500,
        logLevel: 'info',
        locale: 'zh-CN',
      },
      database: {
        version: '16.8',
        sizeBytes: 14_889_779,
        extensions: [
          { name: 'vector', installed: true, version: '0.8.0' },
          { name: 'zhparser', installed: true, version: '2.2' },
        ],
      },
      masterKey: {
        configured: true,
        keyId: '3b4c5d6e7f8a9b0c',
      },
      counts: {
        entries: 42,
        episodes: 8,
        credentials: 12,
      },
    }
    qc.setQueryData(ME_KEY, {
      accountId: 'acc-1',
      username: 'owner',
      displayName: 'Owner',
      locale: 'zh-CN',
      hasMasterKey: true,
      hasEmbeddingModel: false,
      hasChatModel: false,
      modelOnboardingPending: false,
      version: sysInfo.build.version,
      commit: sysInfo.build.commit,
      builtAt: sysInfo.build.builtAt,
    })
    qc.setQueryData(SYSTEM_INFO_KEY, sysInfo)

    const app = createSSRApp({ render: () => h(AboutSettings) })
    app.use(VueQueryPlugin, { queryClient: qc })
    const html = await renderToString(app)

    expect(html).toContain('关于')
    expect(html).toContain('查看服务版本、运行环境、数据规模与开源信息。')
    expect(html).toContain('复制诊断信息')
    expect(html).toContain('v1.3.0')
    expect(html).toContain('dev · +5')
    expect(html).toContain('b6ea3e6')
    expect(html).toContain(`API v${API_GENERATION}`)
    expect(html).toContain('Node.js v22.14.0')
    expect(html).toContain('PostgreSQL 16.8')
    expect(html).toContain('pgvector 0.8.0')
    expect(html).toContain('zhparser 2.2')
    expect(html).toContain('3b4c5d6e7f8a9b0c')
    expect(html).toContain('42 条正式记忆')
    expect(html).toContain('8 条会话摘要')
    expect(html).toContain('12 条凭据')
    expect(html).toContain('14.2 MB')
    expect(html).toContain('Apache-2.0')
    expect(html).toContain('github.com/lonelyman0108/kioku')
    // 不展示多余的文字操作提示
    expect(html).not.toContain('点击复制完整')

    const diagText = formatDiagnosticInfoText(sysInfo, 'zh-CN')
    expect(diagText).toContain('PostgreSQL 16.8')
    expect(diagText).toContain('3b4c5d6e7f8a9b0c')
  })
})
