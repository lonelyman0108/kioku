<script lang="ts">
export interface SecretAlertLocatePayload {
  start: number
  end: number
  line?: number
}
</script>

<script setup lang="ts">
import type { CredentialKind, StructuredSecretFinding } from '@kioku/contracts'
import { computed, getCurrentInstance } from 'vue'

import { localizeSecretMatchLabel, maskSecretSnippet } from '../credentials'
import { t } from '../i18n'
import { icons } from '../icons'
import { credentialKindIcons } from '../labels'
import type { SecretMatch } from '../secretHint'

interface NormalizedSecretItem {
  key: string
  kind: CredentialKind
  label: string
  lineStart?: number
  lineEnd?: number
  maskedSnippet: string
  locate: SecretAlertLocatePayload
  finding?: StructuredSecretFinding
  match?: SecretMatch
}

const props = withDefaults(
  defineProps<{
    findings?: readonly StructuredSecretFinding[]
    matches?: readonly SecretMatch[]
    tone?: 'warning' | 'danger'
    title?: string
    actionLabel?: string
    canLocate?: boolean
    disabled?: boolean
  }>(),
  {
    findings: undefined,
    matches: () => [],
    tone: 'warning',
    title: undefined,
    actionLabel: undefined,
    canLocate: undefined,
    disabled: false,
  },
)

const emit = defineEmits<{
  capture: [match: SecretMatch]
  captureFinding: [finding: StructuredSecretFinding]
  locate: [target: SecretAlertLocatePayload]
}>()

const instance = getCurrentInstance()
const usingFindings = computed(() => props.findings !== undefined)

const showLocateButton = computed(() => {
  if (props.canLocate !== undefined) return props.canLocate
  return Boolean(instance?.vnode.props?.onLocate)
})

const items = computed<NormalizedSecretItem[]>(() => {
  if (props.findings !== undefined) {
    return props.findings.map((finding, idx) => {
      const firstSpan = finding.secretSpans[0]
      const start = firstSpan ? firstSpan.start : finding.blockStart
      const end = firstSpan ? firstSpan.end : finding.blockEnd
      const line = firstSpan ? firstSpan.line : finding.lineStart
      return {
        key: `f-${start}-${idx}`,
        kind: finding.credentialKind,
        label: localizeSecretMatchLabel(finding.label),
        lineStart: finding.lineStart,
        lineEnd: finding.lineEnd,
        maskedSnippet: finding.maskedSnippet,
        locate: { start, end, line },
        finding,
      }
    })
  }
  return props.matches.map((m, idx) => ({
    key: `m-${m.start}-${idx}`,
    kind: m.kind,
    label: localizeSecretMatchLabel(m.label),
    maskedSnippet: maskSecretSnippet(m.match),
    locate: { start: m.start, end: m.end },
    match: m,
  }))
})

const resolvedActionLabel = computed(() => {
  if (props.actionLabel) return props.actionLabel
  return usingFindings.value
    ? t('credentials.extract.convertAction')
    : t('ui.secretAlert.actionLabel')
})

const headingText = computed(() => {
  if (props.title) return props.title
  if (props.tone === 'danger') {
    return t('ui.secretAlert.dangerHeading', { count: items.value.length })
  }
  return t('ui.secretAlert.warningHeading', { count: items.value.length })
})

function formatLineLabel(start?: number, end?: number): string | null {
  if (start === undefined) return null
  if (end !== undefined && end > start) {
    return t('credentials.extract.lineRange', { start, end })
  }
  return t('credentials.extract.lineSingle', { line: start })
}

function onCapture(item: NormalizedSecretItem) {
  if (item.finding) {
    emit('captureFinding', item.finding)
    return
  }
  if (item.match) emit('capture', item.match)
}
</script>

<template>
  <div
    v-if="items.length"
    class="secret-alert-box"
    :class="{ 'is-danger': tone === 'danger' }"
    role="status"
  >
    <p class="secret-alert-head">
      <UIcon :name="icons.shieldAlert" class="k-icon-15 secret-alert-icon" aria-hidden="true" />
      <slot name="title">
        <span>{{ headingText }}</span>
      </slot>
    </p>
    <ul class="secret-match-list">
      <li v-for="(item, idx) in items" :key="item.key" class="secret-match-row">
        <div class="secret-match-main">
          <div class="secret-match-title-row">
            <UIcon
              :name="credentialKindIcons[item.kind]"
              class="k-icon-13 secret-match-type-icon"
              aria-hidden="true"
            />
            <span class="secret-match-label">{{ item.label }}</span>
            <span
              v-if="formatLineLabel(item.lineStart, item.lineEnd)"
              class="secret-match-line tabular-nums"
            >
              {{ formatLineLabel(item.lineStart, item.lineEnd) }}
            </span>
          </div>
          <div v-if="item.maskedSnippet" class="secret-match-snippet-row">
            <code class="secret-match-snippet font-mono" :title="item.maskedSnippet">
              {{ item.maskedSnippet }}
            </code>
          </div>
        </div>
        <div class="secret-match-actions">
          <slot name="action" :match="item.match" :finding="item.finding" :index="idx">
            <UButton
              v-if="showLocateButton"
              type="button"
              size="xs"
              color="neutral"
              variant="ghost"
              :icon="icons.targetExact"
              :disabled="disabled"
              @click="emit('locate', item.locate)"
            >
              {{ t('credentials.extract.locateAction') }}
            </UButton>
            <UButton
              type="button"
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.credentials"
              :disabled="disabled"
              @click="onCapture(item)"
            >
              {{ resolvedActionLabel }}
            </UButton>
          </slot>
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.secret-alert-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--ui-warning);
  border-left-width: 3px;
  background: var(--ui-bg-muted);
}
.secret-alert-box.is-danger {
  border-color: var(--ui-error);
  background: color-mix(in srgb, var(--ui-error) 6%, var(--ui-bg));
}
.secret-alert-head {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
  color: var(--ui-warning);
}
.secret-alert-box.is-danger .secret-alert-head {
  color: var(--ui-error);
}
.secret-alert-icon {
  margin-top: 2px;
}
.secret-match-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.secret-match-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding-top: 8px;
  border-top: 1px solid var(--ui-border);
}
.secret-match-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}
.secret-match-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  min-width: 0;
}
.secret-match-type-icon {
  color: var(--ui-text-muted);
}
.secret-match-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.secret-match-line {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.secret-match-snippet-row {
  display: flex;
  min-width: 0;
  padding-left: 19px;
}
.secret-match-snippet {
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
.secret-match-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  align-self: center;
}
@media (max-width: 639.98px) {
  .secret-match-row {
    flex-direction: column;
    align-items: stretch;
  }
  .secret-match-snippet-row {
    padding-left: 0;
  }
  .secret-match-actions {
    align-self: flex-end;
  }
}
</style>
