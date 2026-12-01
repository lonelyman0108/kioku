<script setup lang="ts">
import {
  CREDENTIAL_KINDS,
  isCompositeCredential,
  type CredentialKind,
  type CredentialMeta,
} from '@kioku/contracts'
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
  collectKnownRealms,
  CREDENTIAL_REALM_ALL,
  CREDENTIAL_REALM_EMPTY,
  CREDENTIAL_REALM_UNSCOPED,
} from '../credentials'
import { t } from '../i18n'
import { icons } from '../icons'
import { isImeComposing, isTextInputTarget } from '../keyboard'
import {
  credentialShapeIcons,
  credentialShapeLabels,
  getCredentialShape,
  type CredentialShape,
} from '../labels'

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

// 左侧筛选与中间清单搜索
const shapeFilter = ref<'all' | CredentialShape>('all')
const realmFilter = ref<string>(CREDENTIAL_REALM_ALL)
const searchInput = ref('')
const railOpen = ref(false)
const newFormInitialPreset = ref<Exclude<CredentialKind, 'secret'> | null>(null)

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
const routeNewPreset = computed<Exclude<CredentialKind, 'secret'> | null>(() => {
  const raw = textQuery('kind')
  if (!raw || raw === 'secret') return null
  return (CREDENTIAL_KINDS as readonly string[]).includes(raw)
    ? (raw as Exclude<CredentialKind, 'secret'>)
    : null
})

const mode = ref<'read' | 'edit' | 'new'>('read')
const formDirty = ref(false)
const workbenchRef = ref<InstanceType<typeof CredentialWorkbench> | null>(null)

const { leaving } = useUnsavedChangesGuard(formDirty, {
  leavesOn: (to, from) => to.query.id !== from.query.id || to.name !== from.name,
})

