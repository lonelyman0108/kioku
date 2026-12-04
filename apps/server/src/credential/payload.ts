import {
  CREDENTIAL_FIELDS_MAX,
  CREDENTIAL_TEMPLATES,
  DEFAULT_LOCALE,
  defaultPrimaryFieldForKind,
  type CredentialFieldMeta,
  type CredentialKind,
  type Locale,
} from '@kioku/contracts'

import { decryptSecret, encryptSecret } from '../crypto/envelope'
import { decryptionKey, encryptionKey, type MasterKey } from '../crypto/keyring'
import { credentialAad } from '../crypto/rotation'
import type { credentials } from '../db/schema'
import { t } from '../i18n'
import { MemoryError } from '../memory/errors'

export interface NormalizedCredentialPayload {
  value: string
  fields: Record<string, string>
}

export interface PreparedCredentialWrite {
  kind: CredentialKind
  primaryField: string
  fieldMeta: CredentialFieldMeta[]
  payload: NormalizedCredentialPayload
}

type CredentialRow = typeof credentials.$inferSelect

export function buildNormalizedFieldMeta(
  kind: CredentialKind,
  fieldKeys: readonly string[],
  preferredMeta?: readonly CredentialFieldMeta[],
  existingMeta?: readonly CredentialFieldMeta[],
): CredentialFieldMeta[] {
  const keySet = new Set(fieldKeys)
  const templateList = CREDENTIAL_TEMPLATES[kind].fields
  const templateMap = new Map(templateList.map((f) => [f.name, f]))
  const preferredMap = new Map((preferredMeta ?? []).map((f) => [f.name, f]))
  const existingMap = new Map((existingMeta ?? []).map((f) => [f.name, f]))

  const orderedNames: string[] = []
  const seen = new Set<string>()
  const pushIfPresent = (name: string) => {
    if (!keySet.has(name) || seen.has(name)) return
    seen.add(name)
    orderedNames.push(name)
  }

  for (const item of preferredMeta ?? []) pushIfPresent(item.name)
  for (const item of existingMeta ?? []) pushIfPresent(item.name)
  for (const item of templateList) pushIfPresent(item.name)
  for (const name of fieldKeys) pushIfPresent(name)

  return orderedNames.map((name) => {
    const preferred = preferredMap.get(name)
    if (preferred) {
      return {
        name,
        ...(preferred.label !== undefined ? { label: preferred.label } : {}),
        secret: preferred.secret,
        ...(preferred.multiline ? { multiline: true } : {}),
      }
    }
    const existing = existingMap.get(name)
    const tpl = templateMap.get(name)
    const secret = existing?.secret ?? tpl?.secret ?? true
    const label = existing?.label ?? tpl?.label
    const multiline = existing?.multiline ?? tpl?.multiline
    return {
      name,
      ...(label !== undefined ? { label } : {}),
      secret,
      ...(multiline ? { multiline: true } : {}),
    }
  })
}

