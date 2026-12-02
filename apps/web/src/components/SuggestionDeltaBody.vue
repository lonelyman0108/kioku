<script setup lang="ts">
import {
  effectiveBootMode,
  REVISE_INSTRUCTION_MAX,
  type BootMode,
  type DreamEntrySnapshot,
  type DreamSuggestionView,
} from '@kioku/contracts'
import { computed, ref } from 'vue'

import { intlLocale, t } from '../i18n'
import { icons } from '../icons'
import { bootModeDescriptions, bootModeIcons, bootModeLabels } from '../labels'
import type { SecretMatch } from '../secretHint'
import { formatShort } from '../time'
import DreamSuggestionLinksList from './DreamSuggestionLinksList.vue'
import type { SceneScopeValue } from './SceneScopePicker.vue'
import SuggestionEditForm from './SuggestionEditForm.vue'
import SuggestionMetaPreview from './SuggestionMetaPreview.vue'
import type { WidenedScopeFlags } from './SuggestionScopeMatrix.vue'
import DiffViewer, { type DiffLayoutMode } from './ui/DiffViewer.vue'
import WikiText from './ui/WikiText.vue'

const props = defineProps<{
  mode: 'inspector' | 'card'
  suggestion: DreamSuggestionView
  baseEntry: DreamEntrySnapshot | null
  mergedSourceEntries: readonly DreamEntrySnapshot[]
  editing: boolean
  busy: boolean
  disabled: boolean
  reviseBusy: boolean
  knownTitles: ReadonlyMap<string, { title: string }> | null
  // 编辑态相关
  revisedReason: string | null
  reviseDiffBefore: string
  reviseDiffLabel: string
  editDriftNotice: string | null
  latestDiffLabel: string
  hasLostRefs: boolean
  severeShrink: boolean
  integrityMessage: string
  editSecretMatches: readonly SecretMatch[]
  bootModeChoices: readonly { value: BootMode; label: string; icon: string }[]
  hasArchivedNotes: boolean
  editValidationProblem: string | null
  // 预览态相关
  currentBootMode: BootMode
  bootCurrentDetail: string
  indexPreviewChars: string
  indexPreviewSummary: string
  selectedLinkShortIds: readonly string[]
  showPartialChecks: boolean
  hasTitleChange: boolean
  hasSummaryChange: boolean
  hasTopicsChange: boolean
  hasBootModeChange: boolean
  isClearingSummary: boolean
  isProposedDisclosureNew: boolean
  hasContentChange: boolean
  partBodyLabel: string
  compactDiffFirst: boolean
  hasMetaPreview: boolean
  metaPreviewItems: readonly string[]
  hasHighRiskMetaChange: boolean
  showScopeReview: boolean
  topicsOld: string
  topicsNew: string
  effectiveScope: SceneScopeValue
  widenedScopeFlags: WidenedScopeFlags
  distillBootMode: BootMode | null
  effectiveTopics: readonly string[]
  effectiveDisclosure: string | null
  disclosureLabel: string
  sourceDeviceKeys: readonly string[]
  showSourceDevices: boolean
  sourceEpisodeProjects: readonly string[]
  effectiveProposedContent: string | null
  hasDiffChanges: boolean
  archivedHeading: string
  showReviseBar: boolean
  reviseError: string | null
}>()

const draftTitle = defineModel<string>('draftTitle', { required: true })
const draftTopics = defineModel<string[]>('draftTopics', { required: true })
const draftSummary = defineModel<string>('draftSummary', { required: true })
const draftContent = defineModel<string>('draftContent', { required: true })
const draftDisclosure = defineModel<string>('draftDisclosure', { required: true })
const draftChangeSummary = defineModel<string>('draftChangeSummary', { required: true })
const draftBootMode = defineModel<BootMode>('draftBootMode', { required: true })
const draftApplyArchivedNotes = defineModel<boolean>('draftApplyArchivedNotes', { required: true })
const draftScope = defineModel<SceneScopeValue>('draftScope', { required: true })
const showRevisedDiff = defineModel<boolean>('showRevisedDiff', { required: true })
const showEditLatestDiff = defineModel<boolean>('showEditLatestDiff', { required: true })
const partTitle = defineModel<boolean>('partTitle', { required: true })
const partSummary = defineModel<boolean>('partSummary', { required: true })
const partTopics = defineModel<boolean>('partTopics', { required: true })
const partDisclosure = defineModel<boolean>('partDisclosure', { required: true })
const partContent = defineModel<boolean>('partContent', { required: true })
const metaPreviewOpen = defineModel<boolean>('metaPreviewOpen', { required: true })
const diffLayout = defineModel<DiffLayoutMode>('diffLayout', { required: true })
const reviseInstruction = defineModel<string>('reviseInstruction', { required: true })

