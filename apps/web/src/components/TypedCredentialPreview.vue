<script setup lang="ts">
import type { CredentialReplacementPlan, SecretReplacementMode } from '@kioku/contracts'
import { computed } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'
import SegmentedChoice from './SegmentedChoice.vue'
import type { CaptureWriteSummary, ContextExcerpt } from './typedCredentialCaptureModel'
import NoteLine from './ui/NoteLine.vue'

const props = defineProps<{
  showContextExcerpt: boolean
  contextExcerpt: ContextExcerpt | null
  canToggleReplaceMode: boolean
  canUseWholeBlock: boolean
  replacementMode: SecretReplacementMode
  manualReplaceText: string
  replacementPlan: CredentialReplacementPlan | null
  previewAfterSegments: readonly { text: string; isPlaceholder: boolean }[]
  writeSummary: CaptureWriteSummary
}>()

const emit = defineEmits<{
  'update:replacementMode': [value: SecretReplacementMode]
  'update:manualReplaceText': [value: string]
}>()

const replacementModeOptions = computed<
  { value: SecretReplacementMode; label: string; disabled?: boolean }[]
>(() => [
  { value: 'secret_only', label: t('credentials.typedCapture.modeSecretOnly') },
  {
    value: 'whole_block',
    label: t('credentials.typedCapture.modeWholeBlock'),
    disabled: !props.canUseWholeBlock,
  },
])

const formatLineRange = (start: number, end: number) =>
  end > start
    ? t('credentials.extract.lineRange', { start, end })
    : t('credentials.extract.lineSingle', { line: start })
</script>

