<script lang="ts">
import type {
  CredentialContentReplacement,
  CredentialMeta,
  ExtractCredentialResponse,
} from '@kioku/contracts'

export type TypedCredentialSubmitIntent = 'saveOnly' | 'saveAndNext'

export interface TypedCredentialCaptureCompletedPayload {
  credential: CredentialMeta
  response?: ExtractCredentialResponse
  replacements: CredentialContentReplacement[]
  replacedContent: string
  warningIndex?: number
  intent: TypedCredentialSubmitIntent
}
</script>

<script setup lang="ts">
import {
  CREDENTIAL_DESCRIPTION_MAX,
  CREDENTIAL_FIELDS_MAX,
  CREDENTIAL_LABEL_MAX,
  getCredentialFieldLabel,
  localizeContractMessage,
  locateSecretWarningInContent,
  normalizeSlugList,
  type CredentialKind,
  type CredentialListResponse,
  type CredentialReplacementPlan,
  type DreamSecretWarning,
  type ExtractCredentialMode,
  type ExtractCredentialRequest,
  type SecretReplacementMode,
  type StructuredSecretFinding,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQueryClient } from '@tanstack/vue-query'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { collectKnownRealms, dedupeSlug, deriveCredentialSlug } from '../credentials'
import { activeLocale, t } from '../i18n'
import { icons } from '../icons'
import { isImeComposing } from '../keyboard'
import { credentialFieldLabel } from '../labels'
import {
  recommendCredentialAction,
  type CredentialActionRecommendation,
} from '../utils/credentialRecommend'
import {
  buildTargetCredentialOptions,
  formatCaptureFootStatus,
  formatExistingMetaSummary,
  parseCustomRealmInput,
  persistTypedCredentialCapture,
  SLOT_CHOICE_NEW,
  upsertCredentialListCache,
} from './credentialCaptureShared'
import SegmentedChoice from './SegmentedChoice.vue'
import {
  buildInitialCaptureDraft,
  buildTypedCaptureReplacementPlan,
  canToggleCaptureReplacementMode,
  collectIncludedFieldEntries,
  computeCaptureWriteSummary,
  extractContextExcerpt,
  mergeUpdatedFieldMeta,
  reconcileAssignRowsForTarget,
  selectRowSlot,
  setRowIncluded,
  splitPlaceholderSegments,
  validateTypedCaptureDraft,
  type CaptureAssignRow,
} from './typedCredentialCaptureModel'
import TypedCredentialFieldsList from './TypedCredentialFieldsList.vue'
import TypedCredentialPreview from './TypedCredentialPreview.vue'
import NoteLine from './ui/NoteLine.vue'

const props = withDefaults(
  defineProps<{
    open: boolean
    finding?: StructuredSecretFinding | null
    warning?: DreamSecretWarning | null
    warningIndex?: number
    sourceContent: string
    sourceTitle?: string
    sourceRealms?: readonly string[]
    existingCredentials: readonly CredentialMeta[]
    recommendation?: CredentialActionRecommendation | null
    queueTotal?: number
    queueIndex?: number
    hasNext?: boolean
    hasMasterKey: boolean
    targetShortId?: string
    expectedVersion?: number
    submitHandler?: (payload: ExtractCredentialRequest) => Promise<ExtractCredentialResponse>
  }>(),
  {
    finding: null,
    warning: null,
    warningIndex: undefined,
    sourceTitle: '',
    sourceRealms: undefined,
    recommendation: null,
    queueTotal: 0,
    queueIndex: 0,
    hasNext: false,
    targetShortId: undefined,
    expectedVersion: undefined,
    submitHandler: undefined,
  },
)

const emit = defineEmits<{
  'update:open': [value: boolean]
  completed: [payload: TypedCredentialCaptureCompletedPayload]
}>()

const toast = useToast()
let queryClient: ReturnType<typeof useQueryClient> | null = null
try {
  queryClient = useQueryClient()
} catch {
  queryClient = null
}

let nextRowUid = 1
const makeRowUid = () => `tf-${nextRowUid++}`

const modeOptions = computed<{ value: ExtractCredentialMode; label: string }[]>(() => [
  { value: 'create', label: t('credentials.capture.modeNew') },
  { value: 'update', label: t('organize.extract.modePutExisting') },
])
const scopeOptions = computed<{ value: 'scoped' | 'unscoped'; label: string }[]>(() => [
  { value: 'scoped', label: t('credentials.scope.scoped') },
  { value: 'unscoped', label: t('credentials.realm.unscoped') },
])

