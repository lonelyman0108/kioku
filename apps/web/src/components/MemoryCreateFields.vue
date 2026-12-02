<script setup lang="ts">
import {
  BOOT_MODES,
  DISCLOSURE_MAX,
  ENTRY_SUMMARY_MAX,
  ENTRY_TITLE_NEW_MAX,
  type BootMode,
  type EntryFacetsSummary,
} from '@kioku/contracts'
import { computed, nextTick, ref } from 'vue'

import { collectCreateBootWarnings } from '../entryDraft'
import { t } from '../i18n'
import { icons } from '../icons'
import { bootModeDescriptions, bootModeIcons, bootModeLabels } from '../labels'
import { findSecretMatches, type SecretMatch } from '../secretHint'
import { earliestValidTo } from '../time'
import { analyzeTitleHint } from '../titleHint'
import MemoryContent from './MemoryContent.vue'
import SceneScopePicker, { type SceneScopeValue } from './SceneScopePicker.vue'
import SecretAlertBox from './SecretAlertBox.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import NoteLine from './ui/NoteLine.vue'

const props = withDefaults(
  defineProps<{
    facets?: EntryFacetsSummary | null
    disabled?: boolean
    showSummary?: boolean
    showValidTo?: boolean
    collapsibleAttrs?: boolean
    showPreviewTabs?: boolean
    showTitleHint?: boolean
    warnMissingSummary?: boolean
    contentRows?: number
    contentMaxRows?: number
    contentPlaceholder?: string
    secretActionLabel?: string
    flushNotes?: boolean
  }>(),
  {
    facets: null,
    disabled: false,
    showSummary: false,
    showValidTo: false,
    collapsibleAttrs: false,
    showPreviewTabs: false,
    showTitleHint: false,
    warnMissingSummary: false,
    contentRows: 6,
    contentMaxRows: 16,
    contentPlaceholder: undefined,
    secretActionLabel: undefined,
    flushNotes: false,
  },
)

const title = defineModel<string>('title', { required: true })
const topics = defineModel<string[]>('topics', { required: true })
const summary = defineModel<string>('summary', { default: '' })
const content = defineModel<string>('content', { required: true })
const disclosure = defineModel<string>('disclosure', { default: '' })
const validTo = defineModel<string>('validTo', { default: '' })
const bootMode = defineModel<BootMode>('bootMode', { required: true })
const scope = defineModel<SceneScopeValue>('scope', { required: true })
const attrsOpen = defineModel<boolean>('attrsOpen', { default: false })
const contentTab = defineModel<'edit' | 'preview'>('contentTab', { default: 'edit' })

const emit = defineEmits<{
  captureSecret: [match: SecretMatch]
}>()

const titleInputRef = ref<{ inputRef?: HTMLInputElement } | null>(null)
const contentInputRef = ref<{ textareaRef?: HTMLTextAreaElement } | null>(null)
const minValidTo = ref(earliestValidTo())

const CONTENT_TAB_OPTIONS = computed<{ value: 'edit' | 'preview'; label: string; icon: string }[]>(
  () => [
    { value: 'edit', label: t('memories.create.tabEdit'), icon: icons.edit },
    { value: 'preview', label: t('memories.create.tabPreview'), icon: icons.reveal },
  ],
)

const BOOT_MODE_OPTIONS = computed(() =>
  BOOT_MODES.map((value) => ({
    value,
    label: bootModeLabels[value],
    icon: bootModeIcons[value],
    disabled: props.disabled,
  })),
)

const secretMatches = computed(() => findSecretMatches(content.value))
const titleHint = computed(() =>
  props.showTitleHint ? analyzeTitleHint(title.value, content.value, 'create') : null,
)
const bootWarnings = computed(() =>
  collectCreateBootWarnings(
    {
      title: title.value,
      summary: summary.value,
      content: content.value,
      bootMode: bootMode.value,
      scope: scope.value,
    },
    { includeMissingSummary: props.warnMissingSummary },
  ),
)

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
  if (disclosure.value.trim()) parts.push(t('memories.create.recallCueSet'))
  if (validTo.value) parts.push(t('memories.create.validToSet'))
  return parts.join(' · ')
})

function applyCleanTitle() {
  const split = titleHint.value?.splittable
  if (!split) return
  title.value = split.cleanTitle
}

function insertSnippetAtCursor(snippet: string) {
  const el = contentInputRef.value?.textareaRef
  if (!el) {
    content.value = content.value ? `${content.value}\n${snippet}` : snippet
    return
  }
  const start = el.selectionStart ?? content.value.length
  const end = el.selectionEnd ?? start
  content.value = `${content.value.slice(0, start)}${snippet}${content.value.slice(end)}`
  void nextTick(() => {
    el.focus()
    const pos = start + snippet.length
    el.setSelectionRange(pos, pos)
  })
}

function focusTitle() {
  titleInputRef.value?.inputRef?.focus()
}

function refreshMinValidTo() {
  minValidTo.value = earliestValidTo()
}

defineExpose({ focusTitle, insertSnippetAtCursor, refreshMinValidTo })
</script>

