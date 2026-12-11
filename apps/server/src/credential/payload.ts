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
import { clipChars } from '../recall/text'

export const CREDENTIAL_URIS_MAX = 8
export const CREDENTIAL_URI_MAX_CHARS = 512
export const CREDENTIAL_USERNAME_MAX_CHARS = 256

const URI_INDEX_FIELD_NAMES = new Set(['url', 'endpoint', 'host'])
const WHITESPACE_CONTROL_RE = /[\r\n\t]+/g
const NON_PRINTABLE_RE = /[\p{Cc}\u202a-\u202e\u2066-\u2069]+/gu
const SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//

function cleanIndexValue(raw: string, maxChars: number): string {
  return clipChars(
    raw.replace(WHITESPACE_CONTROL_RE, ' ').replace(NON_PRINTABLE_RE, '').trim(),
    maxChars,
  )
}

function lineHasEmbeddedCredentials(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed) return false
  if (SCHEME_PREFIX_RE.test(trimmed)) {
    const schemeEnd = trimmed.indexOf('://') + 3
    try {
      const parsed = new URL(trimmed)
      if (parsed.username !== '' || parsed.password !== '') return true
    } catch {
      // 密码含未编码特殊字符导致 URL 解析失败时，只要 authority 段含 @ 即视为携带凭据
      const slashIdx = trimmed.indexOf('/', schemeEnd)
      const beforePath =
        slashIdx === -1 ? trimmed.slice(schemeEnd) : trimmed.slice(schemeEnd, slashIdx)
      if (beforePath.includes('@')) return true
    }
    const afterScheme = trimmed.slice(schemeEnd)
    const authEndMatch = /[/?#]/.exec(afterScheme)
    const authority = authEndMatch ? afterScheme.slice(0, authEndMatch.index) : afterScheme
    if (authority.includes('@')) return true
    return false
  }
  // 无协议头的 user:pass@host[:port] 形式（不误伤裸邮箱 user@domain）
  const slashIdx = trimmed.indexOf('/')
  const hostPart = slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx)
  const atIdx = hostPart.lastIndexOf('@')
  if (atIdx > 0 && hostPart.slice(0, atIdx).includes(':')) return true
  return false
}

export function urlHasEmbeddedCredentials(raw: string): boolean {
  for (const line of raw.split(/\r?\n/)) {
    if (lineHasEmbeddedCredentials(line)) return true
  }
  return false
}

// 剥离 URL / DSN 中的 userinfo（user:pass@），防止误填入非机密字段的口令进入明文 uris 索引；
// 无法安全剥离时返回空串（宁可不建索引也不泄露口令）
export function stripUrlUserinfo(line: string): string {
  const trimmed = line.trim()
  if (!trimmed) return ''
  if (SCHEME_PREFIX_RE.test(trimmed)) {
    const schemeEnd = trimmed.indexOf('://') + 3
    const slashIdx = trimmed.indexOf('/', schemeEnd)
    const beforePath =
      slashIdx === -1 ? trimmed.slice(schemeEnd) : trimmed.slice(schemeEnd, slashIdx)
    const restPath = slashIdx === -1 ? '' : trimmed.slice(slashIdx)
    if (!beforePath.includes('@')) {
      try {
        const parsed = new URL(trimmed)
        if (!parsed.username && !parsed.password) return trimmed
      } catch {
        return trimmed
      }
    }
    const lastAt = beforePath.lastIndexOf('@')
    if (lastAt !== -1) {
      const candidateHost = beforePath.slice(lastAt + 1)
      if (candidateHost && !/[?#\s@]/.test(candidateHost)) {
        const stripped = `${trimmed.slice(0, schemeEnd)}${candidateHost}${restPath}`
        if (!lineHasEmbeddedCredentials(stripped)) return stripped
      }
      return ''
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
      return ''
    }
    return trimmed
  }
  // 无协议头：去掉前缀 user:pass@ 或 user@（保留主机与路径）
  const slashIdx = trimmed.indexOf('/')
  const hostPart = slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx)
  const restPath = slashIdx === -1 ? '' : trimmed.slice(slashIdx)
  const atIdx = hostPart.lastIndexOf('@')
  if (atIdx !== -1) {
    const hostAfterAt = hostPart.slice(atIdx + 1)
    if (!hostAfterAt || /[?#\s@]/.test(hostAfterAt)) return ''
    return `${hostAfterAt}${restPath}`
  }
  return trimmed
}

export interface DerivedCredentialIndex {
  uris: string[]
  username: string | null
}

// 严格仅从 secret === false 的明文字段派生检索索引，严禁读取机密字段（如 database 模板含口令的 url）
export function deriveCredentialIndex(
  fieldMeta: readonly CredentialFieldMeta[],
  fields: Readonly<Record<string, string>>,
): DerivedCredentialIndex {
  const uris: string[] = []
  const seenUris = new Set<string>()
  let username: string | null = null

  for (const meta of fieldMeta) {
    if (meta.secret !== false) continue
    const raw = fields[meta.name]
    if (typeof raw !== 'string') continue

    if (URI_INDEX_FIELD_NAMES.has(meta.name)) {
      if (uris.length >= CREDENTIAL_URIS_MAX) continue
      for (const line of raw.split(/\r?\n/)) {
        const cleaned = cleanIndexValue(stripUrlUserinfo(line), CREDENTIAL_URI_MAX_CHARS)
        if (!cleaned || seenUris.has(cleaned)) continue
        seenUris.add(cleaned)
        uris.push(cleaned)
        if (uris.length >= CREDENTIAL_URIS_MAX) break
      }
      continue
    }

    if (meta.name === 'username' && username === null) {
      const cleaned = cleanIndexValue(raw, CREDENTIAL_USERNAME_MAX_CHARS)
      if (cleaned) username = cleaned
    }
  }

  return { uris, username }
}

export interface NormalizedCredentialPayload {
  value: string
  fields: Record<string, string>
}

export interface PreparedCredentialWrite {
  kind: CredentialKind
  primaryField: string
  fieldMeta: CredentialFieldMeta[]
  index: DerivedCredentialIndex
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
    const label = existing?.label
    const multiline = existing?.multiline ?? tpl?.multiline
    return {
      name,
      ...(label !== undefined ? { label } : {}),
      secret,
      ...(multiline ? { multiline: true } : {}),
    }
  })
}

// 统一归一化多字段键值对与单值 { value, fields? } 写入载荷，保证 field_meta 与密文字段集合一致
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
    index: deriveCredentialIndex(fieldMeta, allFields),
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

// 解密并归一历史单值密文与键值对字段密文，确保返回 { value, fields } 一致结构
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
