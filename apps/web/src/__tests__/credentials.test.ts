import { describe, expect, it } from 'vitest'

import {
  applyRevealedValuesToEditRows,
  buildCredentialCreateFields,
  buildCredentialUpdateFields,
  buildKiokuRunCommand,
  canKeyAccessCredential,
  collectKnownRealms,
  countTextLines,
  CREDENTIAL_REALM_ALL,
  CREDENTIAL_REALM_EMPTY,
  CREDENTIAL_REALM_UNSCOPED,
  dedupeSlug,
  deriveCredentialSlug,
  formatCredentialPlaceholder,
  maskSecretSnippet,
  replaceMatchAtRange,
  resolveVisibleCreateProblem,
  suggestCapturePreset,
  validateCredentialCreateForm,
  validateCredentialEditRows,
  type EditableCredentialFieldRow,
} from '../credentials'
import { credentialFieldLabel } from '../labels'
import { findSecretMatches } from '../secretHint'

describe('凭据编辑载荷与未加载字段保护', () => {
  const dbCred = {
    kind: 'database' as const,
    primaryField: 'url',
    fieldMeta: [
      { name: 'url', label: '连接串', secret: true },
      { name: 'host', label: '主机', secret: false },
      { name: 'username', label: '用户名', secret: false },
      { name: 'password', label: '密码', secret: true },
    ],
  }

  function makeInitialEditRows(): EditableCredentialFieldRow[] {
    return dbCred.fieldMeta.map((m) => ({
      name: m.name,
      label: m.label,
      secret: m.secret,
      multiline: false,
      preset: true,
      existingKey: m.name,
      existingUnloaded: true,
      originalPlainValue: null,
      value: '',
    }))
  }

  it('非敏感字段加载中阻断保存，加载失败保存绝不误删未加载的非敏感或机密字段', () => {
    const rows = makeInitialEditRows()
    expect(validateCredentialEditRows(rows, { plainLoading: true })).toContain('正在读取')
    expect(validateCredentialEditRows(rows, { plainLoading: false })).toBeNull()

    // 模拟 scope: plain 失败（plainLoading 已结束，所有行仍为 existingUnloaded: true）
    const plan = buildCredentialUpdateFields(dbCred, rows, 'url', credentialFieldLabel)
    expect(plan.removeFields).toEqual([])
    expect(plan.fieldsToSet).toEqual({})
    expect(plan.fieldMeta.map((f) => f.name)).toEqual(['url', 'host', 'username', 'password'])
    expect(plan.touchedFieldCount).toBe(0)
  })

  it('受控回填不因 secret 开关变化跳过，且保护用户已经手工输入的新值', () => {
    const rows = makeInitialEditRows()
    // 用户在 plain 回填完成前把 host 切成了机密，并提前手写了 username 新值
    rows[1]!.secret = true
    rows[2]!.value = 'manual-user'

    const filled = applyRevealedValuesToEditRows(rows, {
      host: 'db.internal',
      username: 'old-user',
    })
    expect(filled).toBe(2)
    expect(rows[1]!.value).toBe('db.internal')
    expect(rows[1]!.originalPlainValue).toBe('db.internal')
    expect(rows[1]!.existingUnloaded).toBe(false)
    expect(rows[2]!.value).toBe('manual-user')
    expect(rows[2]!.originalPlainValue).toBe('old-user')
    expect(rows[2]!.existingUnloaded).toBe(false)
    expect(rows[0]!.existingUnloaded).toBe(true)
    expect(rows[3]!.existingUnloaded).toBe(true)

    const plan = buildCredentialUpdateFields(dbCred, rows, 'url', credentialFieldLabel)
    expect(plan.fieldsToSet).toEqual({ username: 'manual-user' })
    expect(plan.removeFields).toEqual([])
    expect(plan.touchedFieldCount).toBe(2)
  })

  it('已加载非敏感字段显式清空进入 removeFields，移除后重建同名字段则覆盖更新而不误删', () => {
    const rows = makeInitialEditRows()
    applyRevealedValuesToEditRows(rows, { host: 'db.internal', username: 'svc' })

    // 清空已加载的 username -> 应移除
    rows[2]!.value = ''
    // 移除已有 host 后，再新增一个同名 host 字段 -> 应走 fieldsToSet 而非 removeFields
    const nextRows: EditableCredentialFieldRow[] = [
      rows[0]!,
      rows[2]!,
      rows[3]!,
      {
        name: ' HOST ',
        label: '新主机',
        secret: false,
        multiline: false,
        preset: false,
        existingKey: null,
        existingUnloaded: false,
        originalPlainValue: null,
        value: 'db2.internal',
      },
    ]

    expect(validateCredentialEditRows(nextRows, { plainLoading: false })).toBeNull()
    const plan = buildCredentialUpdateFields(dbCred, nextRows, ' URL ', credentialFieldLabel)
    expect(plan.fieldsToSet).toEqual({ host: 'db2.internal' })
    expect(plan.removeFields).toEqual(['username'])
    expect(plan.primaryField).toBe('url')
    expect(plan.fieldMeta.map((f) => f.name)).toEqual(['url', 'password', 'host'])
  })

  it('加载全部已有值后未改动的敏感字段保持原值，显式清空才进入 removeFields', () => {
    const rows = makeInitialEditRows()
    applyRevealedValuesToEditRows(rows, {
      url: 'postgres://u:p@host/db',
      host: 'host',
      username: 'u',
      password: 'p',
    })

    // 未改动任何值时，不写入 fieldsToSet 也不删除字段
    const untouched = buildCredentialUpdateFields(dbCred, rows, 'url', credentialFieldLabel)
    expect(untouched.fieldsToSet).toEqual({})
    expect(untouched.removeFields).toEqual([])
    expect(untouched.touchedFieldCount).toBe(0)

    // 显式清空已加载的 password 字段 -> 移除 password，其余保留不变
    rows[3]!.value = ''
    const cleared = buildCredentialUpdateFields(dbCred, rows, 'url', credentialFieldLabel)
    expect(cleared.fieldsToSet).toEqual({})
    expect(cleared.removeFields).toEqual(['password'])
    expect(cleared.fieldMeta.map((f) => f.name)).toEqual(['url', 'host', 'username'])
  })

  it('新建凭据在未触碰字段时不提前暴露红字校验错误，触碰或提交后才显错', () => {
    const emptyRows = [{ name: 'value', value: '', preset: true }]
    const validation = validateCredentialCreateForm({
      hasMasterKey: true,
      label: '',
      slug: '',
      scopeMode: 'unscoped',
      allowedRealms: [],
      rows: emptyRows,
    })
    expect(validation.firstProblem).toBeTruthy()
    expect(
      resolveVisibleCreateProblem(
        validation,
        { label: false, slug: false, realms: false, fields: false },
        false,
      ),
    ).toBeNull()
    expect(
      resolveVisibleCreateProblem(
        validation,
        { label: true, slug: false, realms: false, fields: false },
        false,
      ),
    ).toBe(validation.label)
    expect(
      resolveVisibleCreateProblem(
        validation,
        { label: false, slug: false, realms: false, fields: false },
        true,
      ),
    ).toBe(validation.label)

    // 缺少主密钥属于硬阻断，无论是否触碰都立即提示
    const noKey = validateCredentialCreateForm({
      hasMasterKey: false,
      label: '',
      slug: '',
      scopeMode: 'unscoped',
      allowedRealms: [],
      rows: emptyRows,
    })
    expect(
      resolveVisibleCreateProblem(
        noKey,
        { label: false, slug: false, realms: false, fields: false },
        false,
      ),
    ).toBe(noKey.masterKey)

    const built = buildCredentialCreateFields(
      'ssh',
      [
        {
          name: 'private_key',
          label: '',
          secret: true,
          multiline: true,
          value: 'line1\nline2\nline3',
        },
      ],
      'private_key',
      credentialFieldLabel,
    )
    expect(built.primaryField).toBe('private_key')
    expect(built.fieldMeta[0]?.multiline).toBe(true)
    expect(countTextLines('line1\nline2\nline3')).toBe(3)
    expect(countTextLines('')).toBe(0)
  })
})

