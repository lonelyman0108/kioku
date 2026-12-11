<script setup lang="ts">
import {
  ALLOWED_REALMS_MAX,
  CREDENTIAL_DESCRIPTION_MAX,
  CREDENTIAL_FIELDS_MAX,
  CREDENTIAL_LABEL_MAX,
  normalizeSlugList,
  SCENE_TAGS_MAX,
  type ApiKeyView,
  type CredentialMeta,
  type UpdateCredentialRequest,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { confirmDiscard, DISCARD_EDIT, hasUnsavedChanges } from '../composables/unsavedChanges'
import {
  applyRevealedValuesToEditRows,
  buildCredentialUpdateFields,
  canKeyAccessCredential,
  partitionCredentialForEdit,
  sameCredentialRealms,
  sameCredentialTags,
  validateCredentialEditRows,
  type EditableCredentialFieldRow,
} from '../credentials'
import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import CredentialEditFields, { type CredentialFormFieldRow } from './CredentialEditFields.vue'
import CredentialSecretValueInput from './CredentialSecretValueInput.vue'
import CredentialSlugChips from './CredentialSlugChips.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import NoteLine from './ui/NoteLine.vue'
import SaveBar, { type SaveBarChange } from './ui/SaveBar.vue'
import SectionHeading from './ui/SectionHeading.vue'

type FormFieldRow = CredentialFormFieldRow

const props = withDefaults(
  defineProps<{
    credential: CredentialMeta
    hasMasterKey: boolean
    knownRealms: readonly string[]
    knownTags?: readonly string[]
    apiKeys: readonly ApiKeyView[]
    showBack?: boolean
    loadingFields: Readonly<Record<string, boolean>>
    loadFieldValue: (fieldName: string) => Promise<string | null>
  }>(),
  { knownTags: () => [], showBack: false },
)

const emit = defineEmits<{
  cancel: []
  saved: [credential: CredentialMeta]
  dirtyChange: [dirty: boolean]
}>()

const toast = useToast()

type CredSubKey = {
  [K in WebMessageKey]: K extends `credentials.${infer R}` ? R : never
}[WebMessageKey]
const ct = (k: CredSubKey, p?: Record<string, string | number>) => t(`credentials.${k}`, p)
const errMsg = (err: unknown, k: CredSubKey) => (err instanceof ApiError ? err.message : ct(k))

const formScopeOptions = computed<{ value: 'scoped' | 'unscoped'; label: string }[]>(() => [
  { value: 'scoped', label: ct('scope.scoped') },
  { value: 'unscoped', label: ct('realm.unscoped') },
])

let nextRowUid = 1
const makeRowUid = () => `ef-${nextRowUid++}`
const toFormRow = (row: EditableCredentialFieldRow): FormFieldRow => {
  const isSecret = (row.secret ?? row.existingSecret ?? true) !== false
  return {
    ...row,
    secret: isSecret,
    uid: makeRowUid(),
    isMultiline: Boolean(row.existingMultiline) || row.value.includes('\n'),
    showPlain: !row.existingUnloaded && !isSecret,
  }
}

const form = reactive({
  label: '',
  slug: '',
  description: '',
  tags: [] as string[],
  primaryField: 'value',
  scopeMode: 'unscoped' as 'scoped' | 'unscoped',
  allowedRealms: [] as string[],
})

const urlRow = ref<FormFieldRow | null>(null)
const usernameRow = ref<FormFieldRow | null>(null)
const primaryRow = ref<FormFieldRow>(
  toFormRow({
    name: 'value',
    existingKey: 'value',
    existingUnloaded: true,
    originalValue: null,
    value: '',
  }),
)
const extraRows = ref<FormFieldRow[]>([])
const primaryRowUid = ref<string | null>(null)
const tagChipsRef = ref<InstanceType<typeof CredentialSlugChips> | null>(null)
const realmChipsRef = ref<InstanceType<typeof CredentialSlugChips> | null>(null)
const formSaving = ref(false)
const formError = ref<string | null>(null)
const externalUpdateNotice = ref(false)

const allEditRows = computed<FormFieldRow[]>(() => {
  const list: FormFieldRow[] = []
  if (urlRow.value) list.push(urlRow.value)
  if (usernameRow.value) list.push(usernameRow.value)
  list.push(primaryRow.value)
  list.push(...extraRows.value)
  return list
})

watch(
  () => form.scopeMode,
  (mode) => {
    if (mode !== 'scoped') realmChipsRef.value?.reset()
  },
)

function clearSensitiveValues(dropRows = false) {
  for (const row of allEditRows.value) {
    row.value = ''
    row.originalValue = null
    row.showPlain = false
  }
  if (dropRows) {
    urlRow.value = null
    usernameRow.value = null
    extraRows.value = []
  }
}

function initFromCredential(cred: CredentialMeta) {
  clearSensitiveValues(true)
  Object.assign(form, {
    label: cred.label,
    slug: cred.slug,
    description: cred.description ?? '',
    tags: [...cred.tags],
    primaryField: cred.primaryField,
    scopeMode: cred.allowedRealms !== null ? 'scoped' : 'unscoped',
    allowedRealms: [...(cred.allowedRealms ?? [])],
  })
  tagChipsRef.value?.reset()
  realmChipsRef.value?.reset()
  formError.value = null
  externalUpdateNotice.value = false

  const part = partitionCredentialForEdit(cred)
  urlRow.value = part.urlRow ? toFormRow(part.urlRow) : null
  usernameRow.value = part.usernameRow ? toFormRow(part.usernameRow) : null
  primaryRow.value = toFormRow(part.primaryRow)
  extraRows.value = part.extraRows.map(toFormRow)
  primaryRowUid.value = primaryRow.value.uid
}

const hasUnloadedRows = computed(() =>
  allEditRows.value.some((row) => row.existingKey && row.existingUnloaded && !row.value),
)

const isAnyFieldLoading = computed(() => Object.keys(props.loadingFields).length > 0)

async function loadRowValue(row: FormFieldRow) {
  const key = row.existingKey
  if (!key || !row.existingUnloaded || !props.hasMasterKey || props.loadingFields[key]) return
  formError.value = null
  try {
    const val = await props.loadFieldValue(key)
    if (val === null) return
    applyRevealedValuesToEditRows([row], { [key]: val })
    if (row.value.includes('\n')) row.isMultiline = true
    row.showPlain = true
  } catch (err) {
    formError.value = errMsg(err, 'error.loadSecretFailed')
  }
}

const activeFieldSlotCount = computed(
  () =>
    allEditRows.value.filter((r) => r.existingKey || !r.optional || r.value.trim().length > 0)
      .length,
)

function addExtraField() {
  if (activeFieldSlotCount.value < CREDENTIAL_FIELDS_MAX) {
    extraRows.value.push(
      toFormRow({
        name: '',
        existingKey: null,
        existingUnloaded: false,
        originalValue: null,
        value: '',
        secret: true,
      }),
    )
  }
}

const isClearedExistingRow = (row: FormFieldRow) => {
  const isPlain = (row.secret ?? row.existingSecret ?? true) === false
  const val = isPlain ? row.value.trim() : row.value
  return Boolean(row.existingKey && !row.existingUnloaded && !val.length)
}

const isRowEligiblePrimary = (row: FormFieldRow) =>
  !isClearedExistingRow(row) && Boolean(row.name.trim())

function removeExtraField(uid: string) {
  const target = extraRows.value.find((r) => r.uid === uid)
  extraRows.value = extraRows.value.filter((r) => r.uid !== uid)
  if (target && target.uid === primaryRowUid.value) {
    primaryRowUid.value = primaryRow.value.uid
    form.primaryField = primaryRow.value.name.trim().toLowerCase()
  }
}

const effectivePrimaryRow = computed<FormFieldRow | null>(() => {
  const candidates = [primaryRow.value, ...extraRows.value].filter(isRowEligiblePrimary)
  if (!candidates.length) return allEditRows.value.find(isRowEligiblePrimary) ?? null
  if (primaryRowUid.value) {
    const byUid = candidates.find((r) => r.uid === primaryRowUid.value)
    if (byUid) return byUid
  }
  const requested = form.primaryField.trim().toLowerCase()
  if (requested) {
    const byName = candidates.find((r) => r.name.trim().toLowerCase() === requested)
    if (byName) return byName
  }
  return candidates[0]!
})

const effectivePrimaryField = computed(
  () => effectivePrimaryRow.value?.name.trim().toLowerCase() ?? '',
)

const isPrimaryExtraRow = (row: FormFieldRow) => effectivePrimaryRow.value?.uid === row.uid

function setPrimaryExtraRow(row: FormFieldRow) {
  if (!isRowEligiblePrimary(row)) return
  primaryRowUid.value = row.uid
  form.primaryField = row.name.trim().toLowerCase()
}

const primaryPlaceholder = computed(() =>
  primaryRow.value.existingUnloaded
    ? ct('form.fieldKeepExistingPlaceholder')
    : ct('form.fieldClearRemovesPlaceholder'),
)

const urlPlaceholder = computed(() => {
  if (!urlRow.value) return ct('form.urlPlaceholder')
  if (urlRow.value.existingUnloaded) return ct('form.fieldKeepExistingPlaceholder')
  return urlRow.value.existingKey
    ? ct('form.fieldClearRemovesPlaceholder')
    : ct('form.urlPlaceholder')
})

const usernamePlaceholder = computed(() => {
  if (!usernameRow.value) return ct('form.usernamePlaceholder')
  if (usernameRow.value.existingUnloaded) return ct('form.fieldKeepExistingPlaceholder')
  return usernameRow.value.existingKey
    ? ct('form.fieldClearRemovesPlaceholder')
    : ct('form.usernamePlaceholder')
})

const formRealmsValue = computed(() =>
  form.scopeMode === 'scoped' ? normalizeSlugList(form.allowedRealms) : null,
)
const formTagsValue = computed(() => normalizeSlugList(form.tags))
const formMatchedKeyCount = computed(
  () =>
    props.apiKeys.filter((k) => canKeyAccessCredential(k, { allowedRealms: formRealmsValue.value }))
      .length,
)
const formScopeHint = computed(() => {
  const count = formMatchedKeyCount.value
  if (form.scopeMode !== 'scoped') return ct('scope.formUnscopedHint', { count })
  const realms = form.allowedRealms.length
    ? form.allowedRealms.join(ct('listSep'))
    : ct('scope.selectedRealmsPlaceholder')
  return count === 1
    ? ct('scope.formScopedHintOne', { realms })
    : ct('scope.formScopedHintMany', { realms, count })
})

const editUpdatePlan = computed(() =>
  buildCredentialUpdateFields(props.credential, allEditRows.value, effectivePrimaryField.value),
)

const editDirtyChanges = computed<SaveBarChange[]>(() => {
  const cred = props.credential
  const plan = editUpdatePlan.value
  const list: SaveBarChange[] = []
  const push = (label: CredSubKey, before: string, after: string) =>
    list.push({ label: ct(label), before, after })
  const unset = ct('diff.unset')
  const cleared = ct('diff.cleared')

  const nextLabel = form.label.trim()
  if (nextLabel !== cred.label) push('form.nameLabel', cred.label || unset, nextLabel || cleared)
  const nextDesc = form.description.trim()
  const prevDesc = cred.description?.trim() ?? ''
  if (nextDesc !== prevDesc) push('form.descriptionLabel', prevDesc || unset, nextDesc || cleared)
  if (!sameCredentialTags(formTagsValue.value, cred.tags)) {
    push(
      'form.tagsLabel',
      cred.tags.length ? cred.tags.join(ct('listSep')) : unset,
      formTagsValue.value.length ? formTagsValue.value.join(ct('listSep')) : cleared,
    )
  }
  if (!sameCredentialRealms(formRealmsValue.value, cred.allowedRealms)) {
    const scopeText = (v: string[] | null) =>
      v === null ? ct('realm.unscoped') : v.length ? v.join(ct('listSep')) : ct('realm.empty')
    push('scope.heading', scopeText(cred.allowedRealms), scopeText(formRealmsValue.value))
  }
  if (plan.primaryField !== cred.primaryField) {
    push('diff.primaryField', cred.primaryField, plan.primaryField)
  }
  if (plan.touchedFieldCount > 0) {
    const fc = cred.fieldMeta.length
    const tc = plan.touchedFieldCount
    push(
      'form.fieldsHeading',
      fc === 1 ? ct('diff.fieldCountOne') : ct('diff.fieldCountMany', { count: fc }),
      tc === 1 ? ct('diff.touchedCountOne') : ct('diff.touchedCountMany', { count: tc }),
    )
  }
  return list
})

const isEditDirty = computed(() => editDirtyChanges.value.length > 0)
watch(isEditDirty, (dirty) => emit('dirtyChange', dirty), { immediate: true })

const formValidationProblem = computed(() => {
  if (!props.hasMasterKey) return ct('validation.noMasterKeySave')
  if (!form.label.trim()) return ct('validation.labelRequired')
  if (form.scopeMode === 'scoped' && !form.allowedRealms.length) {
    return ct('validation.realmRequired')
  }
  return validateCredentialEditRows(allEditRows.value)
})

async function submitForm() {
  if (formSaving.value || isAnyFieldLoading.value) return
  if (tagChipsRef.value && !tagChipsRef.value.commitPending()) {
    formError.value = tagChipsRef.value.error ?? null
    return
  }
  if (form.scopeMode === 'scoped' && realmChipsRef.value && !realmChipsRef.value.commitPending()) {
    formError.value = realmChipsRef.value.error ?? null
    return
  }
  if (formValidationProblem.value || editDirtyChanges.value.length === 0) return
  const plan = editUpdatePlan.value
  formSaving.value = true
  formError.value = null

  try {
    const payload: UpdateCredentialRequest = {
      label: form.label.trim(),
      description: form.description.trim() || null,
      primaryField: plan.primaryField,
      fieldMeta: plan.fieldMeta,
      tags: formTagsValue.value,
      allowedRealms: formRealmsValue.value,
      ...(Object.keys(plan.fieldsToSet).length ? { fields: plan.fieldsToSet } : {}),
      ...(plan.removeFields.length ? { removeFields: plan.removeFields } : {}),
    }

    const updated = await api.updateCredential(props.credential.id, payload)
    clearSensitiveValues(true)
    externalUpdateNotice.value = false
    hasUnsavedChanges.value = false
    toast.add({ title: ct('toast.updated', { slug: updated.slug }), color: 'success' })
    emit('saved', updated)
  } catch (err) {
    formError.value = errMsg(err, 'error.saveFailed')
  } finally {
    formSaving.value = false
  }
}

function reloadLatestForEdit() {
  externalUpdateNotice.value = false
  initFromCredential(props.credential)
}

async function requestCancelForm() {
  if (formSaving.value) return
  if (isEditDirty.value && !(await confirmDiscard(DISCARD_EDIT))) return
  if (formSaving.value) return
  externalUpdateNotice.value = false
  clearSensitiveValues(true)
  emit('cancel')
}

watch(
  () => [props.credential.id, props.credential.updatedAt] as const,
  ([nextId, nextUpdatedAt], prev) => {
    const [prevId, prevUpdatedAt] = prev ?? []
    if (prevId === nextId) {
      if (prevUpdatedAt === nextUpdatedAt) return
      if (isEditDirty.value || externalUpdateNotice.value) {
        externalUpdateNotice.value = true
        return
      }
    }
    initFromCredential(props.credential)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  clearSensitiveValues(true)
})

defineExpose({ isDirty: () => isEditDirty.value, requestCancelForm })
</script>

<template>
  <article class="k-pane editor-pane is-single-col is-editing">
    <div v-if="showBack" class="k-mobile-back mobile-back-bar">
      <UButton
        size="sm"
        color="neutral"
        variant="ghost"
        :icon="icons.cancel"
        :disabled="formSaving"
        class="shrink-0 whitespace-nowrap"
        @click="requestCancelForm"
      >
        {{ ct('action.exitEdit') }}
      </UButton>
      <span class="k-truncate mobile-bar-title">
        {{ ct('form.mobileEditTitle', { slug: credential.slug }) }}
      </span>
    </div>

    <header class="k-pane-head editor-head">
      <div class="head-main">
        <div class="head-identity">
          <div class="head-title-row">
            <h1>{{ ct('form.editTitle', { slug: credential.slug }) }}</h1>
          </div>
          <div class="head-status-line">
            <span class="min-w-0 wrap-anywhere">
              {{ ct('form.slugImmutableBefore')
              }}<code class="font-mono text-xs wrap-anywhere" :title="credential.slug">{{
                credential.slug
              }}</code
              >{{ ct('form.slugImmutableAfter') }}
            </span>
          </div>
        </div>

        <div class="head-actions">
          <UButton
            size="sm"
            color="neutral"
            variant="outline"
            :icon="icons.cancel"
            :disabled="formSaving"
            @click="requestCancelForm"
          >
            {{ ct('action.exitEdit') }}
          </UButton>
        </div>
      </div>
    </header>

    <div class="k-pane-scroll editor-scroll is-editing">
      <div class="form-stack">
        <NoteLine v-if="!hasMasterKey" tone="warning">{{ ct('form.noMasterKey') }}</NoteLine>

        <NoteLine v-if="externalUpdateNotice" tone="warning" flush>
          {{ ct('form.externalUpdateNotice') }}
          <template #actions>
            <UButton
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.refresh"
              :disabled="formSaving"
              @click="reloadLatestForEdit"
            >
              {{ ct('form.reloadLatest') }}
            </UButton>
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              :icon="icons.cancel"
              :disabled="formSaving"
              @click="externalUpdateNotice = false"
            >
              {{ ct('form.dismissNotice') }}
            </UButton>
          </template>
        </NoteLine>

        <section class="k-section" :aria-label="ct('form.basicHeading')">
          <SectionHeading :title="ct('form.basicHeading')" :icon="icons.keys" />

          <div class="form-row-2">
            <UFormField :label="ct('form.nameLabel')" required>
              <UInput
                v-model="form.label"
                :maxlength="CREDENTIAL_LABEL_MAX"
                :placeholder="ct('form.namePlaceholder')"
                class="w-full"
              />
            </UFormField>

            <UFormField :label="ct('form.slugLabel')">
              <UInput :model-value="form.slug" disabled class="w-full font-mono" />
            </UFormField>
          </div>

          <div v-if="urlRow || usernameRow" class="form-row-2">
            <UFormField v-if="urlRow" :label="ct('form.urlLabel')">
              <UTextarea
                v-if="urlRow.isMultiline || urlRow.value.includes('\n')"
                v-model="urlRow.value"
                :rows="2"
                autoresize
                :maxrows="6"
                :placeholder="urlPlaceholder"
                class="w-full font-mono"
                autocomplete="off"
                spellcheck="false"
              />
              <UInput
                v-else
                v-model="urlRow.value"
                :placeholder="urlPlaceholder"
                class="w-full font-mono"
                autocomplete="off"
                spellcheck="false"
              />
            </UFormField>

            <UFormField v-if="usernameRow" :label="ct('form.usernameLabel')">
              <UInput
                v-model="usernameRow.value"
                :placeholder="usernamePlaceholder"
                class="w-full font-mono"
                autocomplete="off"
                spellcheck="false"
              />
            </UFormField>
          </div>

          <UFormField
            :label="ct('form.primaryValueLabel')"
            :hint="ct('form.primaryKeyHint', { name: primaryRow.name })"
          >
            <CredentialSecretValueInput
              v-model="primaryRow.value"
              v-model:is-multiline="primaryRow.isMultiline"
              v-model:show-plain="primaryRow.showPlain"
              size="md"
              :placeholder="primaryPlaceholder"
              :input-aria-label="ct('form.fieldValueAria', { field: primaryRow.name })"
              :unloaded="primaryRow.existingUnloaded"
              :can-load-unloaded="hasMasterKey && primaryRow.existingUnloaded"
              :loading-unloaded="
                Boolean(primaryRow.existingKey && loadingFields[primaryRow.existingKey])
              "
              @request-load="loadRowValue(primaryRow)"
            />
          </UFormField>

          <p class="text-xs text-muted">
            {{
              hasUnloadedRows && hasMasterKey
                ? ct('form.editSecretHint')
                : ct('form.editSecretLoadedHint')
            }}
          </p>
        </section>

        <section class="k-section" :aria-label="ct('form.extraFieldsHeading')">
          <SectionHeading :title="ct('form.extraFieldsHeading')" :icon="icons.layers">
            <template #actions>
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                :icon="icons.add"
                :disabled="activeFieldSlotCount >= CREDENTIAL_FIELDS_MAX"
                @click="addExtraField"
              >
                {{ ct('form.addField') }}
              </UButton>
            </template>
          </SectionHeading>

          <template v-if="extraRows.length">
            <CredentialEditFields
              :rows="extraRows"
              allow-remove-last
              :can-load-field="hasMasterKey"
              :loading-fields="loadingFields"
              :is-primary-row="isPrimaryExtraRow"
              :is-row-eligible-primary="isRowEligiblePrimary"
              @load-field="loadRowValue"
              @set-primary="setPrimaryExtraRow"
              @remove="removeExtraField"
            />
            <p class="text-xs text-muted">{{ ct('form.extraFieldsSecretHint') }}</p>
          </template>
          <p v-else class="text-xs text-muted">{{ ct('form.extraFieldsEmptyHint') }}</p>
        </section>

        <section class="k-section" :aria-label="ct('form.descriptionLabel')">
          <SectionHeading :title="ct('form.descriptionLabel')" :icon="icons.file" />

          <UFormField :help="ct('form.descriptionHelp')">
            <UInput
              v-model="form.description"
              :maxlength="CREDENTIAL_DESCRIPTION_MAX"
              :placeholder="ct('form.descriptionPlaceholder')"
              :aria-label="ct('form.descriptionLabel')"
              class="w-full"
            />
          </UFormField>

          <UFormField :label="ct('form.tagsLabel')" :help="ct('form.tagsHelp')">
            <CredentialSlugChips
              ref="tagChipsRef"
              v-model="form.tags"
              :known-choices="knownTags"
              :icon="icons.topic"
              :placeholder="ct('form.addTagPlaceholder')"
              :input-aria-label="ct('form.customTagAria')"
              :add-label="ct('action.add')"
              :invalid-fallback="ct('validation.realmInvalid')"
              :max-error-message="ct('validation.tagsMax', { max: SCENE_TAGS_MAX })"
            />
          </UFormField>
        </section>

        <section class="k-section" :aria-label="ct('scope.heading')">
          <SectionHeading :title="ct('scope.heading')" :icon="icons.sliders" />

          <div class="scope-editor-row">
            <SegmentedChoice
              v-model="form.scopeMode"
              :items="formScopeOptions"
              :label="ct('scope.policyLabel')"
            />
            <CredentialSlugChips
              v-if="form.scopeMode === 'scoped'"
              ref="realmChipsRef"
              v-model="form.allowedRealms"
              :known-choices="knownRealms"
              :icon="icons.realm"
              :max="ALLOWED_REALMS_MAX"
              :placeholder="ct('scope.addRealmPlaceholder')"
              :input-aria-label="ct('scope.customRealmAria')"
              :add-label="ct('action.add')"
              :invalid-fallback="ct('validation.realmInvalid')"
              :max-error-message="ct('validation.realmsMax', { max: ALLOWED_REALMS_MAX })"
            />
          </div>

          <p class="text-xs text-muted tabular-nums">{{ formScopeHint }}</p>
        </section>

        <NoteLine v-if="formError" tone="error" flush>{{ formError }}</NoteLine>

        <SaveBar
          :count="editDirtyChanges.length"
          :saving="formSaving"
          :problem="formValidationProblem"
          :changes="editDirtyChanges"
          always-show
          submit-type="button"
          :discard-label="ct('action.discard')"
          :save-label="ct('action.saveChanges')"
          @discard="requestCancelForm"
          @save="submitForm"
        />
      </div>
    </div>
  </article>
</template>

<style scoped>
.editor-pane.is-single-col {
  --canvas-max: 880px;
}
.mobile-bar-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.head-main {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 16px;
  width: 100%;
  max-width: var(--canvas-max);
  margin-inline: auto;
}
.head-identity {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1 1 20rem;
}
.head-title-row,
.head-status-line,
.head-actions,
.scope-editor-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  min-width: 0;
}
.head-title-row {
  gap: 8px;
}
.head-title-row h1 {
  font-size: 22px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
.head-status-line {
  gap: 4px 12px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}
.head-actions {
  gap: 6px;
}
.editor-scroll {
  container-type: inline-size;
}
.editor-scroll.is-editing {
  padding-bottom: 0;
}
.form-stack {
  display: flex;
  flex-direction: column;
  gap: 20px;
  width: 100%;
  max-width: var(--canvas-max);
  margin-inline: auto;
}
.form-row-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.scope-editor-row {
  gap: 10px;
}
@container (max-width: 560px) {
  .form-row-2 {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }
}
@media (max-width: 767.98px) {
  .editor-pane {
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
  }
  .mobile-back-bar {
    position: sticky;
    top: 0;
    z-index: 20;
    padding: 6px 10px;
  }
  .head-title-row h1 {
    font-size: 19px;
  }
  .head-actions,
  .editor-pane.is-editing .editor-head {
    display: none;
  }
  .editor-scroll {
    flex: none;
    overflow: visible;
    padding: 12px 14px 20px;
  }
  .editor-scroll.is-editing {
    padding-bottom: 0;
  }
}
</style>
