<script setup lang="ts">
import {
  BOOT_MODES,
  Disclosure,
  DISCLOSURE_MAX,
  ENTRY_CONTENT_MAX,
  ENTRY_SUMMARY_MAX,
  ENTRY_TITLE_NEW_MAX,
  EntrySummary,
  lintEntryHygiene,
  localizeContractMessage,
  NewEntryTitle,
  normalizeSlugList,
  PINNED_FULL_SOFT_WARN_CHARS,
  TOPICS_MAX,
  TopicTag,
  type BootMode,
  type EntryDetailResponse,
  type EntryFacetsSummary,
} from '@kioku/contracts'
import { useKbd, useToast } from '@nuxt/ui/composables'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { replaceMatchAtRange } from '../credentials'
import { activeLocale, intlLocale, t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import { isImeComposing } from '../keyboard'
import { bootModeDescriptions, bootModeIcons, bootModeLabels } from '../labels'
import { findSecretMatches, type SecretMatch } from '../secretHint'
import { earliestValidTo, fromLocalInput, validToTooSoon } from '../time'
import { analyzeTitleHint } from '../titleHint'
import ConsequenceModal from './ConsequenceModal.vue'
import InlineCredentialCaptureModal, {
  type InlineCredentialSavedPayload,
} from './InlineCredentialCaptureModal.vue'
import MemoryContent from './MemoryContent.vue'
import SceneScopePicker, { type SceneScopeValue } from './SceneScopePicker.vue'
import SecretAlertBox from './SecretAlertBox.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import NoteLine from './ui/NoteLine.vue'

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
const minValidTo = ref('')
const saving = ref(false)
const error = ref<string | null>(null)
const toast = useToast()
const contentInputRef = ref<{ textareaRef?: HTMLTextAreaElement } | null>(null)
const captureModalOpen = ref(false)
const captureTarget = ref<SecretMatch | null>(null)
const captureMode = ref<'replace' | 'insert'>('replace')
const discardConfirmOpen = ref(false)

const CONTENT_TAB_OPTIONS = computed<{ value: 'edit' | 'preview'; label: string; icon: string }[]>(
  () => [
    { value: 'edit', label: t('memories.create.tabEdit'), icon: icons.edit },
    { value: 'preview', label: t('memories.create.tabPreview'), icon: icons.reveal },
  ],
)

const BOOT_MODE_OPTIONS = computed<{ value: BootMode; label: string; icon: string }[]>(() =>
  BOOT_MODES.map((value) => ({
    value,
    label: bootModeLabels[value],
    icon: bootModeIcons[value],
  })),
)

const { getKbdKey } = useKbd()
const submitShortcut = computed(() => {
  const mod = getKbdKey('meta')?.trim() || 'Ctrl'
  return mod === '⌘' ? '⌘↵' : `${mod}+Enter`
})

const attrsSummary = computed(() => {
  const parts: string[] = []
  const scopeCount =
    scope.value.envs.length +
    scope.value.realms.length +
    scope.value.projects.length +
    scope.value.runtimes.length
  parts.push(
    scopeCount > 0
      ? t('memories.create.scopeCount', { count: scopeCount })
      : t('memories.scope.global'),
  )
  if (form.disclosure.trim()) parts.push(t('memories.create.recallCueSet'))
  if (form.validTo) parts.push(t('memories.create.validToSet'))
  return parts.join(' · ')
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
    minValidTo.value = earliestValidTo()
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

function requestClose() {
  if (saving.value || captureModalOpen.value || discardConfirmOpen.value) return
  if (hasUnsavedDraft.value) {
    discardConfirmOpen.value = true
    return
  }
  open.value = false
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

const secretMatches = computed(() => findSecretMatches(form.content))

function insertSnippetAtCursor(snippet: string) {
  const el = contentInputRef.value?.textareaRef
  if (!el) {
    form.content = form.content ? `${form.content}\n${snippet}` : snippet
    return
  }
  const start = el.selectionStart ?? form.content.length
  const end = el.selectionEnd ?? start
  form.content = `${form.content.slice(0, start)}${snippet}${form.content.slice(end)}`
  void nextTick(() => {
    el.focus()
    const pos = start + snippet.length
    el.setSelectionRange(pos, pos)
  })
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
    insertSnippetAtCursor(payload.placeholder)
    toast.add({
      title: t('memories.create.toastInserted', { placeholder: payload.placeholder }),
      color: 'success',
    })
  }
  captureTarget.value = null
}
const bootWarnings = computed(() =>
  lintEntryHygiene({
    title: form.title,
    content: form.content,
    summary: form.summary,
    bootMode: form.bootMode,
    envs: scope.value.envs,
    realms: scope.value.realms,
    projects: scope.value.projects,
    runtimes: scope.value.runtimes,
  })
    .filter((w) => w.code === 'pinned_oversized' || w.code === 'pinned_missing_summary')
    .map((w) => ({
      code: w.code,
      message:
        w.code === 'pinned_oversized'
          ? t('memories.editor.warnPinnedOversized', {
              count: form.content.length,
              limit: PINNED_FULL_SOFT_WARN_CHARS,
            })
          : form.bootMode === 'index'
            ? t('memories.editor.warnIndexMissingSummary')
            : t('memories.editor.warnFullMissingSummary', { count: form.content.length }),
    })),
)
const titleHint = computed(() => analyzeTitleHint(form.title, form.content, 'create'))

function applyCleanTitle() {
  const split = titleHint.value.splittable
  if (!split) return
  form.title = split.cleanTitle
}

function localizeIssue(issues: readonly { message: string }[], fallbackKey: WebMessageKey): string {
  const msg = issues[0]?.message
  return msg ? localizeContractMessage(msg, activeLocale.value) : t(fallbackKey)
}

const validationProblem = computed(() => {
  if (form.title.trim()) {
    const parsed = NewEntryTitle.safeParse(form.title)
    if (!parsed.success) return localizeIssue(parsed.error.issues, 'memories.create.invalidTitle')
  }
  if (form.summary.trim()) {
    const parsed = EntrySummary.safeParse(form.summary)
    if (!parsed.success) return localizeIssue(parsed.error.issues, 'memories.create.invalidSummary')
  }
  if (form.disclosure.trim()) {
    const parsed = Disclosure.safeParse(form.disclosure)
    if (!parsed.success) {
      return localizeIssue(parsed.error.issues, 'memories.create.invalidRecallCue')
    }
  }
  if (form.content.length > ENTRY_CONTENT_MAX) {
    return t('memories.create.contentTooLong', {
      max: ENTRY_CONTENT_MAX.toLocaleString(intlLocale.value),
    })
  }
  if (form.topics.length > TOPICS_MAX) {
    return t('memories.create.topicsTooMany', { max: TOPICS_MAX })
  }
  for (const tag of form.topics) {
    const parsed = TopicTag.safeParse(tag)
    if (!parsed.success) return localizeIssue(parsed.error.issues, 'memories.create.invalidTopic')
  }
  if (form.validTo && validToTooSoon(form.validTo)) return t('memories.create.validToTooSoon')
  return null
})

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
    :ui="{ content: 'max-w-3xl sm:max-w-3xl' }"
    @update:open="onModalOpenChange"
    @close:prevent="requestClose"
  >
    <template #body>
      <div class="space-y-4">
        <div class="grid gap-3 sm:grid-cols-2">
          <UFormField :label="t('memories.create.fieldTitle')">
            <template #label>
              <span class="field-label">
                <UIcon :name="icons.heading" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                <span>{{ t('memories.create.fieldTitle') }}</span>
              </span>
            </template>
            <UInput v-model="form.title" :maxlength="ENTRY_TITLE_NEW_MAX" class="w-full" />
            <template #help>
              <div v-if="titleHint.message" class="title-hint-row">
                <span class="title-hint-text">{{ titleHint.message }}</span>
                <UButton
                  v-if="titleHint.splittable"
                  type="button"
                  size="xs"
                  color="warning"
                  variant="outline"
                  :icon="icons.split"
                  @click="applyCleanTitle"
                >
                  {{ t('memories.create.trimTitle') }}
                </UButton>
              </div>
              <span v-else>{{ t('memories.create.titleHelp') }}</span>
            </template>
          </UFormField>
          <UFormField :label="t('memories.create.fieldTopics')">
            <template #label>
              <span class="field-label">
                <UIcon :name="icons.topic" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                <span>{{ t('memories.create.fieldTopics') }}</span>
              </span>
            </template>
            <UInputTags
              v-model="form.topics"
              add-on-blur
              :placeholder="t('memories.create.topicsPlaceholder')"
              class="w-full"
            />
          </UFormField>
        </div>

        <UFormField
          :label="t('memories.create.fieldSummaryOptional')"
          :help="t('memories.create.summaryHelp')"
        >
          <template #label>
            <span class="field-label">
              <UIcon :name="icons.summary" class="k-icon-13 k-icon-muted" aria-hidden="true" />
              <span>{{ t('memories.create.fieldSummaryOptional') }}</span>
            </span>
          </template>
          <UTextarea
            v-model="form.summary"
            :rows="1"
            autoresize
            :maxrows="3"
            :maxlength="ENTRY_SUMMARY_MAX"
            :ui="{ base: 'py-[5px] text-sm/5 resize-none' }"
            :placeholder="t('memories.create.summaryPlaceholder')"
            class="w-full"
          />
        </UFormField>

        <SecretAlertBox :matches="secretMatches" @capture="openReplaceSecret" />

        <div class="space-y-1.5">
          <div class="content-head">
            <span class="content-label">
              <UIcon :name="icons.file" class="k-icon-13 k-icon-muted" aria-hidden="true" />
              <span>{{ t('memories.create.fieldContentMarkdown') }}</span>
            </span>
            <div class="content-head-actions">
              <UButton
                v-if="contentTab === 'edit'"
                type="button"
                size="xs"
                color="neutral"
                variant="outline"
                :icon="icons.credentials"
                @click="openInsertNewCredential"
              >
                {{ t('memories.create.insertNewCred') }}
              </UButton>
              <SegmentedChoice
                v-model="contentTab"
                :items="CONTENT_TAB_OPTIONS"
                :label="t('memories.create.contentTabAria')"
                compact
              />
            </div>
          </div>
          <UTextarea
            v-if="contentTab === 'edit'"
            ref="contentInputRef"
            v-model="form.content"
            :rows="9"
            autoresize
            :maxrows="18"
            :placeholder="t('memories.create.contentPlaceholder')"
            :aria-label="t('memories.create.fieldContentMarkdown')"
            class="w-full font-mono"
          />
          <div v-else class="create-preview-box">
            <MemoryContent v-if="form.content.trim()" width="full" :content="form.content" />
            <p v-else class="text-xs text-muted">{{ t('memories.create.previewEmpty') }}</p>
          </div>
        </div>

        <div class="space-y-1.5">
          <div class="flex flex-wrap items-center gap-3">
            <span class="content-label">
              <UIcon :name="icons.pin" class="k-icon-13 k-icon-muted" aria-hidden="true" />
              <span>{{ t('memories.create.fieldBootMode') }}</span>
            </span>
            <SegmentedChoice
              v-model="form.bootMode"
              :items="BOOT_MODE_OPTIONS"
              :label="t('memories.create.bootModeAria')"
              compact
            />
          </div>
          <p class="text-xs text-muted">{{ bootModeDescriptions[form.bootMode] }}</p>
        </div>

        <NoteLine v-if="bootWarnings.length" tone="warning">
          {{ bootWarnings.map((w) => w.message).join(t('memories.editor.semicolonSep')) }}
          <template v-if="bootWarnings.some((w) => w.code === 'pinned_oversized')" #actions>
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.bookmark"
              @click="form.bootMode = 'index'"
            >
              {{ t('memories.create.switchToIndex') }}
            </UButton>
          </template>
        </NoteLine>

        <!-- 默认折叠的高级属性与场景，首屏直接展示核心编辑与创建按钮 -->
        <div class="k-disclosure">
          <button
            type="button"
            class="attrs-toggle"
            :aria-expanded="attrsOpen"
            @click="attrsOpen = !attrsOpen"
          >
            <span class="attrs-toggle-lead">
              <UIcon
                :name="attrsOpen ? icons.chevronDown : icons.chevronRight"
                class="k-icon-14 k-icon-muted"
                aria-hidden="true"
              />
              <UIcon :name="icons.sliders" class="k-icon-14 k-icon-muted" aria-hidden="true" />
              <span>{{ t('memories.create.attrsToggle') }}</span>
            </span>
            <span class="attrs-summary">{{ attrsSummary }}</span>
          </button>

          <div v-if="attrsOpen" class="k-disclosure-body attrs-body space-y-4">
            <UFormField :label="t('memories.create.fieldScope')">
              <SceneScopePicker v-model="scope" :facets="facets" />
            </UFormField>

            <div class="grid gap-3 sm:grid-cols-2">
              <UFormField
                :label="t('memories.create.fieldRecallCueOptional')"
                :help="t('memories.create.recallCueHelp')"
              >
                <UInput v-model="form.disclosure" :maxlength="DISCLOSURE_MAX" class="w-full" />
              </UFormField>
              <UFormField :label="t('memories.create.fieldValidToOptional')">
                <UInput
                  v-model="form.validTo"
                  type="datetime-local"
                  :min="minValidTo"
                  class="w-full"
                  @focus="minValidTo = earliestValidTo()"
                />
              </UFormField>
            </div>
          </div>
        </div>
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
.title-hint-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
}
.title-hint-text {
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-warning);
}
.content-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.content-head-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.field-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.content-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 13px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.create-preview-box {
  min-height: 13.5rem;
  max-height: 24rem;
  overflow-y: auto;
  padding: 12px 14px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-bright);
}
.attrs-toggle {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  width: 100%;
  padding: 8px 12px;
  text-align: left;
  font-size: 13px;
  color: var(--ui-text-highlighted);
  cursor: pointer;
}
.attrs-toggle:hover {
  background: var(--ui-bg-elevated);
}
.attrs-toggle-lead {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 500;
}
.attrs-summary {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.attrs-body {
  padding: 12px;
}
.create-footer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}
@media (pointer: coarse) {
  .attrs-toggle {
    min-height: 36px;
  }
}
</style>
