<script setup lang="ts">
import {
  CREDENTIAL_DESCRIPTION_MAX,
  CREDENTIAL_FIELDS_MAX,
  CREDENTIAL_LABEL_MAX,
  localizeContractMessage,
  normalizeSlugList,
  SceneSlug,
  type ApiKeyView,
  type CredentialFieldMeta,
  type CredentialMeta,
  type CredentialReferenceItem,
  type UpdateCredentialRequest,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { confirmDiscard, DISCARD_EDIT, hasUnsavedChanges } from '../composables/unsavedChanges'
import { useCopy } from '../composables/useCopy'
import {
  applyRevealedValuesToEditRows,
  buildCredentialCreateFields,
  buildCredentialUpdateFields,
  canKeyAccessCredential,
  countTextLines,
  deriveCredentialSlug,
  formatCredentialPlaceholder,
  resolveVisibleCreateProblem,
  sameCredentialRealms,
  validateCredentialCreateForm,
  validateCredentialEditRows,
  type EditableCredentialFieldRow,
} from '../credentials'
import { activeLocale, t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import { isImeComposing } from '../keyboard'
import { placeholderOf } from '../placeholders'
import { formatRelative, formatTime } from '../time'
import CredentialReadRail from './CredentialReadRail.vue'
import CredentialScopePopover from './CredentialScopePopover.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import NoteLine from './ui/NoteLine.vue'
import SaveBar, { type SaveBarChange } from './ui/SaveBar.vue'
import SectionHeading from './ui/SectionHeading.vue'

interface FormFieldRow extends EditableCredentialFieldRow {
  uid: string
  isMultiline: boolean
  showPlain: boolean
}

const props = withDefaults(
  defineProps<{
    mode: 'read' | 'edit' | 'new'
    credential: CredentialMeta | null
    hasMasterKey: boolean
    knownRealms: readonly string[]
    apiKeys: readonly ApiKeyView[]
    references: readonly CredentialReferenceItem[]
    referencesLoading?: boolean
    referencesError?: boolean
    showBack?: boolean
  }>(),
  { referencesLoading: false, referencesError: false, showBack: false },
)

const emit = defineEmits<{
  enterEdit: []
  cancelForm: []
  saved: [credential: CredentialMeta, isNew: boolean]
  updated: [credential: CredentialMeta]
  requestDelete: []
  back: []
  dirtyChange: [dirty: boolean]
}>()

const toast = useToast()
const copy = useCopy()
const slugBtnUi = { label: 'truncate' }

type CredSubKey = {
  [K in WebMessageKey]: K extends `credentials.${infer R}` ? R : never
}[WebMessageKey]
const ct = (k: CredSubKey, p?: Record<string, string | number>) => t(`credentials.${k}`, p)
const errMsg = (err: unknown, k: CredSubKey) => (err instanceof ApiError ? err.message : ct(k))
const localizeIssue = (issue: string | undefined, fallback: CredSubKey) =>
  issue ? localizeContractMessage(issue, activeLocale.value) : ct(fallback)

function omitKey<T>(obj: Record<string, T>, key: string): Record<string, T> {
  const next = { ...obj }
  delete next[key]
  return next
}

function toggleRealmIn(target: { allowedRealms: string[] }, realm: string) {
  target.allowedRealms = target.allowedRealms.includes(realm)
    ? target.allowedRealms.filter((r) => r !== realm)
    : normalizeSlugList([...target.allowedRealms, realm])
}

function commitCustomRealm(
  input: { value: string },
  errRef: { value: string | null },
  target: { allowedRealms: string[] },
): boolean {
  const raw = input.value.trim()
  if (!raw) {
    errRef.value = null
    return true
  }
  const parsed = SceneSlug.safeParse(raw)
  if (!parsed.success) {
    errRef.value = localizeIssue(parsed.error.issues[0]?.message, 'validation.realmInvalid')
    return false
  }
  if (!target.allowedRealms.includes(parsed.data)) {
    target.allowedRealms = normalizeSlugList([...target.allowedRealms, parsed.data])
  }
  input.value = ''
  errRef.value = null
  return true
}

// 解密后的明文严格只放组件局部 ref，切换凭据、退出或卸载立即清空，绝不进查询缓存
const revealedValues = ref<Record<string, string>>({})
const formLoadingValues = ref(false)
const revealingFields = ref<Record<string, boolean>>({})
const revealingAll = ref(false)
const copyingField = ref<string | null>(null)
const revealError = ref<string | null>(null)
let revealSeq = 0
let allRevealSeq = 0
let copySeq = 0
const fieldRevealSeqs = new Map<string, number>()

function bumpFieldRevealSeq(fieldName: string): number {
  const next = (fieldRevealSeqs.get(fieldName) ?? 0) + 1
  fieldRevealSeqs.set(fieldName, next)
  return next
}

function clearLocalSecrets() {
  revealSeq++
  allRevealSeq++
  copySeq++
  fieldRevealSeqs.clear()
  revealedValues.value = {}
  revealingFields.value = {}
  revealingAll.value = false
  copyingField.value = null
  formLoadingValues.value = false
  revealError.value = null
}

// 点选复制 slug 反馈
const slugCopied = ref(false)
let slugCopyTimer: ReturnType<typeof setTimeout> | null = null
async function copySlug() {
  if (!props.credential || !(await copy(props.credential.slug))) return
  slugCopied.value = true
  if (slugCopyTimer) clearTimeout(slugCopyTimer)
  slugCopyTimer = setTimeout(() => {
    slugCopied.value = false
    slugCopyTimer = null
  }, 1600)
}

// 阅读态字段元数据：全部字段默认遮蔽，按需解密
const displayFields = computed<readonly CredentialFieldMeta[]>(() => {
  const cred = props.credential
  if (!cred) return []
  return cred.fieldMeta.length
    ? cred.fieldMeta
    : [{ name: cred.primaryField || 'value', secret: true }]
})

const isFieldRevealed = (fieldName: string) => Object.hasOwn(revealedValues.value, fieldName)

const allFieldsShown = computed(
  () => displayFields.value.length > 0 && displayFields.value.every((f) => isFieldRevealed(f.name)),
)

async function toggleFieldReveal(fieldName: string) {
  const cred = props.credential
  if (!cred || !props.hasMasterKey) return
  if (isFieldRevealed(fieldName)) {
    bumpFieldRevealSeq(fieldName)
    revealedValues.value = omitKey(revealedValues.value, fieldName)
    if (revealingFields.value[fieldName]) {
      revealingFields.value = omitKey(revealingFields.value, fieldName)
    }
    return
  }
  if (revealingFields.value[fieldName]) return
  const rSeq = revealSeq
  const aSeq = allRevealSeq
  const fSeq = bumpFieldRevealSeq(fieldName)
  revealingFields.value = { ...revealingFields.value, [fieldName]: true }
  revealError.value = null
  try {
    const res = await api.revealCredential(cred.id, { field: fieldName })
    if (rSeq !== revealSeq || aSeq !== allRevealSeq || fSeq !== fieldRevealSeqs.get(fieldName)) {
      return
    }
    if (res.value !== undefined) {
      revealedValues.value = { ...revealedValues.value, [fieldName]: res.value }
    }
  } catch (err) {
    if (rSeq !== revealSeq || aSeq !== allRevealSeq || fSeq !== fieldRevealSeqs.get(fieldName)) {
      return
    }
    revealError.value = errMsg(err, 'error.loadSecretFailed')
  } finally {
    if (
      rSeq === revealSeq &&
      aSeq === allRevealSeq &&
      fSeq === fieldRevealSeqs.get(fieldName) &&
      revealingFields.value[fieldName]
    ) {
      revealingFields.value = omitKey(revealingFields.value, fieldName)
    }
  }
}

async function toggleAllFields() {
  const cred = props.credential
  if (!cred || !props.hasMasterKey) return
  if (allFieldsShown.value) {
    allRevealSeq++
    fieldRevealSeqs.clear()
    revealedValues.value = {}
    revealingFields.value = {}
    revealingAll.value = false
    return
  }
  if (revealingAll.value) return
  const rSeq = revealSeq
  const aSeq = ++allRevealSeq
  fieldRevealSeqs.clear()
  revealingFields.value = {}
  revealingAll.value = true
  revealError.value = null
  try {
    const res = await api.revealCredential(cred.id, { scope: 'all' })
    if (rSeq !== revealSeq || aSeq !== allRevealSeq) return
    const next: Record<string, string> = {}
    const all = res.fields ?? {}
    for (const f of displayFields.value) {
      if (Object.hasOwn(all, f.name)) next[f.name] = all[f.name]!
    }
    revealedValues.value = next
  } catch (err) {
    if (rSeq !== revealSeq || aSeq !== allRevealSeq) return
    revealError.value = errMsg(err, 'error.loadSecretFailed')
  } finally {
    if (rSeq === revealSeq && aSeq === allRevealSeq) revealingAll.value = false
  }
}

// 盲复制：未展开字段直接按需取值并写入剪贴板，绝不把明文写进组件响应状态
async function copyFieldValue(field: CredentialFieldMeta) {
  const cred = props.credential
  if (!cred || !props.hasMasterKey) return
  const rSeq = revealSeq
  const cSeq = ++copySeq
  if (Object.hasOwn(revealedValues.value, field.name)) {
    copyingField.value = null
    await copy(revealedValues.value[field.name]!)
    return
  }
  copyingField.value = field.name
  revealError.value = null
  try {
    const res = await api.revealCredential(cred.id, { field: field.name })
    if (rSeq !== revealSeq || cSeq !== copySeq) return
    if (res.value !== undefined) await copy(res.value)
  } catch (err) {
    if (rSeq !== revealSeq || cSeq !== copySeq) return
    revealError.value = errMsg(err, 'error.copyFieldFailed')
  } finally {
    if (cSeq === copySeq) copyingField.value = null
  }
}

const copyPlaceholderTitle = (cred: CredentialMeta, fieldName?: string) =>
  ct('action.copyPlaceholderTitle', {
    placeholder: fieldName
      ? formatCredentialPlaceholder(cred, fieldName)
      : placeholderOf(cred.slug),
  })

const readRailProps = computed(() => ({
  credential: props.credential!,
  references: props.references,
  referencesLoading: props.referencesLoading,
  referencesError: props.referencesError,
  apiKeys: props.apiKeys,
}))

function isFieldMultiline(field: CredentialFieldMeta): boolean {
  const val = revealedValues.value[field.name] ?? ''
  return Boolean(field.multiline) || val.includes('\n')
}

function copyFieldRef(fieldName: string) {
  if (props.credential) void copy(formatCredentialPlaceholder(props.credential, fieldName))
}

function onCustomSlugEnter(event: KeyboardEvent, commit: () => boolean) {
  if (isImeComposing(event)) return
  event.preventDefault()
  commit()
}

// ---- 新建 / 编辑 KV 凭据表单 ----

const formScopeOptions = computed<{ value: 'scoped' | 'unscoped'; label: string }[]>(() => [
  { value: 'scoped', label: ct('scope.scoped') },
  { value: 'unscoped', label: ct('realm.unscoped') },
])

let nextRowUid = 1
const makeRowUid = () => `f-${nextRowUid++}`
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
  primaryField: 'value',
  scopeMode: 'unscoped' as 'scoped' | 'unscoped',
  allowedRealms: [] as string[],
})
const formFields = ref<FormFieldRow[]>([])
const formCustomRealm = ref('')
const formCustomRealmError = ref<string | null>(null)
const formSaving = ref(false)
const formError = ref<string | null>(null)
const externalUpdateNotice = ref(false)
const newTouched = reactive({ label: false, slug: false, realms: false, fields: false })
const newSubmitAttempted = ref(false)

