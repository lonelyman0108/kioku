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
  buildUnifiedCreatePayload,
  canKeyAccessCredential,
  deriveCredentialSlug,
  joinCredentialUrls,
  resolveVisibleCreateProblem,
  validateUnifiedCreateForm,
} from '../credentials'
import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import CredentialEditFields, { type CredentialFormFieldRow } from './CredentialEditFields.vue'
import CredentialSlugChips from './CredentialSlugChips.vue'
import CredentialUrlListInput from './CredentialUrlListInput.vue'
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
  secret: true,
  isMultiline: false,
  showPlain: false,
  nameTouched: false,
  ...overrides,
})

const initialRow = makeFieldRow({ name: 'value', secret: true, nameTouched: false })

const form = reactive({
  label: '',
  slug: '',
  slugTouched: false,
  urls: [''] as string[],
  username: '',
  description: '',
  tags: [] as string[],
  scopeMode: 'unscoped' as 'scoped' | 'unscoped',
  allowedRealms: [] as string[],
})
const fieldRows = ref<FormFieldRow[]>([initialRow])
const primaryRowUid = ref<string>(initialRow.uid)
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

// 首行字段名在用户尚未手动改名前，填写网址或用户名时自动切换为 password
watch(
  () => Boolean(joinCredentialUrls(form.urls) || form.username.trim()),
  (hasLoginMeta) => {
    const first = fieldRows.value[0]
    if (!first || first.nameTouched) return
    if (first.name === 'value' || first.name === 'password') {
      first.name = hasLoginMeta ? 'password' : 'value'
    }
  },
)

function clearSensitiveValues(dropRows = false) {
  for (const row of fieldRows.value) {
    row.value = ''
    row.originalValue = null
    row.showPlain = false
  }
  if (dropRows) {
    const fresh = makeFieldRow({ name: 'value', secret: true, nameTouched: false })
    fieldRows.value = [fresh]
    primaryRowUid.value = fresh.uid
  }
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

const totalFieldSlots = computed(() => {
  const fixed = (joinCredentialUrls(form.urls) ? 1 : 0) + (form.username.trim() ? 1 : 0)
  return fixed + fieldRows.value.length
})

function addField() {
  if (totalFieldSlots.value < CREDENTIAL_FIELDS_MAX) {
    fieldRows.value.push(makeFieldRow())
  }
}

const isRowEligiblePrimary = (row: FormFieldRow) => Boolean(row.name.trim())

function removeField(uid: string) {
  if (fieldRows.value.length <= 1) return
  fieldRows.value = fieldRows.value.filter((r) => r.uid !== uid)
  if (primaryRowUid.value === uid) {
    primaryRowUid.value = fieldRows.value[0]!.uid
  }
}

const effectivePrimaryRow = computed<FormFieldRow | null>(() => {
  const candidates = fieldRows.value.filter(isRowEligiblePrimary)
  if (!candidates.length) return null
  const byUid = candidates.find((r) => r.uid === primaryRowUid.value)
  return byUid ?? candidates[0]!
})

const isPrimaryRow = (row: FormFieldRow) => effectivePrimaryRow.value?.uid === row.uid

function setPrimaryRow(row: FormFieldRow) {
  if (!isRowEligiblePrimary(row)) return
  primaryRowUid.value = row.uid
}

const requestedPrimaryField = computed(() => {
  const picked = effectivePrimaryRow.value
  if (!picked) return ''
  const val = picked.secret === false ? picked.value.trim() : picked.value
  return picked.name.trim() && val.length > 0 ? picked.name.trim().toLowerCase() : ''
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

const hasInput = computed(() =>
  Boolean(
    form.label.trim() ||
    form.slug.trim() ||
    joinCredentialUrls(form.urls).length > 0 ||
    form.username.trim() ||
    form.description.trim() ||
    form.tags.length > 0 ||
    form.scopeMode !== 'unscoped' ||
    form.allowedRealms.length > 0 ||
    fieldRows.value.length > 1 ||
    fieldRows.value.some((r) => r.nameTouched || r.value.length > 0),
  ),
)
watch(hasInput, (dirty) => emit('dirtyChange', dirty), { immediate: true })

const validation = computed(() =>
  validateUnifiedCreateForm({
    hasMasterKey: props.hasMasterKey,
    label: form.label,
    slug: form.slug,
    urls: form.urls,
    username: form.username,
    scopeMode: form.scopeMode,
    allowedRealms: form.allowedRealms,
    fieldRows: fieldRows.value,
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
    const { kind, fields, fieldMeta, primaryField } = buildUnifiedCreatePayload(
      {
        urls: form.urls,
        username: form.username,
        fieldRows: fieldRows.value,
      },
      requestedPrimaryField.value,
    )
    const created = await api.createCredential({
      slug: form.slug.trim().toLowerCase(),
      label: form.label.trim(),
      description: form.description.trim() || null,
      kind,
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
  <article class="k-pane is-mobile-flow is-editing">
    <div v-if="showBack" class="k-mobile-back">
      <UButton
        size="sm"
        color="neutral"
        variant="ghost"
        :icon="icons.back"
        :disabled="formSaving"
        class="shrink-0 whitespace-nowrap"
        @click="requestCancelForm"
      >
        {{ ct('action.backToList') }}
      </UButton>
      <span class="k-truncate k-mobile-back-title">{{ ct('action.newCredential') }}</span>
    </div>

    <header class="k-pane-head">
      <div class="k-pane-head-main">
        <h1 class="k-pane-title">{{ ct('action.newCredential') }}</h1>
        <div class="k-pane-head-actions">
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

    <div class="k-pane-scroll is-flush-bottom">
      <div class="k-form-stack">
        <NoteLine v-if="!hasMasterKey" tone="warning">{{ ct('form.noMasterKey') }}</NoteLine>

        <section class="k-section" :aria-label="ct('form.basicHeading')">
          <SectionHeading :title="ct('form.basicHeading')" :icon="icons.keys" />

          <div class="k-form-row-2">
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

          <CredentialUrlListInput v-model="form.urls" :placeholder="ct('form.urlPlaceholder')" />

          <div class="k-form-row-2">
            <UFormField :label="ct('form.usernameLabel')">
              <UInput
                v-model="form.username"
                :placeholder="ct('form.usernamePlaceholder')"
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
                :disabled="totalFieldSlots >= CREDENTIAL_FIELDS_MAX"
                @click="addField"
              >
                {{ ct('form.addField') }}
              </UButton>
            </template>
          </SectionHeading>

          <CredentialEditFields
            :rows="fieldRows"
            :is-primary-row="isPrimaryRow"
            :is-row-eligible-primary="isRowEligiblePrimary"
            @touch="touched.fields = true"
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
.scope-editor-stack {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}
</style>
