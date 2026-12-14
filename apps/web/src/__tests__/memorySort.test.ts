import type { EntryListItem, EntryTab, PinnedGroup } from '@kioku/contracts'
import { describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

import { sortMemoryListItems } from '../components/MemoryList.vue'
import { buildMemorySortMenuItems, memorySortIcon } from '../components/MemorySortMenu.vue'
import { icons } from '../icons'
import {
  loadMemorySortPreference,
  MEMORY_SORT_STORAGE_KEY,
  nextMemorySortOnModeSelect,
  parseMemorySortPreference,
  resolveEffectiveMemorySort,
  saveMemorySortPreference,
  useMemorySort,
} from '../memorySort'

function makeEntryItem(
  overrides: Partial<EntryListItem> & Pick<EntryListItem, 'shortId' | 'title'>,
): EntryListItem {
  return {
    id: `00000000-0000-4000-8000-${overrides.shortId
      .replace(/[^0-9a-f]/g, '0')
      .slice(0, 12)
      .padEnd(12, '0')}`,
    kind: 'entry',
    summary: null,
    disclosure: null,
    isPinned: false,
    envs: [],
    realms: [],
    projects: [],
    runtimes: [],
    topics: [],
    validTo: null,
    charCount: 10,
    version: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    deletedAt: null,
    ...overrides,
  }
}

describe('记忆列表排序偏好、状态解析与菜单构建', () => {
  it('偏好读写支持字段与方向并安全兜底非法值、受限 window.localStorage getter 与存储异常', () => {
    expect(parseMemorySortPreference('updated:desc')).toEqual({ mode: 'updated', dir: 'desc' })
    expect(parseMemorySortPreference('recalled:asc')).toEqual({ mode: 'recalled', dir: 'asc' })
    expect(parseMemorySortPreference('chars')).toEqual({ mode: 'chars', dir: 'desc' })
    expect(parseMemorySortPreference('created:bad')).toEqual({ mode: 'created', dir: 'desc' })
    expect(parseMemorySortPreference('deleted:desc')).toEqual({ mode: 'updated', dir: 'desc' })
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

    const lockedWindow = {}
    Object.defineProperty(lockedWindow, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError')
      },
    })
    vi.stubGlobal('window', lockedWindow)
    try {
      expect(loadMemorySortPreference()).toEqual({ mode: 'updated', dir: 'desc' })
      expect(() => saveMemorySortPreference({ mode: 'chars', dir: 'asc' })).not.toThrow()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('在回收站、全局全文常驻、常规态与搜索态正确解析生效排序与点击翻转', () => {
    const saved = { mode: 'updated' as const, dir: 'desc' as const }

    // 回收站默认按删除时间降序
    const trashDefault = resolveEffectiveMemorySort({
      tab: 'trash',
      pinnedGroup: null,
      searching: false,
      useRelevanceInSearch: true,
      saved,
      viewOverride: null,
    })
    expect(trashDefault).toEqual({
      displayMode: 'deleted',
      displayDir: 'desc',
      apiSort: 'deleted',
      apiOrder: 'desc',
    })

    // 全局全文未覆盖时默认按字数降序
    const globalFull = resolveEffectiveMemorySort({
      tab: 'pinned',
      pinnedGroup: 'global_full',
      searching: false,
      useRelevanceInSearch: true,
      saved,
      viewOverride: null,
    })
    expect(globalFull).toEqual({
      displayMode: 'chars',
      displayDir: 'desc',
      apiSort: 'chars',
      apiOrder: 'desc',
    })

    // 视图内手工覆盖后尊重 viewOverride
    const globalFullOverridden = resolveEffectiveMemorySort({
      tab: 'pinned',
      pinnedGroup: 'global_full',
      searching: false,
      useRelevanceInSearch: true,
      saved,
      viewOverride: { mode: 'created', dir: 'asc' },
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
      viewOverride: null,
    })
    expect(searchingRel).toEqual({
      displayMode: 'relevance',
      displayDir: 'desc',
      apiSort: 'relevance',
      apiOrder: undefined,
    })

    // 再次点击当前已选字段翻转方向；点新字段重置为默认 desc
    expect(nextMemorySortOnModeSelect(globalFull, 'chars')).toEqual({
      chosen: { mode: 'chars', dir: 'asc' },
      useRelevance: false,
    })
    expect(nextMemorySortOnModeSelect(globalFull, 'recalled')).toEqual({
      chosen: { mode: 'recalled', dir: 'desc' },
      useRelevance: false,
    })
    expect(nextMemorySortOnModeSelect(globalFull, 'relevance')).toEqual({
      useRelevance: true,
    })
  })

  it('useMemorySort 隔离回收站/全局全文临时排序，并消除搜索防抖 250ms 撕裂与反写', async () => {
    const map = new Map<string, string>()
    const fakeStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v)
      },
    }
    const tab = ref<EntryTab>('all')
    const pinnedGroup = ref<PinnedGroup | null>(null)
    const search = ref('')
    const querySearch = ref('')

    const state = useMemorySort({
      tab,
      pinnedGroup,
      search,
      querySearch,
      storage: fakeStorage,
    })

    expect(state.resolved.value).toEqual({
      displayMode: 'updated',
      displayDir: 'desc',
      apiSort: 'updated',
      apiOrder: 'desc',
    })

    // 切到回收站：默认 deleted:desc，翻转方向不污染全局 localStorage
    tab.value = 'trash'
    await nextTick()
    expect(state.resolved.value.displayMode).toBe('deleted')
    expect(state.resolved.value.apiSort).toBe('deleted')
    state.selectMode('deleted')
    expect(state.resolved.value).toEqual({
      displayMode: 'deleted',
      displayDir: 'asc',
      apiSort: 'deleted',
      apiOrder: 'asc',
    })
    expect(map.has(MEMORY_SORT_STORAGE_KEY)).toBe(false)

    // 切到全局全文常驻：默认 chars:desc，切方向同样不污染全局偏好
    tab.value = 'pinned'
    pinnedGroup.value = 'global_full'
    await nextTick()
    expect(state.resolved.value.displayMode).toBe('chars')
    state.selectDirection('asc')
    expect(state.resolved.value).toEqual({
      displayMode: 'chars',
      displayDir: 'asc',
      apiSort: 'chars',
      apiOrder: 'asc',
    })
    expect(map.has(MEMORY_SORT_STORAGE_KEY)).toBe(false)

    // 切回全部记忆：恢复默认 updated:desc
    tab.value = 'all'
    pinnedGroup.value = null
    await nextTick()
    expect(state.resolved.value.displayMode).toBe('updated')
    expect(state.resolved.value.displayDir).toBe('desc')

    // 输入搜索词防抖窗口内：UI 立即进入相关度、API 暂不提前切 relevance；
    // 用户在防抖完成前手动选择字数，随后 querySearch 跟上时不得被反写回相关度
    search.value = 'docker'
    await nextTick()
    expect(state.resolved.value.displayMode).toBe('relevance')
    expect(state.resolved.value.apiSort).toBe('updated')

    state.selectMode('chars')
    expect(state.resolved.value.displayMode).toBe('chars')
    expect(map.get(MEMORY_SORT_STORAGE_KEY)).toBe('chars:desc')

    querySearch.value = 'docker'
    await nextTick()
    expect(state.resolved.value.displayMode).toBe('chars')
    expect(state.resolved.value.apiSort).toBe('chars')

    // 切回相关度后清空输入框：UI 立即回落 chars，而 apiSort 在 querySearch 清空前保持 relevance 避免多余中间请求
    state.selectMode('relevance')
    expect(state.resolved.value.displayMode).toBe('relevance')
    expect(state.resolved.value.apiSort).toBe('relevance')

    search.value = ''
    await nextTick()
    expect(state.resolved.value.displayMode).toBe('chars')
    expect(state.resolved.value.apiSort).toBe('relevance')

    querySearch.value = ''
    await nextTick()
    expect(state.resolved.value.apiSort).toBe('chars')
  })

  it('sortMemoryListItems 在省略 sortMode 时保持全局全文默认字数降序兼容', () => {
    const shortItem = makeEntryItem({ shortId: 'm-111111', title: '短', charCount: 20 })
    const longItem = makeEntryItem({ shortId: 'm-222222', title: '长篇', charCount: 200 })

    expect(
      sortMemoryListItems([shortItem, longItem], {
        tab: 'pinned',
        pinnedGroup: 'global_full',
        search: '',
      }).map((i) => i.shortId),
    ).toEqual(['m-222222', 'm-111111'])

    // 显式按升序或切换其他排序模式时保持服务端顺序
    expect(
      sortMemoryListItems([shortItem, longItem], {
        tab: 'pinned',
        pinnedGroup: 'global_full',
        search: '',
        sortMode: 'chars',
        sortDirection: 'asc',
      }).map((i) => i.shortId),
    ).toEqual(['m-111111', 'm-222222'])
    expect(
      sortMemoryListItems([shortItem, longItem], {
        tab: 'pinned',
        pinnedGroup: 'global_full',
        search: '',
        sortMode: 'updated',
        sortDirection: 'desc',
      }).map((i) => i.shortId),
    ).toEqual(['m-111111', 'm-222222'])
  })

  it('菜单项在常规态、回收站态、搜索相关度态与搜索具体字段态输出预期分组、图标与回调', () => {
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
    expect(memorySortIcon('deleted')).toBe(icons.remove)

    // 回收站菜单首位包含删除时间
    const trashMenu = buildMemorySortMenuItems('deleted', 'desc', false, handlers, {
      showDeleted: true,
    })
    expect(trashMenu).toHaveLength(2)
    expect(trashMenu[0]!.map((i) => i.icon)).toEqual([
      icons.remove,
      icons.clock,
      icons.calendarClock,
      icons.trigger,
      icons.plainField,
    ])
    expect(trashMenu[0]!.map((i) => i.checked)).toEqual([true, false, false, false, false])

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