const baseFinding = computed<StructuredSecretFinding | null>(() => {
  if (props.finding) return props.finding
  if (props.warning && props.sourceContent.trim()) {
    return locateSecretWarningInContent(props.sourceContent, props.warning)
  }
  return null
})
const effectiveRecommendation = computed<CredentialActionRecommendation>(
  () =>
    props.recommendation ??
    recommendCredentialAction({
      finding: baseFinding.value,
      warning: props.warning,
      sourceContent: props.sourceContent,
      sourceTitle: props.sourceTitle,
      sourceRealms: props.sourceRealms,
      existingCredentials: props.existingCredentials,
    }),
)
const hintKind = computed<CredentialKind>(
  () => baseFinding.value?.credentialKind ?? props.warning?.credentialKind ?? 'secret',
)
const canUseWholeBlock = computed(() =>
  Boolean(baseFinding.value && baseFinding.value.blockEnd > baseFinding.value.blockStart),
)

// 明文状态仅保留在组件局部 ref 中，关闭弹窗或卸载时立即清空
const form = reactive({
  mode: 'create' as ExtractCredentialMode,
  label: '',
  slug: '',
  slugTouched: false,
  description: '',
  targetCredentialId: '',
  scopeMode: 'unscoped' as 'scoped' | 'unscoped',
  scopeTouched: false,
  allowedRealms: [] as string[],
  replacementMode: 'secret_only' as SecretReplacementMode,
})
const fieldRows = ref<CaptureAssignRow[]>([])
const showDescription = ref(false)
const manualReplaceText = ref('')
const customRealm = ref('')
const customRealmError = ref<string | null>(null)
const submittingIntent = ref<TypedCredentialSubmitIntent | null>(null)
const saving = computed(() => submittingIntent.value !== null)
const error = ref<string | null>(null)
let hydrating = false

const existingSlugs = computed(() => props.existingCredentials.map((c) => c.slug))
const knownRealms = computed(() =>
  collectKnownRealms(props.existingCredentials, [], props.sourceRealms ?? []),
)
const realmChoices = computed(() =>
  normalizeSlugList([...knownRealms.value, ...form.allowedRealms]),
)
const targetCredential = computed(
  () => props.existingCredentials.find((c) => c.id === form.targetCredentialId) ?? null,
)
const targetCredentialOptions = computed(() =>
  buildTargetCredentialOptions(props.existingCredentials),
)
const existingMetaSummary = computed(() =>
  formatExistingMetaSummary(targetCredential.value?.fieldMeta ?? []),
)
const modeHint = computed(() => {
  if (form.mode === 'create') return t('credentials.typedCapture.modeHintCreate')
  const rec = effectiveRecommendation.value
  if (rec.mode === 'update' && rec.credential && form.targetCredentialId === rec.credential.id) {
    return t('credentials.typedCapture.modeHintRecommended')
  }
  return t('credentials.typedCapture.modeHintUpdate')
})
const remainingCount = computed(() => Math.max(1, props.queueTotal - props.queueIndex - 1))

function localizedFieldLabel(fieldName: string): string {
  const loc = getCredentialFieldLabel(hintKind.value, fieldName, activeLocale.value)
  return loc !== fieldName ? loc : credentialFieldLabel(hintKind.value, fieldName)
}

function clearSensitiveState() {
  for (const row of fieldRows.value) {
    row.value = ''
    row.revealed = false
  }
  fieldRows.value = []
  showDescription.value = false
  manualReplaceText.value = ''
  form.description = ''
  customRealm.value = ''
  customRealmError.value = null
  error.value = null
}

function hydrateDraft() {
  hydrating = true
  try {
    clearSensitiveState()
    const initial = buildInitialCaptureDraft({
      finding: baseFinding.value,
      warning: props.warning,
      sourceTitle: props.sourceTitle,
      sourceRealms: props.sourceRealms,
      existingCredentials: props.existingCredentials,
      recommendation: effectiveRecommendation.value,
      makeUid: makeRowUid,
      resolveLabel: localizedFieldLabel,
    })
    Object.assign(form, initial.form)
    fieldRows.value = initial.rows
  } finally {
    hydrating = false
  }
}

