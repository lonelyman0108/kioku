<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { computed, ref, watch } from 'vue'

import { api } from '../api/endpoints'
import { useDebounced } from '../composables/useDebounced'
import { useSiblingPopovers } from '../composables/useSiblingPopovers'
import { formatCredentialPlaceholder } from '../credentials'
import { t } from '../i18n'
import { icons } from '../icons'
import { newCredentialRoute } from '../routes'
import ReadFailureNote from './ui/ReadFailureNote.vue'

const props = withDefaults(
  defineProps<{
    excludeShortId?: string | null
    showCreateCredential?: boolean
    disabled?: boolean
  }>(),
  {
    excludeShortId: null,
    showCreateCredential: true,
    disabled: false,
  },
)

const emit = defineEmits<{
  insertLink: [shortId: string]
  insertCredential: [placeholder: string]
}>()

const linkPickerOpen = ref(false)
const credPickerOpen = ref(false)
const linkTriggerRef = ref<{ $el?: HTMLElement } | null>(null)
const credTriggerRef = ref<{ $el?: HTMLElement } | null>(null)

const popovers = useSiblingPopovers({
  link: { open: linkPickerOpen, getTriggerEl: () => linkTriggerRef.value?.$el ?? null },
  cred: { open: credPickerOpen, getTriggerEl: () => credTriggerRef.value?.$el ?? null },
})
let suppressCloseFocus = false

function pickerContentHandlers(key: 'link' | 'cred') {
  const base = popovers.contentHandlers(key)
  return {
    ...base,
    onCloseAutoFocus(event: Event) {
      if (suppressCloseFocus) {
        suppressCloseFocus = false
        event.preventDefault()
        return
      }
      base.onCloseAutoFocus(event)
    },
  }
}

watch(linkPickerOpen, (visible) => {
  if (visible) {
    suppressCloseFocus = false
    popovers.onOpened('link')
  }
})
watch(credPickerOpen, (visible) => {
  if (visible) {
    suppressCloseFocus = false
    popovers.onOpened('cred')
  }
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

const credQuery = ref('')
const credentialsList = useQuery({
  queryKey: ['credentials'] as const,
  queryFn: () => api.credentials(),
  enabled: credPickerOpen,
})

const filteredCredentials = computed(() => {
  const items = credentialsList.data.value?.items ?? []
  const q = credQuery.value.trim().toLowerCase()
  if (!q) return items
  return items.filter(
    (c) =>
      c.label.toLowerCase().includes(q) ||
      c.slug.toLowerCase().includes(q) ||
      (c.description ?? '').toLowerCase().includes(q) ||
      c.fieldMeta.some(
        (f) => f.name.toLowerCase().includes(q) || (f.label ?? '').toLowerCase().includes(q),
      ),
  )
})

function selectLink(shortId: string) {
  suppressCloseFocus = true
  emit('insertLink', shortId)
  linkPickerOpen.value = false
  linkQueryInput.value = ''
}

function selectCredential(placeholder: string) {
  suppressCloseFocus = true
  emit('insertCredential', placeholder)
  credPickerOpen.value = false
  credQuery.value = ''
}

function closeAll() {
  linkPickerOpen.value = false
  credPickerOpen.value = false
}

defineExpose({ closeAll })
</script>

<template>
  <UPopover
    v-model:open="linkPickerOpen"
    :content="{ align: 'start', sideOffset: 6, ...pickerContentHandlers('link') }"
  >
    <UButton
      ref="linkTriggerRef"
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

  <UPopover
    v-model:open="credPickerOpen"
    :content="{ align: 'start', sideOffset: 6, ...pickerContentHandlers('cred') }"
  >
    <UButton
      ref="credTriggerRef"
      type="button"
      size="xs"
      color="neutral"
      variant="outline"
      :icon="icons.credentials"
      :disabled="disabled"
    >
      {{ t('memories.editor.insertCred') }}
    </UButton>
    <template #content>
      <div class="k-popover picker-pop">
        <div class="k-popover-head picker-pop-head">
          <UInput
            v-model="credQuery"
            size="xs"
            :icon="icons.search"
            :placeholder="t('memories.editor.credSearchPlaceholder')"
            class="w-full"
          />
        </div>
        <div v-if="credentialsList.isError.value" class="px-2.5 pt-2">
          <ReadFailureNote :query="credentialsList" size="xs" />
        </div>
        <ul class="k-popover-body picker-pop-list">
          <li v-for="cred in filteredCredentials" :key="cred.id" class="cred-picker-item">
            <button
              type="button"
              class="cred-picker-main"
              @click="selectCredential(formatCredentialPlaceholder(cred))"
            >
              <span class="min-w-0 flex-1 truncate font-medium" :title="cred.label">{{
                cred.label
              }}</span>
              <span class="max-w-[55%] truncate font-mono text-xs text-muted" :title="cred.slug">
                {{ cred.slug }}
              </span>
            </button>
            <div v-if="cred.fieldMeta.length > 1" class="cred-picker-fields">
              <button
                v-for="field in cred.fieldMeta"
                :key="field.name"
                type="button"
                class="cred-field-chip"
                :title="
                  t('memories.editor.insertCredFieldTitle', {
                    placeholder: formatCredentialPlaceholder(cred, field.name),
                  })
                "
                @click="selectCredential(formatCredentialPlaceholder(cred, field.name))"
              >
                <span class="k-truncate font-mono">{{
                  field.name === cred.primaryField ? field.name : `#${field.name}`
                }}</span>
              </button>
            </div>
          </li>
          <li
            v-if="
              !credentialsList.isPending.value &&
              !credentialsList.isError.value &&
              !filteredCredentials.length
            "
            class="py-3 text-center text-xs text-muted"
          >
            {{
              credQuery.trim() ? t('memories.editor.noMatchingCreds') : t('memories.editor.noCreds')
            }}
          </li>
        </ul>
        <div v-if="showCreateCredential" class="k-popover-foot picker-pop-foot">
          <UButton
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.credentials"
            :to="newCredentialRoute()"
            target="_blank"
            rel="noopener noreferrer"
            class="w-full justify-center"
          >
            {{ t('ui.secretAlert.openCredentials') }}
          </UButton>
        </div>
      </div>
    </template>
  </UPopover>
</template>

<style scoped>
.picker-pop {
  width: min(21rem, calc(100vw - 2rem));
}
.picker-pop-head,
.picker-pop-foot {
  padding: 10px;
}
.picker-pop-list {
  gap: 0;
  padding: 6px 10px;
}
.cred-picker-item {
  padding: 6px 2px;
  border-bottom: 1px solid var(--ui-border-muted);
}
.cred-picker-main {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 3px 4px;
  text-align: left;
  font-size: 13px;
  cursor: pointer;
}
.cred-picker-main:hover {
  background: var(--ui-bg-elevated);
}
.cred-picker-fields {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 4px;
  padding-left: 4px;
}
.cred-field-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
  padding: 1px 6px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-muted);
  font-size: 12px;
  color: var(--ui-text-toned);
  cursor: pointer;
}
.cred-field-chip:hover {
  border-color: var(--ui-rule);
  color: var(--ui-text-highlighted);
}
@media (pointer: coarse) {
  .cred-field-chip,
  .cred-picker-main,
  .link-picker-item {
    min-height: 36px;
  }
  .cred-picker-main {
    align-items: center;
  }
}
</style>
