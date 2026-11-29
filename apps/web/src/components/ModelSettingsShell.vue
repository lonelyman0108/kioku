<script lang="ts">
import type {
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
import { ME_KEY, type ReadState } from '../query'
import type { SaveBarChange } from './ui/SaveBar.vue'

export const MODELS_SETTINGS_KEY = ['models-settings'] as const

export interface ModelSettingsQueryState extends ReadState {
  isError: { readonly value: boolean }
  isPending: { readonly value: boolean }
}

export const formatProbeMessage = (res: TestModelResponse, suffix = '') =>
  res.ok
    ? `连接正常（${res.latencyMs} ms${res.dimensions ? `，${res.dimensions} 维` : ''}${suffix}）`
    : `连接失败：${res.error ?? '未知原因'}${suffix}`

export function useModelProbe<Extra extends Record<string, unknown> = Record<string, never>>() {
  const results = reactive<Record<string, TestModelResponse & Extra>>({})
  const testingKey = ref<string | null>(null)

  function clear(prefix?: string) {
    if (prefix && prefix in results) delete results[prefix]
    else
      for (const key of Object.keys(results))
        if (!prefix || key.startsWith(prefix)) delete results[key]
  }

  async function run(key: string, req: TestModelRequest, extra?: Extra) {
    if (testingKey.value) return
    testingKey.value = key
    delete results[key]
    try {
      results[key] = Object.assign(await api.testModel(req), extra) as TestModelResponse & Extra
    } catch (err) {
      const error = err instanceof ApiError ? err.message : '测试失败'
      results[key] = Object.assign({ ok: false, latencyMs: 0, error }, extra) as TestModelResponse &
        Extra
    } finally {
      testingKey.value = null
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
      toast.add({ title: err instanceof ApiError ? err.message : '保存失败', color: 'error' })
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
import { icons } from '../icons'
import { modelUsageRoute } from '../routes'
import ReadFailureNote from './ui/ReadFailureNote.vue'
import SaveBar from './ui/SaveBar.vue'

withDefaults(
  defineProps<{
    title: string
    statusPill?: { text: string; ok: boolean } | null
    query: ModelSettingsQueryState
    dirtyChanges: readonly SaveBarChange[]
    saving: boolean
    problem?: string | null
    skeletonClass?: string
    stackClass?: string
    canvasMax?: string
  }>(),
  {
    statusPill: null,
    problem: null,
    skeletonClass: 'h-28 w-full',
    stackClass: 'gap-6',
    canvasMax: '920px',
  },
)
const emit = defineEmits<{ save: []; discard: [] }>()
</script>

<template>
  <form
    class="editor-pane flex min-h-0 min-w-0 flex-1 flex-col bg-default"
    :style="{ '--canvas-max': canvasMax }"
    @submit.prevent="emit('save')"
  >
    <header
      class="editor-head flex-none border-b border-default bg-default px-7 pt-4 pb-3.5 max-md:px-3.5 max-md:pt-3 max-md:pb-2.5"
    >
      <div
        class="canvas-inner flex w-full max-w-(--canvas-max) flex-wrap items-start justify-between gap-x-4 gap-y-2.5"
      >
        <div class="flex min-w-0 flex-[1_1_18rem] flex-col gap-1.5">
          <h1 class="m-0 text-[22px]/snug font-medium text-highlighted max-md:text-[19px]/snug">
            {{ title }}
          </h1>
          <div
            class="flex min-w-0 flex-wrap items-center gap-x-[7px] gap-y-1 text-xs/normal text-muted max-sm:gap-x-2.5"
          >
            <span
              v-if="statusPill"
              class="inline-flex h-[22px] items-center gap-[5px] border bg-(--ui-bg-bright) px-[7px] text-xs/none font-medium whitespace-nowrap"
              :class="statusPill.ok ? 'border-success text-success' : 'border-accented text-muted'"
            >
              <span class="inline-block size-1.5 flex-none bg-current" aria-hidden="true" />
              <span class="tabular-nums">{{ statusPill.text }}</span>
            </span>
            <slot name="status" />
          </div>
        </div>
        <div class="head-actions flex max-w-full flex-none flex-wrap items-center gap-2">
          <UButton
            size="sm"
            color="neutral"
            variant="ghost"
            :icon="icons.barChart"
            :to="modelUsageRoute()"
            label="调用与用量"
            class="head-usage-link shrink-0 whitespace-nowrap"
          />
          <slot name="actions" />
        </div>
      </div>
    </header>

    <div
      class="editor-scroll min-h-0 flex-1 overflow-y-auto px-7 pt-5 pb-8 max-md:px-3.5 max-md:pt-3.5 max-md:pb-7"
    >
      <div
        class="canvas-inner page-stack flex w-full max-w-(--canvas-max) flex-col"
        :class="stackClass"
      >
        <ReadFailureNote v-if="query.isError.value" :query="query" />
        <slot name="before" />
        <div v-if="query.isPending.value" class="space-y-4">
          <USkeleton v-for="n in 3" :key="n" :class="skeletonClass" />
        </div>
        <template v-else-if="query.data.value"><slot /></template>
      </div>
    </div>

    <div
      v-if="query.data.value"
      class="savebar-dock flex-none border-t border-rule bg-muted px-7 max-md:px-3.5"
      :class="{ 'is-idle': dirtyChanges.length === 0 && !saving && !problem }"
    >
      <div class="canvas-inner savebar-dock-inner w-full max-w-(--canvas-max)">
        <SaveBar
          always-show
          :disable-discard-when-idle="true"
          :count="dirtyChanges.length"
          :changes="dirtyChanges"
          :saving="saving"
          :problem="problem"
          discard-label="重置"
          save-label="保存更改"
          @discard="emit('discard')"
        />
      </div>
    </div>
  </form>
</template>

<style scoped>
.editor-pane {
  --canvas-max: 920px;
}
.head-actions {
  max-width: 100%;
}
.editor-scroll {
  container-type: inline-size;
  container-name: settings-canvas;
}
.editor-pane :deep(.status-sep) {
  color: var(--ui-border-accented);
}
.page-stack :deep(.paper-section) {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.page-stack :deep(.section-lead) {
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
  .editor-head {
    padding-block: 10px 8px;
  }
  .editor-head h1 {
    font-size: 20px;
  }
  .editor-scroll {
    padding-block: 14px 24px;
  }
}
@media (max-width: 767.98px) {
  .editor-pane {
    display: flex;
    flex-direction: column;
    overflow-y: auto;
  }
  .editor-scroll {
    flex: 1 0 auto;
    overflow: visible;
  }
  .head-actions :deep(.head-usage-link) {
    display: none;
  }
  .savebar-dock {
    position: sticky;
    bottom: 0;
    z-index: 12;
  }
}
@media (max-width: 639.98px) {
  .editor-pane :deep(.status-sep) {
    display: none;
  }
}
@media (max-width: 767.98px), (max-height: 760px) {
  .savebar-dock.is-idle {
    display: none;
  }
}
</style>
