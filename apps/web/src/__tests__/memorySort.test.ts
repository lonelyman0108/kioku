import { describe, expect, it, vi } from 'vitest'

import { buildMemorySortMenuItems, memorySortIcon } from '../components/MemorySortMenu.vue'
import { icons } from '../icons'
import {
  loadMemorySortPreference,
  MEMORY_SORT_STORAGE_KEY,
  nextMemorySortOnModeSelect,
  parseMemorySortPreference,
  resolveEffectiveMemorySort,
  saveMemorySortPreference,
} from '../memorySort'

describe('记忆列表排序偏好、状态解析与菜单构建', () => {
  it('偏好读写支持字段与方向并安全兜底非法值与存储异常', () => {
    expect(parseMemorySortPreference('updated:desc')).toEqual({ mode: 'updated', dir: 'desc' })
    expect(parseMemorySortPreference('recalled:asc')).toEqual({ mode: 'recalled', dir: 'asc' })
    expect(parseMemorySortPreference('chars')).toEqual({ mode: 'chars', dir: 'desc' })
    expect(parseMemorySortPreference('created:bad')).toEqual({ mode: 'created', dir: 'desc' })
    expect(parseMemorySortPreference('invalid:asc')).toEqual({ mode: 'updated', dir: 'desc' })
    expect(parseMemorySortPreference(null)).toEqual({ mode: 'updated', dir: 'desc' })

    const map = new Map<string, string>()
    const fakeStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v)
      },
    }
    expect(loadMemorySortPreference(fakeStorage)).toEqual({ mode: 'updated', dir: 'desc' })
    saveMemorySortPreference({ mode: 'recalled', dir: 'asc' }, fakeStorage)
    expect(map.get(MEMORY_SORT_STORAGE_KEY)).toBe('recalled:asc')
    expect(loadMemorySortPreference(fakeStorage)).toEqual({ mode: 'recalled', dir: 'asc' })

    const brokenStorage = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('quota')
      },
    }
    expect(loadMemorySortPreference(brokenStorage)).toEqual({ mode: 'updated', dir: 'desc' })
    expect(() =>
      saveMemorySortPreference({ mode: 'chars', dir: 'asc' }, brokenStorage),
    ).not.toThrow()
  })

  it('在全局全文常驻默认态、常规态与搜索态正确解析生效排序与点击翻转', () => {
    const saved = { mode: 'updated' as const, dir: 'desc' as const }

    // 全局全文未覆盖时默认按字数降序
    const globalFull = resolveEffectiveMemorySort({
      tab: 'pinned',
      pinnedGroup: 'global_full',
      searching: false,
      useRelevanceInSearch: true,
      saved,
      globalFullPinnedOverride: false,
    })
    expect(globalFull).toEqual({
      displayMode: 'chars',
      displayDir: 'desc',
      apiSort: 'chars',
      apiOrder: 'desc',
    })

    // 在全局全文手工覆盖后尊重 saved
    const globalFullOverridden = resolveEffectiveMemorySort({
      tab: 'pinned',
      pinnedGroup: 'global_full',
      searching: false,
      useRelevanceInSearch: true,
      saved: { mode: 'created', dir: 'asc' },
      globalFullPinnedOverride: true,
    })
    expect(globalFullOverridden).toEqual({
      displayMode: 'created',
      displayDir: 'asc',
      apiSort: 'created',
      apiOrder: 'asc',
    })

    // 搜索态默认走相关度
    const searchingRel = resolveEffectiveMemorySort({
      tab: 'all',
      pinnedGroup: null,
      searching: true,
      useRelevanceInSearch: true,
      saved,
      globalFullPinnedOverride: false,
    })
    expect(searchingRel).toEqual({
      displayMode: 'relevance',
      displayDir: 'desc',
      apiSort: 'relevance',
      apiOrder: undefined,
    })

    // 再次点击当前已选字段翻转方向；点新字段重置为默认 desc
    expect(nextMemorySortOnModeSelect(globalFull, 'chars')).toEqual({
      saved: { mode: 'chars', dir: 'asc' },
      useRelevance: false,
    })
    expect(nextMemorySortOnModeSelect(globalFull, 'recalled')).toEqual({
      saved: { mode: 'recalled', dir: 'desc' },
      useRelevance: false,
    })
    expect(nextMemorySortOnModeSelect(globalFull, 'relevance')).toEqual({
      useRelevance: true,
    })
  })

  it('菜单项在常规态、搜索相关度态与搜索具体字段态输出预期分组、图标与回调', () => {
    const onSelectMode = vi.fn()
    const onSelectDirection = vi.fn()
    const handlers = { onSelectMode, onSelectDirection }

    const normal = buildMemorySortMenuItems('updated', 'desc', false, handlers)
    expect(normal).toHaveLength(2)
    expect(normal[0]!.map((i) => i.icon)).toEqual([
      icons.clock,
      icons.calendarClock,
      icons.trigger,
      icons.plainField,
    ])
    expect(normal[0]!.map((i) => i.checked)).toEqual([true, false, false, false])
    expect(normal[1]!.map((i) => i.checked)).toEqual([true, false])
    expect(memorySortIcon('relevance')).toBe(icons.sparkles)

    normal[0]![2]!.onSelect?.(new Event('select'))
    expect(onSelectMode).toHaveBeenCalledWith('recalled')
    normal[1]![1]!.onSelect?.(new Event('select'))
    expect(onSelectDirection).toHaveBeenCalledWith('asc')

    const searchRel = buildMemorySortMenuItems('relevance', 'desc', true, handlers)
    expect(searchRel).toHaveLength(2)
    expect(searchRel[0]![0]).toMatchObject({
      type: 'checkbox',
      icon: icons.sparkles,
      color: 'info',
      checked: true,
    })

    const searchCharsAsc = buildMemorySortMenuItems('chars', 'asc', true, handlers)
    expect(searchCharsAsc).toHaveLength(3)
    expect(searchCharsAsc[0]![0]!.checked).toBe(false)
    expect(searchCharsAsc[1]!.map((i) => i.checked)).toEqual([false, false, false, true])
    expect(searchCharsAsc[2]!.map((i) => i.checked)).toEqual([false, true])
  })
})
