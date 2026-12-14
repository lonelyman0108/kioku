import { describe, expect, it } from 'vitest'

import {
  CREDENTIAL_KINDS,
  CREDENTIAL_TEMPLATES,
  CreateCredentialRequest,
  defaultPrimaryFieldForKind,
  matchCredentialQueryTier,
  RevealCredentialRequest,
  RevealCredentialResponse,
} from '../credentials'

describe('credential contracts and templates', () => {
  it('exposes all five templates with expected default primary fields', () => {
    expect(CREDENTIAL_KINDS).toEqual(['secret', 'login', 'api', 'database', 'ssh'])
    expect(defaultPrimaryFieldForKind('secret')).toBe('value')
    expect(defaultPrimaryFieldForKind('login')).toBe('password')
    expect(defaultPrimaryFieldForKind('api')).toBe('token')
    expect(defaultPrimaryFieldForKind('database')).toBe('url')
    expect(defaultPrimaryFieldForKind('ssh')).toBe('private_key')

    for (const kind of CREDENTIAL_KINDS) {
      const tpl = CREDENTIAL_TEMPLATES[kind]
      expect(tpl.fields.some((f) => f.name === tpl.defaultPrimaryField)).toBe(true)
      expect(tpl.fields.every((f) => f.label === undefined)).toBe(true)
    }

    expect(
      CREDENTIAL_TEMPLATES.database.fields.map((f) => `${f.name}:${f.secret ? 'secret' : 'plain'}`),
    ).toEqual([
      'url:secret',
      'host:plain',
      'port:plain',
      'database:plain',
      'username:plain',
      'password:secret',
    ])
  })

  it('validates both multi-field and legacy single-value CreateCredentialRequest payloads', () => {
    const legacy = CreateCredentialRequest.safeParse({
      slug: 'cf-token',
      label: 'Cloudflare',
      value: 'cf_secret_123',
    })
    expect(legacy.success).toBe(true)

    const multiField = CreateCredentialRequest.safeParse({
      slug: 'prod-pg',
      label: 'Production DB',
      kind: 'database',
      primaryField: 'url',
      fieldMeta: [
        { name: 'host', label: '主机', secret: false },
        { name: 'url', label: '连接串', secret: true },
      ],
      fields: {
        host: 'db.internal',
        url: 'postgres://app:pwd@db.internal:5432/prod',
      },
      allowedRealms: ['work'],
    })
    expect(multiField.success).toBe(true)

    const empty = CreateCredentialRequest.safeParse({
      slug: 'empty-cred',
      label: 'Empty',
    })
    expect(empty.success).toBe(false)

    const dupMeta = CreateCredentialRequest.safeParse({
      slug: 'dup-meta',
      label: 'Dup Meta',
      fields: { token: 'abc' },
      fieldMeta: [
        { name: 'token', secret: true },
        { name: 'token', secret: false },
      ],
    })
    expect(dupMeta.success).toBe(false)
  })

  it('validates controlled reveal request and response shapes', () => {
    expect(RevealCredentialRequest.safeParse({}).success).toBe(true)
    expect(RevealCredentialRequest.safeParse({ scope: 'all' }).success).toBe(true)
    expect(RevealCredentialRequest.safeParse({ scope: 'plain' }).success).toBe(true)
    expect(RevealCredentialRequest.safeParse({ scope: 'secret' }).success).toBe(false)
    expect(RevealCredentialRequest.safeParse({ field: 'password' }).success).toBe(true)
    expect(RevealCredentialRequest.safeParse({ scope: 'all', field: 'host' }).success).toBe(false)
    expect(RevealCredentialRequest.safeParse({ scope: 'plain', field: 'host' }).success).toBe(false)
    // 严格拒绝未知键名，防止拼写错误静默降级为全量解密
    expect(RevealCredentialRequest.safeParse({ scpoe: 'all' }).success).toBe(false)

    expect(
      RevealCredentialResponse.safeParse({ value: 'sec', fields: { value: 'sec' } }).success,
    ).toBe(true)
    expect(RevealCredentialResponse.safeParse({ fields: { host: 'db.internal' } }).success).toBe(
      true,
    )
    expect(RevealCredentialResponse.safeParse({ field: 'password', value: 'sec' }).success).toBe(
      true,
    )
    expect(RevealCredentialResponse.safeParse({}).success).toBe(false)
  })

  it('ranks credential keyword matches across 4 tiers with optional extra search text', () => {
    const sample = {
      slug: 'github-ci',
      label: 'GitHub Release Token',
      uris: ['https://github.com/example-org'],
      username: 'release-bot',
      description: 'Automated publish workflow token',
      tags: ['ci', 'git'],
    }

    expect(matchCredentialQueryTier('   ', sample)).toBeNull()
    expect(matchCredentialQueryTier('github-ci', sample)).toBe(1)
    expect(matchCredentialQueryTier('GITHUB-CI', sample)).toBe(1)
    expect(matchCredentialQueryTier('github', sample)).toBe(2)
    expect(matchCredentialQueryTier('g', sample)).toBe(3)
    expect(matchCredentialQueryTier('release-bot', sample)).toBe(3)
    expect(matchCredentialQueryTier('example-org', sample)).toBe(3)
    expect(matchCredentialQueryTier('workflow', sample)).toBe(4)
    expect(matchCredentialQueryTier('ci', sample)).toBe(4)
    expect(matchCredentialQueryTier('github workflow', sample)).toBe(2)
    expect(matchCredentialQueryTier('github missing', sample)).toBeNull()

    expect(matchCredentialQueryTier('prod', sample)).toBeNull()
    expect(
      matchCredentialQueryTier('prod', sample, { extraSearchText: ['prod', 'api_secret'] }),
    ).toBe(4)
    expect(
      matchCredentialQueryTier('github api_secret', sample, {
        extraSearchText: ['prod', 'api_secret'],
      }),
    ).toBe(2)
  })
})
