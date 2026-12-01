import { describe, expect, it } from 'vitest'

import {
  CREDENTIAL_KINDS,
  CREDENTIAL_PRESETS,
  CREDENTIAL_TEMPLATES,
  CreateCredentialRequest,
  defaultFieldMetaForKind,
  defaultPrimaryFieldForKind,
  formatCredentialFieldPlaceholder,
  getCredentialTemplate,
  inferImplicitPrimaryField,
  isCompositeCredential,
  isSingleFieldCredential,
  RevealCredentialRequest,
  RevealCredentialResponse,
  UpdateCredentialRequest,
} from '../credentials'

describe('credential contracts and templates', () => {
  it('exposes all five templates with expected default primary fields and returns fresh copies', () => {
    expect(CREDENTIAL_KINDS).toEqual(['secret', 'login', 'api', 'database', 'ssh'])
    expect(defaultPrimaryFieldForKind('secret')).toBe('value')
    expect(defaultPrimaryFieldForKind('login')).toBe('password')
    expect(defaultPrimaryFieldForKind('api')).toBe('token')
    expect(defaultPrimaryFieldForKind('database')).toBe('url')
    expect(defaultPrimaryFieldForKind('ssh')).toBe('private_key')

    for (const kind of CREDENTIAL_KINDS) {
      const tpl = getCredentialTemplate(kind)
      expect(tpl).toBe(CREDENTIAL_TEMPLATES[kind])
      expect(tpl.fields.some((f) => f.name === tpl.defaultPrimaryField)).toBe(true)
    }

    const dbFields = defaultFieldMetaForKind('database')
    expect(dbFields.map((f) => `${f.name}:${f.secret ? 'secret' : 'plain'}`)).toEqual([
      'url:secret',
      'host:plain',
      'port:plain',
      'database:plain',
      'username:plain',
      'password:secret',
    ])
    dbFields[0]!.secret = false
    expect(CREDENTIAL_TEMPLATES.database.fields[0]!.secret).toBe(true)
  })

  it('validates both composite and legacy CreateCredentialRequest payloads', () => {
    const legacy = CreateCredentialRequest.safeParse({
      slug: 'cf-token',
      label: 'Cloudflare',
      value: 'cf_secret_123',
    })
    expect(legacy.success).toBe(true)

    const composite = CreateCredentialRequest.safeParse({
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
    expect(composite.success).toBe(true)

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
    expect(RevealCredentialRequest.safeParse({ scope: 'plain' }).success).toBe(true)
    expect(RevealCredentialRequest.safeParse({ scope: 'all' }).success).toBe(true)
    expect(RevealCredentialRequest.safeParse({ field: 'password' }).success).toBe(true)
    expect(RevealCredentialRequest.safeParse({ scope: 'plain', field: 'host' }).success).toBe(false)
    // 严格拒绝未知键名，防止拼写错误静默降级为全量解密
    expect(RevealCredentialRequest.safeParse({ scpoe: 'plain' }).success).toBe(false)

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

  it('provides unified KV object-model helpers and accepts kind/primaryField-free requests', () => {
    expect(CREDENTIAL_PRESETS).toBe(CREDENTIAL_TEMPLATES)

    expect(isSingleFieldCredential({ fieldMeta: [] })).toBe(true)
    expect(isSingleFieldCredential({ fieldMeta: [{ name: 'token', secret: true }] })).toBe(true)
    expect(isCompositeCredential({ fieldMeta: [{ name: 'token', secret: true }] })).toBe(false)
    expect(
      isCompositeCredential({
        fieldMeta: [
          { name: 'host', secret: false },
          { name: 'password', secret: true },
        ],
      }),
    ).toBe(true)
    expect(
      isSingleFieldCredential({
        fieldMeta: [
          { name: 'host', secret: false },
          { name: 'password', secret: true },
        ],
      }),
    ).toBe(false)

    expect(formatCredentialFieldPlaceholder('github-pat', 'token', 1)).toBe('{{cred:github-pat}}')
    expect(formatCredentialFieldPlaceholder('github-pat', 'token', 0)).toBe('{{cred:github-pat}}')
    expect(formatCredentialFieldPlaceholder('prod-db', 'password', 2)).toBe(
      '{{cred:prod-db#password}}',
    )
    expect(formatCredentialFieldPlaceholder('  Prod-DB ', ' API_Key ', 3)).toBe(
      '{{cred:prod-db#api_key}}',
    )

    expect(
      inferImplicitPrimaryField(
        [
          { name: 'host', secret: false },
          { name: 'password', secret: true },
          { name: 'url', secret: true },
        ],
        { host: 'db.internal', password: 'pw', url: 'postgres://...' },
      ),
    ).toBe('password')
    expect(
      inferImplicitPrimaryField(
        [
          { name: 'host', secret: false },
          { name: 'password', secret: true },
        ],
        { host: 'db.internal' },
      ),
    ).toBe('host')
    expect(
      inferImplicitPrimaryField([{ name: 'stale', secret: false }], { token: 'tok_123' }),
    ).toBe('token')
    expect(inferImplicitPrimaryField([], { api_key: 'k' })).toBe('api_key')
    expect(inferImplicitPrimaryField([])).toBe('value')
    expect(
      inferImplicitPrimaryField([
        { name: 'endpoint', secret: false },
        { name: 'token', secret: true },
      ]),
    ).toBe('token')

    const kvSingleCreate = CreateCredentialRequest.safeParse({
      slug: 'deploy-token',
      label: 'Deploy Token',
      fields: { token: 'ghp_123456' },
      fieldMeta: [{ name: 'token', secret: true }],
    })
    expect(kvSingleCreate.success).toBe(true)

    const kvUpdate = UpdateCredentialRequest.safeParse({
      fields: { backup_token: 'ghp_backup' },
      removeFields: ['token'],
      fieldMeta: [{ name: 'backup_token', secret: true }],
    })
    expect(kvUpdate.success).toBe(true)
  })
})