watch(
  [() => props.open, () => props.finding, () => props.warning, () => props.queueIndex],
  ([visible]) => (visible ? hydrateDraft() : clearSensitiveState()),
  { immediate: true },
)
watch(
  [() => form.mode, () => form.targetCredentialId],
  () => {
    if (!props.open || hydrating) return
    reconcileAssignRowsForTarget(fieldRows.value, form.mode, targetCredential.value)
  },
  { flush: 'sync' },
)
watch(
  () => props.sourceRealms,
  (next) => {
    if (!props.open || form.scopeTouched || next === undefined) return
    const inherited = normalizeSlugList(next)
    form.allowedRealms = inherited
    form.scopeMode = inherited.length > 0 ? 'scoped' : 'unscoped'
  },
)
watch(customRealm, () => {
  customRealmError.value = null
})
watch(
  () => form.scopeMode,
  (mode) => {
    if (mode !== 'scoped') customRealmError.value = null
  },
)
onBeforeUnmount(clearSensitiveState)

function onLabelInput(val: string) {
  form.label = val
  if (!form.slugTouched) form.slug = dedupeSlug(deriveCredentialSlug(val), existingSlugs.value)
}

function onSlugInput(val: string) {
  form.slug = val
  form.slugTouched = val.trim().length > 0
}

function addExtraField() {
  if (fieldRows.value.length >= CREDENTIAL_FIELDS_MAX) return
  fieldRows.value.push({
    uid: makeRowUid(),
    sourceField: null,
    sourceFields: [],
    include: true,
    slotChoice: SLOT_CHOICE_NEW,
    targetField: '',
    displayLabel: '',
    secret: true,
    multiline: false,
    value: '',
    revealed: false,
  })
}

function removeField(uid: string) {
  if (fieldRows.value.length <= 1) return
  const target = fieldRows.value.find((r) => r.uid === uid)
  if (target) {
    target.value = ''
    target.revealed = false
  }
  fieldRows.value = fieldRows.value.filter((r) => r.uid !== uid)
}

function toggleIncludeRow(uid: string, checked: boolean) {
  const row = fieldRows.value.find((r) => r.uid === uid)
  if (row) setRowIncluded(row, checked, form.mode, targetCredential.value)
}

function onSelectRowSlot(row: CaptureAssignRow, slot: string) {
  selectRowSlot(row, slot, targetCredential.value)
}

function onScopeModeChange(mode: 'scoped' | 'unscoped') {
  form.scopeMode = mode
  form.scopeTouched = true
}

function toggleRealm(realm: string) {
  form.scopeTouched = true
  form.allowedRealms = form.allowedRealms.includes(realm)
    ? form.allowedRealms.filter((r) => r !== realm)
    : normalizeSlugList([...form.allowedRealms, realm])
}

function addCustomRealm(): boolean {
  const result = parseCustomRealmInput(customRealm.value)
  if (!result.ok) {
    customRealmError.value = result.error
    return false
  }
  if (result.realm) {
    form.scopeTouched = true
    if (!form.allowedRealms.includes(result.realm)) {
      form.allowedRealms = normalizeSlugList([...form.allowedRealms, result.realm])
    }
  }
  customRealm.value = ''
  customRealmError.value = null
  return true
}

function onCustomRealmEnter(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  event.preventDefault()
  addCustomRealm()
}

const slugCollision = computed(() => {
  if (form.mode !== 'create') return null
  const clean = form.slug.trim().toLowerCase()
  return clean ? (props.existingCredentials.find((c) => c.slug === clean) ?? null) : null
})

function switchToPutExisting(cred: CredentialMeta) {
  form.mode = 'update'
  form.targetCredentialId = cred.id
  error.value = null
}

const includedFilledRows = computed(() =>
  fieldRows.value.filter((r) => r.include && r.targetField.trim().length > 0 && r.value.length > 0),
)
const effectiveSlug = computed(() =>
  form.mode === 'update' ? (targetCredential.value?.slug ?? '') : form.slug.trim().toLowerCase(),
)
const writeSummary = computed(() =>
  computeCaptureWriteSummary({
    mode: form.mode,
    effectiveSlug: effectiveSlug.value,
    rows: fieldRows.value,
    targetCredential: targetCredential.value,
  }),
)
const overwrittenFieldNames = computed(() => writeSummary.value.overwrites)
const footStatusText = computed(() => formatCaptureFootStatus(form.mode, writeSummary.value))

