import { randomUUID } from 'node:crypto'

import {
  CREDENTIAL_FIELDS_MAX,
  DEFAULT_LOCALE,
  defaultPrimaryFieldForKind,
  normalizeSlugList,
  type CreateCredentialRequest,
  type CredentialMeta,
  type Locale,
  type ResolveCredentialsRequest,
  type ResolveCredentialsResponse,
  type RevealCredentialRequest,
  type RevealCredentialResponse,
  type UpdateCredentialRequest,
  type UpsertCredentialByKeyRequest,
} from '@kioku/contracts'
import { and, asc, eq, sql } from 'drizzle-orm'

import {
  canAccessCredential,
  credentialRealmConditionSql,
  resolveKeyDefaultRealms,
  type AccessScope,
} from '../access/scope'
import type { MasterKey } from '../crypto/keyring'
import { isUniqueViolation, withTx, type Db, type Tx } from '../db/client'
import { credentials } from '../db/schema'
import { t } from '../i18n'
import { MemoryError } from '../memory/errors'
import { extractNormalizedHosts } from './match'
import {
  buildNormalizedFieldMeta,
  deriveCredentialIndex,
  openCredentialPayload,
  prepareCredentialWrite,
  sealCredentialPayload,
  type DerivedCredentialIndex,
  type NormalizedCredentialPayload,
  type PreparedCredentialWrite,
} from './payload'
import {
  resolveCredentialsForKey,
  type ResolvedCredentialHit,
  type ResolveFailureInfo,
  type ResolveForKeyHooks,
} from './resolve'
import {
  buildSaveUpdateForExisting,
  buildSlugAttempt,
  deriveBaseCredentialSlug,
  normalizeSaveCredentialInput,
  type NormalizedSaveCredential,
  type SaveCredentialByKeyInput,
} from './saveHelper'
import { recordScrubSecrets } from './secretScrubber'

