import { z } from 'zod'

import { AllowedRealms } from './auth'
import { SceneSlugList } from './entries'

export const CREDENTIAL_SLUG_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const CREDENTIAL_FIELD_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/

export const CREDENTIAL_KINDS = ['secret', 'login', 'api', 'database', 'ssh'] as const
export const CredentialKind = z.enum(CREDENTIAL_KINDS).meta({ id: 'CredentialKind' })
export type CredentialKind = z.infer<typeof CredentialKind>

export const CREDENTIAL_LABEL_MAX = 64
export const CREDENTIAL_FIELD_LABEL_MAX = 64
export const CREDENTIAL_DESCRIPTION_MAX = 500
export const CREDENTIAL_VALUE_MAX = 16_384
export const CREDENTIAL_FIELDS_MAX = 32
export const CREDENTIAL_RESOLVE_MAX = 32
export const CREDENTIAL_PURPOSE_MAX = 200

export const CredentialSlug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    CREDENTIAL_SLUG_PATTERN,
    '标识只能包含小写字母、数字和 ._-，须以字母或数字开头，最长 64 个字符',
  )

export const CredentialFieldName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    CREDENTIAL_FIELD_PATTERN,
    '字段名只能包含小写字母、数字、_ 和 -，须以字母或数字开头，最长 64 个字符',
  )

export const CredentialLabel = z
  .string()
  .trim()
  .min(1, '名称不能为空')
  .max(CREDENTIAL_LABEL_MAX, `名称最多 ${CREDENTIAL_LABEL_MAX} 个字符`)
  .regex(/^\P{Cc}*$/u, '名称不能含控制字符')

export const CredentialFieldLabel = z
  .string()
  .trim()
  .min(1, '字段显示名不能为空')
  .max(CREDENTIAL_FIELD_LABEL_MAX, `字段显示名最多 ${CREDENTIAL_FIELD_LABEL_MAX} 个字符`)
  .regex(/^\P{Cc}*$/u, '字段显示名不能含控制字符')

export const CredentialDescription = z
  .string()
  .trim()
  .max(CREDENTIAL_DESCRIPTION_MAX, `说明最多 ${CREDENTIAL_DESCRIPTION_MAX} 个字符`)

export const CredentialSecretValue = z
  .string()
  .min(1, '凭据值不能为空')
  .max(CREDENTIAL_VALUE_MAX, `凭据值最多 ${CREDENTIAL_VALUE_MAX} 个字符`)

export const CredentialFieldMeta = z.object({
  name: CredentialFieldName,
  label: CredentialFieldLabel.optional(),
  secret: z.boolean().default(true),
  multiline: z.boolean().optional(),
})
export type CredentialFieldMeta = z.infer<typeof CredentialFieldMeta>

export const CredentialFieldMetaList = z
  .array(CredentialFieldMeta)
  .max(CREDENTIAL_FIELDS_MAX, `字段最多 ${CREDENTIAL_FIELDS_MAX} 个`)
  .refine(
    (items) => new Set(items.map((item) => item.name)).size === items.length,
    '字段名不能重复',
  )

export const CredentialExtraFields = z
  .record(CredentialFieldName, CredentialSecretValue)
  .refine(
    (obj) => Object.keys(obj).length <= CREDENTIAL_FIELDS_MAX,
    `附加字段最多 ${CREDENTIAL_FIELDS_MAX} 个`,
  )

export interface CredentialTemplateDefinition {
  kind: CredentialKind
  defaultPrimaryField: string
  fields: readonly CredentialFieldMeta[]
}

export const CREDENTIAL_TEMPLATES: Readonly<Record<CredentialKind, CredentialTemplateDefinition>> =
  {
    secret: {
      kind: 'secret',
      defaultPrimaryField: 'value',
      fields: [{ name: 'value', secret: true }],
    },
    login: {
      kind: 'login',
      defaultPrimaryField: 'password',
      fields: [
        { name: 'url', secret: false },
        { name: 'username', secret: false },
        { name: 'password', secret: true },
        { name: 'recovery_codes', secret: true, multiline: true },
      ],
    },
    api: {
      kind: 'api',
      defaultPrimaryField: 'token',
      fields: [
        { name: 'endpoint', secret: false },
        { name: 'token', secret: true },
        { name: 'api_secret', secret: true },
      ],
    },
    database: {
      kind: 'database',
      defaultPrimaryField: 'url',
      fields: [
        { name: 'url', secret: true },
        { name: 'host', secret: false },
        { name: 'port', secret: false },
        { name: 'database', secret: false },
        { name: 'username', secret: false },
        { name: 'password', secret: true },
      ],
    },
    ssh: {
      kind: 'ssh',
      defaultPrimaryField: 'private_key',
      fields: [
        { name: 'host', secret: false },
        { name: 'username', secret: false },
        { name: 'public_key', secret: false, multiline: true },
        { name: 'private_key', secret: true, multiline: true },
        { name: 'passphrase', secret: true },
      ],
    },
  }

