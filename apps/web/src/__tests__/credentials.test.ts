import { describe, expect, it } from 'vitest'

import {
  applyRevealedValuesToEditRows,
  buildCredentialCreateFields,
  buildCredentialUpdateFields,
  buildUnifiedCreatePayload,
  canKeyAccessCredential,
  collectKnownCredentialTags,
  collectKnownRealms,
  countTextLines,
  CREDENTIAL_REALM_ALL,
  CREDENTIAL_REALM_EMPTY,
  CREDENTIAL_REALM_UNSCOPED,
  deriveCredentialSlug,
  formatCredentialListMeta,
  formatCredentialListSubtitle,
  formatCredentialRealmsSummary,
  isSafeHttpUrl,
  joinCredentialUrls,
  maskSecretSnippet,
  partitionCredentialForEdit,
  resolveVisibleCreateProblem,
  sameCredentialTags,
  selectReadDisplayFields,
  splitCredentialUrls,
  stripDisplayUrlUserinfo,
  validateCredentialCreateForm,
  validateCredentialEditRows,
  validateUnifiedCreateForm,
  type EditableCredentialFieldRow,
} from '../credentials'

describe('凭据编辑载荷与未加载字段保护', () => {
  const dbCred = {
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
      existingKey: m.name,
      existingUnloaded: true,
      originalValue: null,
      value: '',
      existingLabel: m.label,
      existingSecret: m.secret,
      existingMultiline: false,
    }))
  }

  it('未加载已有字段保持原值不误删，且不触发无意义元信息变动', () => {
    const rows = makeInitialEditRows()
    expect(validateCredentialEditRows(rows)).toBeNull()

    const plan = buildCredentialUpdateFields(dbCred, rows, 'url')
    expect(plan.removeFields).toEqual([])
    expect(plan.fieldsToSet).toEqual({})
    expect(plan.fieldMeta.map((f) => f.name)).toEqual(['url', 'host', 'username', 'password'])
    expect(plan.touchedFieldCount).toBe(0)
  })

  it('受控回填保留用户已经手工输入的新值，仅将变动项写入 fieldsToSet', () => {
    const rows = makeInitialEditRows()
    rows[2]!.value = 'manual-user'

    const filled = applyRevealedValuesToEditRows(rows, {
      host: 'db.internal',
      username: 'old-user',
    })
    expect(filled).toBe(2)
    expect(rows[1]!.value).toBe('db.internal')
    expect(rows[1]!.originalValue).toBe('db.internal')
    expect(rows[1]!.existingUnloaded).toBe(false)
    expect(rows[2]!.value).toBe('manual-user')
    expect(rows[2]!.originalValue).toBe('old-user')
    expect(rows[2]!.existingUnloaded).toBe(false)
    expect(rows[0]!.existingUnloaded).toBe(true)
    expect(rows[3]!.existingUnloaded).toBe(true)

    const plan = buildCredentialUpdateFields(dbCred, rows, 'url')
    expect(plan.fieldsToSet).toEqual({ username: 'manual-user' })
    expect(plan.removeFields).toEqual([])
    expect(plan.touchedFieldCount).toBe(1)
  })

  it('已加载字段显式清空进入 removeFields，移除后重建同名字段则覆盖更新而不误删', () => {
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
        existingKey: null,
        existingUnloaded: false,
        originalValue: null,
        value: 'db2.internal',
      },
    ]

    expect(validateCredentialEditRows(nextRows)).toBeNull()
    const plan = buildCredentialUpdateFields(dbCred, nextRows, ' URL ')
    expect(plan.fieldsToSet).toEqual({ host: 'db2.internal' })
    expect(plan.removeFields).toEqual(['username'])
    expect(plan.primaryField).toBe('url')
    expect(plan.fieldMeta.map((f) => f.name)).toEqual(['url', 'password', 'host'])
  })

  it('加载全部已有值后未改动字段保持原值，显式清空才进入 removeFields', () => {
    const rows = makeInitialEditRows()
    applyRevealedValuesToEditRows(rows, {
      url: 'postgres://u:p@host/db',
      host: 'host',
      username: 'u',
      password: 'p',
    })

    // 未改动任何值时，不写入 fieldsToSet 也不删除字段
    const untouched = buildCredentialUpdateFields(dbCred, rows, 'url')
    expect(untouched.fieldsToSet).toEqual({})
    expect(untouched.removeFields).toEqual([])
    expect(untouched.touchedFieldCount).toBe(0)

    // 显式清空已加载的 password 字段 -> 移除 password，其余保留不变
    rows[3]!.value = ''
    const cleared = buildCredentialUpdateFields(dbCred, rows, 'url')
    expect(cleared.fieldsToSet).toEqual({})
    expect(cleared.removeFields).toEqual(['password'])
    expect(cleared.fieldMeta.map((f) => f.name)).toEqual(['url', 'host', 'username'])
  })

  it('编辑态切换已有字段的机密/明文标记会更新 fieldMeta 并计入变动，改回原状态自动归零', () => {
    const rows = makeInitialEditRows()
    rows[1]!.secret = true // host: false -> true（无需先加载原值）
    const flipped = buildCredentialUpdateFields(dbCred, rows, 'url')
    expect(flipped.fieldsToSet).toEqual({})
    expect(flipped.removeFields).toEqual([])
    expect(flipped.touchedFieldCount).toBe(1)
    expect(flipped.fieldMeta.find((f) => f.name === 'host')?.secret).toBe(true)

    rows[1]!.secret = false
    const reverted = buildCredentialUpdateFields(dbCred, rows, 'url')
    expect(reverted.touchedFieldCount).toBe(0)
    expect(reverted.fieldMeta.find((f) => f.name === 'host')?.secret).toBe(false)
  })

  it('编辑态允许直接重命名已有字段（含默认字段），旧键自动进入 removeFields', () => {
    const rows = makeInitialEditRows()
    applyRevealedValuesToEditRows(rows, { url: 'postgres://u:p@host/db' })
    rows[0]!.name = 'dsn'
    expect(validateCredentialEditRows(rows)).toBeNull()

    const plan = buildCredentialUpdateFields(dbCred, rows, 'dsn')
    expect(plan.primaryField).toBe('dsn')
    expect(plan.fieldsToSet).toEqual({ dsn: 'postgres://u:p@host/db' })
    expect(plan.removeFields).toEqual(['url'])
    expect(plan.fieldMeta.map((f) => f.name)).toEqual(['dsn', 'host', 'username', 'password'])
  })

  it('新建凭据在未触碰字段时不提前暴露红字校验错误，触碰或提交后才显错', () => {
    const emptyRows = [{ name: 'value', value: '' }]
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
      [{ name: 'private_key', value: 'line1\nline2\nline3' }],
      'private_key',
    )
    expect(built.primaryField).toBe('private_key')
    expect(built.fieldMeta[0]).toEqual({
      name: 'private_key',
      secret: true,
      multiline: true,
    })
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

  it('自动推导标识、脱敏片段、多场域收敛与多网址拆合辅助函数', () => {
    expect(deriveCredentialSlug('GitHub Personal Token')).toBe('github-personal-token')
    expect(deriveCredentialSlug('生产数据库主库')).toBe('prod-db-pg-main')

    const pg = `postgres://admin:${'s3cr3tP@ss'}@db.example.com:5432/kioku`
    expect(maskSecretSnippet(pg)).toBe('postgres://admin:***@db.example.com:5432')
    expect(maskSecretSnippet(`${'ghp_'}${'a1b2c3d4e5f6g7h8i9j0k1l2'}`)).toBe('ghp_a1…k1l2')

    expect(formatCredentialRealmsSummary(null, '不限场域', '未限定场域')).toEqual({
      text: '不限场域',
      extraCount: 0,
      isMono: false,
    })
    expect(formatCredentialRealmsSummary(['work', 'ci', 'ops'], '不限场域', '未限定场域')).toEqual({
      text: 'work · ci',
      extraCount: 1,
      title: 'work · ci · ops',
      isMono: true,
    })

    expect(splitCredentialUrls('https://a.example.com\n\n https://b.example.com ')).toEqual([
      'https://a.example.com',
      'https://b.example.com',
    ])
    expect(splitCredentialUrls('  ')).toEqual([''])
    expect(joinCredentialUrls([' https://a.example.com ', '', 'https://b.example.com'])).toBe(
      'https://a.example.com\nhttps://b.example.com',
    )
    expect(
      formatCredentialListMeta({
        username: 'ops',
        uris: ['https://a.example.com/', 'https://b.example.com/'],
      }),
    ).toEqual({
      username: 'ops',
      firstUri: 'a.example.com',
      extraUriCount: 1,
      allUrisTitle: 'https://a.example.com/\nhttps://b.example.com/',
    })

    expect(collectKnownRealms([{ allowedRealms: ['ops'] }], [{ allowedRealms: ['lab'] }])).toEqual([
      'lab',
      'ops',
      'personal',
      'work',
    ])
    expect(collectKnownCredentialTags([{ tags: ['prod', 'db'] }, { tags: ['ssh', 'DB'] }])).toEqual(
      ['db', 'prod', 'ssh'],
    )
    expect(sameCredentialTags(['prod', 'db'], ['DB', 'prod'])).toBe(true)
    expect(sameCredentialTags(['prod'], ['db'])).toBe(false)
  })
})

