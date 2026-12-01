<script setup lang="ts">
import {
  BUILTIN_ENVS,
  normalizeSlugList,
  RUNTIME_FAMILIES,
  type EntryFacetsSummary,
} from '@kioku/contracts'
import { keepPreviousData, useQuery } from '@tanstack/vue-query'
import { computed, ref, watch } from 'vue'

import { api } from '../api/endpoints'
import { useDebounced } from '../composables/useDebounced'
import { t } from '../i18n'
import { icons } from '../icons'
import BootPreviewInspectPane from './BootPreviewInspectPane.vue'
import BootPreviewSidebar from './BootPreviewSidebar.vue'
import {
  formatFocusSummary,
  NONE_KEY,
  validSceneSlug,
  type BootPreviewTab,
} from './bootPreviewModel'

const props = withDefaults(
  defineProps<{
    facets?: EntryFacetsSummary | null
  }>(),
  { facets: null },
)

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ select: [shortId: string] }>()

const selectedKeyId = ref<string>(NONE_KEY)
const projectInput = ref('')
const envInput = ref('')
const realmInput = ref('')
const runtimeInput = ref('')
const advancedOpen = ref(false)
const activeTab = ref<BootPreviewTab>('expanded')
const initializedKey = ref(false)
const resetSeq = ref(0)

const debouncedProject = useDebounced(projectInput, 220)
const debouncedEnv = useDebounced(envInput, 220)
const debouncedRealm = useDebounced(realmInput, 220)
const debouncedRuntime = useDebounced(runtimeInput, 220)

const keysQuery = useQuery({
  queryKey: ['api-keys'] as const,
  queryFn: () => api.keys(),
  enabled: open,
})

const activeKeys = computed(() => (keysQuery.data.value?.items ?? []).filter((k) => !k.revokedAt))
const defaultKeyId = computed(() => activeKeys.value[0]?.id ?? NONE_KEY)

// 首次打开时默认选中第一个有效访问密钥；所选密钥被吊销或清空时自动回退
watch(
  [open, activeKeys, () => keysQuery.isSuccess.value],
  ([isOpen, list, loaded]) => {
    if (!isOpen || !loaded) return
    if (list.length === 0) {
      if (selectedKeyId.value !== NONE_KEY) selectedKeyId.value = NONE_KEY
      initializedKey.value = true
      return
    }
    if (!initializedKey.value) {
      selectedKeyId.value = list[0]!.id
      initializedKey.value = true
    } else if (
      selectedKeyId.value !== NONE_KEY &&
      !list.some((k) => k.id === selectedKeyId.value)
    ) {
      selectedKeyId.value = list[0]!.id
    }
  },
  { immediate: true },
)

const selectedKey = computed(
  () => activeKeys.value.find((k) => k.id === selectedKeyId.value) ?? null,
)

const previewPayload = computed(() => ({
  ...(selectedKeyId.value !== NONE_KEY ? { keyId: selectedKeyId.value } : {}),
  ...(debouncedProject.value.trim() ? { project: debouncedProject.value.trim() } : {}),
  ...(validSceneSlug(debouncedRuntime.value)
    ? { runtime: validSceneSlug(debouncedRuntime.value) }
    : {}),
  ...(validSceneSlug(debouncedEnv.value) ? { env: validSceneSlug(debouncedEnv.value) } : {}),
  ...(validSceneSlug(debouncedRealm.value) ? { realm: validSceneSlug(debouncedRealm.value) } : {}),
}))

const previewQuery = useQuery({
  queryKey: computed(() => ['boot-preview', previewPayload.value] as const),
  queryFn: ({ queryKey: [, body] }) => api.previewBoot(body),
  enabled: computed(() => open.value && !keysQuery.isPending.value),
  placeholderData: keepPreviousData,
  staleTime: 0,
})

const preview = computed(() => previewQuery.data.value ?? null)
const focusSummary = computed(() =>
  preview.value ? formatFocusSummary(preview.value.focus) : t('memories.boot.defaultDescription'),
)