export function defaultPrimaryFieldForKind(kind: CredentialKind): string {
  return CREDENTIAL_TEMPLATES[kind].defaultPrimaryField
}

export const CredentialTagList = SceneSlugList
export type CredentialTagList = z.infer<typeof CredentialTagList>

export const CredentialMeta = z
  .object({
    id: z.uuid(),
    slug: CredentialSlug,
    label: z.string(),
    description: z.string().nullable(),
    kind: CredentialKind,
    primaryField: CredentialFieldName,
    fieldMeta: z.array(CredentialFieldMeta),
    uris: z.array(z.string()).default([]),
    username: z.string().nullable().default(null),
    tags: z.array(z.string()).default([]),
    allowedRealms: z.array(z.string()).nullable(),
    lastUsedAt: z.string().nullable().default(null),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'CredentialMeta' })
export type CredentialMeta = z.infer<typeof CredentialMeta>

export const CredentialListResponse = z.object({
  items: z.array(CredentialMeta),
})
export type CredentialListResponse = z.infer<typeof CredentialListResponse>

export const CreateCredentialRequest = z
  .object({
    slug: CredentialSlug,
    label: CredentialLabel,
    description: CredentialDescription.nullable().optional(),
    kind: CredentialKind.optional(),
    primaryField: CredentialFieldName.optional(),
    fieldMeta: CredentialFieldMetaList.optional(),
    tags: CredentialTagList.optional(),
    value: CredentialSecretValue.optional(),
    fields: CredentialExtraFields.optional(),
    allowedRealms: AllowedRealms.nullable().optional(),
  })
  .superRefine((val, ctx) => {
    const hasValue = val.value !== undefined
    const hasFields = val.fields !== undefined && Object.keys(val.fields).length > 0
    if (!hasValue && !hasFields) {
      ctx.addIssue({
        code: 'custom',
        path: ['fields'],
        message: '请至少填写一个凭据字段值',
      })
    }
    const kind = val.kind ?? 'secret'
    const mergedCount = new Set([
      ...(hasValue ? [val.primaryField ?? defaultPrimaryFieldForKind(kind)] : []),
      ...Object.keys(val.fields ?? {}),
    ]).size
    if (mergedCount > CREDENTIAL_FIELDS_MAX) {
      ctx.addIssue({
        code: 'custom',
        path: ['fields'],
        message: `字段最多 ${CREDENTIAL_FIELDS_MAX} 个`,
      })
    }
  })
export type CreateCredentialRequest = z.infer<typeof CreateCredentialRequest>

export const UpdateCredentialRequest = z.object({
  label: CredentialLabel.optional(),
  description: CredentialDescription.nullable().optional(),
  kind: CredentialKind.optional(),
  primaryField: CredentialFieldName.optional(),
  fieldMeta: CredentialFieldMetaList.optional(),
  tags: CredentialTagList.optional(),
  value: CredentialSecretValue.optional(),
  fields: CredentialExtraFields.nullable().optional(),
  removeFields: z.array(CredentialFieldName).max(CREDENTIAL_FIELDS_MAX).optional(),
  allowedRealms: AllowedRealms.nullable().optional(),
})
export type UpdateCredentialRequest = z.infer<typeof UpdateCredentialRequest>

export const UpsertCredentialByKeyRequest = UpdateCredentialRequest
export type UpsertCredentialByKeyRequest = z.infer<typeof UpsertCredentialByKeyRequest>

export const REVEAL_CREDENTIAL_SCOPES = ['all', 'plain'] as const
export const RevealCredentialScope = z.enum(REVEAL_CREDENTIAL_SCOPES)
export type RevealCredentialScope = z.infer<typeof RevealCredentialScope>

export const RevealCredentialRequest = z
  .strictObject({
    scope: RevealCredentialScope.optional(),
    field: CredentialFieldName.optional(),
  })
  .superRefine((val, ctx) => {
    if (val.scope !== undefined && val.field !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['field'],
        message: 'scope 与 field 不能同时指定',
      })
    }
  })
export type RevealCredentialRequest = z.infer<typeof RevealCredentialRequest>

