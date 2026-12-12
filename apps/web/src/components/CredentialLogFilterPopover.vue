<script lang="ts">
import type { ApiKeyView } from '@kioku/contracts'

import {
  CREDENTIAL_ACTOR_ALL,
  CREDENTIAL_ACTOR_CONSOLE,
  credentialLogActionOptions,
  type CredentialAuditActionFilter,
  type CredentialLogActionOption,
} from '../audit'
import {
  buildCredentialLogSourceSlice,
  type CredentialLogSourceSlice,
} from './CredentialIndexRail.vue'

export interface CredentialLogFilterView {
  actions: CredentialLogActionOption[]
  sources: CredentialLogSourceSlice
  showAllSource: boolean
  showConsoleSource: boolean
  hasAnyMatch: boolean
}

// 计算凭据访问记录筛选弹层候选：输入关键词时跨操作类型与来源实时过滤，非搜索态复用左轨密钥排序与折叠策略
export function buildCredentialLogFilterView(input: {
  query: string
  actionOptions: readonly CredentialLogActionOption[]
  apiKeys: readonly Pick<ApiKeyView, 'name' | 'prefix' | 'revokedAt'>[]
  activeActor: string
  sourcesExpanded: boolean
  allSourceLabel: string
  consoleSourceLabel: string
}): CredentialLogFilterView {
  const q = input.query.trim().toLowerCase()
  const searching = q.length > 0

  if (!searching) {
    const sources = buildCredentialLogSourceSlice(
      input.apiKeys,
      input.activeActor,
      input.sourcesExpanded,
    )
    return {
      actions: [...input.actionOptions],
      sources,
      showAllSource: true,
      showConsoleSource: true,
      hasAnyMatch: true,
    }
  }

  const actions = input.actionOptions.filter((opt) => opt.label.toLowerCase().includes(q))
  const allSources = buildCredentialLogSourceSlice(input.apiKeys, input.activeActor, true).all
  const matchedSources = allSources.filter(
    (entry) => entry.name.toLowerCase().includes(q) || entry.prefix.toLowerCase().includes(q),
  )
  const showAllSource = input.allSourceLabel.toLowerCase().includes(q)
  const showConsoleSource = input.consoleSourceLabel.toLowerCase().includes(q)

  return {
    actions,
    sources: { all: matchedSources, visible: matchedSources, hiddenCount: 0, canFold: false },
    showAllSource,
    showConsoleSource,
    hasAnyMatch:
      actions.length > 0 || matchedSources.length > 0 || showAllSource || showConsoleSource,
  }
}
</script>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'
import { isImeComposing } from '../keyboard'

const props = defineProps<{
  apiKeys: readonly ApiKeyView[]
}>()

const emit = defineEmits<{
  clear: []
}>()

const open = defineModel<boolean>('open', { default: false })
const actionFilter = defineModel<CredentialAuditActionFilter>('actionFilter', { default: 'all' })
const actorFilter = defineModel<string>('actorFilter', { default: CREDENTIAL_ACTOR_ALL })

const query = ref('')
const sourcesExpanded = ref(false)
const inputRef = ref<HTMLInputElement | null>(null)

watch(open, (isOpen) => {
  if (!isOpen) {
    query.value = ''
    sourcesExpanded.value = false
  }
})

const actionOptions = computed(() => credentialLogActionOptions())

const activeCount = computed(
  () =>
    (actionFilter.value !== 'all' ? 1 : 0) + (actorFilter.value !== CREDENTIAL_ACTOR_ALL ? 1 : 0),
)

const view = computed(() =>
  buildCredentialLogFilterView({
    query: query.value,
    actionOptions: actionOptions.value,
    apiKeys: props.apiKeys,
    activeActor: actorFilter.value,
    sourcesExpanded: sourcesExpanded.value,
    allSourceLabel: t('credentials.logs.actorAll'),
    consoleSourceLabel: t('settings.audit.actorConsole'),
  }),
)

function selectAction(next: CredentialAuditActionFilter) {
  actionFilter.value = next !== 'all' && actionFilter.value === next ? 'all' : next
}

