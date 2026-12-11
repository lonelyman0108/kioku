import { randomBytes } from 'node:crypto'

import {
  CREDENTIAL_DESCRIPTION_MAX,
  CREDENTIAL_FIELDS_MAX,
  CREDENTIAL_LABEL_MAX,
  CredentialFieldName,
  CredentialSecretValue,
  CredentialSlug,
  DEFAULT_LOCALE,
  formatFirstIssue,
  normalizeSlugList,
  SceneSlug,
  type CredentialFieldMeta,
  type CredentialKind,
  type Locale,
} from '@kioku/contracts'

import { t } from '../i18n'
import { MemoryError } from '../memory/errors'
import { extractNormalizedHosts } from './match'
import { urlHasEmbeddedCredentials } from './payload'

export interface SaveCredentialByKeyInput {
  slug?: string | undefined
  label: string
  url?: string | undefined
  username?: string | undefined
  secret: string
  fields?: Record<string, string> | undefined
  description?: string | undefined
  realms?: string[] | undefined
  tags?: string[] | undefined
  expectedUpdatedAt?: string | undefined
}

export interface NormalizedSaveCredential {
  explicitSlug: string | null
  label: string
  description: string | null
  url: string | undefined
  username: string | undefined
  secret: string
  extraFields: Array<[string, string]>
  kind: CredentialKind
  primaryField: string
  fields: Record<string, string>
  fieldMeta: CredentialFieldMeta[]
  tags: string[]
  realms: string[] | undefined
  expectedUpdatedAtMs: number | null
  normalizedHosts: string[]
  normalizedUsername: string | null
  secretValues: string[]
}

const CREDENTIAL_SLUG_MAX = 64
const SLUG_RANDOM_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'

export function randomSlugSuffix(length = 4): string {
  const bytes = randomBytes(length)
  let out = ''
  for (let i = 0; i < length; i++) {
    out += SLUG_RANDOM_ALPHABET[bytes[i]! % SLUG_RANDOM_ALPHABET.length]
  }
  return out
}

function slugifyAscii(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
}

export function deriveBaseCredentialSlug(
  label: string,
  normalizedHosts: readonly string[],
): string {
  const fromLabel = slugifyAscii(label).slice(0, 48).replace(/-+$/, '')
  if (fromLabel.length >= 2) return fromLabel
  const firstHost = normalizedHosts[0]
  if (firstHost) {
    const fromHost = slugifyAscii(firstHost).slice(0, 48).replace(/-+$/, '')
    if (fromHost.length >= 2) return fromHost
  }
  return `cred-${randomSlugSuffix(6)}`
}

export function buildSlugAttempt(base: string, attempt: number): string {
  if (attempt === 0) return base.slice(0, CREDENTIAL_SLUG_MAX)
  const suffix = randomSlugSuffix(4)
  const maxPrefix = CREDENTIAL_SLUG_MAX - suffix.length - 1
  const prefix = base.slice(0, maxPrefix).replace(/-+$/, '') || 'cred'
  return `${prefix}-${suffix}`
}

function validateSceneSlugs(
  raw: readonly string[] | undefined,
  locale: Locale,
): string[] | undefined {
  if (raw === undefined) return undefined
  const out: string[] = []
  for (const item of raw) {
    const parsed = SceneSlug.safeParse(item)
    if (!parsed.success) {
      throw new MemoryError(400, formatFirstIssue(parsed.error, locale))
    }
    out.push(parsed.data)
  }
  return normalizeSlugList(out)
}

