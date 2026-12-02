<script setup lang="ts">
import {
  normalizeSlugList,
  type BootMode,
  type EntryDetailResponse,
  type EntryFacetsSummary,
} from '@kioku/contracts'
import { useKbd, useToast } from '@nuxt/ui/composables'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { useUnsavedGuard } from '../composables/unsavedChanges'
import { replaceMatchAtRange } from '../credentials'
import { validateEntryCreateDraft } from '../entryDraft'
import { t } from '../i18n'
import { icons } from '../icons'
import { isImeComposing } from '../keyboard'
import type { SecretMatch } from '../secretHint'
import { fromLocalInput } from '../time'
import ConsequenceModal from './ConsequenceModal.vue'
import InlineCredentialCaptureModal, {
  type InlineCredentialSavedPayload,
} from './InlineCredentialCaptureModal.vue'
import MemoryCreateFields from './MemoryCreateFields.vue'
import MemoryInsertPickers from './MemoryInsertPickers.vue'
import type { SceneScopeValue } from './SceneScopePicker.vue'

const props = withDefaults(
  defineProps<{
    facets?: EntryFacetsSummary | null
    initialScope?: Partial<SceneScopeValue> | null
  }>(),
  { facets: null, initialScope: null },
)
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ created: [detail: EntryDetailResponse] }>()

const form = reactive({
  title: '',
  summary: '',
  content: '',
  disclosure: '',
  bootMode: 'none' as BootMode,
  topics: [] as string[],
  validTo: '',
})
const scope = ref<SceneScopeValue>({ envs: [], realms: [], projects: [], runtimes: [] })
const initialScopeSnapshot = ref<SceneScopeValue>({
  envs: [],
  realms: [],
  projects: [],
  runtimes: [],
})
const attrsOpen = ref(false)
const contentTab = ref<'edit' | 'preview'>('edit')
const saving = ref(false)
const error = ref<string | null>(null)
const toast = useToast()
const fieldsRef = ref<InstanceType<typeof MemoryCreateFields> | null>(null)
const captureModalOpen = ref(false)
const captureTarget = ref<SecretMatch | null>(null)
const captureMode = ref<'replace' | 'insert'>('replace')
const discardConfirmOpen = ref(false)

const { getKbdKey } = useKbd()
const submitShortcut = computed(() => {
  const mod = getKbdKey('meta')?.trim() || 'Ctrl'
  return mod === '⌘' ? '⌘↵' : `${mod}+Enter`
})

watch(
  open,
  (visible) => {
    if (!visible) {
      captureModalOpen.value = false
      captureTarget.value = null
      discardConfirmOpen.value = false
      return
    }
    form.title = ''
    form.summary = ''
    form.content = ''
    form.disclosure = ''
    form.bootMode = 'none'
    form.topics = []
    form.validTo = ''
    const nextScope: SceneScopeValue = {
      envs: [...(props.initialScope?.envs ?? [])],
      realms: [...(props.initialScope?.realms ?? [])],
      projects: [...(props.initialScope?.projects ?? [])],
      runtimes: [...(props.initialScope?.runtimes ?? [])],
    }
    scope.value = nextScope
    initialScopeSnapshot.value = {
      envs: [...nextScope.envs],
      realms: [...nextScope.realms],
      projects: [...nextScope.projects],
      runtimes: [...nextScope.runtimes],
    }
    attrsOpen.value =
      nextScope.envs.length > 0 ||
      nextScope.realms.length > 0 ||
      nextScope.projects.length > 0 ||
      nextScope.runtimes.length > 0
    contentTab.value = 'edit'
    fieldsRef.value?.refreshMinValidTo()
    error.value = null
    captureModalOpen.value = false
    captureTarget.value = null
    discardConfirmOpen.value = false
  },
  { immediate: true },
)

const sameList = (a: readonly string[], b: readonly string[]) =>
  normalizeSlugList(a).join('\n') === normalizeSlugList(b).join('\n')

const hasUnsavedDraft = computed(() => {
  if (!open.value) return false
  return (
    form.title.trim().length > 0 ||
    form.summary.trim().length > 0 ||
    form.content.trim().length > 0 ||
    form.disclosure.trim().length > 0 ||
    form.bootMode !== 'none' ||
    form.topics.length > 0 ||
    form.validTo.length > 0 ||
    !sameList(scope.value.envs, initialScopeSnapshot.value.envs) ||
    !sameList(scope.value.realms, initialScopeSnapshot.value.realms) ||
    !sameList(scope.value.projects, initialScopeSnapshot.value.projects) ||
    !sameList(scope.value.runtimes, initialScopeSnapshot.value.runtimes)
  )
})
useUnsavedGuard(hasUnsavedDraft, { leavesOn: (to, from) => to.name !== from.name })

function requestClose() {
  if (saving.value || captureModalOpen.value || discardConfirmOpen.value) return
  if (hasUnsavedDraft.value) {
    discardConfirmOpen.value = true
    return
  }
  open.value = false
}

function onModalOpenAutoFocus(event: Event) {
  event.preventDefault()
  void nextTick(() => {
    fieldsRef.value?.focusTitle()
  })
}

function onModalOpenChange(next: boolean) {
  if (!next) {
    requestClose()
    return
  }
  open.value = true
}

function confirmDiscardAndClose() {
  discardConfirmOpen.value = false
  open.value = false
}

function openReplaceSecret(match: SecretMatch) {
  captureMode.value = 'replace'
  captureTarget.value = match
  captureModalOpen.value = true
}

function openInsertNewCredential() {
  captureMode.value = 'insert'
  captureTarget.value = null
  captureModalOpen.value = true
}

