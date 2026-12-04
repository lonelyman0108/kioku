<script setup lang="ts">
import type { BootMode } from '@kioku/contracts'

import { t } from '../i18n'
import { icons } from '../icons'
import { bootModeLabels } from '../labels'
import type { SceneScopeValue } from './SceneScopePicker.vue'
import SuggestionScopeMatrix, { type WidenedScopeFlags } from './SuggestionScopeMatrix.vue'
import WikiText from './ui/WikiText.vue'

withDefaults(
  defineProps<{
    collapsible?: boolean
    metaPreviewItems?: readonly string[]
    hasHighRiskMetaChange: boolean
    showScopeReview: boolean
    titleCompareLabel: string
    showTitleCompare: boolean
    oldTitle?: string | null
    proposedTitle?: string | null
    showTopicsCompare: boolean
    topicsOld: string
    topicsNew: string
    showSummaryClear: boolean
    oldSummary?: string | null
    showSummaryPreview: boolean
    proposedSummary?: string | null
    showBootModeCompare: boolean
    currentBootMode: BootMode
    proposedBootMode?: BootMode | null
    effectiveScope: SceneScopeValue
    widenedScopeFlags: WidenedScopeFlags
    distillBootMode?: BootMode | null
    topics?: readonly string[]
    disclosure?: string | null
    disclosureLabel: string
    sourceDeviceKeys: readonly string[]
    showSourceDevices: boolean
    provenanceProjects?: readonly string[]
    knownTitles: ReadonlyMap<string, { title: string }> | null
  }>(),
  {
    collapsible: false,
    metaPreviewItems: () => [],
    oldTitle: null,
    proposedTitle: null,
    oldSummary: null,
    proposedSummary: null,
    proposedBootMode: null,
    distillBootMode: null,
    topics: () => [],
    disclosure: null,
    provenanceProjects: () => [],
  },
)

const open = defineModel<boolean>('open', { default: false })
</script>

<template>
  <div
    :class="[
      collapsible ? 'k-disclosure meta-preview-fold' : 'meta-preview-open',
      {
        'is-high-risk-meta': hasHighRiskMetaChange && !collapsible && !showScopeReview,
      },
    ]"
  >
    <button
      v-if="collapsible"
      type="button"
      class="meta-preview-toggle"
      :aria-expanded="open"
      @click="open = !open"
    >
      <span class="meta-preview-lead">
        <UIcon
          :name="open ? icons.chevronDown : icons.chevronRight"
          class="k-icon-13 k-icon-muted"
          aria-hidden="true"
        />
        <span>{{ t('organize.card.metaPreviewToggle') }}</span>
      </span>
      <span class="k-truncate meta-preview-summary">{{ metaPreviewItems.join(' / ') }}</span>
    </button>

    <div
      v-if="!collapsible || open"
      :class="collapsible ? 'k-disclosure-body meta-preview-body' : 'meta-preview-stack'"
    >
      <div v-if="showTitleCompare && oldTitle !== null" class="k-compare-strip title-compare">
        <span class="compare-label">{{ titleCompareLabel }}</span>
        <span class="k-compare-old">{{ oldTitle }}</span>
        <UIcon :name="icons.arrowRight" class="k-icon-13 compare-arrow" aria-hidden="true" />
        <span class="k-compare-new">{{ proposedTitle }}</span>
      </div>

      <div v-if="showTopicsCompare" class="k-compare-strip title-compare">
        <span class="compare-label">{{ t('organize.card.topicsCompare') }}</span>
        <span class="k-compare-old">{{ topicsOld }}</span>
        <UIcon :name="icons.arrowRight" class="k-icon-13 compare-arrow" aria-hidden="true" />
        <span class="k-compare-new">{{ topicsNew }}</span>
      </div>

      <div v-if="showSummaryClear" class="k-compare-strip title-compare">
        <span class="compare-label">{{ t('organize.card.summaryLabel') }}</span>
        <span class="k-compare-old">{{ oldSummary }}</span>
        <UIcon :name="icons.arrowRight" class="k-icon-13 compare-arrow" aria-hidden="true" />
        <span class="k-compare-new">{{ t('organize.card.cleared') }}</span>
      </div>
      <div v-else-if="showSummaryPreview" class="k-callout summary-preview">
        <span class="summary-preview-label">
          <UIcon :name="icons.summary" class="k-icon-13" aria-hidden="true" />
          <span>{{ t('organize.card.proposedSummaryLabel') }}</span>
        </span>
        <p class="m-0">
          <WikiText
            :text="proposedSummary ?? ''"
            :titles="knownTitles"
            :mark-missing="false"
            compact
          />
        </p>
      </div>

      <div v-if="showBootModeCompare && proposedBootMode" class="k-compare-strip title-compare">
        <span class="compare-label">{{ t('organize.card.bootModeLabel') }}</span>
        <span class="k-compare-old">{{ bootModeLabels[currentBootMode] }}</span>
        <UIcon :name="icons.arrowRight" class="k-icon-13 compare-arrow" aria-hidden="true" />
        <span class="k-compare-new">{{ bootModeLabels[proposedBootMode] }}</span>
      </div>

      <SuggestionScopeMatrix
        v-if="showScopeReview"
        :scope="effectiveScope"
        :widened="widenedScopeFlags"
        :proposed-boot-mode="distillBootMode"
        :topics="topics"
        :disclosure="disclosure"
        :disclosure-label="disclosureLabel"
        :source-device-keys="sourceDeviceKeys"
        :show-source-devices="showSourceDevices"
        :provenance-projects="provenanceProjects"
        :high-risk="hasHighRiskMetaChange"
      />
    </div>
  </div>
</template>

<style scoped>
.meta-preview-open,
.meta-preview-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.meta-preview-open.is-high-risk-meta {
  padding: 10px;
  border: 1px solid var(--ui-warning);
  border-left-width: 3px;
  background: color-mix(in srgb, var(--ui-warning) 5%, var(--ui-bg-bright));
}
.meta-preview-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 34px;
  padding: 5px 10px;
  font-size: 12px;
  color: var(--ui-text-highlighted);
  text-align: left;
  cursor: pointer;
}
.meta-preview-toggle:hover {
  background: var(--ui-bg-elevated);
}
.meta-preview-lead {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  font-weight: 500;
  white-space: nowrap;
}
.meta-preview-summary {
  color: var(--ui-text-muted);
}
.meta-preview-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  background: var(--ui-bg-bright);
}
.compare-label {
  flex: none;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.compare-arrow {
  color: var(--ui-text-dimmed);
}
.summary-preview {
  padding: 8px 12px;
  border-left: 2px solid var(--ui-success);
  background: var(--ui-diff-add-bg);
  line-height: 1.6;
}
.summary-preview-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 2px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
@media (pointer: coarse) {
  .meta-preview-toggle {
    min-height: 36px;
  }
}
</style>