watch(formCustomRealm, () => (formCustomRealmError.value = null))
watch(
  () => form.scopeMode,
  (mode) => {
    if (mode !== 'scoped') formCustomRealmError.value = null
    else if (props.mode === 'new') newTouched.realms = true
  },
)

function clearFormSensitiveValues(dropRows = false) {
  for (const row of formFields.value) {
    row.value = ''
    row.originalValue = null
    row.showPlain = false
  }
  if (dropRows) formFields.value = []
}

function resetFormTransient() {
  formCustomRealm.value = ''
  formCustomRealmError.value = null
  formError.value = null
  externalUpdateNotice.value = false
  Object.assign(newTouched, { label: false, slug: false, realms: false, fields: false })
  newSubmitAttempted.value = false
}

function initNewForm() {
  clearFormSensitiveValues(true)
  clearLocalSecrets()
  Object.assign(form, {
    label: '',
    slug: '',
    slugTouched: false,
    description: '',
    primaryField: 'value',
    scopeMode: 'unscoped',
    allowedRealms: [],
  })
  const firstRow = makeFieldRow({ name: 'value' })
  formFields.value = [firstRow]
  primaryRowUid.value = firstRow.uid
  resetFormTransient()
}

function initEditForm(cred: CredentialMeta) {
  clearFormSensitiveValues(true)
  clearLocalSecrets()
  Object.assign(form, {
    label: cred.label,
    slug: cred.slug,
    slugTouched: true,
    description: cred.description ?? '',
    primaryField: cred.primaryField,
    scopeMode: cred.allowedRealms !== null ? 'scoped' : 'unscoped',
    allowedRealms: [...(cred.allowedRealms ?? [])],
  })
  resetFormTransient()

  const metaList = cred.fieldMeta.length
    ? cred.fieldMeta
    : [{ name: cred.primaryField || 'value', secret: true }]

  // 所有已有字段以未回填态初始化，不自动解密；按需通过「加载已有值」一次性回填
  formFields.value = metaList.map((meta) =>
    makeFieldRow({
      name: meta.name,
      existingKey: meta.name,
      existingUnloaded: true,
      existingLabel: meta.label,
      existingSecret: meta.secret,
      existingMultiline: Boolean(meta.multiline),
      isMultiline: Boolean(meta.multiline),
    }),
  )
  primaryRowUid.value =
    formFields.value.find((r) => r.name === cred.primaryField)?.uid ??
    formFields.value[0]?.uid ??
    null
}