const filteredItems = computed(() => {
  const q = searchInput.value.trim().toLowerCase()
  return items.value.filter((item) => {
    if (shapeFilter.value === 'single' && isCompositeCredential(item)) return false
    if (shapeFilter.value === 'multi' && !isCompositeCredential(item)) return false
    if (realmFilter.value === CREDENTIAL_REALM_UNSCOPED && item.allowedRealms !== null) return false
    if (
      realmFilter.value === CREDENTIAL_REALM_EMPTY &&
      !(item.allowedRealms !== null && item.allowedRealms.length === 0)
    ) {
      return false
    }
    if (
      realmFilter.value !== CREDENTIAL_REALM_ALL &&
      realmFilter.value !== CREDENTIAL_REALM_UNSCOPED &&
      realmFilter.value !== CREDENTIAL_REALM_EMPTY
    ) {
      if (!item.allowedRealms?.includes(realmFilter.value)) return false
    }
    if (q) {
      const hay = [
        item.label,
        item.slug,
        item.description ?? '',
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
    shapeFilter.value !== 'all' ||
    realmFilter.value !== CREDENTIAL_REALM_ALL ||
    searchInput.value.trim() !== '',
)

const filterSummary = computed(() => {
  const parts: string[] = [
    shapeFilter.value === 'all'
      ? t('credentials.filter.all')
      : credentialShapeLabels[shapeFilter.value],
  ]
  if (realmFilter.value === CREDENTIAL_REALM_UNSCOPED) parts.push(t('credentials.realm.unscoped'))
  else if (realmFilter.value === CREDENTIAL_REALM_EMPTY) parts.push(t('credentials.realm.empty'))
  else if (realmFilter.value !== CREDENTIAL_REALM_ALL) parts.push(realmFilter.value)
  return parts.join(' · ')
})

const activeFilterPills = computed(() => {
  const pills: { key: 'shape' | 'realm'; label: string; icon: string }[] = []
  if (shapeFilter.value !== 'all') {
    pills.push({
      key: 'shape',
      label: t('credentials.filter.pillShape', {
        shape: credentialShapeLabels[shapeFilter.value],
      }),
      icon: credentialShapeIcons[shapeFilter.value],
    })
  }
  if (realmFilter.value !== CREDENTIAL_REALM_ALL) {
    const realmText =
      realmFilter.value === CREDENTIAL_REALM_UNSCOPED
        ? t('credentials.realm.unscoped')
        : realmFilter.value === CREDENTIAL_REALM_EMPTY
          ? t('credentials.realm.empty')
          : realmFilter.value
    pills.push({
      key: 'realm',
      label: t('credentials.filter.pillRealm', { realm: realmText }),
      icon: icons.realm,
    })
  }
  return pills
})

function removeFilterPill(key: 'shape' | 'realm') {
  if (key === 'shape') shapeFilter.value = 'all'
  else realmFilter.value = CREDENTIAL_REALM_ALL
}

function formatRowShape(item: CredentialMeta): string {
  return isCompositeCredential(item)
    ? t('credentials.shape.fieldCount', { count: item.fieldMeta.length })
    : t('credentials.shape.singleShort')
}

function formatRowRealms(realms: readonly string[] | null): { text: string; title?: string } {
  if (realms === null) return { text: t('credentials.realm.unscoped') }
  if (!realms.length) return { text: t('credentials.realm.empty') }
  if (realms.length <= 2) return { text: realms.join(' · '), title: realms.join(' · ') }
  return {
    text: `${realms.slice(0, 2).join(' · ')} +${realms.length - 2}`,
    title: realms.join(' · '),
  }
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
    if (meData.hasMasterKey) {
      const nextPreset = routeNewPreset.value
      const alreadySameNew = mode.value === 'new' && newFormInitialPreset.value === nextPreset
      if (!alreadySameNew && (!formDirty.value || (await confirmDiscard()))) {
        if (route.name !== 'credentials') return
        formDirty.value = false
        newFormInitialPreset.value = nextPreset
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

// 被引用记忆查询（仅返回活跃记忆标题与短 ID，不含凭据明文）
const referencesQuery = useQuery({
  queryKey: computed(() => ['credential-references', selectedCred.value?.id ?? null] as const),
  queryFn: ({ queryKey: [, credId] }) => api.credentialReferences(credId!),
  enabled: computed(() => mode.value === 'read' && Boolean(selectedCred.value?.id)),
})
const references = computed(() => referencesQuery.data.value?.items ?? [])

const hasSelection = computed(() => mode.value === 'new' || Boolean(selectedCred.value))

function resetFilters() {
  shapeFilter.value = 'all'
  realmFilter.value = CREDENTIAL_REALM_ALL
  searchInput.value = ''
}

function onShapeFilterChange(next: 'all' | CredentialShape) {
  shapeFilter.value = next
  railOpen.value = false
}

function onRealmFilterChange(next: string) {
  realmFilter.value = next
  railOpen.value = false
}

async function selectCredential(slug: string | null) {
  if (formDirty.value && !(await confirmDiscard())) return
  if (route.name !== 'credentials') return
  formDirty.value = false
  mode.value = 'read'
  void router.replace(withQuery({ id: slug, new: null, kind: null }))
}

async function openCreate() {
  if (!hasMasterKey.value) return
  if (mode.value === 'new' && newFormInitialPreset.value === null) return
  if (formDirty.value && !(await confirmDiscard())) return
  if (route.name !== 'credentials' || !hasMasterKey.value) return
  formDirty.value = false
  newFormInitialPreset.value = null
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
    shapeFilter.value = 'all'
    realmFilter.value = CREDENTIAL_REALM_ALL
    searchInput.value = ''
  }
  await queryClient.invalidateQueries({ queryKey: ['credentials'] })
  void queryClient.invalidateQueries({ queryKey: ['credential-references', saved.id] })
  await router.replace(withQuery({ id: saved.slug, new: null, kind: null }))
}

function onUpdated(updated: CredentialMeta) {
  void queryClient.invalidateQueries({ queryKey: ['credentials'] })
  void queryClient.invalidateQueries({ queryKey: ['credential-references', updated.id] })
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
  const list = [t('credentials.deleteModal.consequencePermanent', { slug: target.slug })]
  if (references.value.length > 0 && target.id === selectedCred.value?.id) {
    const ids = references.value
      .slice(0, 5)
      .map((r) => r.shortId)
      .join(t('credentials.listSep'))
    if (references.value.length > 5) {
      list.push(
        t('credentials.deleteModal.consequenceRefsMore', { count: references.value.length, ids }),
      )
    } else if (references.value.length === 1) {
      list.push(t('credentials.deleteModal.consequenceRefsOne', { ids }))
    } else {
      list.push(
        t('credentials.deleteModal.consequenceRefsMany', { count: references.value.length, ids }),
      )
    }
  } else {
    list.push(t('credentials.deleteModal.consequenceUnresolved'))
  }
  return list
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
    void queryClient.removeQueries({ queryKey: ['credential-references', target.id], exact: true })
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
    if (isPhone.value && selectedCred.value) {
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
    storage-key="kioku:credentials-list-width"
    :default-width="336"
    :min-width="280"
    :compact-min-width="256"
    :max-width="520"
    :main-min-width="520"
    :compact-main-min-width="480"
    :mobile-pane="hasSelection ? 'main' : 'list'"
    :rail-title="t('credentials.shell.railTitle')"
    :splitter-label="t('credentials.shell.splitterLabel')"
    :list-label="t('credentials.shell.listLabel')"
    :main-label="t('credentials.shell.mainLabel')"
  >
    <template #rail>
      <CredentialIndexRail
        :shape-filter="shapeFilter"
        :realm-filter="realmFilter"
        :items="items"
        :known-realms="knownRealms"
        @update:shape-filter="onShapeFilterChange"
        @update:realm-filter="onRealmFilterChange"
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
              @click="removeFilterPill(pill.key)"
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

        <div v-else-if="credentialsQuery.isPending.value" class="space-y-2 p-3">
          <USkeleton v-for="n in 5" :key="n" class="h-14 w-full" />
        </div>

        <div v-else-if="filteredItems.length" class="cred-list" role="list">
          <button
            v-for="item in filteredItems"
            :key="item.id"
            type="button"
            class="cred-row"
            :class="{
              'is-scoped': item.allowedRealms !== null,
              'is-unscoped': item.allowedRealms === null,
              'is-selected': mode !== 'new' && selectedCred?.id === item.id,
            }"
            :aria-current="mode !== 'new' && selectedCred?.id === item.id ? 'true' : undefined"
            @click="selectCredential(item.slug)"
          >
            <span class="row-line-1">
              <UIcon
                :name="credentialShapeIcons[getCredentialShape(item)]"
                class="k-icon-14 k-icon-muted"
                aria-hidden="true"
              />
              <span class="k-truncate row-name">{{ item.label }}</span>
              <span class="row-shape tabular-nums">{{ formatRowShape(item) }}</span>
            </span>
            <span class="row-line-2">
              <span class="k-truncate row-slug font-mono" :title="item.slug">{{ item.slug }}</span>
              <span
                class="row-realms"
                :class="{ 'font-mono': Boolean(item.allowedRealms?.length) }"
                :title="formatRowRealms(item.allowedRealms).title"
              >
                {{ formatRowRealms(item.allowedRealms).text }}
              </span>
            </span>
          </button>
        </div>

        <div v-else class="list-empty">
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
        :initial-preset="newFormInitialPreset"
        :has-master-key="hasMasterKey"
        :known-realms="knownRealms"
        :api-keys="apiKeys"
        :references="references"
        :references-loading="referencesQuery.isPending.value"
        :references-error="referencesQuery.isError.value"
        :show-back="isPhone"
        @enter-edit="enterEdit"
        @cancel-form="onCancelForm"
        @saved="onSaved"
        @updated="onUpdated"
        @request-delete="openDeleteModal"
        @back="selectCredential(null)"
        @dirty-change="(d) => (formDirty = d)"
      />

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
}
.cred-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  padding: 11px 12px 11px 13px;
  border-bottom: 1px solid var(--ui-border-muted);
  border-left: 3px solid transparent;
  text-align: left;
  cursor: pointer;
}
.cred-row:hover:not(.is-selected) {
  background: var(--ui-bg-muted);
}
.cred-row:focus-visible {
  outline-offset: -2px;
}
.cred-row.is-scoped {
  border-left-color: var(--ui-info);
}
.cred-row.is-unscoped {
  border-left-color: var(--ui-warning);
}
.cred-row.is-selected {
  border-bottom-color: var(--ui-selected);
  background: var(--ui-selected);
  color: var(--ui-on-selected);
}
.cred-row.is-selected:focus-visible {
  outline-color: var(--ui-on-selected);
}
.cred-row.is-selected .k-icon-muted {
  color: var(--ui-on-selected);
}
.cred-row.is-selected .row-line-2,
.cred-row.is-selected .row-shape {
  color: var(--ui-on-selected-muted);
}
.row-line-1 {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.row-name {
  flex: 1 1 0;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.4;
}
.row-shape {
  flex: none;
  font-size: 12px;
  line-height: 1.4;
  color: var(--ui-text-dimmed);
  white-space: nowrap;
}
.row-line-2 {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  padding-left: 21px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--ui-text-muted);
}
.row-slug {
  flex: 1 1 0;
}
.row-realms {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 55%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: right;
}
.list-empty {
  padding: 24px 16px;
}
</style>
