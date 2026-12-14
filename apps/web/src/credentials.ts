import {
  CREDENTIAL_FIELDS_MAX,
  CredentialFieldName,
  CredentialSlug,
  localizeContractMessage,
  matchCredentialQueryTier,
  normalizeSlugList,
  stripUrlCredentials,
  urlHasEmbeddedCredentials,
  type ApiKeyView,
  type CredentialFieldMeta,
  type CredentialKind,
  type CredentialMeta,
} from '@kioku/contracts'

import { activeLocale, t } from './i18n'

// 左侧场域筛选哨兵值，避开合法场域标识字符集，防止与真实场域重名
export const CREDENTIAL_REALM_ALL = '__all__'
export const CREDENTIAL_REALM_UNSCOPED = '__unscoped__'
export const CREDENTIAL_REALM_EMPTY = '__empty__'

export interface EditableCredentialFieldRow {
  name: string
  existingKey: string | null
  existingUnloaded: boolean
  originalValue: string | null
  value: string
  existingLabel?: string
  existingSecret?: boolean
  existingMultiline?: boolean
  secret?: boolean
  optional?: boolean
}

const PLAIN_URI_FIELD_NAMES = new Set(['url', 'endpoint', 'host'])

// 前端展示兜底：与服务端共用 contracts 的剥离逻辑，覆盖 userinfo、jdbc: 与敏感查询参数
export function stripDisplayUrlUserinfo(raw: string): string {
  return stripUrlCredentials(raw)
}

export function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || urlHasEmbeddedCredentials(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password
    )
  } catch {
    return false
  }
}