export const RevealCredentialResponse = z
  .object({
    value: z.string().optional(),
    field: z.string().optional(),
    fields: z.record(z.string(), z.string()).optional(),
  })
  .refine(
    (res) => res.value !== undefined || res.fields !== undefined,
    '解密响应至少包含 value 或 fields',
  )
export type RevealCredentialResponse = z.infer<typeof RevealCredentialResponse>

// 供 kioku run 一次性原子取值；field 可省以同时兼容 slug 与 slug#field 两种写法
export const ResolveCredentialRef = z.object({
  identifier: CredentialSlug,
  field: CredentialFieldName.optional(),
})
export type ResolveCredentialRef = z.infer<typeof ResolveCredentialRef>

export const ResolveCredentialsRequest = z.object({
  refs: z
    .array(ResolveCredentialRef)
    .min(1, '至少请求一条凭据')
    .max(CREDENTIAL_RESOLVE_MAX, `一次最多 ${CREDENTIAL_RESOLVE_MAX} 项`)
    .refine(
      (refs) => new Set(refs.map((r) => `${r.identifier}#${r.field ?? ''}`)).size === refs.length,
      '同一个标识与字段不能重复',
    ),
  purpose: z.string().trim().max(CREDENTIAL_PURPOSE_MAX).optional(),
})
export type ResolveCredentialsRequest = z.infer<typeof ResolveCredentialsRequest>

export const ResolvedCredentialValue = z.object({
  identifier: z.string(),
  field: z.string(),
  value: z.string(),
})
export type ResolvedCredentialValue = z.infer<typeof ResolvedCredentialValue>

export const ResolvedCredentialExpired = z.object({
  identifier: z.string(),
  expiresAt: z.string(),
})
export type ResolvedCredentialExpired = z.infer<typeof ResolvedCredentialExpired>

export const ResolveCredentialsResponse = z.object({
  values: z.array(ResolvedCredentialValue),
  expired: z.array(ResolvedCredentialExpired),
})
export type ResolveCredentialsResponse = z.infer<typeof ResolveCredentialsResponse>

// 兼容常规协议与复合前缀（如 jdbc:postgresql://、mongodb+srv://）
const COMPOUND_SCHEME_RE = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:)*[a-zA-Z][a-zA-Z0-9+.-]*:\/\//
// 兼容无 // 的 JDBC 冒号格式（如 jdbc:oracle:thin:user/pass@host:1521:orcl）
const JDBC_COLON_AUTH_RE = /^jdbc:[a-zA-Z0-9+.-]+:[^/\s@]+\/[^@\s]+@[^\s]+$/i
const SENSITIVE_PARAM_KEY =
  '(?:password|passwd|pwd|pass|secret|secret[_-]?key|token|api[_-]?key|x[_-]?api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|sslpassword|private[_-]?key)'
const SENSITIVE_URL_PARAM_RE = new RegExp(
  `(?:[?&;#]|^)${SENSITIVE_PARAM_KEY}\\s*=\\s*[^&#;\\s]+`,
  'i',
)
const SENSITIVE_KV_DSN_RE = new RegExp(`(?:^|[\\s;])${SENSITIVE_PARAM_KEY}\\s*=\\s*[^\\s;]+`, 'i')
const HTTP_SCHEME_RE = /^https?:\/\//i
const PORT_DIGITS_RE = /^\d{1,5}$/

function isRealHostPortSegment(segment: string): boolean {
  const colonIdx = segment.lastIndexOf(':')
  if (colonIdx === -1) return false
  const left = segment.slice(0, colonIdx)
  const right = segment.slice(colonIdx + 1)
  if (!PORT_DIGITS_RE.test(right)) return false
  return (
    left.includes('.') ||
    left.toLowerCase() === 'localhost' ||
    (left.startsWith('[') && left.endsWith(']'))
  )
}

