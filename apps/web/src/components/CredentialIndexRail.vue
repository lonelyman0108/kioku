<script lang="ts">
export const CREDENTIAL_REALM_FOLD_THRESHOLD = 8
export const CREDENTIAL_REALM_TOP_LIMIT = 6

export interface RealmCountItem {
  realm: string
  count: number
}

export interface CredentialRealmSlice {
  all: RealmCountItem[]
  visible: RealmCountItem[]
  hiddenCount: number
  canFold: boolean
}

export interface TagCountItem {
  tag: string
  count: number
}

export interface CredentialTagSlice {
  all: TagCountItem[]
  visible: TagCountItem[]
  hiddenCount: number
  canFold: boolean
}

function foldCountSlice<T>(
  all: T[],
  activeMatch: (item: T) => boolean,
  expanded: boolean,
): { all: T[]; visible: T[]; hiddenCount: number; canFold: boolean } {
  const canFold = all.length > CREDENTIAL_REALM_FOLD_THRESHOLD
  if (!canFold || expanded) {
    return { all, visible: all, hiddenCount: 0, canFold }
  }
  const top = all.slice(0, CREDENTIAL_REALM_TOP_LIMIT)
  let visible = top
  if (!top.some(activeMatch)) {
    const picked = all.find(activeMatch)
    if (picked) {
      visible = [
        picked,
        ...all.filter((e) => !activeMatch(e)).slice(0, CREDENTIAL_REALM_TOP_LIMIT - 1),
      ]
    }
  }
  return {
    all,
    visible,
    hiddenCount: Math.max(0, all.length - visible.length),
    canFold,
  }
}

// 统计场域条数并按条数降序、名称升序排列；超过 8 项默认收敛为前 6 项（保留当前选中项可见）
export function buildCredentialRealmSlice(
  items: readonly { allowedRealms: readonly string[] | null }[],
  knownRealms: readonly string[],
  activeRealm: string,
  expanded: boolean,
): CredentialRealmSlice {
  const map = new Map<string, number>()
  for (const realm of knownRealms) {
    map.set(realm, 0)
  }
  for (const item of items) {
    if (!item.allowedRealms?.length) continue
    for (const realm of item.allowedRealms) {
      map.set(realm, (map.get(realm) ?? 0) + 1)
    }
  }
  const all = [...map.entries()]
    .map(([realm, count]) => ({ realm, count }))
    .sort((a, b) => b.count - a.count || (a.realm < b.realm ? -1 : a.realm > b.realm ? 1 : 0))

  return foldCountSlice(
    all,
    (entry) => Boolean(activeRealm) && entry.realm === activeRealm,
    expanded,
  )
}

// 统计凭据标签条数并按条数降序、名称升序排列；超过 8 项默认收敛为前 6 项（保留当前选中项可见）
export function buildCredentialTagSlice(
  items: readonly { tags?: readonly string[] }[],
  activeTag: string | null,
  expanded: boolean,
): CredentialTagSlice {
  const map = new Map<string, number>()
  for (const item of items) {
    if (!item.tags?.length) continue
    for (const tag of item.tags) {
      map.set(tag, (map.get(tag) ?? 0) + 1)
    }
  }
  const all = [...map.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0))

  return foldCountSlice(all, (entry) => Boolean(activeTag) && entry.tag === activeTag, expanded)
}
</script>

<script setup lang="ts">
import type { CredentialMeta } from '@kioku/contracts'
import { computed, ref } from 'vue'

import {
  CREDENTIAL_REALM_ALL,
  CREDENTIAL_REALM_EMPTY,
  CREDENTIAL_REALM_UNSCOPED,
} from '../credentials'
import { t } from '../i18n'
import { icons } from '../icons'

const props = withDefaults(
  defineProps<{
    tagFilter?: string | null
    realmFilter: string
    items: readonly CredentialMeta[]
    knownRealms: readonly string[]
  }>(),
  { tagFilter: null },
)

const emit = defineEmits<{
  'update:tagFilter': [value: string | null]
  'update:realmFilter': [value: string]
}>()

const tagsExpanded = ref(false)
const realmsExpanded = ref(false)

const totalCount = computed(() => props.items.length)

const tagSlice = computed(() =>
  buildCredentialTagSlice(props.items, props.tagFilter, tagsExpanded.value),
)

const realmSlice = computed(() =>
  buildCredentialRealmSlice(
    props.items,
    props.knownRealms,
    props.realmFilter,
    realmsExpanded.value,
  ),
)

const unscopedCount = computed(
  () => props.items.filter((item) => item.allowedRealms === null).length,
)

const genericOnlyCount = computed(
  () =>
    props.items.filter((item) => item.allowedRealms !== null && item.allowedRealms.length === 0)
      .length,
)

function selectAll() {
  emit('update:tagFilter', null)
  emit('update:realmFilter', CREDENTIAL_REALM_ALL)
}

function toggleTag(next: string) {
  emit('update:tagFilter', props.tagFilter === next ? null : next)
}

function toggleRealm(next: string) {
  emit('update:realmFilter', props.realmFilter === next ? CREDENTIAL_REALM_ALL : next)
}
</script>

