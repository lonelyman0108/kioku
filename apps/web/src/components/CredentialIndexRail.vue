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

  const canFold = all.length > CREDENTIAL_REALM_FOLD_THRESHOLD
  if (!canFold || expanded) {
    return { all, visible: all, hiddenCount: 0, canFold }
  }

  const top = all.slice(0, CREDENTIAL_REALM_TOP_LIMIT)
  let visible = top
  if (activeRealm && !top.some((entry) => entry.realm === activeRealm)) {
    const picked = all.find((entry) => entry.realm === activeRealm)
    if (picked) {
      visible = [
        picked,
        ...all
          .filter((entry) => entry.realm !== activeRealm)
          .slice(0, CREDENTIAL_REALM_TOP_LIMIT - 1),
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
</script>

<script setup lang="ts">
import { getCredentialKindLabel, type CredentialKind, type CredentialMeta } from '@kioku/contracts'
import { computed, ref } from 'vue'

import {
  CREDENTIAL_REALM_ALL,
  CREDENTIAL_REALM_EMPTY,
  CREDENTIAL_REALM_UNSCOPED,
} from '../credentials'
import { activeLocale, t } from '../i18n'
import { icons } from '../icons'
import { CREDENTIAL_KIND_ORDER, credentialKindIcons } from '../labels'

const kindLabel = (kind: CredentialKind) => getCredentialKindLabel(kind, activeLocale.value)

const props = defineProps<{
  kindFilter: 'all' | CredentialKind
  realmFilter: string
  items: readonly CredentialMeta[]
  knownRealms: readonly string[]
}>()

const emit = defineEmits<{
  'update:kindFilter': [value: 'all' | CredentialKind]
  'update:realmFilter': [value: string]
}>()

const realmsExpanded = ref(false)

const totalCount = computed(() => props.items.length)

const countByKind = computed<Record<CredentialKind, number>>(() => {
  const counts: Record<CredentialKind, number> = {
    login: 0,
    api: 0,
    database: 0,
    ssh: 0,
    secret: 0,
  }
  for (const item of props.items) {
    counts[item.kind] = (counts[item.kind] ?? 0) + 1
  }
  return counts
})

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

function selectKind(next: 'all' | CredentialKind) {
  emit('update:kindFilter', next)
  if (next === 'all') emit('update:realmFilter', CREDENTIAL_REALM_ALL)
}

function toggleRealm(next: string) {
  emit('update:realmFilter', props.realmFilter === next ? CREDENTIAL_REALM_ALL : next)
}
</script>

<template>
  <aside class="k-index-rail" :aria-label="t('credentials.rail.ariaLabel')">
    <div class="k-rail-scroll">
      <nav class="k-tree-group" :aria-label="t('credentials.rail.filterByKindAria')">
        <button
          type="button"
          class="k-tree-item"
          :class="{ 'is-active': kindFilter === 'all' && realmFilter === CREDENTIAL_REALM_ALL }"
          :aria-current="
            kindFilter === 'all' && realmFilter === CREDENTIAL_REALM_ALL ? 'page' : undefined
          "
          @click="selectKind('all')"
        >
          <span class="k-tree-lead">
            <UIcon :name="icons.credentials" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span class="k-truncate">{{ t('credentials.filter.all') }}</span>
          </span>
          <span class="k-count">{{ totalCount }}</span>
        </button>

        <div class="k-tree-branch" role="group" :aria-label="t('credentials.rail.kindsGroupAria')">
          <button
            v-for="kind in CREDENTIAL_KIND_ORDER"
            :key="kind"
            type="button"
            class="k-tree-item k-tree-l1"
            :class="{ 'is-active': kindFilter === kind }"
            :aria-current="kindFilter === kind ? 'page' : undefined"
            @click="selectKind(kind)"
          >
            <span class="k-tree-lead">
              <UIcon
                :name="credentialKindIcons[kind]"
                class="k-icon-13 k-icon-muted"
                aria-hidden="true"
              />
              <span class="k-truncate">{{ kindLabel(kind) }}</span>
            </span>
            <span class="k-count">{{ countByKind[kind] }}</span>
          </button>
        </div>
      </nav>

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