<template>
  <div class="preview-root">
    <div v-if="showContextExcerpt && contextExcerpt" class="context-box">
      <p class="context-head tabular-nums">
        <UIcon :name="icons.file" class="k-icon-13" aria-hidden="true" />
        <span>{{
          t('credentials.typedCapture.contextHeading', {
            lines: formatLineRange(contextExcerpt.from, contextExcerpt.to),
          })
        }}</span>
      </p>
      <div class="context-lines font-mono">
        <div v-for="item in contextExcerpt.lines" :key="item.line" class="context-line">
          <span class="context-ln tabular-nums">{{ item.line }}</span>
          <span class="context-text">{{ item.text || ' ' }}</span>
        </div>
      </div>
      <p class="text-xs text-muted">{{ t('credentials.typedCapture.approximateHint') }}</p>
    </div>

    <UFormField
      v-if="showContextExcerpt && replacementMode === 'secret_only'"
      :label="t('credentials.typedCapture.manualTargetLabel')"
    >
      <UInput
        :model-value="manualReplaceText"
        size="xs"
        :placeholder="t('credentials.typedCapture.manualTargetPlaceholder')"
        class="w-full font-mono"
        autocomplete="off"
        spellcheck="false"
        @update:model-value="(v) => emit('update:manualReplaceText', String(v ?? ''))"
      />
    </UFormField>

    <div
      class="preview-section"
      :class="{
        'has-above':
          showContextExcerpt && (Boolean(contextExcerpt) || replacementMode === 'secret_only'),
      }"
    >
      <div class="preview-row">
        <span class="preview-caption">{{ t('credentials.typedCapture.replacementHeading') }}</span>
        <SegmentedChoice
          v-if="canToggleReplaceMode"
          :model-value="replacementMode"
          :items="replacementModeOptions"
          :label="t('credentials.typedCapture.replacementModeAria')"
          compact
          @update:model-value="(v) => emit('update:replacementMode', v as SecretReplacementMode)"
        />
      </div>

      <template v-if="replacementPlan && replacementPlan.replacements.length">
        <div class="preview-meta tabular-nums">
          <span>{{ formatLineRange(replacementPlan.startLine, replacementPlan.endLine) }}</span>
          <span>·</span>
          <span>{{
            replacementPlan.replacements.length === 1
              ? t('credentials.typedCapture.replaceCountOne')
              : t('credentials.typedCapture.replaceCountMany', {
                  count: replacementPlan.replacements.length,
                })
          }}</span>
        </div>
        <div class="preview-grid">
          <div class="preview-pane is-before">
            <span class="preview-pane-title">{{
              t('credentials.typedCapture.previewBefore')
            }}</span>
            <pre class="preview-code font-mono">{{ replacementPlan.previewBefore }}</pre>
          </div>
          <div class="preview-pane is-after">
            <span class="preview-pane-title">{{ t('credentials.typedCapture.previewAfter') }}</span>
            <pre
              class="preview-code font-mono"
            ><template v-for="(seg, idx) in previewAfterSegments" :key="idx"><mark v-if="seg.isPlaceholder" class="preview-placeholder">{{ seg.text }}</mark><template v-else>{{ seg.text }}</template></template></pre>
          </div>
        </div>
      </template>
      <NoteLine v-else tone="warning" flush>
        {{ t('credentials.typedCapture.noReplacementRange') }}
      </NoteLine>
    </div>

    <div class="summary-card">
      <div class="summary-title">{{ t('credentials.typedCapture.writeSummaryTitle') }}</div>
      <div class="summary-row">
        <span>{{ t('credentials.capture.targetLabel') }}</span>
        <code class="summary-code font-mono">{{ writeSummary.slug }}</code>
      </div>
      <div class="summary-row tabular-nums">
        <span>{{ t('credentials.typedCapture.totalFieldsAfterSave') }}</span>
        <span>{{
          writeSummary.totalFieldCount === 1
            ? t('organize.extract.fieldCountOne')
            : t('organize.extract.fieldCountMany', { count: writeSummary.totalFieldCount })
        }}</span>
      </div>
      <div v-if="writeSummary.added.length || writeSummary.overwrites.length" class="summary-chips">
        <span v-for="key in writeSummary.added" :key="`add-${key}`" class="k-tag is-ok font-mono">
          {{ t('credentials.typedCapture.summaryAddedChip', { key }) }}
        </span>
        <span
          v-for="key in writeSummary.overwrites"
          :key="`ow-${key}`"
          class="k-tag is-warn font-mono"
        >
          {{ t('credentials.typedCapture.summaryOverwriteChip', { key }) }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.preview-root {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 100%;
}
.preview-caption {
  font-size: 13px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.preview-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.context-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg);
}
.context-head {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-toned);
}
.context-lines {
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-bright);
  font-size: 12px;
  line-height: 1.55;
  overflow-x: auto;
}
.context-line {
  display: flex;
  gap: 8px;
  padding: 1px 8px;
}
.context-ln {
  flex: none;
  min-width: 28px;
  text-align: right;
  font-family: var(--font-sans);
  color: var(--ui-text-dimmed);
  user-select: none;
}
.context-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--ui-text);
}
.preview-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.preview-section.has-above {
  padding-top: 10px;
  border-top: 1px solid var(--ui-border);
}
.preview-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.preview-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.preview-pane {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--ui-border);
  border-left-width: 2px;
}
.preview-pane.is-before {
  border-color: color-mix(in srgb, var(--ui-error) 35%, var(--ui-border));
  border-left-color: var(--ui-error);
  background: var(--ui-diff-del-bg);
}
.preview-pane.is-after {
  border-color: color-mix(in srgb, var(--ui-success) 35%, var(--ui-border));
  border-left-color: var(--ui-success);
  background: var(--ui-diff-add-bg);
}
.preview-pane-title {
  padding: 4px 10px;
  border-bottom: 1px solid var(--ui-border-muted);
  font-size: 12px;
  color: var(--ui-text-muted);
}
.preview-code {
  margin: 0;
  padding: 8px 10px;
  font-size: 12px;
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--ui-text-highlighted);
}
.preview-placeholder {
  padding: 1px 4px;
  background: var(--ui-diff-add-mark);
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.summary-card {
  margin-top: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-bright);
}
.summary-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-toned);
}
.summary-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.summary-code {
  color: var(--ui-text-highlighted);
}
.summary-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 2px;
}
</style>
