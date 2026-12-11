<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { computed, ref, watch } from 'vue'

import { api } from '../api/endpoints'
import { useDebounced } from '../composables/useDebounced'
import { t } from '../i18n'
import { icons } from '../icons'
import ReadFailureNote from './ui/ReadFailureNote.vue'

const props = withDefaults(
  defineProps<{
    excludeShortId?: string | null
    disabled?: boolean
  }>(),
  {
    excludeShortId: null,
    disabled: false,
  },
)

const emit = defineEmits<{
  insertLink: [shortId: string]
}>()

const linkPickerOpen = ref(false)
let suppressCloseFocus = false

const pickerContentHandlers = {
  onCloseAutoFocus(event: Event) {
    if (suppressCloseFocus) {
      suppressCloseFocus = false
      event.preventDefault()
    }
  },
}

watch(linkPickerOpen, (visible) => {
  if (visible) suppressCloseFocus = false
})

const linkQueryInput = ref('')
const linkQuery = useDebounced(linkQueryInput, 200)
const linkMatches = useQuery({
  queryKey: computed(() => ['entry-link-lookup', linkQuery.value] as const),
  queryFn: ({ queryKey: [, q] }) => api.entries({ q: q || undefined, mode: 'lookup', limit: 10 }),
  enabled: linkPickerOpen,
})

const visibleLinkMatches = computed(() =>
  (linkMatches.data.value?.items ?? []).filter((item) => item.shortId !== props.excludeShortId),
)

function selectLink(shortId: string) {
  suppressCloseFocus = true
  emit('insertLink', shortId)
  linkPickerOpen.value = false
  linkQueryInput.value = ''
}

function closeAll() {
  linkPickerOpen.value = false
}

defineExpose({ closeAll })
</script>

<template>
  <UPopover
    v-model:open="linkPickerOpen"
    :content="{ align: 'start', sideOffset: 6, ...pickerContentHandlers }"
  >
    <UButton
      type="button"
      size="xs"
      color="neutral"
      variant="outline"
      :icon="icons.links"
      :disabled="disabled"
    >
      {{ t('memories.editor.insertLink') }}
    </UButton>
    <template #content>
      <div class="k-popover picker-pop">
        <div class="k-popover-head picker-pop-head">
          <UInput
            v-model="linkQueryInput"
            size="xs"
            :icon="icons.search"
            :placeholder="t('memories.editor.linkSearchPlaceholder')"
            class="w-full"
          />
        </div>
        <div v-if="linkMatches.isError.value" class="px-2.5 pt-2">
          <ReadFailureNote :query="linkMatches" size="xs" />
        </div>
        <ul class="k-popover-body picker-pop-list divide-y divide-default text-sm">
          <li v-for="item in visibleLinkMatches" :key="item.shortId">
            <button
              type="button"
              class="link-picker-item flex w-full items-center gap-2 px-1.5 py-1.5 text-left hover:bg-elevated"
              :title="
                t('memories.links.itemTitle', {
                  title: item.title,
                  shortId: item.shortId,
                })
              "
              @click="selectLink(item.shortId)"
            >
              <span class="truncate">{{ item.title }}</span>
            </button>
          </li>
          <li
            v-if="
              !linkMatches.isPending.value &&
              !linkMatches.isError.value &&
              !visibleLinkMatches.length
            "
            class="py-3 text-center text-xs text-muted"
          >
            {{ t('memories.editor.noMatchingMemories') }}
          </li>
        </ul>
      </div>
    </template>
  </UPopover>
</template>

<style scoped>
.picker-pop {
  width: min(21rem, calc(100vw - 2rem));
}
.picker-pop-head {
  padding: 10px;
}
.picker-pop-list {
  gap: 0;
  padding: 6px 10px;
}
@media (pointer: coarse) {
  .link-picker-item {
    min-height: 36px;
  }
}
</style>
