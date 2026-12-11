<script setup lang="ts">
import type { CredentialFieldMeta, CredentialMeta } from '@kioku/contracts'
import { computed } from 'vue'

import { useCopy } from '../composables/useCopy'
import { isSafeHttpUrl, selectReadDisplayFields, stripDisplayUrlUserinfo } from '../credentials'
import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import NoteLine from './ui/NoteLine.vue'
import SectionHeading from './ui/SectionHeading.vue'

type CredSubKey = {
  [K in WebMessageKey]: K extends `credentials.${infer R}` ? R : never
}[WebMessageKey]
const ct = (k: CredSubKey, p?: Record<string, string | number>) => t(`credentials.${k}`, p)

const props = withDefaults(
  defineProps<{
    credential: CredentialMeta
    hasMasterKey: boolean
    plainValues?: Readonly<Record<string, string>>
    loadingPlain?: boolean
    revealedValues: Readonly<Record<string, string>>
    revealingFields: Readonly<Record<string, boolean>>
    revealingAll: boolean
    copyingField: string | null
    revealError: string | null
  }>(),
  { plainValues: () => ({}), loadingPlain: false },
)

const emit = defineEmits<{
  toggleField: [fieldName: string]
  toggleAll: []
  copyField: [field: CredentialFieldMeta]
}>()

const copy = useCopy()

const readSplit = computed(() => selectReadDisplayFields(props.credential))
const safeUris = computed(() =>
  props.credential.uris.map((uri) => stripDisplayUrlUserinfo(uri)).filter(Boolean),
)
const displayFields = computed(() => readSplit.value.maskedFields)
const secretFields = computed(() => displayFields.value.filter((f) => f.secret !== false))
const hasMultipleFields = computed(() => displayFields.value.length > 1)
const hasMultipleSecretFields = computed(() => secretFields.value.length > 1)
const isFieldRevealed = (fieldName: string) => Object.hasOwn(props.revealedValues, fieldName)
const allSecretFieldsShown = computed(
  () => secretFields.value.length > 0 && secretFields.value.every((f) => isFieldRevealed(f.name)),
)

function resolvedFieldValue(field: CredentialFieldMeta): string | undefined {
  if (Object.hasOwn(props.revealedValues, field.name)) return props.revealedValues[field.name]
  if (field.secret === false && Object.hasOwn(props.plainValues, field.name)) {
    return props.plainValues[field.name]
  }
  return undefined
}

function isFieldMultiline(field: CredentialFieldMeta): boolean {
  const val = resolvedFieldValue(field) ?? ''
  return Boolean(field.multiline) || val.includes('\n')
}

async function copyPlainText(value: string) {
  await copy(value)
}
</script>

