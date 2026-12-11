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
import { useCopy } from '../composables/useCopy'
import { confirmDiscard, DISCARD_EDIT, hasUnsavedChanges } from '../composables/unsavedChanges'
import {
  applyRevealedValuesToEditRows,
  buildCredentialUpdateFields,
  canKeyAccessCredential,
  joinCredentialUrls,
  partitionCredentialForEdit,
  sameCredentialRealms,
  sameCredentialTags,
  splitCredentialUrls,
  validateCredentialEditRows,
  type EditableCredentialFieldRow,
} from '../credentials'
import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import CredentialEditFields, { type CredentialFormFieldRow } from './CredentialEditFields.vue'
import CredentialSlugChips from './CredentialSlugChips.vue'
import CredentialUrlListInput from './CredentialUrlListInput.vue'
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
    plainValues?: Readonly<Record<string, string>>
    loadingFields: Readonly<Record<string, boolean>>
    loadFieldValue: (fieldName: string) => Promise<string | null>
  }>(),
  { knownTags: () => [], showBack: false, plainValues: () => ({}) },
)

const emit = defineEmits<{
  cancel: []
  saved: [credential: CredentialMeta]
  dirtyChange: [dirty: boolean]
}>()

const toast = useToast()
const copy = useCopy()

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
const urlInputs = ref<string[]>([''])
const usernameRow = ref<FormFieldRow | null>(null)
const fieldRows = ref<FormFieldRow[]>([])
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
  list.push(...fieldRows.value)
  return list
})

watch(
  () => form.scopeMode,
  (mode) => {
    if (mode !== 'scoped') realmChipsRef.value?.reset()
  },
)

function onUrlInputsUpdate(next: string[]) {
  urlInputs.value = next
  if (urlRow.value) {
    urlRow.value.value = joinCredentialUrls(next)
  }
}

function hydratePlainValues(values: Readonly<Record<string, string>>) {
  if (!Object.keys(values).length) return
  const plainTargets = allEditRows.value.filter(
    (r) => r.existingKey && r.existingUnloaded && r.existingSecret === false,
  )
  if (!plainTargets.length) return
  const urlWasUnloaded = Boolean(urlRow.value?.existingUnloaded)
  applyRevealedValuesToEditRows(plainTargets, values)
  for (const row of plainTargets) {
    if (!row.existingUnloaded) {
      row.showPlain = (row.secret ?? row.existingSecret ?? true) === false
      if (row.value.includes('\n')) row.isMultiline = true
    }
  }
  if (urlWasUnloaded && urlRow.value && !urlRow.value.existingUnloaded) {
    urlInputs.value = splitCredentialUrls(urlRow.value.value)
  }
}

