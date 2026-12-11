import {
  CREDENTIAL_FIELDS_MAX,
  CredentialFieldName,
  CredentialSlug,
  localizeContractMessage,
  normalizeSlugList,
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
const SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//

// 前端展示兜底：即使旧数据中明文 uris 含 user:pass@，渲染与链接前一律剥离凭据段
export function stripDisplayUrlUserinfo(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (SCHEME_PREFIX_RE.test(trimmed)) {
    const schemeEnd = trimmed.indexOf('://') + 3
    const slashIdx = trimmed.indexOf('/', schemeEnd)
    const beforePath =
      slashIdx === -1 ? trimmed.slice(schemeEnd) : trimmed.slice(schemeEnd, slashIdx)
    const restPath = slashIdx === -1 ? '' : trimmed.slice(slashIdx)
    const lastAt = beforePath.lastIndexOf('@')
    if (lastAt !== -1) {
      const host = beforePath.slice(lastAt + 1)
      if (!host || /[?#\s@]/.test(host)) return ''
      return `${trimmed.slice(0, schemeEnd)}${host}${restPath}`
    }
    try {
      const parsed = new URL(trimmed)
      if (parsed.username || parsed.password) {
        parsed.username = ''
        parsed.password = ''
        const serialized = parsed.toString()
        return restPath === '' && serialized.endsWith('/') ? serialized.slice(0, -1) : serialized
      }
    } catch {
      return trimmed
    }
    return trimmed
  }
  const slashIdx = trimmed.indexOf('/')
  const hostPart = slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx)
  const restPath = slashIdx === -1 ? '' : trimmed.slice(slashIdx)
  const atIdx = hostPart.lastIndexOf('@')
  if (atIdx !== -1) {
    const host = hostPart.slice(atIdx + 1)
    if (!host || /[?#\s@]/.test(host)) return ''
    return `${host}${restPath}`
  }
  return trimmed
}

export function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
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

export function formatCredentialUriPreview(uri: string): string {
  const safe = stripDisplayUrlUserinfo(uri)
  if (!safe) return ''
  return safe.replace(/^https?:\/\//i, '').replace(/\/+$/, '') || safe
}

export function formatCredentialListSubtitle(
  cred: Pick<CredentialMeta, 'username' | 'uris'>,
): { text: string; title: string } | null {
  const parts: string[] = []
  const fullParts: string[] = []
  if (cred.username?.trim()) {
    parts.push(cred.username.trim())
    fullParts.push(cred.username.trim())
  }
  const safeUris = cred.uris.map((u) => stripDisplayUrlUserinfo(u)).filter(Boolean)
  const firstUri = safeUris[0]
  if (firstUri) {
    parts.push(formatCredentialUriPreview(firstUri))
    fullParts.push(safeUris.join(', '))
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
    if (!row.value) row.value = val
    row.originalValue = val
    row.existingUnloaded = false
    filled++
  }
  return filled
}

// 校验编辑态字段行：未加载字段留空视为保留原值，已加载字段留空视为移除
export function validateCredentialEditRows(
  rows: readonly EditableCredentialFieldRow[],
): string | null {
  const seenNames = new Set<string>()
  let effectiveFieldCount = 0

  for (const row of rows) {
    if (row.existingKey) {
      const effectiveVal = row.existingSecret === false ? row.value.trim() : row.value
      if (!row.existingUnloaded && !effectiveVal.length) continue
      if (seenNames.has(row.existingKey)) {
        return t('credentialsHelper.duplicateField', { name: row.existingKey })
      }
      seenNames.add(row.existingKey)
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

// 构建编辑态 PATCH 所需的字段更新、元数据、删除清单与变动统计，防止未加载字段被误删，并支持移除后重建同名字段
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
      const isPlain = row.existingSecret === false
      const effectiveVal = isPlain ? row.value.trim() : row.value
      if (!row.existingUnloaded && !effectiveVal) {
        continue
      }
      let valueChanged = false
      if (row.existingUnloaded) {
        if (effectiveVal.length > 0) {
          fieldsToSet[row.existingKey] = effectiveVal
          valueChanged = true
        }
      } else if (row.originalValue === null || effectiveVal !== row.originalValue) {
        if (effectiveVal.length > 0) {
          fieldsToSet[row.existingKey] = effectiveVal
          valueChanged = true
        }
      }

      const nextMultiline =
        row.existingUnloaded && !effectiveVal.length
          ? Boolean(row.existingMultiline)
          : effectiveVal.includes('\n')
      fieldMeta.push({
        name: row.existingKey,
        ...(row.existingLabel ? { label: row.existingLabel } : {}),
        secret: row.existingSecret ?? true,
        ...(nextMultiline ? { multiline: true } : {}),
      })
      if (valueChanged) touchedFieldCount++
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
  rows: readonly Pick<EditableCredentialFieldRow, 'name' | 'value'>[]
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
  const isInitialSingleDefault =
    input.rows.length === 1 &&
    input.rows[0]!.name.trim().toLowerCase() === 'value' &&
    input.rows[0]!.value.length === 0

  if (!isInitialSingleDefault) {
    for (const row of input.rows) {
      const cleanName = row.name.trim().toLowerCase()
      const hasVal = row.value.length > 0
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

export interface SimplifiedCreateFieldsInput {
  url: string
  username: string
  primaryValue: string
  extraRows: readonly Pick<EditableCredentialFieldRow, 'name' | 'value'>[]
}

export function composeSimplifiedCreateRows(input: SimplifiedCreateFieldsInput): {
  kind: CredentialKind
  primaryFieldName: string
  rows: { name: string; value: string; secret: boolean }[]
  hasSecretField: boolean
} {
  const trimmedUrl = input.url.trim()
  const trimmedUsername = input.username.trim()
  const hasLoginMeta = trimmedUrl.length > 0 || trimmedUsername.length > 0
  const primaryFieldName = hasLoginMeta ? 'password' : 'value'

  const rows: { name: string; value: string; secret: boolean }[] = []
  if (trimmedUrl) rows.push({ name: 'url', value: trimmedUrl, secret: false })
  if (trimmedUsername) rows.push({ name: 'username', value: trimmedUsername, secret: false })
  if (input.primaryValue.length > 0) {
    rows.push({ name: primaryFieldName, value: input.primaryValue, secret: true })
  }
  for (const extra of input.extraRows) {
    rows.push({ name: extra.name, value: extra.value, secret: true })
  }
  const hasSecretField =
    input.primaryValue.length > 0 ||
    input.extraRows.some((r) => r.name.trim().length > 0 && r.value.length > 0)

  return {
    kind: hasLoginMeta ? 'login' : 'secret',
    primaryFieldName,
    rows,
    hasSecretField,
  }
}

export function validateSimplifiedCreateForm(input: {
  hasMasterKey: boolean
  label: string
  slug: string
  url: string
  username: string
  primaryValue: string
  scopeMode: 'scoped' | 'unscoped'
  allowedRealms: readonly string[]
  extraRows: readonly Pick<EditableCredentialFieldRow, 'name' | 'value'>[]
}): CredentialCreateValidation {
  const composed = composeSimplifiedCreateRows(input)
  const base = validateCredentialCreateForm({
    hasMasterKey: input.hasMasterKey,
    label: input.label,
    slug: input.slug,
    scopeMode: input.scopeMode,
    allowedRealms: input.allowedRealms,
    rows: composed.rows,
  })
  if (!base.fields && !composed.hasSecretField) {
    const fields = t('credentials.validation.atLeastOneField')
    return {
      ...base,
      fields,
      firstProblem: base.masterKey ?? base.label ?? base.slug ?? base.realms ?? fields,
    }
  }
  return base
}

export function buildSimplifiedCreatePayload(
  input: SimplifiedCreateFieldsInput,
  requestedPrimaryField?: string,
): {
  kind: CredentialKind
  fields: Record<string, string>
  fieldMeta: CredentialFieldMeta[]
  primaryField: string
} {
  const composed = composeSimplifiedCreateRows(input)
  const preferredPrimary =
    requestedPrimaryField?.trim() ||
    (input.primaryValue.length > 0
      ? composed.primaryFieldName
      : (input.extraRows.find((r) => r.name.trim() && r.value.length > 0)?.name ??
        composed.primaryFieldName))
  const built = buildCredentialCreateFields(composed.rows, preferredPrimary)
  return { kind: composed.kind, ...built }
}

export interface EditCredentialPartition {
  canHoistUrl: boolean
  urlRow: EditableCredentialFieldRow | null
  canHoistUsername: boolean
  usernameRow: EditableCredentialFieldRow | null
  primaryRow: EditableCredentialFieldRow
  extraRows: EditableCredentialFieldRow[]
}

// 拆分编辑态字段：仅当 url/username 为明文字段且非主字段时提升至首屏，避免机密 DSN 或多源 URI 串值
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

  const primaryRow: EditableCredentialFieldRow = {
    name: primaryMeta.name,
    existingKey: primaryMeta.name,
    existingUnloaded: true,
    originalValue: null,
    value: '',
    existingLabel: primaryMeta.label,
    existingSecret: primaryMeta.secret,
    existingMultiline: Boolean(primaryMeta.multiline),
  }

  const hoistedNames = new Set<string>([primaryMeta.name])
  if (canHoistUrl && existingUrlMeta) hoistedNames.add('url')
  if (canHoistUsername && existingUsernameMeta) hoistedNames.add('username')

  const extraRows: EditableCredentialFieldRow[] = metaList
    .filter((m) => !hoistedNames.has(m.name))
    .map((m) => ({
      name: m.name,
      existingKey: m.name,
      existingUnloaded: true,
      originalValue: null,
      value: '',
      existingLabel: m.label,
      existingSecret: m.secret,
      existingMultiline: Boolean(m.multiline),
    }))

  return {
    canHoistUrl,
    urlRow,
    canHoistUsername,
    usernameRow,
    primaryRow,
    extraRows,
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

// 与服务端 access/scope.ts 保持一致的失败即拒绝判定，用于实时统计有权解析凭据的访问密钥数量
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

const DEFAULT_ENV_BY_KIND: Record<CredentialKind, { env: string; cmd: string }> = {
  database: { env: 'DATABASE_URL', cmd: 'psql "$DATABASE_URL"' },
  api: { env: 'API_TOKEN', cmd: 'env' },
  ssh: { env: 'SSH_PRIVATE_KEY', cmd: 'env' },
  login: { env: 'LOGIN_PASSWORD', cmd: 'env' },
  secret: { env: 'CRED_VALUE', cmd: 'env' },
}

export function buildKiokuRunCommand(
  cred: Pick<CredentialMeta, 'slug' | 'kind' | 'primaryField'>,
  fieldName?: string | null,
): string {
  const isDefault = !fieldName || fieldName === cred.primaryField
  const preset = DEFAULT_ENV_BY_KIND[cred.kind]
  const ref = isDefault ? cred.slug : `${cred.slug}#${fieldName}`
  const rawEnv = isDefault
    ? preset.env
    : `${cred.slug}_${fieldName}`
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
  const envVar = !rawEnv ? 'CRED_VALUE' : /^[0-9]/.test(rawEnv) ? `CRED_${rawEnv}` : rawEnv
  const cmd = isDefault ? preset.cmd : 'env'
  return `kioku run -e ${envVar}=${ref} -- ${cmd}`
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