<template>
  <section v-if="readSplit.hasPlainSummary" class="k-section" :aria-label="ct('read.plainHeading')">
    <SectionHeading :title="ct('read.plainHeading')" :icon="icons.globe" />

    <div class="kv-grid">
      <div
        v-for="(uri, idx) in safeUris"
        :key="uri"
        class="kv-row"
        :class="{ 'is-grouped-uri': idx < safeUris.length - 1 }"
      >
        <div class="kv-label-col">
          <span v-if="idx === 0" class="kv-label-top">
            <UIcon :name="icons.globe" class="k-icon-13 k-icon-muted" aria-hidden="true" />
            <span class="kv-plain-label">{{ ct('read.urlLabel') }}</span>
            <span v-if="safeUris.length > 1" class="k-count">{{ safeUris.length }}</span>
          </span>
        </div>

        <div class="kv-val-col">
          <a
            v-if="isSafeHttpUrl(uri)"
            :href="uri"
            target="_blank"
            rel="noopener noreferrer"
            class="kv-uri-link"
            :aria-label="ct('read.openUrlAria', { url: uri })"
          >
            <span class="kv-val-text">{{ uri }}</span>
            <UIcon :name="icons.promote" class="k-icon-12 shrink-0" aria-hidden="true" />
          </a>
          <span v-else class="kv-val-text">{{ uri }}</span>
        </div>

        <div class="kv-ops">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            :icon="icons.copy"
            @click="copyPlainText(uri)"
          >
            {{ t('common.copy') }}
          </UButton>
        </div>
      </div>

      <div v-if="credential.username" class="kv-row">
        <div class="kv-label-col">
          <span class="kv-label-top">
            <UIcon :name="icons.account" class="k-icon-13 k-icon-muted" aria-hidden="true" />
            <span class="kv-plain-label">{{ ct('read.usernameLabel') }}</span>
          </span>
        </div>

        <div class="kv-val-col">
          <span class="kv-val-text" :title="credential.username">{{ credential.username }}</span>
        </div>

        <div class="kv-ops">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            :icon="icons.copy"
            @click="copyPlainText(credential.username)"
          >
            {{ t('common.copy') }}
          </UButton>
        </div>
      </div>
    </div>
  </section>

  <section v-if="displayFields.length" class="k-section" :aria-label="ct('form.fieldsHeading')">
    <SectionHeading :title="ct('form.fieldsHeading')" :icon="icons.keys">
      <template #hint>
        <span class="k-count">{{ displayFields.length }}</span>
      </template>
      <template v-if="hasMultipleSecretFields && hasMasterKey" #actions>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="allSecretFieldsShown ? icons.hide : icons.reveal"
          :loading="revealingAll"
          @click="emit('toggleAll')"
        >
          {{ allSecretFieldsShown ? ct('read.hideAll') : ct('read.showAll') }}
        </UButton>
      </template>
    </SectionHeading>

    <NoteLine v-if="revealError" tone="error" flush>{{ revealError }}</NoteLine>

    <div class="kv-grid">
      <div v-for="field in displayFields" :key="field.name" class="kv-row">
        <div class="kv-label-col">
          <span class="kv-label-top">
            <UIcon
              :name="field.secret === false ? icons.plainField : icons.secretField"
              class="k-icon-13 k-icon-muted"
              :title="
                field.secret === false ? ct('read.plainIconTitle') : ct('read.secretIconTitle')
              "
              :aria-label="
                field.secret === false ? ct('read.plainIconTitle') : ct('read.secretIconTitle')
              "
            />
            <code class="kv-key font-mono">{{ field.name }}</code>
            <span v-if="hasMultipleFields && field.name === credential.primaryField" class="k-tag">
              {{ ct('field.defaultTag') }}
            </span>
          </span>
        </div>

        <div class="kv-val-col">
          <template v-if="field.secret === false">
            <span
              v-if="loadingPlain && resolvedFieldValue(field) === undefined"
              class="kv-plain-hint"
            >
              {{ ct('read.plainLoading') }}
            </span>
            <pre
              v-else-if="resolvedFieldValue(field) !== undefined && isFieldMultiline(field)"
              class="k-code-box kv-val-pre"
              >{{ resolvedFieldValue(field) }}</pre>
            <span
              v-else-if="resolvedFieldValue(field) !== undefined"
              class="kv-val-text"
              :title="resolvedFieldValue(field)"
              >{{ resolvedFieldValue(field) }}</span
            >
            <span v-else class="kv-plain-hint">—</span>
          </template>
          <template v-else>
            <span
              v-if="!isFieldRevealed(field.name)"
              class="k-secret-mask"
              :aria-label="ct('read.hiddenAria')"
              >••••••••••••</span
            >
            <pre v-else-if="isFieldMultiline(field)" class="k-code-box kv-val-pre">{{
              revealedValues[field.name]
            }}</pre>
            <span v-else class="kv-val-text" :title="revealedValues[field.name]">{{
              revealedValues[field.name]
            }}</span>
          </template>
        </div>

        <div class="kv-ops">
          <UButton
            v-if="field.secret !== false"
            size="xs"
            color="neutral"
            variant="ghost"
            :icon="isFieldRevealed(field.name) ? icons.hide : icons.reveal"
            :loading="Boolean(revealingFields[field.name])"
            :disabled="!hasMasterKey"
            @click="emit('toggleField', field.name)"
          >
            {{ isFieldRevealed(field.name) ? ct('action.hide') : ct('action.show') }}
          </UButton>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            :icon="icons.copy"
            :loading="copyingField === field.name"
            :disabled="!hasMasterKey"
            @click="emit('copyField', field)"
          >
            {{ t('common.copy') }}
          </UButton>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.kv-grid {
  display: grid;
  grid-template-columns: 168px minmax(0, 1fr) max-content;
  column-gap: 12px;
}
.kv-row {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
  align-items: center;
  padding: 9px 4px;
  border-bottom: 1px solid var(--ui-border);
}
.kv-row.is-grouped-uri {
  border-bottom-color: transparent;
  padding-bottom: 4px;
}
.kv-row.is-grouped-uri + .kv-row {
  padding-top: 4px;
}
.kv-row:hover {
  background: var(--ui-bg-muted);
}
.kv-label-col {
  display: flex;
  align-items: center;
  min-height: 24px;
  min-width: 0;
}
.kv-label-top {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.kv-key,
.kv-plain-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
.kv-val-col {
  min-width: 0;
  font-family: var(--font-mono);
  font-size: 13px;
  color: var(--ui-text);
}
.kv-uri-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  color: var(--ui-text-highlighted);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.kv-uri-link:hover {
  color: var(--ui-primary);
}
.kv-val-text {
  display: block;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.kv-plain-hint {
  display: block;
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--ui-text-muted);
}
.kv-val-pre {
  padding: 6px 8px;
  word-break: break-all;
}
.kv-ops {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  flex: none;
  font-family: var(--font-sans);
}
@container (max-width: 600px) {
  .kv-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .kv-row {
    row-gap: 6px;
  }
  .kv-ops {
    justify-content: flex-start;
  }
}
@media (pointer: coarse) {
  .kv-ops {
    gap: 6px;
  }
}
</style>