describe('统一字段表单构建、编辑清空与明文索引展示', () => {
  it('新建表单留空网址与用户名时完全省略，多网址与统一字段列表按声明落库', () => {
    const simpleToken = buildUnifiedCreatePayload({
      urls: ['   '],
      username: '',
      fieldRows: [{ name: 'value', value: 'tok-abc-123', secret: true }],
    })
    expect(simpleToken.kind).toBe('secret')
    expect(simpleToken.primaryField).toBe('value')
    expect(simpleToken.fields).toEqual({ value: 'tok-abc-123' })
    expect(simpleToken.fieldMeta).toEqual([{ name: 'value', secret: true }])

    const loginCred = buildUnifiedCreatePayload({
      urls: [' https://panel.example.com ', 'https://backup.example.com'],
      username: ' admin ',
      fieldRows: [
        { name: 'password', value: '  keep-spaces  ', secret: true },
        { name: 'region', value: 'us-east-1', secret: true },
        { name: 'port', value: ' 5432 ', secret: false },
      ],
    })
    expect(loginCred.kind).toBe('login')
    expect(loginCred.primaryField).toBe('password')
    expect(loginCred.fields).toEqual({
      url: 'https://panel.example.com\nhttps://backup.example.com',
      username: 'admin',
      password: '  keep-spaces  ',
      region: 'us-east-1',
      port: '5432',
    })
    expect(loginCred.fieldMeta).toEqual([
      { name: 'url', secret: false, multiline: true },
      { name: 'username', secret: false },
      { name: 'password', secret: true },
      { name: 'region', secret: true },
      { name: 'port', secret: false },
    ])
  })

  it('多行私钥与 JSON 保留原始换行且不裁剪首尾空白，重复字段键会被校验拦下', () => {
    const pem = '-----BEGIN PRIVATE KEY-----\nLINE1\nLINE2\n-----END PRIVATE KEY-----\n'
    const pemBuilt = buildUnifiedCreatePayload({
      urls: [''],
      username: '',
      fieldRows: [{ name: 'private_key', value: pem, secret: true }],
    })
    expect(pemBuilt.fields.private_key).toBe(pem)
    expect(pemBuilt.fieldMeta).toEqual([{ name: 'private_key', secret: true, multiline: true }])

    const dupCheck = validateUnifiedCreateForm({
      hasMasterKey: true,
      label: 'Panel',
      slug: 'panel',
      urls: ['https://panel.example.com'],
      username: 'admin',
      scopeMode: 'unscoped',
      allowedRealms: [],
      fieldRows: [
        { name: 'password', value: 'pass-word', secret: true },
        { name: 'url', value: 'https://other.example.com', secret: false },
      ],
    })
    expect(dupCheck.fields).toBeTruthy()
    expect(dupCheck.firstProblem).toBe(dupCheck.fields)
  })

  it('编辑态拆分将非提升字段（含默认字段）统一归入 fieldRows，支持清空网址/用户名且不误抬机密连接串', () => {
    const loginCred = {
      primaryField: 'password',
      fieldMeta: [
        { name: 'url', secret: false },
        { name: 'username', secret: false },
        { name: 'password', secret: true },
      ],
      uris: ['https://panel.example.com'],
      username: 'admin',
    }
    const part = partitionCredentialForEdit(loginCred)
    expect(part.canHoistUrl).toBe(true)
    expect(part.canHoistUsername).toBe(true)
    expect(part.urlRow?.value).toBe('https://panel.example.com')
    expect(part.usernameRow?.value).toBe('admin')
    expect(part.fieldRows.map((r) => r.name)).toEqual(['password'])
    expect(part.fieldRows[0]!.existingUnloaded).toBe(true)

    const rows = [part.urlRow!, part.usernameRow!, ...part.fieldRows]
    expect(validateCredentialEditRows(rows)).toBeNull()
    const untouched = buildCredentialUpdateFields(loginCred, rows, 'password')
    expect(untouched.touchedFieldCount).toBe(0)
    expect(untouched.fieldsToSet).toEqual({})
    expect(untouched.removeFields).toEqual([])

    // 清空明文网址与用户名应走 removeFields，绝不提交空字符串
    part.urlRow!.value = '   '
    part.usernameRow!.value = ''
    const cleared = buildCredentialUpdateFields(loginCred, rows, 'password')
    expect(cleared.fieldsToSet).toEqual({})
    expect(cleared.removeFields).toEqual(['url', 'username'])
    expect(cleared.fieldMeta).toEqual([{ name: 'password', secret: true }])

    // 机密数据库连接串（url.secret === true）绝不提升至明文网址框，与其他字段平级归入 fieldRows
    const dbCred = {
      primaryField: 'url',
      fieldMeta: [
        { name: 'url', secret: true },
        { name: 'host', secret: false },
        { name: 'username', secret: false },
        { name: 'password', secret: true },
      ],
      uris: ['db.example.com'],
      username: 'svc',
    }
    const dbPart = partitionCredentialForEdit(dbCred)
    expect(dbPart.canHoistUrl).toBe(false)
    expect(dbPart.urlRow).toBeNull()
    expect(dbPart.canHoistUsername).toBe(true)
    expect(dbPart.usernameRow?.value).toBe('svc')
    expect(dbPart.fieldRows.map((r) => r.name)).toEqual(['url', 'host', 'password'])
    expect(dbPart.fieldRows[0]!.existingSecret).toBe(true)
    expect(dbPart.fieldRows[0]!.existingUnloaded).toBe(true)

    // 未加载明文字段含纯空白输入时仍允许回填原值，避免改名时误删；已有带首尾空白明文字段初始不标脏
    const whitespacePlainRow = {
      name: 'host_renamed',
      existingKey: 'host',
      existingUnloaded: true,
      existingSecret: false,
      secret: false,
      originalValue: null,
      value: '   ',
    }
    expect(
      applyRevealedValuesToEditRows([whitespacePlainRow], { host: '  db.example.com  ' }),
    ).toBe(1)
    expect(whitespacePlainRow.value).toBe('  db.example.com  ')
    expect(whitespacePlainRow.existingUnloaded).toBe(false)

    const unchangedPaddedPlan = buildCredentialUpdateFields(
      {
        primaryField: 'host',
        fieldMeta: [{ name: 'host', secret: false }],
      },
      [
        {
          name: 'host',
          existingKey: 'host',
          existingUnloaded: false,
          existingSecret: false,
          secret: false,
          originalValue: '  db.example.com  ',
          value: '  db.example.com  ',
        },
      ],
      'host',
    )
    expect(unchangedPaddedPlan.touchedFieldCount).toBe(0)
    expect(unchangedPaddedPlan.fieldsToSet).toEqual({})
  })

  it('安全链接判定、列表副标题与阅读态明暗拆分符合预期', () => {
    expect(isSafeHttpUrl('https://panel.example.com:8443/login')).toBe(true)
    expect(isSafeHttpUrl('http://127.0.0.1:8080')).toBe(true)
    expect(isSafeHttpUrl('https://user:secret@panel.example.com/login')).toBe(false)
    expect(isSafeHttpUrl('https://api.example.com/v1?api_key=Key123')).toBe(false)
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeHttpUrl('data:text/html,hi')).toBe(false)
    expect(isSafeHttpUrl('db.example.com:5432')).toBe(false)
    expect(stripDisplayUrlUserinfo('postgres://app:LeakPass@db.example.com:5432/prod')).toBe(
      'postgres://db.example.com:5432/prod',
    )
    expect(
      stripDisplayUrlUserinfo('jdbc:mysql://db.example.com:3306/app?user=app&password=LeakPass'),
    ).toBe('jdbc:mysql://db.example.com:3306/app')
    expect(stripDisplayUrlUserinfo('postgres://app:p/ss@db.example.com:5432/prod')).toBe(
      'postgres://db.example.com:5432/prod',
    )
    expect(stripDisplayUrlUserinfo('https://api.example.com/v1?api_key=Key123')).toBe(
      'https://api.example.com/v1',
    )
    expect(
      formatCredentialListSubtitle({
        username: 'app',
        uris: ['postgres://app:LeakPass@db.example.com:5432/prod'],
      }),
    ).toEqual({
      text: 'app · postgres://db.example.com:5432/prod',
      title: 'app · postgres://db.example.com:5432/prod',
    })

    expect(
      formatCredentialListSubtitle({
        username: 'admin',
        uris: ['https://panel.example.com/'],
      }),
    ).toEqual({
      text: 'admin · panel.example.com',
      title: 'admin · https://panel.example.com/',
    })
    expect(formatCredentialListSubtitle({ username: null, uris: [] })).toBeNull()

    const splitLogin = selectReadDisplayFields({
      primaryField: 'password',
      fieldMeta: [
        { name: 'url', secret: false },
        { name: 'username', secret: false },
        { name: 'password', secret: true },
      ],
      uris: ['https://panel.example.com'],
      username: 'admin',
    })
    expect(splitLogin.hasPlainSummary).toBe(true)
    expect(splitLogin.maskedFields.map((f) => f.name)).toEqual(['password'])

    const splitDb = selectReadDisplayFields({
      primaryField: 'url',
      fieldMeta: [
        { name: 'url', secret: true },
        { name: 'host', secret: false },
        { name: 'username', secret: false },
        { name: 'password', secret: true },
      ],
      uris: ['db.example.com'],
      username: 'svc',
    })
    expect(splitDb.hasPlainSummary).toBe(true)
    expect(splitDb.maskedFields.map((f) => f.name)).toEqual(['url', 'password'])
  })
})