function onInlineCredentialSaved(payload: InlineCredentialSavedPayload) {
  if (captureMode.value === 'replace' && captureTarget.value) {
    form.content = replaceMatchAtRange(form.content, captureTarget.value, payload.placeholder)
    toast.add({
      title: t('memories.create.toastReplaced', { placeholder: payload.placeholder }),
      color: 'success',
    })
  } else {
    fieldsRef.value?.insertSnippetAtCursor(payload.placeholder)
    toast.add({
      title: t('memories.create.toastInserted', { placeholder: payload.placeholder }),
      color: 'success',
    })
  }
  captureTarget.value = null
}

const validationProblem = computed(() => validateEntryCreateDraft(form))

const canSubmit = computed(
  () => form.content.trim().length > 0 && !validationProblem.value && !saving.value,
)

async function submit() {
  if (!canSubmit.value) return
  saving.value = true
  error.value = null
  try {
    const validTo = form.validTo ? fromLocalInput(form.validTo) : null
    const detail = await api.createEntry({
      ...(form.title.trim() ? { title: form.title.trim() } : {}),
      summary: form.summary.trim() || null,
      content: form.content,
      disclosure: form.disclosure.trim() || null,
      bootMode: form.bootMode,
      isPinned: form.bootMode !== 'none',
      topics: form.topics,
      envs: scope.value.envs,
      realms: scope.value.realms,
      projects: scope.value.projects,
      runtimes: scope.value.runtimes,
      validTo,
    })
    open.value = false
    emit('created', detail)
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : t('memories.create.failed')
  } finally {
    saving.value = false
  }
}

function onModalKeydown(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    isImeComposing(event) ||
    !open.value ||
    captureModalOpen.value ||
    discardConfirmOpen.value ||
    !(event.metaKey || event.ctrlKey) ||
    event.shiftKey ||
    event.altKey ||
    event.key !== 'Enter'
  ) {
    return
  }
  if (!canSubmit.value) return
  event.preventDefault()
  void submit()
}

watch(captureModalOpen, (visible) => {
  if (!visible) captureTarget.value = null
})

onMounted(() => window.addEventListener('keydown', onModalKeydown))
onBeforeUnmount(() => {
  captureTarget.value = null
  window.removeEventListener('keydown', onModalKeydown)
})
</script>

<template>
  <UModal
    :open="open"
    :title="t('memories.create.title')"
    :dismissible="!saving && !captureModalOpen && !discardConfirmOpen && !hasUnsavedDraft"
    :close="!saving"
    :content="{ onOpenAutoFocus: onModalOpenAutoFocus }"
    :ui="{ content: 'max-w-3xl sm:max-w-3xl' }"
    @update:open="onModalOpenChange"
    @close:prevent="requestClose"
  >
    <template #body>
      <div class="space-y-4">
        <MemoryCreateFields
          ref="fieldsRef"
          v-model:title="form.title"
          v-model:topics="form.topics"
          v-model:summary="form.summary"
          v-model:content="form.content"
          v-model:disclosure="form.disclosure"
          v-model:valid-to="form.validTo"
          v-model:boot-mode="form.bootMode"
          v-model:scope="scope"
          v-model:attrs-open="attrsOpen"
          v-model:content-tab="contentTab"
          :facets="facets"
          show-summary
          show-valid-to
          collapsible-attrs
          show-preview-tabs
          show-title-hint
          warn-missing-summary
          :content-rows="9"
          :content-max-rows="18"
          :content-placeholder="t('memories.create.contentPlaceholder')"
          @capture-secret="openReplaceSecret"
        >
          <template #content-actions>
            <MemoryInsertPickers
              v-if="contentTab === 'edit'"
              @insert-link="(sid) => fieldsRef?.insertSnippetAtCursor(`[[${sid}]]`)"
              @insert-credential="(placeholder) => fieldsRef?.insertSnippetAtCursor(placeholder)"
              @create-credential="openInsertNewCredential"
            />
          </template>
        </MemoryCreateFields>
      </div>
    </template>
    <template #footer>
      <div class="create-footer">
        <p v-if="error || validationProblem" class="text-sm text-error" role="alert">
          {{ error ?? validationProblem }}
        </p>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" :disabled="saving" @click="requestClose">
            {{ t('common.cancel') }}
          </UButton>
          <UButton
            :icon="icons.check"
            :loading="saving"
            :disabled="!canSubmit"
            :title="t('memories.create.submitTitle', { shortcut: submitShortcut })"
            @click="submit"
          >
            {{ t('memories.create.title') }}
            <span class="k-kbd-hint" aria-hidden="true">
              <UKbd value="meta" variant="solid" />
              <UKbd value="enter" variant="solid" />
            </span>
          </UButton>
        </div>
      </div>
    </template>
  </UModal>

  <InlineCredentialCaptureModal
    v-model:open="captureModalOpen"
    :initial-value="captureTarget?.match ?? ''"
    :initial-match="captureTarget"
    :default-realms="scope.realms"
    silent-success-toast
    :title="
      captureMode === 'replace'
        ? t('memories.create.captureReplaceTitle')
        : t('memories.create.insertNewCred')
    "
    :action-label="
      captureMode === 'replace'
        ? t('memories.create.captureReplaceAction')
        : t('memories.create.captureInsertAction')
    "
    @saved="onInlineCredentialSaved"
  />

  <ConsequenceModal
    :open="discardConfirmOpen"
    :title="t('memories.create.discardTitle')"
    :consequences="[t('memories.create.discardConsequence')]"
    :action="t('memories.create.discardAction')"
    :action-icon="icons.cancel"
    @confirm="confirmDiscardAndClose"
    @close="discardConfirmOpen = false"
  />
</template>

<style scoped>
.create-footer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}
</style>
