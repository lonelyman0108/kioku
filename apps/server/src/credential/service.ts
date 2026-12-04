import { randomUUID } from 'node:crypto'

import {
  CREDENTIAL_FIELDS_MAX,
  DEFAULT_LOCALE,
  defaultPrimaryFieldForKind,
  extractCredentialPlaceholders,
  normalizeSlugList,
  type CreateCredentialRequest,
  type CredentialMeta,
  type CredentialReferenceItem,
  type CredentialRefStatus,
  type Locale,
  type ResolveCredentialsRequest,
  type ResolveCredentialsResponse,
  type RevealCredentialRequest,
  type RevealCredentialResponse,
  type UpdateCredentialRequest,
  type UpsertCredentialByKeyRequest,
} from '@kioku/contracts'
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm'

import {
  canAccessCredential,
  credentialRealmConditionSql,
  resolveKeyDefaultRealms,
  type AccessScope,
} from '../access/scope'
import type { MasterKey } from '../crypto/keyring'
import { isUniqueViolation, withTx, type Db, type Tx } from '../db/client'
import { credentials, entries } from '../db/schema'
import { t } from '../i18n'
import { MemoryError } from '../memory/errors'
import {
  buildNormalizedFieldMeta,
  openCredentialPayload,
  prepareCredentialWrite,
  sealCredentialPayload,
  type NormalizedCredentialPayload,
  type PreparedCredentialWrite,
} from './payload'

export {
  openCredentialPayload,
  prepareCredentialWrite,
  type NormalizedCredentialPayload,
  type PreparedCredentialWrite,
}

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

type AuditTxCallback<T> = (tx: Tx, value: T) => Promise<(() => void) | void>

type CredentialRow = typeof credentials.$inferSelect

function toMeta(row: CredentialRow): CredentialMeta {
  return {
    id: row.id,
    slug: row.slug,
    label: row.label,
    description: row.description,
    kind: row.kind,
    primaryField: row.primaryField,
    fieldMeta: row.fieldMeta,
    tags: row.tags,
    allowedRealms: row.allowedRealms,
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, '\\$&')
}

export class CredentialService {
  constructor(
    private readonly db: Db,
    private readonly masterKey: MasterKey | null,
  ) {}

  async list(): Promise<CredentialMeta[]> {
    const rows = await this.db.select().from(credentials).orderBy(asc(credentials.slug))
    return rows.map(toMeta)
  }

