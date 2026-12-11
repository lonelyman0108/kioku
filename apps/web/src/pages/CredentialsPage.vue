<script setup lang="ts">
import type { CredentialMeta } from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import ConsequenceModal from '../components/ConsequenceModal.vue'
import CredentialIndexRail from '../components/CredentialIndexRail.vue'
import CredentialWorkbench from '../components/CredentialWorkbench.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import ListFilterBar from '../components/ui/ListFilterBar.vue'
import NoteLine from '../components/ui/NoteLine.vue'
import ReadFailureNote from '../components/ui/ReadFailureNote.vue'
import WorkbenchShell from '../components/WorkbenchShell.vue'
import {
  confirmDiscard,
  hasUnsavedChanges,
  useUnsavedChangesGuard,
} from '../composables/unsavedChanges'
import { useSession } from '../composables/useSession'
import { useViewport } from '../composables/useViewport'
import {
  collectKnownCredentialTags,
  collectKnownRealms,
  CREDENTIAL_REALM_EMPTY,
  CREDENTIAL_REALM_UNSCOPED,
  formatCredentialListMeta,
  formatCredentialRealmsSummary,
} from '../credentials'
import { t } from '../i18n'
import { icons } from '../icons'
import { isImeComposing, isTextInputTarget } from '../keyboard'

const route = useRoute()
const router = useRouter()
const toast = useToast()
const queryClient = useQueryClient()
const { me } = useSession()
const viewport = useViewport()

const hasMasterKey = computed(() => me.data.value?.hasMasterKey ?? true)
const isPhone = computed(() => viewport.value.width < 768)
const compactRail = computed(() => viewport.value.width < 1280)

// 凭据列表与访问密钥列表仅查询元数据，绝不含明文
const credentialsQuery = useQuery({
  queryKey: ['credentials'] as const,
  queryFn: () => api.credentials(),
})
const items = computed(() => credentialsQuery.data.value?.items ?? [])

const apiKeysQuery = useQuery({
  queryKey: ['api-keys'] as const,
  queryFn: () => api.keys(),
  staleTime: 30_000,
})
const apiKeys = computed(() => apiKeysQuery.data.value?.items ?? [])

const knownRealms = computed(() => collectKnownRealms(items.value, apiKeys.value))
const knownTags = computed(() => collectKnownCredentialTags(items.value))

// 左侧多选筛选与中间清单搜索
const tagFilters = ref<string[]>([])
const realmFilters = ref<string[]>([])
const searchInput = ref('')
const railOpen = ref(false)

watch(knownTags, (tags) => {
  if (!tagFilters.value.length) return
  const kept = tagFilters.value.filter((tag) => tags.includes(tag))
  if (kept.length !== tagFilters.value.length) {
    tagFilters.value = kept
  }
})

watch(knownRealms, (realms) => {
  if (!realmFilters.value.length) return
  const kept = realmFilters.value.filter(
    (r) => r === CREDENTIAL_REALM_UNSCOPED || r === CREDENTIAL_REALM_EMPTY || realms.includes(r),
  )
  if (kept.length !== realmFilters.value.length) {
    realmFilters.value = kept
  }
})