const showContextExcerpt = computed(() => {
  const f = baseFinding.value
  return !f || f.confidence === 'approximate' || f.secretSpans.length === 0
})
const contextExcerpt = computed(() =>
  extractContextExcerpt(
    props.sourceContent,
    baseFinding.value?.lineStart ?? props.warning?.lineStart,
    baseFinding.value?.lineEnd ?? props.warning?.lineEnd,
  ),
)

const planBaseArgs = computed(() => ({
  mode: form.mode,
  baseFinding: baseFinding.value,
  sourceContent: props.sourceContent,
  allRows: fieldRows.value,
  includedRows: includedFilledRows.value,
  targetCredential: targetCredential.value,
  manualReplaceText: manualReplaceText.value,
  effectiveSlug: effectiveSlug.value,
  fallbackLabel: form.label || t('credentials.typedCapture.title'),
}))
const secretOnlyPlan = computed<CredentialReplacementPlan | null>(() =>
  buildTypedCaptureReplacementPlan({ ...planBaseArgs.value, replacementMode: 'secret_only' }),
)
const wholeBlockPlan = computed<CredentialReplacementPlan | null>(() =>
  buildTypedCaptureReplacementPlan({ ...planBaseArgs.value, replacementMode: 'whole_block' }),
)
const canToggleReplaceMode = computed(() =>
  canToggleCaptureReplacementMode({
    secretOnlyPlan: secretOnlyPlan.value,
    wholeBlockPlan: wholeBlockPlan.value,
    showContextExcerpt: showContextExcerpt.value,
    canUseWholeBlock: canUseWholeBlock.value,
    currentMode: form.replacementMode,
  }),
)
const replacementPlan = computed<CredentialReplacementPlan | null>(() =>
  form.replacementMode === 'whole_block' ? wholeBlockPlan.value : secretOnlyPlan.value,
)
const previewAfterSegments = computed(() =>
  replacementPlan.value ? splitPlaceholderSegments(replacementPlan.value.previewAfter) : [],
)

const validationProblem = computed(() =>
  validateTypedCaptureDraft({
    hasMasterKey: props.hasMasterKey,
    mode: form.mode,
    slug: form.slug,
    label: form.label,
    scopeMode: form.scopeMode,
    allowedRealms: form.allowedRealms,
    slugCollision: slugCollision.value,
    targetCredential: targetCredential.value,
    rows: fieldRows.value,
    requireReplacement: Boolean(props.submitHandler),
    replacementCount: replacementPlan.value?.replacements.length ?? 0,
    localizeIssue: (issue, kind) =>
      issue
        ? localizeContractMessage(issue, activeLocale.value)
        : t(
            kind === 'slug'
              ? 'credentials.validation.slugInvalid'
              : 'credentials.validation.fieldKeyInvalid',
          ),
  }),
)

const submitLabel = computed(() =>
  (replacementPlan.value?.replacements.length ?? 0) > 0
    ? t('credentials.typedCapture.submitReplace')
    : t('credentials.typedCapture.submitSaveOnly'),
)