<template>
  <div class="grid gap-3 sm:grid-cols-2">
    <UFormField :label="t('memories.create.fieldTitle')" name="title">
      <template #label>
        <span class="field-label">
          <UIcon :name="icons.heading" class="k-icon-13 k-icon-muted" aria-hidden="true" />
          <span>{{ t('memories.create.fieldTitle') }}</span>
        </span>
      </template>
      <UInput
        ref="titleInputRef"
        v-model="title"
        name="title"
        :maxlength="ENTRY_TITLE_NEW_MAX"
        :disabled="disabled"
        class="w-full"
      />
      <template v-if="showTitleHint" #help>
        <div v-if="titleHint?.message" class="title-hint-row">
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

    <UFormField :label="t('memories.create.fieldTopics')" name="topics">
      <template #label>
        <span class="field-label">
          <UIcon :name="icons.topic" class="k-icon-13 k-icon-muted" aria-hidden="true" />
          <span>{{ t('memories.create.fieldTopics') }}</span>
        </span>
      </template>
      <UInputTags
        v-model="topics"
        add-on-blur
        :placeholder="t('memories.create.topicsPlaceholder')"
        :disabled="disabled"
        class="w-full"
      />
    </UFormField>
  </div>

  <UFormField
    v-if="showSummary"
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
      v-model="summary"
      :rows="1"
      autoresize
      :maxrows="3"
      :maxlength="ENTRY_SUMMARY_MAX"
      :disabled="disabled"
      :ui="{ base: 'py-[5px] text-sm/5 resize-none' }"
      :placeholder="t('memories.create.summaryPlaceholder')"
      class="w-full"
    />
  </UFormField>

  <UFormField
    v-if="!collapsibleAttrs"
    :label="t('memories.create.fieldRecallCueOptional')"
    name="disclosure"
  >
    <UInput
      v-model="disclosure"
      name="disclosure"
      :maxlength="DISCLOSURE_MAX"
      :disabled="disabled"
      class="w-full"
    />
  </UFormField>

  <SecretAlertBox
    :matches="secretMatches"
    :action-label="secretActionLabel"
    :disabled="disabled"
    @capture="emit('captureSecret', $event)"
  />

  <div class="space-y-1.5">
    <div class="content-head">
      <span class="content-label">
        <UIcon :name="icons.file" class="k-icon-13 k-icon-muted" aria-hidden="true" />
        <span>{{ t('memories.create.fieldContentMarkdown') }}</span>
      </span>
      <div v-if="showPreviewTabs || $slots['content-actions']" class="content-head-actions">
        <slot name="content-actions" />
        <SegmentedChoice
          v-if="showPreviewTabs"
          v-model="contentTab"
          :items="CONTENT_TAB_OPTIONS"
          :label="t('memories.create.contentTabAria')"
          compact
        />
      </div>
    </div>
    <UTextarea
      v-if="!showPreviewTabs || contentTab === 'edit'"
      ref="contentInputRef"
      v-model="content"
      name="content"
      :rows="contentRows"
      autoresize
      :maxrows="contentMaxRows"
      :disabled="disabled"
      :placeholder="contentPlaceholder"
      :aria-label="t('memories.create.fieldContentMarkdown')"
      class="w-full font-mono"
    />
    <div v-else class="create-preview-box">
      <MemoryContent v-if="content.trim()" width="full" :content="content" />
      <p v-else class="text-xs text-muted">{{ t('memories.create.previewEmpty') }}</p>
    </div>
  </div>

  <UFormField v-if="!collapsibleAttrs" :label="t('memories.create.fieldScope')">
    <SceneScopePicker v-model="scope" :facets="facets" :disabled="disabled" />
  </UFormField>

  <div class="space-y-1.5">
    <div class="flex flex-wrap items-center gap-3">
      <span class="content-label">
        <UIcon :name="icons.pin" class="k-icon-13 k-icon-muted" aria-hidden="true" />
        <span>{{ t('memories.create.fieldBootMode') }}</span>
      </span>
      <SegmentedChoice
        v-model="bootMode"
        :items="BOOT_MODE_OPTIONS"
        :label="t('memories.create.bootModeAria')"
        compact
      />
    </div>
    <p class="text-xs text-muted">{{ bootModeDescriptions[bootMode] }}</p>
  </div>

  <NoteLine v-if="bootWarnings.length" tone="warning" :flush="flushNotes">
    {{ bootWarnings.map((w) => w.message).join(t('memories.editor.semicolonSep')) }}
    <template v-if="bootWarnings.some((w) => w.code === 'pinned_oversized')" #actions>
      <UButton
        size="xs"
        color="neutral"
        variant="outline"
        :icon="icons.bookmark"
        :disabled="disabled"
        @click="bootMode = 'index'"
      >
        {{ t('memories.create.switchToIndex') }}
      </UButton>
    </template>
  </NoteLine>

  <div v-if="collapsibleAttrs" class="k-disclosure">
    <button
      type="button"
      class="attrs-toggle k-touch-36"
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
        <SceneScopePicker v-model="scope" :facets="facets" :disabled="disabled" />
      </UFormField>

      <div class="grid gap-3 sm:grid-cols-2">
        <UFormField
          :label="t('memories.create.fieldRecallCueOptional')"
          :help="t('memories.create.recallCueHelp')"
        >
          <UInput
            v-model="disclosure"
            :maxlength="DISCLOSURE_MAX"
            :disabled="disabled"
            class="w-full"
          />
        </UFormField>
        <UFormField v-if="showValidTo" :label="t('memories.create.fieldValidToOptional')">
          <UInput
            v-model="validTo"
            type="datetime-local"
            :min="minValidTo"
            :disabled="disabled"
            class="w-full"
            @focus="refreshMinValidTo"
          />
        </UFormField>
      </div>
    </div>
  </div>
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
</style>
