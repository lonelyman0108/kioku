import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import {
  ModelCallLogDetail,
  ModelCallLogListResponse,
  ModelUsageConfigResponse,
  ModelUsageOverviewResponse,
  ModelUsageTimeseriesResponse,
  PurgeModelUsageResponse,
} from '@kioku/contracts'
import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { entries, modelCallLogs, modelUsageDaily, settings } from '../../db/schema'
import { cleanupExpired } from '../../jobs/cleanup'
import { EntryService } from '../../memory/service'
import type { ModelCallTelemetryEvent } from '../../models/client'
import { ModelCallRecorder } from '../../models/telemetry'
import {
  consoleHeaders,
  createOwnerSession,
  createTestApp,
  databaseNow,
  entryInput,
  openTestDatabase,
  resetDatabase,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { exportTransferBundle } from '../../transfer/service'

function makeTelemetry(overrides: Partial<ModelCallTelemetryEvent> = {}): ModelCallTelemetryEvent {
  return {
    modelKind: 'chat_llm',
    context: { purpose: 'dream_standard', triggerSource: 'console' },
    taskKind: 'organize',
    baseUrl: `https://api.example.com/v1?api_key=${'sk-'}${'secret1234567890'}`,
    requestedModel: 'gpt-4o-mini',
    responseModel: 'gpt-4o-mini-2024-07-18',
    upstreamRequestId: 'req-alpha',
    reasoningEffort: 'medium',
    reasoningFallback: false,
    isStream: true,
    status: 'ok',
    httpStatus: 200,
    errorCategory: null,
    errorMessage: null,
    attemptCount: 1,
    retryAttempts: null,
    durationMs: 1_200,
    ttftMs: 180,
    finishReason: 'stop',
    usageStatus: 'reported',
    promptTokens: 1_000,
    completionTokens: 400,
    totalTokens: 1_400,
    cachedPromptTokens: 250,
    cacheWriteTokens: 50,
    reasoningTokens: 100,
    inputCount: 2,
    inputChars: 2_000,
    outputChars: 600,
    buildPreview: () => ({
      input: '[user] 请整理 Bearer secret-token-12345678 与 sk-proj-abcdef1234567890',
      output: '{"suggestions":[]}',
    }),
    ...overrides,
  }
}

describe.skipIf(!testDatabaseUrl)('模型调用日志与用量统计接口集成测试', () => {
  let database: Database
  let cookie: string
  let recorder: ModelCallRecorder
  let app: ReturnType<typeof createTestApp>
  let masterKey = testMasterKey()
  const servers: Server[] = []

  beforeAll(async () => {
    database = await openTestDatabase()
  })

  beforeEach(async () => {
    await resetDatabase(database)
    masterKey = testMasterKey()
    const owner = await createOwnerSession(database)
    cookie = owner.cookie
    recorder = new ModelCallRecorder(database.db, {
      batchSize: 50,
      flushIntervalMs: 60_000,
    })
    app = createTestApp(database, { masterKey, modelCallRecorder: recorder })
  })

  afterEach(async () => {
    await recorder.stop()
    while (servers.length) {
      const srv = servers.pop()!
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  })

  afterAll(async () => {
    await database.close()
  })

  it('未登录访问全部调用与用量端点均返回 401', async () => {
    for (const [method, path] of [
      ['GET', '/v1/console/models/usage/overview'],
      ['GET', '/v1/console/models/usage/timeseries'],
      ['GET', '/v1/console/models/usage/logs'],
      ['GET', '/v1/console/models/usage/config'],
      ['PUT', '/v1/console/models/usage/config'],
      ['POST', '/v1/console/models/usage/purge'],
    ] as const) {
      const res = await app.request(path, { method })
      expect(res.status, `${method} ${path}`).toBe(401)
    }
  })

  it('配置读写、单价快照计费、脱敏预览默认关闭与开启自动过期均正常工作', async () => {
    const defaultCfgRes = await app.request('/v1/console/models/usage/config', {
      headers: consoleHeaders(cookie),
    })
    expect(defaultCfgRes.status).toBe(200)
    const defaultCfg = ModelUsageConfigResponse.parse(await defaultCfgRes.json())
    expect(defaultCfg).toEqual({
      retentionDays: 30,
      capturePreview: false,
      previewExpiresAt: null,
      pricing: [],
    })

    // 1. 默认未开启预览与未配置单价时落盘：payloadPreview=null，cost=null
    recorder.record(makeTelemetry({ requestedModel: 'gpt-4o-mini' }))
    await recorder.flush()

    const list1Res = await app.request('/v1/console/models/usage/logs', {
      headers: consoleHeaders(cookie),
    })
    const list1 = ModelCallLogListResponse.parse(await list1Res.json())
    expect(list1.items).toHaveLength(1)
    expect(list1.items[0]?.hasPreview).toBe(false)
    expect(list1.items[0]?.estimatedCostMicros).toBeNull()
    expect(list1.items[0]?.baseUrlHost).toBe('api.example.com')

    // 2. 配置单价、保留期 7 天并开启 24 小时脱敏预览
    const putRes = await app.request('/v1/console/models/usage/config', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        retentionDays: 7,
        capturePreview: true,
        previewHours: 24,
        pricing: [
          {
            modelKind: 'chat_llm',
            model: 'gpt-4o-mini',
            currency: 'USD',
            inputPerMillion: 0.15,
            cachedInputPerMillion: 0.075,
            outputPerMillion: 0.6,
          },
          {
            modelKind: 'embedding',
            model: 'bge-m3',
            currency: 'CNY',
            inputPerMillion: 0.5,
          },
        ],
      }),
    })
    expect(putRes.status).toBe(200)
    const updatedCfg = ModelUsageConfigResponse.parse(await putRes.json())
    expect(updatedCfg.retentionDays).toBe(7)
    expect(updatedCfg.capturePreview).toBe(true)
    expect(updatedCfg.previewExpiresAt).not.toBeNull()
    expect(updatedCfg.pricing).toHaveLength(2)

    // 同一事务批内写 2 条同 key（验证 PG batch UPSERT 不会触发重复冲突报错）+ 1 条嵌入
    // 750 * 0.15 + 250 * 0.075 + 400 * 0.6 = 112.5 + 18.75 + 240 = 371.25 -> 371 microUSD
    recorder.record(
      makeTelemetry({ requestedModel: 'gpt-4o-mini', upstreamRequestId: 'req-priced-a' }),
    )
    recorder.record(
      makeTelemetry({ requestedModel: 'gpt-4o-mini', upstreamRequestId: 'req-priced-b' }),
    )
    recorder.record(
      makeTelemetry({
        modelKind: 'embedding',
        context: { purpose: 'embed_entry', triggerSource: 'system' },
        taskKind: null,
        requestedModel: 'bge-m3',
        responseModel: 'bge-m3',
        isStream: false,
        ttftMs: null,
        reasoningEffort: null,
        promptTokens: 2_000,
        completionTokens: null,
        totalTokens: 2_000,
        cachedPromptTokens: null,
        cacheWriteTokens: null,
        reasoningTokens: null,
        durationMs: 90,
      }),
    )
    await recorder.flush()

    const list2Res = await app.request('/v1/console/models/usage/logs?pageSize=10', {
      headers: consoleHeaders(cookie),
    })
    const list2 = ModelCallLogListResponse.parse(await list2Res.json())
    expect(list2.items).toHaveLength(4)
    const pricedChat = list2.items.find((i) => i.estimatedCostMicros === 371)
    expect(pricedChat).toBeDefined()
    expect(pricedChat?.costCurrency).toBe('USD')
    expect(pricedChat?.hasPreview).toBe(true)

    const detailRes = await app.request(`/v1/console/models/usage/logs/${pricedChat!.id}`, {
      headers: consoleHeaders(cookie),
    })
    expect(detailRes.status).toBe(200)
    const detail = ModelCallLogDetail.parse(await detailRes.json())
    expect(detail.payloadPreview).not.toBeNull()
    expect(detail.payloadPreview?.inputPreview).not.toContain('secret-token-12345678')
    expect(detail.payloadPreview?.inputPreview).not.toContain('sk-proj-abcdef')
    expect(detail.payloadPreview?.inputPreview).toContain('Bearer [REDACTED]')

    // 验证日汇总表合并了同 key 的 2 条付费 chat 调用（callCount=2, estimatedCostMicros=742）
    const dailyRows = await database.db.select().from(modelUsageDaily)
    const usdRow = dailyRows.find(
      (r) => r.requestedModel === 'gpt-4o-mini' && r.costCurrency === 'USD',
    )
    expect(usdRow?.callCount).toBe(2)
    expect(usdRow?.estimatedCostMicros).toBe(742)

    // 验证已过期的 previewExpiresAt 在重新开启 capturePreview=true（不传 previewHours）时会被清零并立即生效
    const pastIso = new Date(Date.now() - 3_600_000).toISOString()
    await database.db
      .update(settings)
      .set({
        value: {
          retentionDays: 7,
          capturePreview: true,
          previewExpiresAt: pastIso,
          pricing: updatedCfg.pricing,
        },
      })
      .where(eq(settings.key, 'model_usage_config'))

    const expiredGet = ModelUsageConfigResponse.parse(
      await (
        await app.request('/v1/console/models/usage/config', { headers: consoleHeaders(cookie) })
      ).json(),
    )
    expect(expiredGet.capturePreview).toBe(false)

    const reopenRes = await app.request('/v1/console/models/usage/config', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({ capturePreview: true }),
    })
    expect(reopenRes.status).toBe(200)
    const reopened = ModelUsageConfigResponse.parse(await reopenRes.json())
    expect(reopened.capturePreview).toBe(true)
    expect(reopened.previewExpiresAt).toBeNull()
  })

  it('总览、时间序列补零、历史日汇总无缝读取与多维筛选/传统页码分页完整工作', async () => {
    const creds = new CredentialService(database.db, masterKey)
    const entrySvc = new EntryService(database.db, masterKey, creds, null)
    const created = await entrySvc.create(
      { kind: 'console', accountId: 'owner', sessionId: 'sess' },
      entryInput({ title: '部署手册', content: '使用 Docker 部署。' }),
    )

    // 先配好单价
    await app.request('/v1/console/models/usage/config', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        retentionDays: 30,
        pricing: [
          {
            modelKind: 'chat_llm',
            model: 'gpt-4o',
            currency: 'USD',
            inputPerMillion: 2.5,
            cachedInputPerMillion: 1.25,
            outputPerMillion: 10,
          },
        ],
      }),
    })

    // 写入多条不同状态、用途、重试与缺失 usage 的记录
    recorder.record(
      makeTelemetry({
        requestedModel: 'gpt-4o',
        context: {
          purpose: 'dream_cross_memory',
          subStage: 'cluster',
          triggerSource: 'scheduled',
          dreamRunId: 'dream-run-99',
          jobId: 'job-99',
          entryIds: [created.entry.id],
          entryShortIds: [created.entry.shortId],
        },
        durationMs: 4_500,
        ttftMs: 420,
        attemptCount: 2,
        retryAttempts: [
          {
            attempt: 1,
            kind: 'retry',
            httpStatus: 429,
            errorCategory: 'rate_limit',
            durationMs: 120,
            promptTokens: null,
            completionTokens: null,
            note: '重试前等待 200ms',
          },
        ],
      }),
    )
    recorder.record(
      makeTelemetry({
        requestedModel: 'gpt-4o',
        context: { purpose: 'single_tidy', triggerSource: 'console' },
        status: 'error',
        httpStatus: 429,
        errorCategory: 'rate_limit',
        errorMessage: 'HTTP 429: rate limit exceeded with Bearer sk-1234567890abcdef',
        durationMs: 600,
        ttftMs: null,
        usageStatus: 'missing',
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
        cachedPromptTokens: null,
        cacheWriteTokens: null,
        reasoningTokens: null,
      }),
    )
    recorder.record(
      makeTelemetry({
        modelKind: 'embedding',
        requestedModel: 'bge-m3',
        context: { purpose: 'recall_mcp', triggerSource: 'agent_mcp', jobId: 'job-emb' },
        taskKind: null,
        isStream: false,
        reasoningEffort: null,
        durationMs: 85,
        ttftMs: null,
        promptTokens: 60,
        completionTokens: null,
        totalTokens: 60,
        cachedPromptTokens: null,
        cacheWriteTokens: null,
        reasoningTokens: null,
      }),
    )
    await recorder.flush()

    // 1. 删除关联记忆后，调用日志不受 FK CASCADE 影响且详情标记 deleted=true
    await database.db.delete(entries).where(eq(entries.id, created.entry.id))

    const overviewRes = await app.request('/v1/console/models/usage/overview?range=24h', {
      headers: consoleHeaders(cookie),
    })
    expect(overviewRes.status).toBe(200)
    const overview = ModelUsageOverviewResponse.parse(await overviewRes.json())
    expect(overview.source).toBe('logs')
    expect(overview.summary.totalCalls).toBe(3)
    expect(overview.summary.okCalls).toBe(2)
    expect(overview.summary.errorCalls).toBe(1)
    expect(overview.summary.usageReportedCalls).toBe(2)
    expect(overview.summary.usageMissingCalls).toBe(1)
    expect(overview.summary.totalTokens).toBe(1_460)
    expect(overview.summary.p95DurationMs).toBeGreaterThanOrEqual(4_000)
    expect(overview.summary.avgTtftMs).toBe(420)
    expect(overview.byErrorCategory).toEqual([{ category: 'rate_limit', count: 1 }])
    expect(overview.byModel.find((m) => m.model === 'gpt-4o')?.cacheHitRate).toBe(0.25)

    // 2. 时间序列：24h 默认按 hour 且服务端补零
    const ts24Res = await app.request('/v1/console/models/usage/timeseries?range=24h', {
      headers: consoleHeaders(cookie),
    })
    expect(ts24Res.status).toBe(200)
    const ts24 = ModelUsageTimeseriesResponse.parse(await ts24Res.json())
    expect(ts24.granularity).toBe('hour')
    expect(ts24.source).toBe('logs')
    expect(ts24.buckets.length).toBeGreaterThanOrEqual(24)
    expect(ts24.buckets.reduce((s, b) => s + b.totalCalls, 0)).toBe(3)

    // 3. 写入一条 60 天前的历史日汇总，验证 90d 自动走 model_usage_daily
    const now = await databaseNow(database.db)
    const day60Ago = new Date(now.getTime() - 60 * 86_400_000).toISOString().slice(0, 10)
    await database.db.insert(modelUsageDaily).values({
      dayUtc: day60Ago,
      modelKind: 'chat_llm',
      requestedModel: 'gpt-4o',
      purpose: 'dream_standard',
      costCurrency: 'USD',
      callCount: 10,
      okCount: 9,
      errorCount: 1,
      cancelledCount: 0,
      usageReportedCount: 10,
      promptTokens: 50_000,
      completionTokens: 10_000,
      cachedPromptTokens: 20_000,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: 60_000,
      totalDurationMs: 12_000,
      estimatedCostMicros: 200_000,
    })

    const overview90Res = await app.request('/v1/console/models/usage/overview?range=90d', {
      headers: consoleHeaders(cookie),
    })
    const overview90 = ModelUsageOverviewResponse.parse(await overview90Res.json())
    expect(overview90.source).toBe('daily')
    expect(overview90.summary.totalCalls).toBe(13)
    expect(overview90.summary.totalTokens).toBe(61_460)

    const ts90Res = await app.request('/v1/console/models/usage/timeseries?range=90d', {
      headers: consoleHeaders(cookie),
    })
    const ts90 = ModelUsageTimeseriesResponse.parse(await ts90Res.json())
    expect(ts90.source).toBe('daily')
    expect(ts90.granularity).toBe('day')
    expect(
      ts90.buckets.find((b) => b.bucketStart === `${day60Ago}T00:00:00.000Z`)?.totalCalls,
    ).toBe(10)

    // 超过 7 天请求 granularity=hour 返回 400
    const badGranRes = await app.request(
      '/v1/console/models/usage/timeseries?range=30d&granularity=hour',
      { headers: consoleHeaders(cookie) },
    )
    expect(badGranRes.status).toBe(400)

    // 4. 多维筛选：慢请求 / 重试 / 未上报 / 深链 dreamRunId / entryShortId / 关键字 q
    const slowRes = await app.request('/v1/console/models/usage/logs?minDurationMs=3000', {
      headers: consoleHeaders(cookie),
    })
    const slow = ModelCallLogListResponse.parse(await slowRes.json())
    expect(slow.items).toHaveLength(1)
    expect(slow.items[0]?.dreamRunId).toBe('dream-run-99')

    const retriedRes = await app.request('/v1/console/models/usage/logs?retriedOnly=true', {
      headers: consoleHeaders(cookie),
    })
    expect(ModelCallLogListResponse.parse(await retriedRes.json()).items).toHaveLength(1)

    const missingRes = await app.request('/v1/console/models/usage/logs?usageStatus=missing', {
      headers: consoleHeaders(cookie),
    })
    const missing = ModelCallLogListResponse.parse(await missingRes.json())
    expect(missing.items).toHaveLength(1)
    expect(missing.items[0]?.errorMessage).not.toContain('sk-1234567890')

    const byShortRes = await app.request(
      `/v1/console/models/usage/logs?entryShortId=${created.entry.shortId}`,
      { headers: consoleHeaders(cookie) },
    )
    const byShort = ModelCallLogListResponse.parse(await byShortRes.json())
    expect(byShort.items).toHaveLength(1)

    // 详情页验证已硬删除的记忆仍保留短 ID 并标 deleted=true
    const detailRes = await app.request(`/v1/console/models/usage/logs/${byShort.items[0]!.id}`, {
      headers: consoleHeaders(cookie),
    })
    const detail = ModelCallLogDetail.parse(await detailRes.json())
    expect(detail.retryAttempts).toHaveLength(1)
    expect(detail.entries).toEqual([
      { id: created.entry.id, shortId: created.entry.shortId, title: null, deleted: true },
    ])

    const qRes = await app.request(
      `/v1/console/models/usage/logs?q=${encodeURIComponent(created.entry.shortId)}`,
      { headers: consoleHeaders(cookie) },
    )
    expect(ModelCallLogListResponse.parse(await qRes.json()).items).toHaveLength(1)

    // 5. 传统页码分页 + before 快照防重复（翻页期间新写入的日志不会挤入快照页）
    const p1Res = await app.request('/v1/console/models/usage/logs?page=1&pageSize=2', {
      headers: consoleHeaders(cookie),
    })
    expect(p1Res.status).toBe(200)
    const p1 = ModelCallLogListResponse.parse(await p1Res.json())
    expect(p1.total).toBe(3)
    expect(p1.page).toBe(1)
    expect(p1.pageSize).toBe(2)
    expect(p1.totalPages).toBe(2)
    expect(p1.items).toHaveLength(2)

    // 等 25ms 后按数据库时钟写入 1 条更新日志（createdAt 严格晚于 p1.snapshotBefore）
    await new Promise((resolve) => setTimeout(resolve, 25))
    const freshNow = await databaseNow(database.db)
    await database.db.insert(modelCallLogs).values({
      modelKind: 'chat_llm',
      purpose: 'capture_plan',
      triggerSource: 'console',
      baseUrlHost: 'api.example.com',
      requestedModel: 'gpt-4o',
      status: 'ok',
      durationMs: 320,
      usageStatus: 'reported',
      promptTokens: 100,
      completionTokens: 40,
      totalTokens: 140,
      createdAt: freshNow,
    })

    // 透传 snapshotBefore 翻第 2 页：总条数与第 2 页结果不受新行干扰，绝不重复
    const p2Res = await app.request(
      `/v1/console/models/usage/logs?page=2&pageSize=2&before=${encodeURIComponent(p1.snapshotBefore)}`,
      { headers: consoleHeaders(cookie) },
    )
    expect(p2Res.status).toBe(200)
    const p2 = ModelCallLogListResponse.parse(await p2Res.json())
    expect(p2.total).toBe(3)
    expect(p2.page).toBe(2)
    expect(p2.totalPages).toBe(2)
    expect(p2.items).toHaveLength(1)
    const snapshotIds = [...p1.items.map((i) => i.id), ...p2.items.map((i) => i.id)]
    expect(new Set(snapshotIds).size).toBe(3)

    // 不带 before 刷新快照：可看到新增的第 4 条记录
    const freshRes = await app.request('/v1/console/models/usage/logs?page=1&pageSize=2', {
      headers: consoleHeaders(cookie),
    })
    const fresh = ModelCallLogListResponse.parse(await freshRes.json())
    expect(fresh.total).toBe(4)
    expect(fresh.totalPages).toBe(2)

    const badBeforeRes = await app.request('/v1/console/models/usage/logs?before=not-a-date', {
      headers: consoleHeaders(cookie),
    })
    expect(badBeforeRes.status).toBe(400)
  })

  it('cleanupExpired 按 retentionDays 分批清理明细并清理超 365 天日汇总；导出备份严禁包含调用日志', async () => {
    await app.request('/v1/console/models/usage/config', {
      method: 'PUT',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({ retentionDays: 7, capturePreview: true, previewHours: 24 }),
    })

    const now = await databaseNow(database.db)
    const oldTs = new Date(now.getTime() - 10 * 86_400_000)
    const freshTs = new Date(now.getTime() - 2 * 86_400_000)
    const oldDay = new Date(now.getTime() - 400 * 86_400_000).toISOString().slice(0, 10)
    const recentDay = new Date(now.getTime() - 100 * 86_400_000).toISOString().slice(0, 10)

    await database.db.insert(modelCallLogs).values([
      {
        modelKind: 'chat_llm',
        purpose: 'dream_standard',
        triggerSource: 'scheduled',
        baseUrlHost: 'api.example.com',
        requestedModel: 'gpt-4o-mini',
        status: 'ok',
        durationMs: 100,
        usageStatus: 'reported',
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        payloadPreview: {
          inputPreview: 'UNIQUE_LOG_SECRET_MARKER_XYZ',
          outputPreview: 'OUT',
          truncated: false,
        },
        createdAt: oldTs,
      },
      {
        modelKind: 'chat_llm',
        purpose: 'capture_plan',
        triggerSource: 'console',
        baseUrlHost: 'api.example.com',
        requestedModel: 'gpt-4o-mini',
        status: 'ok',
        durationMs: 120,
        usageStatus: 'reported',
        promptTokens: 20,
        completionTokens: 10,
        totalTokens: 30,
        payloadPreview: {
          inputPreview: 'FRESH_LOG_PREVIEW_MARKER_ABC',
          outputPreview: 'OUT2',
          truncated: false,
        },
        createdAt: freshTs,
      },
    ])

    await database.db.insert(modelUsageDaily).values([
      {
        dayUtc: oldDay,
        modelKind: 'chat_llm',
        requestedModel: 'gpt-4o-mini',
        purpose: 'dream_standard',
        costCurrency: '',
        callCount: 5,
      },
      {
        dayUtc: recentDay,
        modelKind: 'chat_llm',
        requestedModel: 'gpt-4o-mini',
        purpose: 'dream_standard',
        costCurrency: '',
        callCount: 3,
      },
    ])

    // 导出 JSON 与 Markdown 绝不包含调用日志及预览内容
    const jsonExport = await exportTransferBundle(database.db, masterKey, {
      format: 'json',
      includeCredentials: false,
    })
    expect(jsonExport.body).not.toContain('UNIQUE_LOG_SECRET_MARKER_XYZ')
    expect(jsonExport.body).not.toContain('FRESH_LOG_PREVIEW_MARKER_ABC')
    expect(jsonExport.body).not.toContain('modelCallLogs')

    const mdExport = await exportTransferBundle(database.db, masterKey, {
      format: 'markdown',
      includeCredentials: false,
    })
    expect(mdExport.body).not.toContain('UNIQUE_LOG_SECRET_MARKER_XYZ')
    expect(mdExport.body).not.toContain('FRESH_LOG_PREVIEW_MARKER_ABC')

    // cleanupExpired 按 7 天保留期清掉 10 天前明细，留存 2 天前明细；日汇总清掉 400 天前，保留 100 天前
    const counts = await cleanupExpired(database.db)
    expect(counts.modelCallLogs).toBe(1)
    expect(counts.modelUsageDaily).toBe(1)

    const remainingLogs = await database.db.select().from(modelCallLogs)
    expect(remainingLogs).toHaveLength(1)
    expect(remainingLogs[0]?.purpose).toBe('capture_plan')

    const remainingDaily = await database.db.select().from(modelUsageDaily)
    expect(remainingDaily).toHaveLength(1)
    expect(remainingDaily[0]?.dayUtc).toBe(recentDay)

    // 手工 purge：beforeDays=1 清掉 2 天前的记录，不传则清空全部
    const partialPurgeRes = await app.request('/v1/console/models/usage/purge', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({ beforeDays: 1 }),
    })
    expect(partialPurgeRes.status).toBe(200)
    const partialPurge = PurgeModelUsageResponse.parse(await partialPurgeRes.json())
    expect(partialPurge.deletedLogs).toBe(1)
    expect(partialPurge.deletedDaily).toBe(1)

    // 写入未刷盘的缓冲记录再触发全量 purge，确认先刷盘后彻底清空
    recorder.record(makeTelemetry({ requestedModel: 'buffered-model' }))
    const fullPurgeRes = await app.request('/v1/console/models/usage/purge', {
      method: 'POST',
      headers: consoleHeaders(cookie),
    })
    expect(fullPurgeRes.status).toBe(200)
    const fullPurge = PurgeModelUsageResponse.parse(await fullPurgeRes.json())
    expect(fullPurge.deletedLogs).toBe(1)

    const [finalCount] = await database.db
      .select({ n: sql<number>`count(*)::int` })
      .from(modelCallLogs)
    expect(finalCount?.n).toBe(0)
  })

  it('真实端到端：POST /v1/console/settings/models/test 经由 ModelCallRecorder 落库并可查询', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'x-request-id': 'live-test-id' })
      res.end(
        JSON.stringify({
          model: 'stub-chat-real',
          choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
        }),
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    servers.push(server)
    const { port } = server.address() as AddressInfo

    const testRes = await app.request('/v1/console/settings/models/test', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        kind: 'chat_llm',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        model: 'stub-chat',
      }),
    })
    expect(testRes.status).toBe(200)
    await recorder.flush()

    const logsRes = await app.request('/v1/console/models/usage/logs?purpose=model_test', {
      headers: consoleHeaders(cookie),
    })
    const logs = ModelCallLogListResponse.parse(await logsRes.json())
    expect(logs.items).toHaveLength(1)
    expect(logs.items[0]).toMatchObject({
      modelKind: 'chat_llm',
      purpose: 'model_test',
      triggerSource: 'console',
      requestedModel: 'stub-chat',
      responseModel: 'stub-chat-real',
      baseUrlHost: `127.0.0.1:${port}`,
      status: 'ok',
      usageStatus: 'reported',
      promptTokens: 12,
      completionTokens: 3,
      totalTokens: 15,
    })
  })
})