function selectActor(next: string) {
  actorFilter.value =
    next !== CREDENTIAL_ACTOR_ALL && actorFilter.value === next ? CREDENTIAL_ACTOR_ALL : next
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
    :content="{ align: 'start', sideOffset: 6, onOpenAutoFocus: onPopoverOpenAutoFocus }"
  >
    <button type="button" class="k-chip clf-trigger" :aria-expanded="open">
      <UIcon :name="icons.filter" class="k-icon-12" aria-hidden="true" />
      <span>{{ t('credentials.filter.btn') }}</span>
      <span v-if="activeCount > 0" class="k-filter-badge">{{ activeCount }}</span>
    </button>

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
            :placeholder="t('credentials.logs.filterSearchPlaceholder')"
            autocomplete="off"
            spellcheck="false"
            :aria-label="t('credentials.logs.filterSearchAria')"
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
            <div v-if="view.actions.length" class="k-facet-group">
              <span class="k-facet-label">
                <UIcon :name="icons.history" class="k-icon-13" aria-hidden="true" />
                <span>{{ t('credentials.rail.actionsHeading') }}</span>
              </span>
              <div class="k-facet-chips">
                <button
                  v-for="opt in view.actions"
                  :key="opt.value"
                  type="button"
                  class="k-chip"
                  :class="{ 'is-active': actionFilter === opt.value }"
                  :aria-pressed="actionFilter === opt.value"
                  @click="selectAction(opt.value)"
                >
                  <UIcon :name="opt.icon" class="k-icon-12" aria-hidden="true" />
                  <span class="k-truncate">{{ opt.label }}</span>
                </button>
              </div>
            </div>

            <div
              v-if="view.showAllSource || view.showConsoleSource || view.sources.visible.length"
              class="k-facet-group"
            >
              <span class="k-facet-label">
                <UIcon :name="icons.keys" class="k-icon-13" aria-hidden="true" />
                <span>{{ t('credentials.rail.sourcesHeading') }}</span>
              </span>
              <div class="k-facet-chips">
                <button
                  v-if="view.showAllSource"
                  type="button"
                  class="k-chip"
                  :class="{ 'is-active': actorFilter === CREDENTIAL_ACTOR_ALL }"
                  :aria-pressed="actorFilter === CREDENTIAL_ACTOR_ALL"
                  @click="selectActor(CREDENTIAL_ACTOR_ALL)"
                >
                  <UIcon :name="icons.globe" class="k-icon-12" aria-hidden="true" />
                  <span class="k-truncate">{{ t('credentials.logs.actorAll') }}</span>
                </button>

                <button
                  v-if="view.showConsoleSource"
                  type="button"
                  class="k-chip"
                  :class="{ 'is-active': actorFilter === CREDENTIAL_ACTOR_CONSOLE }"
                  :aria-pressed="actorFilter === CREDENTIAL_ACTOR_CONSOLE"
                  @click="selectActor(CREDENTIAL_ACTOR_CONSOLE)"
                >
                  <UIcon :name="icons.account" class="k-icon-12" aria-hidden="true" />
                  <span class="k-truncate">{{ t('settings.audit.actorConsole') }}</span>
                </button>

                <button
                  v-for="entry in view.sources.visible"
                  :key="entry.value"
                  type="button"
                  class="k-chip"
                  :class="{ 'is-active': actorFilter === entry.value }"
                  :aria-pressed="actorFilter === entry.value"
                  :title="`${entry.name} · ${entry.prefix}`"
                  @click="selectActor(entry.value)"
                >
                  <UIcon :name="icons.keys" class="k-icon-12" aria-hidden="true" />
                  <span class="k-truncate">{{ entry.name }}</span>
                  <code v-if="entry.duplicateName" class="k-count font-mono">
                    {{ entry.prefix.slice(-6) }}
                  </code>
                  <span v-if="entry.revoked" class="k-count">
                    {{ t('credentials.rail.revokedTag') }}
                  </span>
                </button>

                <button
                  v-if="view.sources.canFold"
                  type="button"
                  class="k-chip k-popover-fold-btn"
                  :aria-expanded="sourcesExpanded"
                  @click="sourcesExpanded = !sourcesExpanded"
                >
                  {{
                    sourcesExpanded
                      ? t('credentials.filter.collapse')
                      : t('credentials.filter.expandRest', { count: view.sources.hiddenCount })
                  }}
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

<style scoped>
.clf-trigger {
  height: 26px;
  padding: 0 8px;
}
@media (pointer: coarse) {
  .clf-trigger {
    height: auto;
    min-height: 36px;
    padding: 6px 10px;
  }
}
</style>
