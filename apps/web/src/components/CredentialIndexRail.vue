<script lang="ts">
import { encodeCredentialAuditKeyActor, resolveCredentialAuditActorQuery } from '../audit'

export const CREDENTIAL_REALM_FOLD_THRESHOLD = 8
export const CREDENTIAL_REALM_TOP_LIMIT = 6
export const CREDENTIAL_TAG_FOLD_THRESHOLD = 12
export const CREDENTIAL_TAG_TOP_LIMIT = 10
export const CREDENTIAL_SOURCE_FOLD_THRESHOLD = 8
export const CREDENTIAL_SOURCE_TOP_LIMIT = 6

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

export interface LogSourceItem {
  value: string
  name: string
  prefix: string
  revoked: boolean
  duplicateName: boolean
}

export interface CredentialLogSourceSlice {
  all: LogSourceItem[]
  visible: LogSourceItem[]
  hiddenCount: number
  canFold: boolean
}

function foldCountSlice<T>(
  all: T[],
  activeMatch: (item: T) => boolean,
  expanded: boolean,
  foldThreshold: number,
  topLimit: number,
): { all: T[]; visible: T[]; hiddenCount: number; canFold: boolean } {
  const canFold = all.length > foldThreshold
  if (!canFold || expanded) {
    return { all, visible: all, hiddenCount: 0, canFold }
  }
  const top = all.slice(0, topLimit)
  const missingActive = all.filter((item) => activeMatch(item) && !top.includes(item))
  let visible = top
  if (missingActive.length > 0) {
    const activeInTop = top.filter(activeMatch)
    const restCount = Math.max(0, topLimit - missingActive.length - activeInTop.length)
    const rest = all.filter((item) => !activeMatch(item)).slice(0, restCount)
    visible = [...missingActive, ...activeInTop, ...rest]
  }
  return {
    all,
    visible,
    hiddenCount: Math.max(0, all.length - visible.length),
    canFold,
  }
}

// 统计场域条数并按条数降序、名称升序排列；超过 8 项默认收敛为前 6 项（保活全部已选场域）
export function buildCredentialRealmSlice(
  items: readonly { allowedRealms: readonly string[] | null }[],
  knownRealms: readonly string[],
  activeRealms: readonly string[] | string,
  expanded: boolean,
): CredentialRealmSlice {
  const activeSet = new Set(
    Array.isArray(activeRealms) ? activeRealms : activeRealms ? [activeRealms] : [],
  )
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
    (entry) => activeSet.has(entry.realm),
    expanded,
    CREDENTIAL_REALM_FOLD_THRESHOLD,
    CREDENTIAL_REALM_TOP_LIMIT,
  )
}

// 统计凭据标签条数并按条数降序、名称升序排列；超过 12 项默认收敛为前 10 项（保活全部已选标签）
export function buildCredentialTagSlice(
  items: readonly { tags?: readonly string[] }[],
  activeTags: readonly string[] | string | null,
  expanded: boolean,
): CredentialTagSlice {
  const activeSet = new Set(Array.isArray(activeTags) ? activeTags : activeTags ? [activeTags] : [])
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

  return foldCountSlice(
    all,
    (entry) => activeSet.has(entry.tag),
    expanded,
    CREDENTIAL_TAG_FOLD_THRESHOLD,
    CREDENTIAL_TAG_TOP_LIMIT,
  )
}