  async create(
    input: CreateCredentialRequest,
    locale: Locale = DEFAULT_LOCALE,
    onTx?: AuditTxCallback<CredentialMeta>,
  ): Promise<CredentialMeta> {
    const id = randomUUID()
    const prepared = prepareCredentialWrite(input, locale)
    const sealed = sealCredentialPayload(this.masterKey, id, prepared.payload, locale)
    try {
      const { meta, emit } = await withTx(this.db, async (tx) => {
        const [row] = await tx
          .insert(credentials)
          .values({
            id,
            slug: input.slug,
            label: input.label,
            description: input.description ?? null,
            kind: prepared.kind,
            primaryField: prepared.primaryField,
            fieldMeta: prepared.fieldMeta,
            tags: normalizeSlugList(input.tags),
            allowedRealms: input.allowedRealms ?? null,
            ciphertext: sealed.ciphertext,
            wrappedKey: sealed.wrappedKey,
            keyId: sealed.keyId,
          })
          .returning()
        const created = toMeta(row!)
        const emitAudit = await onTx?.(tx, created)
        return { meta: created, emit: emitAudit }
      })
      emit?.()
      return meta
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new MemoryError(409, t(locale, 'cred.slugExists', { slug: input.slug }))
      }
      throw err
    }
  }

  private async applyUpdateInTx(
    tx: Tx,
    now: Date,
    existing: CredentialRow,
    input: UpdateCredentialRequest,
    allowedRealmsOverride?: { specified: boolean; value: string[] | null },
    locale: Locale = DEFAULT_LOCALE,
  ): Promise<CredentialMeta> {
    const nextKind = input.kind ?? existing.kind
    const touchesSecretValues =
      input.value !== undefined || input.fields !== undefined || Boolean(input.removeFields?.length)
    const changesPrimaryField =
      input.primaryField !== undefined && input.primaryField !== existing.primaryField
    const needsDecrypt =
      touchesSecretValues ||
      changesPrimaryField ||
      (input.fieldMeta !== undefined && existing.fieldMeta.length === 0)

    let nextPrimaryField = existing.primaryField
    let nextFieldMeta = existing.fieldMeta
    let nextSealed: { ciphertext: Buffer; wrappedKey: Buffer; keyId: string } | null = null

    if (needsDecrypt) {
      const current = openCredentialPayload(this.masterKey, existing, locale)
      let nextFields: Record<string, string>

      if (input.fields === null) {
        if (input.value !== undefined) {
          const keepKey = input.primaryField ?? existing.primaryField
          nextFields = { [keepKey]: input.value }
        } else if (input.primaryField !== undefined) {
          if (!Object.hasOwn(current.fields, input.primaryField)) {
            throw new MemoryError(
              400,
              t(locale, 'cred.primaryFieldMissing', { field: input.primaryField }),
            )
          }
          nextFields = { [input.primaryField]: current.fields[input.primaryField]! }
        } else {
          const keepKey = existing.primaryField
          const keepVal = Object.hasOwn(current.fields, keepKey)
            ? current.fields[keepKey]!
            : current.value
          nextFields = { [keepKey]: keepVal }
        }
      } else {
        nextFields = { ...current.fields }
        if (input.removeFields?.length) {
          for (const keyToRemove of input.removeFields) {
            delete nextFields[keyToRemove]
          }
        }
        if (input.value !== undefined) {
          const targetKey = input.primaryField ?? existing.primaryField
          nextFields[targetKey] = input.value
        }
        if (input.fields) {
          for (const [k, v] of Object.entries(input.fields)) {
            nextFields[k] = v
          }
        }
      }

      const fieldKeys = Object.keys(nextFields)
      if (!fieldKeys.length) {
        throw new MemoryError(400, t(locale, 'cred.keepAtLeastOneField'))
      }
      if (fieldKeys.length > CREDENTIAL_FIELDS_MAX) {
        throw new MemoryError(400, t(locale, 'cred.tooManyFields', { max: CREDENTIAL_FIELDS_MAX }))
      }

      nextFieldMeta = buildNormalizedFieldMeta(
        nextKind,
        fieldKeys,
        input.fieldMeta,
        existing.fieldMeta,
      )

      const templateDefault = defaultPrimaryFieldForKind(nextKind)
      if (input.primaryField !== undefined) {
        if (!Object.hasOwn(nextFields, input.primaryField)) {
          throw new MemoryError(
            400,
            t(locale, 'cred.primaryFieldMissing', { field: input.primaryField }),
          )
        }
        nextPrimaryField = input.primaryField
      } else if (Object.hasOwn(nextFields, existing.primaryField)) {
        nextPrimaryField = existing.primaryField
      } else if (Object.hasOwn(nextFields, templateDefault)) {
        nextPrimaryField = templateDefault
      } else {
        nextPrimaryField = nextFieldMeta[0]!.name
      }

      const payload: NormalizedCredentialPayload = {
        value: nextFields[nextPrimaryField]!,
        fields: nextFields,
      }
      nextSealed = sealCredentialPayload(this.masterKey, existing.id, payload, locale)
    } else if (input.fieldMeta !== undefined && existing.fieldMeta.length > 0) {
      nextFieldMeta = buildNormalizedFieldMeta(
        nextKind,
        existing.fieldMeta.map((f) => f.name),
        input.fieldMeta,
        existing.fieldMeta,
      )
    }

    const updateRealms =
      allowedRealmsOverride !== undefined
        ? allowedRealmsOverride.specified
          ? { allowedRealms: allowedRealmsOverride.value }
          : {}
        : input.allowedRealms !== undefined
          ? { allowedRealms: input.allowedRealms }
          : {}

    const [updated] = await tx
      .update(credentials)
      .set({
        ...(input.label !== undefined ? { label: input.label } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.kind !== undefined ? { kind: nextKind } : {}),
        ...(nextPrimaryField !== existing.primaryField ? { primaryField: nextPrimaryField } : {}),
        ...(needsDecrypt || input.fieldMeta !== undefined ? { fieldMeta: nextFieldMeta } : {}),
        ...(input.tags !== undefined ? { tags: normalizeSlugList(input.tags) } : {}),
        ...updateRealms,
        ...(nextSealed
          ? {
              ciphertext: nextSealed.ciphertext,
              wrappedKey: nextSealed.wrappedKey,
              keyId: nextSealed.keyId,
            }
          : {}),
        updatedAt: now,
      })
      .where(eq(credentials.id, existing.id))
      .returning()

    if (!updated) throw new MemoryError(404, t(locale, 'cred.notFound'))
    return toMeta(updated)
  }

  async update(
    id: string,
    input: UpdateCredentialRequest,
    locale: Locale = DEFAULT_LOCALE,
    onTx?: AuditTxCallback<{
      prevAllowedRealms: string[] | null
      changedFields: string[]
      updated: CredentialMeta
    }>,
  ): Promise<CredentialMeta> {
    const { updated, emit } = await withTx(this.db, async (tx, now) => {
      const [existing] = await tx
        .select()
        .from(credentials)
        .where(eq(credentials.id, id))
        .for('update')
      if (!existing) throw new MemoryError(404, t(locale, 'cred.notFound'))
      const next = await this.applyUpdateInTx(tx, now, existing, input, undefined, locale)
      const changedFields: string[] = []
      if (existing.label !== next.label) changedFields.push('label')
      if (existing.description !== next.description) changedFields.push('description')
      if (existing.kind !== next.kind) changedFields.push('kind')
      if (existing.primaryField !== next.primaryField) changedFields.push('primaryField')
      if (JSON.stringify(existing.fieldMeta) !== JSON.stringify(next.fieldMeta)) {
        changedFields.push('fieldMeta')
      }
      if (JSON.stringify(existing.tags) !== JSON.stringify(next.tags)) {
        changedFields.push('tags')
      }
      if (JSON.stringify(existing.allowedRealms) !== JSON.stringify(next.allowedRealms)) {
        changedFields.push('allowedRealms')
      }
      if (input.value !== undefined) changedFields.push('value')
      if (input.fields !== undefined) changedFields.push('fields')
      if (input.removeFields?.length) changedFields.push('removeFields')
      const emitAudit = await onTx?.(tx, {
        prevAllowedRealms: existing.allowedRealms,
        changedFields,
        updated: next,
      })
      return { updated: next, emit: emitAudit }
    })
    emit?.()
    return updated
  }

  // 供命令行 kioku cred set 按标识新建或原地更新复合凭据：严守访问密钥读写与凭据场域边界（失败即拒绝）
  async upsertForKey(
    scope: AccessScope,
    slug: string,
    input: UpsertCredentialByKeyRequest,
    locale: Locale = DEFAULT_LOCALE,
    onTx?: AuditTxCallback<{ created: boolean; credential: CredentialMeta }>,
  ): Promise<{ created: boolean; credential: CredentialMeta }> {
    if (scope.kind === 'key') {
      if (!scope.canWrite) throw new MemoryError(403, t(locale, 'access.noWritePermission'))
      if (!scope.canResolveCredentials) throw new MemoryError(403, t(locale, 'cred.noPermission'))
    }
    if (!this.masterKey) {
      throw new MemoryError(503, t(locale, 'cred.masterKeyRequiredSave'))
    }

    const keyAllowed =
      scope.kind === 'key' && scope.allowedRealms !== null
        ? normalizeSlugList(scope.allowedRealms)
        : null
    if (keyAllowed !== null && keyAllowed.length === 0) {
      throw new MemoryError(403, t(locale, 'cred.universalKeyCannotMutate'))
    }
    const keyAllowedSet = keyAllowed !== null ? new Set(keyAllowed) : null

    const assertRealmsWithinKey = (realms: readonly string[] | null): string[] => {
      if (!keyAllowedSet) {
        return realms ? normalizeSlugList(realms) : []
      }
      if (!realms || realms.length === 0) {
        throw new MemoryError(403, t(locale, 'cred.scopedKeyCannotUnrestrict'))
      }
      const normalized = normalizeSlugList(realms)
      if (!normalized.length) {
        throw new MemoryError(403, t(locale, 'cred.scopedKeyCannotUnrestrict'))
      }
      for (const realm of normalized) {
        if (!keyAllowedSet.has(realm)) {
          throw new MemoryError(403, t(locale, 'access.realmOutOfScope', { realm }))
        }
      }
      return normalized
    }

    const { result, emit } = await withTx(this.db, async (tx, now) => {
      const [existing] = await tx
        .select()
        .from(credentials)
        .where(eq(credentials.slug, slug))
        .for('update')

      if (existing) {
        if (scope.kind === 'key') {
          if (!canAccessCredential(scope, existing)) {
            throw new MemoryError(403, t(locale, 'cred.slugInaccessible'))
          }
          if (keyAllowedSet) {
            const existingRealms = existing.allowedRealms
              ? normalizeSlugList(existing.allowedRealms)
              : []
            if (
              !existingRealms.length ||
              existingRealms.some((realm) => !keyAllowedSet.has(realm))
            ) {
              throw new MemoryError(403, t(locale, 'cred.containsExtraRealms'))
            }
          }
        }

        let allowedRealmsOverride: { specified: boolean; value: string[] | null } = {
          specified: false,
          value: null,
        }
        if (input.allowedRealms !== undefined) {
          if (keyAllowedSet) {
            allowedRealmsOverride = {
              specified: true,
              value: assertRealmsWithinKey(input.allowedRealms),
            }
          } else {
            const normalized = input.allowedRealms ? normalizeSlugList(input.allowedRealms) : null
            allowedRealmsOverride = {
              specified: true,
              value: normalized && normalized.length > 0 ? normalized : null,
            }
          }
        }

        const updated = await this.applyUpdateInTx(
          tx,
          now,
          existing,
          input,
          allowedRealmsOverride,
          locale,
        )
        const res = { created: false, credential: updated }
        const emitAudit = await onTx?.(tx, res)
        return { result: res, emit: emitAudit }
      }

      if (!input.label) {
        throw new MemoryError(400, t(locale, 'cred.labelRequired'))
      }
      if (input.fields === null) {
        throw new MemoryError(400, t(locale, 'cred.atLeastOneField'))
      }

      let resolvedRealms: string[] | null
      if (keyAllowedSet && scope.kind === 'key') {
        resolvedRealms =
          input.allowedRealms !== undefined
            ? assertRealmsWithinKey(input.allowedRealms)
            : resolveKeyDefaultRealms(scope)
      } else if (input.allowedRealms !== undefined) {
        const normalized = input.allowedRealms ? normalizeSlugList(input.allowedRealms) : null
        resolvedRealms = normalized && normalized.length > 0 ? normalized : null
      } else {
        resolvedRealms = null
      }

      const id = randomUUID()
      const prepared = prepareCredentialWrite(
        {
          kind: input.kind,
          primaryField: input.primaryField,
          fieldMeta: input.fieldMeta,
          value: input.value,
          fields: input.fields,
        },
        locale,
      )
      const sealed = sealCredentialPayload(this.masterKey, id, prepared.payload, locale)
      try {
        const [inserted] = await tx
          .insert(credentials)
          .values({
            id,
            slug,
            label: input.label,
            description: input.description ?? null,
            kind: prepared.kind,
            primaryField: prepared.primaryField,
            fieldMeta: prepared.fieldMeta,
            tags: normalizeSlugList(input.tags),
            allowedRealms: resolvedRealms,
            ciphertext: sealed.ciphertext,
            wrappedKey: sealed.wrappedKey,
            keyId: sealed.keyId,
            createdAt: now,
            updatedAt: now,
          })
          .returning()
        const res = { created: true, credential: toMeta(inserted!) }
        const emitAudit = await onTx?.(tx, res)
        return { result: res, emit: emitAudit }
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new MemoryError(409, t(locale, 'cred.slugExistsRetry', { slug }))
        }
        throw err
      }
    })
    emit?.()
    return result
  }

  async remove(
    id: string,
    locale: Locale = DEFAULT_LOCALE,
    onTx?: AuditTxCallback<{ slug: string; allowedRealms: string[] | null }>,
  ): Promise<{ slug: string; allowedRealms: string[] | null }> {
    const { removed, emit } = await withTx(this.db, async (tx) => {
      const deleted = await tx.delete(credentials).where(eq(credentials.id, id)).returning({
        id: credentials.id,
        slug: credentials.slug,
        allowedRealms: credentials.allowedRealms,
      })
      if (!deleted.length) throw new MemoryError(404, t(locale, 'cred.notFound'))
      const info = { slug: deleted[0]!.slug, allowedRealms: deleted[0]!.allowedRealms }
      const emitAudit = await onTx?.(tx, info)
      return { removed: info, emit: emitAudit }
    })
    emit?.()
    return removed
  }

  // 分层受控解密：scope='plain' 仅返回非机密属性字段，field 仅返回单字段，缺省或 scope='all' 返回全量
  async reveal(
    id: string,
    request: RevealCredentialRequest = {},
    locale: Locale = DEFAULT_LOCALE,
    onMeta?: (meta: { slug: string }) => void,
  ): Promise<RevealCredentialResponse> {
    const [row] = await this.db.select().from(credentials).where(eq(credentials.id, id)).limit(1)
    if (!row) throw new MemoryError(404, t(locale, 'cred.notFound'))
    const payload = openCredentialPayload(this.masterKey, row, locale)

    if (request.field !== undefined) {
      if (!Object.hasOwn(payload.fields, request.field)) {
        throw new MemoryError(
          404,
          t(locale, 'cred.fieldNotFound', { slug: row.slug, field: request.field }),
        )
      }
      onMeta?.({ slug: row.slug })
      return {
        field: request.field,
        value: payload.fields[request.field]!,
      }
    }

    if (request.scope === 'plain') {
      const plainFields: Record<string, string> = {}
      for (const meta of row.fieldMeta) {
        if (!meta.secret && Object.hasOwn(payload.fields, meta.name)) {
          plainFields[meta.name] = payload.fields[meta.name]!
        }
      }
      onMeta?.({ slug: row.slug })
      return { fields: plainFields }
    }

    onMeta?.({ slug: row.slug })
    return {
      value: payload.value,
      fields: payload.fields,
    }
  }

  // 反查在活跃正式记忆中引用了指定凭据的记录（先 SQL 粗筛，再精确解析占位符避免前缀误伤）
  async references(
    id: string,
    locale: Locale = DEFAULT_LOCALE,
  ): Promise<CredentialReferenceItem[]> {
    const [cred] = await this.db
      .select({ id: credentials.id, slug: credentials.slug })
      .from(credentials)
      .where(eq(credentials.id, id))
      .limit(1)
    if (!cred) throw new MemoryError(404, t(locale, 'cred.notFound'))

    const pattern = `%{{cred:${escapeLikePattern(cred.slug)}%`
    const rows = await this.db
      .select({
        id: entries.id,
        shortId: entries.shortId,
        title: entries.title,
        realms: entries.realms,
        content: entries.content,
        updatedAt: entries.updatedAt,
      })
      .from(entries)
      .where(
        and(
          eq(entries.kind, 'entry'),
          isNull(entries.deletedAt),
          sql`${entries.content} ilike ${pattern} escape '\\'`,
        ),
      )
      .orderBy(desc(entries.updatedAt), asc(entries.shortId))

    const items: CredentialReferenceItem[] = []
    for (const row of rows) {
      const placeholders = extractCredentialPlaceholders(row.content)
      const fields: (string | null)[] = []
      const seen = new Set<string>()
      for (const p of placeholders) {
        if (p.slug !== cred.slug) continue
        const key = p.field === null ? '\0' : p.field
        if (seen.has(key)) continue
        seen.add(key)
        fields.push(p.field)
      }
      if (!fields.length) continue
      items.push({
        id: row.id,
        shortId: row.shortId,
        title: row.title,
        realms: row.realms,
        updatedAt: row.updatedAt.toISOString(),
        fields,
      })
    }
    return items
  }

  // 供 MCP kioku_list_credentials 使用：仅返回元数据，绝不解密值，严格按 allowed_realms 失败即拒绝
  async listForScope(scope: AccessScope): Promise<CredentialMeta[]> {
    if (scope.kind === 'key' && !scope.canResolveCredentials) return []
    const rows = await this.db
      .select()
      .from(credentials)
      .where(credentialRealmConditionSql(scope))
      .orderBy(asc(credentials.slug))
    return rows.map(toMeta)
  }

  // 供 kioku run 一次性原子取值；显式 #field 严格校验存在性，严禁静默回退主值
  async resolveForKey(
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
    const rows = await this.db
      .select()
      .from(credentials)
      .where(inArray(credentials.slug, [...candidateSlugs]))
    const bySlug = new Map(rows.map((r) => [r.slug, r]))

    const values: ResolveCredentialsResponse['values'] = []
    const hits = new Map<string, ResolvedCredentialHit>()
    const recordHit = (row: CredentialRow, field: string, requestedIdentifier?: string) => {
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
          const payload = openCredentialPayload(this.masterKey, row, locale)
          if (Object.hasOwn(payload.fields, ref.field)) {
            values.push({
              identifier: ref.identifier,
              field: ref.field,
              value: payload.fields[ref.field]!,
            })
            recordHit(row, ref.field)
            continue
          }
        }

        const compositeRow = bySlug.get(`${ref.identifier}-${ref.field}`)
        if (compositeRow && canAccessCredential(scope, compositeRow)) {
          const payload = openCredentialPayload(this.masterKey, compositeRow, locale)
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
      const payload = openCredentialPayload(this.masterKey, row, locale)
      const resolvedValue = Object.hasOwn(payload.fields, row.primaryField)
        ? payload.fields[row.primaryField]!
        : payload.value

      values.push({
        identifier: ref.identifier,
        field: 'value',
        value: resolvedValue,
      })
      recordHit(row, row.primaryField || 'value')
    }

    // 全部 refs 校验并解密成功后再直接更新 last_used_at，避免混合批失败时污染使用时间
    const resolvedHits = [...hits.values()]
    if (resolvedHits.length > 0) {
      try {
        await this.db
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

    return { values, expired: [] }
  }

  // 解析词条正文中的 {{cred:...}} 占位符可用状态（仅检查可见性与 field_meta 元数据，不解密值）
  async placeholderStatuses(
    db: Db | Tx,
    scope: AccessScope,
    content: string,
  ): Promise<CredentialRefStatus[]> {
    const parsed = extractCredentialPlaceholders(content)
    if (!parsed.length) return []
    const deduped: { slug: string; field: string | null }[] = []
    const seen = new Set<string>()
    for (const item of parsed) {
      const key = `${item.slug}#${item.field ?? ''}`
      if (seen.has(key)) continue
      seen.add(key)
      deduped.push({ slug: item.slug, field: item.field })
    }

    const candidateSlugs = new Set<string>()
    for (const item of deduped) {
      candidateSlugs.add(item.slug)
      if (item.field) candidateSlugs.add(`${item.slug}-${item.field}`)
    }

    const rows = await db
      .select({
        slug: credentials.slug,
        label: credentials.label,
        allowedRealms: credentials.allowedRealms,
        primaryField: credentials.primaryField,
        fieldMeta: credentials.fieldMeta,
      })
      .from(credentials)
      .where(inArray(credentials.slug, [...candidateSlugs]))
    const bySlug = new Map(rows.map((r) => [r.slug, r]))

    return deduped.map((item) => {
      if (item.field !== null) {
        const row = bySlug.get(item.slug)
        if (row && canAccessCredential(scope, row)) {
          const fieldExists =
            row.fieldMeta.length > 0
              ? row.fieldMeta.some((f) => f.name === item.field)
              : item.field === 'value' || item.field === row.primaryField
          if (fieldExists) {
            return {
              slug: item.slug,
              field: item.field,
              available: true,
              label: row.label,
            }
          }
        }
        const composite = bySlug.get(`${item.slug}-${item.field}`)
        if (composite && canAccessCredential(scope, composite)) {
          return {
            slug: item.slug,
            field: item.field,
            available: true,
            label: composite.label,
          }
        }
        return {
          slug: item.slug,
          field: item.field,
          available: false,
          label: null,
        }
      }

      const row = bySlug.get(item.slug)
      const available = Boolean(row && canAccessCredential(scope, row))
      return {
        slug: item.slug,
        field: null,
        available,
        label: available ? (row?.label ?? null) : null,
      }
    })
  }
}
