<script lang="ts">
import type {
  Me,
  ModelsSettingsResponse,
  TestModelRequest,
  TestModelResponse,
  UpdateModelsSettingsRequest,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { reactive, ref, watch, type Ref } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { t } from '../i18n'
import { patchMeFromModelsSettings } from '../modelQuickSetup'
import { ME_KEY, type ReadState } from '../query'
import type { SaveBarChange } from './ui/SaveBar.vue'

export const MODELS_SETTINGS_KEY = ['models-settings'] as const

export interface ModelSettingsQueryState extends ReadState {
  isError: { readonly value: boolean }
  isPending: { readonly value: boolean }
}

export const formatProbeMessage = (res: TestModelResponse, suffix = '') =>
  res.ok
    ? t('ui.settingsPane.probeOk', {
        latencyMs: res.latencyMs,
        dims: res.dimensions ? t('ui.settingsPane.probeDims', { dimensions: res.dimensions }) : '',
        suffix,
      })
    : t('ui.settingsPane.probeFailed', {
        error: res.error ?? t('ui.settingsPane.probeUnknownReason'),
        suffix,
      })

export function useModelProbe<Extra extends Record<string, unknown> = Record<string, never>>() {
  const results = reactive<Record<string, TestModelResponse & Extra>>({})
  const testingKey = ref<string | null>(null)
  const versions = new Map<string, number>()

  function bumpVersion(key: string): number {
    const next = (versions.get(key) ?? 0) + 1
    versions.set(key, next)
    return next
  }

  function clear(prefix?: string) {
    const known = new Set<string>([...Object.keys(results), ...versions.keys()])
    if (prefix) known.add(prefix)
    for (const key of known) {
      if (!prefix || key === prefix || key.startsWith(prefix)) {
        delete results[key]
        bumpVersion(key)
        if (testingKey.value === key) testingKey.value = null
      }
    }
  }

  async function run(key: string, req: TestModelRequest, extra?: Extra) {
    if (testingKey.value) return
    const version = bumpVersion(key)
    testingKey.value = key
    delete results[key]
    try {
      const res = await api.testModel(req)
      if (versions.get(key) === version) {
        results[key] = Object.assign(res, extra) as TestModelResponse & Extra
      }
    } catch (err) {
      if (versions.get(key) === version) {
        const error = err instanceof ApiError ? err.message : t('ui.settingsPane.probeTestFailed')
        results[key] = Object.assign(
          { ok: false, latencyMs: 0, error },
          extra,
        ) as TestModelResponse & Extra
      }
    } finally {
      if (versions.get(key) === version && testingKey.value === key) {
        testingKey.value = null
      }
    }
  }

  return { results, testingKey, clear, run }
}

export function useModelsSettingsSync(options: {
  dirtyModel: Ref<boolean>
  sync: (data: ModelsSettingsResponse) => void
  enabled?: Readonly<Ref<boolean>>
  withInbox?: boolean
  onReset?: () => void
}) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const queryOpt = options.enabled ? { enabled: options.enabled } : {}
  const settingsQuery = useQuery({
    queryKey: MODELS_SETTINGS_KEY,
    queryFn: () => api.modelsSettings(),
    ...queryOpt,
  })
  const inboxQuery = options.withInbox
    ? useQuery({
        queryKey: ['inbox'] as const,
        queryFn: () => api.inbox(),
        staleTime: 30_000,
        ...queryOpt,
      })
    : null
  const saving = ref(false)
  const isActive = () => (options.enabled ? options.enabled.value : true)

  watch(
    [() => settingsQuery.data.value, () => isActive()],
    ([data, active], [, prevActive]) => {
      if (active && data && (!options.dirtyModel.value || active !== prevActive)) options.sync(data)
    },
    { immediate: true },
  )

  function bindDirty(changes: Readonly<Ref<readonly SaveBarChange[]>>) {
    watch(
      () => (isActive() ? changes.value.length > 0 : null),
      (changed) => {
        if (changed !== null) options.dirtyModel.value = changed
      },
      { immediate: true },
    )
  }

  async function commit(
    payload: UpdateModelsSettingsRequest,
    successTitle:
      | string
      | ((saved: ModelsSettingsResponse, prev: ModelsSettingsResponse | undefined) => string),
  ) {
    const prev = settingsQuery.data.value
    saving.value = true
    try {
      const saved = await api.saveModelsSettings(payload)
      queryClient.setQueryData(MODELS_SETTINGS_KEY, saved)
      queryClient.setQueryData<Me | null>(ME_KEY, (prev) => patchMeFromModelsSettings(prev, saved))
      options.sync(saved)
      options.onReset?.()
      for (const queryKey of [MODELS_SETTINGS_KEY, ME_KEY, ['inbox'] as const]) {
        void queryClient.invalidateQueries({ queryKey })
      }
      toast.add({
        title: typeof successTitle === 'function' ? successTitle(saved, prev) : successTitle,
        color: 'success',
      })
    } catch (err) {
      toast.add({
        title: err instanceof ApiError ? err.message : t('common.saveFailed'),
        color: 'error',
      })
    } finally {
      saving.value = false
    }
  }

  function discard() {
    if (!settingsQuery.data.value) return
    options.sync(settingsQuery.data.value)
    options.onReset?.()
  }

  return { settingsQuery, inboxQuery, saving, toast, queryClient, bindDirty, commit, discard }
}
</script>