export {
  deriveCredentialIndex,
  openCredentialPayload,
  prepareCredentialWrite,
  type DerivedCredentialIndex,
  type NormalizedCredentialPayload,
  type PreparedCredentialWrite,
  type ResolvedCredentialHit,
  type ResolveFailureInfo,
  type ResolveForKeyHooks,
  type SaveCredentialByKeyInput,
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
    uris: row.uris ?? [],
    username: row.username ?? null,
    tags: row.tags,
    allowedRealms: row.allowedRealms,
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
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
            uris: prepared.index.uris,
            username: prepared.index.username,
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
    const touchesFieldMeta = input.fieldMeta !== undefined
    const needsDecrypt = touchesSecretValues || changesPrimaryField || touchesFieldMeta

    let nextPrimaryField = existing.primaryField
    let nextFieldMeta = existing.fieldMeta
    let nextSealed: { ciphertext: Buffer; wrappedKey: Buffer; keyId: string } | null = null
    let nextIndex: DerivedCredentialIndex | null = null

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

      nextIndex = deriveCredentialIndex(nextFieldMeta, nextFields)
      if (touchesSecretValues || changesPrimaryField) {
        const payload: NormalizedCredentialPayload = {
          value: nextFields[nextPrimaryField]!,
          fields: nextFields,
        }
        nextSealed = sealCredentialPayload(this.masterKey, existing.id, payload, locale)
      }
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
        ...(needsDecrypt ? { fieldMeta: nextFieldMeta } : {}),
        ...(nextIndex ? { uris: nextIndex.uris, username: nextIndex.username } : {}),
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

  // 提取给 upsertForKey 与 saveForKey 共用的密钥写权限与场域校验
  private validateKeyCredentialMutationScope(
    scope: AccessScope,
    locale: Locale,
  ): {
    keyAllowedSet: Set<string> | null
    assertRealmsWithinKey: (realms: readonly string[] | null) => string[]
    assertExistingMutable: (existing: CredentialRow) => void
  } {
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
      if (!keyAllowedSet) return realms ? normalizeSlugList(realms) : []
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

    const assertExistingMutable = (existing: CredentialRow) => {
      if (scope.kind !== 'key') return
      if (!canAccessCredential(scope, existing)) {
        throw new MemoryError(403, t(locale, 'cred.slugInaccessible'))
      }
      if (keyAllowedSet) {
        const existingRealms = existing.allowedRealms
          ? normalizeSlugList(existing.allowedRealms)
          : []
        if (!existingRealms.length || existingRealms.some((realm) => !keyAllowedSet.has(realm))) {
          throw new MemoryError(403, t(locale, 'cred.containsExtraRealms'))
        }
      }
    }

    return { keyAllowedSet, assertRealmsWithinKey, assertExistingMutable }
  }

  private conflictSummary(row: CredentialRow): Record<string, unknown> {
    return {
      slug: row.slug,
      label: row.label,
      uris: row.uris ?? [],
      username: row.username ?? null,
      updatedAt: row.updatedAt.toISOString(),
      allowedRealms: row.allowedRealms,
    }
  }

  private conflictMessageWithSummary(
    baseMessage: string,
    row: CredentialRow,
    locale: Locale,
  ): string {
    const urisText = row.uris?.length ? row.uris.join(', ') : '—'
    const usernameText = row.username ?? '—'
    const summaryLine = t(locale, 'cred.conflictSummaryLine', {
      slug: row.slug,
      label: row.label,
      uris: urisText,
      username: usernameText,
      updatedAt: row.updatedAt.toISOString(),
    })
    return `${baseMessage}\n${summaryLine}`
  }

  private async assertNoVisibleHostUsernameConflictInTx(
    tx: Tx,
    scope: AccessScope,
    input: NormalizedSaveCredential,
    locale: Locale,
  ): Promise<void> {
    if (input.normalizedHosts.length === 0 || !input.normalizedUsername) return
    const sortedHosts = [...input.normalizedHosts].sort()
    for (const host of sortedHosts) {
      const lockKey = `kioku:cred_host_user:${host}:${input.normalizedUsername}`
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`)
    }
    const hostSet = new Set(sortedHosts)
    const visibleSameUser = await tx
      .select()
      .from(credentials)
      .where(
        and(
          credentialRealmConditionSql(scope),
          sql`lower(btrim(${credentials.username})) = ${input.normalizedUsername}`,
        ),
      )
    for (const row of visibleSameUser) {
      const rowHosts = extractNormalizedHosts(row.uris ?? [])
      if (rowHosts.some((host) => hostSet.has(host))) {
        throw new MemoryError(
          409,
          this.conflictMessageWithSummary(
            t(locale, 'cred.conflictHostUsername', { slug: row.slug }),
            row,
            locale,
          ),
          'credential_conflict',
          { existing: this.conflictSummary(row) },
        )
      }
    }
  }

  private async insertSealedInTx(
    tx: Tx,
    now: Date,
    params: {
      slug: string
      label: string
      description: string | null
      prepared: PreparedCredentialWrite
      tags: string[]
      allowedRealms: string[] | null
    },
    locale: Locale,
  ): Promise<CredentialMeta> {
    const id = randomUUID()
    const sealed = sealCredentialPayload(this.masterKey, id, params.prepared.payload, locale)
    const [inserted] = await tx
      .insert(credentials)
      .values({
        id,
        slug: params.slug,
        label: params.label,
        description: params.description,
        kind: params.prepared.kind,
        primaryField: params.prepared.primaryField,
        fieldMeta: params.prepared.fieldMeta,
        uris: params.prepared.index.uris,
        username: params.prepared.index.username,
        tags: params.tags,
        allowedRealms: params.allowedRealms,
        ciphertext: sealed.ciphertext,
        wrappedKey: sealed.wrappedKey,
        keyId: sealed.keyId,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    return toMeta(inserted!)
  }

  private resolveRealmsForCreate(
    scope: AccessScope,
    keyAllowedSet: Set<string> | null,
    assertRealmsWithinKey: (realms: readonly string[] | null) => string[],
    requested: readonly string[] | null | undefined,
  ): string[] | null {
    if (keyAllowedSet && scope.kind === 'key') {
      return requested !== undefined
        ? assertRealmsWithinKey(requested)
        : resolveKeyDefaultRealms(scope)
    }
    if (requested !== undefined) {
      const normalized = requested ? normalizeSlugList(requested) : null
      return normalized && normalized.length > 0 ? normalized : null
    }
    return null
  }

  private resolveRealmsOverride(
    keyAllowedSet: Set<string> | null,
    assertRealmsWithinKey: (realms: readonly string[] | null) => string[],
    requested: readonly string[] | null | undefined,
  ): { specified: boolean; value: string[] | null } {
    if (requested === undefined) return { specified: false, value: null }
    if (keyAllowedSet) {
      return { specified: true, value: assertRealmsWithinKey(requested) }
    }
    const normalized = requested ? normalizeSlugList(requested) : null
    return { specified: true, value: normalized && normalized.length > 0 ? normalized : null }
  }

  // 供命令行 kioku cred set 按标识新建或原地更新托管凭据：严守访问密钥读写与凭据场域边界（失败即拒绝）
  async upsertForKey(
    scope: AccessScope,
    slug: string,
    input: UpsertCredentialByKeyRequest,
    locale: Locale = DEFAULT_LOCALE,
    onTx?: AuditTxCallback<{ created: boolean; credential: CredentialMeta }>,
  ): Promise<{ created: boolean; credential: CredentialMeta }> {
    const { keyAllowedSet, assertRealmsWithinKey, assertExistingMutable } =
      this.validateKeyCredentialMutationScope(scope, locale)
    const scrubCandidates: string[] = []

    const { result, emit } = await withTx(this.db, async (tx, now) => {
      const [existing] = await tx
        .select()
        .from(credentials)
        .where(eq(credentials.slug, slug))
        .for('update')

      if (existing) {
        assertExistingMutable(existing)
        const allowedRealmsOverride = this.resolveRealmsOverride(
          keyAllowedSet,
          assertRealmsWithinKey,
          input.allowedRealms,
        )
        const updated = await this.applyUpdateInTx(
          tx,
          now,
          existing,
          input,
          allowedRealmsOverride,
          locale,
        )
        const secretNames = new Set(
          updated.fieldMeta.filter((m) => m.secret !== false).map((m) => m.name),
        )
        if (input.value !== undefined) scrubCandidates.push(input.value)
        if (input.fields) {
          for (const [name, val] of Object.entries(input.fields)) {
            if (secretNames.has(name)) scrubCandidates.push(val)
          }
        }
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

      const resolvedRealms = this.resolveRealmsForCreate(
        scope,
        keyAllowedSet,
        assertRealmsWithinKey,
        input.allowedRealms,
      )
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
      for (const meta of prepared.fieldMeta) {
        if (meta.secret !== false) {
          const val = prepared.payload.fields[meta.name]
          if (val !== undefined) scrubCandidates.push(val)
        }
      }
      try {
        const created = await this.insertSealedInTx(
          tx,
          now,
          {
            slug,
            label: input.label,
            description: input.description ?? null,
            prepared,
            tags: normalizeSlugList(input.tags),
            allowedRealms: resolvedRealms,
          },
          locale,
        )
        const res = { created: true, credential: created }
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
    recordScrubSecrets(scrubCandidates)
    return result
  }

  // 供 MCP kioku_save_credential 使用：支持冲突防覆盖（409 返回可见非密摘要）与 expected_updated_at 乐观锁更新
  async saveForKey(
    scope: AccessScope,
    rawInput: SaveCredentialByKeyInput,
    locale: Locale = DEFAULT_LOCALE,
    onTx?: AuditTxCallback<{
      created: boolean
      credential: CredentialMeta
      secretValueChanged: boolean
    }>,
  ): Promise<{ created: boolean; credential: CredentialMeta; secretValueChanged: boolean }> {
    const { keyAllowedSet, assertRealmsWithinKey, assertExistingMutable } =
      this.validateKeyCredentialMutationScope(scope, locale)
    const input = normalizeSaveCredentialInput(rawInput, locale)

    // 更新模式：按 slug 锁行，严守场域边界与 updatedAt 毫秒乐观锁；不存在与不可见场域统一 404 防枚举
    if (input.expectedUpdatedAtMs !== null) {
      const targetSlug = input.explicitSlug!
      const { result, emit, scrubValues } = await withTx(this.db, async (tx, now) => {
        const [existing] = await tx
          .select()
          .from(credentials)
          .where(eq(credentials.slug, targetSlug))
          .for('update')
        if (!existing || (scope.kind === 'key' && !canAccessCredential(scope, existing))) {
          throw new MemoryError(
            404,
            t(locale, 'cred.notFoundOrForbidden', { identifier: targetSlug }),
          )
        }
        assertExistingMutable(existing)

        if (existing.updatedAt.getTime() !== input.expectedUpdatedAtMs) {
          throw new MemoryError(
            409,
            this.conflictMessageWithSummary(
              t(locale, 'cred.conflictVersion', { slug: existing.slug }),
              existing,
              locale,
            ),
            'credential_conflict',
            { existing: this.conflictSummary(existing) },
          )
        }

        const updatePayload = buildSaveUpdateForExisting(existing, input, locale)
        const hasFieldChanges = Object.keys(updatePayload.fields).length > 0
        const allowedRealmsOverride = this.resolveRealmsOverride(
          keyAllowedSet,
          assertRealmsWithinKey,
          input.realms,
        )
        const updated = await this.applyUpdateInTx(
          tx,
          now,
          existing,
          {
            label: input.label,
            ...(rawInput.description !== undefined ? { description: input.description } : {}),
            kind: updatePayload.kind,
            primaryField: updatePayload.primaryField,
            ...(hasFieldChanges
              ? { fields: updatePayload.fields, fieldMeta: updatePayload.fieldMeta }
              : {}),
            ...(rawInput.tags !== undefined ? { tags: input.tags } : {}),
          },
          allowedRealmsOverride,
          locale,
        )
        const res = {
          created: false,
          credential: updated,
          secretValueChanged: updatePayload.secretValueChanged,
        }
        const emitAudit = await onTx?.(tx, res)
        return { result: res, emit: emitAudit, scrubValues: updatePayload.secretValues }
      })
      emit?.()
      recordScrubSecrets(scrubValues)
      return result
    }

    // 新建模式：先校验场域，再在事务内加咨询锁校验 (normalizedHost, username) 与 slug 冲突
    const resolvedRealms = this.resolveRealmsForCreate(
      scope,
      keyAllowedSet,
      assertRealmsWithinKey,
      input.realms,
    )

    const prepared = prepareCredentialWrite(
      {
        kind: input.kind,
        primaryField: input.primaryField,
        fieldMeta: input.fieldMeta,
        fields: input.fields,
      },
      locale,
    )

    // 显式指定 slug：事务内先查冲突（不可见条目一律返回无详情 409，绝不泄露存在细节）
    if (input.explicitSlug) {
      const targetSlug = input.explicitSlug
      const { result, emit } = await withTx(this.db, async (tx, now) => {
        await this.assertNoVisibleHostUsernameConflictInTx(tx, scope, input, locale)
        const [existing] = await tx
          .select()
          .from(credentials)
          .where(eq(credentials.slug, targetSlug))
          .for('update')
        if (existing) {
          if (scope.kind === 'key' && !canAccessCredential(scope, existing)) {
            throw new MemoryError(409, t(locale, 'cred.slugExistsRetry', { slug: targetSlug }))
          }
          throw new MemoryError(
            409,
            this.conflictMessageWithSummary(
              t(locale, 'cred.conflictSlug', { slug: existing.slug }),
              existing,
              locale,
            ),
            'credential_conflict',
            { existing: this.conflictSummary(existing) },
          )
        }
        try {
          const created = await this.insertSealedInTx(
            tx,
            now,
            {
              slug: targetSlug,
              label: input.label,
              description: input.description,
              prepared,
              tags: input.tags,
              allowedRealms: resolvedRealms,
            },
            locale,
          )
          const res = { created: true, credential: created, secretValueChanged: true }
          const emitAudit = await onTx?.(tx, res)
          return { result: res, emit: emitAudit }
        } catch (err) {
          if (isUniqueViolation(err)) {
            throw new MemoryError(409, t(locale, 'cred.slugExistsRetry', { slug: targetSlug }))
          }
          throw err
        }
      })
      emit?.()
      recordScrubSecrets(input.secretValues)
      return result
    }

    // 自动派生 slug：撞名重试放在事务外，避免 PostgreSQL 事务进入 aborted 状态
    const baseSlug = deriveBaseCredentialSlug(input.label, input.normalizedHosts)
    const RETRY_SENTINEL = Symbol('retry_slug')
    for (let attempt = 0; attempt < 6; attempt++) {
      const candidateSlug = buildSlugAttempt(baseSlug, attempt)
      try {
        const { result, emit } = await withTx(this.db, async (tx, now) => {
          await this.assertNoVisibleHostUsernameConflictInTx(tx, scope, input, locale)
          try {
            const created = await this.insertSealedInTx(
              tx,
              now,
              {
                slug: candidateSlug,
                label: input.label,
                description: input.description,
                prepared,
                tags: input.tags,
                allowedRealms: resolvedRealms,
              },
              locale,
            )
            const res = { created: true, credential: created, secretValueChanged: true }
            const emitAudit = await onTx?.(tx, res)
            return { result: res, emit: emitAudit }
          } catch (err) {
            if (isUniqueViolation(err)) throw RETRY_SENTINEL
            throw err
          }
        })
        emit?.()
        recordScrubSecrets(input.secretValues)
        return result
      } catch (err) {
        if (err === RETRY_SENTINEL && attempt < 5) continue
        if (err === RETRY_SENTINEL) {
          throw new MemoryError(409, t(locale, 'cred.slugExistsRetry', { slug: candidateSlug }))
        }
        throw err
      }
    }
    throw new MemoryError(409, t(locale, 'cred.slugExistsRetry', { slug: baseSlug }))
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

  // 受控解密：field 仅返回单字段，scope='plain' 仅返回 secret=false 明文字段，缺省或 scope='all' 返回全量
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
        if (meta.secret === false && Object.hasOwn(payload.fields, meta.name)) {
          plainFields[meta.name] = payload.fields[meta.name]!
        }
      }
      onMeta?.({ slug: row.slug })
      return {
        fields: plainFields,
      }
    }

    onMeta?.({ slug: row.slug })
    return {
      value: payload.value,
      fields: payload.fields,
    }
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

  // 供 kioku run 与 MCP kioku_reveal_credential 共用的一次性原子取值
  async resolveForKey(
    scope: AccessScope,
    request: ResolveCredentialsRequest,
    locale: Locale = DEFAULT_LOCALE,
    hooks?: ResolveForKeyHooks,
  ): Promise<ResolveCredentialsResponse> {
    return resolveCredentialsForKey(this.db, this.masterKey, scope, request, locale, hooks)
  }
}