const hasUnloadedRows = computed(() =>
  formFields.value.some((row) => row.existingKey && row.existingUnloaded && !row.value),
)

async function loadAllValuesForEdit() {
  const cred = props.credential
  if (!cred || !props.hasMasterKey || formLoadingValues.value) return
  const seq = revealSeq
  formLoadingValues.value = true
  formError.value = null
  try {
    const res = await api.revealCredential(cred.id, { scope: 'all' })
    if (seq !== revealSeq) return
    applyRevealedValuesToEditRows(formFields.value, res.fields ?? {})
    for (const row of formFields.value) {
      if (row.value.includes('\n')) row.isMultiline = true
    }
  } catch (err) {
    if (seq !== revealSeq) return
    formError.value = errMsg(err, 'error.loadSecretsFailed')
  } finally {
    if (seq === revealSeq) formLoadingValues.value = false
  }
}

function onFormLabelInput(val: string) {
  form.label = val
  newTouched.label = true
  if (props.mode === 'new' && !form.slugTouched) form.slug = deriveCredentialSlug(val)
}

function onFormSlugInput(val: string) {
  form.slug = val
  newTouched.slug = true
  form.slugTouched = val.trim().length > 0
}

function addField() {
  if (formFields.value.length < CREDENTIAL_FIELDS_MAX) formFields.value.push(makeFieldRow())
}

const primaryRowUid = ref<string | null>(null)

const isClearedExistingRow = (row: FormFieldRow) =>
  Boolean(row.existingKey && !row.existingUnloaded && !row.value.length)

const isRowEligiblePrimary = (row: FormFieldRow) =>
  !isClearedExistingRow(row) && Boolean(row.name.trim())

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

function fieldValuePlaceholder(row: FormFieldRow): string {
  if (row.existingUnloaded) return ct('form.fieldKeepExistingPlaceholder')
  return row.existingKey
    ? ct('form.fieldClearRemovesPlaceholder')
    : ct('form.fieldValuePlaceholder')
}

function fieldValueAria(row: FormFieldRow): string {
  return ct('form.fieldValueAria', { field: row.name.trim() || ct('form.fieldFallbackName') })
}

const multilineTextareas = new Map<string, HTMLTextAreaElement>()
const setMultilineRef = (uid: string, el: unknown) => {
  const ta = (el as { textareaRef?: HTMLTextAreaElement } | null)?.textareaRef
  if (ta) multilineTextareas.set(uid, ta)
  else multilineTextareas.delete(uid)
}
async function revealMultilineRow(row: FormFieldRow) {
  row.showPlain = true
  await nextTick()
  multilineTextareas.get(row.uid)?.focus()
}
const isMultilineMasked = (row: FormFieldRow) =>
  row.isMultiline && !row.showPlain && row.value.length > 0
const canToggleRowVisibility = (row: FormFieldRow) =>
  !(row.existingUnloaded && !row.value) && !(row.isMultiline && !row.value)