<script setup lang="ts">
import { ref as vueRef } from 'vue'

import { icons } from '../icons'
import { modelUsageRoute } from '../routes'
import ReadFailureNote from './ui/ReadFailureNote.vue'
import SaveBar from './ui/SaveBar.vue'

const props = withDefaults(
  defineProps<{
    title: string
    statusPill?: { text: string; ok: boolean } | null
    query?: ModelSettingsQueryState | null
    hasSaveBar?: boolean
    showSaveBar?: boolean
    saveBarIdle?: boolean
    dirtyChanges?: readonly SaveBarChange[]
    saving?: boolean
    problem?: string | null
    skeletonClass?: string
    stackClass?: string
    canvasMax?: string
    containerName?: string
    showUsageLink?: boolean
  }>(),
  {
    statusPill: null,
    query: null,
    hasSaveBar: false,
    showSaveBar: true,
    saveBarIdle: false,
    dirtyChanges: () => [],
    saving: false,
    problem: null,
    skeletonClass: 'h-28 w-full',
    stackClass: 'gap-6',
    canvasMax: '920px',
    containerName: 'settings-canvas',
    showUsageLink: false,
  },
)
const emit = defineEmits<{ save: []; discard: [] }>()

const scrollEl = vueRef<HTMLElement | null>(null)
defineExpose({ scrollEl })

function onSubmit() {
  if (props.hasSaveBar) emit('save')
}
</script>