function textQuery(key: string): string | null {
  const v = route.query[key]
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

function withQuery(changes: Record<string, string | null>) {
  const query = { ...route.query }
  for (const [k, v] of Object.entries(changes)) {
    if (v === null) delete query[k]
    else query[k] = v
  }
  return { query }
}

const routeSlug = computed(() => textQuery('id'))
const routeNewFlag = computed(() => {
  const raw = textQuery('new')
  return raw === '1' || raw === 'true'
})

const mode = ref<'read' | 'edit' | 'new'>('read')
const formDirty = ref(false)
const workbenchRef = ref<InstanceType<typeof CredentialWorkbench> | null>(null)

const { leaving } = useUnsavedChangesGuard(formDirty, {
  leavesOn: (to, from) => to.query.id !== from.query.id || to.name !== from.name,
})

function matchesRealmFilter(item: CredentialMeta, filter: string): boolean {
  if (filter === CREDENTIAL_REALM_UNSCOPED) return item.allowedRealms === null
  if (filter === CREDENTIAL_REALM_EMPTY) {
    return item.allowedRealms !== null && item.allowedRealms.length === 0
  }
  return Boolean(item.allowedRealms?.includes(filter))
}

const filteredItems = computed(() => {
  const q = searchInput.value.trim().toLowerCase()
  return items.value.filter((item) => {
    if (tagFilters.value.length > 0 && !tagFilters.value.every((tag) => item.tags.includes(tag))) {
      return false
    }
    if (
      realmFilters.value.length > 0 &&
      !realmFilters.value.some((realm) => matchesRealmFilter(item, realm))
    ) {
      return false
    }
    if (q) {
      const hay = [
        item.label,
        item.slug,
        item.description ?? '',
        item.username ?? '',
        ...item.uris,
        ...item.tags,
        ...(item.allowedRealms ?? []),
        ...item.fieldMeta.map((f) => `${f.name} ${f.label ?? ''}`),
      ]
        .join(' ')
        .toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
})

const isFiltered = computed(
  () =>
    tagFilters.value.length > 0 || realmFilters.value.length > 0 || searchInput.value.trim() !== '',
)

function realmFilterLabel(realm: string): string {
  if (realm === CREDENTIAL_REALM_UNSCOPED) return t('credentials.realm.unscoped')
  if (realm === CREDENTIAL_REALM_EMPTY) return t('credentials.realm.empty')
  return realm
}

function realmFilterIcon(realm: string): string {
  if (realm === CREDENTIAL_REALM_UNSCOPED) return icons.globe
  if (realm === CREDENTIAL_REALM_EMPTY) return icons.lock
  return icons.realm
}

const filterSummary = computed(() => {
  const parts: string[] = [t('credentials.filter.all')]
  for (const tag of tagFilters.value) parts.push(`#${tag}`)
  for (const realm of realmFilters.value) parts.push(realmFilterLabel(realm))
  return parts.join(' · ')
})

interface ActiveFilterPill {
  key: string
  kind: 'tag' | 'realm'
  value: string
  label: string
  icon: string
}

const activeFilterPills = computed<ActiveFilterPill[]>(() => {
  const pills: ActiveFilterPill[] = []
  for (const tag of tagFilters.value) {
    pills.push({
      key: `tag:${tag}`,
      kind: 'tag',
      value: tag,
      label: t('credentials.filter.pillTag', { tag }),
      icon: icons.topic,
    })
  }
  for (const realm of realmFilters.value) {
    pills.push({
      key: `realm:${realm}`,
      kind: 'realm',
      value: realm,
      label: t('credentials.filter.pillRealm', { realm: realmFilterLabel(realm) }),
      icon: realmFilterIcon(realm),
    })
  }
  return pills
})

function removeFilterPill(pill: ActiveFilterPill) {
  if (pill.kind === 'tag') {
    tagFilters.value = tagFilters.value.filter((existing) => existing !== pill.value)
  } else {
    realmFilters.value = realmFilters.value.filter((existing) => existing !== pill.value)
  }
}

function formatRowRealms(realms: readonly string[] | null) {
  return formatCredentialRealmsSummary(
    realms,
    t('credentials.realm.unscoped'),
    t('credentials.realm.empty'),
  )
}

function rowRealmIcon(realms: readonly string[] | null): string {
  if (realms === null) return icons.globe
  if (!realms.length) return icons.lock
  return icons.realm
}

function rowListMeta(item: CredentialMeta) {
  return formatCredentialListMeta(item)
}

const selectedCred = computed<CredentialMeta | null>(() => {
  if (!routeSlug.value) return null
  return items.value.find((item) => item.slug === routeSlug.value) ?? null
})

// URL ?new=1 触发新建态（受 hasMasterKey 守卫）并立即清理查询参数，防止刷新重复触发或误清当前脏态
watch(
  [() => route.query.new, () => me.data.value],
  async ([rawNew, meData]) => {
    const newFlag = typeof rawNew === 'string' ? rawNew.trim() : ''
    if ((newFlag !== '1' && newFlag !== 'true') || !meData) return
    if (meData.hasMasterKey && mode.value !== 'new') {
      if (!formDirty.value || (await confirmDiscard())) {
        if (route.name !== 'credentials') return
        formDirty.value = false
        mode.value = 'new'
      }
    }
    if (route.name === 'credentials') void router.replace(withQuery({ new: null, kind: null }))
  },
  { immediate: true },
)

// 桌面和平板下列表就绪后若无选中项且非新建态，默认定位首条
watch(
  [filteredItems, routeSlug, routeNewFlag, mode, isPhone, () => credentialsQuery.isPending.value],
  ([list, slug, isNew, currentMode, phone, pending]) => {
    if (phone || pending || isNew || currentMode === 'new' || slug || list.length === 0) return
    const first = list[0]
    if (first) void router.replace(withQuery({ id: first.slug, new: null }))
  },
  { immediate: true },
)

const awaitingRouteCred = computed(() =>
  Boolean(routeSlug.value && !selectedCred.value && credentialsQuery.isPending.value),
)
const missingRouteCred = computed(() =>
  Boolean(
    routeSlug.value &&
    !selectedCred.value &&
    !credentialsQuery.isPending.value &&
    !credentialsQuery.isError.value &&
    credentialsQuery.data.value,
  ),
)
const hasSelection = computed(
  () =>
    mode.value === 'new' ||
    Boolean(selectedCred.value) ||
    awaitingRouteCred.value ||
    missingRouteCred.value,
)

function resetFilters() {
  tagFilters.value = []
  realmFilters.value = []
  searchInput.value = ''
}

function onTagFiltersChange(next: string[]) {
  tagFilters.value = next
}

function onRealmFiltersChange(next: string[]) {
  realmFilters.value = next
}

watch(routeSlug, () => {
  if (mode.value === 'edit') mode.value = 'read'
})

async function selectCredential(slug: string | null, options?: { push?: boolean }) {
  if (formDirty.value && !(await confirmDiscard())) return
  if (route.name !== 'credentials') return
  formDirty.value = false
  mode.value = 'read'
  const target = withQuery({ id: slug, new: null, kind: null })
  if (options?.push && slug && slug !== routeSlug.value) {
    void router.push(target)
  } else {
    void router.replace(target)
  }
}

async function openCreate() {
  if (!hasMasterKey.value || mode.value === 'new') return
  if (formDirty.value && !(await confirmDiscard())) return
  if (route.name !== 'credentials' || !hasMasterKey.value) return
  formDirty.value = false
  mode.value = 'new'
}

function enterEdit() {
  if (!selectedCred.value || !hasMasterKey.value) return
  mode.value = 'edit'
}

function onCancelForm() {
  const wasNew = mode.value === 'new'
  formDirty.value = false
  mode.value = 'read'
  if (wasNew || routeNewFlag.value) {
    const fallbackSlug =
      selectedCred.value?.slug ?? (!isPhone.value ? (items.value[0]?.slug ?? null) : null)
    void router.replace(withQuery({ new: null, kind: null, id: fallbackSlug }))
  }
}

async function onSaved(saved: CredentialMeta, isNew: boolean) {
  formDirty.value = false
  mode.value = 'read'
  if (isNew) {
    tagFilters.value = []
    realmFilters.value = []
    searchInput.value = ''
  }
  await queryClient.invalidateQueries({ queryKey: ['credentials'] })
  void queryClient.invalidateQueries({ queryKey: ['audit-logs'] })
  await router.replace(withQuery({ id: saved.slug, new: null, kind: null }))
}

function onUpdated() {
  void queryClient.invalidateQueries({ queryKey: ['credentials'] })
  void queryClient.invalidateQueries({ queryKey: ['audit-logs'] })
}

function onRevealed() {
  void queryClient.invalidateQueries({ queryKey: ['audit-logs'] })
}

// 删除确认
const deleting = ref<CredentialMeta | null>(null)
const deleteBusy = ref(false)
const deleteError = ref<string | null>(null)

function openDeleteModal() {
  if (!selectedCred.value) return
  deleting.value = selectedCred.value
  deleteError.value = null
}

const deleteConsequences = computed(() => {
  const target = deleting.value
  if (!target) return []
  return [
    t('credentials.deleteModal.consequencePermanent', { slug: target.slug }),
    t('credentials.deleteModal.consequenceUnresolved'),
  ]
})

async function confirmDelete() {
  const target = deleting.value
  if (!target || deleteBusy.value) return
  deleteBusy.value = true
  deleteError.value = null
  try {
    const currentList = filteredItems.value
    const idx = currentList.findIndex((item) => item.id === target.id)
    const remaining = currentList.filter((item) => item.id !== target.id)
    const nextItem =
      !isPhone.value && remaining.length > 0
        ? remaining[Math.min(Math.max(0, idx), remaining.length - 1)]
        : null
    await api.deleteCredential(target.id)
    deleting.value = null
    leaving.value = true
    formDirty.value = false
    hasUnsavedChanges.value = false
    mode.value = 'read'
    toast.add({
      title: t('credentials.deleteModal.deletedToast', { slug: target.slug }),
      color: 'success',
    })
    void queryClient.invalidateQueries({ queryKey: ['credentials'] })
    void queryClient.invalidateQueries({ queryKey: ['audit-logs'] })
    await router.replace(withQuery({ id: nextItem ? nextItem.slug : null, new: null }))
    leaving.value = false
  } catch (err) {
    deleteError.value =
      err instanceof ApiError ? err.message : t('credentials.deleteModal.deleteFailed')
  } finally {
    deleteBusy.value = false
  }
}

function onKeydown(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    isImeComposing(event) ||
    railOpen.value ||
    deleting.value !== null
  ) {
    return
  }
  if (document.querySelector('[role="dialog"], [data-reka-popper-content-wrapper]')) return

  if (event.key === 'Escape') {
    if (isTextInputTarget(event.target)) return
    if (mode.value !== 'read') {
      event.preventDefault()
      void workbenchRef.value?.requestCancelForm()
      return
    }
    if (isPhone.value && (selectedCred.value || missingRouteCred.value)) {
      event.preventDefault()
      void selectCredential(null)
    }
    return
  }

  if (mode.value !== 'read' || isTextInputTarget(event.target)) return
  if (isPhone.value && hasSelection.value) return
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (
    event.key === 'ArrowDown' ||
    event.key === 'j' ||
    event.key === 'ArrowUp' ||
    event.key === 'k'
  ) {
    const list = filteredItems.value
    if (!list.length) return
    event.preventDefault()
    const currentIndex = list.findIndex((item) => item.slug === selectedCred.value?.slug)
    const nextIndex =
      event.key === 'ArrowDown' || event.key === 'j'
        ? currentIndex < 0
          ? 0
          : Math.min(list.length - 1, currentIndex + 1)
        : currentIndex <= 0
          ? 0
          : currentIndex - 1
    const target = list[nextIndex]
    if (target) void selectCredential(target.slug)
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <WorkbenchShell
    v-model:rail-open="railOpen"
    :mobile-pane="hasSelection ? 'main' : 'list'"
    :rail-title="t('credentials.shell.railTitle')"
    :list-label="t('credentials.shell.listLabel')"
    :main-label="t('credentials.shell.mainLabel')"
  >
    <template #rail>
      <CredentialIndexRail
        :tag-filters="tagFilters"
        :realm-filters="realmFilters"
        :items="items"
        :known-realms="knownRealms"
        @update:tag-filters="onTagFiltersChange"
        @update:realm-filters="onRealmFiltersChange"
      />
    </template>

    <template #list>
      <ListFilterBar
        v-model="searchInput"
        input-id="credentials-search"
        :placeholder="t('credentials.list.searchPlaceholder')"
        :input-aria-label="t('credentials.list.searchAriaLabel')"
        :bar-aria-label="t('credentials.list.barAriaLabel')"
        :rail-toggle="compactRail"
        :show-clear="isFiltered"
        :show-pills="activeFilterPills.length > 0"
        @open-rail="railOpen = true"
        @clear="resetFilters"
      >
        <template #actions>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            :icon="icons.add"
            :disabled="!hasMasterKey"
            class="lfb-action-btn shrink-0"
            @click="openCreate"
          >
            {{ t('credentials.action.new') }}
          </UButton>
        </template>

        <template #meta>
          <span
            class="k-truncate subbar-summary tabular-nums"
            :title="`${filterSummary} · ${filteredItems.length}`"
          >
            {{ filterSummary }} · <strong>{{ filteredItems.length }}</strong>
          </span>
        </template>

        <template #pills>
          <span
            v-for="pill in activeFilterPills"
            :key="pill.key"
            class="k-filter-pill"
            :title="pill.label"
          >
            <UIcon :name="pill.icon" class="k-icon-12 k-icon-muted" aria-hidden="true" />
            <span class="k-truncate k-filter-pill-text">{{ pill.label }}</span>
            <button
              type="button"
              class="k-filter-pill-remove"
              :aria-label="t('credentials.filter.removePillAria', { label: pill.label })"
              @click="removeFilterPill(pill)"
            >
              <UIcon :name="icons.cancel" class="k-icon-12" aria-hidden="true" />
            </button>
          </span>
        </template>
      </ListFilterBar>

      <div class="list-scroll">
        <div v-if="!hasMasterKey" class="px-3 pt-2">
          <NoteLine tone="warning" flush>
            {{ t('credentials.noMasterKeyRead') }}
          </NoteLine>
        </div>

        <div v-if="credentialsQuery.isError.value" class="p-3">
          <ReadFailureNote :query="credentialsQuery" />
        </div>

        <div v-if="credentialsQuery.isPending.value" class="space-y-2 p-3">
          <USkeleton v-for="n in 5" :key="n" class="h-14 w-full" />
        </div>

        <ul v-else-if="filteredItems.length" class="cred-list">
          <li v-for="item in filteredItems" :key="item.id">
            <button
              type="button"
              class="cred-row"
              :class="{
                'is-selected': mode !== 'new' && selectedCred?.id === item.id,
              }"
              :aria-current="mode !== 'new' && selectedCred?.id === item.id ? 'true' : undefined"
              @click="selectCredential(item.slug, { push: isPhone })"
            >
              <span class="row-head">
                <span class="k-truncate row-name">{{ item.label }}</span>
                <span
                  class="row-realms"
                  :class="{ 'font-mono': formatRowRealms(item.allowedRealms).isMono }"
                  :title="formatRowRealms(item.allowedRealms).title"
                >
                  <UIcon
                    :name="rowRealmIcon(item.allowedRealms)"
                    class="k-icon-12 k-icon-muted"
                    aria-hidden="true"
                  />
                  <span class="k-truncate">{{ formatRowRealms(item.allowedRealms).text }}</span>
                </span>
              </span>

              <span
                v-if="rowListMeta(item).username || rowListMeta(item).firstUri"
                class="row-subtitle"
              >
                <span
                  v-if="rowListMeta(item).username"
                  class="row-meta-piece"
                  :title="rowListMeta(item).username ?? undefined"
                >
                  <UIcon :name="icons.account" class="k-icon-12 k-icon-muted" aria-hidden="true" />
                  <span class="k-truncate font-mono">{{ rowListMeta(item).username }}</span>
                </span>
                <span
                  v-if="rowListMeta(item).firstUri"
                  class="row-meta-piece"
                  :title="rowListMeta(item).allUrisTitle"
                >
                  <UIcon :name="icons.globe" class="k-icon-12 k-icon-muted" aria-hidden="true" />
                  <span class="k-truncate font-mono">{{ rowListMeta(item).firstUri }}</span>
                  <span
                    v-if="rowListMeta(item).extraUriCount > 0"
                    class="row-more-badge tabular-nums"
                  >
                    +{{ rowListMeta(item).extraUriCount }}
                  </span>
                </span>
              </span>
              <span
                v-else-if="item.description?.trim()"
                class="row-subtitle"
                :title="item.description.trim()"
              >
                <span class="row-meta-piece">
                  <UIcon :name="icons.file" class="k-icon-12 k-icon-muted" aria-hidden="true" />
                  <span class="k-truncate">{{ item.description.trim() }}</span>
                </span>
              </span>

              <span class="row-foot">
                <span class="row-slug-wrap" :title="item.slug">
                  <UIcon :name="icons.keys" class="k-icon-12 k-icon-muted" aria-hidden="true" />
                  <code class="k-truncate font-mono">{{ item.slug }}</code>
                </span>
                <span v-if="item.tags.length" class="row-tags">
                  <span
                    v-for="tag in item.tags.slice(0, 2)"
                    :key="tag"
                    class="row-tag font-mono"
                    :title="`#${tag}`"
                  >
                    #{{ tag }}
                  </span>
                  <span v-if="item.tags.length > 2" class="row-tag-more tabular-nums">
                    +{{ item.tags.length - 2 }}
                  </span>
                </span>
              </span>
            </button>
          </li>
        </ul>

        <div v-else-if="credentialsQuery.data.value" class="list-empty">
          <EmptyState
            :icon="icons.credentials"
            :title="
              isFiltered ? t('credentials.empty.filteredTitle') : t('credentials.empty.listTitle')
            "
            :description="
              isFiltered ? t('credentials.empty.filteredDesc') : t('credentials.empty.listDesc')
            "
          >
            <template #actions>
              <UButton
                v-if="isFiltered"
                size="sm"
                color="neutral"
                variant="outline"
                :icon="icons.filterX"
                @click="resetFilters"
              >
                {{ t('common.clearFilters') }}
              </UButton>
              <UButton v-else-if="hasMasterKey" size="sm" :icon="icons.add" @click="openCreate">
                {{ t('credentials.action.newCredential') }}
              </UButton>
            </template>
          </EmptyState>
        </div>
      </div>
    </template>

    <template #main>
      <CredentialWorkbench
        v-if="mode === 'new' || selectedCred"
        ref="workbenchRef"
        :mode="mode"
        :credential="selectedCred"
        :has-master-key="hasMasterKey"
        :known-realms="knownRealms"
        :known-tags="knownTags"
        :api-keys="apiKeys"
        :show-back="isPhone"
        @enter-edit="enterEdit"
        @cancel-form="onCancelForm"
        @saved="onSaved"
        @updated="onUpdated"
        @revealed="onRevealed"
        @request-delete="openDeleteModal"
        @back="selectCredential(null)"
        @dirty-change="(d) => (formDirty = d)"
      />

      <div v-else-if="awaitingRouteCred" class="k-pane">
        <div class="k-pane-head flex flex-col gap-2.5">
          <USkeleton class="h-6 w-48" />
          <USkeleton class="h-4 w-72 max-w-full" />
        </div>
        <div class="k-pane-scroll">
          <div class="k-form-stack">
            <USkeleton class="h-10 w-full" />
            <USkeleton class="h-10 w-full" />
            <USkeleton class="h-24 w-full" />
          </div>
        </div>
      </div>

      <div v-else-if="missingRouteCred" class="flex flex-1 items-center justify-center p-6">
        <EmptyState
          :icon="icons.brokenLink"
          :title="t('credentials.notFound.title')"
          :description="t('credentials.notFound.desc', { slug: routeSlug ?? '' })"
        >
          <template #actions>
            <UButton
              size="sm"
              color="neutral"
              variant="outline"
              :icon="icons.back"
              @click="selectCredential(null)"
            >
              {{ t('credentials.action.backToList') }}
            </UButton>
            <UButton v-if="hasMasterKey" size="sm" :icon="icons.add" @click="openCreate">
              {{ t('credentials.action.newCredential') }}
            </UButton>
          </template>
        </EmptyState>
      </div>

      <div v-else class="flex flex-1 items-center justify-center p-6">
        <EmptyState
          :icon="icons.credentials"
          :title="t('credentials.empty.selectTitle')"
          :description="t('credentials.empty.selectDesc')"
        >
          <template v-if="hasMasterKey" #actions>
            <UButton size="sm" :icon="icons.add" @click="openCreate">
              {{ t('credentials.action.newCredential') }}
            </UButton>
          </template>
        </EmptyState>
      </div>
    </template>

    <ConsequenceModal
      :open="deleting !== null"
      :title="t('credentials.deleteModal.title', { slug: deleting?.slug ?? '' })"
      :consequences="deleteConsequences"
      :action="t('credentials.deleteModal.action')"
      :action-icon="icons.remove"
      :busy="deleteBusy"
      :error="deleteError"
      @confirm="confirmDelete"
      @close="deleting = null"
    />
  </WorkbenchShell>
</template>

<style scoped>
.subbar-summary strong {
  color: var(--ui-text-highlighted);
}
.list-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.cred-list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}
.cred-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  padding: 10px 14px;
  border-bottom: 1px solid var(--ui-border-muted);
  text-align: left;
  cursor: pointer;
}
.cred-row:hover:not(.is-selected) {
  background: var(--ui-bg-muted);
}
.cred-row:focus-visible {
  outline-offset: -2px;
}
.cred-row.is-selected {
  border-bottom-color: var(--ui-selected);
  background: var(--ui-selected);
  color: var(--ui-on-selected);
}
.cred-row.is-selected:focus-visible {
  outline-color: var(--ui-on-selected);
}
.cred-row.is-selected .row-realms,
.cred-row.is-selected .row-subtitle,
.cred-row.is-selected .row-foot,
.cred-row.is-selected .row-tag-more,
.cred-row.is-selected .k-icon-muted {
  color: var(--ui-on-selected-muted);
}
.cred-row.is-selected .row-tag,
.cred-row.is-selected .row-more-badge {
  border-color: color-mix(in srgb, var(--ui-on-selected) 25%, transparent);
  background: color-mix(in srgb, var(--ui-on-selected) 14%, transparent);
  color: var(--ui-on-selected);
}
.row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.row-name {
  flex: 1 1 0;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.4;
}
.row-realms {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 45%;
  font-size: 12px;
  color: var(--ui-text-muted);
  text-align: right;
}
.row-subtitle {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--ui-text-toned);
}
.row-meta-piece {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.row-more-badge {
  flex: none;
  padding: 0 4px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-elevated);
  font-size: 12px;
  line-height: 1.35;
  color: var(--ui-text-toned);
}
.row-foot {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--ui-text-dimmed);
}
.row-slug-wrap {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 1 1 0;
  min-width: 0;
}
.row-tags {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  max-width: 55%;
  overflow: hidden;
}
.row-tag {
  max-width: 88px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 5px;
  background: var(--ui-bg-elevated);
  font-size: 12px;
  line-height: 1.45;
  color: var(--ui-text-muted);
}
.row-tag-more {
  flex: none;
  font-size: 12px;
  color: var(--ui-text-dimmed);
}
.list-empty {
  padding: 24px 16px;
}
</style>
