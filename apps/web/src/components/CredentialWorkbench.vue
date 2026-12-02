<script setup lang="ts">
import {
  CREDENTIAL_DESCRIPTION_MAX,
  CREDENTIAL_FIELDS_MAX,
  CREDENTIAL_LABEL_MAX,
  CredentialFieldName,
  CredentialSlug,
  defaultFieldMetaForKind,
  defaultPrimaryFieldForKind,
  getCredentialFieldLabel,
  getCredentialKindLabel,
  localizeContractMessage,
  normalizeSlugList,
  SceneSlug,
  type ApiKeyView,
  type CredentialFieldMeta,
  type CredentialKind,
  type CredentialMeta,
  type CredentialReferenceItem,
  type UpdateCredentialRequest,
} from '@kioku/contracts'
import type { DropdownMenuItem } from '@nuxt/ui'
import { useToast } from '@nuxt/ui/composables'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { confirmDiscard, DISCARD_EDIT, hasUnsavedChanges } from '../composables/unsavedChanges'
import { useCopy } from '../composables/useCopy'
import {
  applyRevealedValuesToEditRows,
  buildCredentialUpdateFields,
  canKeyAccessCredential,
  deriveCredentialSlug,
  formatCredentialPlaceholder,
  validateCredentialEditRows,
  type EditableCredentialFieldRow,
} from '../credentials'
import { activeLocale, t, WEB_MESSAGES, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import { isImeComposing } from '../keyboard'
import { CREDENTIAL_KIND_ORDER, credentialFieldLabel, credentialKindIcons } from '../labels'
import { placeholderOf } from '../placeholders'
import { formatRelative, formatTime } from '../time'
import CredentialReadRail from './CredentialReadRail.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import NoteLine from './ui/NoteLine.vue'
import SaveBar, { type SaveBarChange } from './ui/SaveBar.vue'
import SectionHeading from './ui/SectionHeading.vue'

interface FormFieldRow extends EditableCredentialFieldRow {
  uid: string
  showPlain: boolean
}

const props = withDefaults(
  defineProps<{
    mode: 'read' | 'edit' | 'new'
    credential: CredentialMeta | null
    initialKind?: CredentialKind
    hasMasterKey: boolean
    knownRealms: readonly string[]
    apiKeys: readonly ApiKeyView[]
    references: readonly CredentialReferenceItem[]
    referencesLoading?: boolean
    referencesError?: boolean
    showBack?: boolean
  }>(),
  { initialKind: 'secret', referencesLoading: false, referencesError: false, showBack: false },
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
const kindLabel = (kind: CredentialKind) => getCredentialKindLabel(kind, activeLocale.value)
const localizeIssue = (issue: string | undefined, fallback: CredSubKey) =>
  issue ? localizeContractMessage(issue, activeLocale.value) : ct(fallback)

function localizedFieldLabel(kind: CredentialKind, name: string, explicit?: string): string {
  const clean = explicit?.trim()
  const loc = getCredentialFieldLabel(kind, name, activeLocale.value)
  if (!clean) return loc !== name ? loc : credentialFieldLabel(kind, name)
  return loc !== name &&
    (['zh-CN', 'zh-TW', 'en'] as const).some(
      (l) => clean === getCredentialFieldLabel(kind, name, l),
    )
    ? loc
    : clean
}

function localizeEditRowError(msg: string | null): string | null {
  if (!msg || activeLocale.value === 'zh-CN') return msg
  const zh = WEB_MESSAGES['zh-CN']
  for (const k of [
    'validation.plainLoading',
    'validation.fieldKeyInvalid',
    'validation.atLeastOneField',
  ] as const) {
    if (msg === zh[`credentials.${k}`]) return ct(k)
  }
  if (
    msg === zh['credentials.validation.maxFields'].replace('{max}', String(CREDENTIAL_FIELDS_MAX))
  ) {
    return ct('validation.maxFields', { max: CREDENTIAL_FIELDS_MAX })
  }
  for (const k of ['validation.duplicateFieldKey', 'validation.missingNewFieldValue'] as const) {
    const [pre = '', suf = ''] = zh[`credentials.${k}`].split('{name}')
    if (msg.startsWith(pre) && msg.endsWith(suf)) {
      return ct(k, { name: msg.slice(pre.length, msg.length - suf.length) })
    }
  }
  return localizeContractMessage(msg, activeLocale.value)
}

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

// 明文与已显露机密严格只放组件局部 ref，切换凭据或卸载立即清空，绝不进查询缓存
const plainValues = ref<Record<string, string>>({})
const revealedSecrets = ref<Record<string, string>>({})
const plainLoading = ref(false)
const plainLoadFailed = ref(false)
const formLoadingSecrets = ref(false)
const revealingFields = ref<Record<string, boolean>>({})
const revealingAll = ref(false)
const copyingField = ref<string | null>(null)
const revealError = ref<string | null>(null)
let revealSeq = 0
let secretRevealSeq = 0
let copySeq = 0

function clearLocalSecrets() {
  revealSeq++
  secretRevealSeq++
  copySeq++
  plainValues.value = {}
  revealedSecrets.value = {}
  plainLoading.value = false
  plainLoadFailed.value = false
  revealingFields.value = {}
  revealingAll.value = false
  copyingField.value = null
  formLoadingSecrets.value = false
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

// 阅读态展示的字段元数据
const displayFields = computed<readonly CredentialFieldMeta[]>(() => {
  const cred = props.credential
  if (!cred) return []
  return cred.fieldMeta.length
    ? cred.fieldMeta
    : [{ name: cred.primaryField || 'value', secret: true }]
})

const secretFieldList = computed(() => displayFields.value.filter((f) => f.secret))
const hasPlainFields = computed(() => displayFields.value.some((f) => !f.secret))
const allSecretsShown = computed(
  () =>
    secretFieldList.value.length > 0 &&
    secretFieldList.value.every((f) => Object.hasOwn(revealedSecrets.value, f.name)),
)

async function loadPlainFieldsFor(cred: CredentialMeta) {
  if (!props.hasMasterKey || !cred.fieldMeta.some((f) => !f.secret)) return
  const seq = ++revealSeq
  plainLoading.value = true
  revealError.value = null
  try {
    const res = await api.revealCredential(cred.id, { scope: 'plain' })
    if (seq !== revealSeq) return
    plainValues.value = { ...(res.fields ?? {}) }
  } catch (err) {
    if (seq !== revealSeq) return
    revealError.value = errMsg(err, 'error.loadPlainFailed')
  } finally {
    if (seq === revealSeq) plainLoading.value = false
  }
}

async function toggleSecretField(fieldName: string) {
  const cred = props.credential
  if (!cred || !props.hasMasterKey) return
  if (Object.hasOwn(revealedSecrets.value, fieldName)) {
    secretRevealSeq++
    revealedSecrets.value = omitKey(revealedSecrets.value, fieldName)
    if (revealingFields.value[fieldName]) {
      revealingFields.value = omitKey(revealingFields.value, fieldName)
    }
    return
  }
  if (revealingFields.value[fieldName]) return
  const rSeq = revealSeq
  const sSeq = secretRevealSeq
  revealingFields.value = { ...revealingFields.value, [fieldName]: true }
  revealError.value = null
  try {
    const res = await api.revealCredential(cred.id, { field: fieldName })
    if (rSeq !== revealSeq || sSeq !== secretRevealSeq) return
    if (res.value !== undefined) {
      revealedSecrets.value = { ...revealedSecrets.value, [fieldName]: res.value }
    }
  } catch (err) {
    if (rSeq !== revealSeq || sSeq !== secretRevealSeq) return
    revealError.value = errMsg(err, 'error.loadSecretFailed')
  } finally {
    if (rSeq === revealSeq && sSeq === secretRevealSeq && revealingFields.value[fieldName]) {
      revealingFields.value = omitKey(revealingFields.value, fieldName)
    }
  }
}

async function toggleAllSecrets() {
  const cred = props.credential
  if (!cred || !props.hasMasterKey) return
  if (allSecretsShown.value) {
    secretRevealSeq++
    revealedSecrets.value = {}
    revealingFields.value = {}
    revealingAll.value = false
    return
  }
  if (revealingAll.value) return
  const rSeq = revealSeq
  const sSeq = secretRevealSeq
  revealingAll.value = true
  revealError.value = null
  try {
    const res = await api.revealCredential(cred.id, { scope: 'all' })
    if (rSeq !== revealSeq || sSeq !== secretRevealSeq) return
    const next: Record<string, string> = {}
    const all = res.fields ?? {}
    for (const f of secretFieldList.value) {
      if (Object.hasOwn(all, f.name)) next[f.name] = all[f.name]!
    }
    revealedSecrets.value = next
  } catch (err) {
    if (rSeq !== revealSeq || sSeq !== secretRevealSeq) return
    revealError.value = errMsg(err, 'error.loadSecretFailed')
  } finally {
    if (rSeq === revealSeq && sSeq === secretRevealSeq) revealingAll.value = false
  }
}

// 盲复制：未展开的机密字段直接按需取值并写入剪贴板，绝不把明文写进组件响应状态
async function copyFieldValue(field: CredentialFieldMeta) {
  const cred = props.credential
  if (!cred || !props.hasMasterKey) return
  const rSeq = revealSeq
  const cSeq = ++copySeq
  const cached = field.secret ? revealedSecrets.value : plainValues.value
  if (Object.hasOwn(cached, field.name)) {
    copyingField.value = null
    await copy(cached[field.name]!)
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

function fieldDisplayText(field: CredentialFieldMeta): string {
  if (field.secret) return revealedSecrets.value[field.name] ?? ''
  return hasPlainFields.value ? (plainValues.value[field.name] ?? '—') : '—'
}

function fieldDisplayTitle(field: CredentialFieldMeta): string | undefined {
  return (
    (field.secret ? revealedSecrets.value[field.name] : plainValues.value[field.name]) ?? undefined
  )
}

function isFieldMultiline(field: CredentialFieldMeta): boolean {
  const val =
    (field.secret ? revealedSecrets.value[field.name] : plainValues.value[field.name]) ?? ''
  return Boolean(field.multiline) || val.includes('\n')
}

const isPrimaryFormRow = (row: FormFieldRow) =>
  formFields.value.length > 1 &&
  row.name.trim().toLowerCase() === form.primaryField.trim().toLowerCase()

function copyFieldRef(fieldName: string) {
  if (props.credential) void copy(formatCredentialPlaceholder(props.credential, fieldName))
}

// 阅读态行内允许场域直改 Popover
const scopePopoverOpen = ref(false)
const scopeSaving = ref(false)
const scopeDraft = reactive({ scoped: false, allowedRealms: [] as string[] })
const scopeCustomRealm = ref('')
const scopeCustomRealmError = ref<string | null>(null)

watch(scopePopoverOpen, (visible) => {
  const cred = props.credential
  if (!visible || !cred) return
  scopeDraft.scoped = cred.allowedRealms !== null
  scopeDraft.allowedRealms = [...(cred.allowedRealms ?? [])]
  scopeCustomRealm.value = ''
  scopeCustomRealmError.value = null
})
watch(scopeCustomRealm, () => {
  scopeCustomRealmError.value = null
})
watch(
  () => scopeDraft.scoped,
  (scoped) => {
    if (!scoped) scopeCustomRealmError.value = null
  },
)

function sameRealms(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === null && b === null) return true
  if (a === null || b === null) return false
  return normalizeSlugList(a).join('\n') === normalizeSlugList(b).join('\n')
}

const inlineScopeLabel = computed(() => {
  const cred = props.credential
  if (!cred || cred.allowedRealms === null) return ct('realm.unscoped')
  if (!cred.allowedRealms.length) return ct('realm.empty')
  return ct('scope.inlineScoped', { realms: cred.allowedRealms.join(ct('listSep')) })
})

const scopeRealmChoices = computed(() =>
  normalizeSlugList([...props.knownRealms, ...scopeDraft.allowedRealms]),
)
const scopeDraftPreviewRealms = computed(() =>
  scopeDraft.scoped ? normalizeSlugList(scopeDraft.allowedRealms) : null,
)
const scopeDraftDirty = computed(
  () =>
    Boolean(props.credential) &&
    !sameRealms(scopeDraftPreviewRealms.value, props.credential!.allowedRealms),
)
const scopeDraftInvalid = computed(() => scopeDraft.scoped && scopeDraft.allowedRealms.length === 0)
const scopeDraftMatchedKeyCount = computed(
  () =>
    props.apiKeys.filter((k) =>
      canKeyAccessCredential(k, { allowedRealms: scopeDraftPreviewRealms.value }),
    ).length,
)
const scopeDraftHint = computed(() => {
  if (scopeDraftInvalid.value) return ct('scope.selectAtLeastOne')
  const count = scopeDraftMatchedKeyCount.value
  return count === 1 ? ct('scope.matchedKeysOne') : ct('scope.matchedKeysMany', { count })
})

const toggleScopeDraftRealm = (realm: string) => toggleRealmIn(scopeDraft, realm)
const addScopeDraftRealm = () =>
  commitCustomRealm(scopeCustomRealm, scopeCustomRealmError, scopeDraft)

function onCustomSlugEnter(event: KeyboardEvent, commit: () => boolean) {
  if (isImeComposing(event)) return
  event.preventDefault()
  commit()
}

async function applyScopeDraft() {
  const cred = props.credential
  if (!cred || scopeSaving.value) return
  if (scopeDraft.scoped && scopeCustomRealm.value.trim() && !addScopeDraftRealm()) return
  if (!scopeDraftDirty.value || scopeDraftInvalid.value) return
  scopeSaving.value = true
  try {
    const updated = await api.updateCredential(cred.id, {
      allowedRealms: scopeDraftPreviewRealms.value,
    })
    scopePopoverOpen.value = false
    toast.add({ title: ct('toast.realmsUpdated'), color: 'success' })
    emit('updated', updated)
  } catch (err) {
    toast.add({ title: errMsg(err, 'error.updateRealmsFailed'), color: 'error' })
  } finally {
    scopeSaving.value = false
  }
}

// ---- 新建 / 编辑复合凭据表单 ----

const templateOptions = computed(() =>
  CREDENTIAL_KIND_ORDER.map((kind) => ({
    value: kind,
    label: kindLabel(kind),
    icon: credentialKindIcons[kind],
  })),
)
const formScopeOptions = computed<{ value: 'scoped' | 'unscoped'; label: string }[]>(() => [
  { value: 'scoped', label: ct('scope.scoped') },
  { value: 'unscoped', label: ct('realm.unscoped') },
])

let nextRowUid = 1
const makeRowUid = () => `f-${nextRowUid++}`
const makeFieldRow = (overrides: Partial<FormFieldRow> = {}): FormFieldRow => ({
  uid: makeRowUid(),
  name: '',
  label: '',
  secret: true,
  multiline: false,
  preset: false,
  existingKey: null,
  existingUnloaded: false,
  originalPlainValue: null,
  value: '',
  showPlain: false,
  ...overrides,
})

const form = reactive({
  kind: 'secret' as CredentialKind,
  label: '',
  slug: '',
  slugTouched: false,
  description: '',
  primaryField: 'value',
  scopeMode: 'scoped' as 'scoped' | 'unscoped',
  allowedRealms: [] as string[],
})
const formFields = ref<FormFieldRow[]>([])
const formCustomRealm = ref('')
const formCustomRealmError = ref<string | null>(null)
const formSaving = ref(false)
const formError = ref<string | null>(null)
const externalUpdateNotice = ref(false)

watch(formCustomRealm, () => {
  formCustomRealmError.value = null
})
watch(
  () => form.scopeMode,
  (mode) => {
    if (mode !== 'scoped') formCustomRealmError.value = null
  },
)

function clearFormSensitiveValues(dropRows = false) {
  for (const row of formFields.value) {
    row.value = ''
    row.originalPlainValue = null
    row.showPlain = false
  }
  if (dropRows) formFields.value = []
}

function buildRowsForTemplate(
  kind: CredentialKind,
  preservedValues: ReadonlyMap<string, string> = new Map(),
  customRows: readonly FormFieldRow[] = [],
): FormFieldRow[] {
  const presetRows = defaultFieldMetaForKind(kind).map((meta) =>
    makeFieldRow({
      name: meta.name,
      secret: meta.secret,
      multiline: Boolean(meta.multiline),
      preset: true,
      value: preservedValues.get(meta.name) ?? '',
    }),
  )
  const presetNames = new Set(presetRows.map((r) => r.name))
  return [
    ...presetRows,
    ...customRows.filter((r) => !presetNames.has(r.name)).map((r) => ({ ...r, uid: makeRowUid() })),
  ]
}

function resetFormTransient() {
  formCustomRealm.value = ''
  formCustomRealmError.value = null
  formError.value = null
  externalUpdateNotice.value = false
}

function initNewForm(kind: CredentialKind) {
  clearFormSensitiveValues(true)
  clearLocalSecrets()
  Object.assign(form, {
    kind,
    label: '',
    slug: '',
    slugTouched: false,
    description: '',
    primaryField: defaultPrimaryFieldForKind(kind),
    scopeMode: 'unscoped',
    allowedRealms: [],
  })
  formFields.value = buildRowsForTemplate(kind)
  resetFormTransient()
}

async function loadPlainFieldsForEdit(cred: CredentialMeta) {
  if (!props.hasMasterKey) return
  const seq = ++revealSeq
  plainLoading.value = true
  plainLoadFailed.value = false
  formError.value = null
  try {
    const res = await api.revealCredential(cred.id, { scope: 'plain' })
    if (seq !== revealSeq) return
    applyRevealedValuesToEditRows(formFields.value, res.fields ?? {})
  } catch (err) {
    if (seq !== revealSeq) return
    plainLoadFailed.value = true
    formError.value = errMsg(err, 'error.loadPlainFailed')
  } finally {
    if (seq === revealSeq) plainLoading.value = false
  }
}

async function initEditForm(cred: CredentialMeta) {
  clearFormSensitiveValues(true)
  clearLocalSecrets()
  scopePopoverOpen.value = false
  Object.assign(form, {
    kind: cred.kind,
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

  // 所有已有字段统一以未回填态初始化，仅在受控读取回填后才标记为已加载，杜绝加载中或失败保存时误删
  formFields.value = metaList.map((meta) =>
    makeFieldRow({
      name: meta.name,
      label: meta.label ?? '',
      secret: meta.secret,
      multiline: Boolean(meta.multiline),
      preset: true,
      existingKey: meta.name,
      existingUnloaded: true,
    }),
  )

  // 进入编辑态仅加载非机密字段回填，机密字段默认保持留空不覆盖
  if (props.hasMasterKey && metaList.some((m) => !m.secret)) {
    await loadPlainFieldsForEdit(cred)
  }
}

const hasUnloadedSecretRows = computed(() =>
  formFields.value.some(
    (row) => row.existingKey && row.existingUnloaded && row.secret && !row.value,
  ),
)

async function loadAllSecretsForEdit() {
  const cred = props.credential
  if (!cred || !props.hasMasterKey || formLoadingSecrets.value) return
  const seq = revealSeq
  formLoadingSecrets.value = true
  formError.value = null
  try {
    const res = await api.revealCredential(cred.id, { scope: 'all' })
    if (seq !== revealSeq) return
    applyRevealedValuesToEditRows(formFields.value, res.fields ?? {})
    plainLoadFailed.value = false
  } catch (err) {
    if (seq !== revealSeq) return
    formError.value = errMsg(err, 'error.loadSecretsFailed')
  } finally {
    if (seq === revealSeq) formLoadingSecrets.value = false
  }
}

function switchTemplateKind(nextKind: CredentialKind) {
  if (props.mode !== 'new' || nextKind === form.kind) return
  const preserved = new Map<string, string>()
  const customRows: FormFieldRow[] = []
  for (const row of formFields.value) {
    if (row.value) preserved.set(row.name, row.value)
    if (!row.preset && (row.name.trim() || row.value)) customRows.push(row)
  }
  form.kind = nextKind
  form.primaryField = defaultPrimaryFieldForKind(nextKind)
  formFields.value = buildRowsForTemplate(nextKind, preserved, customRows)
}

function onFormLabelInput(val: string) {
  form.label = val
  if (props.mode === 'new' && !form.slugTouched) form.slug = deriveCredentialSlug(val)
}

function onFormSlugInput(val: string) {
  form.slug = val
  form.slugTouched = val.trim().length > 0
}

function addCustomField() {
  if (formFields.value.length < CREDENTIAL_FIELDS_MAX) formFields.value.push(makeFieldRow())
}

function removeFormField(uid: string) {
  if (formFields.value.length <= 1) return
  const target = formFields.value.find((r) => r.uid === uid)
  formFields.value = formFields.value.filter((r) => r.uid !== uid)
  if (target && target.name.trim().toLowerCase() === form.primaryField.trim().toLowerCase()) {
    const firstValid = formFields.value.find((r) => r.name.trim()) ?? formFields.value[0]
    if (firstValid) form.primaryField = firstValid.name.trim().toLowerCase()
  }
}

function fieldMenuItems(row: FormFieldRow): DropdownMenuItem[][] {
  const cleanName = row.name.trim().toLowerCase()
  const isPrimary = Boolean(cleanName && cleanName === form.primaryField)
  const mainGroup: DropdownMenuItem[] = [
    {
      label: isPrimary ? ct('fieldMenu.isDefaultRef') : ct('fieldMenu.setDefaultRef'),
      icon: icons.check,
      disabled: !cleanName || isPrimary,
      onSelect: () => {
        if (cleanName) form.primaryField = cleanName
      },
    },
    {
      label: row.secret ? ct('fieldMenu.makePlain') : ct('fieldMenu.makeSecret'),
      icon: row.secret ? icons.reveal : icons.lock,
      onSelect: () => {
        row.secret = !row.secret
        if (!row.secret) row.showPlain = true
      },
    },
    {
      label: row.multiline ? ct('fieldMenu.makeSingleline') : ct('fieldMenu.makeMultiline'),
      icon: icons.file,
      onSelect: () => {
        row.multiline = !row.multiline
      },
    },
  ]
  if (formFields.value.length <= 1) return [mainGroup]
  return [
    mainGroup,
    [
      {
        label: ct('fieldMenu.removeField'),
        icon: icons.remove,
        color: 'error',
        onSelect: () => removeFormField(row.uid),
      },
    ],
  ]
}

function fieldValuePlaceholder(row: FormFieldRow): string {
  if (row.existingUnloaded && !row.secret && plainLoading.value) {
    return ct('form.fieldLoadingPlaceholder')
  }
  return row.existingUnloaded
    ? ct('form.fieldKeepExistingPlaceholder')
    : ct('form.fieldValuePlaceholder')
}

function fieldValueAria(row: FormFieldRow): string {
  const field = row.label
    ? localizedFieldLabel(form.kind, row.name, row.label)
    : row.name || ct('form.fieldFallbackName')
  return ct('form.fieldValueAria', { field })
}

const onEditFieldValueInput = (row: FormFieldRow) => {
  if (row.existingUnloaded && !row.value) row.showPlain = false
}
const toggleFormRealm = (realm: string) => toggleRealmIn(form, realm)
const addFormCustomRealm = () => commitCustomRealm(formCustomRealm, formCustomRealmError, form)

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
    ? buildCredentialUpdateFields(
        props.credential,
        formFields.value,
        form.primaryField,
        localizedFieldLabel,
      )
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
  if (!sameRealms(formRealmsValue.value, cred.allowedRealms)) {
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
      formFields.value.some((r) => r.value.length > 0 || (!r.preset && r.name.trim())),
    ),
)
const isFormDirty = computed(() =>
  props.mode === 'edit'
    ? editDirtyChanges.value.length > 0
    : props.mode === 'new' && newHasInput.value,
)
watch(isFormDirty, (dirty) => emit('dirtyChange', dirty), { immediate: true })

const formValidationProblem = computed(() => {
  if (props.mode === 'read') return null
  if (!props.hasMasterKey) return ct('validation.noMasterKeySave')
  if (!form.label.trim()) return ct('validation.labelRequired')
  if (props.mode === 'new') {
    const slugCheck = CredentialSlug.safeParse(form.slug)
    if (!slugCheck.success) {
      return localizeIssue(slugCheck.error.issues[0]?.message, 'validation.slugInvalid')
    }
  }
  if (form.scopeMode === 'scoped' && !form.allowedRealms.length)
    return ct('validation.realmRequired')
  if (props.mode === 'edit') {
    return localizeEditRowError(
      validateCredentialEditRows(formFields.value, { plainLoading: plainLoading.value }),
    )
  }

  const seenNames = new Set<string>()
  let effectiveFieldCount = 0
  for (const row of formFields.value) {
    const cleanName = row.name.trim().toLowerCase()
    const hasVal = row.value.length > 0
    if (!hasVal && (row.preset || !cleanName)) continue
    const nameCheck = CredentialFieldName.safeParse(cleanName)
    if (!nameCheck.success) {
      return localizeIssue(nameCheck.error.issues[0]?.message, 'validation.fieldKeyInvalid')
    }
    if (!hasVal) return ct('validation.missingCustomFieldValue', { name: cleanName })
    if (seenNames.has(cleanName)) return ct('validation.duplicateFieldKey', { name: cleanName })
    seenNames.add(cleanName)
    effectiveFieldCount++
  }
  if (effectiveFieldCount === 0) return ct('validation.atLeastOneField')
  if (effectiveFieldCount > CREDENTIAL_FIELDS_MAX) {
    return ct('validation.maxFields', { max: CREDENTIAL_FIELDS_MAX })
  }
  return null
})

const saveBarCount = computed(() => {
  if (props.mode === 'edit') return editDirtyChanges.value.length
  return props.mode === 'new' && (!formValidationProblem.value || newHasInput.value) ? 1 : 0
})

async function submitForm() {
  if (formSaving.value || plainLoading.value) return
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
      const fieldsPayload: Record<string, string> = {}
      const fieldMeta: CredentialFieldMeta[] = []
      for (const row of formFields.value) {
        const cleanName = row.name.trim().toLowerCase()
        if (!cleanName || !row.value) continue
        fieldsPayload[cleanName] = row.value
        fieldMeta.push({
          name: cleanName,
          label: row.label.trim() || localizedFieldLabel(form.kind, cleanName),
          secret: row.secret,
          ...(row.multiline || row.value.includes('\n') ? { multiline: true } : {}),
        })
      }
      const normalizedPrimary = form.primaryField.trim().toLowerCase()
      const primaryField = Object.hasOwn(fieldsPayload, normalizedPrimary)
        ? normalizedPrimary
        : fieldMeta[0]!.name
      const created = await api.createCredential({
        slug: form.slug.trim().toLowerCase(),
        label: form.label.trim(),
        description: form.description.trim() || null,
        kind: form.kind,
        primaryField,
        fieldMeta,
        fields: fieldsPayload,
        allowedRealms: formRealmsValue.value,
      })
      clearFormSensitiveValues(true)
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
  void initEditForm(props.credential)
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
  () => [props.mode, props.credential?.id, props.credential?.updatedAt, props.initialKind] as const,
  ([nextMode, nextId, nextUpdatedAt, nextInitKind], prev) => {
    const [prevMode, prevId, prevUpdatedAt, prevInitKind] = prev ?? []
    scopePopoverOpen.value = false
    if (nextMode === 'new') {
      externalUpdateNotice.value = false
      if (prevMode === 'new' && prevInitKind === nextInitKind) return
      initNewForm(nextInitKind)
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
      void initEditForm(props.credential)
    } else {
      externalUpdateNotice.value = false
      clearFormSensitiveValues(true)
      clearLocalSecrets()
      if (nextMode === 'read' && props.credential) void loadPlainFieldsFor(props.credential)
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  clearLocalSecrets()
  clearFormSensitiveValues(true)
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
    :class="{
      'is-single-col': mode !== 'read',
      'is-editing': mode !== 'read',
    }"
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
              <span class="inline-badge">
                <UIcon
                  :name="credentialKindIcons[credential.kind]"
                  class="k-icon-12 k-icon-muted"
                  aria-hidden="true"
                />
                <span>{{ kindLabel(credential.kind) }}</span>
              </span>

              <UPopover
                v-model:open="scopePopoverOpen"
                :dismissible="!scopeSaving"
                :content="{ align: 'start', sideOffset: 6 }"
              >
                <button
                  type="button"
                  class="inline-chip"
                  :class="{ 'is-scoped': credential.allowedRealms !== null }"
                  :disabled="scopeSaving"
                  :aria-expanded="scopePopoverOpen"
                  :title="ct('scope.adjustTitle')"
                >
                  <UIcon
                    :name="credential.allowedRealms !== null ? icons.sliders : icons.globe"
                    class="k-icon-12 k-icon-muted"
                    aria-hidden="true"
                  />
                  <span class="k-truncate">{{ inlineScopeLabel }}</span>
                  <UIcon
                    :name="icons.chevronDown"
                    class="k-icon-12 inline-chip-caret"
                    aria-hidden="true"
                  />
                </button>
                <template #content>
                  <div class="k-popover">
                    <div class="k-popover-head">
                      <span class="pin-popover-title">
                        <UIcon
                          :name="icons.sliders"
                          class="k-icon-14 k-icon-muted"
                          aria-hidden="true"
                        />
                        <span>{{ ct('scope.heading') }}</span>
                      </span>
                      <span class="text-xs text-muted">
                        {{ scopeDraft.scoped ? ct('scope.statusScoped') : ct('realm.unscoped') }}
                      </span>
                    </div>

                    <div class="k-popover-body">
                      <div
                        class="pin-mode-list"
                        role="radiogroup"
                        :aria-label="ct('scope.policyLabel')"
                      >
                        <button
                          type="button"
                          role="radio"
                          class="k-mode-card"
                          :class="{ 'is-active': scopeDraft.scoped }"
                          :aria-checked="scopeDraft.scoped"
                          :disabled="scopeSaving"
                          @click="scopeDraft.scoped = true"
                        >
                          <span class="pin-mode-head">
                            <span class="pin-mode-name">
                              <UIcon :name="icons.sliders" class="k-icon-14" aria-hidden="true" />
                              <span>{{ ct('scope.scoped') }}</span>
                            </span>
                            <UIcon
                              v-if="scopeDraft.scoped"
                              :name="icons.check"
                              class="k-icon-14"
                              aria-hidden="true"
                            />
                          </span>
                          <span class="pin-mode-desc">{{ ct('scope.scopedDesc') }}</span>
                        </button>

                        <button
                          type="button"
                          role="radio"
                          class="k-mode-card"
                          :class="{ 'is-active': !scopeDraft.scoped }"
                          :aria-checked="!scopeDraft.scoped"
                          :disabled="scopeSaving"
                          @click="scopeDraft.scoped = false"
                        >
                          <span class="pin-mode-head">
                            <span class="pin-mode-name">
                              <UIcon :name="icons.globe" class="k-icon-14" aria-hidden="true" />
                              <span>{{ ct('realm.unscoped') }}</span>
                            </span>
                            <UIcon
                              v-if="!scopeDraft.scoped"
                              :name="icons.check"
                              class="k-icon-14"
                              aria-hidden="true"
                            />
                          </span>
                          <span class="pin-mode-desc">{{ ct('scope.unscopedDesc') }}</span>
                        </button>
                      </div>

                      <div v-if="scopeDraft.scoped" class="pin-scope-box">
                        <span class="pin-scope-label">{{ ct('scope.selectRealmsLabel') }}</span>
                        <div class="realm-chip-row">
                          <UButton
                            v-for="r in scopeRealmChoices"
                            :key="r"
                            type="button"
                            size="xs"
                            :color="scopeDraft.allowedRealms.includes(r) ? 'primary' : 'neutral'"
                            :variant="scopeDraft.allowedRealms.includes(r) ? 'solid' : 'outline'"
                            :icon="scopeDraft.allowedRealms.includes(r) ? icons.check : icons.realm"
                            :aria-pressed="scopeDraft.allowedRealms.includes(r)"
                            :disabled="scopeSaving"
                            :label="r"
                            :title="r"
                            :ui="slugBtnUi"
                            class="max-w-full font-mono"
                            @click="toggleScopeDraftRealm(r)"
                          />
                          <div class="k-slug-add">
                            <UInput
                              v-model="scopeCustomRealm"
                              size="xs"
                              :placeholder="ct('scope.addRealmPlaceholder')"
                              :aria-label="ct('scope.customRealmAria')"
                              :color="scopeCustomRealmError ? 'error' : undefined"
                              class="custom-realm-input"
                              :disabled="scopeSaving"
                              @keydown.enter="onCustomSlugEnter($event, addScopeDraftRealm)"
                              @blur="scopeCustomRealm.trim() && addScopeDraftRealm()"
                            />
                            <UButton
                              type="button"
                              size="xs"
                              color="neutral"
                              variant="outline"
                              :icon="icons.add"
                              :disabled="scopeSaving || !scopeCustomRealm.trim()"
                              class="shrink-0 whitespace-nowrap"
                              @click="addScopeDraftRealm"
                            >
                              {{ ct('action.add') }}
                            </UButton>
                          </div>
                        </div>
                        <p v-if="scopeCustomRealmError" class="text-xs text-error" role="alert">
                          {{ scopeCustomRealmError }}
                        </p>
                      </div>

                      <p
                        class="text-xs tabular-nums"
                        :class="scopeDraftInvalid ? 'text-error' : 'text-muted'"
                      >
                        {{ scopeDraftHint }}
                      </p>
                    </div>

                    <div class="k-popover-foot">
                      <UButton
                        size="xs"
                        color="neutral"
                        variant="ghost"
                        :disabled="scopeSaving"
                        @click="scopePopoverOpen = false"
                      >
                        {{ t('common.cancel') }}
                      </UButton>
                      <UButton
                        size="xs"
                        :icon="icons.check"
                        :loading="scopeSaving"
                        :disabled="!scopeDraftDirty || scopeDraftInvalid"
                        @click="applyScopeDraft"
                      >
                        {{ ct('scope.saveRealms') }}
                      </UButton>
                    </div>
                  </div>
                </template>
              </UPopover>

              <span class="status-sep" aria-hidden="true">·</span>
              <time :datetime="credential.updatedAt" :title="formatTime(credential.updatedAt)">
                {{ ct('read.updatedRelative', { time: formatRelative(credential.updatedAt) }) }}
              </time>
              <span class="status-sep" aria-hidden="true">·</span>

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
        <div class="k-read-layout has-rail cred-read-layout">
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
                <template v-if="secretFieldList.length > 0 && hasMasterKey" #actions>
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    :icon="allSecretsShown ? icons.hide : icons.reveal"
                    :loading="revealingAll"
                    @click="toggleAllSecrets"
                  >
                    {{ allSecretsShown ? ct('read.hideAll') : ct('read.showAll') }}
                  </UButton>
                </template>
              </SectionHeading>

              <NoteLine v-if="revealError" tone="error" flush>{{ revealError }}</NoteLine>

              <div class="kv-clean-list">
                <div v-for="field in displayFields" :key="field.name" class="kv-clean-row">
                  <div class="kv-label-col">
                    <span class="kv-label-top">
                      <span>{{
                        localizedFieldLabel(credential.kind, field.name, field.label)
                      }}</span>
                      <span
                        v-if="field.name === credential.primaryField && displayFields.length > 1"
                        class="k-tag"
                      >
                        {{ ct('field.defaultTag') }}
                      </span>
                    </span>
                    <span class="kv-label-key font-mono">{{ field.name }}</span>
                  </div>

                  <div class="kv-val-col">
                    <USkeleton
                      v-if="!field.secret && plainLoading && !(field.name in plainValues)"
                      class="h-4 w-44"
                    />
                    <span
                      v-else-if="field.secret && !(field.name in revealedSecrets)"
                      class="kv-val-mask"
                      :aria-label="ct('read.hiddenAria')"
                      >••••••••••••</span
                    >
                    <pre v-else-if="isFieldMultiline(field)" class="k-code-box kv-val-pre">{{
                      fieldDisplayText(field)
                    }}</pre>
                    <span v-else class="kv-val-text" :title="fieldDisplayTitle(field)">
                      {{ fieldDisplayText(field) }}
                    </span>
                  </div>

                  <div class="kv-ops">
                    <UButton
                      v-if="field.secret"
                      size="xs"
                      color="neutral"
                      variant="ghost"
                      :icon="field.name in revealedSecrets ? icons.hide : icons.reveal"
                      :loading="Boolean(revealingFields[field.name])"
                      :disabled="!hasMasterKey"
                      @click="toggleSecretField(field.name)"
                    >
                      {{ field.name in revealedSecrets ? ct('action.hide') : ct('action.show') }}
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

            <!-- 窄容器下辅助轨自然下沉 -->
            <div class="read-below-only">
              <CredentialReadRail v-bind="readRailProps" :show-delete="false" />
            </div>
          </div>

          <!-- 宽屏右侧 296px 辅助轨 -->
          <aside class="k-read-rail" :aria-label="ct('read.auxRailAria')">
            <div class="rail-scroll">
              <CredentialReadRail v-bind="readRailProps" :show-delete="false" />
            </div>
          </aside>
        </div>
      </div>
    </template>

    <!-- 新建 / 编辑复合凭据流 -->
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
              <span class="inline-badge">
                <UIcon
                  :name="credentialKindIcons[credential.kind]"
                  class="k-icon-12 k-icon-muted"
                  aria-hidden="true"
                />
                <span>{{ kindLabel(credential.kind) }}</span>
              </span>
              <span class="status-sep" aria-hidden="true">·</span>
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

          <div v-if="mode === 'new'" class="template-picker-wrap">
            <SegmentedChoice
              :model-value="form.kind"
              :items="templateOptions"
              :label="ct('form.templateLabel')"
              @update:model-value="switchTemplateKind"
            />
          </div>

          <section class="k-section" :aria-label="ct('form.basicHeading')">
            <SectionHeading :title="ct('form.basicHeading')" :icon="icons.file" />

            <div class="form-row-2">
              <UFormField :label="ct('form.nameLabel')" required>
                <UInput
                  :model-value="form.label"
                  :maxlength="CREDENTIAL_LABEL_MAX"
                  :placeholder="ct('form.namePlaceholder')"
                  class="w-full"
                  @update:model-value="(v) => onFormLabelInput(String(v ?? ''))"
                />
              </UFormField>

              <UFormField
                v-if="mode === 'new'"
                :label="ct('form.slugLabel')"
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
                  v-if="mode === 'edit' && hasUnloadedSecretRows && hasMasterKey"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :icon="icons.reveal"
                  :loading="formLoadingSecrets"
                  @click="loadAllSecretsForEdit"
                >
                  {{ ct('form.loadExistingValues') }}
                </UButton>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :icon="icons.add"
                  :disabled="formFields.length >= CREDENTIAL_FIELDS_MAX"
                  @click="addCustomField"
                >
                  {{ ct('form.addCustomField') }}
                </UButton>
              </template>
            </SectionHeading>

            <NoteLine v-if="mode === 'edit' && plainLoadFailed && credential" tone="warning" flush>
              {{ ct('form.plainLoadFailedNotice') }}
              <template v-if="hasMasterKey" #actions>
                <UButton
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.refresh"
                  :loading="plainLoading"
                  @click="loadPlainFieldsForEdit(credential)"
                >
                  {{ ct('form.retryLoadPlain') }}
                </UButton>
              </template>
            </NoteLine>

            <div class="edit-field-list">
              <div v-for="row in formFields" :key="row.uid" class="edit-field-row">
                <div class="edit-field-key-col">
                  <div v-if="row.preset || row.existingKey" class="kv-label-col">
                    <span class="kv-label-top">
                      <span>{{ localizedFieldLabel(form.kind, row.name, row.label) }}</span>
                      <span v-if="isPrimaryFormRow(row)" class="k-tag">{{
                        ct('field.defaultTag')
                      }}</span>
                    </span>
                    <span class="kv-label-key font-mono">{{ row.name }}</span>
                  </div>
                  <UInput
                    v-else
                    v-model="row.name"
                    size="sm"
                    maxlength="64"
                    :placeholder="ct('form.fieldKeyPlaceholder')"
                    :aria-label="ct('form.customFieldKeyAria')"
                    class="w-full font-mono"
                    autocomplete="off"
                    spellcheck="false"
                  />
                </div>

                <div class="edit-field-val-col">
                  <UTextarea
                    v-if="row.multiline"
                    v-model="row.value"
                    :rows="3"
                    autoresize
                    :maxrows="10"
                    :placeholder="fieldValuePlaceholder(row)"
                    :aria-label="fieldValueAria(row)"
                    class="w-full font-mono"
                    autocomplete="off"
                    spellcheck="false"
                  />
                  <div v-else class="k-input-row">
                    <UInput
                      v-model="row.value"
                      size="sm"
                      :type="row.secret && !row.showPlain ? 'password' : 'text'"
                      :placeholder="fieldValuePlaceholder(row)"
                      :aria-label="fieldValueAria(row)"
                      class="min-w-0 flex-1 font-mono"
                      autocomplete="off"
                      spellcheck="false"
                      @update:model-value="onEditFieldValueInput(row)"
                    />
                    <UButton
                      v-if="row.secret"
                      type="button"
                      size="xs"
                      color="neutral"
                      variant="ghost"
                      :icon="row.showPlain ? icons.hide : icons.reveal"
                      :disabled="row.existingUnloaded && !row.value"
                      :aria-pressed="row.showPlain"
                      :title="
                        row.existingUnloaded && !row.value
                          ? ct('form.unloadedSecretRevealTitle')
                          : undefined
                      "
                      class="shrink-0 whitespace-nowrap"
                      @click="row.showPlain = !row.showPlain"
                    >
                      {{ row.showPlain ? ct('action.hide') : ct('action.show') }}
                    </UButton>
                  </div>
                </div>

                <div class="edit-field-ops-col">
                  <UDropdownMenu
                    :items="fieldMenuItems(row)"
                    :content="{ align: 'end' }"
                    :ui="{ content: 'min-w-40' }"
                  >
                    <UButton
                      size="xs"
                      color="neutral"
                      variant="ghost"
                      :trailing-icon="icons.chevronDown"
                    >
                      {{ ct('form.fieldOptions') }}
                    </UButton>
                  </UDropdownMenu>
                </div>
              </div>
            </div>

            <p v-if="mode === 'edit'" class="text-xs text-muted">{{ ct('form.editSecretHint') }}</p>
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
            :problem="formValidationProblem"
            :changes="mode === 'edit' ? editDirtyChanges : undefined"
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
.status-sep {
  display: none;
}
.head-actions,
.realm-chip-row {
  gap: 6px;
}
.inline-badge,
.inline-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 7px;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  color: var(--ui-text-toned);
}
.inline-badge {
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
  white-space: nowrap;
}
.inline-chip {
  max-width: min(16rem, 100%);
  min-width: 0;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-bright);
  cursor: pointer;
}
.inline-chip:hover:not(:disabled) {
  border-color: var(--ui-rule);
  background: var(--ui-bg-muted);
  color: var(--ui-text-highlighted);
}
.inline-chip.is-scoped {
  border-color: var(--ui-rule);
  color: var(--ui-text-highlighted);
}
.inline-chip-caret {
  color: var(--ui-text-dimmed);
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
.pin-popover-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.pin-mode-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.pin-mode-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.pin-mode-name {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
}
.pin-mode-desc {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.k-mode-card.is-active .pin-mode-desc {
  color: var(--ui-on-selected-muted);
}
.pin-scope-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
}
.pin-scope-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-muted);
}
.editor-scroll {
  container-type: inline-size;
}
.editor-scroll.is-editing {
  padding-bottom: 0;
}
.cred-read-layout {
  --rail-width: 296px;
  --rail-max-height: calc(100vh - 14rem);
}
.read-main,
.read-below-only {
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}
.read-below-only {
  margin-top: 6px;
}
@container (min-width: 960px) {
  .cred-read-layout.has-rail .read-below-only {
    display: none;
  }
}
.rail-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 4px 0 20px;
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
.kv-clean-row {
  display: grid;
  grid-template-columns: 140px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 10px 4px;
  border-bottom: 1px solid var(--ui-border);
}
.kv-clean-row:hover {
  background: var(--ui-bg-muted);
}
.kv-label-col {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.kv-label-top {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  font-size: 13px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.kv-label-key {
  font-size: 12px;
  color: var(--ui-text-dimmed);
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
.kv-ops {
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
.template-picker-wrap {
  overflow-x: auto;
  padding-bottom: 2px;
}
.form-row-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.edit-field-row {
  display: grid;
  grid-template-columns: 156px minmax(0, 1fr) auto;
  align-items: start;
  gap: 12px;
  padding: 8px 0;
  border-bottom: 1px solid var(--ui-border);
}
.edit-field-row:last-child {
  border-bottom: 0;
}
.edit-field-key-col {
  min-width: 0;
  padding-top: 2px;
}
.edit-field-val-col {
  min-width: 0;
}
.edit-field-ops-col {
  flex: none;
  padding-top: 2px;
}
.scope-editor-row {
  gap: 10px;
}
.custom-realm-input {
  width: 9rem;
  max-width: 100%;
}
@container (max-width: 560px) {
  .form-row-2 {
    grid-template-columns: minmax(0, 1fr);
  }
  .kv-clean-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }
  .edit-field-row {
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 6px 8px;
  }
  .edit-field-key-col {
    grid-column: 1;
    grid-row: 1;
    padding-top: 0;
  }
  .edit-field-ops-col {
    grid-column: 2;
    grid-row: 1;
    padding-top: 0;
  }
  .edit-field-val-col {
    grid-column: 1 / -1;
    grid-row: 2;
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
  .head-actions {
    display: none;
  }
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
  .inline-chip {
    height: auto;
    min-height: 36px;
    padding: 4px 9px;
  }
  .status-copy-id {
    min-height: 36px;
    padding: 4px 6px;
  }
  .kv-ops {
    gap: 6px;
  }
}
</style>
