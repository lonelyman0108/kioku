<script lang="ts">
import type { CredentialMeta } from '@kioku/contracts'

import { CREDENTIAL_REALM_EMPTY, CREDENTIAL_REALM_UNSCOPED } from '../credentials'
import {
  buildCredentialRealmSlice,
  buildCredentialTagSlice,
  type CredentialRealmSlice,
  type CredentialTagSlice,
} from './CredentialIndexRail.vue'

export interface CredentialFilterView {
  tags: CredentialTagSlice
  realms: CredentialRealmSlice
  unscopedCount: number
  genericOnlyCount: number
  showUnscoped: boolean
  showEmpty: boolean
  hasAnyMatch: boolean
}

// 计算凭据筛选弹层候选：输入关键词时跨标签与场域实时过滤并展开全部命中项，非搜索态复用左轨排序与折叠策略
export function buildCredentialFilterView(input: {
  query: string
  items: readonly Pick<CredentialMeta, 'tags' | 'allowedRealms'>[]
  knownRealms: readonly string[]
  activeTags: readonly string[]
  activeRealms: readonly string[]
  tagsExpanded: boolean
  realmsExpanded: boolean
  unscopedLabel: string
  emptyLabel: string
}): CredentialFilterView {
  const q = input.query.trim().toLowerCase()
  const searching = q.length > 0

  const unscopedCount = input.items.filter((item) => item.allowedRealms === null).length
  const genericOnlyCount = input.items.filter(
    (item) => item.allowedRealms !== null && item.allowedRealms.length === 0,
  ).length
  const hasEmptyOption = genericOnlyCount > 0 || input.activeRealms.includes(CREDENTIAL_REALM_EMPTY)

  if (!searching) {
    const tags = buildCredentialTagSlice(input.items, input.activeTags, input.tagsExpanded)
    const realms = buildCredentialRealmSlice(
      input.items,
      input.knownRealms,
      input.activeRealms,
      input.realmsExpanded,
    )
    const showUnscoped = true
    const showEmpty = hasEmptyOption
    return {
      tags,
      realms,
      unscopedCount,
      genericOnlyCount,
      showUnscoped,
      showEmpty,
      hasAnyMatch:
        tags.visible.length > 0 || realms.visible.length > 0 || showUnscoped || showEmpty,
    }
  }

  const allTags = buildCredentialTagSlice(input.items, input.activeTags, true).all
  const matchedTags = allTags.filter(
    (entry) => entry.tag.toLowerCase().includes(q) || `#${entry.tag.toLowerCase()}`.includes(q),
  )
  const allRealms = buildCredentialRealmSlice(
    input.items,
    input.knownRealms,
    input.activeRealms,
    true,
  ).all
  const matchedRealms = allRealms.filter((entry) => entry.realm.toLowerCase().includes(q))
  const showUnscoped = input.unscopedLabel.toLowerCase().includes(q)
  const showEmpty = hasEmptyOption && input.emptyLabel.toLowerCase().includes(q)

  return {
    tags: { all: matchedTags, visible: matchedTags, hiddenCount: 0, canFold: false },
    realms: { all: matchedRealms, visible: matchedRealms, hiddenCount: 0, canFold: false },
    unscopedCount,
    genericOnlyCount,
    showUnscoped,
    showEmpty,
    hasAnyMatch: matchedTags.length > 0 || matchedRealms.length > 0 || showUnscoped || showEmpty,
  }
}
</script>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'
import { isImeComposing } from '../keyboard'

const props = defineProps<{
  items: readonly CredentialMeta[]
  knownRealms: readonly string[]
  tagFilters: readonly string[]
  realmFilters: readonly string[]
}>()

const emit = defineEmits<{
  'update:tagFilters': [value: string[]]
  'update:realmFilters': [value: string[]]
  clear: []
}>()

const open = defineModel<boolean>('open', { default: false })
const query = ref('')
const tagsExpanded = ref(false)
const realmsExpanded = ref(false)
const inputRef = ref<HTMLInputElement | null>(null)

