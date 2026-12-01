<script lang="ts">
import type { DreamSecretWarning, StructuredSecretFinding } from '@kioku/contracts'

import type { CredentialActionRecommendation } from '../utils/credentialRecommend'

export interface SecretWarningActionPayload {
  warning: DreamSecretWarning
  index: number
  resolved: StructuredSecretFinding | null
  recommendation: CredentialActionRecommendation
}
</script>

<script setup lang="ts">
import {
  locateSecretWarningInContent,
  type CredentialKind,
  type CredentialMeta,
} from '@kioku/contracts'
import { computed } from 'vue'

import { localizeSecretMatchLabel } from '../credentials'
import { t } from '../i18n'
import { icons } from '../icons'
import { credentialKindIcons } from '../labels'
import { recommendCredentialAction } from '../utils/credentialRecommend'

interface ResolvedWarningRow {
  warning: DreamSecretWarning
  index: number
  resolved: StructuredSecretFinding | null
  recommendation: CredentialActionRecommendation
  credentialKind: CredentialKind
  label: string
  metaText: string | null
  maskedSnippet: string | null
  canLocateRow: boolean
}

const props = withDefaults(
  defineProps<{
    warnings: readonly DreamSecretWarning[]
    sourceContent: string
    sourceTitle?: string
    sourceRealms?: readonly string[]
    existingCredentials?: readonly CredentialMeta[]
    canLocate?: boolean
    canConvert?: boolean
    compact?: boolean
    disabled?: boolean
  }>(),
  {
    sourceTitle: '',
    sourceRealms: undefined,
    existingCredentials: () => [],
    canLocate: true,
    canConvert: true,
    compact: false,
    disabled: false,
  },
)

const emit = defineEmits<{
  locate: [payload: SecretWarningActionPayload]
  convert: [payload: SecretWarningActionPayload]
}>()

function formatLineLabel(start: number | null, end: number | null): string | null {
  if (start === null) return null
  if (end !== null && end > start) {
    return t('credentials.extract.lineRange', { start, end })
  }
  return t('credentials.extract.lineSingle', { line: start })
}

const resolvedRows = computed<ResolvedWarningRow[]>(() => {
  const hasContent = props.sourceContent.trim().length > 0
  return props.warnings.map((warning, index) => {
    const resolved = hasContent ? locateSecretWarningInContent(props.sourceContent, warning) : null
    const recommendation = recommendCredentialAction({
      finding: resolved,
      warning,
      sourceContent: props.sourceContent,
      sourceTitle: props.sourceTitle,
      sourceRealms: props.sourceRealms,
      existingCredentials: props.existingCredentials,
    })
    const credentialKind: CredentialKind =
      resolved?.credentialKind ?? warning.credentialKind ?? 'secret'
    const lineStart = resolved?.lineStart ?? warning.lineStart ?? null
    const lineEnd = resolved?.lineEnd ?? warning.lineEnd ?? lineStart
    const location = warning.location ?? resolved?.location ?? null
    const lineLabel = formatLineLabel(lineStart, lineEnd)
    const metaParts = [location, lineLabel].filter((p): p is string => Boolean(p))
    const maskedSnippet = warning.maskedSnippet || resolved?.maskedSnippet || null
    const rawLabel = warning.label || resolved?.label || ''
    return {
      warning,
      index,
      resolved,
      recommendation,
      credentialKind,
      label: localizeSecretMatchLabel(rawLabel),
      metaText: metaParts.length ? metaParts.join(' · ') : null,
      maskedSnippet,
      canLocateRow: lineStart !== null,
    }
  })
})

const headingText = computed(() =>
  props.warnings.length === 1
    ? t('credentials.warningList.headingOne')
    : t('credentials.warningList.headingMany', { count: props.warnings.length }),
)

function payloadOf(row: ResolvedWarningRow): SecretWarningActionPayload {
  return {
    warning: row.warning,
    index: row.index,
    resolved: row.resolved,
    recommendation: row.recommendation,
  }
}
</script>

