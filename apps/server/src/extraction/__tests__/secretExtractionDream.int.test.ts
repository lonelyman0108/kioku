import { InboxResponse } from '@kioku/contracts'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { dreamSuggestions, entries } from '../../db/schema'
import { EntryService } from '../../memory/service'
import { loadTidyCheckedVersions, markTidyCheckedVersion } from '../../models/store'
import {
  entryInput,
  openTestDatabase,
  resetDatabase,
  saveTestModelEndpoint,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { startFakeOpenAi, type FakeOpenAiServer } from '../../testing/fakeOpenAi'
import { loadInbox, runDream } from '../dream'

const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

describe.skipIf(!testDatabaseUrl)('凭据明文扫描与 extract_credential 整理建议集成闭环', () => {
  let database: Database
  let fakeAi: FakeOpenAiServer

  beforeAll(async () => {
    database = await openTestDatabase()
    fakeAi = await startFakeOpenAi()
  })

  beforeEach(async () => {
    await resetDatabase(database)
  })

  afterAll(async () => {
    await fakeAi.close()
    await database.close()
  })

  async function setupChatModel() {
    const masterKey = testMasterKey()
    await saveTestModelEndpoint(database.db, masterKey, 'chat_llm', {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-chat',
      apiKey: 'sk-chat',
      enabled: true,
    })
    return masterKey
  }

  function createService() {
    const creds = new CredentialService(database.db, testMasterKey())
    return new EntryService(database.db, null, creds, null)
  }

  it('tidy 模式对无结构问题但含明文凭据的记忆发出独立 extract_credential，并支持同目标更新与版本演进重建', async () => {
    const masterKey = await setupChatModel()
    const entrySvc = createService()
    const rawDbPwd = 'ProdSecretPass9876'
    const rawDbUrl = `postgres://appuser:${rawDbPwd}@db.orders.internal:5432/orders`

    // 结构完全干净（无脏标题、有概要和召回时机），但正文含明文数据库连接串
    const created = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '订单库连接配置',
        summary: '记录订单服务生产数据库连接方式。',
        disclosure: '排查订单库连接时查阅',
        content: `## 生产环境\nDATABASE_URL=${rawDbUrl}`,
        realms: ['work'],
        topics: ['database'],
      }),
    )

    fakeAi.setChatHandler(() => JSON.stringify({ needed: false }))
    const firstRun = await runDream(database.db, masterKey, {
      runId: 'tidy-secret-only-run',
      trigger: 'manual',
      mode: 'tidy',
    })
    expect(firstRun.outcome).toBe('ok')
    expect(firstRun.considered).toBe(1)
    expect(firstRun.suggested).toBe(1)

    const inbox = InboxResponse.parse(await loadInbox(database.db))
    expect(inbox.items).toHaveLength(1)
    const sug = inbox.items[0]!
    expect(sug.kind).toBe('extract_credential')
    expect(sug.syncState).toBe('fresh')
    expect(sug.secretWarnings?.length).toBe(1)
    expect(sug.secretWarnings?.[0]).toMatchObject({
      credentialKind: 'database',
      lineStart: 2,
      lineEnd: 2,
      source: 'deterministic',
    })
    expect(JSON.stringify(sug.secretWarnings)).not.toContain(rawDbPwd)
    expect(sug.reason).not.toContain(rawDbPwd)

    // 同一版本且无变更再次运行 tidy，不再重复调用或产生重复卡
    const repeatRun = await runDream(database.db, masterKey, {
      runId: 'tidy-secret-repeat-run',
      trigger: 'manual',
      mode: 'tidy',
    })
    expect(repeatRun.outcome).toBe('skipped')

    // 驳回后，同一版本不再重新弹出；编辑词条递增版本并写入新明文密钥后，应重建新 extract_credential
    await database.db
      .update(dreamSuggestions)
      .set({ status: 'rejected', decidedAt: new Date() })
      .where(eq(dreamSuggestions.id, sug.id))

    const rawNewToken = ['ghp', '1234567890abcdef1234567890abcdef'].join('_')
    await entrySvc.update(consoleScope, created.entry.shortId, {
      content: `## 生产环境\nDATABASE_URL={{cred:orders-db}}\nGITHUB_TOKEN=${rawNewToken}`,
    })

    const nextRun = await runDream(database.db, masterKey, {
      runId: 'tidy-secret-next-version',
      trigger: 'manual',
      mode: 'tidy',
    })
    expect(nextRun.outcome).toBe('ok')
    expect(nextRun.suggested).toBe(1)

    const pendingAfter = await database.db
      .select()
      .from(dreamSuggestions)
      .where(
        and(
          eq(dreamSuggestions.kind, 'extract_credential'),
          eq(dreamSuggestions.status, 'pending'),
        ),
      )
    expect(pendingAfter).toHaveLength(1)
    expect(pendingAfter[0]?.entryVersions).toEqual([2])
    expect(pendingAfter[0]?.secretWarnings?.[0]?.credentialKind).toBe('api')
    expect(JSON.stringify(pendingAfter)).not.toContain(rawNewToken)
  })

  it('standard 模式：无建议时生成独立 extract_credential，有内容更新建议时合并结构化告警且不重复建卡', async () => {
    const masterKey = await setupChatModel()
    const entrySvc = createService()
    const rawTokenA = ['sk', 'proj', '11112222333344445555abcdef'].join('-')
    const rawTokenB = ['kioku', 'AlphaBetaGammaDelta998877'].join('_')

    const entryA = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '推理接口配置',
        summary: '模型接口密钥配置。',
        content: `## 接口\nOPENAI_API_KEY=${rawTokenA}`,
        realms: ['work'],
      }),
    )
    const entryB = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '同步脚本说明',
        summary: '自动同步记忆脚本。',
        content: `## 脚本\nKIOKU_TOKEN=${rawTokenB}`,
        realms: ['work'],
      }),
    )

    // 仅对 entryB 返回 update 建议，不对 entryA 返回任何建议
    fakeAi.setChatHandler(() =>
      JSON.stringify({
        suggestions: [
          {
            kind: 'update',
            target_short_ids: [entryB.entry.shortId],
            content: `## 脚本\n每日同步使用：\nKIOKU_TOKEN=${rawTokenB}`,
            reason: '补充同步执行周期说明',
            secret_warnings: [
              {
                label: 'Kioku 同步令牌',
                credential_kind: 'api',
                suggested_slug: 'sync-kioku-token',
                location: '## 脚本',
                line_start: 3,
                line_end: 3,
                anchor_text: 'KIOKU_TOKEN=',
                masked_snippet: 'kio***',
              },
            ],
          },
        ],
      }),
    )

    const res = await runDream(database.db, masterKey, {
      runId: 'standard-secret-merge',
      trigger: 'manual',
      mode: 'standard',
    })
    expect(res.outcome).toBe('ok')
    expect(res.suggested).toBe(2)

    const pending = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.status, 'pending'))
    expect(pending).toHaveLength(2)

    const forA = pending.find((s) => s.entryIds[0] === entryA.entry.id)
    const forB = pending.find((s) => s.entryIds[0] === entryB.entry.id)
    expect(forA?.kind).toBe('extract_credential')
    expect(forA?.secretWarnings?.[0]?.credentialKind).toBe('api')
    expect(forA?.secretWarnings?.[0]?.source).toBe('deterministic')

    expect(forB?.kind).toBe('update')
    expect(forB?.secretWarnings?.length).toBe(1)
    expect(forB?.secretWarnings?.[0]?.source).toBe('deterministic')
    expect(JSON.stringify(forA)).not.toContain(rawTokenA)
    expect(JSON.stringify(forB?.secretWarnings)).not.toContain(rawTokenB)
    expect(forB?.reason).not.toContain(rawTokenB)
  })

  it('cross_memory 模式对无聚类/补链任务的孤立含密文记忆也通过零模型确定性扫描产出 extract_credential', async () => {
    const masterKey = await setupChatModel()
    const entrySvc = createService()
    const rawToken = ['ghp', 'abcdef1234567890abcdef1234567890'].join('_')

    const solo = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '发布凭据备忘',
        summary: '单条孤立记忆。',
        content: `## 发布\nGITHUB_TOKEN=${rawToken}`,
        realms: ['work'],
      }),
    )

    let llmCalls = 0
    fakeAi.setChatHandler(() => {
      llmCalls++
      return JSON.stringify({ suggestions: [] })
    })

    const res = await runDream(database.db, masterKey, {
      runId: 'cross-secret-solo',
      trigger: 'manual',
      mode: 'cross_memory',
      scope: 'full_corpus',
    })
    expect(res.outcome).toBe('ok')
    expect(res.suggested).toBe(1)
    expect(llmCalls).toBe(0)

    const [createdSug] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.status, 'pending'))
    expect(createdSug?.kind).toBe('extract_credential')
    expect(createdSug?.entryIds).toEqual([solo.entry.id])
    expect(createdSug?.secretWarnings?.[0]?.credentialKind).toBe('api')
    expect(JSON.stringify(createdSug)).not.toContain(rawToken)
  })

  it('applyHygieneSweep 仅执行结构清洗并顺延水位，不对正文运行明文凭据扫描或生成 extract_credential', async () => {
    const entrySvc = createService()
    const rawPwd = 'SweepSecretPwd8899'
    const rawUrl = `postgres://admin:${rawPwd}@db.prod.internal:5432/main`
    const rawCleanSecret = ['sk', 'proj', '99998888777766665555abcdef'].join('-')

    const dirtyWithSecret = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '主库运维说明',
        summary: '记录主库运维参数。',
        content: `# 主库运维说明\n\n连接地址：${rawUrl}`,
      }),
    )
    await entrySvc.create(
      consoleScope,
      entryInput({
        title: '接口调用凭据',
        summary: '无排版问题但含明文密钥。',
        content: `## 接口\nOPENAI_API_KEY=${rawCleanSecret}`,
      }),
    )

    await database.db
      .update(entries)
      .set({ dreamCheckedVersion: 1 })
      .where(eq(entries.id, dirtyWithSecret.entry.id))
    await markTidyCheckedVersion(database.db, dirtyWithSecret.entry.id, 1)

    const sweepRes = await entrySvc.applyHygieneSweep()
    expect(sweepRes.applied).toBe(1)
    expect(sweepRes.appliedShortIds).toEqual([dirtyWithSecret.entry.shortId])

    // 零 LLM 结构检查按原样推进整理水位，不附带正则明文凭据扫描
    const [updatedDirty] = await database.db
      .select({ version: entries.version, dreamCheckedVersion: entries.dreamCheckedVersion })
      .from(entries)
      .where(eq(entries.id, dirtyWithSecret.entry.id))
    expect(updatedDirty).toEqual({ version: 2, dreamCheckedVersion: 2 })
    expect((await loadTidyCheckedVersions(database.db))[dirtyWithSecret.entry.id]).toBe(2)

    // 不得产出任何 extract_credential 建议
    const pending = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.kind, 'extract_credential'))
    expect(pending).toHaveLength(0)
  })
})
