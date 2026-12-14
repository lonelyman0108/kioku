import {
  ENTRY_SORT_DIRECTIONS,
  ENTRY_SORT_MODES,
  type EntryListSortMode,
  type EntrySortDirection,
  type EntrySortMode,
  type EntryTab,
  type PinnedGroup,
} from '@kioku/contracts'
import { computed, ref, watch, type Ref } from 'vue'

export const MEMORY_SORT_STORAGE_KEY = 'kioku.memories.sort'
export const DEFAULT_MEMORY_SORT: EntrySortMode = 'updated'
export const DEFAULT_MEMORY_SORT_DIR: EntrySortDirection = 'desc'

export interface MemorySortPreference {
  mode: EntrySortMode
  dir: EntrySortDirection
}

export type MemoryConcreteSortMode = Exclude<EntryListSortMode, 'relevance'>

export interface MemoryViewSort {
  mode: MemoryConcreteSortMode
  dir: EntrySortDirection
}

export interface ResolvedMemorySort {
  displayMode: EntryListSortMode
  displayDir: EntrySortDirection
  apiSort: EntryListSortMode | undefined
  apiOrder: EntrySortDirection | undefined
}

export function defaultMemorySortPreference(): MemorySortPreference {
  return { mode: DEFAULT_MEMORY_SORT, dir: DEFAULT_MEMORY_SORT_DIR }
}

function isPersistedSortMode(raw: unknown): raw is EntrySortMode {
  return typeof raw === 'string' && (ENTRY_SORT_MODES as readonly string[]).includes(raw)
}

export function defaultViewMemorySort(
  tab: EntryTab,
  pinnedGroup: PinnedGroup | null,
): MemoryViewSort | null {
  if (tab === 'trash') return { mode: 'deleted', dir: DEFAULT_MEMORY_SORT_DIR }
  if (tab === 'pinned' && pinnedGroup === 'global_full') {
    return { mode: 'chars', dir: DEFAULT_MEMORY_SORT_DIR }
  }
  return null
}

export function parseMemorySortPreference(raw: unknown): MemorySortPreference {
  if (typeof raw !== 'string') return defaultMemorySortPreference()
  const [rawMode, rawDir] = raw.split(':')
  if (!isPersistedSortMode(rawMode)) {
    return defaultMemorySortPreference()
  }
  const dir: EntrySortDirection = (ENTRY_SORT_DIRECTIONS as readonly string[]).includes(
    rawDir ?? '',
  )
    ? (rawDir as EntrySortDirection)
    : DEFAULT_MEMORY_SORT_DIR
  return { mode: rawMode, dir }
}

function resolveDefaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

export function loadMemorySortPreference(
  storage?: Pick<Storage, 'getItem'> | null,
): MemorySortPreference {
  const target = storage === undefined ? resolveDefaultStorage() : storage
  if (!target) return defaultMemorySortPreference()
  try {
    return parseMemorySortPreference(target.getItem(MEMORY_SORT_STORAGE_KEY))
  } catch {
    return defaultMemorySortPreference()
  }
}

export function saveMemorySortPreference(
  pref: MemorySortPreference,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  const target = storage === undefined ? resolveDefaultStorage() : storage
  if (!target) return
  try {
    target.setItem(MEMORY_SORT_STORAGE_KEY, `${pref.mode}:${pref.dir}`)
  } catch {
    // 隐私模式或存储配额受限时静默忽略
  }
}