<template>
  <div
    v-if="resolvedRows.length"
    class="secret-warn-panel"
    :class="{ 'is-compact': compact }"
    role="status"
  >
    <p class="secret-warn-head">
      <UIcon :name="icons.shieldAlert" class="k-icon-15 secret-warn-icon" aria-hidden="true" />
      <span>{{ headingText }}</span>
    </p>

    <ul class="secret-warn-rows">
      <li v-for="row in resolvedRows" :key="row.index" class="secret-warn-row">
        <div class="secret-warn-main">
          <div class="secret-warn-title-row">
            <UIcon
              :name="credentialKindIcons[row.credentialKind]"
              class="k-icon-13 secret-warn-type-icon"
              aria-hidden="true"
            />
            <span class="secret-warn-label">{{ row.label }}</span>
            <span v-if="row.metaText" class="secret-warn-meta-text tabular-nums">
              {{ row.metaText }}
            </span>
            <span
              v-if="row.recommendation.mode === 'update' && row.recommendation.credential"
              class="k-tag is-info secret-warn-rec"
            >
              <UIcon :name="icons.listPlus" class="k-icon-12" aria-hidden="true" />
              <span>{{ t('credentials.extract.recommendAppendPrefix') }}</span>
              <code class="font-mono">{{ row.recommendation.credential.slug }}</code>
            </span>
            <span v-else class="k-tag is-neutral secret-warn-rec">
              <UIcon :name="icons.add" class="k-icon-12" aria-hidden="true" />
              <span>{{ t('credentials.extract.recommendCreate') }}</span>
            </span>
          </div>

          <div v-if="row.maskedSnippet" class="secret-warn-snippet-row">
            <code class="secret-warn-snippet font-mono" :title="row.maskedSnippet">
              {{ row.maskedSnippet }}
            </code>
          </div>
        </div>

        <div v-if="canLocate || canConvert" class="secret-warn-actions">
          <UButton
            v-if="canLocate"
            type="button"
            size="xs"
            color="neutral"
            variant="ghost"
            :icon="icons.targetExact"
            :disabled="disabled || !row.canLocateRow"
            @click="emit('locate', payloadOf(row))"
          >
            {{ t('credentials.extract.locateAction') }}
          </UButton>
          <UButton
            v-if="canConvert"
            type="button"
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.credentials"
            :disabled="disabled"
            @click="emit('convert', payloadOf(row))"
          >
            {{ t('credentials.extract.convertAction') }}
          </UButton>
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.secret-warn-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--ui-warning);
  border-left-width: 3px;
  background: var(--ui-bg-muted);
}
.secret-warn-panel.is-compact {
  gap: 6px;
  padding: 8px 10px;
}
.secret-warn-head {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
  color: var(--ui-warning);
}
.secret-warn-icon {
  margin-top: 2px;
}
.secret-warn-rows {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.secret-warn-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding-top: 8px;
  border-top: 1px solid var(--ui-border);
}
.secret-warn-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}
.secret-warn-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  min-width: 0;
}
.secret-warn-type-icon {
  color: var(--ui-text-muted);
}
.secret-warn-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.secret-warn-panel.is-compact .secret-warn-label {
  font-size: 12px;
}
.secret-warn-meta-text {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.secret-warn-snippet-row {
  display: flex;
  min-width: 0;
  padding-left: 19px;
}
.secret-warn-snippet {
  display: inline-block;
  max-width: 100%;
  padding: 1px 6px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-bright);
  font-size: 12px;
  line-height: 1.45;
  color: var(--ui-text-toned);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.secret-warn-rec {
  max-width: 100%;
}
.secret-warn-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  align-self: center;
}
@media (max-width: 639.98px) {
  .secret-warn-row {
    flex-direction: column;
    align-items: stretch;
  }
  .secret-warn-snippet-row {
    padding-left: 0;
  }
  .secret-warn-actions {
    align-self: flex-end;
  }
}
</style>