<template>
  <component
    :is="hasSaveBar ? 'form' : 'article'"
    class="k-pane settings-pane"
    :style="{ '--canvas-max': canvasMax }"
    @submit.prevent="onSubmit"
  >
    <header class="k-pane-head pane-head" :class="{ 'has-tabs': Boolean($slots.tabs) }">
      <div class="pane-inner head-main">
        <div class="head-identity">
          <h1 class="pane-title">{{ title }}</h1>
          <div v-if="statusPill || $slots.status" class="head-status">
            <span
              v-if="statusPill"
              class="k-tag status-pill"
              :class="statusPill.ok ? 'is-ok' : 'is-neutral'"
            >
              <span class="status-pill-dot" aria-hidden="true" />
              <span class="tabular-nums">{{ statusPill.text }}</span>
            </span>
            <slot name="status" />
          </div>
        </div>
        <div v-if="showUsageLink || $slots.actions" class="head-actions">
          <UButton
            v-if="showUsageLink"
            size="sm"
            color="neutral"
            variant="ghost"
            :icon="icons.barChart"
            :to="modelUsageRoute()"
            :label="t('ui.settingsPane.usageLink')"
            class="head-usage-link shrink-0 whitespace-nowrap"
          />
          <slot name="actions" />
        </div>
      </div>
    </header>

    <div v-if="$slots.tabs" class="pane-tabs-bar">
      <div class="pane-inner">
        <slot name="tabs" />
      </div>
    </div>

    <div
      ref="scrollEl"
      class="k-pane-scroll pane-scroll"
      :style="containerName !== 'settings-canvas' ? { containerName } : undefined"
    >
      <div class="pane-inner pane-stack" :class="stackClass">
        <ReadFailureNote v-if="query?.isError.value" :query="query" />
        <slot name="before" />
        <div v-if="query?.isPending.value" class="space-y-4">
          <USkeleton v-for="n in 3" :key="n" :class="skeletonClass" />
        </div>
        <template v-else-if="!query || query.data.value"><slot /></template>
      </div>
    </div>

    <div
      v-if="hasSaveBar && (!query || query.data.value)"
      class="k-savebar-dock"
      :class="{ 'is-idle': dirtyChanges.length === 0 && !saving && !problem }"
    >
      <div class="pane-inner savebar-dock-inner">
        <SaveBar
          always-show
          :disable-discard-when-idle="true"
          :count="dirtyChanges.length"
          :changes="dirtyChanges"
          :saving="saving"
          :problem="problem"
          :discard-label="t('ui.saveBar.reset')"
          :save-label="t('ui.saveBar.saveChanges')"
          @discard="emit('discard')"
        />
      </div>
    </div>
    <div
      v-else-if="$slots.savebar && showSaveBar"
      class="k-savebar-dock"
      :class="{ 'is-idle': saveBarIdle }"
    >
      <div class="pane-inner savebar-dock-inner">
        <slot name="savebar" />
      </div>
    </div>
  </component>
</template>

<style scoped>
.pane-head.has-tabs {
  border-bottom: 0;
}
.pane-inner {
  width: 100%;
  max-width: var(--canvas-max);
}
.head-main {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 16px;
}
.head-identity {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1 1 18rem;
}
.pane-title {
  margin: 0;
  font-size: 22px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--ui-text-highlighted);
}
.head-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 7px;
  min-width: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}
.status-pill {
  min-height: 22px;
  font-weight: 500;
}
.status-pill-dot {
  display: inline-block;
  flex: none;
  width: 6px;
  height: 6px;
  background: currentColor;
}
.head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  flex: none;
  max-width: 100%;
}
.pane-tabs-bar {
  flex: none;
  padding: 0 28px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
.pane-scroll {
  container-type: inline-size;
  container-name: settings-canvas;
}
.pane-stack {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.settings-pane :deep(.status-sep) {
  color: var(--ui-border-accented);
}
.pane-stack :deep(.section-lead) {
  margin: -4px 0 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--ui-text-muted);
}
.savebar-dock-inner :deep(.save-bar) {
  position: static;
  margin-top: 0;
  border: 0;
  background: transparent;
}
.savebar-dock-inner :deep(.save-main),
.savebar-dock-inner :deep(.save-diff-wrap) {
  padding-inline: 0;
  background: transparent;
}
@media (min-width: 768px) and (max-height: 760px) {
  .pane-title {
    font-size: 20px;
  }
}
@media (max-width: 767.98px) {
  .settings-pane {
    overflow-y: auto;
  }
  .head-identity {
    flex-basis: 12rem;
  }
  .pane-title {
    font-size: 19px;
  }
  .head-status {
    column-gap: 10px;
  }
  .pane-tabs-bar {
    position: sticky;
    top: 0;
    z-index: 10;
    padding: 0 14px;
  }
  .pane-scroll {
    flex: 1 0 auto;
    overflow: visible;
  }
  .head-actions :deep(.head-usage-link),
  .settings-pane :deep(.status-sep) {
    display: none;
  }
}
</style>
