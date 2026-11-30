import { formatBuildInfoText, parseVersionDisplay } from '@kioku/contracts'
import { describe, expect, it, vi } from 'vitest'

import { buildUserMenuGroups } from '../layouts/ConsoleLayout.vue'

describe('顶栏账号菜单与构建版本展示纯逻辑', () => {
  it('顶栏用户菜单收口为身份头、账号与登录设备、主题、退出登录 4 组且不含版本号', () => {
    const onSelectTheme = vi.fn()
    const onLogout = vi.fn()

    const groups = buildUserMenuGroups({
      displayName: '林木',
      username: 'owner',
      currentTheme: 'dark',
      onSelectTheme,
      onLogout,
    })

    expect(groups).toHaveLength(4)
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

    expect(groups[3]?.map((item) => item.label)).toEqual(['退出登录'])
    groups[3]?.[0]?.onSelect?.(new Event('select'))
    expect(onLogout).toHaveBeenCalledTimes(1)

    const allLabels = groups.flat().map((item) => item.label ?? '')
    expect(allLabels.some((label) => /kioku|v\d|edge|dirty/i.test(label))).toBe(false)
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
})