// 整理访问记录左轨来源列表：有效密钥排前、已吊销排后，同名密钥按前缀稳定排序并标记区分；超过 8 项折叠为前 6 项并保活当前选中项
export function buildCredentialLogSourceSlice(
  apiKeys: readonly { name: string; prefix: string; revokedAt: string | null }[],
  activeActor: string,
  expanded: boolean,
): CredentialLogSourceSlice {
  const sorted = [...apiKeys].sort((a, b) => {
    const aRevoked = a.revokedAt ? 1 : 0
    const bRevoked = b.revokedAt ? 1 : 0
    if (aRevoked !== bRevoked) return aRevoked - bRevoked
    return a.name.localeCompare(b.name) || a.prefix.localeCompare(b.prefix)
  })
  const seen = new Set<string>()
  const uniqueKeys: { name: string; prefix: string; revokedAt: string | null }[] = []
  const nameCounts = new Map<string, number>()
  for (const key of sorted) {
    if (seen.has(key.prefix)) continue
    seen.add(key.prefix)
    uniqueKeys.push(key)
    nameCounts.set(key.name, (nameCounts.get(key.name) ?? 0) + 1)
  }
  const all: LogSourceItem[] = uniqueKeys.map((key) => ({
    value: encodeCredentialAuditKeyActor(key.prefix),
    name: key.name,
    prefix: key.prefix,
    revoked: Boolean(key.revokedAt),
    duplicateName: (nameCounts.get(key.name) ?? 0) > 1,
  }))
  const activeKeyPrefix = resolveCredentialAuditActorQuery(activeActor).actorKeyPrefix
  if (activeKeyPrefix && !seen.has(activeKeyPrefix)) {
    all.unshift({
      value: encodeCredentialAuditKeyActor(activeKeyPrefix),
      name: activeKeyPrefix,
      prefix: activeKeyPrefix,
      revoked: false,
      duplicateName: false,
    })
  }
  return foldCountSlice(
    all,
    (entry) => entry.value === activeActor,
    expanded,
    CREDENTIAL_SOURCE_FOLD_THRESHOLD,
    CREDENTIAL_SOURCE_TOP_LIMIT,
  )
}
</script>

<script setup lang="ts">
import type { ApiKeyView, CredentialMeta } from '@kioku/contracts'
import { computed, ref } from 'vue'

import {
  CREDENTIAL_ACTOR_ALL,
  CREDENTIAL_ACTOR_CONSOLE,
  credentialLogActionOptions,
  type CredentialAuditActionFilter,
} from '../audit'
import { CREDENTIAL_REALM_EMPTY, CREDENTIAL_REALM_UNSCOPED } from '../credentials'
import { t } from '../i18n'
import { icons } from '../icons'

const props = withDefaults(
  defineProps<{
    view?: 'list' | 'logs'
    viewsOnly?: boolean
    tagFilters?: readonly string[]
    realmFilters?: readonly string[]
    items: readonly CredentialMeta[]
    knownRealms: readonly string[]
    apiKeys?: readonly ApiKeyView[]
    logActionFilter?: CredentialAuditActionFilter
    logActorFilter?: string
  }>(),
  {
    view: 'list',
    viewsOnly: false,
    tagFilters: () => [],
    realmFilters: () => [],
    apiKeys: () => [],
    logActionFilter: 'all',
    logActorFilter: CREDENTIAL_ACTOR_ALL,
  },
)

const emit = defineEmits<{
  'update:view': [value: 'list' | 'logs']
  'update:tagFilters': [value: string[]]
  'update:realmFilters': [value: string[]]
  'update:logActionFilter': [value: CredentialAuditActionFilter]
  'update:logActorFilter': [value: string]
}>()

const tagsExpanded = ref(false)
const realmsExpanded = ref(false)
const sourcesExpanded = ref(false)

const activeTagSet = computed(() => new Set(props.tagFilters))
const activeRealmSet = computed(() => new Set(props.realmFilters))

const tagSlice = computed(() =>
  buildCredentialTagSlice(props.items, props.tagFilters, tagsExpanded.value),
)

const realmSlice = computed(() =>
  buildCredentialRealmSlice(
    props.items,
    props.knownRealms,
    props.realmFilters,
    realmsExpanded.value,
  ),
)

const sourceSlice = computed(() =>
  buildCredentialLogSourceSlice(props.apiKeys, props.logActorFilter, sourcesExpanded.value),
)

const logActionOptions = computed(() => credentialLogActionOptions())

function selectLogAction(next: CredentialAuditActionFilter) {
  emit('update:logActionFilter', next !== 'all' && props.logActionFilter === next ? 'all' : next)
}

function selectLogActor(next: string) {
  emit(
    'update:logActorFilter',
    next !== CREDENTIAL_ACTOR_ALL && props.logActorFilter === next ? CREDENTIAL_ACTOR_ALL : next,
  )
}

const unscopedCount = computed(
  () => props.items.filter((item) => item.allowedRealms === null).length,
)

const genericOnlyCount = computed(
  () =>
    props.items.filter((item) => item.allowedRealms !== null && item.allowedRealms.length === 0)
      .length,
)

function toggleTag(tag: string) {
  const next = activeTagSet.value.has(tag)
    ? props.tagFilters.filter((existing) => existing !== tag)
    : [...props.tagFilters, tag]
  emit('update:tagFilters', next)
}

