import { computed, ref, watch, type Ref } from 'vue'
import {
  ENTRY_SORT_DIRECTIONS,
  ENTRY_SORT_MODES,
  type EntryListSortMode,
  type EntrySortDirection,
  type EntrySortMode,
  type EntryTab,
  type PinnedGroup,
} from '@kioku/contracts'

export const MEMORY_SORT_STORAGE_KEY = 'kioku.memories.sort'
export const DEFAULT_MEMORY_SORT: EntrySortMode = 'updated'
export const DEFAULT_MEMORY_SORT_DIR: EntrySortDirection = 'desc'

export interface MemorySortPreference {
  mode: EntrySortMode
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

export function parseMemorySortPreference(raw: unknown): MemorySortPreference {
  if (typeof raw !== 'string') return defaultMemorySortPreference()
  const [rawMode, rawDir] = raw.split(':')
  if (!(ENTRY_SORT_MODES as readonly string[]).includes(rawMode ?? '')) {
    return defaultMemorySortPreference()
  }
  const mode = rawMode as EntrySortMode
  const dir: EntrySortDirection = (ENTRY_SORT_DIRECTIONS as readonly string[]).includes(
    rawDir ?? '',
  )
    ? (rawDir as EntrySortDirection)
    : DEFAULT_MEMORY_SORT_DIR
  return { mode, dir }
}

export function loadMemorySortPreference(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : null,
): MemorySortPreference {
  if (!storage) return defaultMemorySortPreference()
  try {
    return parseMemorySortPreference(storage.getItem(MEMORY_SORT_STORAGE_KEY))
  } catch {
    return defaultMemorySortPreference()
  }
}

export function saveMemorySortPreference(
  pref: MemorySortPreference,
  storage: Pick<Storage, 'setItem'> | null | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : null,
): void {
  if (!storage) return
  try {
    storage.setItem(MEMORY_SORT_STORAGE_KEY, `${pref.mode}:${pref.dir}`)
  } catch {
    // 隐私模式或存储配额受限时静默忽略
  }
}

export function resolveEffectiveMemorySort(input: {
  tab: EntryTab
  pinnedGroup: PinnedGroup | null
  searching: boolean
  useRelevanceInSearch: boolean
  saved: MemorySortPreference
  globalFullPinnedOverride: boolean
}): ResolvedMemorySort {
  if (input.searching && input.useRelevanceInSearch) {
    return {
      displayMode: 'relevance',
      displayDir: input.saved.dir,
      apiSort: 'relevance',
      apiOrder: undefined,
    }
  }

  // 全局全文常驻分组在未手工覆盖时默认按字数降序，便于对照 3,500 字常驻预算
  if (
    input.tab === 'pinned' &&
    input.pinnedGroup === 'global_full' &&
    !input.searching &&
    !input.globalFullPinnedOverride
  ) {
    return {
      displayMode: 'chars',
      displayDir: 'desc',
      apiSort: 'chars',
      apiOrder: 'desc',
    }
  }

  return {
    displayMode: input.saved.mode,
    displayDir: input.saved.dir,
    apiSort: input.saved.mode,
    apiOrder: input.saved.dir,
  }
}

export function nextMemorySortOnModeSelect(
  current: ResolvedMemorySort,
  nextMode: EntryListSortMode,
): { saved?: MemorySortPreference; useRelevance?: boolean } {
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
    saved: { mode: nextMode, dir: nextDir },
    useRelevance: false,
  }
}

export function useMemorySort(input: {
  tab: Readonly<Ref<EntryTab>>
  pinnedGroup: Readonly<Ref<PinnedGroup | null>>
  search: Readonly<Ref<string>>
}) {
  const saved = ref<MemorySortPreference>(loadMemorySortPreference())
  const useRelevanceInSearch = ref(true)
  const globalFullPinnedOverride = ref(false)
  const searching = computed(() => input.search.value.trim() !== '')

  watch(searching, (now, was) => {
    if (!was && now) useRelevanceInSearch.value = true
  })
  watch([input.tab, input.pinnedGroup], () => {
    globalFullPinnedOverride.value = false
  })

  const resolved = computed<ResolvedMemorySort>(() =>
    resolveEffectiveMemorySort({
      tab: input.tab.value,
      pinnedGroup: input.pinnedGroup.value,
      searching: searching.value,
      useRelevanceInSearch: useRelevanceInSearch.value,
      saved: saved.value,
      globalFullPinnedOverride: globalFullPinnedOverride.value,
    }),
  )

  function selectMode(nextMode: EntryListSortMode) {
    const patch = nextMemorySortOnModeSelect(resolved.value, nextMode)
    if (patch.useRelevance !== undefined) useRelevanceInSearch.value = patch.useRelevance
    if (patch.saved) {
      saved.value = patch.saved
      saveMemorySortPreference(patch.saved)
      if (input.tab.value === 'pinned' && input.pinnedGroup.value === 'global_full') {
        globalFullPinnedOverride.value = true
      }
    }
  }

  function selectDirection(dir: EntrySortDirection) {
    const mode: EntrySortMode =
      resolved.value.displayMode === 'relevance' ? saved.value.mode : resolved.value.displayMode
    const next: MemorySortPreference = { mode, dir }
    saved.value = next
    saveMemorySortPreference(next)
    if (searching.value) useRelevanceInSearch.value = false
    if (input.tab.value === 'pinned' && input.pinnedGroup.value === 'global_full') {
      globalFullPinnedOverride.value = true
    }
  }

  return { resolved, selectMode, selectDirection }
}
