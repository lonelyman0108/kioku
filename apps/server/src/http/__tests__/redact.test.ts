import { describe, expect, it } from 'vitest'

import {
  clipCodePoints,
  extractBaseUrlHost,
  redactSecrets,
  sanitizeAuditPurpose,
  sanitizeErrorMessage,
  sanitizeLogValue,
} from '../redact'

describe('http/redact', () => {
  it('extractBaseUrlHost strips credentials, path, and query', () => {
    expect(extractBaseUrlHost('https://user:pass@api.example.com:8443/v1/chat?key=secret')).toBe(
      'api.example.com:8443',
    )
    expect(extractBaseUrlHost('not-a-url://secret:p@ssword@host.example.com/path?a=1')).toBe(
      'host.example.com',
    )
    expect(extractBaseUrlHost('   ')).toBe('')
  })

  it('redactSecrets scrubs keys, tokens, PEM, URL credentials, and sensitive fields', () => {
    const raw = [
      '-----BEGIN PRIVATE KEY-----\nabcdef123456\n-----END PRIVATE KEY-----',
      'https://alice:topsecret123@db.example.com/kioku',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk', // gitleaks:allow
      'sk-proj-1234567890abcdef',
      'kioku_deadbeef12345678',
      'ghp_1234567890abcdef123456',
      'passphrase=super_secret_passphrase',
      'setup_code=ABCD-EFGH-JKLM-NPQR',
      'device_code=dev_secret_token_999',
      'user_code=WXYZ-1234',
      'kioku_session=sess_cookie_secret_value',
      'kioku_device=dev_cookie_secret_value',
      'token=bare_token_secret_8899',
      'pwd=bare_pwd_secret_7766',
    ].join(' | ')

    const out = redactSecrets(raw)
    expect(out).not.toContain('abcdef123456')
    expect(out).not.toContain('topsecret123')
    expect(out).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    expect(out).not.toContain('sk-proj-1234567890abcdef')
    expect(out).not.toContain('kioku_deadbeef12345678')
    expect(out).not.toContain('ghp_1234567890abcdef123456')
    expect(out).not.toContain('super_secret_passphrase')
    expect(out).not.toContain('ABCD-EFGH-JKLM-NPQR')
    expect(out).not.toContain('dev_secret_token_999')
    expect(out).not.toContain('WXYZ-1234')
    expect(out).not.toContain('sess_cookie_secret_value')
    expect(out).not.toContain('dev_cookie_secret_value')
    expect(out).not.toContain('bare_token_secret_8899')
    expect(out).not.toContain('bare_pwd_secret_7766')
  })

  it('sanitizeAuditPurpose strips control/BiDi chars, redacts secrets, and preserves surrogate pairs', () => {
    expect(sanitizeAuditPurpose('   \r\n\t  ')).toBeNull()
    expect(sanitizeAuditPurpose(undefined)).toBeNull()

    const dirty = 'deploy\r\n\u202ecmd\twith kioku_abc123456789 and password=mySecret99'
    const cleaned = sanitizeAuditPurpose(dirty)
    expect(cleaned).not.toBeNull()
    expect(cleaned).not.toMatch(/[\r\n\t\u202e]/)
    expect(cleaned).not.toContain('kioku_abc123456789')
    expect(cleaned).not.toContain('mySecret99')
    expect(cleaned).toContain('[REDACTED_KEY]')

    const emojis = '🚀'.repeat(250)
    const clipped = sanitizeAuditPurpose(emojis, 200)
    expect([...clipped!].length).toBe(200)
    expect(clipped!.endsWith('…')).toBe(true)
    expect(clipCodePoints('😀😁😂', 2)).toBe('😀…')
  })

  it('sanitizeErrorMessage and sanitizeLogValue redact forbidden keys and limit depth', () => {
    expect(sanitizeErrorMessage('failed\npassword=verysecretvalue')).toBe(
      'failed password=[REDACTED]',
    )
    const nested = sanitizeLogValue({
      safe: 'hello\nworld',
      password: 'plain-password',
      apiKey: 'sk-1234567890123456', // gitleaks:allow
      api_key: 'snake-api-key',
      'x-api-key': 'header-api-key',
      setup_code: 'SETUP-1234',
      password_hash: 'hash-value',
      kioku_session: 'session-val',
      prompt: 'raw user prompt',
      nested: { a: { b: { c: { d: { e: 'too-deep' } } } } },
    }) as Record<string, unknown>

    expect(nested.safe).toBe('hello world')
    expect(nested.password).toBe('[REDACTED]')
    expect(nested.apiKey).toBe('[REDACTED]')
    expect(nested.api_key).toBe('[REDACTED]')
    expect(nested['x-api-key']).toBe('[REDACTED]')
    expect(nested.setup_code).toBe('[REDACTED]')
    expect(nested.password_hash).toBe('[REDACTED]')
    expect(nested.kioku_session).toBe('[REDACTED]')
    expect(nested.prompt).toBe('[REDACTED]')
    expect(JSON.stringify(nested)).not.toContain('too-deep')
  })
})
