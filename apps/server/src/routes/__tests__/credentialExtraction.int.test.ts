import {
  analyzeSecretsInContent,
  ApplySuggestionResponse,
  BatchApplySuggestionsResponse,
  buildCredentialReplacementPlan,
  CredentialMeta,
  EntryDetailResponse,
  ErrorResponse,
  ExtractCredentialResponse,
  findingToSafeWarning,
  ResolveCredentialsResponse,
  RevealCredentialResponse,
} from '@kioku/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { Database } from '../../db/client'
import { credentials, dreamSuggestions, entries, entryEvents } from '../../db/schema'
import { suggestionFingerprint } from '../../extraction/dream'
import {
  consoleHeaders,
  createOwnerSession,
  createTestApp,
  issueTestApiKey,
  openTestDatabase,
  resetDatabase,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'

describe.skipIf(!testDatabaseUrl)('原子凭据提取、占位符替换与建议自动变基', () => {
  let database: Database

  beforeAll(async () => {
    database = await openTestDatabase()
  })

  beforeEach(async () => {
    await resetDatabase(database)
  })

  afterAll(async () => {
    await database.close()
  })

  async function createConsoleEntry(
    app: ReturnType<typeof createTestApp>,
    cookie: string,
    payload: {
      title: string
      content: string
      realms?: string[]
      kind?: 'entry' | 'episode'
    },
  ) {
    const res = await app.request('/v1/console/entries', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify(payload),
    })
    expect(res.status).toBe(201)
    return EntryDetailResponse.parse(await res.json()).entry
  }

  it('extract_credential 创建复合 database 凭据：替换正文、继承场域、推进水位、自动应用并可经 resolve 取值', async () => {
    const app = createTestApp(database, { masterKey: testMasterKey() })
    const { cookie } = await createOwnerSession(database)
    const dbUrl = 'postgres://svc_app:DbPassSecret99@pg.prod.internal:5432/orders'
    const entry = await createConsoleEntry(app, cookie, {
      title: '生产主库连接信息',
      content: `## 数据库\n连接串：${dbUrl}\n`,
      realms: ['work'],
    })

    // 标记词条已在当前版本完成过整理，验证提取凭据时顺延水位
    await database.db
      .update(entries)
      .set({ dreamCheckedVersion: entry.version })
      .where(eq(entries.id, entry.id))

    const findings = analyzeSecretsInContent(entry.content)
    expect(findings).toHaveLength(1)
    const finding = findings[0]!
    expect(finding.credentialKind).toBe('database')
    const warning = findingToSafeWarning(finding)

    const [suggestion] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'extract_credential',
        entryIds: [entry.id],
        entryVersions: [entry.version],
        secretWarnings: [warning],
        reason: '检测到数据库明文连接串，建议转为托管凭据',
        fingerprint: suggestionFingerprint('extract_credential', [entry.id], [entry.version]),
        status: 'pending',
      })
      .returning()

    const plan = buildCredentialReplacementPlan(entry.content, finding, {
      slug: 'prod-pg-main',
      kind: 'database',
      primaryField: 'url',
      mode: 'whole_block',
    })
    expect(plan.replacements).toHaveLength(1)

    const extractRes = await app.request(`/v1/console/inbox/${suggestion!.id}/extract-credential`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        mode: 'create',
        slug: 'prod-pg-main',
        label: '生产主库 PostgreSQL',
        kind: 'database',
        primaryField: 'url',
        fields: finding.fields,
        expectedVersion: entry.version,
        replacements: plan.replacements,
        warningIndex: 0,
      }),
    })
    expect(extractRes.status).toBe(200)
    expect(extractRes.headers.get('cache-control')).toContain('no-store')
    const result = ExtractCredentialResponse.parse(await extractRes.json())
    expect(result.credential.slug).toBe('prod-pg-main')
    expect(result.credential.kind).toBe('database')
    expect(result.credential.allowedRealms).toEqual(['work'])
    expect(result.entryShortId).toBe(entry.shortId)
    expect(result.entryVersion).toBe(2)
    expect(result.replacedContent).toContain('{{cred:prod-pg-main}}')
    expect(result.replacedContent).not.toContain('DbPassSecret99')
    expect(result.autoApplied).toBe(true)
    expect(result.suggestion).toBeNull()
    expect(result.affectedSuggestionIds).toContain(suggestion!.id)

    // 核验数据库词条、水位、事件与建议状态
    const [updatedEntry] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, entry.id))
      .limit(1)
    expect(updatedEntry!.version).toBe(2)
    expect(updatedEntry!.dreamCheckedVersion).toBe(2)
    expect(updatedEntry!.content).toBe(result.replacedContent)

    const events = await database.db
      .select()
      .from(entryEvents)
      .where(eq(entryEvents.entryId, entry.id))
    const updateEv = events.find((e) => e.eventType === 'update')
    expect(updateEv?.actor).toBe('console')
    expect(updateEv?.changeSummary).toContain('prod-pg-main')

    const [updatedSuggestion] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, suggestion!.id))
      .limit(1)
    expect(updatedSuggestion!.status).toBe('applied')
    expect(updatedSuggestion!.decidedAt).not.toBeNull()
    expect(updatedSuggestion!.secretWarnings).toBeNull()

    // 凭据密文落库且可受控解密
    const [credRow] = await database.db
      .select()
      .from(credentials)
      .where(eq(credentials.id, result.credential.id))
      .limit(1)
    expect(JSON.stringify(credRow!.fieldMeta)).not.toContain('DbPassSecret99')

    const revealRes = await app.request(`/v1/console/credentials/${result.credential.id}/reveal`, {
      method: 'POST',
      headers: consoleHeaders(cookie),
    })
    expect(revealRes.status).toBe(200)
    const revealed = RevealCredentialResponse.parse(await revealRes.json())
    expect(revealed.value).toBe(dbUrl)
    expect(revealed.fields?.password).toBe('DbPassSecret99')
    expect(revealed.fields?.host).toBe('pg.prod.internal')

    // work 场域密钥可经 /v1/credentials/resolve 取值，personal 场域密钥被 fail-closed 拒绝
    const workKey = await issueTestApiKey(database, {
      allowedRealms: ['work'],
      canResolveCredentials: true,
    })
    const resolveOk = await app.request('/v1/credentials/resolve', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        refs: [{ identifier: 'prod-pg-main' }, { identifier: 'prod-pg-main', field: 'password' }],
      }),
    })
    expect(resolveOk.status).toBe(200)
    const resolved = ResolveCredentialsResponse.parse(await resolveOk.json())
    expect(resolved.values).toEqual([
      { identifier: 'prod-pg-main', field: 'value', value: dbUrl },
      { identifier: 'prod-pg-main', field: 'password', value: 'DbPassSecret99' },
    ])

    const personalKey = await issueTestApiKey(database, {
      allowedRealms: ['personal'],
      canResolveCredentials: true,
    })
    const resolveDenied = await app.request('/v1/credentials/resolve', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${personalKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ refs: [{ identifier: 'prod-pg-main' }] }),
    })
    expect(resolveDenied.status).toBe(404)
  })

  it('含两处明文的 extract_credential 提取第一处后保持 pending，提取第二处后自动 applied', async () => {
    const app = createTestApp(database, { masterKey: testMasterKey() })
    const { cookie } = await createOwnerSession(database)
    const pgUrl = 'postgres://app:FirstSecret123@db.internal:5432/main'
    const ghToken = 'ghp_1234567890abcdef1234567890abcdef1234' // gitleaks:allow
    const entry = await createConsoleEntry(app, cookie, {
      title: '服务连接与令牌',
      content: `## 数据库\n${pgUrl}\n\n## GitHub\n- token: ${ghToken}\n`,
    })

    const findings = analyzeSecretsInContent(entry.content)
    expect(findings).toHaveLength(2)
    const [suggestion] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'extract_credential',
        entryIds: [entry.id],
        entryVersions: [entry.version],
        secretWarnings: findings.map(findingToSafeWarning),
        reason: '检测到两处明文凭据',
        fingerprint: suggestionFingerprint('extract_credential', [entry.id], [entry.version]),
        status: 'pending',
      })
      .returning()

    // 提取第一处（数据库）
    const firstPlan = buildCredentialReplacementPlan(entry.content, findings[0]!, {
      slug: 'main-db',
      kind: 'database',
      primaryField: 'url',
      mode: 'whole_block',
    })
    const firstRes = await app.request(`/v1/console/inbox/${suggestion!.id}/extract-credential`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        mode: 'create',
        slug: 'main-db',
        label: '主库',
        kind: 'database',
        primaryField: 'url',
        fields: findings[0]!.fields,
        replacements: firstPlan.replacements,
        warningIndex: 0,
      }),
    })
    expect(firstRes.status).toBe(200)
    const firstData = ExtractCredentialResponse.parse(await firstRes.json())
    expect(firstData.autoApplied).toBe(false)
    expect(firstData.suggestion?.status).toBe('pending')
    expect(firstData.suggestion?.secretWarnings).toHaveLength(1)

    // 提取第二处（GitHub token）
    const remainingFindings = analyzeSecretsInContent(firstData.replacedContent!)
    expect(remainingFindings).toHaveLength(1)
    const secondPlan = buildCredentialReplacementPlan(
      firstData.replacedContent!,
      remainingFindings[0]!,
      {
        slug: 'github-pat',
        kind: 'api',
        primaryField: 'token',
        mode: 'secret_only',
      },
    )
    const secondRes = await app.request(`/v1/console/inbox/${suggestion!.id}/extract-credential`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        mode: 'create',
        slug: 'github-pat',
        label: 'GitHub PAT',
        kind: 'api',
        primaryField: 'token',
        fields: remainingFindings[0]!.fields,
        replacements: secondPlan.replacements,
        warningIndex: 0,
      }),
    })
    expect(secondRes.status).toBe(200)
    const secondData = ExtractCredentialResponse.parse(await secondRes.json())
    expect(secondData.autoApplied).toBe(true)
    expect(secondData.suggestion).toBeNull()
    expect(secondData.replacedContent).toContain('{{cred:main-db}}')
    expect(secondData.replacedContent).toContain('{{cred:github-pat#token}}')
    expect(secondData.replacedContent).not.toContain(ghToken)
  })

  it('tidy 建议中提取 login 密码（仅替换密文值）自动变基 entryVersions/proposedContent/secretWarnings，随后 apply 返回 200 且不回灌明文', async () => {
    const app = createTestApp(database, { masterKey: testMasterKey() })
    const { cookie } = await createOwnerSession(database)
    const rawPass = 'AdminPortalSecret2026!'
    const originalContent = [
      '# 运维后台登录',
      '- host: portal.ops.internal',
      '- username: ops_admin',
      `- password: ${rawPass}`,
    ].join('\n')
    const tidyProposed = [
      '## 运维后台登录',
      '- 地址：portal.ops.internal',
      '- 用户名：ops_admin',
      `- 密码：${rawPass}`,
    ].join('\n')

    const entry = await createConsoleEntry(app, cookie, {
      title: '运维后台登录',
      content: originalContent,
      realms: ['work'],
    })

    const [tidySuggestion] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'tidy',
        entryIds: [entry.id],
        entryVersions: [entry.version],
        proposedTitle: '运维后台登录信息',
        proposedContent: tidyProposed,
        secretWarnings: [
          {
            label: '运维后台密码',
            credentialKind: 'login',
            suggestedSlug: 'ops-portal',
            suggestedFields: ['url', 'username', 'password'],
            lineStart: 4,
            lineEnd: 4,
            anchorText: '密码',
            maskedSnippet: 'Ad****6!',
            source: 'llm',
          },
        ],
        reason: '规范标题与列表格式',
        fingerprint: suggestionFingerprint('tidy', [entry.id], [entry.version]),
        status: 'pending',
      })
      .returning()

    const passStart = entry.content.indexOf(rawPass)
    expect(passStart).toBeGreaterThan(0)

    const extractRes = await app.request(
      `/v1/console/inbox/${tidySuggestion!.id}/extract-credential`,
      {
        method: 'POST',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          mode: 'create',
          slug: 'ops-portal',
          label: '运维后台',
          kind: 'login',
          primaryField: 'password',
          fields: {
            url: 'https://portal.ops.internal',
            username: 'ops_admin',
            password: rawPass,
          },
          expectedVersion: entry.version,
          replacements: [
            {
              start: passStart,
              end: passStart + rawPass.length,
              placeholder: '{{cred:ops-portal#password}}',
            },
          ],
          warningIndex: 0,
        }),
      },
    )
    expect(extractRes.status).toBe(200)
    const extracted = ExtractCredentialResponse.parse(await extractRes.json())
    expect(extracted.entryVersion).toBe(2)
    expect(extracted.autoApplied).toBe(false)
    expect(extracted.replacedContent).toContain('host: portal.ops.internal')
    expect(extracted.replacedContent).toContain('username: ops_admin')
    expect(extracted.replacedContent).toContain('{{cred:ops-portal#password}}')
    expect(extracted.replacedContent).not.toContain(rawPass)
    expect(extracted.suggestion?.entryVersions).toEqual([2])
    expect(extracted.suggestion?.proposedContent).toContain('{{cred:ops-portal#password}}')
    expect(extracted.suggestion?.proposedContent).not.toContain(rawPass)
    expect(extracted.suggestion?.secretWarnings).toBeUndefined()
    expect(extracted.suggestion?.syncState).toBe('fresh')

    // 紧接着直接 apply tidy 建议：必须 200 成功（无 409 版本冲突），且不会把明文写回正文
    const applyRes = await app.request(`/v1/console/inbox/${tidySuggestion!.id}/apply`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({}),
    })
    expect(applyRes.status).toBe(200)
    const applied = ApplySuggestionResponse.parse(await applyRes.json())
    expect(applied.outcome).toBe('applied')
    expect(applied.entry?.version).toBe(3)

    const [finalEntry] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, entry.id))
      .limit(1)
    expect(finalEntry!.content).toContain('## 运维后台登录')
    expect(finalEntry!.content).toContain('{{cred:ops-portal#password}}')
    expect(finalEntry!.content).not.toContain(rawPass)
  })

  it('distill_episode 草稿中提取 api 凭据：更新 proposedContent 并清除告警，随后 apply 创建含占位符的新记忆', async () => {
    const app = createTestApp(database, { masterKey: testMasterKey() })
    const { cookie } = await createOwnerSession(database)
    const apiToken = 'sk-ant-api03-TestSecretTokenValue1234567890abcd'

    const episode = await createConsoleEntry(app, cookie, {
      title: '调试 API 会话摘要',
      content: `调用接口时使用了令牌 ${apiToken}`,
      realms: ['work'],
      kind: 'episode',
    })

    const proposedDraft = `## Anthropic 接口\n- endpoint: https://api.anthropic.com\n- token: ${apiToken}\n`
    const findings = analyzeSecretsInContent(proposedDraft)
    expect(findings).toHaveLength(1)

    const [distillSuggestion] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'distill_episode',
        entryIds: [episode.id],
        entryVersions: [episode.version],
        proposedTitle: 'Anthropic 接口配置',
        proposedContent: proposedDraft,
        secretWarnings: findings.map(findingToSafeWarning),
        reason: '从会话摘要提炼正式接口配置',
        fingerprint: suggestionFingerprint('distill_episode', [episode.id], [episode.version]),
        status: 'pending',
      })
      .returning()

    const plan = buildCredentialReplacementPlan(proposedDraft, findings[0]!, {
      slug: 'anthropic-api',
      kind: 'api',
      primaryField: 'token',
      mode: 'secret_only',
    })

    const extractRes = await app.request(
      `/v1/console/inbox/${distillSuggestion!.id}/extract-credential`,
      {
        method: 'POST',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          mode: 'create',
          slug: 'anthropic-api',
          label: 'Anthropic API',
          kind: 'api',
          primaryField: 'token',
          fields: findings[0]!.fields,
          replacements: plan.replacements,
          warningIndex: 0,
        }),
      },
    )
    expect(extractRes.status).toBe(200)
    const extracted = ExtractCredentialResponse.parse(await extractRes.json())
    expect(extracted.autoApplied).toBe(false)
    expect(extracted.credential.allowedRealms).toEqual(['work'])
    expect(extracted.replacedContent).toContain('{{cred:anthropic-api#token}}')
    expect(extracted.replacedContent).not.toContain(apiToken)
    expect(extracted.suggestion?.proposedContent).toBe(extracted.replacedContent)
    expect(extracted.suggestion?.secretWarnings).toBeUndefined()

    // 验证显式 #token 占位符可直接通过 /v1/credentials/resolve 取值
    const workKey = await issueTestApiKey(database, {
      allowedRealms: ['work'],
      canResolveCredentials: true,
    })
    const resolveTokenRes = await app.request('/v1/credentials/resolve', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        refs: [{ identifier: 'anthropic-api', field: 'token' }],
      }),
    })
    expect(resolveTokenRes.status).toBe(200)
    expect(ResolveCredentialsResponse.parse(await resolveTokenRes.json()).values).toEqual([
      { identifier: 'anthropic-api', field: 'token', value: apiToken },
    ])

    // 应用提炼建议，新创建的正式词条应包含占位符且无明文
    const applyRes = await app.request(`/v1/console/inbox/${distillSuggestion!.id}/apply`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({}),
    })
    expect(applyRes.status).toBe(200)
    const applied = ApplySuggestionResponse.parse(await applyRes.json())
    expect(applied.entry?.shortId).toBeTruthy()

    const [createdEntry] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, applied.entry!.id))
      .limit(1)
    expect(createdEntry!.content).toContain('{{cred:anthropic-api#token}}')
    expect(createdEntry!.content).not.toContain(apiToken)
  })

  it('update 模式追加字段到已有凭据，并验证 #field 占位符可经 /v1/credentials/resolve 取值', async () => {
    const app = createTestApp(database, { masterKey: testMasterKey() })
    const { cookie } = await createOwnerSession(database)

    const createCredRes = await app.request('/v1/console/credentials', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        slug: 'cloud-gateway',
        label: '云网关 API',
        kind: 'api',
        primaryField: 'token',
        fields: { token: 'gw_primary_token_111' },
        allowedRealms: ['work'],
      }),
    })
    expect(createCredRes.status).toBe(201)
    const existingCred = CredentialMeta.parse(await createCredRes.json())

    const signingSecret = 'gw_signing_secret_987654321' // gitleaks:allow
    const entry = await createConsoleEntry(app, cookie, {
      title: '云网关签名密钥',
      content: `- endpoint: https://gw.example.com\n- api_secret: ${signingSecret}\n`,
      realms: ['work'],
    })

    const secretStart = entry.content.indexOf(signingSecret)
    const extractRes = await app.request(
      `/v1/console/entries/${entry.shortId}/extract-credential`,
      {
        method: 'POST',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          mode: 'update',
          credentialId: existingCred.id,
          fields: { api_secret: signingSecret },
          replacements: [
            {
              start: secretStart,
              end: secretStart + signingSecret.length,
              placeholder: '{{cred:cloud-gateway#api_secret}}',
            },
          ],
        }),
      },
    )
    expect(extractRes.status).toBe(200)
    const extracted = ExtractCredentialResponse.parse(await extractRes.json())
    expect(extracted.credential.id).toBe(existingCred.id)
    expect(extracted.credential.allowedRealms).toEqual(['work'])
    expect(extracted.credential.fieldMeta.map((f) => f.name)).toContain('token')
    expect(extracted.credential.fieldMeta.map((f) => f.name)).toContain('api_secret')
    expect(extracted.replacedContent).toContain('{{cred:cloud-gateway#api_secret}}')

    const apiKey = await issueTestApiKey(database, {
      allowedRealms: ['work'],
      canResolveCredentials: true,
    })
    const resolveRes = await app.request('/v1/credentials/resolve', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        refs: [
          { identifier: 'cloud-gateway', field: 'token' },
          { identifier: 'cloud-gateway', field: 'api_secret' },
        ],
      }),
    })
    expect(resolveRes.status).toBe(200)
    const resolved = ResolveCredentialsResponse.parse(await resolveRes.json())
    expect(resolved.values).toEqual([
      { identifier: 'cloud-gateway', field: 'token', value: 'gw_primary_token_111' },
      { identifier: 'cloud-gateway', field: 'api_secret', value: signingSecret },
    ])
  })

  it('直接从词条提取凭据自动变基同词条待处理 update 建议（含 proposedPatch）、自动应用同词条 extract_credential，且不误升已过时建议版本', async () => {
    const app = createTestApp(database, { masterKey: testMasterKey() })
    const { cookie } = await createOwnerSession(database)
    const secretVal = 'ghp_DirectEntryTokenValue1234567890ab'
    const entry = await createConsoleEntry(app, cookie, {
      title: '发布脚本说明',
      content: `## 配置\n- token: ${secretVal}\n- region: ap-east\n`,
    })

    // 将词条升级到版本 2 以便同时测试一条已过时的版本 1 建议
    const patchRes = await app.request(`/v1/console/entries/${entry.shortId}`, {
      method: 'PATCH',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        content: `## 配置\n- token: ${secretVal}\n- region: ap-northeast\n`,
        expectedVersion: 1,
      }),
    })
    expect(patchRes.status).toBe(200)
    const v2Entry = EntryDetailResponse.parse(await patchRes.json()).entry
    expect(v2Entry.version).toBe(2)

    const [updateSug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'update',
        entryIds: [v2Entry.id],
        entryVersions: [2],
        proposedContent: `## 配置\n- token: ${secretVal}\n- region: ap-northeast\n- timeout: 30s\n`,
        proposedPatch: {
          sectionHeading: '配置',
          oldText: `- token: ${secretVal}\n- region: ap-northeast`,
          newText: `- token: ${secretVal}\n- region: ap-northeast\n- timeout: 30s`,
        },
        reason: '补充超时配置',
        fingerprint: suggestionFingerprint('update', [v2Entry.id], [2]),
        status: 'pending',
      })
      .returning()

    const findings = analyzeSecretsInContent(v2Entry.content)
    const [extractSug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'extract_credential',
        entryIds: [v2Entry.id],
        entryVersions: [2],
        secretWarnings: findings.map(findingToSafeWarning),
        reason: '检测到 GitHub Token',
        fingerprint: suggestionFingerprint('extract_credential', [v2Entry.id], [2]),
        status: 'pending',
      })
      .returning()

    const [staleTidy] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'tidy',
        entryIds: [v2Entry.id],
        entryVersions: [1],
        proposedContent: `## 配置\n- token: ${secretVal}\n- region: ap-east\n`,
        reason: '旧版规范建议',
        fingerprint: suggestionFingerprint('tidy', [v2Entry.id], [1]),
        status: 'pending',
      })
      .returning()

    const tokenStart = v2Entry.content.indexOf(secretVal)
    const extractRes = await app.request(
      `/v1/console/entries/${v2Entry.shortId}/extract-credential`,
      {
        method: 'POST',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          mode: 'create',
          slug: 'deploy-gh-token',
          label: '发布 GitHub 令牌',
          kind: 'api',
          primaryField: 'token',
          fields: { token: secretVal },
          expectedVersion: 2,
          replacements: [
            {
              start: tokenStart,
              end: tokenStart + secretVal.length,
              placeholder: '{{cred:deploy-gh-token}}',
            },
          ],
        }),
      },
    )
    expect(extractRes.status).toBe(200)
    const data = ExtractCredentialResponse.parse(await extractRes.json())
    expect(data.entryVersion).toBe(3)
    expect(data.affectedSuggestionIds).toEqual(
      expect.arrayContaining([updateSug!.id, extractSug!.id, staleTidy!.id]),
    )

    // 同词条 extract_credential 建议已自动应用
    const [afterExtractSug] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, extractSug!.id))
      .limit(1)
    expect(afterExtractSug!.status).toBe('applied')

    // 已过时的 tidy 建议保留原旧版本号 1（不伪造为 fresh），但已脱敏 proposedContent
    const [afterStale] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, staleTidy!.id))
      .limit(1)
    expect(afterStale!.entryVersions).toEqual([1])
    expect(afterStale!.proposedContent).not.toContain(secretVal)
    expect(afterStale!.proposedContent).toContain('{{cred:deploy-gh-token}}')

    // update 建议已平滑变基至版本 3 且 patch 同步替换为占位符，直接 apply 200 成功
    const [afterUpdate] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, updateSug!.id))
      .limit(1)
    expect(afterUpdate!.entryVersions).toEqual([3])
    expect(afterUpdate!.proposedPatch?.oldText).toContain('{{cred:deploy-gh-token}}')
    expect(afterUpdate!.proposedPatch?.newText).toContain('{{cred:deploy-gh-token}}')

    const applyUpdateRes = await app.request(`/v1/console/inbox/${updateSug!.id}/apply`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({}),
    })
    expect(applyUpdateRes.status).toBe(200)
    const [finalRow] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, v2Entry.id))
      .limit(1)
    expect(finalRow!.content).toContain('{{cred:deploy-gh-token}}')
    expect(finalRow!.content).toContain('timeout: 30s')
    expect(finalRow!.content).not.toContain(secretVal)
  })

  it('安全防线：缺少主密钥返回 503、占位符不匹配回滚事务、覆盖既有双链拒改、批量应用拒绝 extract_credential、直接 apply 分级处理', async () => {
    // 1) 缺少主密钥时快速返回 503 且不改动任何数据
    const noKeyApp = createTestApp(database, { masterKey: null })
    const { cookie: noKeyCookie } = await createOwnerSession(database)
    const secret = 'sk-proj-NoMasterKeyGuardToken1234567890'
    const noKeyEntry = await createConsoleEntry(noKeyApp, noKeyCookie, {
      title: '无主密钥测试',
      content: `token: ${secret}`,
    })
    const noKeyRes = await noKeyApp.request(
      `/v1/console/entries/${noKeyEntry.shortId}/extract-credential`,
      {
        method: 'POST',
        headers: consoleHeaders(noKeyCookie, true),
        body: JSON.stringify({
          mode: 'create',
          slug: 'no-key-api',
          label: 'No Key',
          kind: 'api',
          fields: { token: secret },
          replacements: [
            {
              start: noKeyEntry.content.indexOf(secret),
              end: noKeyEntry.content.length,
              placeholder: '{{cred:no-key-api}}',
            },
          ],
        }),
      },
    )
    expect(noKeyRes.status).toBe(503)
    const [unchangedNoKey] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, noKeyEntry.id))
      .limit(1)
    expect(unchangedNoKey!.version).toBe(1)
    expect(unchangedNoKey!.content).toContain(secret)

    // 2) 开启主密钥后验证占位符 slug/field 不匹配与覆盖双链时事务整体回滚
    await resetDatabase(database)
    const app = createTestApp(database, { masterKey: testMasterKey() })
    const { cookie } = await createOwnerSession(database)
    const linked = await createConsoleEntry(app, cookie, {
      title: '关联说明',
      content: '参考条目',
    })
    const apiKeySecret = 'ghp_RollbackTestSecretToken1234567890'
    const entry = await createConsoleEntry(app, cookie, {
      title: '回滚防线测试',
      content: `参见 [[${linked.shortId}]]，令牌：${apiKeySecret}`,
    })

    // slug 不一致 -> 400 且凭据表保持为空
    const badSlugRes = await app.request(
      `/v1/console/entries/${entry.shortId}/extract-credential`,
      {
        method: 'POST',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          mode: 'create',
          slug: 'real-slug',
          label: 'Real',
          kind: 'api',
          fields: { token: apiKeySecret },
          replacements: [
            {
              start: entry.content.indexOf(apiKeySecret),
              end: entry.content.length,
              placeholder: '{{cred:other-slug}}',
            },
          ],
        }),
      },
    )
    expect(badSlugRes.status).toBe(400)
    expect(ErrorResponse.parse(await badSlugRes.json()).error).toBeTruthy()
    expect(await database.db.select().from(credentials)).toHaveLength(0)

    // #field 不存在 -> 400 且事务回滚
    const badFieldRes = await app.request(
      `/v1/console/entries/${entry.shortId}/extract-credential`,
      {
        method: 'POST',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          mode: 'create',
          slug: 'real-slug',
          label: 'Real',
          kind: 'api',
          fields: { token: apiKeySecret },
          replacements: [
            {
              start: entry.content.indexOf(apiKeySecret),
              end: entry.content.length,
              placeholder: '{{cred:real-slug#nonexistent}}',
            },
          ],
        }),
      },
    )
    expect(badFieldRes.status).toBe(400)
    expect(await database.db.select().from(credentials)).toHaveLength(0)

    // 替换区间吞掉既有双链 [[m-...]] -> 400 且事务回滚
    const lostLinkRes = await app.request(
      `/v1/console/entries/${entry.shortId}/extract-credential`,
      {
        method: 'POST',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          mode: 'create',
          slug: 'real-slug',
          label: 'Real',
          kind: 'api',
          fields: { token: apiKeySecret },
          replacements: [
            {
              start: 0,
              end: entry.content.length,
              placeholder: '{{cred:real-slug}}',
            },
          ],
        }),
      },
    )
    expect(lostLinkRes.status).toBe(400)
    expect(await database.db.select().from(credentials)).toHaveLength(0)

    // 3) batch-apply 严格拒绝 extract_credential（unsafe_for_batch）
    const findings = analyzeSecretsInContent(entry.content)
    const [extractSug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'extract_credential',
        entryIds: [entry.id],
        entryVersions: [entry.version],
        secretWarnings: findings.map(findingToSafeWarning),
        reason: '发现明文凭据',
        fingerprint: suggestionFingerprint('extract_credential', [entry.id], [entry.version]),
        status: 'pending',
      })
      .returning()

    const batchRes = await app.request('/v1/console/inbox/batch-apply', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({ items: [{ id: extractSug!.id }] }),
    })
    expect(batchRes.status).toBe(200)
    const batchData = BatchApplySuggestionsResponse.parse(await batchRes.json())
    expect(batchData.failedCount).toBe(1)
    expect(batchData.results[0]?.status).toBe('failed')
    expect(batchData.results[0]?.code).toBe('unsafe_for_batch')

    // 4) 对 extract_credential 直接空 apply 返回 400；带手动编辑 content 时可应用
    const bareApplyRes = await app.request(`/v1/console/inbox/${extractSug!.id}/apply`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({}),
    })
    expect(bareApplyRes.status).toBe(400)

    const manualApplyRes = await app.request(`/v1/console/inbox/${extractSug!.id}/apply`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        content: `参见 [[${linked.shortId}]]，令牌已移至外部保险箱`,
      }),
    })
    expect(manualApplyRes.status).toBe(200)
    const manualApplied = ApplySuggestionResponse.parse(await manualApplyRes.json())
    expect(manualApplied.outcome).toBe('applied')
    expect(manualApplied.entry?.version).toBe(2)

    // 5) 另一条已无明文的 extract_credential 建议空 apply 返回 already_satisfied
    const [satisfiedSug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'extract_credential',
        entryIds: [entry.id],
        entryVersions: [2],
        secretWarnings: findings.map(findingToSafeWarning),
        reason: '已手工清理的旧告警',
        fingerprint: suggestionFingerprint('extract_credential', [entry.id], [2]),
        status: 'pending',
      })
      .returning()
    const satisfiedRes = await app.request(`/v1/console/inbox/${satisfiedSug!.id}/apply`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({}),
    })
    expect(satisfiedRes.status).toBe(200)
    const satisfied = ApplySuggestionResponse.parse(await satisfiedRes.json())
    expect(satisfied.outcome).toBe('already_satisfied')
    expect(satisfied.entry?.version).toBe(2)
  })

  it('merge_duplicates 支持 targetShortId 定向提取并变基对应版本，非法目标/冲突版本/重名 slug 均原子回滚', async () => {
    const enqueuedEmbeds: string[] = []
    const app = createTestApp(database, {
      masterKey: testMasterKey(),
      jobs: {
        enqueueEmbed: (id: string) => enqueuedEmbeds.push(id),
      } as never,
    })
    const { cookie } = await createOwnerSession(database)
    const tokenB = 'sk-proj-MergeDuplicateSecretToken12345678'

    const keepEntry = await createConsoleEntry(app, cookie, {
      title: '服务说明主稿',
      content: '基础部署流程与端口配置',
      realms: ['work'],
    })
    const dupEntry = await createConsoleEntry(app, cookie, {
      title: '服务说明补充稿',
      content: `补充密钥：${tokenB}`,
      realms: ['work'],
    })
    const unrelatedEntry = await createConsoleEntry(app, cookie, {
      title: '无关条目',
      content: '其他信息',
      realms: ['work'],
    })

    const findings = analyzeSecretsInContent(dupEntry.content)
    expect(findings).toHaveLength(1)

    const [mergeSug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'merge_duplicates',
        entryIds: [keepEntry.id, dupEntry.id],
        entryVersions: [keepEntry.version, dupEntry.version],
        keepId: keepEntry.id,
        proposedTitle: '服务说明主稿',
        proposedContent: `基础部署流程与端口配置\n\n补充密钥：${tokenB}`,
        secretWarnings: findings.map(findingToSafeWarning),
        reason: '两条记录主题重复，建议合并',
        fingerprint: suggestionFingerprint(
          'merge_duplicates',
          [keepEntry.id, dupEntry.id],
          [keepEntry.version, dupEntry.version],
        ),
        status: 'pending',
      })
      .returning()

    const tokenStart = dupEntry.content.indexOf(tokenB)

    // 指向不属于该建议的 targetShortId -> 400
    const wrongTargetRes = await app.request(
      `/v1/console/inbox/${mergeSug!.id}/extract-credential`,
      {
        method: 'POST',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          mode: 'create',
          slug: 'merge-svc-api',
          label: 'Merge Svc API',
          kind: 'api',
          fields: { token: tokenB },
          targetShortId: unrelatedEntry.shortId,
          replacements: [{ start: 0, end: 2, placeholder: '{{cred:merge-svc-api}}' }],
        }),
      },
    )
    expect(wrongTargetRes.status).toBe(400)

    // 传入过期 expectedVersion -> 409 version_conflict 且无副作用
    const staleVerRes = await app.request(`/v1/console/inbox/${mergeSug!.id}/extract-credential`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        mode: 'create',
        slug: 'merge-svc-api',
        label: 'Merge Svc API',
        kind: 'api',
        fields: { token: tokenB },
        targetShortId: dupEntry.shortId,
        expectedVersion: 99,
        replacements: [
          {
            start: tokenStart,
            end: tokenStart + tokenB.length,
            placeholder: '{{cred:merge-svc-api}}',
          },
        ],
      }),
    })
    expect(staleVerRes.status).toBe(409)
    expect(ErrorResponse.parse(await staleVerRes.json()).code).toBe('version_conflict')
    expect(await database.db.select().from(credentials)).toHaveLength(0)

    // 定向提取 dupEntry 中的明文 -> 成功并只推进 dupEntry 对应索引版本号
    const okRes = await app.request(`/v1/console/inbox/${mergeSug!.id}/extract-credential`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        mode: 'create',
        slug: 'merge-svc-api',
        label: 'Merge Svc API',
        kind: 'api',
        fields: { token: tokenB },
        targetShortId: dupEntry.shortId,
        expectedVersion: dupEntry.version,
        replacements: [
          {
            start: tokenStart,
            end: tokenStart + tokenB.length,
            placeholder: '{{cred:merge-svc-api}}',
          },
        ],
        warningIndex: 0,
      }),
    })
    expect(okRes.status).toBe(200)
    const extracted = ExtractCredentialResponse.parse(await okRes.json())
    expect(extracted.entryShortId).toBe(dupEntry.shortId)
    expect(extracted.entryVersion).toBe(2)
    expect(extracted.suggestion?.entryVersions).toEqual([1, 2])
    expect(extracted.suggestion?.proposedContent).toContain('{{cred:merge-svc-api}}')
    expect(extracted.suggestion?.proposedContent).not.toContain(tokenB)
    expect(extracted.suggestion?.secretWarnings).toBeUndefined()
    expect(enqueuedEmbeds).toContain(dupEntry.id)

    // 重名 slug 再次创建 -> 409 且词条版本保持不变
    const dupSlugRes = await app.request(
      `/v1/console/entries/${keepEntry.shortId}/extract-credential`,
      {
        method: 'POST',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          mode: 'create',
          slug: 'merge-svc-api',
          label: 'Dup',
          kind: 'api',
          fields: { token: 'another_secret_token_val' },
          replacements: [{ start: 0, end: 2, placeholder: '{{cred:merge-svc-api}}' }],
        }),
      },
    )
    expect(dupSlugRes.status).toBe(409)
    const [keepAfterFail] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, keepEntry.id))
      .limit(1)
    expect(keepAfterFail!.version).toBe(1)

    // 随后直接 apply merge_duplicates 建议：200 成功且保留占位符、不含明文
    const applyMergeRes = await app.request(`/v1/console/inbox/${mergeSug!.id}/apply`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({}),
    })
    expect(applyMergeRes.status).toBe(200)
    const [mergedKeep] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, keepEntry.id))
      .limit(1)
    expect(mergedKeep!.content).toContain('{{cred:merge-svc-api}}')
    expect(mergedKeep!.content).not.toContain(tokenB)

    // 已处理的建议再次提取 -> 409 suggestion_already_decided
    const decidedRes = await app.request(`/v1/console/inbox/${mergeSug!.id}/extract-credential`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        mode: 'create',
        slug: 'after-decided-slug',
        label: 'After',
        kind: 'api',
        fields: { token: 'some_token_val' },
        replacements: [{ start: 0, end: 2, placeholder: '{{cred:after-decided-slug}}' }],
      }),
    })
    expect(decidedRes.status).toBe(409)
    expect(ErrorResponse.parse(await decidedRes.json()).code).toBe('suggestion_already_decided')
  })

  it('兄弟 tidy 建议改写格式导致无法精确替换时绝不推进版本号，防止 apply 静默回灌明文', async () => {
    const app = createTestApp(database, { masterKey: testMasterKey() })
    const { cookie } = await createOwnerSession(database)
    const rawPass = 'ReformattedSecret2026!'
    const originalBlock = `- username: ops_admin\n- password: ${rawPass}`
    const entry = await createConsoleEntry(app, cookie, {
      title: '后台账号记录',
      content: `## 登录\n${originalBlock}\n`,
      realms: ['work'],
    })

    // 兄弟 tidy 建议将列表重排为星号与中文键名，使整块 originalSlice 无法匹配
    const [siblingTidy] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'tidy',
        entryIds: [entry.id],
        entryVersions: [entry.version],
        proposedTitle: '后台账号规范',
        proposedContent: `## 登录\n* 用户名：ops_admin\n* 密码：${rawPass}\n`,
        reason: '统一列表格式',
        fingerprint: suggestionFingerprint('tidy', [entry.id], [entry.version]),
        status: 'pending',
      })
      .returning()

    const blockStart = entry.content.indexOf(originalBlock)
    const extractRes = await app.request(
      `/v1/console/entries/${entry.shortId}/extract-credential`,
      {
        method: 'POST',
        headers: consoleHeaders(cookie, true),
        body: JSON.stringify({
          mode: 'create',
          slug: 'ops-admin-login',
          label: '后台管理员',
          kind: 'login',
          primaryField: 'password',
          fields: { username: 'ops_admin', password: rawPass },
          expectedVersion: entry.version,
          replacements: [
            {
              start: blockStart,
              end: blockStart + originalBlock.length,
              placeholder: '{{cred:ops-admin-login}}',
            },
          ],
        }),
      },
    )
    expect(extractRes.status).toBe(200)
    const extracted = ExtractCredentialResponse.parse(await extractRes.json())
    expect(extracted.entryVersion).toBe(2)
    expect(extracted.replacedContent).toContain('{{cred:ops-admin-login}}')
    expect(extracted.replacedContent).not.toContain(rawPass)

    // 兄弟 tidy 未被安全变基，entryVersions 必须保持原版本 [1]
    const [afterTidy] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, siblingTidy!.id))
      .limit(1)
    expect(afterTidy!.entryVersions).toEqual([1])

    // 应用该兄弟 tidy 必须返回 409 version_conflict，正文保留占位符且无明文回灌
    const applyRes = await app.request(`/v1/console/inbox/${siblingTidy!.id}/apply`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({}),
    })
    expect(applyRes.status).toBe(409)
    expect(ErrorResponse.parse(await applyRes.json()).code).toBe('version_conflict')

    const [entryAfter] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, entry.id))
      .limit(1)
    expect(entryAfter!.content).toContain('{{cred:ops-admin-login}}')
    expect(entryAfter!.content).not.toContain(rawPass)
  })

  it('仅含 LLM 告警的 extract_credential 在手动清除明文后 apply 返回 already_satisfied，英文环境下刷新残余告警不回退中文', async () => {
    const app = createTestApp(database, { masterKey: testMasterKey() })
    const { cookie } = await createOwnerSession(database)
    const llmSecret = 'CustomInternalPass8899'
    const llmEntry = await createConsoleEntry(app, cookie, {
      title: '内网口令备忘',
      content: `## 运维\n- 生产环境临时口令是 ${llmSecret}\n`,
    })

    const [llmOnlySug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'extract_credential',
        entryIds: [llmEntry.id],
        entryVersions: [llmEntry.version],
        secretWarnings: [
          {
            label: '运维临时口令',
            credentialKind: 'secret',
            location: '## 运维',
            lineStart: 2,
            lineEnd: 2,
            anchorText: '临时口令',
            maskedSnippet: 'Cus***',
            source: 'llm',
          },
        ],
        reason: '检测到疑似临时口令',
        fingerprint: suggestionFingerprint('extract_credential', [llmEntry.id], [llmEntry.version]),
        status: 'pending',
      })
      .returning()

    // 正文仍含明文时直接空 apply 仍返回 400
    const blockedRes = await app.request(`/v1/console/inbox/${llmOnlySug!.id}/apply`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({}),
    })
    expect(blockedRes.status).toBe(400)

    // 手动编辑清除明文后，直接 apply 与 syncState 一致返回 200 already_satisfied
    const editRes = await app.request(`/v1/console/entries/${llmEntry.shortId}`, {
      method: 'PATCH',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        content: '## 运维\n- 生产环境临时口令已移交密码管理器\n',
        expectedVersion: llmEntry.version,
      }),
    })
    expect(editRes.status).toBe(200)

    const satisfiedRes = await app.request(`/v1/console/inbox/${llmOnlySug!.id}/apply`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({}),
    })
    expect(satisfiedRes.status).toBe(200)
    const satisfied = ApplySuggestionResponse.parse(await satisfiedRes.json())
    expect(satisfied.outcome).toBe('already_satisfied')

    // 英文环境下提取多处明文中的第一处，刷新后的残余告警标题须保持英文而非回退简体中文
    const pgUrl = 'postgres://app:FirstSecret123@db.internal:5432/main'
    const ghToken = 'ghp_1234567890abcdef1234567890abcdef1234' // gitleaks:allow
    const multiEntry = await createConsoleEntry(app, cookie, {
      title: 'Multi-secret English check',
      content: `## DB\n${pgUrl}\n\n## GitHub\n- token: ${ghToken}\n`,
    })
    const findings = analyzeSecretsInContent(multiEntry.content)
    expect(findings).toHaveLength(2)
    const [multiSug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'extract_credential',
        entryIds: [multiEntry.id],
        entryVersions: [multiEntry.version],
        secretWarnings: [
          { ...findingToSafeWarning(findings[0]!), label: 'Database connection URL' },
          { ...findingToSafeWarning(findings[1]!), label: 'Token' },
        ],
        reason: 'Detected 2 plaintext secrets',
        fingerprint: suggestionFingerprint(
          'extract_credential',
          [multiEntry.id],
          [multiEntry.version],
        ),
        status: 'pending',
      })
      .returning()

    const firstPlan = buildCredentialReplacementPlan(multiEntry.content, findings[0]!, {
      slug: 'en-main-db',
      kind: 'database',
      primaryField: 'url',
      mode: 'whole_block',
    })
    const enExtractRes = await app.request(`/v1/console/inbox/${multiSug!.id}/extract-credential`, {
      method: 'POST',
      headers: { ...consoleHeaders(cookie, true), 'accept-language': 'en-US' },
      body: JSON.stringify({
        mode: 'create',
        slug: 'en-main-db',
        label: 'Main DB',
        kind: 'database',
        primaryField: 'url',
        fields: findings[0]!.fields,
        replacements: firstPlan.replacements,
        warningIndex: 0,
      }),
    })
    expect(enExtractRes.status).toBe(200)
    const enData = ExtractCredentialResponse.parse(await enExtractRes.json())
    expect(enData.autoApplied).toBe(false)
    expect(enData.suggestion?.secretWarnings).toHaveLength(1)
    expect(enData.suggestion?.secretWarnings?.[0]?.label).toBe('GitHub token')
    expect(enData.suggestion?.secretWarnings?.[0]?.label).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('省略 kind 与 primaryField 按 KV 对象模型提取单字段/多字段凭据并严格校验占位符', async () => {
    const app = createTestApp(database, { masterKey: testMasterKey() })
    const { cookie } = await createOwnerSession(database)
    const soloSecret = 'ghp_KvSingleObjectSecret1234567890abcdef' // gitleaks:allow
    const entry = await createConsoleEntry(app, cookie, {
      title: 'KV 对象模型提取验证',
      content: `## 单值令牌\n- token: ${soloSecret}\n`,
      realms: ['work'],
    })

    const [finding] = analyzeSecretsInContent(entry.content)
    expect(finding).toBeTruthy()
    const singlePlan = buildCredentialReplacementPlan(entry.content, finding!, {
      slug: 'kv-gh-pat',
      mode: 'secret_only',
      fieldNameMap: { token: 'deploy_token' },
      totalTargetFieldCount: 1,
    })
    expect(singlePlan.replacements[0]!.placeholder).toBe('{{cred:kv-gh-pat}}')

    // 省略 kind 和 primaryField 从词条提取单字段自定义键名凭据
    const singleRes = await app.request(`/v1/console/entries/${entry.shortId}/extract-credential`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        mode: 'create',
        slug: 'kv-gh-pat',
        label: 'GitHub 发布令牌',
        fields: { deploy_token: soloSecret },
        fieldMeta: [{ name: 'deploy_token', secret: true }],
        expectedVersion: entry.version,
        replacements: singlePlan.replacements,
      }),
    })
    expect(singleRes.status).toBe(200)
    const singleData = ExtractCredentialResponse.parse(await singleRes.json())
    expect(singleData.credential.primaryField).toBe('deploy_token')
    expect(singleData.replacedContent).toContain('{{cred:kv-gh-pat}}')
    expect(singleData.replacedContent).not.toContain(soloSecret)

    // 多字段对象在建议中省略 kind/primaryField 提取，并验证显式 #custom_field 占位符与缺字段拦截
    const multiSecret = 'sk-ant-api03-KvMultiObjectSecret1234567890'
    const multiEntry = await createConsoleEntry(app, cookie, {
      title: '多字段 KV 提取',
      content: `## 网关\n- 接口地址：https://gw.internal.lan/v1\n- API Key：${multiSecret}\n`,
      realms: ['work'],
    })
    const [multiFinding] = analyzeSecretsInContent(multiEntry.content)
    expect(multiFinding).toBeTruthy()
    const [sug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'extract_credential',
        entryIds: [multiEntry.id],
        entryVersions: [multiEntry.version],
        secretWarnings: [findingToSafeWarning(multiFinding!)],
        reason: '检测到网关明文令牌',
        fingerprint: suggestionFingerprint(
          'extract_credential',
          [multiEntry.id],
          [multiEntry.version],
        ),
        status: 'pending',
      })
      .returning()

    const badFieldStart = multiEntry.content.indexOf(multiSecret)
    const badRes = await app.request(`/v1/console/inbox/${sug!.id}/extract-credential`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        mode: 'create',
        slug: 'kv-gateway',
        label: '内网网关',
        fields: {
          endpoint_url: 'https://gw.internal.lan/v1',
          deploy_token: multiSecret,
        },
        fieldMeta: [
          { name: 'endpoint_url', secret: false },
          { name: 'deploy_token', secret: true },
        ],
        replacements: [
          {
            start: badFieldStart,
            end: badFieldStart + multiSecret.length,
            placeholder: '{{cred:kv-gateway#token}}',
          },
        ],
      }),
    })
    expect(badRes.status).toBe(400)

    const multiPlan = buildCredentialReplacementPlan(multiEntry.content, multiFinding!, {
      slug: 'kv-gateway',
      mode: 'secret_only',
      fieldNameMap: { token: 'deploy_token' },
      totalTargetFieldCount: 2,
    })
    expect(multiPlan.replacements[0]!.placeholder).toBe('{{cred:kv-gateway#deploy_token}}')

    const multiRes = await app.request(`/v1/console/inbox/${sug!.id}/extract-credential`, {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        mode: 'create',
        slug: 'kv-gateway',
        label: '内网网关',
        fields: {
          endpoint_url: 'https://gw.internal.lan/v1',
          deploy_token: multiSecret,
        },
        fieldMeta: [
          { name: 'endpoint_url', secret: false },
          { name: 'deploy_token', secret: true },
        ],
        expectedVersion: multiEntry.version,
        replacements: multiPlan.replacements,
        warningIndex: 0,
      }),
    })
    expect(multiRes.status).toBe(200)
    const multiData = ExtractCredentialResponse.parse(await multiRes.json())
    expect(multiData.credential.primaryField).toBe('deploy_token')
    expect(multiData.autoApplied).toBe(true)
    expect(multiData.replacedContent).toContain('{{cred:kv-gateway#deploy_token}}')
    expect(multiData.replacedContent).not.toContain(multiSecret)

    const workKey = await issueTestApiKey(database, {
      allowedRealms: ['work'],
      canResolveCredentials: true,
    })
    const resolveRes = await app.request('/v1/credentials/resolve', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        refs: [{ identifier: 'kv-gh-pat' }, { identifier: 'kv-gateway', field: 'deploy_token' }],
      }),
    })
    expect(resolveRes.status).toBe(200)
    expect(ResolveCredentialsResponse.parse(await resolveRes.json()).values).toEqual([
      { identifier: 'kv-gh-pat', field: 'value', value: soloSecret },
      { identifier: 'kv-gateway', field: 'deploy_token', value: multiSecret },
    ])
  })
})