function formatCredentialUriPreview(uri: string): string {
  const safe = stripDisplayUrlUserinfo(uri)
  if (!safe) return ''
  return safe.replace(/^https?:\/\//i, '').replace(/\/+$/, '') || safe
}

export interface CredentialRealmsDisplay {
  text: string
  extraCount: number
  title?: string
  isMono: boolean
}

export function formatCredentialRealmsSummary(
  realms: readonly string[] | null,
  unscopedLabel: string,
  emptyLabel: string,
): CredentialRealmsDisplay {
  if (realms === null) return { text: unscopedLabel, extraCount: 0, isMono: false }
  if (!realms.length) return { text: emptyLabel, extraCount: 0, isMono: false }
  const full = realms.join(' · ')
  if (realms.length <= 2) return { text: full, extraCount: 0, title: full, isMono: true }
  return {
    text: realms.slice(0, 2).join(' · '),
    extraCount: realms.length - 2,
    title: full,
    isMono: true,
  }
}

export interface CredentialListMeta {
  username: string | null
  firstUri: string | null
  extraUriCount: number
  allUrisTitle: string
}

export function formatCredentialListMeta(
  cred: Pick<CredentialMeta, 'username' | 'uris'>,
): CredentialListMeta {
  const username = cred.username?.trim() || null
  const safeUris = cred.uris.map((u) => stripDisplayUrlUserinfo(u)).filter(Boolean)
  const firstUri = safeUris[0] ? formatCredentialUriPreview(safeUris[0]) : null
  return {
    username,
    firstUri,
    extraUriCount: safeUris.length > 1 ? safeUris.length - 1 : 0,
    allUrisTitle: safeUris.join('\n'),
  }
}

export function splitCredentialUrls(raw: string): string[] {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  return lines.length ? lines : ['']
}

export function joinCredentialUrls(urls: readonly string[]): string {
  return urls
    .map((u) => u.trim())
    .filter(Boolean)
    .join('\n')
}

export function formatCredentialListSubtitle(
  cred: Pick<CredentialMeta, 'username' | 'uris'>,
): { text: string; title: string } | null {
  const meta = formatCredentialListMeta(cred)
  const parts: string[] = []
  const fullParts: string[] = []
  if (meta.username) {
    parts.push(meta.username)
    fullParts.push(meta.username)
  }
  if (meta.firstUri) {
    parts.push(meta.extraUriCount > 0 ? `${meta.firstUri} +${meta.extraUriCount}` : meta.firstUri)
    fullParts.push(meta.allUrisTitle.replaceAll('\n', ', '))
  }
  if (!parts.length) return null
  return { text: parts.join(' · '), title: fullParts.join(' · ') }
}

export function selectReadDisplayFields(
  cred: Pick<CredentialMeta, 'primaryField' | 'fieldMeta' | 'uris' | 'username'>,
): {
  hasPlainSummary: boolean
  maskedFields: CredentialFieldMeta[]
} {
  const allFields: CredentialFieldMeta[] = cred.fieldMeta.length
    ? [...cred.fieldMeta]
    : [{ name: cred.primaryField || 'value', secret: true }]
  const hasUris = cred.uris.length > 0
  const hasUsername = Boolean(cred.username)
  const hasPlainSummary = hasUris || hasUsername

  const plainUriFields = allFields.filter((f) => !f.secret && PLAIN_URI_FIELD_NAMES.has(f.name))
  const solePlainUriName = hasUris && plainUriFields.length === 1 ? plainUriFields[0]!.name : null

  const maskedFields = allFields.filter((field) => {
    if (field.name === 'username' && !field.secret && hasUsername) return false
    if (solePlainUriName && field.name === solePlainUriName) return false
    return true
  })

  return { hasPlainSummary, maskedFields }
}

export interface CredentialUpdateFieldsPlan {
  fieldsToSet: Record<string, string>
  fieldMeta: CredentialFieldMeta[]
  removeFields: string[]
  primaryField: string
  effectiveFieldCount: number
  touchedFieldCount: number
}

// 将受控读取返回的字段值回填至编辑行，保留用户已手工输入的新值
export function applyRevealedValuesToEditRows<T extends EditableCredentialFieldRow>(
  rows: readonly T[],
  revealed: Readonly<Record<string, string>>,
): number {
  let filled = 0
  for (const row of rows) {
    if (!row.existingKey || !row.existingUnloaded) continue
    if (!Object.hasOwn(revealed, row.existingKey)) continue
    const val = revealed[row.existingKey]!
    const isPlain = (row.secret ?? row.existingSecret ?? true) === false
    const hasTyped = (isPlain ? row.value.trim() : row.value).length > 0
    if (!hasTyped) row.value = val
    row.originalValue = val
    row.existingUnloaded = false
    filled++
  }
  return filled
}

// 校验编辑态字段行：支持原地改名；未加载字段留空视为保留原值，已加载字段留空视为移除
export function validateCredentialEditRows(
  rows: readonly EditableCredentialFieldRow[],
): string | null {
  const seenNames = new Set<string>()
  let effectiveFieldCount = 0

  for (const row of rows) {
    if (row.existingKey) {
      const nextSecret = row.secret ?? row.existingSecret ?? true
      const effectiveVal = nextSecret === false ? row.value.trim() : row.value
      if (!row.existingUnloaded && !effectiveVal.length) continue
      const cleanName = row.name.trim().toLowerCase()
      const nameCheck = CredentialFieldName.safeParse(cleanName)
      if (!nameCheck.success) {
        const rawMsg = nameCheck.error.issues[0]?.message
        return rawMsg
          ? localizeContractMessage(rawMsg, activeLocale.value)
          : t('credentialsHelper.invalidFieldName')
      }
      if (seenNames.has(cleanName)) {
        return t('credentialsHelper.duplicateField', { name: cleanName })
      }
      seenNames.add(cleanName)
      effectiveFieldCount++
      continue
    }
    const cleanName = row.name.trim().toLowerCase()
    const effectiveVal = row.secret === false ? row.value.trim() : row.value
    const hasVal = effectiveVal.length > 0
    if (row.optional && !hasVal) continue
    if (!cleanName && !hasVal) continue
    const nameCheck = CredentialFieldName.safeParse(cleanName)
    if (!nameCheck.success) {
      const rawMsg = nameCheck.error.issues[0]?.message
      return rawMsg
        ? localizeContractMessage(rawMsg, activeLocale.value)
        : t('credentialsHelper.invalidFieldName')
    }
    if (!hasVal) return t('credentialsHelper.missingNewFieldValue', { name: cleanName })
    if (seenNames.has(cleanName)) return t('credentialsHelper.duplicateField', { name: cleanName })
    seenNames.add(cleanName)
    effectiveFieldCount++
  }

  if (effectiveFieldCount === 0) return t('credentialsHelper.emptyFields')
  if (effectiveFieldCount > CREDENTIAL_FIELDS_MAX) {
    return t('credentialsHelper.maxFields', { max: CREDENTIAL_FIELDS_MAX })
  }
  return null
}

// 构建编辑态 PATCH 所需的字段更新、元数据、删除清单与变动统计，支持原地改名且防止未加载字段被误删
export function buildCredentialUpdateFields(
  cred: Pick<CredentialMeta, 'primaryField' | 'fieldMeta'>,
  rows: readonly EditableCredentialFieldRow[],
  requestedPrimaryField: string,
): CredentialUpdateFieldsPlan {
  const fieldsToSet: Record<string, string> = {}
  const fieldMeta: CredentialFieldMeta[] = []
  let touchedFieldCount = 0

  for (const row of rows) {
    if (row.existingKey) {
      const origSecret = row.existingSecret ?? true
      const nextSecret = row.secret ?? origSecret
      const isPlain = nextSecret === false
      const effectiveVal = isPlain ? row.value.trim() : row.value
      if (!row.existingUnloaded && !effectiveVal) {
        continue
      }
      const cleanName = row.name.trim().toLowerCase() || row.existingKey
      const renamed = cleanName !== row.existingKey
      let valueChanged = false
      if (renamed) {
        if (effectiveVal.length > 0) {
          fieldsToSet[cleanName] = effectiveVal
        }
        valueChanged = true
      } else if (row.existingUnloaded) {
        if (effectiveVal.length > 0) {
          fieldsToSet[cleanName] = effectiveVal
          valueChanged = true
        }
      } else if (
        row.originalValue === null ||
        effectiveVal !== (isPlain ? row.originalValue.trim() : row.originalValue)
      ) {
        if (effectiveVal.length > 0) {
          fieldsToSet[cleanName] = effectiveVal
          valueChanged = true
        }
      }
      const secretChanged = nextSecret !== origSecret

      const nextMultiline =
        row.existingUnloaded && !effectiveVal.length
          ? Boolean(row.existingMultiline)
          : effectiveVal.includes('\n')
      fieldMeta.push({
        name: cleanName,
        ...(!renamed && row.existingLabel ? { label: row.existingLabel } : {}),
        secret: nextSecret,
        ...(nextMultiline ? { multiline: true } : {}),
      })
      if (valueChanged || secretChanged) touchedFieldCount++
    } else {
      const cleanName = row.name.trim().toLowerCase()
      const isSecret = row.secret ?? true
      const effectiveVal = isSecret ? row.value : row.value.trim()
      if (!cleanName || !effectiveVal) continue
      fieldsToSet[cleanName] = effectiveVal
      fieldMeta.push({
        name: cleanName,
        secret: isSecret,
        ...(effectiveVal.includes('\n') ? { multiline: true } : {}),
      })
      touchedFieldCount++
    }
  }

  const keptNames = new Set(fieldMeta.map((f) => f.name))
  const removeFields: string[] = []
  for (const orig of cred.fieldMeta) {
    if (!keptNames.has(orig.name) && !removeFields.includes(orig.name)) {
      removeFields.push(orig.name)
      touchedFieldCount++
    }
  }

  const normalizedPrimary = requestedPrimaryField.trim().toLowerCase()
  const primaryField = keptNames.has(normalizedPrimary)
    ? normalizedPrimary
    : (fieldMeta[0]?.name ?? cred.primaryField)

  return {
    fieldsToSet,
    fieldMeta,
    removeFields,
    primaryField,
    effectiveFieldCount: fieldMeta.length,
    touchedFieldCount,
  }
}

export interface CredentialCreateValidation {
  masterKey: string | null
  label: string | null
  slug: string | null
  realms: string | null
  fields: string | null
  firstProblem: string | null
}

export interface CredentialCreateTouched {
  label: boolean
  slug: boolean
  realms: boolean
  fields: boolean
}

export function validateCredentialCreateForm(input: {
  hasMasterKey: boolean
  label: string
  slug: string
  scopeMode: 'scoped' | 'unscoped'
  allowedRealms: readonly string[]
  rows: readonly Pick<EditableCredentialFieldRow, 'name' | 'value' | 'secret'>[]
}): CredentialCreateValidation {
  const masterKey = input.hasMasterKey ? null : t('credentials.validation.noMasterKeySave')
  const label = input.label.trim() ? null : t('credentials.validation.labelRequired')
  const slugCheck = CredentialSlug.safeParse(input.slug)
  const slug = slugCheck.success
    ? null
    : slugCheck.error.issues[0]?.message
      ? localizeContractMessage(slugCheck.error.issues[0].message, activeLocale.value)
      : t('credentials.validation.slugInvalid')
  const realms =
    input.scopeMode === 'scoped' && !input.allowedRealms.length
      ? t('credentials.validation.realmRequired')
      : null

  let fields: string | null = null
  const seenNames = new Set<string>()
  let effectiveFieldCount = 0
  const isInitialSingleEmpty =
    input.rows.length === 1 &&
    (input.rows[0]!.name.trim().toLowerCase() === 'value' ||
      input.rows[0]!.name.trim().toLowerCase() === 'password') &&
    input.rows[0]!.value.length === 0

  if (!isInitialSingleEmpty) {
    for (const row of input.rows) {
      const cleanName = row.name.trim().toLowerCase()
      const isSecret = row.secret ?? true
      const effectiveVal = isSecret ? row.value : row.value.trim()
      const hasVal = effectiveVal.length > 0
      if (!hasVal && !cleanName) continue
      const nameCheck = CredentialFieldName.safeParse(cleanName)
      if (!nameCheck.success) {
        const msg = nameCheck.error.issues[0]?.message
        fields = msg
          ? localizeContractMessage(msg, activeLocale.value)
          : t('credentials.validation.fieldKeyInvalid')
        break
      }
      if (!hasVal) {
        fields = t('credentials.validation.missingFieldValue', { name: cleanName })
        break
      }
      if (seenNames.has(cleanName)) {
        fields = t('credentials.validation.duplicateFieldKey', { name: cleanName })
        break
      }
      seenNames.add(cleanName)
      effectiveFieldCount++
    }
  }
  if (!fields && effectiveFieldCount === 0) {
    fields = t('credentials.validation.atLeastOneField')
  } else if (!fields && effectiveFieldCount > CREDENTIAL_FIELDS_MAX) {
    fields = t('credentials.validation.maxFields', { max: CREDENTIAL_FIELDS_MAX })
  }

  const firstProblem = masterKey ?? label ?? slug ?? realms ?? fields
  return { masterKey, label, slug, realms, fields, firstProblem }
}

// 新建凭据仅展示已触碰字段或提交尝试后的校验错误，避免打开空白表单即标红
export function resolveVisibleCreateProblem(
  validation: CredentialCreateValidation,
  touched: CredentialCreateTouched,
  submitAttempted: boolean,
): string | null {
  if (validation.masterKey) return validation.masterKey
  if ((submitAttempted || touched.label) && validation.label) return validation.label
  if ((submitAttempted || touched.slug) && validation.slug) return validation.slug
  if ((submitAttempted || touched.realms) && validation.realms) return validation.realms
  if ((submitAttempted || touched.fields) && validation.fields) return validation.fields
  return null
}

export function buildCredentialCreateFields(
  rows: readonly Pick<EditableCredentialFieldRow, 'name' | 'value' | 'secret'>[],
  requestedPrimaryField: string,
): {
  fields: Record<string, string>
  fieldMeta: CredentialFieldMeta[]
  primaryField: string
} {
  const fields: Record<string, string> = {}
  const fieldMeta: CredentialFieldMeta[] = []
  for (const row of rows) {
    const cleanName = row.name.trim().toLowerCase()
    const isSecret = row.secret ?? true
    const effectiveVal = isSecret ? row.value : row.value.trim()
    if (!cleanName || !effectiveVal) continue
    fields[cleanName] = effectiveVal
    fieldMeta.push({
      name: cleanName,
      secret: isSecret,
      ...(effectiveVal.includes('\n') ? { multiline: true } : {}),
    })
  }
  const normalizedPrimary = requestedPrimaryField.trim().toLowerCase()
  const primaryField = Object.hasOwn(fields, normalizedPrimary)
    ? normalizedPrimary
    : fieldMeta[0]!.name
  return { fields, fieldMeta, primaryField }
}

export interface UnifiedCreateFieldsInput {
  urls: readonly string[]
  username: string
  fieldRows: readonly Pick<EditableCredentialFieldRow, 'name' | 'value' | 'secret'>[]
}

export function composeUnifiedCreateRows(input: UnifiedCreateFieldsInput): {
  kind: CredentialKind
  rows: { name: string; value: string; secret: boolean }[]
  hasPayloadField: boolean
} {
  const joinedUrl = joinCredentialUrls(input.urls)
  const trimmedUsername = input.username.trim()
  const hasLoginMeta = joinedUrl.length > 0 || trimmedUsername.length > 0

  const rows: { name: string; value: string; secret: boolean }[] = []
  if (joinedUrl) rows.push({ name: 'url', value: joinedUrl, secret: false })
  if (trimmedUsername) rows.push({ name: 'username', value: trimmedUsername, secret: false })
  for (const row of input.fieldRows) {
    rows.push({ name: row.name, value: row.value, secret: row.secret ?? true })
  }
  const hasPayloadField = input.fieldRows.some((r) => {
    const val = r.secret === false ? r.value.trim() : r.value
    return r.name.trim().length > 0 && val.length > 0
  })

  return {
    kind: hasLoginMeta ? 'login' : 'secret',
    rows,
    hasPayloadField,
  }
}

export function validateUnifiedCreateForm(input: {
  hasMasterKey: boolean
  label: string
  slug: string
  urls: readonly string[]
  username: string
  scopeMode: 'scoped' | 'unscoped'
  allowedRealms: readonly string[]
  fieldRows: readonly Pick<EditableCredentialFieldRow, 'name' | 'value' | 'secret'>[]
}): CredentialCreateValidation {
  const composed = composeUnifiedCreateRows(input)
  const base = validateCredentialCreateForm({
    hasMasterKey: input.hasMasterKey,
    label: input.label,
    slug: input.slug,
    scopeMode: input.scopeMode,
    allowedRealms: input.allowedRealms,
    rows: composed.rows,
  })
  if (!base.fields && !composed.hasPayloadField) {
    const fields = t('credentials.validation.atLeastOneField')
    return {
      ...base,
      fields,
      firstProblem: base.masterKey ?? base.label ?? base.slug ?? base.realms ?? fields,
    }
  }
  return base
}

export function buildUnifiedCreatePayload(
  input: UnifiedCreateFieldsInput,
  requestedPrimaryField?: string,
): {
  kind: CredentialKind
  fields: Record<string, string>
  fieldMeta: CredentialFieldMeta[]
  primaryField: string
} {
  const composed = composeUnifiedCreateRows(input)
  const firstValidField = input.fieldRows.find((r) => {
    const val = r.secret === false ? r.value.trim() : r.value
    return r.name.trim().length > 0 && val.length > 0
  })
  const preferredPrimary = requestedPrimaryField?.trim() || firstValidField?.name || ''
  const built = buildCredentialCreateFields(composed.rows, preferredPrimary)
  return { kind: composed.kind, ...built }
}

export interface EditCredentialPartition {
  canHoistUrl: boolean
  urlRow: EditableCredentialFieldRow | null
  canHoistUsername: boolean
  usernameRow: EditableCredentialFieldRow | null
  fieldRows: EditableCredentialFieldRow[]
}

// 拆分编辑态字段：明文 url/username 提升至基本信息区，其余全部字段（含默认字段）归入统一凭据字段列表
export function partitionCredentialForEdit(
  cred: Pick<CredentialMeta, 'primaryField' | 'fieldMeta' | 'uris' | 'username'>,
): EditCredentialPartition {
  const metaList: CredentialFieldMeta[] = cred.fieldMeta.length
    ? [...cred.fieldMeta]
    : [{ name: cred.primaryField || 'value', secret: true }]

  const primaryMeta = metaList.find((m) => m.name === cred.primaryField) ?? metaList[0]!
  const existingUrlMeta = metaList.find((m) => m.name === 'url')
  const hasOtherPlainUriField = metaList.some(
    (m) => !m.secret && (m.name === 'endpoint' || m.name === 'host'),
  )
  const canHoistUrl =
    !(existingUrlMeta && (existingUrlMeta.secret || existingUrlMeta.name === primaryMeta.name)) &&
    !(existingUrlMeta && hasOtherPlainUriField)

  const urlRow: EditableCredentialFieldRow | null = canHoistUrl
    ? existingUrlMeta
      ? cred.uris.length > 0
        ? {
            name: 'url',
            existingKey: 'url',
            existingUnloaded: false,
            originalValue: cred.uris.join('\n'),
            value: cred.uris.join('\n'),
            existingLabel: existingUrlMeta.label,
            existingSecret: false,
            secret: false,
            existingMultiline: Boolean(existingUrlMeta.multiline) || cred.uris.length > 1,
          }
        : {
            name: 'url',
            existingKey: 'url',
            existingUnloaded: true,
            originalValue: null,
            value: '',
            existingLabel: existingUrlMeta.label,
            existingSecret: false,
            secret: false,
            existingMultiline: Boolean(existingUrlMeta.multiline),
          }
      : {
          name: 'url',
          existingKey: null,
          existingUnloaded: false,
          originalValue: null,
          value: '',
          secret: false,
          optional: true,
        }
    : null

  const existingUsernameMeta = metaList.find((m) => m.name === 'username')
  const canHoistUsername = !(
    existingUsernameMeta &&
    (existingUsernameMeta.secret || existingUsernameMeta.name === primaryMeta.name)
  )

  const usernameRow: EditableCredentialFieldRow | null = canHoistUsername
    ? existingUsernameMeta
      ? cred.username !== null
        ? {
            name: 'username',
            existingKey: 'username',
            existingUnloaded: false,
            originalValue: cred.username,
            value: cred.username,
            existingLabel: existingUsernameMeta.label,
            existingSecret: false,
            secret: false,
            existingMultiline: Boolean(existingUsernameMeta.multiline),
          }
        : {
            name: 'username',
            existingKey: 'username',
            existingUnloaded: true,
            originalValue: null,
            value: '',
            existingLabel: existingUsernameMeta.label,
            existingSecret: false,
            secret: false,
            existingMultiline: Boolean(existingUsernameMeta.multiline),
          }
      : {
          name: 'username',
          existingKey: null,
          existingUnloaded: false,
          originalValue: null,
          value: '',
          secret: false,
          optional: true,
        }
    : null

  const hoistedNames = new Set<string>()
  if (canHoistUrl && existingUrlMeta) hoistedNames.add('url')
  if (canHoistUsername && existingUsernameMeta) hoistedNames.add('username')

  const fieldRows: EditableCredentialFieldRow[] = metaList
    .filter((m) => !hoistedNames.has(m.name))
    .map((m) => ({
      name: m.name,
      existingKey: m.name,
      existingUnloaded: true,
      originalValue: null,
      value: '',
      existingLabel: m.label,
      existingSecret: m.secret,
      secret: m.secret,
      existingMultiline: Boolean(m.multiline),
    }))

  return {
    canHoistUrl,
    urlRow,
    canHoistUsername,
    usernameRow,
    fieldRows,
  }
}

export function sameCredentialRealms(
  a: readonly string[] | null,
  b: readonly string[] | null,
): boolean {
  if (a === null && b === null) return true
  if (a === null || b === null) return false
  return normalizeSlugList(a).join('\n') === normalizeSlugList(b).join('\n')
}

export function sameCredentialTags(a: readonly string[], b: readonly string[]): boolean {
  return normalizeSlugList(a).join('\n') === normalizeSlugList(b).join('\n')
}

export function countTextLines(value: string): number {
  return value ? value.split(/\r?\n/).length : 0
}

// 与服务端 access/scope.ts 保持一致的失败即拒绝判定，用于实时统计有权注入凭据的访问密钥数量
export function canKeyAccessCredential(
  key: Pick<ApiKeyView, 'canResolveCredentials' | 'allowedRealms' | 'revokedAt'>,
  cred: { allowedRealms: readonly string[] | null },
): boolean {
  if (key.revokedAt) return false
  if (!key.canResolveCredentials) return false
  if (key.allowedRealms === null) return true
  const keyAllowed = normalizeSlugList(key.allowedRealms)
  if (!keyAllowed.length) return false
  const credAllowed = normalizeSlugList(cred.allowedRealms)
  if (!credAllowed.length) return false
  const allowedSet = new Set(keyAllowed)
  return credAllowed.some((r) => allowedSet.has(r))
}

const ZH_SLUG_HINTS: readonly [string, string][] = [
  ['生产', 'prod'],
  ['生產', 'prod'],
  ['预发', 'staging'],
  ['預發', 'staging'],
  ['测试', 'test'],
  ['測試', 'test'],
  ['开发', 'dev'],
  ['開發', 'dev'],
  ['数据库', 'db'],
  ['資料庫', 'db'],
  ['主库', 'pg-main'],
  ['主庫', 'pg-main'],
  ['缓存', 'redis'],
  ['快取', 'redis'],
  ['网关', 'gateway'],
  ['閘道', 'gateway'],
  ['令牌', 'token'],
  ['權杖', 'token'],
  ['账号', 'account'],
  ['帳號', 'account'],
  ['密码', 'pass'],
  ['密碼', 'pass'],
  ['密钥', 'key'],
  ['金鑰', 'key'],
  ['接口', 'api'],
  ['介面', 'api'],
  ['服务', 'service'],
  ['服務', 'service'],
  ['个人', 'personal'],
  ['個人', 'personal'],
  ['工作', 'work'],
  ['跳板机', 'bastion'],
  ['跳板機', 'bastion'],
]

export function deriveCredentialSlug(label: string): string {
  const trimmed = label.trim()
  if (!trimmed) return ''
  const ascii = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+|[-._]+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 48)
  if (ascii && /^[a-z0-9]/.test(ascii)) return ascii
  const parts: string[] = []
  for (const [zh, en] of ZH_SLUG_HINTS) {
    if (trimmed.includes(zh) && !parts.includes(en)) {
      parts.push(en)
      if (parts.length >= 3) break
    }
  }
  return parts.join('-')
}

