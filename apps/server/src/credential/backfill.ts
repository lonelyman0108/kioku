import { and, eq, isNull } from 'drizzle-orm'

import type { MasterKey } from '../crypto/keyring'
import { loggableError, type Db } from '../db/client'
import { credentials } from '../db/schema'
import type { ServerLogger } from '../http/logger'
import { deriveCredentialIndex, openCredentialPayload } from './payload'

export interface CredentialIndexBackfillResult {
  updated: number
  skipped: number
}

// 启动期独立非致命索引回填：仅扫描 uris IS NULL 的历史行，逐行解密并补算 uris/username，
// 单行坏载荷或写库异常仅记 warn 跳过，绝不阻断服务启动，也不触发只读诊断态 failed
export async function backfillCredentialIndex(
  db: Db,
  masterKey: MasterKey | null,
  options: { logger?: ServerLogger } = {},
): Promise<CredentialIndexBackfillResult> {
  if (!masterKey) return { updated: 0, skipped: 0 }

  const rows = await db
    .select({
      id: credentials.id,
      slug: credentials.slug,
      primaryField: credentials.primaryField,
      fieldMeta: credentials.fieldMeta,
      ciphertext: credentials.ciphertext,
      wrappedKey: credentials.wrappedKey,
      keyId: credentials.keyId,
    })
    .from(credentials)
    .where(isNull(credentials.uris))

  let updated = 0
  let skipped = 0

  for (const row of rows) {
    try {
      const payload = openCredentialPayload(masterKey, row)
      const derived = deriveCredentialIndex(row.fieldMeta, payload.fields)
      const touched = await db
        .update(credentials)
        .set({
          uris: derived.uris,
          username: derived.username,
        })
        .where(and(eq(credentials.id, row.id), isNull(credentials.uris)))
        .returning({ id: credentials.id })
      if (touched.length > 0) updated++
    } catch (err) {
      skipped++
      options.logger?.warn('credential_index_backfill_row_failed', {
        slug: row.slug,
        error: loggableError(err),
      })
    }
  }

  return { updated, skipped }
}
