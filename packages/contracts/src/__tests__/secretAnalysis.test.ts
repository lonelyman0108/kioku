import { describe, expect, it } from 'vitest'

import {
  analyzeSecretsInContent,
  applyContentReplacements,
  buildCredentialReplacementPlan,
  deriveCredentialSlug,
  DreamSecretWarning,
  findingToSafeWarning,
  formatCredentialPlaceholder,
  locateSecretWarningInContent,
  maskSecretSnippet,
} from '../index'

describe('secretAnalysis', () => {
  it('parses database connection URIs, supports homelab/local real passwords, and skips placeholders', () => {
    const content = [
      '## 订单主库',
      'DATABASE_URL=postgres://svc_orders:R3al%40Pr0dPwd99@db.prod.internal:5432/orders',
      '',
      '## 家庭服务器缓存',
      '- Redis：redis://:HomelabR3dis!88@192.0.2.24:6379/0',
      '- 本机库：mysql://app:Str0ngLocal!Pwd77@127.0.0.1:3306/billing',
      '',
      '## 文档示例（应跳过）',
      '- postgres://kioku:kioku@localhost:55432/kioku',
      '- postgres://admin:changeme@192.0.2.24:5432/app',
      '- postgres://admin:RealPwd99@db.example.com:5432/app',
      '- redis://:{{cred:prod-redis#password}}@192.0.2.24:6379/0',
      '- postgres://app:${DB_PASS}@db.prod.internal:5432/orders',
    ].join('\n')

    const findings = analyzeSecretsInContent(content)
    expect(findings).toHaveLength(3)

    const pg = findings[0]!
    expect(pg.credentialKind).toBe('database')
    expect(pg.primaryField).toBe('url')
    expect(pg.defaultReplacementMode).toBe('whole_block')
    expect(pg.location).toBe('## 订单主库')
    expect(pg.lineStart).toBe(2)
    expect(pg.suggestedSlug).toBe('orders-db')
    expect(pg.fields).toEqual({
      url: 'postgres://svc_orders:R3al%40Pr0dPwd99@db.prod.internal:5432/orders',
      host: 'db.prod.internal',
      port: '5432',
      database: 'orders',
      username: 'svc_orders',
      password: 'R3al@Pr0dPwd99',
    })
    expect(content.slice(pg.blockStart, pg.blockEnd)).toBe(pg.fields.url)
    expect(pg.secretSpans).toHaveLength(1)
    expect(content.slice(pg.secretSpans[0]!.start, pg.secretSpans[0]!.end)).toBe('R3al%40Pr0dPwd99')

    // whole_block 替换整条连接串，secret_only 只替换密码段
    const wholePlan = buildCredentialReplacementPlan(content, pg, {
      slug: 'orders-db',
      kind: 'database',
      primaryField: 'url',
      mode: 'whole_block',
    })
    expect(wholePlan.previewAfter).toBe('DATABASE_URL={{cred:orders-db}}')

    const pwdOnlyPlan = buildCredentialReplacementPlan(content, pg, {
      slug: 'orders-db',
      kind: 'database',
      primaryField: 'url',
      mode: 'secret_only',
    })
    expect(pwdOnlyPlan.previewAfter).toBe(
      'DATABASE_URL=postgres://svc_orders:{{cred:orders-db#password}}@db.prod.internal:5432/orders',
    )

    // 家庭局域网与本机真实密码均应命中
    expect(findings[1]!.fields.host).toBe('192.0.2.24')
    expect(findings[1]!.fields.password).toBe('HomelabR3dis!88')
    expect(findings[2]!.fields.host).toBe('127.0.0.1')
    expect(findings[2]!.fields.database).toBe('billing')
    expect(findings[2]!.fields.password).toBe('Str0ngLocal!Pwd77')
  })

  it('groups PEM private keys with adjacent SSH host, username, public key, and passphrase', () => {
    const pem = [
      '-----BEGIN OPENSSH PRIVATE KEY-----', // gitleaks:allow
      'b3BlbnNzaC1rZXktdjEAAAAACmFlczI1Ni1jdHIAAA==',
      '-----END OPENSSH PRIVATE KEY-----',
    ].join('\n')
    const content = [
      '## 生产跳板机',
      'ssh ops@bastion.internal.lan',
      '公钥：ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockPublicKeyMaterial123456 ops@mac',
      '私钥口令：Bastion!Phrase99',
      pem,
      '',
      '## 其他小节',
      '主机：unrelated.internal.lan',
    ].join('\n')

    const findings = analyzeSecretsInContent(content)
    expect(findings).toHaveLength(1)
    const ssh = findings[0]!
    expect(ssh.credentialKind).toBe('ssh')
    expect(ssh.primaryField).toBe('private_key')
    expect(ssh.defaultReplacementMode).toBe('whole_block')
    expect(ssh.fields.host).toBe('bastion.internal.lan')
    expect(ssh.fields.username).toBe('ops')
    expect(ssh.fields.public_key).toContain('ssh-ed25519')
    expect(ssh.fields.passphrase).toBe('Bastion!Phrase99')
    expect(ssh.fields.private_key).toBe(pem)
    expect(ssh.secretSpans.map((s) => s.field)).toEqual(['passphrase', 'private_key'])

    const plan = buildCredentialReplacementPlan(content, ssh, {
      slug: 'bastion-ssh',
      kind: 'ssh',
      primaryField: 'private_key',
      mode: 'secret_only',
    })
    expect(plan.replacedContent).toContain('私钥口令：{{cred:bastion-ssh#passphrase}}')
    expect(plan.replacedContent).toContain('{{cred:bastion-ssh#private_key}}')
    expect(plan.replacedContent).not.toContain('Bastion!Phrase99')
    expect(plan.replacedContent).not.toContain('BEGIN OPENSSH PRIVATE KEY')
    expect(plan.previewAfter).toContain('{{cred:bastion-ssh#passphrase}}')
    expect(plan.previewAfter).toContain('{{cred:bastion-ssh#private_key}}')

    const wholePlan = buildCredentialReplacementPlan(content, ssh, {
      slug: 'bastion-ssh',
      kind: 'ssh',
      primaryField: 'private_key',
      mode: 'whole_block',
    })
    expect(wholePlan.replacedContent).toContain(
      '## 生产跳板机\n{{cred:bastion-ssh}}\n\n## 其他小节',
    )
    expect(wholePlan.replacedContent).not.toContain('bastion.internal.lan')
    expect(wholePlan.replacedContent).not.toContain('Bastion!Phrase99')
  })

  it('groups API token prefixes and Bearer JWT with adjacent endpoint and api_secret', () => {
    const jwt = [
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
      'eyJzdWIiOiJvcHMtMSIsInJvbGUiOiJhZG1pbiJ9',
      'K9xM2pQ7wV4nB8zL1tR6yF3cH5dJ0sA',
    ].join('.')
    const content = [
      '## 网关接入',
      '- 接口地址：https://gateway.internal.lan/v1',
      '- API Key：sk-ant-api03-1234567890abcdefghij',
      '- 签名密钥：sig_live_9876543210abcdef',
      '',
      '## 同步令牌',
      `Authorization: Bearer ${jwt}`,
      'kk_live_abcd1234efgh5678ijkl',
    ].join('\n')

    const findings = analyzeSecretsInContent(content)
    expect(findings).toHaveLength(3)

    const api = findings[0]!
    expect(api.credentialKind).toBe('api')
    expect(api.primaryField).toBe('token')
    expect(api.defaultReplacementMode).toBe('whole_block')
    expect(api.fields.endpoint).toBe('https://gateway.internal.lan/v1')
    expect(api.fields.token).toBe('sk-ant-api03-1234567890abcdefghij')
    expect(api.fields.api_secret).toBe('sig_live_9876543210abcdef')
    expect(api.secretSpans.map((s) => s.field)).toEqual(['token', 'api_secret'])

    const wholeApiPlan = buildCredentialReplacementPlan(content, api, {
      slug: 'gateway-api',
      kind: 'api',
      primaryField: 'token',
      mode: 'whole_block',
    })
    expect(wholeApiPlan.replacements).toHaveLength(1)
    expect(wholeApiPlan.replacements[0]!.placeholder).toBe('{{cred:gateway-api}}')
    expect(wholeApiPlan.previewAfter).toBe('- {{cred:gateway-api}}')

    const activeOnlyPlan = buildCredentialReplacementPlan(content, api, {
      slug: 'gateway-api',
      kind: 'api',
      primaryField: 'token',
      mode: 'secret_only',
      activeFields: ['token'],
    })
    expect(activeOnlyPlan.replacements).toHaveLength(1)
    expect(activeOnlyPlan.replacedContent).toContain('API Key：{{cred:gateway-api#token}}')
    expect(activeOnlyPlan.replacedContent).toContain('sig_live_9876543210abcdef')

    expect(findings[1]!.label).toBe('Bearer JWT 令牌')
    expect(findings[1]!.defaultReplacementMode).toBe('secret_only')
    expect(findings[2]!.label).toBe('Kioku 访问密钥')
    expect(findings[2]!.defaultReplacementMode).toBe('secret_only')
  })

  it('extracts structured KV blocks across bullets, tables, env code fences, and multi-KV lines', () => {
    const content = [
      '## 后台面板',
      '- 登录地址：https://ops.internal.lan/login',
      '- 用户名：ops-admin',
      '- **密码：** `OpsPr0d!2026`（管理员）',
      '- 恢复码：ABCD-1234 EFGH-5678',
      '',
      '## 报表库环境变量',
      '```env',
      '## 代码块内注释标题不应影响小节归属',
      'DB_HOST=198.51.100.30',
      'DB_PORT=5432',
      'DB_NAME=analytics',
      'DB_USER=report_ro',
      'DB_PASSWORD="Rep0rt!ReadOnly99" # prod',
      '```',
      '',
      '## 服务账号表',
      '| 服务 | 用户名 | 密码 |',
      '| --- | --- | --- |',
      '| 监控 | monitor | M0nit0r!Pass88 |',
      '| 告警 | alert | Al3rt!Pass77 |',
      '',
      '## 快速记录',
      '- 用户名：deploy，密码：D3ploy!Now66',
      '',
      '## 独立口令',
      '口令：SoloS3cr3t!55',
    ].join('\n')

    const findings = analyzeSecretsInContent(content)
    expect(findings).toHaveLength(6)

    const login = findings[0]!
    expect(login.credentialKind).toBe('login')
    expect(login.primaryField).toBe('password')
    expect(login.defaultReplacementMode).toBe('whole_block')
    expect(login.fields).toEqual({
      url: 'https://ops.internal.lan/login',
      username: 'ops-admin',
      password: 'OpsPr0d!2026',
      recovery_codes: 'ABCD-1234 EFGH-5678',
    })
    expect(login.secretSpans.map((s) => s.field)).toEqual(['password', 'recovery_codes'])

    const loginWholePlan = buildCredentialReplacementPlan(content, login, {
      slug: 'ops',
      kind: 'login',
      primaryField: 'password',
      mode: 'whole_block',
    })
    expect(loginWholePlan.replacements[0]!.placeholder).toBe('{{cred:ops}}')
    expect(loginWholePlan.previewAfter).toBe('- {{cred:ops}}')

    const loginSecretOnlyPlan = buildCredentialReplacementPlan(content, login, {
      slug: 'ops',
      kind: 'login',
      primaryField: 'password',
      mode: 'secret_only',
    })
    expect(loginSecretOnlyPlan.replacedContent).toContain('`{{cred:ops#password}}`')
    expect(loginSecretOnlyPlan.replacedContent).toContain('恢复码：{{cred:ops#recovery_codes}}')

    const dbEnv = findings[1]!
    expect(dbEnv.credentialKind).toBe('database')
    expect(dbEnv.primaryField).toBe('password')
    expect(dbEnv.defaultReplacementMode).toBe('whole_block')
    expect(dbEnv.location).toBe('## 报表库环境变量')
    expect(dbEnv.fields).toEqual({
      host: '198.51.100.30',
      port: '5432',
      database: 'analytics',
      username: 'report_ro',
      password: 'Rep0rt!ReadOnly99',
    })
    const dbPlan = buildCredentialReplacementPlan(content, dbEnv, {
      slug: 'analytics-db',
      kind: 'database',
      primaryField: 'password',
      mode: 'secret_only',
    })
    expect(dbPlan.replacedContent).toContain('DB_PASSWORD="{{cred:analytics-db#password}}" # prod')

    expect(findings[2]!.credentialKind).toBe('login')
    expect(findings[2]!.defaultReplacementMode).toBe('whole_block')
    expect(findings[2]!.fields).toEqual({ username: 'monitor', password: 'M0nit0r!Pass88' })
    expect(findings[3]!.credentialKind).toBe('login')
    expect(findings[3]!.defaultReplacementMode).toBe('whole_block')
    expect(findings[3]!.fields).toEqual({ username: 'alert', password: 'Al3rt!Pass77' })

    expect(findings[4]!.credentialKind).toBe('login')
    expect(findings[4]!.defaultReplacementMode).toBe('whole_block')
    expect(findings[4]!.fields).toEqual({ username: 'deploy', password: 'D3ploy!Now66' })

    const solo = findings[5]!
    expect(solo.credentialKind).toBe('secret')
    expect(solo.primaryField).toBe('value')
    expect(solo.defaultReplacementMode).toBe('secret_only')
    expect(solo.fields).toEqual({ value: 'SoloS3cr3t!55' })
    expect(solo.secretSpans[0]!.field).toBe('value')
    const soloPlan = buildCredentialReplacementPlan(content, solo, {
      slug: 'solo-secret',
      kind: 'secret',
      primaryField: 'value',
      mode: 'secret_only',
    })
    expect(soloPlan.replacedContent).toContain('口令：{{cred:solo-secret}}')
  })

  it('rejects false positives on placeholders, booleans, file paths, negative keys, and Chinese prose', () => {
    const safeDoc = [
      '## 配置说明',
      '- password: true',
      '- token: false',
      '- password: disabled',
      '- token: required',
      '- api_key: enabled',
      '- password: auto',
      '- password: alpha',
      '- 密码：无',
      '- 密码：未设置',
      '- 密码：见凭据库',
      '- 密码：由管理员统一分配并按季度轮换，切勿写入仓库。',
      '- 密码：{{cred:prod-db#password}}',
      '- 密码：${DB_PASSWORD}',
      '- 密码：<your-password>',
      '- 密码：[REDACTED]',
      '- 密码：***',
      '- 密码：••••••',
      '- 密码：changeme',
      '- 密码：123456',
      '- 密钥：~/.ssh/id_ed25519',
      '- 密钥：/etc/ssl/private/app.key',
      '- max_tokens: 4096',
      '- token_limit: 8192',
      '- password_hash: scrypt$abcdef1234567890',
      '- public_key: ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockKey',
      '- key_path: /var/lib/kioku/master.key',
      '- password: see 1Password vault for access',
    ].join('\n')

    expect(analyzeSecretsInContent(safeDoc)).toEqual([])
  })

  it('guarantees zero plaintext leakage in findingToSafeWarning even with adversarial fields', () => {
    const rawSecret = 'UltraS3cr3t!99887766'
    const content = `## 支付网关\n- 密码：${rawSecret}`
    const finding = analyzeSecretsInContent(content)[0]!

    const adversarial = {
      ...finding,
      label: `密码 ${rawSecret}`,
      location: `## 网关 ${rawSecret}`,
      anchorText: `密码 ${rawSecret}`,
      maskedSnippet: rawSecret,
    }
    const warning = findingToSafeWarning(adversarial)
    const parsed = DreamSecretWarning.parse(warning)
    const serialized = JSON.stringify(parsed)
    expect(serialized).not.toContain(rawSecret)
    expect(parsed.credentialKind).toBe('secret')
    expect(parsed.lineStart).toBe(2)
    expect(parsed.lineEnd).toBe(2)
    expect(parsed.source).toBe('deterministic')
  })

  it('locates deterministic, LLM-emitted, line-drifted, and legacy warnings against live content', () => {
    const content = [
      '## 导语',
      '这是一段在生成建议后用户新增的说明行。',
      '第二行新增内容。',
      '',
      '## 缓存节点',
      '- 主机：203.0.113.44',
      '- 生产环境 Redis 密码是 MyR3dis!Pass99',
      '',
      '## 后台登录',
      '- 用户名：ops',
      '- 密码：OpsLogin!8899',
      '',
      '## 备忘区',
      '这里只写了口头提示，没有标准键值结构。',
    ].join('\n')

    // 1. 确定性命中：通过 maskedSnippet + location 对齐后台登录，并保留更有描述性的 suggestedSlug
    const detHit = locateSecretWarningInContent(content, {
      label: '运维后台登录密码',
      credentialKind: 'login',
      suggestedSlug: 'ops-console',
      location: '## 后台登录',
      maskedSnippet: 'Ops***',
      source: 'llm',
    })
    expect(detHit).not.toBeNull()
    expect(detHit!.confidence).toBe('exact')
    expect(detHit!.suggestedSlug).toBe('ops-console')
    expect(detHit!.fields.username).toBe('ops')
    expect(detHit!.fields.password).toBe('OpsLogin!8899')
    expect(detHit!.lineEnd).toBe(11)

    // 2. LLM 自然语言行 + 行号偏移 2 行（原 lineStart=5，现第 7 行），应精确隔离出秘密值并提取邻近 host
    const llmHit = locateSecretWarningInContent(content, {
      label: '生产 Redis 密码',
      credentialKind: 'database',
      suggestedFields: ['host', 'password'],
      location: '## 缓存节点',
      lineStart: 5,
      lineEnd: 5,
      anchorText: 'Redis 密码',
      maskedSnippet: 'MyR***',
      source: 'llm',
    })
    expect(llmHit).not.toBeNull()
    expect(llmHit!.confidence).toBe('exact')
    expect(llmHit!.lineStart).toBe(7)
    expect(llmHit!.defaultReplacementMode).toBe('whole_block')
    expect(llmHit!.fields.host).toBe('203.0.113.44')
    expect(llmHit!.fields.password).toBe('MyR3dis!Pass99')
    expect(content.slice(llmHit!.secretSpans[0]!.start, llmHit!.secretSpans[0]!.end)).toBe(
      'MyR3dis!Pass99',
    )
    const llmWhole = buildCredentialReplacementPlan(content, llmHit!, {
      slug: 'cache-redis',
      kind: 'database',
      primaryField: 'password',
      mode: 'whole_block',
    })
    expect(llmWhole.previewAfter).toBe('- {{cred:cache-redis}}')
    const llmSecretOnly = buildCredentialReplacementPlan(content, llmHit!, {
      slug: 'cache-redis',
      kind: 'database',
      primaryField: 'password',
      mode: 'secret_only',
    })
    expect(llmSecretOnly.previewAfter).toBe('- 生产环境 Redis 密码是 {{cred:cache-redis#password}}')

    // 3. 旧版无行号/无锚点告警：即便无法隔离具体字符跨度，仍须定位到正确小节与行号，confidence='approximate'
    const legacyHit = locateSecretWarningInContent(content, {
      label: '疑似手工口令',
      location: '备忘区',
    })
    expect(legacyHit).not.toBeNull()
    expect(legacyHit!.confidence).toBe('approximate')
    expect(legacyHit!.lineStart).toBe(14)
    expect(legacyHit!.secretSpans).toEqual([])
    expect(legacyHit!.location).toBe('## 备忘区')

    // 近似定位在 secret_only 下不强行生成错误替换区间
    const approxPlan = buildCredentialReplacementPlan(content, legacyHit!, {
      slug: 'memo-cred',
      kind: 'secret',
      primaryField: 'value',
      mode: 'secret_only',
    })
    expect(approxPlan.replacements).toEqual([])
    expect(approxPlan.replacedContent).toBe(content)
  })

  it('validates helper utilities and rejects invalid or overlapping replacement ranges', () => {
    expect(deriveCredentialSlug('生产数据库主库')).toBe('prod-db-pg-main')
    expect(deriveCredentialSlug('GitHub Actions Token')).toBe('github-actions-token')
    expect(formatCredentialPlaceholder('prod-db', 'url', 'url')).toBe('{{cred:prod-db}}')
    expect(formatCredentialPlaceholder('prod-db', 'password', 'url')).toBe(
      '{{cred:prod-db#password}}',
    )
    expect(maskSecretSnippet('1234')).toBe('***')
    expect(maskSecretSnippet('ab1234')).toBe('ab***')
    expect(maskSecretSnippet('postgres://svc:SecretPwd99@10.0.0.1:5432/app')).toBe(
      'postgres://svc:***@10.0.0.1:5432',
    )

    expect(
      applyContentReplacements('a=SECRET1 b=SECRET2', [
        { start: 12, end: 19, placeholder: '{{cred:svc#api_secret}}' },
        { start: 2, end: 9, placeholder: '{{cred:svc}}' },
      ]),
    ).toBe('a={{cred:svc}} b={{cred:svc#api_secret}}')

    expect(() =>
      applyContentReplacements('short', [{ start: 0, end: 10, placeholder: '{{cred:a}}' }]),
    ).toThrow(RangeError)
    expect(() =>
      applyContentReplacements('0123456789', [
        { start: 1, end: 6, placeholder: '{{cred:a}}' },
        { start: 5, end: 8, placeholder: '{{cred:b}}' },
      ]),
    ).toThrow(RangeError)
  })

  it('preserves masked database URI in findingToSafeWarning and skips doc sample hosts with trailing punctuation', () => {
    const dbContent = [
      '## 应用数据库',
      'DATABASE_URL=postgres://appuser:TestDbPass_9921@192.0.2.24:5432/appdb，说明',
      'BACKUP_URL=postgres://readonly:BackupPass_8831@db.backup.internal/archive',
      '',
      '## 示例连接（应跳过）',
      '- (postgres://app:RealLooking99@example.com)',
      '- [postgres://app:RealLooking99@example.com]',
      '- postgres://app:RealLooking99@example.com，说明',
      '- postgres://app:RealLooking99@sub.example.com.',
    ].join('\n')

    const findings = analyzeSecretsInContent(dbContent)
    expect(findings).toHaveLength(2)

    const primary = findings[0]!
    expect(primary.fields.url).toBe('postgres://appuser:TestDbPass_9921@192.0.2.24:5432/appdb')
    expect(primary.fields.database).toBe('appdb')

    const safePrimary = findingToSafeWarning({
      ...primary,
      maskedSnippet: 'TestDbPass_9921',
    })
    expect(safePrimary.maskedSnippet).toBe('postgres://appuser:***@192.0.2.24:5432')
    expect(JSON.stringify(safePrimary)).not.toContain('TestDbPass_9921')

    // 即使行号与小节偏移，仅凭脱敏连接串也可经精确匹配与 dbHost 探针定位
    const movedContent = `前置新增说明行\n\n## 新标题\n${primary.fields.url}\n${findings[1]!.fields.url}\n`
    const relocPrimary = locateSecretWarningInContent(movedContent, {
      label: safePrimary.label,
      credentialKind: 'database',
      maskedSnippet: safePrimary.maskedSnippet,
    })
    expect(relocPrimary).not.toBeNull()
    expect(relocPrimary!.fields.host).toBe('192.0.2.24')
    expect(relocPrimary!.fields.password).toBe('TestDbPass_9921')

    const relocByHostProbe = locateSecretWarningInContent(movedContent, {
      label: '备库连接',
      credentialKind: 'database',
      maskedSnippet: 'postgres://***@db.backup.internal',
    })
    expect(relocByHostProbe).not.toBeNull()
    expect(relocByHostProbe!.fields.host).toBe('db.backup.internal')
    expect(relocByHostProbe!.fields.password).toBe('BackupPass_8831')
  })

  it('uses clean bullet and fenced-PEM block bounds for whole_block without dangling markers', () => {
    const pem = [
      '-----BEGIN OPENSSH PRIVATE KEY-----', // gitleaks:allow
      'b3BlbnNzaC1rZXktdjEAAAAACmFlczI1Ni1jdHIAAA==',
      '-----END OPENSSH PRIVATE KEY-----',
    ].join('\n')

    // 1. 多行缩进列表 login 块保留列表前缀并纯替换 {{cred:slug}}
    const loginDoc = [
      '## NAS 后台',
      '  - 管理地址：https://nas.internal:5000',
      '  - 用户名：admin',
      '  - 密码：NasAdmin!2026',
    ].join('\n')
    const [loginFinding] = analyzeSecretsInContent(loginDoc)
    expect(loginFinding!.defaultReplacementMode).toBe('whole_block')
    const loginWhole = buildCredentialReplacementPlan(loginDoc, loginFinding!, {
      slug: 'nas',
      kind: 'login',
      primaryField: 'password',
      mode: 'whole_block',
    })
    expect(loginWhole.replacements[0]!.placeholder).toBe('{{cred:nas}}')
    expect(loginWhole.replacedContent).toBe('## NAS 后台\n  - {{cred:nas}}')

    const loginSecretOnly = buildCredentialReplacementPlan(loginDoc, loginFinding!, {
      slug: 'nas',
      kind: 'login',
      primaryField: 'password',
      mode: 'secret_only',
    })
    expect(loginSecretOnly.replacedContent).toContain('  - 密码：{{cred:nas#password}}')

    // 2. 前置 SSH 列表 + 独立代码块私钥：整段替换同时吞掉围栏且保留前导列表符，不留空围栏
    const sshFencedDoc = [
      '## 跳板机',
      '- host: bastion.internal.lan',
      '- username: ops',
      '- passphrase: Bastion!Phrase99',
      '```pem',
      pem,
      '```',
      '',
      '## 后续说明',
      '常规巡检命令。',
    ].join('\n')
    const [sshFenced] = analyzeSecretsInContent(sshFencedDoc)
    expect(sshFenced!.credentialKind).toBe('ssh')
    expect(sshFenced!.defaultReplacementMode).toBe('whole_block')
    const sshWhole = buildCredentialReplacementPlan(sshFencedDoc, sshFenced!, {
      slug: 'bastion-ssh',
      kind: 'ssh',
      primaryField: 'private_key',
      mode: 'whole_block',
    })
    expect(sshWhole.replacements[0]!.placeholder).toBe('{{cred:bastion-ssh}}')
    expect(sshWhole.replacedContent).toBe(
      ['## 跳板机', '- {{cred:bastion-ssh}}', '', '## 后续说明', '常规巡检命令。'].join('\n'),
    )
    expect(sshWhole.replacedContent).not.toContain('```')

    const sshSecretOnly = buildCredentialReplacementPlan(sshFencedDoc, sshFenced!, {
      slug: 'bastion-ssh',
      kind: 'ssh',
      primaryField: 'private_key',
      mode: 'secret_only',
    })
    expect(sshSecretOnly.replacedContent).toContain('- passphrase: {{cred:bastion-ssh#passphrase}}')
    expect(sshSecretOnly.replacedContent).toContain('{{cred:bastion-ssh#private_key}}')

    // 3. 列表与围栏之间有空行时仍归并为完整块，不留空围栏
    const sshSpacedDoc = [
      '## 跳板机',
      '* host: bastion.internal.lan',
      '* username: ops',
      '',
      '```',
      pem,
      '```',
    ].join('\n')
    const [sshSpaced] = analyzeSecretsInContent(sshSpacedDoc)
    expect(sshSpaced!.defaultReplacementMode).toBe('whole_block')
    const sshSpacedWhole = buildCredentialReplacementPlan(sshSpacedDoc, sshSpaced!, {
      slug: 'bastion-ssh',
      kind: 'ssh',
      primaryField: 'private_key',
      mode: 'whole_block',
    })
    expect(sshSpacedWhole.replacedContent).toBe('## 跳板机\n* {{cred:bastion-ssh}}')

    // 4. 独立单值围栏私钥默认 secret_only，切 whole_block 时连同起止围栏一起替换
    const soloFencedPemDoc = ['## 独立私钥', '```', pem, '```'].join('\n')
    const [soloPem] = analyzeSecretsInContent(soloFencedPemDoc)
    expect(soloPem!.credentialKind).toBe('ssh')
    expect(soloPem!.defaultReplacementMode).toBe('secret_only')
    const soloPemWhole = buildCredentialReplacementPlan(soloFencedPemDoc, soloPem!, {
      slug: 'solo-ssh',
      kind: 'ssh',
      primaryField: 'private_key',
      mode: 'whole_block',
    })
    expect(soloPemWhole.replacedContent).toBe('## 独立私钥\n{{cred:solo-ssh}}')
    expect(soloPemWhole.replacedContent).not.toContain('```')

    const soloPemSecretOnly = buildCredentialReplacementPlan(soloFencedPemDoc, soloPem!, {
      slug: 'solo-ssh',
      kind: 'ssh',
      primaryField: 'private_key',
      mode: 'secret_only',
    })
    expect(soloPemSecretOnly.replacedContent).toBe(
      ['## 独立私钥', '```', '{{cred:solo-ssh#private_key}}', '```'].join('\n'),
    )

    // 5. 围栏内含其他脚本代码时不吞掉起止围栏与其他脚本行
    const scriptWithPemDoc = [
      '## 初始化脚本',
      '```bash',
      "cat <<'EOF' > ~/.ssh/id_ed25519",
      pem,
      'EOF',
      'chmod 600 ~/.ssh/id_ed25519',
      '```',
    ].join('\n')
    const [scriptPem] = analyzeSecretsInContent(scriptWithPemDoc)
    expect(scriptPem!.defaultReplacementMode).toBe('secret_only')
    const scriptPemWhole = buildCredentialReplacementPlan(scriptWithPemDoc, scriptPem!, {
      slug: 'deploy-ssh',
      kind: 'ssh',
      primaryField: 'private_key',
      mode: 'whole_block',
    })
    expect(scriptPemWhole.replacedContent).toBe(
      [
        '## 初始化脚本',
        '```bash',
        "cat <<'EOF' > ~/.ssh/id_ed25519",
        '{{cred:deploy-ssh}}',
        'EOF',
        'chmod 600 ~/.ssh/id_ed25519',
        '```',
      ].join('\n'),
    )

    // 6. 单行列表数据库连接串保持仅替换 URI 本体，不吞掉键名前缀
    const dbBulletDoc = '- 连接串：postgres://app:DbSecret99@db.internal:5432/appdb'
    const [dbBullet] = analyzeSecretsInContent(dbBulletDoc)
    expect(dbBullet!.defaultReplacementMode).toBe('whole_block')
    const dbBulletWhole = buildCredentialReplacementPlan(dbBulletDoc, dbBullet!, {
      slug: 'appdb-db',
      kind: 'database',
      primaryField: 'url',
      mode: 'whole_block',
    })
    expect(dbBulletWhole.replacedContent).toBe('- 连接串：{{cred:appdb-db}}')

    // 7. 跨双链或正文说明行时不误吞无关内容
    const linkProtectedDoc = [
      '## 跳板机',
      '- host: bastion.internal.lan',
      '- 详见 [[m-234abc]] 运维规范',
      '```pem',
      pem,
      '```',
    ].join('\n')
    const [linkProtected] = analyzeSecretsInContent(linkProtectedDoc)
    const linkProtectedWhole = buildCredentialReplacementPlan(linkProtectedDoc, linkProtected!, {
      slug: 'bastion-ssh',
      kind: 'ssh',
      primaryField: 'private_key',
      mode: 'whole_block',
    })
    expect(linkProtectedWhole.replacedContent).toContain('[[m-234abc]]')
    expect(linkProtectedWhole.replacedContent).toContain('{{cred:bastion-ssh}}')
    expect(linkProtectedWhole.replacedContent).not.toContain('```')
    // 8. 单字段数据库密码保持 secret_only，仅替换密文值仍带显式 #password；endpoint 位于 token 之后仍能整段归并
    const singleDbPwdDoc = '## 数据库\nDB_PASSWORD=SoloDbPass!2026'
    const [singleDbPwd] = analyzeSecretsInContent(singleDbPwdDoc)
    expect(singleDbPwd!.credentialKind).toBe('database')
    expect(singleDbPwd!.defaultReplacementMode).toBe('secret_only')
    const singleDbPlan = buildCredentialReplacementPlan(singleDbPwdDoc, singleDbPwd!, {
      slug: 'main-db',
      kind: 'database',
      primaryField: 'password',
      mode: 'secret_only',
    })
    expect(singleDbPlan.replacedContent).toBe('## 数据库\nDB_PASSWORD={{cred:main-db#password}}')

    const apiTokenFirstDoc = [
      '## 支付接口',
      '- API Key：sk-ant-api03-abcdef1234567890ghij',
      '- 接口地址：https://pay.internal.lan/v1',
    ].join('\n')
    const [apiTokenFirst] = analyzeSecretsInContent(apiTokenFirstDoc)
    expect(apiTokenFirst!.defaultReplacementMode).toBe('whole_block')
    const apiTokenFirstWhole = buildCredentialReplacementPlan(apiTokenFirstDoc, apiTokenFirst!, {
      slug: 'pay-api',
      kind: 'api',
      primaryField: 'token',
      mode: 'whole_block',
    })
    expect(apiTokenFirstWhole.replacedContent).toBe('## 支付接口\n- {{cred:pay-api}}')
  })

  it('supports object-model fieldNameMap, totalTargetFieldCount, and wholeBlockField without primaryField', () => {
    const apiDoc = [
      '## 部署接口',
      '- 接口地址：https://deploy.internal.lan/v1',
      '- API Key：sk-ant-api03-1234567890abcdefghij',
      '- 签名密钥：sig_live_9876543210abcdef',
    ].join('\n')
    const [apiFinding] = analyzeSecretsInContent(apiDoc)
    expect(apiFinding).toBeTruthy()

    // 单字段目标（totalTargetFieldCount=1）即使来源字段名为 token 也输出短占位符 {{cred:slug}}
    const singleTargetPlan = buildCredentialReplacementPlan(apiDoc, apiFinding!, {
      slug: 'deploy-key',
      mode: 'secret_only',
      activeFields: ['deploy_token'],
      fieldNameMap: { token: 'deploy_token' },
      totalTargetFieldCount: 1,
    })
    expect(singleTargetPlan.replacements).toHaveLength(1)
    expect(singleTargetPlan.replacements[0]!.placeholder).toBe('{{cred:deploy-key}}')
    expect(singleTargetPlan.replacedContent).toContain('API Key：{{cred:deploy-key}}')
    expect(singleTargetPlan.replacedContent).toContain('sig_live_9876543210abcdef')

    // 多字段目标（totalTargetFieldCount>=2）使用 fieldNameMap 映射自定义字段名，始终显式带 #targetField
    const multiMappedPlan = buildCredentialReplacementPlan(apiDoc, apiFinding!, {
      slug: 'deploy-svc',
      mode: 'secret_only',
      fieldNameMap: { token: 'deploy_token', api_secret: 'webhook_secret' },
      totalTargetFieldCount: 3,
    })
    expect(multiMappedPlan.replacements.map((r) => r.placeholder)).toEqual([
      '{{cred:deploy-svc#deploy_token}}',
      '{{cred:deploy-svc#webhook_secret}}',
    ])
    expect(multiMappedPlan.replacedContent).toContain('API Key：{{cred:deploy-svc#deploy_token}}')
    expect(multiMappedPlan.replacedContent).toContain(
      '签名密钥：{{cred:deploy-svc#webhook_secret}}',
    )

    // activeFields 同时兼容源字段名与映射后目标字段名
    const activeBySource = buildCredentialReplacementPlan(apiDoc, apiFinding!, {
      slug: 'deploy-svc',
      mode: 'secret_only',
      activeFields: ['api_secret'],
      fieldNameMap: { token: 'deploy_token', api_secret: 'webhook_secret' },
      totalTargetFieldCount: 2,
    })
    expect(activeBySource.replacements.map((r) => r.placeholder)).toEqual([
      '{{cred:deploy-svc#webhook_secret}}',
    ])

    // whole_block 搭配 wholeBlockField：多字段凭据指向显式 #field，单字段凭据保持短占位符
    const dbDoc = 'DATABASE_URL=postgres://svc_orders:R3alPwd99@db.prod.internal:5432/orders'
    const [dbFinding] = analyzeSecretsInContent(dbDoc)
    expect(dbFinding).toBeTruthy()

    const appendWholeMulti = buildCredentialReplacementPlan(dbDoc, dbFinding!, {
      slug: 'shared-ops',
      mode: 'whole_block',
      wholeBlockField: 'orders_url',
      totalTargetFieldCount: 2,
    })
    expect(appendWholeMulti.replacements[0]!.placeholder).toBe('{{cred:shared-ops#orders_url}}')
    expect(appendWholeMulti.replacedContent).toBe('DATABASE_URL={{cred:shared-ops#orders_url}}')

    const appendWholeSingle = buildCredentialReplacementPlan(dbDoc, dbFinding!, {
      slug: 'orders-only',
      mode: 'whole_block',
      wholeBlockField: 'orders_url',
      totalTargetFieldCount: 1,
    })
    expect(appendWholeSingle.replacements[0]!.placeholder).toBe('{{cred:orders-only}}')
    expect(appendWholeSingle.replacedContent).toBe('DATABASE_URL={{cred:orders-only}}')

    const wholeWithoutField = buildCredentialReplacementPlan(dbDoc, dbFinding!, {
      slug: 'orders-db',
      mode: 'whole_block',
      totalTargetFieldCount: 6,
    })
    expect(wholeWithoutField.replacements[0]!.placeholder).toBe('{{cred:orders-db}}')
  })
})