function toggleRealm(nextRealm: string) {
  const next = activeRealmSet.value.has(nextRealm)
    ? props.realmFilters.filter((existing) => existing !== nextRealm)
    : [...props.realmFilters, nextRealm]
  emit('update:realmFilters', next)
}
</script>

<template>
  <aside class="k-index-rail" :aria-label="t('credentials.rail.ariaLabel')">
    <div class="k-rail-scroll">
      <nav class="k-tree-group" :aria-label="t('credentials.rail.viewsAria')">
        <button
          type="button"
          class="k-tree-item"
          :class="{ 'is-active': view === 'list' }"
          :aria-current="view === 'list' ? 'page' : undefined"
          @click="emit('update:view', 'list')"
        >
          <span class="k-tree-lead">
            <UIcon :name="icons.credentials" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span class="k-truncate">{{ t('credentials.rail.allView') }}</span>
          </span>
          <span class="k-count">{{ items.length }}</span>
        </button>

        <button
          type="button"
          class="k-tree-item"
          :class="{ 'is-active': view === 'logs' }"
          :aria-current="view === 'logs' ? 'page' : undefined"
          @click="emit('update:view', 'logs')"
        >
          <span class="k-tree-lead">
            <UIcon :name="icons.history" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span class="k-truncate">{{ t('credentials.rail.logsView') }}</span>
          </span>
        </button>
      </nav>

      <template v-if="!viewsOnly">
        <div class="k-rail-divider" aria-hidden="true" />

        <template v-if="view === 'list'">
          <template v-if="tagSlice.all.length > 0">
            <div class="k-rail-section-title">
              <span>{{ t('credentials.rail.tagsHeading') }}</span>
            </div>
            <nav class="tag-chip-cloud" :aria-label="t('credentials.rail.filterByTagAria')">
              <button
                v-for="entry in tagSlice.visible"
                :key="entry.tag"
                type="button"
                class="k-chip rail-tag-chip"
                :class="{ 'is-active': activeTagSet.has(entry.tag) }"
                :aria-pressed="activeTagSet.has(entry.tag)"
                :title="`#${entry.tag} (${entry.count})`"
                @click="toggleTag(entry.tag)"
              >
                <span class="k-truncate font-mono">#{{ entry.tag }}</span>
                <span class="k-count">{{ entry.count }}</span>
              </button>
            </nav>

            <button
              v-if="tagSlice.canFold"
              type="button"
              class="k-tree-item realm-more-btn mt-1"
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

            <div class="k-rail-divider" aria-hidden="true" />
          </template>

          <div class="k-rail-section-title">
            <span>{{ t('credentials.rail.realmsHeading') }}</span>
          </div>
          <nav class="k-tree-group" :aria-label="t('credentials.rail.filterByRealmAria')">
            <button
              v-for="entry in realmSlice.visible"
              :key="entry.realm"
              type="button"
              class="k-tree-item"
              :class="{ 'is-active': activeRealmSet.has(entry.realm) }"
              :aria-pressed="activeRealmSet.has(entry.realm)"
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
              :class="{ 'is-active': activeRealmSet.has(CREDENTIAL_REALM_UNSCOPED) }"
              :aria-pressed="activeRealmSet.has(CREDENTIAL_REALM_UNSCOPED)"
              @click="toggleRealm(CREDENTIAL_REALM_UNSCOPED)"
            >
              <span class="k-tree-lead">
                <UIcon :name="icons.globe" class="k-icon-14 k-icon-muted" aria-hidden="true" />
                <span class="k-truncate">{{ t('credentials.realm.unscoped') }}</span>
              </span>
              <span class="k-count">{{ unscopedCount }}</span>
            </button>

            <button
              v-if="genericOnlyCount > 0 || activeRealmSet.has(CREDENTIAL_REALM_EMPTY)"
              type="button"
              class="k-tree-item"
              :class="{ 'is-active': activeRealmSet.has(CREDENTIAL_REALM_EMPTY) }"
              :aria-pressed="activeRealmSet.has(CREDENTIAL_REALM_EMPTY)"
              @click="toggleRealm(CREDENTIAL_REALM_EMPTY)"
            >
              <span class="k-tree-lead">
                <UIcon :name="icons.lock" class="k-icon-14 k-icon-muted" aria-hidden="true" />
                <span class="k-truncate">{{ t('credentials.realm.empty') }}</span>
              </span>
              <span class="k-count">{{ genericOnlyCount }}</span>
            </button>
          </nav>
        </template>

        <template v-else>
          <div class="k-rail-section-title">
            <span>{{ t('credentials.rail.actionsHeading') }}</span>
          </div>
          <nav class="k-tree-group" :aria-label="t('credentials.rail.filterByActionAria')">
            <button
              v-for="opt in logActionOptions"
              :key="opt.value"
              type="button"
              class="k-tree-item"
              :class="{ 'is-active': logActionFilter === opt.value }"
              :aria-pressed="logActionFilter === opt.value"
              @click="selectLogAction(opt.value)"
            >
              <span class="k-tree-lead">
                <UIcon :name="opt.icon" class="k-icon-14 k-icon-muted" aria-hidden="true" />
                <span class="k-truncate">{{ opt.label }}</span>
              </span>
            </button>
          </nav>

          <div class="k-rail-divider" aria-hidden="true" />

          <div class="k-rail-section-title">
            <span>{{ t('credentials.rail.sourcesHeading') }}</span>
          </div>
          <nav class="k-tree-group" :aria-label="t('credentials.rail.filterBySourceAria')">
            <button
              type="button"
              class="k-tree-item"
              :class="{ 'is-active': logActorFilter === CREDENTIAL_ACTOR_ALL }"
              :aria-pressed="logActorFilter === CREDENTIAL_ACTOR_ALL"
              @click="selectLogActor(CREDENTIAL_ACTOR_ALL)"
            >
              <span class="k-tree-lead">
                <UIcon :name="icons.globe" class="k-icon-14 k-icon-muted" aria-hidden="true" />
                <span class="k-truncate">{{ t('credentials.logs.actorAll') }}</span>
              </span>
            </button>

            <button
              type="button"
              class="k-tree-item"
              :class="{ 'is-active': logActorFilter === CREDENTIAL_ACTOR_CONSOLE }"
              :aria-pressed="logActorFilter === CREDENTIAL_ACTOR_CONSOLE"
              @click="selectLogActor(CREDENTIAL_ACTOR_CONSOLE)"
            >
              <span class="k-tree-lead">
                <UIcon :name="icons.account" class="k-icon-14 k-icon-muted" aria-hidden="true" />
                <span class="k-truncate">{{ t('settings.audit.actorConsole') }}</span>
              </span>
            </button>

            <button
              v-for="entry in sourceSlice.visible"
              :key="entry.value"
              type="button"
              class="k-tree-item"
              :class="{ 'is-active': logActorFilter === entry.value }"
              :aria-pressed="logActorFilter === entry.value"
              :title="`${entry.name} · ${entry.prefix}`"
              @click="selectLogActor(entry.value)"
            >
              <span class="k-tree-lead">
                <UIcon :name="icons.keys" class="k-icon-14 k-icon-muted" aria-hidden="true" />
                <span class="k-truncate">{{ entry.name }}</span>
              </span>
              <span v-if="entry.duplicateName || entry.revoked" class="source-meta">
                <code v-if="entry.duplicateName" class="k-count font-mono">
                  {{ entry.prefix.slice(-6) }}
                </code>
                <span v-if="entry.revoked" class="k-count">
                  {{ t('credentials.rail.revokedTag') }}
                </span>
              </span>
            </button>

            <button
              v-if="sourceSlice.canFold"
              type="button"
              class="k-tree-item realm-more-btn"
              :aria-expanded="sourcesExpanded"
              @click="sourcesExpanded = !sourcesExpanded"
            >
              <span class="k-tree-lead">
                <UIcon
                  :name="sourcesExpanded ? icons.chevronUp : icons.chevronDown"
                  class="k-icon-14 k-icon-muted"
                  aria-hidden="true"
                />
                <span class="k-truncate">
                  {{
                    sourcesExpanded
                      ? t('credentials.rail.collapseSources')
                      : t('credentials.rail.moreSources', { count: sourceSlice.hiddenCount })
                  }}
                </span>
              </span>
            </button>
          </nav>
        </template>
      </template>
    </div>
  </aside>
</template>

<style scoped>
.tag-chip-cloud {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding: 2px 6px;
}
.rail-tag-chip {
  max-width: 100%;
  min-height: 24px;
  padding: 1px 7px;
  gap: 4px;
  font-size: 12px;
}
.realm-slug {
  font-size: 12.5px;
}
.realm-more-btn {
  color: var(--ui-text-muted);
}
.source-meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.k-tree-item.is-active .source-meta .k-count {
  color: var(--ui-on-selected);
  opacity: 0.85;
}
</style>