watch(open, (isOpen) => {
  if (!isOpen) {
    query.value = ''
    tagsExpanded.value = false
    realmsExpanded.value = false
  }
})

const activeTagSet = computed(() => new Set(props.tagFilters))
const activeRealmSet = computed(() => new Set(props.realmFilters))
const activeCount = computed(() => props.tagFilters.length + props.realmFilters.length)

const view = computed(() =>
  buildCredentialFilterView({
    query: query.value,
    items: props.items,
    knownRealms: props.knownRealms,
    activeTags: props.tagFilters,
    activeRealms: props.realmFilters,
    tagsExpanded: tagsExpanded.value,
    realmsExpanded: realmsExpanded.value,
    unscopedLabel: t('credentials.realm.unscoped'),
    emptyLabel: t('credentials.realm.empty'),
  }),
)

function toggleTag(tag: string) {
  const next = activeTagSet.value.has(tag)
    ? props.tagFilters.filter((existing) => existing !== tag)
    : [...props.tagFilters, tag]
  emit('update:tagFilters', next)
}

function toggleRealm(realm: string) {
  const next = activeRealmSet.value.has(realm)
    ? props.realmFilters.filter((existing) => existing !== realm)
    : [...props.realmFilters, realm]
  emit('update:realmFilters', next)
}

function clearQuery() {
  query.value = ''
  inputRef.value?.focus()
}

function onPopoverOpenAutoFocus(event: Event) {
  if (typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches) {
    event.preventDefault()
  }
}

function onSearchKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  if (event.key === 'Escape' && query.value) {
    event.preventDefault()
    event.stopPropagation()
    query.value = ''
  }
}
</script>