function hasSchemeAuthorityUserinfo(
  afterScheme: string,
  schemeLine: string,
): {
  hasUserinfo: boolean
  stripToIndex: number
} {
  const isHttp = HTTP_SCHEME_RE.test(schemeLine)
  const qIdx = afterScheme.search(/[?#]/)
  const beforeQuery = qIdx === -1 ? afterScheme : afterScheme.slice(0, qIdx)
  const queryAndHash = qIdx === -1 ? '' : afterScheme.slice(qIdx)
  const lastAtInPath = beforeQuery.lastIndexOf('@')

  if (lastAtInPath !== -1) {
    const beforeAt = beforeQuery.slice(0, lastAtInPath)
    const afterAtBeforeQuery = beforeQuery.slice(lastAtInPath + 1)
    const trailingAt = queryAndHash.lastIndexOf('@')
    const jumpToTrailingAt =
      trailingAt !== -1 &&
      !afterAtBeforeQuery.includes('/') &&
      !queryAndHash.slice(0, trailingAt).includes('=')
    // 标准 authority 内含 @（无 /）：一律视作 userinfo
    if (!beforeAt.includes('/')) {
      if (jumpToTrailingAt) {
        return { hasUserinfo: true, stripToIndex: beforeQuery.length + trailingAt + 1 }
      }
      return { hasUserinfo: true, stripToIndex: lastAtInPath + 1 }
    }
    // 口令含未编码 /（如 postgres://app:p/ss@db:5432/app）：排除 /@handle 与明确 HTTP host:port/.../user@domain
    if (!beforeAt.endsWith('/')) {
      const firstSeg = beforeAt.slice(0, beforeAt.indexOf('/'))
      if (firstSeg.includes(':') && (!isHttp || !isRealHostPortSegment(firstSeg))) {
        if (jumpToTrailingAt) {
          return { hasUserinfo: true, stripToIndex: beforeQuery.length + trailingAt + 1 }
        }
        return { hasUserinfo: true, stripToIndex: lastAtInPath + 1 }
      }
    }
  }

  // 口令含 ? 或 # 且位于唯一 @ 之前（例如 postgres://app:p?1@db:5432/app）；排除 https://host:port?email=a@b
  const lastAtAll = afterScheme.lastIndexOf('@')
  const firstSeg = beforeQuery.split('/')[0] ?? ''
  if (lastAtAll !== -1 && lastAtInPath === -1) {
    const candidateBefore = afterScheme.slice(0, lastAtAll)
    if (
      candidateBefore.includes(':') &&
      (!isHttp || (!candidateBefore.includes('/') && !isRealHostPortSegment(firstSeg))) &&
      (!isRealHostPortSegment(firstSeg) || !isHttp)
    ) {
      return { hasUserinfo: true, stripToIndex: lastAtAll + 1 }
    }
  }

  // 兜底：若仍含 @ 且 authority 首段含冒号却非明确 host:port，视为携带凭据
  if (lastAtAll !== -1 && firstSeg.includes(':') && !isRealHostPortSegment(firstSeg)) {
    return { hasUserinfo: true, stripToIndex: lastAtAll + 1 }
  }

  return { hasUserinfo: false, stripToIndex: -1 }
}

function lineHasEmbeddedCredentials(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed) return false

  const schemeMatch = COMPOUND_SCHEME_RE.exec(trimmed)
  if (schemeMatch) {
    const afterScheme = trimmed.slice(schemeMatch[0].length)
    if (hasSchemeAuthorityUserinfo(afterScheme, trimmed).hasUserinfo) return true
    const qIdx = afterScheme.search(/[?#]/)
    const beforeQuery = qIdx === -1 ? afterScheme : afterScheme.slice(0, qIdx)
    const queryAndHash = qIdx === -1 ? '' : afterScheme.slice(qIdx)
    if (queryAndHash && SENSITIVE_URL_PARAM_RE.test(queryAndHash)) return true
    const semiIdx = beforeQuery.indexOf(';')
    if (semiIdx !== -1 && SENSITIVE_URL_PARAM_RE.test(beforeQuery.slice(semiIdx))) return true
    return false
  }

  if (JDBC_COLON_AUTH_RE.test(trimmed)) return true

  // ADO / ODBC / libpq 键值连接串（如 Server=...;Password=...; 或 host=... password=...）
  if (SENSITIVE_KV_DSN_RE.test(trimmed)) return true

  // 无协议头的 user:pass@host[:port]（不误伤裸邮箱 alice@example.com）
  const slashIdx = trimmed.indexOf('/')
  const hostPart = slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx)
  const atIdx = hostPart.lastIndexOf('@')
  if (atIdx > 0 && hostPart.slice(0, atIdx).includes(':')) return true

  return false
}

// 检测多行或单行 URL / DSN 文本是否携带嵌入式口令、敏感查询参数或键值连接串口令
export function urlHasEmbeddedCredentials(raw: string): boolean {
  for (const line of raw.split(/\r?\n/)) {
    if (lineHasEmbeddedCredentials(line)) return true
  }
  return false
}

// 剥离单行 URL / DSN 中的 userinfo、敏感查询参数与分号凭据段；无法安全剥离时返回空串（绝不泄露口令）
export function stripUrlCredentials(line: string): string {
  const trimmed = line.trim()
  if (!trimmed) return ''

  const schemeMatch = COMPOUND_SCHEME_RE.exec(trimmed)
  if (schemeMatch) {
    const schemePrefix = schemeMatch[0]
    let afterScheme = trimmed.slice(schemePrefix.length)

    const { hasUserinfo, stripToIndex } = hasSchemeAuthorityUserinfo(afterScheme, trimmed)
    if (hasUserinfo) {
      if (stripToIndex <= 0 || stripToIndex >= afterScheme.length) return ''
      const candidate = afterScheme.slice(stripToIndex)
      const hostHead = candidate.split(/[/?#;]/)[0] ?? ''
      if (!hostHead || /[\s@]/.test(hostHead)) return ''
      afterScheme = candidate
    }

    const qIdx = afterScheme.search(/[?#]/)
    let beforeQuery = qIdx === -1 ? afterScheme : afterScheme.slice(0, qIdx)
    let queryAndHash = qIdx === -1 ? '' : afterScheme.slice(qIdx)

    const semiIdx = beforeQuery.indexOf(';')
    if (semiIdx !== -1 && SENSITIVE_URL_PARAM_RE.test(beforeQuery.slice(semiIdx))) {
      beforeQuery = beforeQuery.slice(0, semiIdx)
    }
    if (queryAndHash && SENSITIVE_URL_PARAM_RE.test(queryAndHash)) {
      queryAndHash = ''
    }

    const result = `${schemePrefix}${beforeQuery}${queryAndHash}`
    if (!beforeQuery || lineHasEmbeddedCredentials(result)) return ''
    return result
  }

  if (JDBC_COLON_AUTH_RE.test(trimmed)) return ''

  if (SENSITIVE_KV_DSN_RE.test(trimmed)) return ''

  const slashIdx = trimmed.indexOf('/')
  const hostPart = slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx)
  const restPath = slashIdx === -1 ? '' : trimmed.slice(slashIdx)
  const atIdx = hostPart.lastIndexOf('@')
  if (atIdx !== -1) {
    const hostAfterAt = hostPart.slice(atIdx + 1)
    if (!hostAfterAt || /[?#\s@]/.test(hostAfterAt)) return ''
    const result = `${hostAfterAt}${restPath}`
    return lineHasEmbeddedCredentials(result) ? '' : result
  }

  return trimmed
}

export type CredentialQueryMatchTier = 1 | 2 | 3 | 4

export interface CredentialQueryMatchOptions {
  /** 额外纳入第 4 档兜底子串匹配的文本（如管理界面兼容搜索场域与字段名） */
  extraSearchText?: readonly string[]
}

// 四档关键词匹配（按空格分词、大小写不敏感，全部词项均须命中）：
// Tier 1: slug 精确命中
// Tier 2: label 精确或前缀命中（前缀至少 2 字符）
// Tier 3: uris 或 username 子串命中
// Tier 4: description / tags / slug / label 及可选扩展字段子串命中
export function matchCredentialQueryTier(
  query: string,
  cred: Pick<CredentialMeta, 'slug' | 'label' | 'uris' | 'username' | 'description' | 'tags'>,
  options?: CredentialQueryMatchOptions,
): CredentialQueryMatchTier | null {
  const full = query.trim().toLowerCase()
  if (!full) return null
  const tokens = full.split(/\s+/).filter(Boolean)
  if (!tokens.length) return null

  const slug = cred.slug.toLowerCase()
  const label = cred.label.toLowerCase()
  const uris = cred.uris.map((u) => u.toLowerCase())
  const username = (cred.username ?? '').toLowerCase()
  const description = (cred.description ?? '').toLowerCase()
  const tags = cred.tags.map((tg) => tg.toLowerCase())
  const extra =
    options?.extraSearchText?.map((text) => text.toLowerCase()).filter((text) => text.length > 0) ??
    []

  let bestTokenTier: CredentialQueryMatchTier = 4
  for (const token of tokens) {
    let tier: CredentialQueryMatchTier | null = null
    if (slug === token) {
      tier = 1
    } else if (label === token || (token.length >= 2 && label.startsWith(token))) {
      tier = 2
    } else if (
      uris.some((u) => u.includes(token)) ||
      (username !== '' && username.includes(token))
    ) {
      tier = 3
    } else if (
      slug.includes(token) ||
      label.includes(token) ||
      description.includes(token) ||
      tags.some((tg) => tg.includes(token)) ||
      extra.some((text) => text.includes(token))
    ) {
      tier = 4
    }
    if (tier === null) return null
    if (tier < bestTokenTier) bestTokenTier = tier
  }

  if (slug === full) return 1
  if (label === full || (full.length >= 2 && label.startsWith(full))) return 2
  return bestTokenTier
}