// 统一归一化新版复合具名字段与旧版 { value, fields? } 写入载荷，保证 field_meta 与密文字段集合一致
export function prepareCredentialWrite(
  input: {
    kind?: CredentialKind | undefined
    primaryField?: string | undefined
    fieldMeta?: readonly CredentialFieldMeta[] | undefined
    value?: string | undefined
    fields?: Record<string, string> | undefined
  },
  locale: Locale = DEFAULT_LOCALE,
): PreparedCredentialWrite {
  const kind: CredentialKind = input.kind ?? 'secret'
  const templateDefault = defaultPrimaryFieldForKind(kind)
  const valueKey = input.primaryField ?? templateDefault

  const allFields: Record<string, string> = {}
  if (input.value !== undefined) {
    allFields[valueKey] = input.value
  }
  if (input.fields) {
    for (const [k, v] of Object.entries(input.fields)) {
      allFields[k] = v
    }
  }

  const fieldKeys = Object.keys(allFields)
  if (!fieldKeys.length) {
    throw new MemoryError(400, t(locale, 'cred.atLeastOneField'))
  }
  if (fieldKeys.length > CREDENTIAL_FIELDS_MAX) {
    throw new MemoryError(400, t(locale, 'cred.tooManyFields', { max: CREDENTIAL_FIELDS_MAX }))
  }

  const fieldMeta = buildNormalizedFieldMeta(kind, fieldKeys, input.fieldMeta)
  let primaryField: string
  if (input.primaryField !== undefined) {
    if (Object.hasOwn(allFields, input.primaryField)) {
      primaryField = input.primaryField
    } else if (input.primaryField === templateDefault) {
      primaryField = fieldMeta[0]!.name
    } else {
      throw new MemoryError(
        400,
        t(locale, 'cred.primaryFieldMissing', { field: input.primaryField }),
      )
    }
  } else if (Object.hasOwn(allFields, templateDefault)) {
    primaryField = templateDefault
  } else {
    primaryField = fieldMeta[0]!.name
  }

  const primaryValue = allFields[primaryField] ?? allFields[fieldMeta[0]!.name]!
  return {
    kind,
    primaryField,
    fieldMeta,
    payload: {
      value: primaryValue,
      fields: allFields,
    },
  }
}

export function sealCredentialPayload(
  masterKey: MasterKey | null,
  id: string,
  payload: NormalizedCredentialPayload,
  locale: Locale = DEFAULT_LOCALE,
): { ciphertext: Buffer; wrappedKey: Buffer; keyId: string } {
  if (!masterKey) {
    throw new MemoryError(400, t(locale, 'cred.masterKeyRequiredSave'))
  }
  const { key, id: keyId } = encryptionKey(masterKey)
  const sealed = encryptSecret(key, JSON.stringify(payload), credentialAad(id))
  return { ciphertext: sealed.ciphertext, wrappedKey: sealed.wrappedKey, keyId }
}

// 解密并归一历史单值密文与复合具名字段密文，确保返回 { value, fields } 一致结构
export function openCredentialPayload(
  masterKey: MasterKey | null,
  row: Pick<CredentialRow, 'id' | 'primaryField' | 'ciphertext' | 'wrappedKey' | 'keyId'>,
  locale: Locale = DEFAULT_LOCALE,
): NormalizedCredentialPayload {
  if (!masterKey) {
    throw new MemoryError(503, t(locale, 'cred.masterKeyRequiredRead'))
  }
  let key: Buffer
  try {
    key = decryptionKey(masterKey, row.keyId, locale)
  } catch {
    throw new MemoryError(500, t(locale, 'cred.masterKeyMismatch'))
  }
  const raw = decryptSecret(
    key,
    { ciphertext: row.ciphertext, wrappedKey: row.wrappedKey },
    credentialAad(row.id),
  )
  const parsed = JSON.parse(raw) as unknown
  const primaryKey = row.primaryField || 'value'

  if (typeof parsed === 'string') {
    return { value: parsed, fields: { [primaryKey]: parsed } }
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const rec = parsed as { value?: unknown; fields?: unknown }
    const normalizedFields: Record<string, string> = {}
    if (rec.fields && typeof rec.fields === 'object' && !Array.isArray(rec.fields)) {
      for (const [k, v] of Object.entries(rec.fields as Record<string, unknown>)) {
        if (typeof v === 'string') normalizedFields[k] = v
      }
    }
    if (typeof rec.value === 'string') {
      if (!Object.hasOwn(normalizedFields, primaryKey)) {
        normalizedFields[primaryKey] = rec.value
      }
      return { value: rec.value, fields: normalizedFields }
    }
    const keys = Object.keys(normalizedFields)
    if (keys.length) {
      const fallback = Object.hasOwn(normalizedFields, primaryKey)
        ? normalizedFields[primaryKey]!
        : normalizedFields[keys[0]!]!
      return { value: fallback, fields: normalizedFields }
    }
  }
  throw new MemoryError(500, t(locale, 'cred.invalidCiphertextFormat'))
}