const rowVisibilityTitle = (row: FormFieldRow) =>
  row.existingUnloaded && !row.value
    ? ct('form.unloadedSecretRevealTitle')
    : row.isMultiline && !row.value
      ? ct('form.multilineEmptyHideTitle')
      : undefined
const multilineMaskedLabel = (val: string) => {
  const lines = countTextLines(val)
  return lines <= 1 ? ct('form.multilineMaskedMetaOne') : ct('form.multilineMaskedMeta', { lines })
}

function onEditFieldValueInput(row: FormFieldRow) {
  newTouched.fields = true
  if (row.value.includes('\n')) row.isMultiline = true
  if (row.isMultiline && row.value.length > 0 && !row.showPlain) row.showPlain = true
  if (row.existingUnloaded && !row.value) row.showPlain = false
}

// 粘贴含换行的私钥/多行凭据时自动切为多行输入，并维持当前遮蔽状态防肩窥
async function onSinglelinePaste(event: ClipboardEvent, row: FormFieldRow) {
  const pasted = event.clipboardData?.getData('text/plain')
  if (!pasted || !/[\r\n]/.test(pasted)) return
  event.preventDefault()
  const input = event.target as HTMLInputElement | null
  const start = input?.selectionStart ?? row.value.length
  const end = input?.selectionEnd ?? row.value.length
  row.value = row.value.slice(0, start) + pasted + row.value.slice(end)
  row.isMultiline = true
  newTouched.fields = true
  if (row.showPlain) {
    await nextTick()
    multilineTextareas.get(row.uid)?.focus()
  }
}

const toggleFormRealm = (realm: string) => ((newTouched.realms = true), toggleRealmIn(form, realm))
const addFormCustomRealm = () => (
  (newTouched.realms = true),
  commitCustomRealm(formCustomRealm, formCustomRealmError, form)
)

const formRealmChoices = computed(() =>
  normalizeSlugList([...props.knownRealms, ...form.allowedRealms]),
)
const formRealmsValue = computed(() =>
  form.scopeMode === 'scoped' ? normalizeSlugList(form.allowedRealms) : null,
)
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
  props.mode === 'edit' && props.credential
    ? buildCredentialUpdateFields(props.credential, formFields.value, effectivePrimaryField.value)
    : null,
)

// 核对编辑态变动项，接入 SaveBar 变更预览与离开确认
const editDirtyChanges = computed<SaveBarChange[]>(() => {
  if (props.mode !== 'edit' || !props.credential || !editUpdatePlan.value) return []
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

const newHasInput = computed(
  () =>
    props.mode === 'new' &&
    Boolean(
      form.label.trim() ||
      form.slug.trim() ||
      form.description.trim() ||
      form.scopeMode !== 'unscoped' ||
      form.allowedRealms.length > 0 ||
      formFields.value.length > 1 ||
      formFields.value.some((r, idx) => {
        const clean = r.name.trim().toLowerCase()
        return r.value.length > 0 || (idx === 0 ? clean !== 'value' : clean !== '')
      }),
    ),
)
const isFormDirty = computed(() =>
  props.mode === 'edit'
    ? editDirtyChanges.value.length > 0
    : props.mode === 'new' && newHasInput.value,
)
watch(isFormDirty, (dirty) => emit('dirtyChange', dirty), { immediate: true })

const createValidation = computed(() =>
  props.mode === 'new'
    ? validateCredentialCreateForm({
        hasMasterKey: props.hasMasterKey,
        label: form.label,
        slug: form.slug,
        scopeMode: form.scopeMode,
        allowedRealms: form.allowedRealms,
        rows: formFields.value,
      })
    : null,
)
const formValidationProblem = computed(() => {
  if (props.mode === 'read') return null
  if (props.mode === 'new') return createValidation.value?.firstProblem ?? null
  if (!props.hasMasterKey) return ct('validation.noMasterKeySave')
  if (!form.label.trim()) return ct('validation.labelRequired')
  if (form.scopeMode === 'scoped' && !form.allowedRealms.length)
    return ct('validation.realmRequired')
  return validateCredentialEditRows(formFields.value)
})
const visibleFormProblem = computed(() =>
  props.mode === 'new' && createValidation.value
    ? resolveVisibleCreateProblem(createValidation.value, newTouched, newSubmitAttempted.value)
    : formValidationProblem.value,
)
const newLabelError = computed(() =>
  props.mode === 'new' && (newSubmitAttempted.value || newTouched.label)
    ? (createValidation.value?.label ?? undefined)
    : undefined,
)
const newSlugError = computed(() =>
  props.mode === 'new' && (newSubmitAttempted.value || newTouched.slug)
    ? (createValidation.value?.slug ?? undefined)
    : undefined,
)
const saveBarCount = computed(() =>
  props.mode === 'edit' ? editDirtyChanges.value.length : newHasInput.value ? 1 : 0,
)

async function submitForm() {
  if (formSaving.value || formLoadingValues.value) return
  if (props.mode === 'new') newSubmitAttempted.value = true
  if (form.scopeMode === 'scoped' && formCustomRealm.value.trim() && !addFormCustomRealm()) {
    formError.value = formCustomRealmError.value
    return
  }
  if (formValidationProblem.value) return
  if (props.mode === 'edit' && editDirtyChanges.value.length === 0) return
  formSaving.value = true
  formError.value = null

  try {
    if (props.mode === 'new') {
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
        fields,
        allowedRealms: formRealmsValue.value,
      })
      clearFormSensitiveValues(true)
      clearLocalSecrets()
      hasUnsavedChanges.value = false
      toast.add({ title: ct('toast.saved', { slug: created.slug }), color: 'success' })
      emit('saved', created, true)
      return
    }

    const cred = props.credential
    const plan = editUpdatePlan.value
    if (!cred || !plan) return

    const payload: UpdateCredentialRequest = {
      label: form.label.trim(),
      description: form.description.trim() || null,
      primaryField: plan.primaryField,
      fieldMeta: plan.fieldMeta,
      allowedRealms: formRealmsValue.value,
      ...(Object.keys(plan.fieldsToSet).length ? { fields: plan.fieldsToSet } : {}),
      ...(plan.removeFields.length ? { removeFields: plan.removeFields } : {}),
    }

    const updated = await api.updateCredential(cred.id, payload)
    clearFormSensitiveValues(true)
    clearLocalSecrets()
    externalUpdateNotice.value = false
    hasUnsavedChanges.value = false
    toast.add({ title: ct('toast.updated', { slug: updated.slug }), color: 'success' })
    emit('saved', updated, false)
  } catch (err) {
    formError.value = errMsg(err, 'error.saveFailed')
  } finally {
    formSaving.value = false
  }
}