const projectSuggestions = computed(() => props.facets?.projects ?? [])
const envSuggestions = computed(() =>
  normalizeSlugList([...BUILTIN_ENVS, ...(props.facets?.envs ?? [])]),
)
const realmSuggestions = computed(() =>
  normalizeSlugList([
    'work',
    'personal',
    ...(props.facets?.realms ?? []),
    ...(selectedKey.value?.allowedRealms ?? []),
  ]),
)
const runtimeSuggestions = computed(() =>
  normalizeSlugList([...RUNTIME_FAMILIES, ...(props.facets?.runtimes ?? [])]),
)

const canResetDefaults = computed(
  () =>
    selectedKeyId.value !== defaultKeyId.value ||
    projectInput.value.trim() !== '' ||
    envInput.value.trim() !== '' ||
    realmInput.value.trim() !== '' ||
    runtimeInput.value.trim() !== '',
)

function pickEntry(shortId: string) {
  open.value = false
  emit('select', shortId)
}

function clearOverrides() {
  envInput.value = ''
  realmInput.value = ''
  runtimeInput.value = ''
}

function resetDefaults() {
  selectedKeyId.value = defaultKeyId.value
  projectInput.value = ''
  clearOverrides()
  resetSeq.value += 1
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="t('memories.boot.drawerTitle')"
    :description="focusSummary"
    :ui="{
      content: 'w-[94vw] max-w-[1040px] sm:max-w-[1040px] h-[min(44rem,86dvh)] max-h-[86dvh]',
      header: 'shrink-0 flex items-center justify-between gap-3 py-2.5 px-4 sm:px-4 pe-11 sm:pe-11',
      close: 'top-4 end-3',
      wrapper: 'min-w-0 flex-1',
      body: 'p-0 sm:p-0 flex-1 min-h-0 overflow-hidden flex flex-col',
    }"
  >
    <template #actions>
      <div class="head-actions">
        <UButton
          v-if="canResetDefaults"
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="icons.restore"
          @click="resetDefaults"
        >
          {{ t('memories.boot.resetDefaults') }}
        </UButton>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="icons.refresh"
          :loading="previewQuery.isFetching.value"
          @click="previewQuery.refetch()"
        >
          {{ t('common.refresh') }}
        </UButton>
      </div>
    </template>

    <template #body>
      <div class="preview-shell">
        <div class="preview-body">
          <div class="preview-rail">
            <BootPreviewSidebar
              v-model:key-id="selectedKeyId"
              v-model:project="projectInput"
              v-model:env="envInput"
              v-model:realm="realmInput"
              v-model:runtime="runtimeInput"
              v-model:advanced-open="advancedOpen"
              :keys="activeKeys"
              :selected-key="selectedKey"
              :project-suggestions="projectSuggestions"
              :env-suggestions="envSuggestions"
              :realm-suggestions="realmSuggestions"
              :runtime-suggestions="runtimeSuggestions"
              :preview="preview"
              :loading="previewQuery.isPending.value"
              :reset-seq="resetSeq"
              @clear-overrides="clearOverrides"
            />
          </div>

          <div class="preview-main">
            <BootPreviewInspectPane
              v-model:active-tab="activeTab"
              :preview="preview"
              :pending="previewQuery.isPending.value"
              :is-error="previewQuery.isError.value"
              :query="previewQuery"
              @select="pickEntry"
            />
          </div>
        </div>
      </div>
    </template>
  </UModal>
</template>

<style scoped>
.head-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.preview-shell {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.preview-body {
  display: grid;
  grid-template-columns: 292px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.preview-rail {
  min-height: 0;
  overflow-y: auto;
  border-right: 1px solid var(--ui-rule);
  background: var(--ui-bg-muted);
}
.preview-main {
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
@container (max-width: 760px) {
  .preview-body {
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .preview-rail {
    flex: 0 0 auto;
    overflow-y: visible;
    border-right: 0;
    border-bottom: 1px solid var(--ui-rule);
  }
  .preview-main {
    flex: 0 0 auto;
    overflow: visible;
  }
  .preview-main :deep(.inspect-pane) {
    height: auto;
  }
  .preview-main :deep(.inspect-scroll) {
    flex: 0 0 auto;
    overflow-y: visible;
  }
}
</style>
