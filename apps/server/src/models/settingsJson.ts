import { eq, sql } from 'drizzle-orm'

import type { Db, Tx } from '../db/client'
import { settings } from '../db/schema'

export interface MutateSettingJsonOptions<T> {
  defaultValue?: (() => unknown) | undefined
  parse: (raw: unknown) => T
  mutate: (current: T, rawValue: unknown) => { next: unknown; changed: boolean }
}

export async function mutateSettingJsonInTx<T>(
  tx: Tx,
  key: string,
  options: MutateSettingJsonOptions<T>,
): Promise<boolean> {
  let [row] = await tx
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key))
    .for('update')
  if (!row) {
    if (!options.defaultValue) return false
    await tx
      .insert(settings)
      .values({ key, value: options.defaultValue(), updatedAt: sql`now()` })
      .onConflictDoNothing()
    ;[row] = await tx
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, key))
      .for('update')
  }
  const current = options.parse(row?.value)
  const { next, changed } = options.mutate(current, row?.value)
  if (!changed) return false
  await tx
    .update(settings)
    .set({ value: next, updatedAt: sql`now()` })
    .where(eq(settings.key, key))
  return true
}

export async function mutateSettingJson<T>(
  db: Db | Tx,
  key: string,
  options: MutateSettingJsonOptions<T>,
): Promise<boolean> {
  return db.transaction((tx) => mutateSettingJsonInTx(tx, key, options))
}
