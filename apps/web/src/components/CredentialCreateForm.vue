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
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { confirmDiscard, DISCARD_EDIT, hasUnsavedChanges } from '../composables/unsavedChanges'
import {
  buildCredentialCreateFields,
  canKeyAccessCredential,
  deriveCredentialSlug,
  resolveVisibleCreateProblem,
  validateCredentialCreateForm,
} from '../credentials'
import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import CredentialEditFields, { type CredentialFormFieldRow } from './CredentialEditFields.vue'
import CredentialSlugChips from './CredentialSlugChips.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import NoteLine from './ui/NoteLine.vue'
import SaveBar from './ui/SaveBar.vue'
import SectionHeading from './ui/SectionHeading.vue'

type FormFieldRow = CredentialFormFieldRow

const props = withDefaults(
  defineProps<{
    hasMasterKey: boolean
    knownRealms: readonly string[]
    knownTags?: readonly string[]
    apiKeys: readonly ApiKeyView[]
    showBack?: boolean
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
const makeRowUid = () => `cf-${nextRowUid++}`
const makeFieldRow = (overrides: Partial<FormFieldRow> = {}): FormFieldRow => ({
  uid: makeRowUid(),
  name: '',
  existingKey: null,
  existingUnloaded: false,
  originalValue: null,
  value: '',
  isMultiline: false,
  showPlain: false,
  ...overrides,
})

const form = reactive({
  label: '',
  slug: '',
  slugTouched: false,
  description: '',
  tags: [] as string[],
  primaryField: 'value',
  scopeMode: 'unscoped' as 'scoped' | 'unscoped',
  allowedRealms: [] as string[],
})
const firstRow = makeFieldRow({ name: 'value' })
const formFields = ref<FormFieldRow[]>([firstRow])
const primaryRowUid = ref<string | null>(firstRow.uid)
const tagChipsRef = ref<InstanceType<typeof CredentialSlugChips> | null>(null)
const realmChipsRef = ref<InstanceType<typeof CredentialSlugChips> | null>(null)
const formSaving = ref(false)
const formError = ref<string | null>(null)
const touched = reactive({ label: false, slug: false, realms: false, fields: false })
const submitAttempted = ref(false)

watch(
  () => form.scopeMode,
  (mode) => {
    if (mode !== 'scoped') realmChipsRef.value?.reset()
    else touched.realms = true
  },
)

function clearSensitiveValues(dropRows = false) {
  for (const row of formFields.value) {
    row.value = ''
    row.originalValue = null
    row.showPlain = false
  }
  if (dropRows) formFields.value = []
}

function onFormLabelInput(val: string) {
  form.label = val
  touched.label = true
  if (!form.slugTouched) form.slug = deriveCredentialSlug(val)
}

function onFormSlugInput(val: string) {
  form.slug = val
  touched.slug = true
  form.slugTouched = val.trim().length > 0
}

function addField() {
  if (formFields.value.length < CREDENTIAL_FIELDS_MAX) formFields.value.push(makeFieldRow())
}

const isRowEligiblePrimary = (row: FormFieldRow) => Boolean(row.name.trim())

function removeFormField(uid: string) {
  if (formFields.value.length <= 1) return
  const target = formFields.value.find((r) => r.uid === uid)
  formFields.value = formFields.value.filter((r) => r.uid !== uid)
  if (
    target &&
    (target.uid === primaryRowUid.value ||
      target.name.trim().toLowerCase() === form.primaryField.trim().toLowerCase())
  ) {
    const firstValid = formFields.value.find(isRowEligiblePrimary) ?? formFields.value[0]
    primaryRowUid.value = firstValid?.uid ?? null
    if (firstValid) form.primaryField = firstValid.name.trim().toLowerCase()
  }
}

const effectivePrimaryRow = computed<FormFieldRow | null>(() => {
  const eligible = formFields.value.filter(isRowEligiblePrimary)
  if (!eligible.length) return null
  if (primaryRowUid.value) {
    const byUid = eligible.find((r) => r.uid === primaryRowUid.value)
    if (byUid) return byUid
  }
  const requested = form.primaryField.trim().toLowerCase()
  if (requested) {
    const byName = eligible.find((r) => r.name.trim().toLowerCase() === requested)
    if (byName) return byName
  }
  return eligible[0]!
})

const effectivePrimaryField = computed(
  () => effectivePrimaryRow.value?.name.trim().toLowerCase() ?? '',
)

const isPrimaryFormRow = (row: FormFieldRow) =>
  formFields.value.length > 1 && effectivePrimaryRow.value?.uid === row.uid

function setPrimaryFormRow(row: FormFieldRow) {
  if (!isRowEligiblePrimary(row)) return
  primaryRowUid.value = row.uid
  form.primaryField = row.name.trim().toLowerCase()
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

const hasInput = computed(() =>
  Boolean(
    form.label.trim() ||
    form.slug.trim() ||
    form.description.trim() ||
    form.tags.length > 0 ||
    form.scopeMode !== 'unscoped' ||
    form.allowedRealms.length > 0 ||
    formFields.value.length > 1 ||
    formFields.value.some((r, idx) => {
      const clean = r.name.trim().toLowerCase()
      return r.value.length > 0 || (idx === 0 ? clean !== 'value' : clean !== '')
    }),
  ),
)
watch(hasInput, (dirty) => emit('dirtyChange', dirty), { immediate: true })

const validation = computed(() =>
  validateCredentialCreateForm({
    hasMasterKey: props.hasMasterKey,
    label: form.label,
    slug: form.slug,
    scopeMode: form.scopeMode,
    allowedRealms: form.allowedRealms,
    rows: formFields.value,
  }),
)
const visibleProblem = computed(() =>
  resolveVisibleCreateProblem(validation.value, touched, submitAttempted.value),
)
const labelError = computed(() =>
  submitAttempted.value || touched.label ? (validation.value.label ?? undefined) : undefined,
)
const slugError = computed(() =>
  submitAttempted.value || touched.slug ? (validation.value.slug ?? undefined) : undefined,
)

async function submitForm() {
  if (formSaving.value) return
  submitAttempted.value = true
  if (tagChipsRef.value && !tagChipsRef.value.commitPending()) {
    formError.value = tagChipsRef.value.error ?? null
    return
  }
  if (form.scopeMode === 'scoped' && realmChipsRef.value && !realmChipsRef.value.commitPending()) {
    formError.value = realmChipsRef.value.error ?? null
    return
  }
  if (validation.value.firstProblem) return
  formSaving.value = true
  formError.value = null

  try {
    const { fields, fieldMeta, primaryField } = buildCredentialCreateFields(
      formFields.value,
      effectivePrimaryField.value,
    )
    const created = await api.createCredential({
      slug: form.slug.trim().toLowerCase(),
      label: form.label.trim(),
      description: form.description.trim() || null,
      kind: 'secret',
      primaryField,
      fieldMeta,
      tags: formTagsValue.value,
      fields,
      allowedRealms: formRealmsValue.value,
    })
    clearSensitiveValues(true)
    hasUnsavedChanges.value = false
    toast.add({ title: ct('toast.saved', { slug: created.slug }), color: 'success' })
    emit('saved', created)
  } catch (err) {
    formError.value = errMsg(err, 'error.saveFailed')
  } finally {
    formSaving.value = false
  }
}

async function requestCancelForm() {
  if (formSaving.value) return
  if (hasInput.value && !(await confirmDiscard(DISCARD_EDIT))) return
  if (formSaving.value) return
  clearSensitiveValues(true)
  emit('cancel')
}

onBeforeUnmount(() => {
  clearSensitiveValues(true)
})

defineExpose({ isDirty: () => hasInput.value, requestCancelForm })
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
        {{ ct('action.backToList') }}
      </UButton>
      <span class="k-truncate mobile-bar-title">{{ ct('action.newCredential') }}</span>
    </div>

    <header class="k-pane-head editor-head">
      <div class="head-main">
        <div class="head-identity">
          <div class="head-title-row">
            <h1>{{ ct('action.newCredential') }}</h1>
          </div>
        </div>
        <div class="head-actions">
          <UButton
            size="sm"
            color="neutral"
            variant="outline"
            :icon="icons.back"
            :disabled="formSaving"
            @click="requestCancelForm"
          >
            {{ ct('action.back') }}
          </UButton>
        </div>
      </div>
    </header>

    <div class="k-pane-scroll editor-scroll is-editing">
      <div class="form-stack">
        <NoteLine v-if="!hasMasterKey" tone="warning">{{ ct('form.noMasterKey') }}</NoteLine>

        <section class="k-section" :aria-label="ct('form.basicHeading')">
          <SectionHeading :title="ct('form.basicHeading')" :icon="icons.file" />

          <div class="form-row-2">
            <UFormField :label="ct('form.nameLabel')" :error="labelError" required>
              <UInput
                :model-value="form.label"
                :maxlength="CREDENTIAL_LABEL_MAX"
                :placeholder="ct('form.namePlaceholder')"
                class="w-full"
                @update:model-value="(v) => onFormLabelInput(String(v ?? ''))"
                @blur="touched.label = true"
              />
            </UFormField>

            <UFormField
              :label="ct('form.slugLabel')"
              :error="slugError"
              required
              :help="ct('form.slugHelp')"
            >
              <UInput
                :model-value="form.slug"
                maxlength="64"
                :placeholder="ct('form.slugPlaceholder')"
                class="w-full font-mono"
                autocomplete="off"
                spellcheck="false"
                @update:model-value="(v) => onFormSlugInput(String(v ?? ''))"
                @blur="touched.slug = true"
              />
            </UFormField>
          </div>

          <UFormField
            :label="ct('form.descriptionOptionalLabel')"
            :help="ct('form.descriptionHelp')"
          >
            <UInput
              v-model="form.description"
              :maxlength="CREDENTIAL_DESCRIPTION_MAX"
              :placeholder="ct('form.descriptionPlaceholder')"
              class="w-full"
            />
          </UFormField>

          <UFormField :label="ct('form.tagsOptionalLabel')" :help="ct('form.tagsHelp')">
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

        <section class="k-section" :aria-label="ct('form.fieldsHeading')">
          <SectionHeading :title="ct('form.fieldsHeading')" :icon="icons.keys">
            <template #actions>
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                :icon="icons.add"
                :disabled="formFields.length >= CREDENTIAL_FIELDS_MAX"
                @click="addField"
              >
                {{ ct('form.addField') }}
              </UButton>
            </template>
          </SectionHeading>

          <CredentialEditFields
            :rows="formFields"
            :is-primary-row="isPrimaryFormRow"
            :is-row-eligible-primary="isRowEligiblePrimary"
            @touch="touched.fields = true"
            @set-primary="setPrimaryFormRow"
            @remove="removeFormField"
          />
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
              @touch="touched.realms = true"
            />
          </div>

          <p class="text-xs text-muted tabular-nums">{{ formScopeHint }}</p>
        </section>

        <NoteLine v-if="formError" tone="error" flush>{{ formError }}</NoteLine>

        <SaveBar
          :count="hasInput ? 1 : 0"
          :saving="formSaving"
          :problem="visibleProblem"
          allow-empty-save
          always-show
          submit-type="button"
          :discard-label="ct('action.discard')"
          :save-label="ct('action.saveCredential')"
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