async function submit(intent: TypedCredentialSubmitIntent = 'saveOnly') {
  if (saving.value) return
  if (
    form.mode === 'create' &&
    form.scopeMode === 'scoped' &&
    customRealm.value.trim() &&
    !addCustomRealm()
  ) {
    error.value = customRealmError.value
    return
  }
  if (validationProblem.value) return

  submittingIntent.value = intent
  error.value = null
  try {
    const { fields, meta: enteredMeta } = collectIncludedFieldEntries(
      includedFilledRows.value,
      form.mode,
    )
    const replacements = replacementPlan.value?.replacements ?? []
    const finalMeta =
      form.mode === 'update' && targetCredential.value
        ? mergeUpdatedFieldMeta(targetCredential.value.fieldMeta, enteredMeta)
        : enteredMeta

    const { credential, response, replacedContent, toastTitle } =
      await persistTypedCredentialCapture({
        mode: form.mode,
        slug: form.slug,
        label: form.label,
        description: form.description,
        scopeMode: form.scopeMode,
        scopeTouched: form.scopeTouched,
        allowedRealms: form.allowedRealms,
        sourceRealms: props.sourceRealms,
        sourceContent: props.sourceContent,
        targetCredentialId: targetCredential.value?.id,
        fieldMeta: finalMeta,
        fields,
        replacements,
        warningIndex: props.warningIndex,
        targetShortId: props.targetShortId,
        expectedVersion: props.expectedVersion,
        submitHandler: props.submitHandler,
      })

    queryClient?.setQueryData<CredentialListResponse>(['credentials'], (old) =>
      upsertCredentialListCache(old, credential),
    )
    void queryClient?.invalidateQueries({ queryKey: ['credentials'] })
    toast.add({ title: toastTitle, color: 'success' })

    const continueNext = intent === 'saveAndNext' && props.hasNext && !response?.autoApplied
    clearSensitiveState()
    if (!continueNext) emit('update:open', false)
    emit('completed', {
      credential,
      ...(response ? { response } : {}),
      replacements,
      replacedContent,
      ...(props.warningIndex !== undefined ? { warningIndex: props.warningIndex } : {}),
      intent: continueNext ? 'saveAndNext' : 'saveOnly',
    })
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : t('credentials.error.saveFailed')
  } finally {
    submittingIntent.value = null
  }
}
</script>

