import type { Locale } from '@kioku/contracts'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

import { t, type ServerMessageKey } from '../i18n'

export class MemoryError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    message: string,
    readonly code?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
  }
}

export function localizedMemoryError(
  status: ContentfulStatusCode,
  locale: Locale,
  key: ServerMessageKey,
  params?: Record<string, string | number>,
  code?: string,
  details?: Record<string, unknown>,
): MemoryError {
  return new MemoryError(status, t(locale, key, params), code, details)
}