export function localizeSecretMatchLabel(label: string): string {
  return localizeContractMessage(label, activeLocale.value)
}

// 脱敏展示命中明文片段，避免告警条回显完整凭据
export function maskSecretSnippet(raw: string): string {
  const clean = raw.trim()
  if (!clean) return ''
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? ''
  if (firstLine.startsWith('-----BEGIN ')) {
    return firstLine.slice(0, 36)
  }
  const dbMatch = /^([a-z0-9+.-]+:\/\/)([^/\s:@]*):([^\s/?#]+)@([^\s/?#@]+)/i.exec(firstLine)
  if (dbMatch) {
    const scheme = dbMatch[1]!
    const user = dbMatch[2] ? `${dbMatch[2]}:` : ''
    const host = dbMatch[4]!
    return `${scheme}${user}***@${host}`
  }
  if (firstLine.length <= 10) {
    return `${firstLine.slice(0, 3)}***`
  }
  return `${firstLine.slice(0, 6)}…${firstLine.slice(-4)}`
}

export function collectKnownRealms(
  credentials: readonly Pick<CredentialMeta, 'allowedRealms'>[],
  keys: readonly Pick<ApiKeyView, 'allowedRealms'>[] = [],
  extra: readonly string[] = [],
): string[] {
  const realms: string[] = ['work', 'personal', ...extra]
  for (const c of credentials) {
    if (c.allowedRealms?.length) realms.push(...c.allowedRealms)
  }
  for (const k of keys) {
    if (k.allowedRealms?.length) realms.push(...k.allowedRealms)
  }
  return normalizeSlugList(realms)
}

export function collectKnownCredentialTags(
  credentials: readonly Pick<CredentialMeta, 'tags'>[],
): string[] {
  const tags: string[] = []
  for (const c of credentials) {
    if (c.tags?.length) tags.push(...c.tags)
  }
  return normalizeSlugList(tags)
}

export const CREDENTIAL_SORT_STORAGE_KEY = 'kioku.credentials.sort'
export const CREDENTIAL_SORT_MODES = ['updated', 'used', 'slug'] as const
export type CredentialSortMode = (typeof CREDENTIAL_SORT_MODES)[number]
export type EffectiveCredentialSortMode = CredentialSortMode | 'relevance'
export const CREDENTIAL_SORT_DIRECTIONS = ['asc', 'desc'] as const
export type CredentialSortDirection = (typeof CREDENTIAL_SORT_DIRECTIONS)[number]
export interface CredentialSortPreference {
  mode: CredentialSortMode
  dir: CredentialSortDirection
}
export const DEFAULT_CREDENTIAL_SORT: CredentialSortMode = 'updated'

export function defaultDirectionForCredentialSort(
  mode: CredentialSortMode,
): CredentialSortDirection {
  return mode === 'slug' ? 'asc' : 'desc'
}

export function parseCredentialSortMode(raw: unknown): CredentialSortMode {
  return raw === 'updated' || raw === 'used' || raw === 'slug' ? raw : DEFAULT_CREDENTIAL_SORT
}

export function parseCredentialSortPreference(raw: unknown): CredentialSortPreference {
  if (typeof raw !== 'string') {
    return {
      mode: DEFAULT_CREDENTIAL_SORT,
      dir: defaultDirectionForCredentialSort(DEFAULT_CREDENTIAL_SORT),
    }
  }
  const [rawMode, rawDir] = raw.split(':')
  const mode = parseCredentialSortMode(rawMode)
  if (rawMode !== mode) {
    return { mode, dir: defaultDirectionForCredentialSort(mode) }
  }
  const dir: CredentialSortDirection =
    rawDir === 'asc' || rawDir === 'desc' ? rawDir : defaultDirectionForCredentialSort(mode)
  return { mode, dir }
}

export function loadCredentialSortPreference(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : null,
): CredentialSortPreference {
  if (!storage) {
    return {
      mode: DEFAULT_CREDENTIAL_SORT,
      dir: defaultDirectionForCredentialSort(DEFAULT_CREDENTIAL_SORT),
    }
  }
  try {
    return parseCredentialSortPreference(storage.getItem(CREDENTIAL_SORT_STORAGE_KEY))
  } catch {
    return {
      mode: DEFAULT_CREDENTIAL_SORT,
      dir: defaultDirectionForCredentialSort(DEFAULT_CREDENTIAL_SORT),
    }
  }
}

export function saveCredentialSortPreference(
  pref: CredentialSortPreference,
  storage: Pick<Storage, 'setItem'> | null | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : null,
): void {
  if (!storage) return
  try {
    storage.setItem(CREDENTIAL_SORT_STORAGE_KEY, `${pref.mode}:${pref.dir}`)
  } catch {
    // 隐私模式或存储配额受限时静默忽略
  }
}

function compareNullableIso(
  a: string | null,
  b: string | null,
  dir: CredentialSortDirection,
): number {
  if (a === b) return 0
  // 降序时最近优先（null 排后）；升序时最久未用优先（null 尚未使用排最前）
  if (a === null) return dir === 'desc' ? 1 : -1
  if (b === null) return dir === 'desc' ? -1 : 1
  return dir === 'desc' ? b.localeCompare(a) : a.localeCompare(b)
}

export function compareCredentialItems(
  a: Pick<CredentialMeta, 'slug' | 'updatedAt' | 'lastUsedAt'>,
  b: Pick<CredentialMeta, 'slug' | 'updatedAt' | 'lastUsedAt'>,
  sort: CredentialSortMode = DEFAULT_CREDENTIAL_SORT,
  dir: CredentialSortDirection = defaultDirectionForCredentialSort(sort),
): number {
  if (sort === 'slug') {
    return dir === 'asc' ? a.slug.localeCompare(b.slug) : b.slug.localeCompare(a.slug)
  }
  if (sort === 'used') {
    const usedCmp = compareNullableIso(a.lastUsedAt, b.lastUsedAt, dir)
    if (usedCmp !== 0) return usedCmp
  }
  const updatedCmp = compareNullableIso(a.updatedAt, b.updatedAt, dir)
  if (updatedCmp !== 0) return updatedCmp
  return a.slug.localeCompare(b.slug)
}

function matchesCredentialRealmFilter(
  item: Pick<CredentialMeta, 'allowedRealms'>,
  filter: string,
): boolean {
  if (filter === CREDENTIAL_REALM_UNSCOPED) return item.allowedRealms === null
  if (filter === CREDENTIAL_REALM_EMPTY) {
    return item.allowedRealms !== null && item.allowedRealms.length === 0
  }
  return Boolean(item.allowedRealms?.includes(filter))
}

export function filterCredentialItems(
  items: readonly CredentialMeta[],
  filters: {
    tags: readonly string[]
    realms: readonly string[]
    query: string
    sort?: CredentialSortMode
    dir?: CredentialSortDirection
    rankByRelevance?: boolean
  },
): CredentialMeta[] {
  const q = filters.query.trim()
  const sort = filters.sort ?? DEFAULT_CREDENTIAL_SORT
  const dir = filters.dir ?? defaultDirectionForCredentialSort(sort)
  const rankByRelevance = filters.rankByRelevance ?? true
  const matched: Array<{ item: CredentialMeta; tier: number }> = []

  for (const item of items) {
    if (filters.tags.length > 0 && !filters.tags.every((tag) => item.tags.includes(tag))) {
      continue
    }
    if (
      filters.realms.length > 0 &&
      !filters.realms.some((realm) => matchesCredentialRealmFilter(item, realm))
    ) {
      continue
    }
    if (q) {
      const extraSearchText = [
        ...(item.allowedRealms ?? []),
        ...item.fieldMeta.flatMap((f) => (f.label ? [f.name, f.label] : [f.name])),
      ]
      const tier = matchCredentialQueryTier(q, item, { extraSearchText })
      if (tier === null) continue
      matched.push({ item, tier: rankByRelevance ? tier : 0 })
    } else {
      matched.push({ item, tier: 0 })
    }
  }

  matched.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier
    return compareCredentialItems(a.item, b.item, sort, dir)
  })
  return matched.map((entry) => entry.item)
}
