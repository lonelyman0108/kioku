import { describe, expect, it } from 'vitest'

import {
  AUDIT_META_MAX_ARRAY_ITEMS,
  AUDIT_META_MAX_BYTES,
  CredentialDeniedLimiter,
  sanitizeAuditMeta,
} from '../sanitize'

describe('audit/sanitize', () => {
  it('strips undeclared secret keys and redacts secrets in allowed fields', () => {
    const out = sanitizeAuditMeta('credential.resolve', {
      fields: ['default'],
      purpose: 'deploy\r\n\u202ewith kioku_secret12345678 and token=baresecret9988',
      batchRefCount: 1,
      value: 'PLAIN_CREDENTIAL_VALUE',
      password: 'PLAIN_PASSWORD',
      apiKey: 'sk-1234567890123456', // gitleaks:allow
      passphrase: 'EXPORT_PASSPHRASE',
      token: 'RAW_TOKEN',
    })

    expect(out).not.toBeNull()
    expect(Object.keys(out!).sort()).toEqual(['batchRefCount', 'fields', 'purpose'])
    expect(out!.purpose).not.toContain('kioku_secret12345678')
    expect(out!.purpose).not.toContain('baresecret9988')
    expect(out!.purpose).not.toMatch(/[\r\n\u202e]/)
    expect(JSON.stringify(out)).not.toContain('PLAIN_CREDENTIAL_VALUE')
    expect(JSON.stringify(out)).not.toContain('PLAIN_PASSWORD')
    expect(JSON.stringify(out)).not.toContain('EXPORT_PASSPHRASE')
    expect(JSON.stringify(out)).not.toContain('RAW_TOKEN')
  })

  it('enforces array item limit, issuedKeys subfield allowlist, and 2KB UTF-8 byte budget', () => {
    const tooMany = Array.from({ length: 40 }, (_, i) => `item_${i}_${'x'.repeat(80)}`)
    const clipped = sanitizeAuditMeta('credential.create', {
      fieldCount: 40,
      fieldNames: tooMany,
      allowedRealms: ['work'],
    })

    expect(clipped).not.toBeNull()
    expect(clipped!.truncated).toBe(true)
    expect((clipped!.fieldNames as string[]).length).toBeLessThanOrEqual(AUDIT_META_MAX_ARRAY_ITEMS)
    expect(Buffer.byteLength(JSON.stringify(clipped), 'utf8')).toBeLessThanOrEqual(
      AUDIT_META_MAX_BYTES,
    )

    const claim = sanitizeAuditMeta('device.claim', {
      requestIp: '127.0.0.1',
      claimIp: '127.0.0.2',
      ipMismatch: true,
      issuedKeys: [
        {
          id: 'k-1',
          prefix: 'kioku_123456',
          name: 'Laptop',
          runtimeFamily: 'claudecode',
          plaintext: 'MUST_NEVER_BE_KEPT',
        },
      ],
      skippedPlatforms: [],
    })
    expect(JSON.stringify(claim)).not.toContain('MUST_NEVER_BE_KEPT')
    expect(claim!.issuedKeys).toEqual([
      { id: 'k-1', prefix: 'kioku_123456', name: 'Laptop', runtimeFamily: 'claudecode' },
    ])
  })

  it('clips entry title to 80 code points and returns null when empty', () => {
    expect(sanitizeAuditMeta('auth.session_revoke', { unknownOnly: 'x' })).toBeNull()
    const out = sanitizeAuditMeta('entry.delete_permanent', {
      entryUuid: '00000000-0000-0000-0000-000000000001',
      title: '记'.repeat(120),
      kind: 'entry',
      realms: ['work'],
      version: 2,
    })
    expect([...(out!.title as string)].length).toBe(80)
    expect(out!.truncated).toBe(true)
  })

  it('CredentialDeniedLimiter enforces fixed window, resets, and evicts safely', () => {
    const limiter = new CredentialDeniedLimiter(60_000, 3, 2)
    expect(limiter.allow('k1:resolve', 1_000)).toBe(true)
    expect(limiter.allow('k1:resolve', 2_000)).toBe(true)
    expect(limiter.allow('k1:resolve', 3_000)).toBe(true)
    expect(limiter.allow('k1:resolve', 4_000)).toBe(false)
    // 窗口过期后恢复
    expect(limiter.allow('k1:resolve', 62_000)).toBe(true)
    // 达到桶上限时安全淘汰最旧桶
    expect(limiter.allow('k2:resolve', 62_000)).toBe(true)
    expect(limiter.allow('k3:resolve', 62_000)).toBe(true)
  })
})
