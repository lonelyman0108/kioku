import { DEFAULT_LOCALE, LocaleSchema, normalizeLocale, type Locale } from '@kioku/contracts'
import { eq, sql } from 'drizzle-orm'

import type { Db, Tx } from '../db/client'
import { settings } from '../db/schema'

export const LOCALE_SETTING_KEY = 'locale'

export function getEnvDefaultLocale(env: NodeJS.ProcessEnv = process.env): Locale {
  return (
    normalizeLocale(env.KIOKU_LOCALE) ??
    normalizeLocale(env.KIOKU_LANG) ??
    (env.VITEST ? DEFAULT_LOCALE : 'en')
  )
}

function extractStoredLocale(value: unknown): Locale | null {
  if (typeof value === 'string') return normalizeLocale(value)
  if (value && typeof value === 'object' && 'locale' in value) {
    const candidate = (value as { locale?: unknown }).locale
    if (typeof candidate === 'string') return normalizeLocale(candidate)
  }
  return null
}

export async function loadInstanceLocale(db: Db | Tx): Promise<Locale> {
  if (typeof (db as { select?: unknown } | null | undefined)?.select !== 'function') {
    return getEnvDefaultLocale()
  }
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, LOCALE_SETTING_KEY))
    .limit(1)
  return extractStoredLocale(row?.value) ?? getEnvDefaultLocale()
}

export async function saveInstanceLocale(db: Db | Tx, locale: Locale): Promise<Locale> {
  const valid = LocaleSchema.parse(locale)
  await db
    .insert(settings)
    .values({ key: LOCALE_SETTING_KEY, value: valid, updatedAt: sql`now()` })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: valid, updatedAt: sql`now()` },
    })
  return valid
}