<template>
  <UModal
    :open="open"
    :title="t('credentials.typedCapture.title')"
    :dismissible="!saving"
    :close="!saving"
    :ui="{
      content: 'w-[94vw] max-w-[1020px] sm:max-w-[1020px]',
      header: 'shrink-0',
      body: 'p-0 sm:p-0',
      footer: 'shrink-0',
    }"
    @update:open="(v) => !saving && emit('update:open', v)"
  >
    <template #title>
      <span class="k-modal-title">
        <UIcon :name="icons.shieldCheck" class="k-icon-16 k-icon-muted" aria-hidden="true" />
        <span>{{ t('credentials.typedCapture.title') }}</span>
        <span v-if="queueTotal > 1" class="k-tag is-neutral tabular-nums">
          {{
            t('credentials.typedCapture.queueProgress', {
              current: queueIndex + 1,
              total: queueTotal,
            })
          }}
        </span>
      </span>
    </template>

    <template #body>
      <div class="capture-split">
        <div class="capture-pane-form">
          <NoteLine v-if="!hasMasterKey" tone="warning" flush>
            {{ t('credentials.capture.noMasterKey') }}
          </NoteLine>

          <div v-if="existingCredentials.length > 0" class="mode-bar">
            <SegmentedChoice
              v-model="form.mode"
              :items="modeOptions"
              :label="t('credentials.capture.saveModeLabel')"
              compact
            />
            <span class="mode-hint">{{ modeHint }}</span>
          </div>

          <div v-if="form.mode === 'create'" class="meta-stack">
            <div class="grid gap-3 sm:grid-cols-2">
              <UFormField :label="t('credentials.typedCapture.nameLabel')" required>
                <UInput
                  :model-value="form.label"
                  size="xs"
                  :maxlength="CREDENTIAL_LABEL_MAX"
                  :placeholder="t('credentials.capture.namePlaceholder')"
                  class="w-full"
                  @update:model-value="(v) => onLabelInput(String(v ?? ''))"
                />
              </UFormField>
              <UFormField :label="t('credentials.typedCapture.slugLabel')" required>
                <UInput
                  :model-value="form.slug"
                  size="xs"
                  maxlength="64"
                  :placeholder="t('credentials.capture.slugPlaceholder')"
                  class="w-full font-mono"
                  autocomplete="off"
                  spellcheck="false"
                  @update:model-value="(v) => onSlugInput(String(v ?? ''))"
                />
              </UFormField>
            </div>

            <NoteLine v-if="slugCollision" tone="warning" flush>
              {{ t('credentials.capture.slugCollisionBefore')
              }}<code class="font-mono">{{ slugCollision.slug }}</code
              >{{ t('credentials.capture.slugCollisionAfter', { label: slugCollision.label }) }}
              <template #actions>
                <UButton
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.listPlus"
                  @click="switchToPutExisting(slugCollision)"
                >
                  {{ t('credentials.capture.putInThis') }}
                </UButton>
              </template>
            </NoteLine>

            <div class="realm-block">
              <div class="realm-row">
                <div class="realm-left">
                  <span class="realm-caption">{{ t('credentials.typedCapture.realmsLabel') }}</span>
                  <template v-if="form.scopeMode === 'scoped'">
                    <UButton
                      v-for="realm in realmChoices"
                      :key="realm"
                      type="button"
                      size="xs"
                      :color="form.allowedRealms.includes(realm) ? 'primary' : 'neutral'"
                      :variant="form.allowedRealms.includes(realm) ? 'solid' : 'outline'"
                      :aria-pressed="form.allowedRealms.includes(realm)"
                      class="font-mono"
                      @click="toggleRealm(realm)"
                    >
                      {{ realm }}
                    </UButton>
                    <div class="k-slug-add">
                      <UInput
                        v-model="customRealm"
                        size="xs"
                        :placeholder="t('credentials.scope.addRealmPlaceholder')"
                        :aria-label="t('credentials.scope.customRealmAria')"
                        :color="customRealmError ? 'error' : undefined"
                        class="custom-realm-input"
                        @keydown.enter="onCustomRealmEnter"
                        @blur="customRealm.trim() && addCustomRealm()"
                      />
                      <UButton
                        type="button"
                        size="xs"
                        color="neutral"
                        variant="outline"
                        :icon="icons.add"
                        :disabled="!customRealm.trim()"
                        class="shrink-0 whitespace-nowrap"
                        @click="addCustomRealm"
                      >
                        {{ t('credentials.action.add') }}
                      </UButton>
                    </div>
                  </template>
                  <span v-else class="k-tag is-neutral">{{ t('credentials.realm.unscoped') }}</span>
                </div>

                <SegmentedChoice
                  :model-value="form.scopeMode"
                  :items="scopeOptions"
                  :label="t('credentials.scope.policyLabel')"
                  compact
                  @update:model-value="(v) => onScopeModeChange(v as 'scoped' | 'unscoped')"
                />
              </div>
              <p v-if="customRealmError" class="text-xs text-error" role="alert">
                {{ customRealmError }}
              </p>
            </div>

            <div class="desc-section">
              <UButton
                v-if="!showDescription && !form.description"
                type="button"
                size="xs"
                color="neutral"
                variant="ghost"
                :icon="icons.add"
                @click="showDescription = true"
              >
                {{ t('organize.extract.addDescription') }}
              </UButton>
              <UFormField v-else :label="t('credentials.typedCapture.descriptionOptionalLabel')">
                <template #hint>
                  <UButton
                    v-if="!form.description"
                    type="button"
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    @click="showDescription = false"
                  >
                    {{ t('credentials.typedCapture.collapseDescription') }}
                  </UButton>
                </template>
                <UInput
                  v-model="form.description"
                  size="xs"
                  :maxlength="CREDENTIAL_DESCRIPTION_MAX"
                  :placeholder="t('credentials.typedCapture.descriptionPlaceholder')"
                  class="w-full"
                />
              </UFormField>
            </div>
          </div>

          <div v-else class="target-stack">
            <UFormField :label="t('credentials.capture.targetLabel')" required>
              <USelect
                v-model="form.targetCredentialId"
                :items="targetCredentialOptions"
                value-key="value"
                size="xs"
                class="w-full"
              />
            </UFormField>

            <div v-if="existingMetaSummary" class="existing-strip">
              <span class="existing-strip-label">{{
                t('organize.extract.existingFieldsPrefix')
              }}</span>
              <span class="existing-strip-fields font-mono">{{ existingMetaSummary }}</span>
            </div>
          </div>

          <TypedCredentialFieldsList
            :rows="fieldRows"
            :mode="form.mode"
            :existing-fields="targetCredential?.fieldMeta ?? []"
            @add-field="addExtraField"
            @remove-field="removeField"
            @toggle-include="toggleIncludeRow"
            @select-slot="onSelectRowSlot"
          />
        </div>

        <div class="capture-pane-preview">
          <TypedCredentialPreview
            :show-context-excerpt="showContextExcerpt"
            :context-excerpt="contextExcerpt"
            :can-toggle-replace-mode="canToggleReplaceMode"
            :can-use-whole-block="canUseWholeBlock"
            :replacement-mode="form.replacementMode"
            :manual-replace-text="manualReplaceText"
            :replacement-plan="replacementPlan"
            :preview-after-segments="previewAfterSegments"
            :write-summary="writeSummary"
            @update:replacement-mode="(v) => (form.replacementMode = v)"
            @update:manual-replace-text="(v) => (manualReplaceText = v)"
          />
        </div>
      </div>
    </template>

    <template #footer>
      <div class="foot-row">
        <p v-if="error" class="text-xs text-error foot-msg" role="alert">{{ error }}</p>
        <span v-else-if="validationProblem" class="text-xs text-muted foot-msg">{{
          validationProblem
        }}</span>
        <span
          v-else
          class="foot-status foot-msg tabular-nums"
          :class="{ 'is-warn': overwrittenFieldNames.length > 0 }"
        >
          <UIcon
            v-if="overwrittenFieldNames.length > 0"
            :name="icons.warning"
            class="k-icon-13"
            aria-hidden="true"
          />
          <span>{{ footStatusText }}</span>
        </span>
        <div class="foot-actions">
          <UButton
            type="button"
            color="neutral"
            variant="ghost"
            :disabled="saving"
            @click="emit('update:open', false)"
          >
            {{ t('common.cancel') }}
          </UButton>
          <template v-if="hasNext">
            <UButton
              type="button"
              color="neutral"
              variant="outline"
              :icon="icons.save"
              :loading="submittingIntent === 'saveOnly'"
              :disabled="saving || Boolean(validationProblem)"
              @click="submit('saveOnly')"
            >
              {{ t('credentials.typedCapture.submitSaveThisOnly') }}
            </UButton>
            <UButton
              type="button"
              :icon="icons.arrowRight"
              :loading="submittingIntent === 'saveAndNext'"
              :disabled="saving || Boolean(validationProblem)"
              @click="submit('saveAndNext')"
            >
              {{
                t('credentials.typedCapture.submitSaveAndNext', {
                  remaining: remainingCount,
                })
              }}
            </UButton>
          </template>
          <UButton
            v-else
            type="button"
            :icon="icons.check"
            :loading="saving"
            :disabled="saving || Boolean(validationProblem)"
            @click="submit('saveOnly')"
          >
            {{ submitLabel }}
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>

