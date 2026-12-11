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
  secret?: string | undefined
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
  secret: string | undefined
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
// 标准模板中的非机密连接元信息字段，通过 MCP fields 传入时默认按明文标记以免被遮蔽或误入回洗缓存
const PLAIN_EXTRA_FIELD_NAMES = new Set(['host', 'port', 'database'])
const URL_LIKE_FIELD_NAMES = new Set(['url', 'endpoint', 'host'])
const DSN_OR_URL_LIKE_RE =
  /(?:^[a-zA-Z][a-zA-Z0-9+.-]*:(?:\/\/|[a-zA-Z0-9+.-]+:)|(?:^|[\s;])(?:host|server|data source)\s*=)/i
const PRIVATE_KEY_LIKE_RE =
  /(?:-{3,}\s*BEGIN(?:\s+[A-Z0-9-]+)*\s+(?:PRIVATE|SECRET)\s+KEY\s*-{3,}|^PuTTY-User-Key-File-)/i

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
  let secretValue: string | undefined
  if (input.secret !== undefined) {
    const secretParsed = CredentialSecretValue.safeParse(input.secret)
    if (!secretParsed.success) {
      throw new MemoryError(400, formatFirstIssue(secretParsed.error, locale))
    }
    secretValue = secretParsed.data
  } else if (!isUpdate) {
    throw new MemoryError(400, t(locale, 'cred.secretRequiredOnCreate'), 'secret_required')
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
  const secretValues: string[] = []
  const hostSourceLines: string[] = []

  if (url) {
    const parsedUrl = CredentialSecretValue.safeParse(url)
    if (!parsedUrl.success) {
      throw new MemoryError(400, formatFirstIssue(parsedUrl.error, locale))
    }
    fields.url = parsedUrl.data
    fieldMeta.push({ name: 'url', secret: false })
    hostSourceLines.push(...url.split(/\r?\n/))
  }
  if (username) {
    const parsedUser = CredentialSecretValue.safeParse(username)
    if (!parsedUser.success) {
      throw new MemoryError(400, formatFirstIssue(parsedUser.error, locale))
    }
    fields.username = parsedUser.data
    fieldMeta.push({ name: 'username', secret: false })
  }
  if (secretValue !== undefined) {
    fields[primaryField] = secretValue
    fieldMeta.push({ name: primaryField, secret: true })
    secretValues.push(secretValue)
  }

  for (const [name, value] of extraFields) {
    const isPlain = PLAIN_EXTRA_FIELD_NAMES.has(name)
    if (
      !isUpdate &&
      isPlain &&
      URL_LIKE_FIELD_NAMES.has(name) &&
      urlHasEmbeddedCredentials(value)
    ) {
      throw new MemoryError(
        400,
        t(locale, 'cred.urlContainsCredentials'),
        'url_contains_credentials',
      )
    }
    fields[name] = value
    fieldMeta.push({ name, secret: !isPlain })
    if (!isPlain) {
      secretValues.push(value)
    } else if (name === 'host') {
      hostSourceLines.push(...value.split(/\r?\n/))
    }
  }

  if (fieldMeta.length > CREDENTIAL_FIELDS_MAX) {
    throw new MemoryError(400, t(locale, 'cred.tooManyFields', { max: CREDENTIAL_FIELDS_MAX }))
  }

  const realms = validateSceneSlugs(input.realms, locale)
  const tags = validateSceneSlugs(input.tags, locale) ?? []

  const normalizedHosts = hostSourceLines.length ? extractNormalizedHosts(hostSourceLines) : []
  const normalizedUsername = username ? username.trim().toLowerCase() : null

  return {
    explicitSlug,
    label,
    description,
    url,
    username,
    secret: secretValue,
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

function assertPrimaryFieldSafeForSecret(
  slug: string,
  primaryField: string,
  secret: string,
  locale: Locale,
): void {
  if (primaryField === 'url' && !DSN_OR_URL_LIKE_RE.test(secret.trim())) {
    throw new MemoryError(
      400,
      t(locale, 'cred.primaryFieldMismatch', {
        slug,
        primaryField: 'url',
        hintField: 'password',
      }),
      'primary_field_mismatch',
    )
  }
  if (primaryField === 'private_key' && !PRIVATE_KEY_LIKE_RE.test(secret.trim())) {
    throw new MemoryError(
      400,
      t(locale, 'cred.primaryFieldMismatch', {
        slug,
        primaryField: 'private_key',
        hintField: 'passphrase',
      }),
      'primary_field_mismatch',
    )
  }
}

// 更新既有凭据时继承原有 kind、primaryField 与 fieldMeta：允许省略 secret 只改 fields 或元数据；
// 传入 secret 时写入原有主字段，并拦截将裸口令误写入 url(DSN)/private_key 主字段导致的覆盖事故
export function buildSaveUpdateForExisting(
  existing: {
    slug: string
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
  secretValues: string[]
  secretValueChanged: boolean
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

  const fields: Record<string, string> = {}
  const secretValues: string[] = []
  let secretValueChanged = false

  const metaMap = new Map<string, CredentialFieldMeta>()
  for (const item of existing.fieldMeta) {
    metaMap.set(item.name, item)
  }
  if (!metaMap.has(existingPrimary)) {
    metaMap.set(existingPrimary, { name: existingPrimary, secret: true })
  }

  if (input.secret !== undefined) {
    assertPrimaryFieldSafeForSecret(existing.slug, existingPrimary, input.secret, locale)
    fields[existingPrimary] = input.secret
    if (metaMap.get(existingPrimary)?.secret !== false) {
      secretValues.push(input.secret)
      secretValueChanged = true
    }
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
    if (name === existingPrimary && input.secret !== undefined) {
      throw new MemoryError(
        400,
        t(locale, 'cred.duplicateTopLevelField', { field: name }),
        'duplicate_field',
      )
    }
    const existingMeta = metaMap.get(name)
    if (!existingMeta && (name === 'url' || name === 'username')) {
      throw new MemoryError(
        400,
        t(locale, 'cred.duplicateTopLevelField', { field: name }),
        'duplicate_field',
      )
    }
    const isSecret = existingMeta
      ? existingMeta.secret !== false
      : !PLAIN_EXTRA_FIELD_NAMES.has(name)
    if (!isSecret && URL_LIKE_FIELD_NAMES.has(name) && urlHasEmbeddedCredentials(value)) {
      throw new MemoryError(
        400,
        t(locale, 'cred.urlContainsCredentials'),
        'url_contains_credentials',
      )
    }
    fields[name] = value
    if (!existingMeta) {
      metaMap.set(name, { name, secret: isSecret })
    }
    if (isSecret) {
      secretValues.push(value)
      secretValueChanged = true
    }
  }

  return {
    kind: existing.kind,
    primaryField: existingPrimary,
    fields,
    fieldMeta: [...metaMap.values()],
    secretValues,
    secretValueChanged,
  }
}
