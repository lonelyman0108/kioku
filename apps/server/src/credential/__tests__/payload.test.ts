import { randomBytes } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { encryptSecret } from '../../crypto/envelope'
import { encryptionKey } from '../../crypto/keyring'
import { credentialAad } from '../../crypto/rotation'
import { formatCredentialMetadataList } from '../../mcp/format'
import { openCredentialPayload, prepareCredentialWrite } from '../service'

function makeMasterKey() {
  return randomBytes(32)
}

describe('复合凭据载荷归一化、解密兼容与 MCP 元数据格式化', () => {
  it('兼容旧版 { value } 与新版全员具名字段归一化，并对自定义字段默认机密', () => {
    const legacy = prepareCredentialWrite({ value: 'secret-only' })
    expect(legacy).toEqual({
      kind: 'secret',
      primaryField: 'value',
      fieldMeta: [{ name: 'value', label: '凭据值', secret: true }],
      payload: {
        value: 'secret-only',
        fields: { value: 'secret-only' },
      },
    })

    const db = prepareCredentialWrite({
      kind: 'database',
      fields: {
        host: 'db.internal',
        port: '5432',
        url: 'postgres://app:pwd@db.internal:5432/prod',
        extra_note: 'custom-sensitive-by-default',
      },
    })
    expect(db.kind).toBe('database')
    expect(db.primaryField).toBe('url')
    expect(db.payload.value).toBe('postgres://app:pwd@db.internal:5432/prod')
    expect(db.fieldMeta).toEqual([
      { name: 'url', label: '连接串', secret: true },
      { name: 'host', label: '主机', secret: false },
      { name: 'port', label: '端口', secret: false },
      { name: 'extra_note', secret: true },
    ])

    // login 模板省略 password 时优雅回退默认字段为首个已填字段
    const loginWithoutPassword = prepareCredentialWrite({
      kind: 'login',
      primaryField: 'password',
      fields: {
        url: 'https://github.com/login',
        username: 'alice',
      },
    })
    expect(loginWithoutPassword.primaryField).toBe('url')
    expect(loginWithoutPassword.payload.value).toBe('https://github.com/login')

    // 显式传 fieldMeta 且省略 label/multiline 时不再回带模板默认值；同时传 value 与 fields[primaryField] 以 fields 为准
    const explicitMeta = prepareCredentialWrite({
      kind: 'login',
      value: 'legacy-ignored',
      fields: {
        password: 'explicit-field-wins',
        recovery_codes: 'code-1',
      },
      fieldMeta: [
        { name: 'password', secret: true },
        { name: 'recovery_codes', secret: true },
      ],
    })
    expect(explicitMeta.payload.value).toBe('explicit-field-wins')
    expect(explicitMeta.payload.fields.password).toBe('explicit-field-wins')
    expect(explicitMeta.fieldMeta).toEqual([
      { name: 'password', secret: true },
      { name: 'recovery_codes', secret: true },
    ])

    // 省略 kind 与 primaryField 时自动静默推导首个机密字段为内部兼容 primaryField
    const kvObject = prepareCredentialWrite({
      fields: {
        endpoint: 'https://api.example.com',
        deploy_token: 'tok_secret_999',
      },
      fieldMeta: [
        { name: 'endpoint', label: '接口地址', secret: false },
        { name: 'deploy_token', label: '发布令牌', secret: true },
      ],
    })
    expect(kvObject.kind).toBe('secret')
    expect(kvObject.primaryField).toBe('deploy_token')
    expect(kvObject.payload.value).toBe('tok_secret_999')

    // 显式指定不存在的非模板字段直接报 400
    expect(() =>
      prepareCredentialWrite({
        kind: 'api',
        primaryField: 'missing_field',
        fields: { token: 'tok_123' },
      }),
    ).toThrow(/指定字段 missing_field 不在已填写字段中/)
  })

  it('openCredentialPayload 兼容历史纯字符串与 { value, fields? } 密文格式', () => {
    const masterKey = makeMasterKey()
    const { key, id: keyId } = encryptionKey(masterKey)
    const id = '11111111-1111-4111-8111-111111111111'

    const strSealed = encryptSecret(key, JSON.stringify('plain-str-secret'), credentialAad(id))
    expect(
      openCredentialPayload(masterKey, {
        id,
        primaryField: 'value',
        ciphertext: strSealed.ciphertext,
        wrappedKey: strSealed.wrappedKey,
        keyId,
      }),
    ).toEqual({
      value: 'plain-str-secret',
      fields: { value: 'plain-str-secret' },
    })

    const legacyObjSealed = encryptSecret(
      key,
      JSON.stringify({ value: 'main-val', fields: { webhook: 'whsec_1' } }),
      credentialAad(id),
    )
    expect(
      openCredentialPayload(masterKey, {
        id,
        primaryField: 'value',
        ciphertext: legacyObjSealed.ciphertext,
        wrappedKey: legacyObjSealed.wrappedKey,
        keyId,
      }),
    ).toEqual({
      value: 'main-val',
      fields: { value: 'main-val', webhook: 'whsec_1' },
    })
  })

  it('formatCredentialMetadataList 按统一 KV 对象模型区分单字段与多字段展示，不输出旧分类与默认标注', () => {
    const text = formatCredentialMetadataList([
      {
        id: '11111111-1111-4111-8111-111111111111',
        slug: 'prod-pg',
        label: '生产主库',
        description: '核心业务库',
        kind: 'database',
        primaryField: 'url',
        fieldMeta: [
          { name: 'url', label: '连接串', secret: true },
          { name: 'host', label: '主机', secret: false },
          { name: 'password', label: '密码', secret: true },
        ],
        allowedRealms: ['work'],
        createdAt: '2026-11-28T00:00:00.000Z',
        updatedAt: '2026-11-28T00:00:00.000Z',
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        slug: 'github-admin',
        label: 'GitHub 管理员',
        description: null,
        kind: 'login',
        primaryField: 'username',
        fieldMeta: [{ name: 'username', label: '用户名', secret: false }],
        allowedRealms: null,
        createdAt: '2026-11-28T00:00:00.000Z',
        updatedAt: '2026-11-28T00:00:00.000Z',
      },
      {
        id: '33333333-3333-4333-8333-333333333333',
        slug: 'cf-token',
        label: 'Cloudflare',
        description: null,
        kind: 'secret',
        primaryField: 'value',
        fieldMeta: [{ name: 'value', label: '凭据值', secret: true }],
        allowedRealms: null,
        createdAt: '2026-11-28T00:00:00.000Z',
        updatedAt: '2026-11-28T00:00:00.000Z',
      },
    ])

    expect(text).toContain('`prod-pg`（生产主库） [场域: work] — 核心业务库')
    expect(text).toContain(
      '字段：`url`（机密）、`host`（明文）、`password`（机密）；引用：`{{cred:prod-pg#<field>}}`',
    )
    expect(text).toContain('`github-admin`（GitHub 管理员）')
    expect(text).toContain('引用：`{{cred:github-admin}}`（字段：`username`，明文）')
    expect(text).toContain('`cf-token`（Cloudflare）')
    expect(text).toContain('引用：`{{cred:cf-token}}`')
    expect(text).not.toContain('数据库连接')
    expect(text).not.toContain('账号与密码')
    expect(text).not.toContain('，默认')
    expect(text).toContain('{{cred:<slug>#<field>}}')
    expect(text).toContain('kioku run -e VAR=<slug>#<field>')
  })
})
