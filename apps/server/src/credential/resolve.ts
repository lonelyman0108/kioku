import {
  DEFAULT_LOCALE,
  type Locale,
  type ResolveCredentialsRequest,
  type ResolveCredentialsResponse,
} from '@kioku/contracts'
import { inArray, sql } from 'drizzle-orm'

import { canAccessCredential, type AccessScope } from '../access/scope'
import type { MasterKey } from '../crypto/keyring'
import type { Db } from '../db/client'
import { credentials } from '../db/schema'
import { t } from '../i18n'
import { MemoryError } from '../memory/errors'
import { openCredentialPayload } from './payload'
import { recordScrubSecrets } from './secretScrubber'

type CredentialRow = typeof credentials.$inferSelect

export interface ResolvedCredentialHit {
  id: string
  slug: string
  fields: string[]
  requestedIdentifier?: string
}

export interface ResolveFailureInfo {
  reason: 'no_resolve_permission' | 'realm_forbidden' | 'not_found' | 'field_not_found'
  slug: string | null
}

export interface ResolveForKeyHooks {
  onResolved?: (hits: ResolvedCredentialHit[]) => void
  onFailure?: (info: ResolveFailureInfo) => void
  onLastUsedError?: (err: unknown) => void
}

// 供 kioku run 与 MCP kioku_reveal_credential 复用的一次性原子取值：
// 显式 #field 严格校验存在性、绝不回退主值，全部校验解密成功后更新 last_used_at 并登记防漏回洗缓存
export async function resolveCredentialsForKey(
  db: Db,
  masterKey: MasterKey | null,
  scope: AccessScope,
  request: ResolveCredentialsRequest,
  locale: Locale = DEFAULT_LOCALE,
  hooks?: ResolveForKeyHooks,
): Promise<ResolveCredentialsResponse> {
  if (scope.kind === 'key' && !scope.canResolveCredentials) {
    hooks?.onFailure?.({ reason: 'no_resolve_permission', slug: null })
    throw new MemoryError(403, t(locale, 'cred.noResolvePermission'))
  }
  const candidateSlugs = new Set<string>()
  for (const ref of request.refs) {
    candidateSlugs.add(ref.identifier)
    if (ref.field) candidateSlugs.add(`${ref.identifier}-${ref.field}`)
  }
  const rows = await db
    .select()
    .from(credentials)
    .where(inArray(credentials.slug, [...candidateSlugs]))
  const bySlug = new Map(rows.map((r) => [r.slug, r]))

  const values: ResolveCredentialsResponse['values'] = []
  const resolvedSecretValues: string[] = []
  const hits = new Map<string, ResolvedCredentialHit>()
  const isFieldSecret = (row: CredentialRow, fieldName: string) =>
    row.fieldMeta.find((m) => m.name === fieldName)?.secret !== false

  const recordHit = (
    row: CredentialRow,
    field: string,
    value: string,
    requestedIdentifier?: string,
  ) => {
    if (isFieldSecret(row, field)) {
      resolvedSecretValues.push(value)
    }
    const existing = hits.get(row.slug)
    if (existing) {
      if (!existing.fields.includes(field)) existing.fields.push(field)
      if (requestedIdentifier && !existing.requestedIdentifier) {
        existing.requestedIdentifier = requestedIdentifier
      }
      return
    }
    hits.set(row.slug, {
      id: row.id,
      slug: row.slug,
      fields: [field],
      ...(requestedIdentifier ? { requestedIdentifier } : {}),
    })
  }

  for (const ref of request.refs) {
    if (ref.field !== undefined) {
      const row = bySlug.get(ref.identifier)
      const canAccessPrimary = Boolean(row && canAccessCredential(scope, row))
      if (canAccessPrimary && row) {
        const payload = openCredentialPayload(masterKey, row, locale)
        if (Object.hasOwn(payload.fields, ref.field)) {
          const val = payload.fields[ref.field]!
          values.push({
            identifier: ref.identifier,
            field: ref.field,
            value: val,
          })
          recordHit(row, ref.field, val)
          continue
        }
      }

      const compositeRow = bySlug.get(`${ref.identifier}-${ref.field}`)
      if (compositeRow && canAccessCredential(scope, compositeRow)) {
        const payload = openCredentialPayload(masterKey, compositeRow, locale)
        const resolvedValue = Object.hasOwn(payload.fields, compositeRow.primaryField)
          ? payload.fields[compositeRow.primaryField]!
          : payload.value
        values.push({
          identifier: ref.identifier,
          field: ref.field,
          value: resolvedValue,
        })
        recordHit(
          compositeRow,
          compositeRow.primaryField || 'value',
          resolvedValue,
          `${ref.identifier}#${ref.field}`,
        )
        continue
      }

      if (!canAccessPrimary) {
        if (row) {
          hooks?.onFailure?.({ reason: 'realm_forbidden', slug: row.slug })
        } else if (compositeRow) {
          hooks?.onFailure?.({ reason: 'realm_forbidden', slug: compositeRow.slug })
        } else {
          hooks?.onFailure?.({ reason: 'not_found', slug: ref.identifier })
        }
        throw new MemoryError(
          404,
          t(locale, 'cred.notFoundOrForbidden', { identifier: ref.identifier }),
        )
      }
      if (compositeRow) {
        hooks?.onFailure?.({ reason: 'realm_forbidden', slug: compositeRow.slug })
      } else {
        hooks?.onFailure?.({ reason: 'field_not_found', slug: row!.slug })
      }
      throw new MemoryError(
        404,
        t(locale, 'cred.fieldNotFound', { slug: ref.identifier, field: ref.field }),
      )
    }

    const row = bySlug.get(ref.identifier)
    if (!row || !canAccessCredential(scope, row)) {
      hooks?.onFailure?.({
        reason: row ? 'realm_forbidden' : 'not_found',
        slug: row ? row.slug : ref.identifier,
      })
      throw new MemoryError(
        404,
        t(locale, 'cred.notFoundOrForbidden', { identifier: ref.identifier }),
      )
    }
    const payload = openCredentialPayload(masterKey, row, locale)
    const resolvedValue = Object.hasOwn(payload.fields, row.primaryField)
      ? payload.fields[row.primaryField]!
      : payload.value

    values.push({
      identifier: ref.identifier,
      field: 'value',
      value: resolvedValue,
    })
    recordHit(row, row.primaryField || 'value', resolvedValue)
  }

  // 全部 refs 校验并解密成功后再直接更新 last_used_at，避免混合批失败时污染使用时间
  const resolvedHits = [...hits.values()]
  if (resolvedHits.length > 0) {
    try {
      await db
        .update(credentials)
        .set({ lastUsedAt: sql`now()` })
        .where(
          inArray(
            credentials.id,
            resolvedHits.map((h) => h.id),
          ),
        )
    } catch (err) {
      hooks?.onLastUsedError?.(err)
    }
  }
  hooks?.onResolved?.(resolvedHits)
  recordScrubSecrets(resolvedSecretValues)

  return { values, expired: [] }
}
