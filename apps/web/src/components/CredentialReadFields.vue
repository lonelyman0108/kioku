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

const props = defineProps<{
  credential: CredentialMeta
  hasMasterKey: boolean
  revealedValues: Readonly<Record<string, string>>
  revealingFields: Readonly<Record<string, boolean>>
  revealingAll: boolean
  copyingField: string | null
  revealError: string | null
}>()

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
const maskedFields = computed(() => readSplit.value.maskedFields)
const hasMultipleMaskedFields = computed(() => maskedFields.value.length > 1)
const isFieldRevealed = (fieldName: string) => Object.hasOwn(props.revealedValues, fieldName)
const allFieldsShown = computed(
  () => maskedFields.value.length > 0 && maskedFields.value.every((f) => isFieldRevealed(f.name)),
)

const cliRefCommand = computed(() => ct('read.cliRefCommand', { slug: props.credential.slug }))
const secondaryFieldExample = computed(
  () =>
    props.credential.fieldMeta.find((f) => f.name !== props.credential.primaryField)?.name ?? null,
)

function isFieldMultiline(field: CredentialFieldMeta): boolean {
  const val = props.revealedValues[field.name] ?? ''
  return Boolean(field.multiline) || val.includes('\n')
}

async function copyPlainText(value: string) {
  await copy(value)
}
</script>

<template>
  <section v-if="readSplit.hasPlainSummary" class="k-section" :aria-label="ct('read.plainHeading')">
    <SectionHeading :title="ct('read.plainHeading')" :icon="icons.globe" />

    <div class="flex flex-col">
      <div v-if="safeUris.length" class="kv-clean-row is-align-top">
        <div class="kv-label-col">
          <span class="kv-label-top">
            <span class="kv-plain-label">{{ ct('read.urlLabel') }}</span>
          </span>
        </div>

        <div class="kv-val-col kv-uri-stack">
          <div v-for="uri in safeUris" :key="uri" class="kv-uri-item">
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

            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              :icon="icons.copy"
              class="shrink-0"
              @click="copyPlainText(uri)"
            >
              {{ t('common.copy') }}
            </UButton>
          </div>
        </div>
      </div>

      <div v-if="credential.username" class="kv-clean-row">
        <div class="kv-label-col">
          <span class="kv-label-top">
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

  <section v-if="maskedFields.length" class="k-section" :aria-label="ct('form.fieldsHeading')">
    <SectionHeading :title="ct('form.fieldsHeading')" :icon="icons.keys">
      <template #hint>
        <span class="k-count">{{ maskedFields.length }}</span>
      </template>
      <template v-if="hasMultipleMaskedFields && hasMasterKey" #actions>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="allFieldsShown ? icons.hide : icons.reveal"
          :loading="revealingAll"
          @click="emit('toggleAll')"
        >
          {{ allFieldsShown ? ct('read.hideAll') : ct('read.showAll') }}
        </UButton>
      </template>
    </SectionHeading>

    <NoteLine v-if="revealError" tone="error" flush>{{ revealError }}</NoteLine>

    <div class="flex flex-col">
      <div v-for="field in maskedFields" :key="field.name" class="kv-clean-row">
        <div class="kv-label-col">
          <span class="kv-label-top">
            <code class="kv-key font-mono">{{ field.name }}</code>
            <span
              v-if="hasMultipleMaskedFields && field.name === credential.primaryField"
              class="k-tag"
            >
              {{ ct('field.defaultTag') }}
            </span>
            <span v-if="field.secret === false" class="k-tag is-neutral">
              {{ ct('field.plainTag') }}
            </span>
          </span>
        </div>

        <div class="kv-val-col">
          <span
            v-if="!isFieldRevealed(field.name) && field.secret === false"
            class="kv-val-plain-hint"
            >{{ ct('read.plainUnrevealedHint') }}</span
          >
          <span
            v-else-if="!isFieldRevealed(field.name)"
            class="kv-val-mask"
            :aria-label="ct('read.hiddenAria')"
            >••••••••••••</span
          >
          <pre v-else-if="isFieldMultiline(field)" class="k-code-box kv-val-pre">{{
            revealedValues[field.name]
          }}</pre>
          <span v-else class="kv-val-text" :title="revealedValues[field.name]">{{
            revealedValues[field.name]
          }}</span>
        </div>

        <div class="kv-ops">
          <UButton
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

    <div class="cli-ref-strip">
      <div class="cli-ref-main">
        <span class="cli-ref-label">
          <UIcon :name="icons.terminal" class="k-icon-13 k-icon-muted" aria-hidden="true" />
          <span>{{ ct('read.cliRefLabel') }}</span>
        </span>
        <code class="cli-ref-code font-mono">{{ cliRefCommand }}</code>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="icons.copy"
          class="shrink-0 whitespace-nowrap"
          @click="copyPlainText(cliRefCommand)"
        >
          {{ t('common.copy') }}
        </UButton>
      </div>
      <p v-if="secondaryFieldExample" class="cli-ref-hint font-mono">
        {{ ct('read.cliRefFieldHint', { slug: credential.slug, field: secondaryFieldExample }) }}
      </p>
    </div>
  </section>
</template>

<style scoped>
.kv-clean-row {
  display: grid;
  grid-template-columns: 168px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 10px 4px;
  border-bottom: 1px solid var(--ui-border);
}
.kv-clean-row.is-align-top {
  grid-template-columns: 168px minmax(0, 1fr);
  align-items: start;
}
.kv-clean-row:hover {
  background: var(--ui-bg-muted);
}
.kv-label-col {
  display: flex;
  flex-direction: column;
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
.kv-uri-stack {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.kv-uri-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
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
.kv-val-mask {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  letter-spacing: 0.16em;
  color: var(--ui-text-dimmed);
  user-select: none;
}
.kv-val-plain-hint {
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
  gap: 2px;
  flex: none;
}
.cli-ref-strip {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
}
.cli-ref-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  min-width: 0;
}
.cli-ref-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.cli-ref-code {
  flex: 1 1 14rem;
  min-width: 0;
  font-size: 12px;
  color: var(--ui-text-toned);
  overflow-wrap: anywhere;
}
.cli-ref-hint {
  margin: 0;
  font-size: 12px;
  color: var(--ui-text-muted);
  overflow-wrap: anywhere;
}
@container (max-width: 560px) {
  .kv-clean-row,
  .kv-clean-row.is-align-top {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }
}
@media (pointer: coarse) {
  .kv-ops {
    gap: 6px;
  }
}
</style>