<style scoped>
.capture-split {
  display: flex;
  flex-direction: column;
  max-height: min(76dvh, 720px);
  overflow-y: auto;
}
.capture-pane-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 18px 20px;
  min-width: 0;
}
.capture-pane-preview {
  display: flex;
  flex-direction: column;
  padding: 18px 20px;
  border-top: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
  min-width: 0;
}
@media (min-width: 920px) {
  .capture-split {
    display: grid;
    grid-template-columns: minmax(0, 1.22fr) minmax(0, 0.88fr);
    grid-template-rows: minmax(0, 1fr);
    max-height: min(74vh, 660px);
    overflow: hidden;
  }
  .capture-pane-form,
  .capture-pane-preview {
    min-height: 0;
    max-height: min(74vh, 660px);
    overflow-y: auto;
  }
  .capture-pane-preview {
    border-top: 0;
    border-left: 1px solid var(--ui-border);
  }
}
.meta-stack,
.target-stack,
.realm-block {
  display: flex;
  flex-direction: column;
}
.meta-stack {
  gap: 12px;
}
.target-stack {
  gap: 8px;
}
.realm-block {
  gap: 4px;
}
.mode-bar,
.realm-row,
.foot-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
}
.mode-bar {
  gap: 8px 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--ui-border-muted);
}
.mode-hint {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.realm-row {
  gap: 8px 10px;
}
.realm-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.realm-caption {
  font-size: 12px;
  color: var(--ui-text-muted);
  margin-right: 2px;
}
.custom-realm-input {
  width: 8rem;
  max-width: 100%;
}
.existing-strip {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 7px 10px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
  font-size: 12px;
  color: var(--ui-text-muted);
}
.existing-strip-label {
  flex: none;
}
.existing-strip-fields {
  color: var(--ui-text-toned);
  overflow-wrap: anywhere;
}
.foot-row {
  gap: 8px;
  width: 100%;
}
.foot-msg {
  min-width: 0;
  flex: 1 1 12rem;
}
.foot-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.foot-status.is-warn {
  color: var(--ui-warning);
  font-weight: 500;
}
.foot-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
</style>