const emit = defineEmits<{
  captureSecret: [match: SecretMatch]
  loadLatestBase: []
  toggleProposedLink: [shortId: string]
  reviseKeydown: [event: KeyboardEvent]
  submitRevise: []
  cancelRevise: []
}>()

const editFormRef = ref<InstanceType<typeof SuggestionEditForm> | null>(null)
const inspectorDiffRef = ref<InstanceType<typeof DiffViewer> | null>(null)

const isInspector = computed(() => props.mode === 'inspector')
const isTidy = computed(() => props.suggestion.kind === 'tidy')
const isLinkEntries = computed(() => props.suggestion.kind === 'link_entries')
const isAdjustBootMode = computed(() => props.suggestion.kind === 'adjust_boot_mode')
const isMergeDuplicates = computed(() => props.suggestion.kind === 'merge_duplicates')
const isMarkStale = computed(() => props.suggestion.kind === 'mark_stale')
const isDistillEpisode = computed(() => props.suggestion.kind === 'distill_episode')

const showMainDiff = computed(
  () =>
    !(isTidy.value && props.hasContentChange && !partContent.value) &&
    props.effectiveProposedContent !== null &&
    props.hasDiffChanges,
)

const showMetaTitle = computed(() =>
  Boolean(props.hasTitleChange && props.baseEntry && (!isTidy.value || partTitle.value)),
)
const showMetaTopics = computed(() =>
  Boolean(props.hasTopicsChange && props.baseEntry && (!isTidy.value || partTopics.value)),
)
const showMetaSummaryClear = computed(() =>
  Boolean(props.isClearingSummary && props.baseEntry && (!isTidy.value || partSummary.value)),
)
const showMetaSummaryPreview = computed(() =>
  Boolean(
    !props.isClearingSummary &&
    props.suggestion.proposedSummary?.trim() &&
    (!isTidy.value || partSummary.value),
  ),
)
const showMetaBootMode = computed(() =>
  Boolean(
    !isAdjustBootMode.value &&
    props.hasBootModeChange &&
    props.baseEntry &&
    props.suggestion.proposedBootMode,
  ),
)
const showMetaBlock = computed(
  () =>
    showMetaTitle.value ||
    showMetaTopics.value ||
    showMetaSummaryClear.value ||
    showMetaSummaryPreview.value ||
    showMetaBootMode.value ||
    props.showScopeReview,
)

const titleWithId = (title: string, shortId: string) =>
  t('organize.card.titleWithId', { title, shortId })
const charCountText = (len: number) =>
  t('organize.card.charCount', { count: len.toLocaleString(intlLocale.value) })

const partCheckUi = {
  root: 'items-center',
  wrapper: 'w-auto',
  label:
    'text-[13px]/5 cursor-pointer pointer-coarse:min-h-9 pointer-coarse:inline-flex pointer-coarse:items-center',
}

defineExpose({
  canSplit: computed(() => Boolean(inspectorDiffRef.value?.canSplit)),
  revisePreviewEl: () => editFormRef.value?.revisePreviewEl() ?? null,
})
</script>