export function resolveEffectiveMemorySort(input: {
  tab: EntryTab
  pinnedGroup: PinnedGroup | null
  searching: boolean
  querySearching?: boolean
  useRelevanceInSearch: boolean
  saved: MemorySortPreference
  viewOverride: MemoryViewSort | null
}): ResolvedMemorySort {
  const viewDefault = defaultViewMemorySort(input.tab, input.pinnedGroup)
  const base: MemoryViewSort = viewDefault ? (input.viewOverride ?? viewDefault) : input.saved
  const querySearching = input.querySearching ?? input.searching

  const displayRelevance = input.searching && input.useRelevanceInSearch
  const apiRelevance = querySearching && input.useRelevanceInSearch

  return {
    displayMode: displayRelevance ? 'relevance' : base.mode,
    displayDir: base.dir,
    apiSort: apiRelevance ? 'relevance' : base.mode,
    apiOrder: apiRelevance ? undefined : base.dir,
  }
}

export function nextMemorySortOnModeSelect(
  current: ResolvedMemorySort,
  nextMode: EntryListSortMode,
): { chosen?: MemoryViewSort; useRelevance?: boolean } {
  if (nextMode === 'relevance') {
    return { useRelevance: true }
  }
  const sameActive = current.displayMode === nextMode
  const nextDir: EntrySortDirection = sameActive
    ? current.displayDir === 'desc'
      ? 'asc'
      : 'desc'
    : DEFAULT_MEMORY_SORT_DIR
  return {
    chosen: { mode: nextMode, dir: nextDir },
    useRelevance: false,
  }
}

export function useMemorySort(input: {
  tab: Readonly<Ref<EntryTab>>
  pinnedGroup: Readonly<Ref<PinnedGroup | null>>
  search: Readonly<Ref<string>>
  querySearch?: Readonly<Ref<string>>
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
}) {
  const saved = ref<MemorySortPreference>(loadMemorySortPreference(input.storage))
  const useRelevanceInSearch = ref(true)
  const viewOverride = ref<MemoryViewSort | null>(null)
  const searching = computed(() => input.search.value.trim() !== '')
  const querySearching = computed(() => (input.querySearch ?? input.search).value.trim() !== '')

  watch(searching, (now, was) => {
    if (!was && now) useRelevanceInSearch.value = true
  })
  watch([input.tab, input.pinnedGroup], () => {
    viewOverride.value = null
  })

  const resolved = computed<ResolvedMemorySort>(() =>
    resolveEffectiveMemorySort({
      tab: input.tab.value,
      pinnedGroup: input.pinnedGroup.value,
      searching: searching.value,
      querySearching: querySearching.value,
      useRelevanceInSearch: useRelevanceInSearch.value,
      saved: saved.value,
      viewOverride: viewOverride.value,
    }),
  )

  function applyConcreteSort(next: MemoryViewSort) {
    const viewDefault = defaultViewMemorySort(input.tab.value, input.pinnedGroup.value)
    if (viewDefault) {
      // 回收站与全局全文常驻拥有独立默认排序，视图内切排序仅作用于当前视图，不覆盖全局偏好
      viewOverride.value = next
      return
    }
    if (!isPersistedSortMode(next.mode)) return
    const pref: MemorySortPreference = { mode: next.mode, dir: next.dir }
    saved.value = pref
    saveMemorySortPreference(pref, input.storage)
  }

  function selectMode(nextMode: EntryListSortMode) {
    const patch = nextMemorySortOnModeSelect(resolved.value, nextMode)
    if (patch.useRelevance !== undefined) useRelevanceInSearch.value = patch.useRelevance
    if (patch.chosen) {
      applyConcreteSort(patch.chosen)
    }
  }

  function selectDirection(dir: EntrySortDirection) {
    const viewDefault = defaultViewMemorySort(input.tab.value, input.pinnedGroup.value)
    const fallbackMode: MemoryConcreteSortMode = viewDefault
      ? (viewOverride.value?.mode ?? viewDefault.mode)
      : saved.value.mode
    const mode: MemoryConcreteSortMode =
      resolved.value.displayMode === 'relevance' ? fallbackMode : resolved.value.displayMode
    if (searching.value) useRelevanceInSearch.value = false
    applyConcreteSort({ mode, dir })
  }

  return { resolved, searching, selectMode, selectDirection }
}
