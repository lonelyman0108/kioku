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
      'sk-proj-1234567890abcdef', // gitleaks:allow
      'kioku_AbCdEf123456_SecretToken0123456789abcdef',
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
    expect(out).not.toContain('kioku_AbCdEf123456_SecretToken0123456789abcdef')
    expect(out).not.toContain('ghp_1234567890abcdef123456')
    expect(out).not.toContain('super_secret_passphrase')
    expect(out).not.toContain('ABCD-EFGH-JKLM-NPQR')
    expect(out).not.toContain('dev_secret_token_999')
    expect(out).not.toContain('WXYZ-1234')
    expect(out).not.toContain('sess_cookie_secret_value')
    expect(out).not.toContain('dev_cookie_secret_value')
    expect(out).not.toContain('bare_token_secret_8899')
    expect(out).not.toContain('bare_pwd_secret_7766')

    // 合法的 kioku_ 与非密钥形态 sk- 凭据名不应被误判为 API Key；各类真实 sk- 密钥仍必须脱敏
    expect(
      redactSecrets('credential kioku_postgres, kioku_api_token, sk-openai-production ok'),
    ).toBe('credential kioku_postgres, kioku_api_token, sk-openai-production ok')
    const realSkSamples = [
      'sk-proj-abcdefghijkl',
      'sk-ant-api03-abcdefghijkl',
      'sk-or-v1-0123456789abcdef', // lint-comments: allow
      'sk-live-0123456789abcdef',
      'sk-test-0123456789abcdef',
      'sk-0123456789abcdef0123456789abcdef', // gitleaks:allow
      'sk-abcdefabcdefabcdefabcdef', // gitleaks:allow
      'sk-AbCdEfGhIjKl',
    ]
    for (const sample of realSkSamples) {
      expect(redactSecrets(sample), `expected redaction for ${sample}`).toBe('[REDACTED_KEY]')
    }
  })

  it('sanitizeAuditPurpose strips control/BiDi chars, redacts secrets, and preserves surrogate pairs', () => {
    expect(sanitizeAuditPurpose('   \r\n\t  ')).toBeNull()
    expect(sanitizeAuditPurpose(undefined)).toBeNull()

    const dirty =
      'deploy\r\n\u202ecmd\twith kioku_AbCdEf123456_SecretToken0123456789 and password=mySecret99'
    const cleaned = sanitizeAuditPurpose(dirty)
    expect(cleaned).not.toBeNull()
    expect(cleaned).not.toMatch(/[\r\n\t\u202e]/)
    expect(cleaned).not.toContain('kioku_AbCdEf123456_SecretToken0123456789')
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
      accessToken: 'raw-access-token',
      refreshToken: 'raw-refresh-token',
      sessionToken: 'raw-session-token',
      setCookie: 'kioku_session=raw-cookie',
      dbPassword: 'raw-db-password',
      db_password: 'raw-db-password-snake',
      patch: { oldText: 'secret' },
      patches: [{ kind: 'append', text: 'secret' }],
      inputTokens: 120,
      totalTokens: 360,
      secretValueChanged: true,
      apiKeyRotatedCount: 1,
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
    expect(nested.accessToken).toBe('[REDACTED]')
    expect(nested.refreshToken).toBe('[REDACTED]')
    expect(nested.sessionToken).toBe('[REDACTED]')
    expect(nested.setCookie).toBe('[REDACTED]')
    expect(nested.dbPassword).toBe('[REDACTED]')
    expect(nested.db_password).toBe('[REDACTED]')
    expect(nested.patch).toBe('[REDACTED]')
    expect(nested.patches).toBe('[REDACTED]')
    expect(nested.inputTokens).toBe(120)
    expect(nested.totalTokens).toBe(360)
    expect(nested.secretValueChanged).toBe(true)
    expect(nested.apiKeyRotatedCount).toBe(1)
    expect(JSON.stringify(nested)).not.toContain('too-deep')
  })

  it('sanitizeLogValue serializes Error and Date safely without stack or SQL params', () => {
    const err = Object.assign(
      new TypeError(
        'connect postgres://alice:topsecret123@db.example.com/kioku\nfailed with kioku_AbCdEf123456_SecretToken0123456789',
      ),
      {
        code: 'ECONNREFUSED',
        params: ['SQL_PARAM_SECRET_SHOULD_NOT_APPEAR'],
        query: 'SELECT * FROM credentials',
      },
    )
    const plainErr = new Error('plain failure')
    const numericCodeErr = Object.assign(new Error('numeric code'), { code: 42 })
    const ts = new Date('2026-12-04T06:00:00.000Z')
    const invalidDate = new Date('not-a-date')

    const sanitized = sanitizeLogValue({
      err,
      plainErr,
      numericCodeErr,
      ts,
      invalidDate,
    }) as Record<string, unknown>

    expect(sanitized.err).toEqual({
      name: 'TypeError',
      message:
        'connect postgres://[REDACTED]:[REDACTED]@db.example.com/kioku failed with [REDACTED_KEY]',
      code: 'ECONNREFUSED',
    })
    expect(sanitized.plainErr).toEqual({ name: 'Error', message: 'plain failure' })
    expect(sanitized.numericCodeErr).toEqual({ name: 'Error', message: 'numeric code' })
    expect(sanitized.ts).toBe('2026-12-04T06:00:00.000Z')
    expect(sanitized.invalidDate).toBe('Invalid Date')
    const serialized = JSON.stringify(sanitized)
    expect(serialized).not.toContain('stack')
    expect(serialized).not.toContain('SQL_PARAM_SECRET_SHOULD_NOT_APPEAR')
    expect(serialized).not.toContain('topsecret123')
  })
})