<template>
  <SuggestionEditForm
    v-if="editing"
    ref="editFormRef"
    v-model:title="draftTitle"
    v-model:topics="draftTopics"
    v-model:summary="draftSummary"
    v-model:content="draftContent"
    v-model:disclosure="draftDisclosure"
    v-model:change-summary="draftChangeSummary"
    v-model:boot-mode="draftBootMode"
    v-model:apply-archived-notes="draftApplyArchivedNotes"
    v-model:scope="draftScope"
    v-model:show-revised-diff="showRevisedDiff"
    v-model:show-edit-latest-diff="showEditLatestDiff"
    :revised-reason="revisedReason"
    :revise-diff-before="reviseDiffBefore"
    :revise-diff-max-height="isInspector ? '18rem' : '16rem'"
    :revise-diff-label="reviseDiffLabel"
    :edit-drift-notice="editDriftNotice"
    :base-entry-content="baseEntry?.content ?? null"
    :show-latest-base-actions="Boolean(baseEntry && !isDistillEpisode && !isAdjustBootMode)"
    :can-show-edit-latest-diff="Boolean(baseEntry && !isDistillEpisode)"
    :latest-diff-label="latestDiffLabel"
    :has-lost-refs="hasLostRefs"
    :severe-shrink="severeShrink"
    :integrity-message="integrityMessage"
    :edit-secret-matches="editSecretMatches"
    :boot-mode-choices="bootModeChoices"
    :has-archived-notes="hasArchivedNotes"
    :edit-validation-problem="editValidationProblem"
    :known-titles="knownTitles"
    :actions-disabled="busy || disabled || reviseBusy"
    @capture-secret="emit('captureSecret', $event)"
    @load-latest-base="emit('loadLatestBase')"
  />

  <!-- 调整启动加载（审校台富对比视图） -->
  <template v-else-if="isInspector && isAdjustBootMode && baseEntry && suggestion.proposedBootMode">
    <div class="boot-transition">
      <div class="k-card boot-state-col">
        <span class="boot-state-kicker">{{ t('organize.card.beforeChange') }}</span>
        <span class="boot-state-name">
          <UIcon
            :name="bootModeIcons[currentBootMode]"
            class="k-icon-16 k-icon-muted boot-state-icon"
            aria-hidden="true"
          />
          <span>{{ bootModeLabels[currentBootMode] }}</span>
        </span>
        <span class="boot-state-detail tabular-nums">{{ bootCurrentDetail }}</span>
      </div>
      <div class="boot-arrow-mid" aria-hidden="true">
        <UIcon :name="icons.inherits" class="k-icon-16" aria-hidden="true" />
      </div>
      <div class="k-card boot-state-col is-target">
        <span class="boot-state-kicker">{{ t('organize.card.afterChange') }}</span>
        <span class="boot-state-name">
          <UIcon
            :name="bootModeIcons[suggestion.proposedBootMode]"
            class="k-icon-16 k-icon-muted boot-state-icon"
            aria-hidden="true"
          />
          <span>{{ bootModeLabels[suggestion.proposedBootMode] }}</span>
        </span>
        <span class="boot-state-detail">
          {{ bootModeDescriptions[suggestion.proposedBootMode] }}
        </span>
      </div>
    </div>

    <div v-if="hasSummaryChange || suggestion.proposedSummary?.trim()" class="summary-change">
      <span class="sub-eyebrow">
        <UIcon :name="icons.summary" class="k-icon-13" aria-hidden="true" />
        <span>{{ t('organize.card.attachedSummaryChange') }}</span>
      </span>
      <div class="summary-diff-grid">
        <div class="summary-row">
          <span class="summary-tag">{{ t('organize.card.originalSummary') }}</span>
          <span class="summary-old">
            <WikiText
              v-if="baseEntry.summary?.trim()"
              :text="baseEntry.summary.trim()"
              :titles="knownTitles"
              :mark-missing="false"
              compact
            />
            <template v-else>{{ t('organize.card.unset') }}</template>
          </span>
        </div>
        <div class="summary-row">
          <span class="summary-tag">{{ t('organize.card.proposedSummaryShort') }}</span>
          <span class="summary-new">
            <WikiText
              v-if="!isClearingSummary"
              :text="suggestion.proposedSummary ?? ''"
              :titles="knownTitles"
              :mark-missing="false"
              compact
            />
            <template v-else>{{ t('organize.card.cleared') }}</template>
          </span>
        </div>
      </div>
    </div>

    <div v-if="suggestion.proposedBootMode === 'index'" class="summary-change">
      <span class="sub-eyebrow">
        <UIcon :name="icons.bookmark" class="k-icon-13" aria-hidden="true" />
        <span>{{ t('organize.card.indexPreviewHeading') }}</span>
      </span>
      <div
        class="k-card index-preview-line tabular-nums"
        :title="titleWithId(baseEntry.title, baseEntry.shortId)"
      >
        <strong class="index-preview-title">{{ baseEntry.title }}</strong>
        <span>{{ indexPreviewChars }}</span>
        <template v-if="indexPreviewSummary"
          >{{ t('organize.card.colon')
          }}<WikiText
            :text="indexPreviewSummary"
            :titles="knownTitles"
            :mark-missing="false"
            compact
        /></template>
      </div>
    </div>
  </template>

  <!-- 补全双链 -->
  <template v-else-if="isLinkEntries && suggestion.proposedLinks?.length">
    <DreamSuggestionLinksList
      :links="suggestion.proposedLinks"
      :selected-short-ids="selectedLinkShortIds"
      :known-titles="knownTitles"
      :busy="busy"
      :show-write-preview="isInspector"
      :show-header="!isInspector"
      @toggle="emit('toggleProposedLink', $event)"
    />
  </template>

  <!-- 标记过时记忆 -->
  <template v-else-if="isMarkStale">
    <div v-if="baseEntry" class="structure-strip tabular-nums">
      <span class="strip-role">
        <UIcon :name="icons.remove" class="k-icon-13 text-error" aria-hidden="true" />
        <span>{{ t('organize.card.pendingTrashRole') }}</span>
      </span>
      <span class="k-compare-new" :title="titleWithId(baseEntry.title, baseEntry.shortId)">
        {{ baseEntry.title }}
      </span>
      <span class="text-xs text-muted">{{ charCountText(baseEntry.content.length) }}</span>
      <span v-if="baseEntry.isPinned" class="k-tag is-neutral">
        <UIcon
          :name="bootModeIcons[effectiveBootMode(baseEntry)]"
          class="k-icon-11"
          aria-hidden="true"
        />
        <span>{{ bootModeLabels[effectiveBootMode(baseEntry)] }}</span>
      </span>
    </div>
    <div v-if="!isInspector" class="k-guard impact-bar is-err">
      <UIcon :name="icons.warning" class="k-icon-14 impact-icon" aria-hidden="true" />
      <span>{{ t('organize.card.impactMarkStale') }}</span>
    </div>
    <pre v-if="baseEntry?.content" class="k-code-box preview-box">{{ baseEntry.content }}</pre>
  </template>

  <!-- 提炼会话摘要 -->
  <template v-else-if="isDistillEpisode">
    <div v-if="isInspector && suggestion.proposedTitle" class="structure-strip">
      <span class="strip-role">{{ t('organize.card.newMemoryTitle') }}</span>
      <span class="k-compare-new">{{ suggestion.proposedTitle }}</span>
    </div>
    <SuggestionMetaPreview
      v-if="suggestion.proposedSummary?.trim() || showScopeReview"
      :has-high-risk-meta-change="hasHighRiskMetaChange"
      :show-scope-review="showScopeReview"
      :title-compare-label="t('organize.card.titleCompare')"
      :show-title-compare="false"
      :show-topics-compare="false"
      :topics-old="topicsOld"
      :topics-new="topicsNew"
      :show-summary-clear="false"
      :show-summary-preview="Boolean(suggestion.proposedSummary?.trim())"
      :proposed-summary="suggestion.proposedSummary"
      :show-boot-mode-compare="false"
      :current-boot-mode="currentBootMode"
      :effective-scope="effectiveScope"
      :widened-scope-flags="widenedScopeFlags"
      :distill-boot-mode="distillBootMode"
      :topics="effectiveTopics"
      :disclosure="effectiveDisclosure"
      :disclosure-label="disclosureLabel"
      :source-device-keys="sourceDeviceKeys"
      :show-source-devices="showSourceDevices"
      :provenance-projects="sourceEpisodeProjects"
      :known-titles="knownTitles"
    />
    <pre v-if="suggestion.proposedContent" class="k-code-box preview-box">{{
      suggestion.proposedContent
    }}</pre>
  </template>

  <!-- 合并重复 / 规范精简 / 更新记忆 / 独立卡片态启动加载调整 -->
  <template v-else>
    <div
      v-if="isMergeDuplicates && baseEntry && mergedSourceEntries.length"
      class="structure-strip"
    >
      <span class="strip-role">{{ t('organize.card.keepTarget') }}</span>
      <span class="k-compare-new" :title="titleWithId(baseEntry.title, baseEntry.shortId)">
        {{ baseEntry.title }}
      </span>
      <UIcon :name="icons.back" class="k-icon-13 compare-arrow" aria-hidden="true" />
      <span class="strip-role">{{ t('organize.card.mergeSource') }}</span>
      <template v-for="(src, idx) in mergedSourceEntries" :key="src.id">
        <span v-if="idx > 0" class="text-muted">{{ t('organize.card.listSep') }}</span>
        <span class="k-compare-old" :title="titleWithId(src.title, src.shortId)">
          {{ src.title }}
        </span>
      </template>
    </div>

    <div
      v-if="!isInspector && isAdjustBootMode && baseEntry && suggestion.proposedBootMode"
      class="k-compare-strip title-compare"
    >
      <span class="compare-label">{{ t('organize.card.bootModeAdjust') }}</span>
      <span class="k-compare-old compare-mode">
        <UIcon :name="bootModeIcons[currentBootMode]" class="k-icon-13" aria-hidden="true" />
        <span>{{ bootModeLabels[currentBootMode] }}</span>
      </span>
      <UIcon :name="icons.inherits" class="k-icon-13 compare-arrow" aria-hidden="true" />
      <span class="k-compare-new compare-mode">
        <UIcon
          :name="bootModeIcons[suggestion.proposedBootMode]"
          class="k-icon-13"
          aria-hidden="true"
        />
        <span>{{ bootModeLabels[suggestion.proposedBootMode] }}</span>
      </span>
    </div>

    <div
      v-if="showPartialChecks"
      class="partial-row"
      role="group"
      :aria-label="t('organize.card.partialGroupAria')"
    >
      <span class="partial-label">
        <UIcon :name="icons.listChecks" class="k-icon-13" aria-hidden="true" />
        <span>{{ t('organize.card.partialLabel') }}</span>
      </span>
      <UCheckbox
        v-if="hasTitleChange"
        v-model="partTitle"
        size="sm"
        :label="t('organize.card.partTitle')"
        :disabled="busy"
        class="part-check k-touch-36"
        :ui="partCheckUi"
      />
      <UCheckbox
        v-if="hasSummaryChange"
        v-model="partSummary"
        size="sm"
        :label="t('organize.card.partSummary')"
        :disabled="busy"
        class="part-check k-touch-36"
        :ui="partCheckUi"
      />
      <UCheckbox
        v-if="hasTopicsChange"
        v-model="partTopics"
        size="sm"
        :label="t('organize.card.partTopics')"
        :disabled="busy"
        class="part-check k-touch-36"
        :ui="partCheckUi"
      />
      <UCheckbox
        v-if="isProposedDisclosureNew"
        v-model="partDisclosure"
        size="sm"
        :label="t('organize.card.partDisclosure')"
        :disabled="busy"
        class="part-check k-touch-36"
        :ui="partCheckUi"
      />
      <UCheckbox
        v-if="hasContentChange || hasArchivedNotes"
        v-model="partContent"
        size="sm"
        :label="partBodyLabel"
        :disabled="busy"
        class="part-check k-touch-36"
        :ui="partCheckUi"
      />
    </div>

    <p v-if="isInspector && isTidy && hasContentChange && !partContent" class="skip-content-note">
      {{ t('organize.card.skippedContentNote') }}
    </p>
    <DiffViewer
      v-else-if="isInspector && compactDiffFirst && showMainDiff"
      ref="inspectorDiffRef"
      v-model:layout="diffLayout"
      :before="baseEntry?.content ?? ''"
      :after="effectiveProposedContent!"
      :context="3"
      :expand-step="10"
      max-height="24rem"
    />

    <SuggestionMetaPreview
      v-if="showMetaBlock"
      v-model:open="metaPreviewOpen"
      :collapsible="isInspector && compactDiffFirst && hasMetaPreview"
      :meta-preview-items="metaPreviewItems"
      :has-high-risk-meta-change="hasHighRiskMetaChange"
      :show-scope-review="showScopeReview"
      :title-compare-label="
        isMergeDuplicates ? t('organize.card.mergedTitleCompare') : t('organize.card.titleCompare')
      "
      :show-title-compare="showMetaTitle"
      :old-title="baseEntry?.title ?? null"
      :proposed-title="suggestion.proposedTitle"
      :show-topics-compare="showMetaTopics"
      :topics-old="topicsOld"
      :topics-new="topicsNew"
      :show-summary-clear="showMetaSummaryClear"
      :old-summary="baseEntry?.summary ?? null"
      :show-summary-preview="showMetaSummaryPreview"
      :proposed-summary="suggestion.proposedSummary"
      :show-boot-mode-compare="showMetaBootMode"
      :current-boot-mode="currentBootMode"
      :proposed-boot-mode="suggestion.proposedBootMode"
      :effective-scope="effectiveScope"
      :widened-scope-flags="widenedScopeFlags"
      :disclosure="!isTidy || partDisclosure ? effectiveDisclosure : null"
      :disclosure-label="disclosureLabel"
      :source-device-keys="sourceDeviceKeys"
      :show-source-devices="showSourceDevices"
      :known-titles="knownTitles"
    />

    <p v-if="!isInspector && isTidy && hasContentChange && !partContent" class="skip-content-note">
      {{ t('organize.card.skippedContentNote') }}
    </p>
    <DiffViewer
      v-else-if="isInspector && !compactDiffFirst && showMainDiff"
      ref="inspectorDiffRef"
      v-model:layout="diffLayout"
      :before="baseEntry?.content ?? ''"
      :after="effectiveProposedContent!"
      :context="3"
      :expand-step="10"
      max-height="24rem"
    />
    <DiffViewer
      v-else-if="!isInspector && showMainDiff"
      :before="baseEntry?.content ?? ''"
      :after="effectiveProposedContent!"
      :context="3"
      :expand-step="10"
      max-height="22rem"
    />
  </template>

  <!-- 归档说明折叠预览 -->
  <details
    v-if="hasArchivedNotes && (editing ? draftApplyArchivedNotes : !isTidy || partContent)"
    class="k-disclosure archived-notes"
  >
    <summary>
      <span class="archived-summary-lead">
        <UIcon
          :name="icons.chevronRight"
          class="k-icon-13 k-icon-muted archived-chevron"
          aria-hidden="true"
        />
        <UIcon :name="icons.history" class="k-icon-13 k-icon-muted" aria-hidden="true" />
        <span>{{ archivedHeading }}</span>
      </span>
    </summary>
    <ul class="k-disclosure-body archived-list">
      <li v-for="(item, idx) in suggestion.archivedNotes" :key="idx">
        <span v-if="item.occurredAt" class="archived-date font-mono">
          {{ formatShort(item.occurredAt) }}
        </span>
        <WikiText :text="item.note" :titles="knownTitles" :mark-missing="false" compact />
      </li>
    </ul>
  </details>

  <!-- 单轮无状态按说明修订指令栏 -->
  <div v-if="showReviseBar" class="revise-bar">
    <div class="revise-bar-row">
      <UInput
        v-model="reviseInstruction"
        size="sm"
        :maxlength="REVISE_INSTRUCTION_MAX"
        :disabled="busy || disabled || reviseBusy"
        :placeholder="t('organize.card.revisePlaceholder')"
        :aria-label="t('organize.card.reviseAria')"
        class="revise-input"
        @keydown="emit('reviseKeydown', $event)"
      />
      <UButton
        size="sm"
        color="neutral"
        variant="outline"
        :icon="icons.sparkles"
        :loading="reviseBusy"
        :disabled="busy || disabled || reviseBusy || !reviseInstruction.trim()"
        @click="emit('submitRevise')"
      >
        {{ t('organize.card.reviseAction') }}
      </UButton>
      <UButton
        v-if="reviseBusy"
        size="sm"
        color="neutral"
        variant="ghost"
        :icon="icons.cancel"
        @click="emit('cancelRevise')"
      >
        {{ t('organize.card.cancelRevise') }}
      </UButton>
    </div>
    <p v-if="reviseError" class="text-xs text-error" role="alert">{{ reviseError }}</p>
  </div>