function clearSensitiveValues(dropRows = false) {
  for (const row of allEditRows.value) {
    row.value = ''
    row.originalValue = null
    row.showPlain = false
  }
  if (dropRows) {
    urlRow.value = null
    urlInputs.value = ['']
    usernameRow.value = null
    fieldRows.value = []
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
  urlInputs.value = urlRow.value ? splitCredentialUrls(urlRow.value.value) : ['']
  usernameRow.value = part.usernameRow ? toFormRow(part.usernameRow) : null
  fieldRows.value = part.fieldRows.map(toFormRow)
  const matchedPrimary =
    fieldRows.value.find((r) => r.existingKey === cred.primaryField) ?? fieldRows.value[0] ?? null
  primaryRowUid.value = matchedPrimary?.uid ?? null
  hydratePlainValues(props.plainValues)
}

watch(
  () => props.plainValues,
  (values) => hydratePlainValues(values),
  { deep: true },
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

function addField() {
  if (activeFieldSlotCount.value < CREDENTIAL_FIELDS_MAX) {
    fieldRows.value.push(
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

function removeField(uid: string) {
  if (fieldRows.value.length <= 1) return
  fieldRows.value = fieldRows.value.filter((r) => r.uid !== uid)
  if (primaryRowUid.value === uid) {
    const fallback = fieldRows.value.find(isRowEligiblePrimary) ?? fieldRows.value[0] ?? null
    primaryRowUid.value = fallback?.uid ?? null
    form.primaryField = fallback?.name.trim().toLowerCase() ?? ''
  }
}

const effectivePrimaryRow = computed<FormFieldRow | null>(() => {
  const candidates = fieldRows.value.filter(isRowEligiblePrimary)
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

const isPrimaryRow = (row: FormFieldRow) => effectivePrimaryRow.value?.uid === row.uid

function setPrimaryRow(row: FormFieldRow) {
  if (!isRowEligiblePrimary(row)) return
  primaryRowUid.value = row.uid
  form.primaryField = row.name.trim().toLowerCase()
}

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

const slugCopied = ref(false)
let slugCopyTimer: ReturnType<typeof setTimeout> | null = null
async function copySlug() {
  if (!(await copy(form.slug))) return
  slugCopied.value = true
  if (slugCopyTimer) clearTimeout(slugCopyTimer)
  slugCopyTimer = setTimeout(() => {
    slugCopied.value = false
    slugCopyTimer = null
  }, 1600)
}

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

  formSaving.value = true
  formError.value = null

  try {
    // 若用户对尚未加载原值的字段直接改名，保存前按需读取原值再迁至新键名，防止丢失原密文
    const renamedUnloaded = allEditRows.value.filter((r) => {
      if (!r.existingKey || !r.existingUnloaded) return false
      if (r.name.trim().toLowerCase() === r.existingKey) return false
      const isPlain = (r.secret ?? r.existingSecret ?? true) === false
      const hasTyped = (isPlain ? r.value.trim() : r.value).length > 0
      return !hasTyped
    })
    for (const row of renamedUnloaded) {
      const val = await props.loadFieldValue(row.existingKey!)
      if (val === null) {
        formError.value = ct('error.loadSecretFailed')
        return
      }
      applyRevealedValuesToEditRows([row], { [row.existingKey!]: val })
    }

    const plan = buildCredentialUpdateFields(
      props.credential,
      allEditRows.value,
      effectivePrimaryField.value,
    )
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
  if (slugCopyTimer) clearTimeout(slugCopyTimer)
})

defineExpose({ isDirty: () => isEditDirty.value, requestCancelForm })
</script>

<template>
  <article class="k-pane is-mobile-flow is-editing">
    <div v-if="showBack" class="k-mobile-back">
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
      <span class="k-truncate k-mobile-back-title">
        {{ ct('form.mobileEditTitle', { slug: credential.slug }) }}
      </span>
    </div>

    <header class="k-pane-head">
      <div class="k-pane-head-main">
        <h1 class="k-pane-title">{{ ct('form.editTitle', { slug: credential.slug }) }}</h1>

        <div class="k-pane-head-actions">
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

    <div class="k-pane-scroll is-flush-bottom">
      <div class="k-form-stack">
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

          <div class="k-form-row-2">
            <UFormField :label="ct('form.nameLabel')" required>
              <UInput
                v-model="form.label"
                :maxlength="CREDENTIAL_LABEL_MAX"
                :placeholder="ct('form.namePlaceholder')"
                class="w-full"
              />
            </UFormField>

            <UFormField :label="ct('form.slugLabel')" :help="ct('form.slugImmutableHint')">
              <div class="k-readonly-field" :title="ct('form.slugImmutableHint')">
                <span class="k-readonly-field-lead">
                  <UIcon :name="icons.lock" class="k-icon-13 k-icon-muted" aria-hidden="true" />
                  <code class="k-truncate font-mono">{{ form.slug }}</code>
                </span>
                <UButton
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :icon="slugCopied ? icons.check : icons.copy"
                  class="shrink-0"
                  @click="copySlug"
                >
                  {{ t('common.copy') }}
                </UButton>
              </div>
            </UFormField>
          </div>

          <CredentialUrlListInput
            v-if="urlRow"
            :model-value="urlInputs"
            :placeholder="urlPlaceholder"
            @update:model-value="onUrlInputsUpdate"
          />

          <div class="k-form-row-2">
            <UFormField v-if="usernameRow" :label="ct('form.usernameLabel')">
              <UInput
                v-model="usernameRow.value"
                :placeholder="usernamePlaceholder"
                class="w-full font-mono"
                autocomplete="off"
                spellcheck="false"
              />
            </UFormField>

            <UFormField :label="ct('form.descriptionLabel')">
              <UInput
                v-model="form.description"
                :maxlength="CREDENTIAL_DESCRIPTION_MAX"
                :placeholder="ct('form.descriptionPlaceholder')"
                class="w-full"
              />
            </UFormField>
          </div>
        </section>

        <section class="k-section" :aria-label="ct('form.fieldsHeading')">
          <SectionHeading :title="ct('form.fieldsHeading')" :icon="icons.keys">
            <template #hint>
              <span class="k-count">{{ fieldRows.length }}</span>
            </template>
            <template #actions>
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                :icon="icons.add"
                :disabled="activeFieldSlotCount >= CREDENTIAL_FIELDS_MAX"
                @click="addField"
              >
                {{ ct('form.addField') }}
              </UButton>
            </template>
          </SectionHeading>

          <CredentialEditFields
            :rows="fieldRows"
            :can-load-field="hasMasterKey"
            :loading-fields="loadingFields"
            :is-primary-row="isPrimaryRow"
            :is-row-eligible-primary="isRowEligiblePrimary"
            @load-field="loadRowValue"
            @set-primary="setPrimaryRow"
            @remove="removeField"
          />
        </section>

        <section class="k-section" :aria-label="ct('scope.heading')">
          <SectionHeading :title="ct('scope.heading')" :icon="icons.sliders" />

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

          <div class="scope-editor-stack">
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
.scope-editor-stack {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}
</style>