function reloadLatestForEdit() {
  if (!props.credential) return
  externalUpdateNotice.value = false
  initEditForm(props.credential)
}

const dismissExternalUpdateNotice = () => (externalUpdateNotice.value = false)

async function requestCancelForm() {
  if (formSaving.value) return
  if (isFormDirty.value && !(await confirmDiscard(DISCARD_EDIT))) return
  if (formSaving.value || props.mode === 'read') return
  externalUpdateNotice.value = false
  clearFormSensitiveValues(true)
  clearLocalSecrets()
  emit('cancelForm')
}

watch(
  () => [props.mode, props.credential?.id, props.credential?.updatedAt] as const,
  ([nextMode, nextId, nextUpdatedAt], prev) => {
    const [prevMode, prevId, prevUpdatedAt] = prev ?? []
    if (nextMode === 'new') {
      externalUpdateNotice.value = false
      if (prevMode === 'new') return
      initNewForm()
    } else if (nextMode === 'edit' && props.credential) {
      const sameEditingCred = prevMode === 'edit' && prevId === nextId
      if (sameEditingCred && prevUpdatedAt !== nextUpdatedAt) {
        if (isFormDirty.value || externalUpdateNotice.value) {
          externalUpdateNotice.value = true
          return
        }
      } else if (sameEditingCred) {
        return
      }
      externalUpdateNotice.value = false
      initEditForm(props.credential)
    } else {
      externalUpdateNotice.value = false
      clearFormSensitiveValues(true)
      clearLocalSecrets()
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  clearLocalSecrets()
  clearFormSensitiveValues(true)
  multilineTextareas.clear()
  if (slugCopyTimer) {
    clearTimeout(slugCopyTimer)
    slugCopyTimer = null
  }
})

defineExpose({ isDirty: () => isFormDirty.value, requestCancelForm })
</script>

<template>
  <article
    class="k-pane editor-pane"
    :class="{ 'is-single-col': mode !== 'read', 'is-editing': mode !== 'read' }"
  >
    <!-- 手机端返回栏 -->
    <div v-if="showBack" class="k-mobile-back mobile-back-bar">
      <UButton
        v-if="mode !== 'read'"
        size="sm"
        color="neutral"
        variant="ghost"
        :icon="icons.cancel"
        :disabled="formSaving"
        class="shrink-0 whitespace-nowrap"
        @click="requestCancelForm"
      >
        {{ mode === 'new' ? ct('action.backToList') : ct('action.exitEdit') }}
      </UButton>
      <UButton
        v-else
        size="sm"
        color="neutral"
        variant="ghost"
        :icon="icons.back"
        class="shrink-0 whitespace-nowrap"
        @click="emit('back')"
      >
        {{ ct('action.backToList') }}
      </UButton>

      <div v-if="mode === 'read' && credential" class="mobile-bar-actions">
        <UButton
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.copy"
          :title="copyPlaceholderTitle(credential)"
          class="shrink-0 whitespace-nowrap"
          @click="copy(placeholderOf(credential.slug))"
        >
          {{ ct('action.copyPlaceholder') }}
        </UButton>
        <UButton
          size="xs"
          :icon="icons.edit"
          :disabled="!hasMasterKey"
          class="shrink-0 whitespace-nowrap"
          @click="emit('enterEdit')"
        >
          {{ ct('action.edit') }}
        </UButton>
        <UButton
          size="xs"
          color="error"
          variant="outline"
          :icon="icons.remove"
          class="shrink-0 whitespace-nowrap"
          @click="emit('requestDelete')"
        >
          {{ t('common.delete') }}
        </UButton>
      </div>
      <span v-else-if="mode !== 'read'" class="k-truncate mobile-bar-title">
        {{
          mode === 'new'
            ? ct('action.newCredential')
            : ct('form.mobileEditTitle', { slug: credential?.slug ?? '' })
        }}
      </span>
    </div>

    <!-- 阅读态 -->
    <template v-if="mode === 'read' && credential">
      <header class="k-pane-head editor-head">
        <div class="head-main">
          <div class="head-identity">
            <div class="head-title-row">
              <h1>{{ credential.label }}</h1>
            </div>

            <div class="head-status-line">
              <CredentialScopePopover
                :credential="credential"
                :known-realms="knownRealms"
                :api-keys="apiKeys"
                @updated="emit('updated', $event)"
              />

              <time :datetime="credential.updatedAt" :title="formatTime(credential.updatedAt)">
                {{ ct('read.updatedRelative', { time: formatRelative(credential.updatedAt) }) }}
              </time>

              <button
                type="button"
                class="status-copy-id"
                :title="ct('read.copySlugTitle', { slug: credential.slug })"
                :aria-label="ct('read.copySlugAria', { slug: credential.slug })"
                @click="copySlug"
              >
                <span class="status-id-prefix">{{ ct('read.slugPrefix') }}</span>
                <code class="status-id-code font-mono" :title="credential.slug">{{
                  credential.slug
                }}</code>
                <UIcon
                  :name="slugCopied ? icons.check : icons.copy"
                  class="k-icon-12 status-inline-icon"
                  :class="{ 'is-copied': slugCopied }"
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>

          <div class="head-actions">
            <UButton
              size="sm"
              :icon="icons.edit"
              :disabled="!hasMasterKey"
              @click="emit('enterEdit')"
            >
              {{ ct('action.edit') }}
            </UButton>
            <UButton
              size="sm"
              color="neutral"
              variant="outline"
              :icon="icons.copy"
              @click="copy(placeholderOf(credential.slug))"
            >
              {{ ct('action.copyPlaceholder') }}
            </UButton>
            <UButton
              size="sm"
              color="error"
              variant="outline"
              :icon="icons.remove"
              @click="emit('requestDelete')"
            >
              {{ t('common.delete') }}
            </UButton>
          </div>
        </div>
      </header>

      <div class="k-pane-scroll editor-scroll">
        <div class="k-read-layout cred-read-layout">
          <div class="read-main">
            <NoteLine v-if="!hasMasterKey" tone="warning">{{ ct('noMasterKeyRead') }}</NoteLine>

            <section
              v-if="credential.description?.trim()"
              class="k-callout"
              :aria-label="ct('form.descriptionLabel')"
            >
              <span class="summary-label">
                <UIcon :name="icons.file" class="k-icon-13" aria-hidden="true" />
                <span>{{ ct('form.descriptionLabel') }}</span>
              </span>
              <p class="m-0">{{ credential.description }}</p>
            </section>

            <section class="k-section" :aria-label="ct('form.fieldsHeading')">
              <SectionHeading :title="ct('form.fieldsHeading')" :icon="icons.keys">
                <template #hint>
                  <span class="k-count">{{ displayFields.length }}</span>
                </template>
                <template v-if="displayFields.length > 0 && hasMasterKey" #actions>
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    :icon="allFieldsShown ? icons.hide : icons.reveal"
                    :loading="revealingAll"
                    @click="toggleAllFields"
                  >
                    {{ allFieldsShown ? ct('read.hideAll') : ct('read.showAll') }}
                  </UButton>
                </template>
              </SectionHeading>

              <NoteLine v-if="revealError" tone="error" flush>{{ revealError }}</NoteLine>

              <div class="kv-clean-list">
                <div v-for="field in displayFields" :key="field.name" class="kv-clean-row">
                  <div class="kv-label-col">
                    <span class="kv-label-top">
                      <code class="kv-key font-mono">{{ field.name }}</code>
                      <span
                        v-if="field.name === credential.primaryField && displayFields.length > 1"
                        class="k-tag"
                      >
                        {{ ct('field.defaultTag') }}
                      </span>
                    </span>
                  </div>

                  <div class="kv-val-col">
                    <span
                      v-if="!isFieldRevealed(field.name)"
                      class="kv-val-mask"
                      :aria-label="ct('read.hiddenAria')"
                      >••••••••••••</span
                    >
                    <pre v-else-if="isFieldMultiline(field)" class="k-code-box kv-val-pre">{{
                      revealedValues[field.name]
                    }}</pre>
                    <span v-else class="kv-val-text" :title="revealedValues[field.name]">
                      {{ revealedValues[field.name] }}
                    </span>
                  </div>

                  <div class="kv-ops">
                    <UButton
                      size="xs"
                      color="neutral"
                      variant="ghost"
                      :icon="isFieldRevealed(field.name) ? icons.hide : icons.reveal"
                      :loading="Boolean(revealingFields[field.name])"
                      :disabled="!hasMasterKey"
                      @click="toggleFieldReveal(field.name)"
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
                      @click="copyFieldValue(field)"
                    >
                      {{ t('common.copy') }}
                    </UButton>
                    <UButton
                      size="xs"
                      color="neutral"
                      variant="ghost"
                      :icon="icons.linkChain"
                      :title="copyPlaceholderTitle(credential, field.name)"
                      @click="copyFieldRef(field.name)"
                    >
                      {{ ct('action.copyRef') }}
                    </UButton>
                  </div>
                </div>
              </div>
            </section>
          </div>

          <!-- 单一辅助轨实例：容器 >= 800px 并排置右，更窄时自然下沉 -->
          <aside class="cred-read-rail" :aria-label="ct('read.auxRailAria')">
            <CredentialReadRail v-bind="readRailProps" :show-delete="false" />
          </aside>
        </div>
      </div>
    </template>

    <!-- 新建 / 编辑 KV 凭据表单 -->
    <template v-else-if="mode === 'new' || (mode === 'edit' && credential)">
      <header class="k-pane-head editor-head">
        <div class="head-main">
          <div class="head-identity">
            <div class="head-title-row">
              <h1>
                {{
                  mode === 'new'
                    ? ct('action.newCredential')
                    : ct('form.editTitle', { slug: credential!.slug })
                }}
              </h1>
            </div>
            <div v-if="mode === 'edit' && credential" class="head-status-line">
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
              :icon="mode === 'new' ? icons.back : icons.cancel"
              :disabled="formSaving"
              @click="requestCancelForm"
            >
              {{ mode === 'new' ? ct('action.back') : ct('action.exitEdit') }}
            </UButton>
          </div>
        </div>
      </header>

      <div class="k-pane-scroll editor-scroll is-editing">
        <div class="form-stack">
          <NoteLine v-if="!hasMasterKey" tone="warning">{{ ct('form.noMasterKey') }}</NoteLine>

          <NoteLine
            v-if="mode === 'edit' && externalUpdateNotice && credential"
            tone="warning"
            flush
          >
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
                @click="dismissExternalUpdateNotice"
              >
                {{ ct('form.dismissNotice') }}
              </UButton>
            </template>
          </NoteLine>

          <section class="k-section" :aria-label="ct('form.basicHeading')">
            <SectionHeading :title="ct('form.basicHeading')" :icon="icons.file" />

            <div class="form-row-2">
              <UFormField :label="ct('form.nameLabel')" :error="newLabelError" required>
                <UInput
                  :model-value="form.label"
                  :maxlength="CREDENTIAL_LABEL_MAX"
                  :placeholder="ct('form.namePlaceholder')"
                  class="w-full"
                  @update:model-value="(v) => onFormLabelInput(String(v ?? ''))"
                  @blur="newTouched.label = true"
                />
              </UFormField>

              <UFormField
                v-if="mode === 'new'"
                :label="ct('form.slugLabel')"
                :error="newSlugError"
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
                  @blur="newTouched.slug = true"
                />
              </UFormField>

              <UFormField v-else :label="ct('form.slugLabel')">
                <UInput :model-value="form.slug" disabled class="w-full font-mono" />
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
          </section>

          <section class="k-section" :aria-label="ct('form.fieldsHeading')">
            <SectionHeading :title="ct('form.fieldsHeading')" :icon="icons.keys">
              <template #actions>
                <UButton
                  v-if="mode === 'edit' && hasUnloadedRows && hasMasterKey"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :icon="icons.reveal"
                  :loading="formLoadingValues"
                  @click="loadAllValuesForEdit"
                >
                  {{ ct('form.loadExistingValues') }}
                </UButton>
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

            <div class="edit-field-list">
              <div v-for="row in formFields" :key="row.uid" class="edit-field-row">
                <div class="edit-field-key-col">
                  <div v-if="row.existingKey" class="kv-label-col">
                    <span class="kv-label-top">
                      <code class="kv-key font-mono">{{ row.name }}</code>
                      <span v-if="isPrimaryFormRow(row)" class="k-tag">{{
                        ct('field.defaultTag')
                      }}</span>
                    </span>
                  </div>
                  <div v-else class="kv-label-col">
                    <UInput
                      v-model="row.name"
                      size="sm"
                      maxlength="64"
                      :placeholder="ct('form.fieldKeyPlaceholder')"
                      :aria-label="ct('form.fieldKeyAria')"
                      class="w-full font-mono"
                      autocomplete="off"
                      spellcheck="false"
                      @update:model-value="newTouched.fields = true"
                      @blur="newTouched.fields = true"
                    />
                    <span v-if="isPrimaryFormRow(row)" class="k-tag mt-1 self-start">{{
                      ct('field.defaultTag')
                    }}</span>
                  </div>
                </div>

                <div class="edit-field-val-col">
                  <button
                    v-if="isMultilineMasked(row)"
                    type="button"
                    class="edit-multiline-mask"
                    :aria-label="fieldValueAria(row)"
                    @click="revealMultilineRow(row)"
                  >
                    <span class="kv-val-mask" aria-hidden="true">••••••••••••</span>
                    <span class="edit-multiline-meta tabular-nums">
                      {{ multilineMaskedLabel(row.value) }}
                    </span>
                  </button>
                  <UTextarea
                    v-else-if="row.isMultiline"
                    :ref="(el) => setMultilineRef(row.uid, el)"
                    v-model="row.value"
                    :rows="3"
                    autoresize
                    :maxrows="10"
                    :placeholder="fieldValuePlaceholder(row)"
                    :aria-label="fieldValueAria(row)"
                    class="w-full font-mono"
                    autocomplete="off"
                    spellcheck="false"
                    @update:model-value="onEditFieldValueInput(row)"
                    @blur="newTouched.fields = true"
                  />
                  <UInput
                    v-else
                    v-model="row.value"
                    size="sm"
                    :type="row.showPlain ? 'text' : 'password'"
                    :placeholder="fieldValuePlaceholder(row)"
                    :aria-label="fieldValueAria(row)"
                    class="w-full font-mono"
                    autocomplete="off"
                    spellcheck="false"
                    @paste="onSinglelinePaste($event, row)"
                    @update:model-value="onEditFieldValueInput(row)"
                    @blur="newTouched.fields = true"
                  />
                </div>

                <div class="edit-field-ops-col">
                  <UButton
                    type="button"
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    :icon="row.showPlain ? icons.hide : icons.reveal"
                    :disabled="!canToggleRowVisibility(row)"
                    :aria-pressed="row.showPlain"
                    :title="rowVisibilityTitle(row)"
                    class="shrink-0 whitespace-nowrap"
                    @click="row.showPlain = !row.showPlain"
                  >
                    {{ row.showPlain ? ct('action.hide') : ct('action.show') }}
                  </UButton>
                  <UButton
                    v-if="formFields.length > 1 && !isPrimaryFormRow(row)"
                    type="button"
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    :icon="icons.check"
                    :disabled="!isRowEligiblePrimary(row)"
                    class="shrink-0 whitespace-nowrap"
                    @click="setPrimaryFormRow(row)"
                  >
                    {{ ct('action.setDefault') }}
                  </UButton>
                  <UButton
                    v-if="formFields.length > 1"
                    type="button"
                    size="xs"
                    color="error"
                    variant="ghost"
                    :icon="icons.remove"
                    class="shrink-0 whitespace-nowrap"
                    @click="removeFormField(row.uid)"
                  >
                    {{ ct('action.removeField') }}
                  </UButton>
                </div>
              </div>
            </div>

            <p v-if="mode === 'edit'" class="text-xs text-muted">
              {{
                hasUnloadedRows && hasMasterKey
                  ? ct('form.editSecretHint')
                  : ct('form.editSecretLoadedHint')
              }}
            </p>
          </section>

          <section class="k-section" :aria-label="ct('scope.heading')">
            <SectionHeading :title="ct('scope.heading')" :icon="icons.sliders" />

            <div class="scope-editor-row">
              <SegmentedChoice
                v-model="form.scopeMode"
                :items="formScopeOptions"
                :label="ct('scope.policyLabel')"
              />
              <div v-if="form.scopeMode === 'scoped'" class="realm-chip-row">
                <UButton
                  v-for="r in formRealmChoices"
                  :key="r"
                  type="button"
                  size="xs"
                  :color="form.allowedRealms.includes(r) ? 'primary' : 'neutral'"
                  :variant="form.allowedRealms.includes(r) ? 'solid' : 'outline'"
                  :icon="form.allowedRealms.includes(r) ? icons.check : icons.realm"
                  :aria-pressed="form.allowedRealms.includes(r)"
                  :label="r"
                  :title="r"
                  :ui="slugBtnUi"
                  class="max-w-full font-mono"
                  @click="toggleFormRealm(r)"
                />
                <div class="k-slug-add">
                  <UInput
                    v-model="formCustomRealm"
                    size="xs"
                    :placeholder="ct('scope.addRealmPlaceholder')"
                    :aria-label="ct('scope.customRealmAria')"
                    :color="formCustomRealmError ? 'error' : undefined"
                    class="custom-realm-input"
                    @keydown.enter="onCustomSlugEnter($event, addFormCustomRealm)"
                    @blur="formCustomRealm.trim() && addFormCustomRealm()"
                  />
                  <UButton
                    type="button"
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :icon="icons.add"
                    :disabled="!formCustomRealm.trim()"
                    class="shrink-0 whitespace-nowrap"
                    @click="addFormCustomRealm"
                  >
                    {{ ct('action.add') }}
                  </UButton>
                </div>
              </div>
            </div>

            <p v-if="formCustomRealmError" class="text-xs text-error" role="alert">
              {{ formCustomRealmError }}
            </p>

            <p class="text-xs text-muted tabular-nums">{{ formScopeHint }}</p>
          </section>

          <NoteLine v-if="formError" tone="error" flush>{{ formError }}</NoteLine>

          <SaveBar
            :count="saveBarCount"
            :saving="formSaving"
            :problem="visibleFormProblem"
            :changes="mode === 'edit' ? editDirtyChanges : undefined"
            :allow-empty-save="mode === 'new'"
            always-show
            submit-type="button"
            :discard-label="ct('action.discard')"
            :save-label="mode === 'new' ? ct('action.saveCredential') : ct('action.saveChanges')"
            @discard="requestCancelForm"
            @save="submitForm"
          />
        </div>
      </div>
    </template>
  </article>
</template>

<style scoped>
.editor-pane {
  --canvas-max: 1320px;
}
.editor-pane.is-single-col {
  --canvas-max: 880px;
}
.mobile-bar-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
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
.scope-editor-row,
.realm-chip-row {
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
.head-actions,
.realm-chip-row {
  gap: 6px;
}
.status-copy-id {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  min-width: 0;
  padding: 0 5px;
  border: 1px solid transparent;
  background: transparent;
  font-size: 12px;
  line-height: 1.45;
  color: var(--ui-text-dimmed);
  cursor: pointer;
}
.status-copy-id:hover {
  border-color: var(--ui-border-accented);
  background: var(--ui-bg-muted);
  color: var(--ui-text-highlighted);
}
.status-id-prefix {
  flex: none;
  white-space: nowrap;
  color: var(--ui-text-dimmed);
}
.status-id-code {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  letter-spacing: 0.01em;
}
.status-inline-icon.is-copied {
  color: var(--ui-success);
}
.editor-scroll {
  container-type: inline-size;
}
.editor-scroll.is-editing {
  padding-bottom: 0;
}
.read-main,
.cred-read-rail {
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}
@container (min-width: 800px) {
  .cred-read-layout {
    grid-template-columns: minmax(0, 1fr) 296px;
    gap: 24px;
    align-items: start;
  }
  .cred-read-rail {
    position: sticky;
    top: 0;
    max-height: calc(100vh - 14rem);
    overflow-y: auto;
    padding: 0 4px 0 20px;
    border-left: 1px solid var(--ui-border);
  }
}
.summary-label {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
}
.kv-clean-list,
.edit-field-list {
  display: flex;
  flex-direction: column;
}
.kv-clean-row,
.edit-field-row {
  display: grid;
  grid-template-columns: 152px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 10px 4px;
  border-bottom: 1px solid var(--ui-border);
}
.edit-field-row {
  align-items: start;
  padding-inline: 0;
}
.edit-field-row:last-child {
  border-bottom: 0;
}
.kv-clean-row:hover {
  background: var(--ui-bg-muted);
}
.kv-label-col,
.edit-field-key-col,
.edit-field-val-col {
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
.kv-key {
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
.kv-val-pre {
  padding: 6px 8px;
  word-break: break-all;
}
.kv-ops,
.edit-field-ops-col {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  flex: none;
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
.edit-multiline-mask {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  min-height: 4.5rem;
  padding: 8px 10px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-muted);
  text-align: left;
  cursor: pointer;
}
.edit-multiline-mask:hover {
  border-color: var(--ui-rule);
}
.edit-multiline-meta {
  flex: none;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.scope-editor-row {
  gap: 10px;
}
.custom-realm-input {
  width: 9rem;
  max-width: 100%;
}
@container (max-width: 560px) {
  .form-row-2,
  .kv-clean-row,
  .edit-field-row {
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
@media (pointer: coarse) {
  .status-copy-id {
    min-height: 36px;
    padding: 4px 6px;
  }
  .kv-ops,
  .edit-field-ops-col {
    gap: 6px;
  }
}
</style>
