import type { zhCNApiMessages } from '../zh-CN/api'

export const enApiMessages = {
  'http.badRequest': 'Invalid request format',
  'http.payloadTooLarge': 'Request body too large',
  'http.unsupportedMediaType': 'Unsupported Content-Type',
  'http.invalidRequest': 'Invalid request',
  'http.internalError': 'Internal server error',
  'http.notFound': 'Endpoint not found',
  'http.dbNotConfigured': 'Database is not configured',
  'http.dbUnavailable': 'Database is temporarily unavailable',

  'auth.unauthorized': 'Unauthorized',
  'auth.invalidCredentials': 'Invalid username or password',
  'auth.tooManyLoginAttempts': 'Too many failed login attempts. Please try again later',
  'auth.accountNotFound': 'Account not found',
  'auth.tooManyPasswordAttempts': 'Too many failed password attempts. Please try again later',
  'auth.invalidCurrentPassword': 'Current password is incorrect',
  'auth.sessionNotFound': 'Session not found',
  'auth.csrfBlocked': 'Cross-site request blocked',
  'auth.invalidApiKey': 'Invalid access key',
  'auth.retryAfterSeconds': 'Please try again in {seconds} seconds',

  'setup.alreadyCompleted': 'Setup is already complete',
  'setup.codeLimited': 'Too many invalid setup code attempts. Please try again later',
  'setup.codeInvalid': 'Invalid setup code',
  'setup.dbAlreadyConfigured': 'Database is already configured',
  'setup.dbCheckFailed': 'Database check failed',

  'settings.providerIdRequired': 'Provider ID is required when reusing a saved key',
  'settings.embeddingNotConfigured': 'Embedding model is not configured or enabled',
} as const satisfies Record<keyof typeof zhCNApiMessages, string>
