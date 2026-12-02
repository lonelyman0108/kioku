<script setup lang="ts">
import {
  CHANGE_SUMMARY_MAX,
  DISCLOSURE_MAX,
  ENTRY_SUMMARY_MAX,
  ENTRY_TITLE_MAX,
  type BootMode,
} from '@kioku/contracts'
import { ref } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'
import type { SecretMatch } from '../secretHint'
import SceneScopePicker, { type SceneScopeValue } from './SceneScopePicker.vue'
import SecretAlertBox from './SecretAlertBox.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import DiffViewer from './ui/DiffViewer.vue'
import NoteLine from './ui/NoteLine.vue'
import WikiText from './ui/WikiText.vue'

defineProps<{
  revisedReason: string | null
  reviseDiffBefore: string
  reviseDiffMaxHeight: string
  reviseDiffLabel: string
  editDriftNotice: string | null
  baseEntryContent: string | null
  showLatestBaseActions: boolean
  canShowEditLatestDiff: boolean
  latestDiffLabel: string
  hasLostRefs: boolean
  severeShrink: boolean
  integrityMessage: string
  editSecretMatches: readonly SecretMatch[]
  bootModeChoices: readonly { value: BootMode; label: string; icon: string }[]
  hasArchivedNotes: boolean
  editValidationProblem: string | null
  knownTitles: ReadonlyMap<string, { title: string }> | null
  actionsDisabled: boolean
}>()

const title = defineModel<string>('title', { required: true })
const topics = defineModel<string[]>('topics', { required: true })
const summary = defineModel<string>('summary', { required: true })
const content = defineModel<string>('content', { required: true })
const disclosure = defineModel<string>('disclosure', { required: true })
const changeSummary = defineModel<string>('changeSummary', { required: true })
const bootMode = defineModel<BootMode>('bootMode', { required: true })
const applyArchivedNotes = defineModel<boolean>('applyArchivedNotes', { required: true })
const scope = defineModel<SceneScopeValue>('scope', { required: true })
const showRevisedDiff = defineModel<boolean>('showRevisedDiff', { required: true })
const showEditLatestDiff = defineModel<boolean>('showEditLatestDiff', { required: true })

const emit = defineEmits<{
  captureSecret: [match: SecretMatch]
  loadLatestBase: []
}>()

const revisePreviewRef = ref<HTMLElement | null>(null)
defineExpose({
  revisePreviewEl: () => revisePreviewRef.value,
})
</script>