export function normalizeSaveCredentialInput(
  input: SaveCredentialByKeyInput,
  locale: Locale = DEFAULT_LOCALE,
): NormalizedSaveCredential {
  const label = input.label.trim()
  if (!label || label.length > CREDENTIAL_LABEL_MAX) {
    throw new MemoryError(400, t(locale, 'cred.labelRequired'))
  }

  let explicitSlug: string | null = null
  if (input.slug !== undefined && input.slug.trim() !== '') {
    const parsedSlug = CredentialSlug.safeParse(input.slug)
    if (!parsedSlug.success) {
      throw new MemoryError(400, formatFirstIssue(parsedSlug.error, locale))
    }
    explicitSlug = parsedSlug.data
  }

  const secretParsed = CredentialSecretValue.safeParse(input.secret)
  if (!secretParsed.success) {
    throw new MemoryError(400, formatFirstIssue(secretParsed.error, locale))
  }

  const url = input.url?.trim() || undefined
  if (url && urlHasEmbeddedCredentials(url)) {
    throw new MemoryError(400, t(locale, 'cred.urlContainsCredentials'), 'url_contains_credentials')
  }
  const username = input.username?.trim() || undefined
  const description = input.description?.trim() || null
  if (description && description.length > CREDENTIAL_DESCRIPTION_MAX) {
    throw new MemoryError(400, t(locale, 'http.invalidRequest'))
  }

  let expectedUpdatedAtMs: number | null = null
  if (input.expectedUpdatedAt !== undefined) {
    const parsedMs = Date.parse(input.expectedUpdatedAt)
    if (Number.isNaN(parsedMs)) {
      throw new MemoryError(400, t(locale, 'cred.invalidExpectedUpdatedAt'))
    }
    expectedUpdatedAtMs = parsedMs
    if (!explicitSlug) {
      throw new MemoryError(400, t(locale, 'cred.slugRequiredForUpdate'))
    }
  }

  const isUpdate = expectedUpdatedAtMs !== null
  const isLogin = Boolean(url || username)
  const kind: CredentialKind = isLogin ? 'login' : 'secret'
  const primaryField = isLogin ? 'password' : 'value'

  const reservedNames = isUpdate
    ? new Set([...(url ? ['url'] : []), ...(username ? ['username'] : [])])
    : new Set(['url', 'username', primaryField])
  const extraFields: Array<[string, string]> = []
  if (input.fields) {
    for (const [rawKey, rawVal] of Object.entries(input.fields)) {
      const parsedKey = CredentialFieldName.safeParse(rawKey)
      if (!parsedKey.success) {
        throw new MemoryError(400, formatFirstIssue(parsedKey.error, locale))
      }
      const key = parsedKey.data
      if (reservedNames.has(key)) {
        throw new MemoryError(
          400,
          t(locale, 'cred.duplicateTopLevelField', { field: key }),
          'duplicate_field',
        )
      }
      if (rawVal === '') continue
      const parsedVal = CredentialSecretValue.safeParse(rawVal)
      if (!parsedVal.success) {
        throw new MemoryError(400, formatFirstIssue(parsedVal.error, locale))
      }
      extraFields.push([key, parsedVal.data])
    }
  }

  const fields: Record<string, string> = {}
  const fieldMeta: CredentialFieldMeta[] = []
  const secretValues: string[] = [secretParsed.data]

  if (url) {
    const parsedUrl = CredentialSecretValue.safeParse(url)
    if (!parsedUrl.success) {
      throw new MemoryError(400, formatFirstIssue(parsedUrl.error, locale))
    }
    fields.url = parsedUrl.data
    fieldMeta.push({ name: 'url', secret: false })
  }
  if (username) {
    const parsedUser = CredentialSecretValue.safeParse(username)
    if (!parsedUser.success) {
      throw new MemoryError(400, formatFirstIssue(parsedUser.error, locale))
    }
    fields.username = parsedUser.data
    fieldMeta.push({ name: 'username', secret: false })
  }
  fields[primaryField] = secretParsed.data
  fieldMeta.push({ name: primaryField, secret: true })

  for (const [name, value] of extraFields) {
    fields[name] = value
    fieldMeta.push({ name, secret: true })
    secretValues.push(value)
  }

  if (fieldMeta.length > CREDENTIAL_FIELDS_MAX) {
    throw new MemoryError(400, t(locale, 'cred.tooManyFields', { max: CREDENTIAL_FIELDS_MAX }))
  }

  const realms = validateSceneSlugs(input.realms, locale)
  const tags = validateSceneSlugs(input.tags, locale) ?? []

  const normalizedHosts = url ? extractNormalizedHosts(url.split(/\r?\n/)) : []
  const normalizedUsername = username ? username.trim().toLowerCase() : null

  return {
    explicitSlug,
    label,
    description,
    url,
    username,
    secret: secretParsed.data,
    extraFields,
    kind,
    primaryField,
    fields,
    fieldMeta,
    tags,
    realms,
    expectedUpdatedAtMs,
    normalizedHosts,
    normalizedUsername,
    secretValues,
  }
}

// 更新既有凭据时继承原有 kind、primaryField 与 fieldMeta，将新秘密写入原有主字段，避免仅改密码时破坏模板与字段名
export function buildSaveUpdateForExisting(
  existing: {
    kind: CredentialKind
    primaryField: string
    fieldMeta: readonly CredentialFieldMeta[]
  },
  input: NormalizedSaveCredential,
  locale: Locale = DEFAULT_LOCALE,
): {
  kind: CredentialKind
  primaryField: string
  fields: Record<string, string>
  fieldMeta: CredentialFieldMeta[]
} {
  const existingPrimary = existing.primaryField
  if (input.url && existingPrimary === 'url') {
    throw new MemoryError(
      400,
      t(locale, 'cred.duplicateTopLevelField', { field: 'url' }),
      'duplicate_field',
    )
  }
  if (input.username && existingPrimary === 'username') {
    throw new MemoryError(
      400,
      t(locale, 'cred.duplicateTopLevelField', { field: 'username' }),
      'duplicate_field',
    )
  }

  const fields: Record<string, string> = {
    [existingPrimary]: input.secret,
  }
  const metaMap = new Map<string, CredentialFieldMeta>()
  for (const item of existing.fieldMeta) {
    metaMap.set(item.name, item)
  }
  if (!metaMap.has(existingPrimary)) {
    metaMap.set(existingPrimary, { name: existingPrimary, secret: true })
  }

  if (input.url) {
    fields.url = input.url
    if (!metaMap.has('url')) {
      metaMap.set('url', { name: 'url', secret: false })
    }
  }
  if (input.username) {
    fields.username = input.username
    if (!metaMap.has('username')) {
      metaMap.set('username', { name: 'username', secret: false })
    }
  }

  for (const [name, value] of input.extraFields) {
    if (name === existingPrimary) {
      throw new MemoryError(
        400,
        t(locale, 'cred.duplicateTopLevelField', { field: name }),
        'duplicate_field',
      )
    }
    fields[name] = value
    if (!metaMap.has(name)) {
      metaMap.set(name, { name, secret: true })
    }
  }

  return {
    kind: existing.kind,
    primaryField: existingPrimary,
    fields,
    fieldMeta: [...metaMap.values()],
  }
}
