import { describe, expect, it } from 'vitest'

import {
  ModelCallLogDetail,
  ModelCallLogListResponse,
  ModelCallLogsQuery,
  ModelUsageOverviewResponse,
} from '../modelUsage'

function makeLogItem(overrides: Record<string, unknown> = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    modelKind: 'chat_llm',
    purpose: 'dream_standard',
    subStage: 'cluster',
    triggerSource: 'scheduled',
    taskKind: 'organize',
    baseUrlHost: 'api.example.com',
    requestedModel: 'gpt-4o',
    responseModel: 'gpt-4o-2024-08-06',
    reasoningEffort: 'medium',
    reasoningFallback: false,
    isStream: true,
    status: 'ok',
    httpStatus: 200,
    errorCategory: null,
    errorMessage: null,
    attemptCount: 1,
    durationMs: 420,
    ttftMs: 120,
    finishReason: 'stop',
    usageStatus: 'reported',
    promptTokens: 100,
    completionTokens: 50,
    totalTokens: 150,
    cachedPromptTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    inputCount: 1,
    inputChars: 300,
    outputChars: 120,
    estimatedCostMicros: 500,
    costCurrency: 'USD',
    entryShortIds: ['m-abcdef'],
    dreamRunId: null,
    jobId: null,
    apiKeyId: null,
    hasPreview: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('模型用量日志非核心枚举安全回退', () => {
  it('单行日志含未知枚举值时安全回退而不击穿整页校验', () => {
    const validRow = makeLogItem({ id: '22222222-2222-4222-8222-222222222222' })
    const legacyRow = makeLogItem({
      triggerSource: 'legacy_webhook',
      subStage: 'deprecated_stage',
      taskKind: 'legacy_slot',
      reasoningEffort: 'ultra',
      status: 'error',
      errorCategory: 'deprecated_gateway_err',
      usageStatus: 'legacy_usage',
      costCurrency: 'EUR',
    })

    const parsed = ModelCallLogListResponse.parse({
      items: [validRow, legacyRow],
      total: 2,
      page: 1,
      pageSize: 20,
      totalPages: 1,
      snapshotBefore: '2026-01-02T00:00:00.000Z',
    })

    expect(parsed.items).toHaveLength(2)
    expect(parsed.items[0]).toMatchObject({
      triggerSource: 'scheduled',
      subStage: 'cluster',
      taskKind: 'organize',
      reasoningEffort: 'medium',
      errorCategory: null,
      usageStatus: 'reported',
      costCurrency: 'USD',
    })
    expect(parsed.items[1]).toMatchObject({
      triggerSource: 'system',
      subStage: null,
      taskKind: null,
      reasoningEffort: null,
      errorCategory: 'unknown',
      usageStatus: 'missing',
      costCurrency: null,
    })
  })

  it('详情重试时间线与总览错误分类遇到未知枚举时安全回退', () => {
    const detail = ModelCallLogDetail.parse({
      ...makeLogItem({ status: 'error', errorCategory: 'legacy_err' }),
      upstreamRequestId: 'req-1',
      retryAttempts: [
        {
          attempt: 1,
          kind: 'legacy_backoff',
          httpStatus: 502,
          errorCategory: 'legacy_upstream',
          durationMs: 200,
          promptTokens: null,
          completionTokens: null,
          note: null,
        },
        {
          attempt: 2,
          kind: 'retry',
          httpStatus: 200,
          errorCategory: null,
          durationMs: 180,
          promptTokens: 50,
          completionTokens: 20,
          note: null,
        },
      ],
      entryIds: [],
      entries: [],
      payloadPreview: null,
    })

    expect(detail.errorCategory).toBe('unknown')
    expect(detail.retryAttempts?.[0]).toMatchObject({ kind: 'retry', errorCategory: 'unknown' })
    expect(detail.retryAttempts?.[1]).toMatchObject({ kind: 'retry', errorCategory: null })

    const overview = ModelUsageOverviewResponse.parse({
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-02T00:00:00.000Z',
      source: 'logs',
      summary: {
        totalCalls: 1,
        okCalls: 0,
        errorCalls: 1,
        cancelledCalls: 0,
        successRate: 0,
        usageReportedCalls: 0,
        usageMissingCalls: 1,
        promptTokens: 0,
        completionTokens: 0,
        cachedPromptTokens: 0,
        cacheWriteTokens: 0,
        cacheHitRate: null,
        reasoningTokens: 0,
        totalTokens: 0,
        avgDurationMs: 100,
        p95DurationMs: 100,
        avgTtftMs: null,
        estimatedCosts: [],
      },
      byPurpose: [],
      byModel: [],
      byErrorCategory: [{ category: 'legacy_err', count: 1 }],
    })
    expect(overview.byErrorCategory).toEqual([{ category: 'unknown', count: 1 }])
  })

  it('日志查询参数仍保持严格枚举校验，且非空响应枚举拒绝 null', () => {
    expect(ModelCallLogsQuery.safeParse({ triggerSource: 'legacy_webhook' }).success).toBe(false)
    expect(ModelCallLogsQuery.safeParse({ errorCategory: 'legacy_err' }).success).toBe(false)
    expect(ModelCallLogsQuery.safeParse({ usageStatus: 'legacy_usage' }).success).toBe(false)
    expect(
      ModelCallLogListResponse.safeParse({
        items: [makeLogItem({ triggerSource: null })],
        total: 1,
        page: 1,
        pageSize: 20,
        totalPages: 1,
        snapshotBefore: '2026-01-02T00:00:00.000Z',
      }).success,
    ).toBe(false)
  })
})
