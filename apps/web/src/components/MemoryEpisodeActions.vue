<script lang="ts">
import type { EntryKind } from '@kioku/contracts'
import type { DropdownMenuItem } from '@nuxt/ui'

import { t } from '../i18n'
import { icons } from '../icons'
import { settingsRoute } from '../routes'

export interface EditorOrganizeMenuInput {
  hasChatModel: boolean
  hasEmbeddingModel: boolean
  onRefine: () => void
  onTidy: () => void
  onCrossCheck: () => void
}

export function buildEditorOrganizeMenuItems(input: EditorOrganizeMenuInput): DropdownMenuItem[][] {
  if (!input.hasChatModel) {
    return [
      [{ type: 'label', label: t('memories.editor.needChatModel') }],
      [
        {
          label: t('memories.editor.goConfigModels'),
          icon: icons.models,
          to: settingsRoute(input.hasEmbeddingModel ? 'routing' : 'models'),
        },
      ],
    ]
  }
  return [
    [
      { label: t('memories.editor.actionRevise'), icon: icons.sparkles, onSelect: input.onRefine },
      { label: t('memories.editor.actionTidy'), icon: icons.tidy, onSelect: input.onTidy },
      {
        label: t('memories.editor.actionCrossCheck'),
        icon: icons.links,
        onSelect: input.onCrossCheck,
      },
    ],
  ]
}

export interface MobileMoreMenuInput {
  kind: EntryKind
  dreamChecked: boolean
  isDeleted: boolean
  hasChatModel: boolean
  busy: boolean
  restoring: boolean
  onPromote: () => void
  onOrganizeEpisode: () => void
  onMarkChecked: () => void
  onOpenHistory: () => void
  onRestore: () => void
  onDelete: () => void
}

// 手机端阅读态顶栏「更多」菜单，将次级与会话摘要快捷操作收拢释放首屏空间
export function buildMobileMoreMenuItems(input: MobileMoreMenuInput): DropdownMenuItem[][] {
  const primaryGroup: DropdownMenuItem[] = []
  if (!input.isDeleted && input.kind === 'episode') {
    primaryGroup.push(
      {
        label: t('memories.editor.promoteEpisode'),
        icon: icons.promote,
        disabled: input.busy,
        onSelect: input.onPromote,
      },
      {
        label: t('memories.editor.episodeOrganizeNow'),
        icon: icons.sparkles,
        disabled: !input.hasChatModel || input.busy,
        onSelect: input.onOrganizeEpisode,
      },
    )
    if (!input.dreamChecked) {
      primaryGroup.push({
        label: t('memories.editor.episodeMarkChecked'),
        icon: icons.checkCircle,
        disabled: input.busy,
        onSelect: input.onMarkChecked,
      })
    }
  }
  primaryGroup.push({
    label: t('memories.editor.history'),
    icon: icons.history,
    onSelect: input.onOpenHistory,
  })
  if (input.isDeleted) {
    primaryGroup.push({
      label: t('memories.editor.recover'),
      icon: icons.undelete,
      disabled: input.restoring,
      onSelect: input.onRestore,
    })
  }
  const dangerGroup: DropdownMenuItem[] = [
    {
      label: input.isDeleted ? t('memories.editor.deletePermanent') : t('common.delete'),
      icon: icons.remove,
      color: 'error',
      disabled: input.busy,
      onSelect: input.onDelete,
    },
  ]
  return [primaryGroup, dangerGroup]
}
</script>

<script setup lang="ts">
import type { EntryDetailResponse } from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQueryClient } from '@tanstack/vue-query'
import { ref } from 'vue'
import { useRouter } from 'vue-router'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'

const props = withDefaults(
  defineProps<{
    detail: EntryDetailResponse
    hasChatModel: boolean
    disabled?: boolean
    promoting?: boolean
  }>(),
  { disabled: false, promoting: false },
)

const emit = defineEmits<{
  promote: []
  changed: [detail: EntryDetailResponse]
}>()

const toast = useToast()
const router = useRouter()
const queryClient = useQueryClient()

const organizing = ref(false)
const marking = ref(false)

async function organizeNow() {
  if (props.disabled || organizing.value || marking.value || !props.hasChatModel) return
  organizing.value = true
  try {
    const res = await api.runDream({
      mode: 'standard',
      targetShortIds: [props.detail.entry.shortId],
      forceRegenerate: true,
    })
    if (res.started) {
      toast.add({
        title:
          res.status === 'queued'
            ? t('memories.editor.toastEpisodeOrganizeQueued', { position: res.position ?? 1 })
            : t('memories.editor.toastEpisodeOrganizeStarted'),
        color: 'success',
        actions: [
          {
            label: t('memories.page.goOrganize'),
            icon: icons.listChecks,
            color: 'neutral',
            variant: 'outline',
            onClick: () => void router.push({ name: 'organize' }),
          },
        ],
      })
      void queryClient.invalidateQueries({ queryKey: ['inbox'] })
    } else {
      toast.add({
        title: res.reason ?? t('memories.page.batchAlreadyRunning'),
        color: 'neutral',
      })
    }
  } catch (err) {
    toast.add({
      title:
        err instanceof ApiError ? err.message : t('memories.editor.toastEpisodeOrganizeFailed'),
      color: 'error',
    })
  } finally {
    organizing.value = false
  }
}

async function markChecked() {
  if (props.disabled || organizing.value || marking.value || props.detail.entry.dreamChecked) return
  marking.value = true
  try {
    const updated = await api.markEpisodeChecked(props.detail.entry.shortId)
    const nextDetail: EntryDetailResponse = { ...props.detail, entry: updated }
    queryClient.setQueryData(['entry', props.detail.entry.shortId], nextDetail)
    void queryClient.invalidateQueries({ queryKey: ['inbox'] })
    emit('changed', nextDetail)
    toast.add({ title: t('memories.editor.toastEpisodeMarkedChecked'), color: 'success' })
  } catch (err) {
    toast.add({
      title:
        err instanceof ApiError ? err.message : t('memories.editor.toastEpisodeMarkCheckedFailed'),
      color: 'error',
    })
  } finally {
    marking.value = false
  }
}

defineExpose({ organizeNow, markChecked })
</script>

<template>
  <UButton
    size="sm"
    :icon="icons.promote"
    :loading="promoting"
    :disabled="disabled || organizing || marking"
    @click="emit('promote')"
  >
    {{ t('memories.editor.promoteEpisode') }}
  </UButton>
  <UButton
    size="sm"
    color="neutral"
    variant="outline"
    :icon="icons.sparkles"
    :loading="organizing"
    :disabled="!hasChatModel || disabled || marking"
    :title="!hasChatModel ? t('memories.editor.needChatModel') : undefined"
    @click="organizeNow"
  >
    {{ t('memories.editor.episodeOrganizeNow') }}
  </UButton>
  <UButton
    v-if="!detail.entry.dreamChecked"
    size="sm"
    color="neutral"
    variant="outline"
    :icon="icons.checkCircle"
    :loading="marking"
    :disabled="disabled || organizing"
    @click="markChecked"
  >
    {{ t('memories.editor.episodeMarkChecked') }}
  </UButton>
</template>