<template>
  <!-- 编辑后应用表单（不用 form 标签防误回车提交） -->
  <div class="edit-box">
    <div v-if="revisedReason" ref="revisePreviewRef" class="revise-preview-panel">
      <div class="revise-preview-head">
        <span class="revise-preview-lead">
          <UIcon :name="icons.sparkles" class="k-icon-13 k-icon-muted" aria-hidden="true" />
          <span>{{ t('organize.card.revisedDraftHeading') }}</span>
        </span>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="showRevisedDiff ? icons.chevronUp : icons.compare"
          @click="showRevisedDiff = !showRevisedDiff"
        >
          {{ reviseDiffLabel }}
        </UButton>
      </div>
      <p class="revise-preview-reason">
        <WikiText :text="revisedReason" :titles="knownTitles" :mark-missing="false" compact />
      </p>
      <NoteLine v-if="hasLostRefs || severeShrink" tone="warning" flush>
        {{ integrityMessage }}
      </NoteLine>
      <DiffViewer
        v-if="showRevisedDiff"
        :before="reviseDiffBefore"
        :after="content"
        :context="3"
        :expand-step="10"
        :max-height="reviseDiffMaxHeight"
        :empty-text="t('organize.card.reviseDiffEmpty')"
      />
    </div>

    <NoteLine v-if="editDriftNotice" tone="warning" flush :icon="icons.warning">
      {{ editDriftNotice }}
      <template v-if="showLatestBaseActions" #actions>
        <UButton
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.refresh"
          :disabled="actionsDisabled"
          @click="emit('loadLatestBase')"
        >
          {{ t('organize.card.loadLatestBody') }}
        </UButton>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="showEditLatestDiff ? icons.chevronUp : icons.compare"
          @click="showEditLatestDiff = !showEditLatestDiff"
        >
          {{ latestDiffLabel }}
        </UButton>
      </template>
    </NoteLine>

    <DiffViewer
      v-if="showEditLatestDiff && canShowEditLatestDiff && baseEntryContent !== null"
      :before="baseEntryContent"
      :after="content"
      :context="3"
      :expand-step="10"
      max-height="16rem"
      :empty-text="t('organize.card.latestDiffEmpty')"
    />

    <div class="grid gap-3 sm:grid-cols-2">
      <UFormField :label="t('organize.card.fieldTitle')">
        <template #label>
          <span class="field-label">
            <UIcon :name="icons.heading" class="k-icon-13 k-icon-muted" aria-hidden="true" />
            <span>{{ t('organize.card.fieldTitle') }}</span>
          </span>
        </template>
        <UInput v-model="title" :maxlength="ENTRY_TITLE_MAX" class="w-full" />
      </UFormField>
      <UFormField :label="t('organize.card.fieldTopics')">
        <template #label>
          <span class="field-label">
            <UIcon :name="icons.topic" class="k-icon-13 k-icon-muted" aria-hidden="true" />
            <span>{{ t('organize.card.fieldTopics') }}</span>
          </span>
        </template>
        <UInputTags
          v-model="topics"
          add-on-blur
          :placeholder="t('organize.card.topicsPlaceholder')"
          class="w-full"
        />
      </UFormField>
    </div>

    <UFormField :label="t('organize.card.fieldSummaryOptional')">
      <template #label>
        <span class="field-label">
          <UIcon :name="icons.summary" class="k-icon-13 k-icon-muted" aria-hidden="true" />
          <span>{{ t('organize.card.fieldSummaryOptional') }}</span>
        </span>
      </template>
      <UTextarea
        v-model="summary"
        :rows="2"
        autoresize
        :maxrows="4"
        :maxlength="ENTRY_SUMMARY_MAX"
        class="w-full"
      />
    </UFormField>

    <SecretAlertBox :matches="editSecretMatches" @capture="emit('captureSecret', $event)" />

    <UFormField :label="t('organize.card.fieldContent')">
      <template #label>
        <span class="field-label">
          <UIcon :name="icons.file" class="k-icon-13 k-icon-muted" aria-hidden="true" />
          <span>{{ t('organize.card.fieldContent') }}</span>
        </span>
      </template>
      <UTextarea v-model="content" :rows="8" autoresize class="w-full font-mono" />
    </UFormField>

    <div class="grid gap-3 sm:grid-cols-2">
      <UFormField :label="t('organize.card.fieldDisclosureOptional')">
        <UInput v-model="disclosure" :maxlength="DISCLOSURE_MAX" class="w-full" />
      </UFormField>
      <UFormField :label="t('organize.card.fieldChangeSummaryOptional')">
        <UInput v-model="changeSummary" :maxlength="CHANGE_SUMMARY_MAX" class="w-full" />
      </UFormField>
    </div>

    <UFormField :label="t('organize.card.fieldScope')">
      <SceneScopePicker v-model="scope" />
    </UFormField>

    <div class="flex flex-wrap items-center gap-6">
      <UFormField :label="t('organize.card.fieldBootMode')">
        <template #label>
          <span class="field-label">
            <UIcon :name="icons.pin" class="k-icon-13 k-icon-muted" aria-hidden="true" />
            <span>{{ t('organize.card.fieldBootMode') }}</span>
          </span>
        </template>
        <SegmentedChoice
          v-model="bootMode"
          :items="bootModeChoices"
          :label="t('organize.card.fieldBootMode')"
          compact
        />
      </UFormField>
      <USwitch
        v-if="hasArchivedNotes"
        v-model="applyArchivedNotes"
        :label="t('organize.card.archiveNotesSwitch')"
      />
    </div>

    <p v-if="editValidationProblem" class="text-xs text-error" role="alert">
      {{ editValidationProblem }}
    </p>
  </div>
</template>

<style scoped>
.edit-box {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.revise-preview-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--ui-border-accented);
  border-left: 3px solid var(--ui-rule);
  background: var(--ui-bg);
}
.revise-preview-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.revise-preview-lead {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.revise-preview-reason {
  font-size: 13px;
  line-height: 1.55;
  color: var(--ui-text);
  overflow-wrap: anywhere;
}
.field-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
</style>
