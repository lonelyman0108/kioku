import { randomBytes } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { encryptSecret } from '../../crypto/envelope'
import { encryptionKey } from '../../crypto/keyring'
import { credentialAad } from '../../crypto/rotation'
import { formatCredentialMetadataList } from '../../mcp/format'
import { deriveCredentialIndex, stripUrlUserinfo, urlHasEmbeddedCredentials } from '../payload'
import { openCredentialPayload, prepareCredentialWrite } from '../service'

function makeMasterKey() {
  return randomBytes(32)
}

describe('托管凭据载荷归一化、解密兼容与 MCP 元数据格式化', () => {
  it('兼容旧版 { value } 与新版全员具名字段归一化，并对自定义字段默认机密', () => {
    const legacy = prepareCredentialWrite({ value: 'secret-only' })
    expect(legacy).toEqual({
      kind: 'secret',
      primaryField: 'value',
      fieldMeta: [{ name: 'value', secret: true }],
      payload: {
        value: 'secret-only',
        fields: { value: 'secret-only' },
      },
      index: {
        uris: [],
        username: null,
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
      { name: 'url', secret: true },
      { name: 'host', secret: false },
      { name: 'port', secret: false },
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

    // 显式指定不存在的非模板默认字段直接报 400
    expect(() =>
      prepareCredentialWrite({
        kind: 'api',
        primaryField: 'missing_field',
        fields: { token: 'tok_123' },
      }),
    ).toThrow(/默认字段 missing_field 不在已填写字段中/)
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

  it('formatCredentialMetadataList 透出标签、字段明文/机密标注与默认字段', () => {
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
        tags: ['db', 'prod'],
        uris: ['db.example.com'],
        username: null,
        allowedRealms: ['work'],
        lastUsedAt: null,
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
        tags: [],
        uris: ['https://github.com/login'],
        username: 'alice',
        allowedRealms: null,
        lastUsedAt: null,
        createdAt: '2026-11-28T00:00:00.000Z',
        updatedAt: '2026-11-28T00:00:00.000Z',
      },
    ])

    expect(text).toContain('`prod-pg`（生产主库） [场域: work] [标签: db, prod] — 核心业务库')
    expect(text).toContain('`url`（机密，默认）、`host`（明文）、`password`（机密）')
    expect(text).toContain('`github-admin`（GitHub 管理员）')
    expect(text).not.toContain('{{cred:')
    expect(text).toContain('kioku run -e VAR=<slug>#<field>')
  })

  it('label 或 description 清洗后为空时不输出空括号或悬空破折号', () => {
    const text = formatCredentialMetadataList(
      [
        {
          id: '33333333-3333-4333-8333-333333333333',
          slug: 'bare-token',
          label: '   ',
          description: '   ',
          kind: 'secret',
          primaryField: 'value',
          fieldMeta: [{ name: 'value', secret: true }],
          tags: [],
          uris: [],
          username: null,
          allowedRealms: null,
          lastUsedAt: null,
          createdAt: '2026-11-28T00:00:00.000Z',
          updatedAt: '2026-11-28T00:00:00.000Z',
        },
      ],
      'en',
    )

    expect(text).toContain('- `bare-token`\n')
    expect(text).not.toContain('()')
    expect(text).not.toContain(' —')
  })

  it('deriveCredentialIndex 仅从显式非机密字段派生 uris 与 username，绝不泄漏机密连接串或密码', () => {
    // login 模板：url、username 默认 secret: false，password 默认 secret: true
    const login = prepareCredentialWrite({
      kind: 'login',
      fields: {
        url: ' https://app.example.com/login \nhttps://console.example.com\nhttps://app.example.com/login',
        username: '  alice@example.com  ',
        password: 'super-secret-password',
      },
    })
    expect(login.index).toEqual({
      uris: ['https://app.example.com/login', 'https://console.example.com'],
      username: 'alice@example.com',
    })

    // database 模板：url 默认 secret: true（含口令的 DSN），绝不派生；host/username 为 secret: false，正常派生
    const db = prepareCredentialWrite({
      kind: 'database',
      fields: {
        url: 'postgres://app:top-secret-pass@db.example.com:5432/prod',
        host: 'db.example.com',
        username: 'app',
        password: 'top-secret-pass',
      },
    })
    expect(db.index).toEqual({
      uris: ['db.example.com'],
      username: 'app',
    })
    expect(JSON.stringify(db.index)).not.toContain('top-secret-pass')

    // kind='secret' 未传 fieldMeta 时额外字段默认 secret: true，不派生
    const secretDefault = prepareCredentialWrite({
      kind: 'secret',
      fields: {
        value: 'tok_123',
        url: 'https://secret-url.example.com',
        username: 'hidden-user',
      },
    })
    expect(secretDefault.index).toEqual({ uris: [], username: null })

    // 显式在 fieldMeta 标记 secret: false 后才会派生
    const explicitPlain = prepareCredentialWrite({
      kind: 'secret',
      fields: {
        value: 'tok_123',
        endpoint: 'https://api.example.com/v1',
        username: 'service-bot',
      },
      fieldMeta: [
        { name: 'value', secret: true },
        { name: 'endpoint', secret: false },
        { name: 'username', secret: false },
      ],
    })
    expect(explicitPlain.index).toEqual({
      uris: ['https://api.example.com/v1'],
      username: 'service-bot',
    })

    // 控制字符清洗、截断与最多 8 条 URI 上限
    const manyUrls = Array.from({ length: 12 }, (_, i) => `https://s${i}.example.com\u0007`).join(
      '\n',
    )
    const capped = deriveCredentialIndex(
      [
        { name: 'url', secret: false },
        { name: 'host', secret: false },
        { name: 'username', secret: false },
      ],
      {
        url: manyUrls,
        host: 'extra.example.com',
        username: `user\u0000name\nline2`,
      },
    )
    expect(capped.uris).toHaveLength(8)
    expect(capped.uris[0]).toBe('https://s0.example.com')
    expect(capped.uris[7]).toBe('https://s7.example.com')
    expect(capped.username).toBe('username line2')

    // 即使明文字段被误填了含口令的 DSN、JDBC、查询串口令或含未编码 / 的 URL，deriveCredentialIndex 仍剥离口令绝不落明文索引
    for (const secretUrl of [
      'postgres://app:SecretPass123@db.example.com:5432/app',
      'https://user:p@ss#1@panel.example.com/admin',
      'jdbc:postgresql://app:SecretPass123@db.example.com:5432/app',
      'jdbc:mysql://db.example.com:3306/app?user=app&password=SecretPass123',
      'postgresql://db.example.com:5432/app?user=app&password=SecretPass123',
      'https://api.example.com/v1?api_key=Key123456',
      'https://api.example.com/v1?x-api-key=Key123456',
      'https://api.example.com/v1?secret_key=Key123456',
      'https://api.example.com/v1#access_token=Tok123456',
      'postgres://app:p/ss@db.example.com:5432/app',
      'postgres://app:12/34@db.example.com:5432/app',
      'postgres://my.app:12/34@db.example.com:5432/app',
      'jdbc:sqlserver://db.example.com:1433;databaseName=app;password=SecretPass123',
      'jdbc:oracle:thin:app/SecretPass123@db.example.com:1521/orcl',
      'Server=db.example.com;Database=app;User Id=sa;Password=SecretPass123;',
      'host=db.example.com port=5432 user=app password=SecretPass123',
    ]) {
      expect(urlHasEmbeddedCredentials(secretUrl), secretUrl).toBe(true)
      const stripped = stripUrlUserinfo(secretUrl)
      expect(stripped, `stripped ${secretUrl}`).not.toContain('SecretPass123')
      expect(stripped, `stripped ${secretUrl}`).not.toContain('Key123456')
      expect(stripped, `stripped ${secretUrl}`).not.toContain('Tok123456')
      expect(stripped, `stripped ${secretUrl}`).not.toContain('p/ss')
      expect(stripped, `stripped ${secretUrl}`).not.toContain('12/34')
    }

    for (const safeUrl of [
      'https://medium.com/@alice',
      'https://panel.example.com/admin',
      'https://example.com:8443/users/foo@bar.com',
      'https://example.com:8443?email=alice@example.com',
      'http://[::1]:8080/users/alice@example.com',
      'https://example.com/api/v1:check?email=alice@example.com',
      'https://staging.example.com/admin?tab=users',
    ]) {
      expect(urlHasEmbeddedCredentials(safeUrl), safeUrl).toBe(false)
      expect(stripUrlUserinfo(safeUrl), safeUrl).toBe(safeUrl)
    }
    expect(urlHasEmbeddedCredentials('alice@example.com')).toBe(false)
    expect(stripUrlUserinfo('deploy@bastion.example.com')).toBe('bastion.example.com')
    expect(stripUrlUserinfo('https://user:pass@admin.internal/login?email=alice@gmail.com')).toBe(
      'https://admin.internal/login?email=alice@gmail.com',
    )
    expect(stripUrlUserinfo('https://user:p@ss#1@panel.example.com/admin')).toBe(
      'https://panel.example.com/admin',
    )

    expect(stripUrlUserinfo('postgres://app:SecretPass123@db.example.com:5432/app')).toBe(
      'postgres://db.example.com:5432/app',
    )
    expect(stripUrlUserinfo('jdbc:postgresql://app:SecretPass123@db.example.com:5432/app')).toBe(
      'jdbc:postgresql://db.example.com:5432/app',
    )
    expect(stripUrlUserinfo('jdbc:mysql://db.example.com:3306/app?user=app&password=Pw123')).toBe(
      'jdbc:mysql://db.example.com:3306/app',
    )
    expect(stripUrlUserinfo('postgres://app:p/ss@db.example.com:5432/app')).toBe(
      'postgres://db.example.com:5432/app',
    )
    expect(stripUrlUserinfo('https://api.example.com/v1?api_key=Key123456')).toBe(
      'https://api.example.com/v1',
    )
    expect(
      stripUrlUserinfo('jdbc:sqlserver://db.example.com:1433;databaseName=app;password=Pw123'),
    ).toBe('jdbc:sqlserver://db.example.com:1433')
    expect(stripUrlUserinfo('Server=db.example.com;Password=Pw123;')).toBe('')

    const strippedIndex = deriveCredentialIndex([{ name: 'url', secret: false }], {
      url: [
        'postgres://app:LeakMeNot99@db.example.com:5432/prod',
        'https://u:HiddenPass@portal.example.com/login',
        'jdbc:mysql://db.example.com:3306/app?user=app&password=LeakJdbc99',
        'postgres://app:p/ss99@db2.example.com:5432/prod',
        'Server=db3.example.com;Password=LeakAdo99;',
      ].join('\n'),
    })
    expect(strippedIndex.uris).toEqual([
      'postgres://db.example.com:5432/prod',
      'https://portal.example.com/login',
      'jdbc:mysql://db.example.com:3306/app',
      'postgres://db2.example.com:5432/prod',
    ])
    expect(JSON.stringify(strippedIndex)).not.toContain('LeakMeNot99')
    expect(JSON.stringify(strippedIndex)).not.toContain('HiddenPass')
    expect(JSON.stringify(strippedIndex)).not.toContain('LeakJdbc99')
    expect(JSON.stringify(strippedIndex)).not.toContain('p/ss99')
    expect(JSON.stringify(strippedIndex)).not.toContain('LeakAdo99')
  })
})