</template>

<style scoped>
.sub-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}
.boot-transition {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: stretch;
  gap: 12px;
}
.boot-state-col {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px;
}
.boot-state-col.is-target {
  border-color: var(--ui-rule);
  border-left: 3px solid var(--ui-warning);
  background: var(--ui-bg-bright);
}
.boot-state-kicker {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.boot-state-name {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 16px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.boot-state-col.is-target .boot-state-icon {
  color: var(--ui-warning);
}
.boot-state-detail {
  font-size: 14px;
  line-height: 1.55;
  color: var(--ui-text-toned);
}
.boot-arrow-mid {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ui-text-muted);
}
.summary-change {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--ui-border);
}
.summary-diff-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.summary-row {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  gap: 10px;
  align-items: baseline;
  font-size: 14px;
  line-height: 1.6;
}
.summary-tag {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.summary-old {
  color: var(--ui-text-muted);
  overflow-wrap: anywhere;
}
.summary-new {
  padding: 6px 10px;
  border-left: 2px solid var(--ui-success);
  background: var(--ui-diff-add-bg);
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
.index-preview-line {
  padding: 9px 12px;
  font-size: 14px;
  line-height: 1.6;
  color: var(--ui-text-toned);
  overflow-wrap: anywhere;
}
.index-preview-title {
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.structure-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--ui-border);
  font-size: 14px;
  line-height: 1.55;
}
.strip-role {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}
.compare-label {
  flex: none;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.compare-mode {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.compare-arrow {
  color: var(--ui-text-dimmed);
}
.impact-bar {
  align-items: flex-start;
  flex-wrap: nowrap;
  gap: 7px;
  font-size: 13px;
  line-height: 1.55;
}
.impact-icon {
  margin-top: 3px;
}
.partial-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
  padding: 6px 0 10px;
  border-bottom: 1px solid var(--ui-border);
  font-size: 13px;
}
.partial-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}
.part-check {
  display: inline-flex;
  align-items: center;
}
.skip-content-note {
  padding: 8px 12px;
  border: 1px dashed var(--ui-border-accented);
  font-size: 12px;
  color: var(--ui-text-muted);
}
.preview-box {
  max-height: 22rem;
  overflow: auto;
  padding: 10px 12px;
  border-color: var(--ui-border-accented);
  background: var(--ui-bg);
  font-size: 13px;
  line-height: 1.65;
}
.archived-summary-lead {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.archived-chevron {
  transition: transform 150ms ease;
}
.archived-notes[open] .archived-chevron {
  transform: rotate(90deg);
}
.archived-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
}
.archived-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  padding-left: 10px;
  border-left: 2px solid var(--ui-border-accented);
  line-height: 1.55;
}
.archived-date {
  flex: none;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.revise-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 10px;
  border-top: 1px solid var(--ui-border);
}
.revise-bar-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.revise-input {
  flex: 1 1 14rem;
  min-width: 0;
}
@container (max-width: 640px) {
  .boot-transition {
    grid-template-columns: 1fr;
    gap: 8px;
  }
  .boot-arrow-mid {
    justify-content: flex-start;
    transform: rotate(90deg);
    width: 20px;
    height: 20px;
  }
  .summary-row {
    grid-template-columns: 1fr;
    gap: 4px;
  }
}
@media (max-height: 760px), (max-width: 767.98px) {
  .impact-bar {
    padding: 5px 10px;
    gap: 4px 10px;
  }
  .partial-row {
    gap: 6px 12px;
    padding: 4px 0 6px;
  }
}
</style>