<template>
  <aside class="k-index-rail" :aria-label="t('credentials.rail.ariaLabel')">
    <div class="k-rail-scroll">
      <nav class="k-tree-group" :aria-label="t('credentials.rail.overviewAria')">
        <button
          type="button"
          class="k-tree-item"
          :class="{ 'is-active': tagFilter === null && realmFilter === CREDENTIAL_REALM_ALL }"
          :aria-current="
            tagFilter === null && realmFilter === CREDENTIAL_REALM_ALL ? 'page' : undefined
          "
          @click="selectAll"
        >
          <span class="k-tree-lead">
            <UIcon :name="icons.credentials" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span class="k-truncate">{{ t('credentials.filter.all') }}</span>
          </span>
          <span class="k-count">{{ totalCount }}</span>
        </button>
      </nav>

      <template v-if="tagSlice.all.length > 0">
        <div class="k-rail-divider" aria-hidden="true" />
        <div class="k-rail-section-title">
          <span>{{ t('credentials.rail.tagsHeading') }}</span>
          <span class="k-count">{{ tagSlice.all.length }}</span>
        </div>
        <nav class="k-tree-group" :aria-label="t('credentials.rail.filterByTagAria')">
          <button
            v-for="entry in tagSlice.visible"
            :key="entry.tag"
            type="button"
            class="k-tree-item"
            :class="{ 'is-active': tagFilter === entry.tag }"
            :aria-pressed="tagFilter === entry.tag"
            @click="toggleTag(entry.tag)"
          >
            <span class="k-tree-lead">
              <UIcon :name="icons.topic" class="k-icon-14 k-icon-muted" aria-hidden="true" />
              <span class="k-truncate font-mono realm-slug">{{ entry.tag }}</span>
            </span>
            <span class="k-count">{{ entry.count }}</span>
          </button>

          <button
            v-if="tagSlice.canFold"
            type="button"
            class="k-tree-item realm-more-btn"
            :aria-expanded="tagsExpanded"
            @click="tagsExpanded = !tagsExpanded"
          >
            <span class="k-tree-lead">
              <UIcon
                :name="tagsExpanded ? icons.chevronUp : icons.chevronDown"
                class="k-icon-14 k-icon-muted"
                aria-hidden="true"
              />
              <span class="k-truncate">
                {{
                  tagsExpanded
                    ? t('credentials.rail.collapseTags')
                    : t('credentials.rail.moreTags', { count: tagSlice.hiddenCount })
                }}
              </span>
            </span>
          </button>
        </nav>
      </template>

      <div class="k-rail-divider" aria-hidden="true" />
      <div class="k-rail-section-title">
        <span>{{ t('credentials.rail.realmsHeading') }}</span>
        <span v-if="realmSlice.all.length > 0" class="k-count">{{ realmSlice.all.length }}</span>
      </div>
      <nav class="k-tree-group" :aria-label="t('credentials.rail.filterByRealmAria')">
        <button
          v-for="entry in realmSlice.visible"
          :key="entry.realm"
          type="button"
          class="k-tree-item"
          :class="{ 'is-active': realmFilter === entry.realm }"
          :aria-pressed="realmFilter === entry.realm"
          @click="toggleRealm(entry.realm)"
        >
          <span class="k-tree-lead">
            <UIcon :name="icons.realm" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span class="k-truncate font-mono realm-slug">{{ entry.realm }}</span>
          </span>
          <span class="k-count">{{ entry.count }}</span>
        </button>

        <button
          v-if="realmSlice.canFold"
          type="button"
          class="k-tree-item realm-more-btn"
          :aria-expanded="realmsExpanded"
          @click="realmsExpanded = !realmsExpanded"
        >
          <span class="k-tree-lead">
            <UIcon
              :name="realmsExpanded ? icons.chevronUp : icons.chevronDown"
              class="k-icon-14 k-icon-muted"
              aria-hidden="true"
            />
            <span class="k-truncate">
              {{
                realmsExpanded
                  ? t('credentials.rail.collapseRealms')
                  : t('credentials.rail.moreRealms', { count: realmSlice.hiddenCount })
              }}
            </span>
          </span>
        </button>

        <button
          type="button"
          class="k-tree-item"
          :class="{ 'is-active': realmFilter === CREDENTIAL_REALM_UNSCOPED }"
          :aria-pressed="realmFilter === CREDENTIAL_REALM_UNSCOPED"
          @click="toggleRealm(CREDENTIAL_REALM_UNSCOPED)"
        >
          <span class="k-tree-lead">
            <UIcon :name="icons.globe" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span class="k-truncate">{{ t('credentials.realm.unscoped') }}</span>
          </span>
          <span class="k-count">{{ unscopedCount }}</span>
        </button>

        <button
          v-if="genericOnlyCount > 0"
          type="button"
          class="k-tree-item"
          :class="{ 'is-active': realmFilter === CREDENTIAL_REALM_EMPTY }"
          :aria-pressed="realmFilter === CREDENTIAL_REALM_EMPTY"
          @click="toggleRealm(CREDENTIAL_REALM_EMPTY)"
        >
          <span class="k-tree-lead">
            <UIcon :name="icons.lock" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span class="k-truncate">{{ t('credentials.realm.empty') }}</span>
          </span>
          <span class="k-count">{{ genericOnlyCount }}</span>
        </button>
      </nav>
    </div>
  </aside>
</template>

<style scoped>
.realm-slug {
  font-size: 12.5px;
}
.realm-more-btn {
  color: var(--ui-text-muted);
}
</style>
