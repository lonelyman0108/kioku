import { describe, expect, it } from 'vitest'

import type { StoredModelCatalog } from '../../models/store'
import { summarizeCatalogChanges } from '../../routes/settings'
import {
  AUDIT_META_MAX_ARRAY_ITEMS,
  AUDIT_META_MAX_BYTES,
  CredentialDeniedLimiter,
  sanitizeAuditMeta,
  sanitizeAuditTargetId,
} from '../sanitize'

describe('audit/sanitize', () => {
  it('strips undeclared secret keys and redacts secrets in allowed fields', () => {
    const out = sanitizeAuditMeta('credential.resolve', {
      fields: ['default'],
      purpose:
        'deploy\r\n\u202ewith kioku_AbCdEf123456_SecretToken0123456789 and token=baresecret9988',
      batchRefCount: 1,
      value: 'PLAIN_CREDENTIAL_VALUE',
      password: 'PLAIN_PASSWORD',
      apiKey: 'sk-1234567890123456', // gitleaks:allow
      passphrase: 'EXPORT_PASSPHRASE',
      token: 'RAW_TOKEN',
    })

    expect(out).not.toBeNull()
    expect(Object.keys(out!).sort()).toEqual(['batchRefCount', 'fields', 'purpose'])
    expect(out!.purpose).not.toContain('kioku_AbCdEf123456_SecretToken0123456789')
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

  it('clips entry title to 80 code points and fails closed on empty or unknown action', () => {
    expect(sanitizeAuditMeta('auth.session_revoke', { unknownOnly: 'x' })).toBeNull()
    expect(sanitizeAuditMeta('unknown.action' as never, { foo: 'bar' })).toBeNull()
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

  it('CredentialDeniedLimiter enforces fixed window, refreshes insertion order on reset, and evicts safely', () => {
    const limiter = new CredentialDeniedLimiter(60_000, 2, 2)
    expect(limiter.allow('k1:resolve', 1_000)).toBe(true)
    expect(limiter.allow('k2:resolve', 2_000)).toBe(true)
    // k1 过期后在 61_500ms 重置（早于 k2 在 62_000ms 过期），随后插入 k3 应淘汰更早插入的 k2 而非刚重置的 k1
    expect(limiter.allow('k1:resolve', 61_500)).toBe(true)
    expect(limiter.allow('k3:resolve', 61_600)).toBe(true)
    expect(limiter.allow('k1:resolve', 61_700)).toBe(true)
    expect(limiter.allow('k1:resolve', 61_800)).toBe(false)
  })

  it('preserves validated structured targetId and requestedIdentifier while redacting malformed secrets', () => {
    // 合法凭据标识（含 sk- 与 kioku_ 开头）保留原值，仍做控制字符剥离与长度截断
    expect(sanitizeAuditTargetId('credential', 'kioku_postgres')).toBe('kioku_postgres')
    expect(sanitizeAuditTargetId('credential', 'sk-openai-production')).toBe('sk-openai-production')
    expect(sanitizeAuditTargetId('credential', 'sk-openai-2026-prod')).toBe('sk-openai-2026-prod')
    expect(sanitizeAuditTargetId('credential', ' sk-openai-production\r\n\u202e')).toBe(
      'sk-openai-production',
    )
    expect(sanitizeAuditTargetId('credential', 'sk-openai-production', 10)).toBe('sk-openai…')

    // 密钥前缀、词条短 ID 与 UUID 均按契约格式保留
    expect(sanitizeAuditTargetId('api_key', 'AbCdEf123456')).toBe('AbCdEf123456') // gitleaks:allow
    expect(sanitizeAuditTargetId('entry', 'm-234567')).toBe('m-234567')
    expect(sanitizeAuditTargetId('session', '00000000-0000-4000-8000-000000000001')).toBe(
      '00000000-0000-4000-8000-000000000001',
    )

    // 即使全部为小写（含经 CredentialSlug.toLowerCase 归一化后）的明确真实密钥形态也必须脱敏
    const fakeGhp = ['ghp', '0123456789abcdef0123456789abcdef0123'].join('_')
    const fakeGho = ['gho', '0123456789abcdef0123456789abcdef0123'].join('_')
    const fakeGithubPat = ['github', 'pat', '0123456789abcdef0123456789'].join('_')
    const fakeSlackBot = ['xoxb', '123456789012', '123456789012', 'abcdefghijklmnopqrstuvwx'].join(
      '-',
    )
    const lowercaseRealKeys = [
      ['kioku', '123456789012', '0123456789abcdef0123456789abcdef01234567'].join('_'),
      fakeGhp,
      fakeGho,
      fakeGithubPat,
      fakeSlackBot,
      ['sk', 'proj', 'uppersecret123456'].join('-'),
      ['sk', 'ant', 'api03', 'abcdef123456'].join('-'), // gitleaks:allow
      ['sk', 'or', ['v', '1'].join(''), '0123456789abcdef'].join('-'),
      ['sk', 'live', '0123456789abcdef0123456789abcdef'].join('-'),
      ['sk', 'test', '0123456789abcdef0123456789abcdef'].join('-'),
      ['sk', '0123456789abcdef0123456789abcdef'].join('-'),
      ['sk', 'canarymodel997000000000000'].join('-'),
    ]
    for (const secret of lowercaseRealKeys) {
      expect(sanitizeAuditTargetId('credential', secret), `targetId ${secret}`).toBe(
        '[REDACTED_KEY]',
      )
      const meta = sanitizeAuditMeta('credential.resolve', {
        requestedIdentifier: `${secret}#token`,
        requestedSlugs: [secret],
      })
      expect(meta, `meta ${secret}`).toEqual({
        requestedIdentifier: '[REDACTED_KEY]#token',
        requestedSlugs: ['[REDACTED_KEY]'],
      })
    }

    // 非合法 slug/前缀/短 ID 的畸形输入与字段位密钥均必须走密钥脱敏防泄露
    expect(sanitizeAuditTargetId('credential', 'sk-proj-UPPERSECRET123456')).toBe('[REDACTED_KEY]') // gitleaks:allow
    expect(sanitizeAuditTargetId('credential', 'kioku_AbCdEf123456_SecretToken0123456789')).toBe(
      '[REDACTED_KEY]',
    )
    expect(sanitizeAuditTargetId('credential', 'sk-openai-2026-prod extra')).toBe(
      '[REDACTED_KEY] extra',
    )
    expect(sanitizeAuditTargetId('api_key', 'kioku_AbCdEf123456_SecretToken0123456789')).toBe(
      '[REDACTED_KEY]',
    )
    expect(sanitizeAuditTargetId('entry', 'sk-openai-2026-prod')).toBe('[REDACTED_KEY]')
    expect(sanitizeAuditTargetId(null, 'sk-openai-2026-prod')).toBe('[REDACTED_KEY]')

    // meta.requestedIdentifier 与 requestedSlugs 保留合法 slug / slug#field，拒绝畸形输入与字段位密钥
    const validMeta = sanitizeAuditMeta('credential.resolve', {
      requestedIdentifier: 'kioku_postgres#password',
      requestedSlugs: ['kioku_postgres', 'sk-openai-production'],
    })
    expect(validMeta).toEqual({
      requestedIdentifier: 'kioku_postgres#password',
      requestedSlugs: ['kioku_postgres', 'sk-openai-production'],
    })

    const skIdentifierMeta = sanitizeAuditMeta('credential.resolve', {
      requestedIdentifier: 'sk-openai-production#api_key',
    })
    expect(skIdentifierMeta).toEqual({
      requestedIdentifier: 'sk-openai-production#api_key',
    })

    const fieldSecretMeta = sanitizeAuditMeta('credential.resolve', {
      requestedIdentifier: `kioku_postgres#${fakeGhp}`,
    })
    expect(fieldSecretMeta).toEqual({
      requestedIdentifier: 'kioku_postgres#[REDACTED_KEY]',
    })

    const malformedMeta = sanitizeAuditMeta('credential.resolve', {
      requestedIdentifier: 'sk-proj-UPPERSECRET123456#token',
      requestedSlugs: ['sk-openai-production', 'kioku_AbCdEf123456_SecretToken0123456789'],
    })
    expect(malformedMeta).toEqual({
      requestedIdentifier: '[REDACTED_KEY]#token',
      requestedSlugs: ['sk-openai-production', '[REDACTED_KEY]'],
    })
  })

  it('summarizeCatalogChanges does not count clearing apiKey as rotation', () => {
    const emptyBindings: StoredModelCatalog['bindings'] = {
      embedding: { modelRef: null },
      organize: { modelRef: null, reasoningEffort: 'default' },
      fast: { mode: 'inherit', modelRef: null, reasoningEffort: 'default' },
    }
    const sealedA = { ciphertext: 'ctA', wrappedKey: 'wkA' }
    const sealedB = { ciphertext: 'ctB', wrappedKey: 'wkB' }
    const baseProvider = {
      id: 'p1',
      name: 'Main',
      baseUrl: 'https://api.example.com/v1',
      enabled: true,
      models: [],
    }

    // 新增带密钥供应方计 1
    expect(
      summarizeCatalogChanges(
        { providers: [], bindings: emptyBindings },
        { providers: [{ ...baseProvider, apiKey: sealedA }], bindings: emptyBindings },
      ),
    ).toMatchObject({ addedProviderHosts: ['api.example.com'], apiKeyRotatedCount: 1 })

    // 轮换已有供应方密钥计 1
    expect(
      summarizeCatalogChanges(
        { providers: [{ ...baseProvider, apiKey: sealedA }], bindings: emptyBindings },
        { providers: [{ ...baseProvider, apiKey: sealedB }], bindings: emptyBindings },
      ),
    ).toMatchObject({ updatedProviderHosts: ['api.example.com'], apiKeyRotatedCount: 1 })

    // 清空已有供应方密钥不计入轮换，但仍记录该供应方已更新
    expect(
      summarizeCatalogChanges(
        { providers: [{ ...baseProvider, apiKey: sealedA }], bindings: emptyBindings },
        { providers: [{ ...baseProvider, apiKey: null }], bindings: emptyBindings },
      ),
    ).toMatchObject({ updatedProviderHosts: ['api.example.com'], apiKeyRotatedCount: 0 })

    // 旧记录无 apiKey（undefined）与新记录 null 视为无变化
    expect(
      summarizeCatalogChanges(
        { providers: [{ ...baseProvider }], bindings: emptyBindings },
        { providers: [{ ...baseProvider, apiKey: null }], bindings: emptyBindings },
      ),
    ).toBeNull()
  })
})
