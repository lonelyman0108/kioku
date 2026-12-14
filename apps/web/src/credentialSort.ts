import type { CredentialMeta } from '@kioku/contracts'
import { computed, ref, watch, type Ref } from 'vue'

export const CREDENTIAL_SORT_STORAGE_KEY = 'kioku.credentials.sort'
export const CREDENTIAL_SORT_MODES = ['updated', 'used', 'slug'] as const
export type CredentialSortMode = (typeof CREDENTIAL_SORT_MODES)[number]
export type EffectiveCredentialSortMode = CredentialSortMode | 'relevance'
export const CREDENTIAL_SORT_DIRECTIONS = ['asc', 'desc'] as const
export type CredentialSortDirection = (typeof CREDENTIAL_SORT_DIRECTIONS)[number]

export interface CredentialSortPreference {
  mode: CredentialSortMode
  dir: CredentialSortDirection
}

export const DEFAULT_CREDENTIAL_SORT: CredentialSortMode = 'updated'

export function defaultDirectionForCredentialSort(
  mode: CredentialSortMode,
): CredentialSortDirection {
  return mode === 'slug' ? 'asc' : 'desc'
}

export function parseCredentialSortMode(raw: unknown): CredentialSortMode {
  return raw === 'updated' || raw === 'used' || raw === 'slug' ? raw : DEFAULT_CREDENTIAL_SORT
}

export function parseCredentialSortPreference(raw: unknown): CredentialSortPreference {
  if (typeof raw !== 'string') {
    return {
      mode: DEFAULT_CREDENTIAL_SORT,
      dir: defaultDirectionForCredentialSort(DEFAULT_CREDENTIAL_SORT),
    }
  }
  const [rawMode, rawDir] = raw.split(':')
  const mode = parseCredentialSortMode(rawMode)
  if (rawMode !== mode) {
    return { mode, dir: defaultDirectionForCredentialSort(mode) }
  }
  const dir: CredentialSortDirection =
    rawDir === 'asc' || rawDir === 'desc' ? rawDir : defaultDirectionForCredentialSort(mode)
  return { mode, dir }
}

function resolveDefaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

export function loadCredentialSortPreference(
  storage?: Pick<Storage, 'getItem'> | null,
): CredentialSortPreference {
  const fallback: CredentialSortPreference = {
    mode: DEFAULT_CREDENTIAL_SORT,
    dir: defaultDirectionForCredentialSort(DEFAULT_CREDENTIAL_SORT),
  }
  const target = storage === undefined ? resolveDefaultStorage() : storage
  if (!target) return fallback
  try {
    return parseCredentialSortPreference(target.getItem(CREDENTIAL_SORT_STORAGE_KEY))
  } catch {
    return fallback
  }
}

export function saveCredentialSortPreference(
  pref: CredentialSortPreference,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  const target = storage === undefined ? resolveDefaultStorage() : storage
  if (!target) return
  try {
    target.setItem(CREDENTIAL_SORT_STORAGE_KEY, `${pref.mode}:${pref.dir}`)
  } catch {
    // 隐私模式或存储配额受限时静默忽略
  }
}

function compareNullableIso(
  a: string | null,
  b: string | null,
  dir: CredentialSortDirection,
): number {
  if (a === b) return 0
  // 降序时最近优先（null 排后）；升序时最久未用优先（null 尚未使用排最前）
  if (a === null) return dir === 'desc' ? 1 : -1
  if (b === null) return dir === 'desc' ? -1 : 1
  return dir === 'desc' ? b.localeCompare(a) : a.localeCompare(b)
}

export function compareCredentialItems(
  a: Pick<CredentialMeta, 'slug' | 'updatedAt' | 'lastUsedAt'>,
  b: Pick<CredentialMeta, 'slug' | 'updatedAt' | 'lastUsedAt'>,
  sort: CredentialSortMode = DEFAULT_CREDENTIAL_SORT,
  dir: CredentialSortDirection = defaultDirectionForCredentialSort(sort),
): number {
  if (sort === 'slug') {
    return dir === 'asc' ? a.slug.localeCompare(b.slug) : b.slug.localeCompare(a.slug)
  }
  if (sort === 'used') {
    const usedCmp = compareNullableIso(a.lastUsedAt, b.lastUsedAt, dir)
    if (usedCmp !== 0) return usedCmp
  }
  const updatedCmp = compareNullableIso(a.updatedAt, b.updatedAt, dir)
  if (updatedCmp !== 0) return updatedCmp
  return a.slug.localeCompare(b.slug)
}

export function useCredentialSort(
  isSearching: Readonly<Ref<boolean>>,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
) {
  const savedSort = ref<CredentialSortPreference>(loadCredentialSortPreference(storage))
  const useRelevanceInSearch = ref(true)

  const effectiveSort = computed<EffectiveCredentialSortMode>(() =>
    isSearching.value && useRelevanceInSearch.value ? 'relevance' : savedSort.value.mode,
  )

  watch(isSearching, (nowSearching, wasSearching) => {
    if (!wasSearching && nowSearching) {
      useRelevanceInSearch.value = true
    }
  })

  function selectSortMode(next: EffectiveCredentialSortMode) {
    if (next === 'relevance') {
      useRelevanceInSearch.value = true
      return
    }
    const sameActive = effectiveSort.value === next
    const nextPref: CredentialSortPreference = sameActive
      ? { mode: next, dir: savedSort.value.dir === 'desc' ? 'asc' : 'desc' }
      : { mode: next, dir: defaultDirectionForCredentialSort(next) }
    savedSort.value = nextPref
    saveCredentialSortPreference(nextPref, storage)
    if (isSearching.value) {
      useRelevanceInSearch.value = false
    }
  }

  function selectSortDirection(dir: CredentialSortDirection) {
    const nextPref: CredentialSortPreference = { mode: savedSort.value.mode, dir }
    savedSort.value = nextPref
    saveCredentialSortPreference(nextPref, storage)
    if (isSearching.value) {
      useRelevanceInSearch.value = false
    }
  }

  return {
    savedSort,
    useRelevanceInSearch,
    effectiveSort,
    selectSortMode,
    selectSortDirection,
  }
}