describe('凭据辅助函数', () => {
  it('筛选哨兵避开合法场域标识且 canKeyAccessCredential 遵循失败即拒绝规则', () => {
    expect(CREDENTIAL_REALM_ALL).toBe('__all__')
    expect(CREDENTIAL_REALM_UNSCOPED).toBe('__unscoped__')
    expect(CREDENTIAL_REALM_EMPTY).toBe('__empty__')

    const fullKey = { canResolveCredentials: true, allowedRealms: null, revokedAt: null }
    const workKey = { canResolveCredentials: true, allowedRealms: ['work'], revokedAt: null }
    const noCredKey = { canResolveCredentials: false, allowedRealms: null, revokedAt: null }
    const revokedKey = {
      canResolveCredentials: true,
      allowedRealms: null,
      revokedAt: '2026-01-01T00:00:00Z',
    }
    const emptyRealmKey = { canResolveCredentials: true, allowedRealms: [], revokedAt: null }

    expect(canKeyAccessCredential(fullKey, { allowedRealms: null })).toBe(true)
    expect(canKeyAccessCredential(fullKey, { allowedRealms: ['work'] })).toBe(true)
    expect(canKeyAccessCredential(workKey, { allowedRealms: null })).toBe(false)
    expect(canKeyAccessCredential(workKey, { allowedRealms: [] })).toBe(false)
    expect(canKeyAccessCredential(workKey, { allowedRealms: ['personal'] })).toBe(false)
    expect(canKeyAccessCredential(workKey, { allowedRealms: ['work', 'ops'] })).toBe(true)
    expect(canKeyAccessCredential(noCredKey, { allowedRealms: ['work'] })).toBe(false)
    expect(canKeyAccessCredential(revokedKey, { allowedRealms: ['work'] })).toBe(false)
    expect(canKeyAccessCredential(emptyRealmKey, { allowedRealms: ['work'] })).toBe(false)
  })

  it('自动推导标识、去重、脱敏片段、占位符与 POSIX 安全命令行注入示例', () => {
    expect(deriveCredentialSlug('GitHub Personal Token')).toBe('github-personal-token')
    expect(deriveCredentialSlug('生产数据库主库')).toBe('prod-db-pg-main')
    expect(dedupeSlug('github-token', ['github-token', 'github-token-2'])).toBe('github-token-3')

    const pg = `postgres://admin:${'s3cr3tP@ss'}@db.example.com:5432/kioku`
    expect(maskSecretSnippet(pg)).toBe('postgres://admin:***@db.example.com:5432')
    expect(maskSecretSnippet(`${'ghp_'}${'a1b2c3d4e5f6g7h8i9j0k1l2'}`)).toBe('ghp_a1…k1l2')

    const meta = { slug: 'prod-db', kind: 'database' as const, primaryField: 'url' }
    expect(formatCredentialPlaceholder(meta)).toBe('{{cred:prod-db}}')
    expect(formatCredentialPlaceholder(meta, 'url')).toBe('{{cred:prod-db}}')
    expect(formatCredentialPlaceholder(meta, 'password')).toBe('{{cred:prod-db#password}}')

    expect(buildKiokuRunCommand(meta)).toBe(
      'kioku run -e DATABASE_URL=prod-db -- psql "$DATABASE_URL"',
    )
    expect(buildKiokuRunCommand(meta, 'password')).toBe(
      'kioku run -e PROD_DB_PASSWORD=prod-db#password -- env',
    )

    // 数字开头的标识推导为非默认字段环境变量时自动加 CRED_ 前缀以符合 POSIX 标识符规范
    const numericSlugMeta = { slug: '1password-cli', kind: 'api' as const, primaryField: 'token' }
    expect(buildKiokuRunCommand(numericSlugMeta, 'api_secret')).toBe(
      'kioku run -e CRED_1PASSWORD_CLI_API_SECRET=1password-cli#api_secret -- env',
    )
  })

  it('根据明文匹配结果推断模板，重复明文精准替换原区间并在偏移失效时安全回退', () => {
    const token = `${'ghp_'}${'A1b2C3d4E5f6G7h8I9j0K1l2M3n4'}`
    const source = `主令牌 ${token} 与备令牌 ${token}`
    const matches = findSecretMatches(source)
    expect(matches).toHaveLength(2)

    const preset = suggestCapturePreset(matches[0]!, matches[0]!.match, ['github-token'])
    expect(preset.kind).toBe('api')
    expect(preset.slug).toBe('github-token-2')
    expect(preset.field).toBe('token')

    // 精准替换第二处重复明文，保留第一处不动
    const secondReplaced = replaceMatchAtRange(source, matches[1]!, '{{cred:backup-token}}')
    expect(secondReplaced).toBe(`主令牌 ${token} 与备令牌 {{cred:backup-token}}`)

    // 原文前方被插入文字导致偏移失效时，安全回退至首个精确文本匹配
    const shifted = `补充说明：${source}`
    const fallbackReplaced = replaceMatchAtRange(shifted, matches[0]!, '{{cred:github-token-2}}')
    expect(fallbackReplaced).toBe(`补充说明：主令牌 {{cred:github-token-2}} 与备令牌 ${token}`)

    expect(collectKnownRealms([{ allowedRealms: ['ops'] }], [{ allowedRealms: ['lab'] }])).toEqual([
      'lab',
      'ops',
      'personal',
      'work',
    ])
  })
})