<template>
  <UPopover
    v-model:open="open"
    :content="{ align: 'end', sideOffset: 6, onOpenAutoFocus: onPopoverOpenAutoFocus }"
  >
    <UButton
      size="xs"
      color="neutral"
      variant="ghost"
      :icon="icons.filter"
      :aria-expanded="open"
      class="lfb-action-btn shrink-0"
    >
      <span>{{ t('credentials.filter.btn') }}</span>
      <span v-if="activeCount > 0" class="k-filter-badge">{{ activeCount }}</span>
    </UButton>

    <template #content>
      <div class="k-popover">
        <div class="k-popover-head">
          <span class="k-popover-title">
            <UIcon :name="icons.filter" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span>{{ t('credentials.filter.popoverTitle') }}</span>
          </span>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            :icon="icons.filterX"
            :disabled="activeCount === 0"
            @click="emit('clear')"
          >
            {{ t('common.clearFilters') }}
          </UButton>
        </div>

        <div class="k-popover-search-row">
          <UIcon :name="icons.search" class="k-icon-13 k-icon-muted" aria-hidden="true" />
          <input
            ref="inputRef"
            v-model="query"
            type="text"
            class="k-popover-search-input"
            :placeholder="t('credentials.filter.searchPlaceholder')"
            autocomplete="off"
            spellcheck="false"
            :aria-label="t('credentials.filter.searchAria')"
            @keydown="onSearchKeydown"
          />
          <button
            v-if="query"
            type="button"
            class="k-popover-search-clear"
            :aria-label="t('credentials.filter.clearSearchAria')"
            :title="t('credentials.filter.clearSearchAria')"
            @mousedown.prevent
            @click="clearQuery"
          >
            <UIcon :name="icons.cancel" class="k-icon-12" aria-hidden="true" />
          </button>
        </div>

        <div class="k-popover-body">
          <template v-if="view.hasAnyMatch">
            <div v-if="view.tags.visible.length" class="k-facet-group">
              <span class="k-facet-label">
                <UIcon :name="icons.topic" class="k-icon-13" aria-hidden="true" />
                <span>{{ t('credentials.rail.tagsHeading') }}</span>
              </span>
              <div class="k-facet-chips">
                <button
                  v-for="entry in view.tags.visible"
                  :key="`t:${entry.tag}`"
                  type="button"
                  class="k-chip font-mono"
                  :class="{ 'is-active': activeTagSet.has(entry.tag) }"
                  :aria-pressed="activeTagSet.has(entry.tag)"
                  :title="`#${entry.tag} (${entry.count})`"
                  @click="toggleTag(entry.tag)"
                >
                  <span class="k-truncate">#{{ entry.tag }}</span>
                  <span class="k-count">{{ entry.count }}</span>
                </button>
                <button
                  v-if="view.tags.canFold"
                  type="button"
                  class="k-chip k-popover-fold-btn"
                  :aria-expanded="tagsExpanded"
                  @click="tagsExpanded = !tagsExpanded"
                >
                  {{
                    tagsExpanded
                      ? t('credentials.filter.collapse')
                      : t('credentials.filter.expandRest', { count: view.tags.hiddenCount })
                  }}
                </button>
              </div>
            </div>

            <div
              v-if="view.realms.visible.length || view.showUnscoped || view.showEmpty"
              class="k-facet-group"
            >
              <span class="k-facet-label">
                <UIcon :name="icons.realm" class="k-icon-13" aria-hidden="true" />
                <span>{{ t('credentials.rail.realmsHeading') }}</span>
              </span>
              <div class="k-facet-chips">
                <button
                  v-for="entry in view.realms.visible"
                  :key="`r:${entry.realm}`"
                  type="button"
                  class="k-chip font-mono"
                  :class="{ 'is-active': activeRealmSet.has(entry.realm) }"
                  :aria-pressed="activeRealmSet.has(entry.realm)"
                  :title="`${entry.realm} (${entry.count})`"
                  @click="toggleRealm(entry.realm)"
                >
                  <span class="k-truncate">{{ entry.realm }}</span>
                  <span class="k-count">{{ entry.count }}</span>
                </button>
                <button
                  v-if="view.realms.canFold"
                  type="button"
                  class="k-chip k-popover-fold-btn"
                  :aria-expanded="realmsExpanded"
                  @click="realmsExpanded = !realmsExpanded"
                >
                  {{
                    realmsExpanded
                      ? t('credentials.filter.collapse')
                      : t('credentials.filter.expandRest', { count: view.realms.hiddenCount })
                  }}
                </button>
                <button
                  v-if="view.showUnscoped"
                  type="button"
                  class="k-chip"
                  :class="{ 'is-active': activeRealmSet.has(CREDENTIAL_REALM_UNSCOPED) }"
                  :aria-pressed="activeRealmSet.has(CREDENTIAL_REALM_UNSCOPED)"
                  @click="toggleRealm(CREDENTIAL_REALM_UNSCOPED)"
                >
                  <UIcon :name="icons.globe" class="k-icon-12" aria-hidden="true" />
                  <span class="k-truncate">{{ t('credentials.realm.unscoped') }}</span>
                  <span class="k-count">{{ view.unscopedCount }}</span>
                </button>
                <button
                  v-if="view.showEmpty"
                  type="button"
                  class="k-chip"
                  :class="{ 'is-active': activeRealmSet.has(CREDENTIAL_REALM_EMPTY) }"
                  :aria-pressed="activeRealmSet.has(CREDENTIAL_REALM_EMPTY)"
                  @click="toggleRealm(CREDENTIAL_REALM_EMPTY)"
                >
                  <UIcon :name="icons.lock" class="k-icon-12" aria-hidden="true" />
                  <span class="k-truncate">{{ t('credentials.realm.empty') }}</span>
                  <span class="k-count">{{ view.genericOnlyCount }}</span>
                </button>
              </div>
            </div>
          </template>

          <p v-else class="k-popover-empty">{{ t('credentials.filter.popoverEmpty') }}</p>
        </div>
      </div>
    </template>
  </UPopover>
</template>
