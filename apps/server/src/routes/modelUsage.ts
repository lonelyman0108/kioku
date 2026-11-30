import { createRoute, z } from '@hono/zod-openapi'
import {
  ErrorResponse,
  ModelCallLogDetail,
  ModelCallLogsQuery,
  ModelCallLogListResponse,
  ModelUsageConfigResponse,
  ModelUsageOverviewQuery,
  ModelUsageOverviewResponse,
  ModelUsageTimeseriesQuery,
  ModelUsageTimeseriesResponse,
  PurgeModelUsageRequest,
  PurgeModelUsageResponse,
  UpdateModelUsageConfigRequest,
  type ModelCallLogItem,
  type ModelCallPurpose,
  type ModelCostCurrency,
  type ModelErrorCategory,
  type ModelKind,
  type ModelPricingRule,
  type ModelUsageCostTotal,
  type ModelUsageGranularity,
  type ModelUsageModelStat,
  type ModelUsagePurposeStat,
  type ModelUsageRange,
  type ModelUsageTimeseriesBucket,
} from '@kioku/contracts'
import { and, desc, eq, gt, gte, ilike, inArray, lte, or, sql, type SQL } from 'drizzle-orm'

import { databaseNow } from '../db/client'
import { escapeLike } from '../db/paging'
import { entries, modelCallLogs, modelUsageDaily } from '../db/schema'
import type { Deps } from '../http/env'
import { jsonBody, jsonResponse, router } from '../http/openapi'
import { MemoryError } from '../memory/errors'
import {
  estimateCallCostMicros,
  loadModelUsageConfig,
  saveModelUsageConfig,
  toPublicModelUsageConfig,
} from '../models/telemetry'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const MAX_RANGE_MS = 366 * DAY_MS
const MAX_HOUR_GRANULARITY_MS = 7 * DAY_MS

const RANGE_MS: Record<ModelUsageRange, number> = {
  '24h': DAY_MS,
  '7d': 7 * DAY_MS,
  '30d': 30 * DAY_MS,
  '90d': 90 * DAY_MS,
}

const errors = {
  400: jsonResponse('请求不合法', ErrorResponse),
  401: jsonResponse('未登录', ErrorResponse),
  404: jsonResponse('资源不存在', ErrorResponse),
}

const LogIdParams = z.object({ id: z.uuid() })

const overviewRoute = createRoute({
  method: 'get',
  path: '/console/models/usage/overview',
  tags: ['model-usage'],
  summary: '获取指定时间窗内的模型调用量、token、耗时、按当前单价实时估算的费用与分类汇总',
  request: { query: ModelUsageOverviewQuery },
  responses: { 200: jsonResponse('调用量总览', ModelUsageOverviewResponse), ...errors },
})

const timeseriesRoute = createRoute({
  method: 'get',
  path: '/console/models/usage/timeseries',
  tags: ['model-usage'],
  summary: '获取按小时或按天补零的时间序列用量趋势',
  request: { query: ModelUsageTimeseriesQuery },
  responses: { 200: jsonResponse('时间序列趋势', ModelUsageTimeseriesResponse), ...errors },
})

const logsRoute = createRoute({
  method: 'get',
  path: '/console/models/usage/logs',
  tags: ['model-usage'],
  summary: '按多维筛选与传统页码分页查询模型调用日志列表',
  request: { query: ModelCallLogsQuery },
  responses: { 200: jsonResponse('调用日志列表', ModelCallLogListResponse), ...errors },
})

const logDetailRoute = createRoute({
  method: 'get',
  path: '/console/models/usage/logs/{id}',
  tags: ['model-usage'],
  summary: '获取单条模型调用日志详情（含重试时间线、关联记忆与内容预览）',
  request: { params: LogIdParams },
  responses: { 200: jsonResponse('调用日志详情', ModelCallLogDetail), ...errors },
})

const getConfigRoute = createRoute({
  method: 'get',
  path: '/console/models/usage/config',
  tags: ['model-usage'],
  summary: '读取调用日志保留期、内容预览开关与模型单价配置',
  responses: { 200: jsonResponse('统计与单价配置', ModelUsageConfigResponse), ...errors },
})

const putConfigRoute = createRoute({
  method: 'put',
  path: '/console/models/usage/config',
  tags: ['model-usage'],
  summary: '保存调用日志保留期、内容预览开关与模型单价配置',
  request: { body: jsonBody(UpdateModelUsageConfigRequest) },
  responses: { 200: jsonResponse('更新后的配置', ModelUsageConfigResponse), ...errors },
})

const purgeRoute = createRoute({
  method: 'post',
  path: '/console/models/usage/purge',
  tags: ['model-usage'],
  summary: '清空调用日志与按日汇总',
  request: {
    body: {
      required: false,
      content: { 'application/json': { schema: PurgeModelUsageRequest } },
    },
  },
  responses: { 200: jsonResponse('清理结果', PurgeModelUsageResponse), ...errors },
})

function resolveTimeRange(
  input: {
    range?: ModelUsageRange | undefined
    from?: string | undefined
    to?: string | undefined
  },
  now: Date,
): { fromDate: Date; toDate: Date } {
  const rangeSpan = RANGE_MS[input.range ?? '7d']
  let toDate = now
  if (input.to) {
    const parsedTo = new Date(input.to)
    if (Number.isNaN(parsedTo.getTime())) throw new MemoryError(400, '结束时间格式无效')
    toDate = parsedTo
  }

  let fromDate: Date
  if (input.from) {
    const parsedFrom = new Date(input.from)
    if (Number.isNaN(parsedFrom.getTime())) throw new MemoryError(400, '起始时间格式无效')
    fromDate = parsedFrom
  } else {
    fromDate = new Date(toDate.getTime() - rangeSpan)
  }

  if (fromDate.getTime() > toDate.getTime()) {
    throw new MemoryError(400, '起始时间不能晚于结束时间')
  }
  if (toDate.getTime() - fromDate.getTime() > MAX_RANGE_MS) {
    throw new MemoryError(400, '查询时间跨度不能超过 366 天')
  }
  return { fromDate, toDate }
}

function toUtcDayString(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function toInt(val: unknown): number {
  const n = Number(val ?? 0)
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0
}

function toNullableInt(val: unknown): number | null {
  if (val === null || val === undefined) return null
  const n = Number(val)
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : null
}

function computeRate(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null
  return Number(Math.min(1, Math.max(0, numerator / denominator)).toFixed(4))
}

type CurrencyCostAcc = Map<ModelCostCurrency, { amountMicros: number; pricedCalls: number }>

function addCurrencyCost(
  acc: CurrencyCostAcc,
  currency: ModelCostCurrency,
  amountMicros: number,
  pricedCalls: number,
): void {
  if (pricedCalls <= 0) return
  const prev = acc.get(currency)
  if (prev) {
    prev.amountMicros = Math.min(Number.MAX_SAFE_INTEGER, prev.amountMicros + amountMicros)
    prev.pricedCalls += pricedCalls
  } else {
    acc.set(currency, { amountMicros, pricedCalls })
  }
}

function toCostList(acc: CurrencyCostAcc): ModelUsageCostTotal[] {
  return [...acc.entries()]
    .map(([currency, v]) => ({
      currency,
      amountMicros: v.amountMicros,
      pricedCalls: v.pricedCalls,
    }))
    .sort((a, b) => a.currency.localeCompare(b.currency))
}

const logHasPromptExpr = sql<boolean>`${modelCallLogs.promptTokens} is not null`
const logHasCompletionExpr = sql<boolean>`${modelCallLogs.completionTokens} is not null`
const logHasTotalExpr = sql<boolean>`${modelCallLogs.totalTokens} is not null`
const logClampedCachedExpr = sql<string>`coalesce(sum(least(greatest(0, coalesce(${modelCallLogs.promptTokens}, 0)), greatest(0, coalesce(${modelCallLogs.cachedPromptTokens}, 0)))), 0)`
const dailyClampedCachedExpr = sql<string>`coalesce(sum(least(greatest(0, ${modelUsageDaily.promptTokens}), greatest(0, ${modelUsageDaily.cachedPromptTokens}))), 0)`
const dailyEmbedTokensExpr = sql<string>`coalesce(sum(greatest(0, case when ${modelUsageDaily.promptTokens} > 0 then ${modelUsageDaily.promptTokens} else ${modelUsageDaily.totalTokens} end)), 0)`

function estimateLogGroupCost(
  pricing: readonly ModelPricingRule[],
  group: {
    modelKind: ModelKind
    requestedModel: string
    responseModel: string | null
    hasPrompt: boolean
    hasCompletion: boolean
    hasTotal: boolean
    promptTokens: number
    completionTokens: number
    totalTokens: number
    clampedCachedPromptTokens: number
  },
) {
  return estimateCallCostMicros(pricing, {
    modelKind: group.modelKind,
    requestedModel: group.requestedModel,
    responseModel: group.responseModel,
    promptTokens: group.hasPrompt ? group.promptTokens : null,
    completionTokens: group.hasCompletion ? group.completionTokens : null,
    totalTokens: group.hasTotal ? group.totalTokens : null,
    cachedPromptTokens: group.hasPrompt ? group.clampedCachedPromptTokens : null,
  })
}

function estimateDailyGroupCost(
  pricing: readonly ModelPricingRule[],
  group: {
    modelKind: ModelKind
    requestedModel: string
    usageReportedCalls: number
    promptTokens: number
    completionTokens: number
    totalTokens: number
    embedTokens: number
    clampedCachedPromptTokens: number
  },
) {
  if (group.usageReportedCalls <= 0) {
    return { estimatedCostMicros: null, costCurrency: null }
  }
  if (group.modelKind === 'embedding') {
    return estimateCallCostMicros(pricing, {
      modelKind: 'embedding',
      requestedModel: group.requestedModel,
      responseModel: null,
      promptTokens: group.embedTokens,
      completionTokens: null,
      totalTokens: group.embedTokens,
      cachedPromptTokens: null,
    })
  }
  return estimateCallCostMicros(pricing, {
    modelKind: 'chat_llm',
    requestedModel: group.requestedModel,
    responseModel: null,
    promptTokens: group.promptTokens,
    completionTokens: group.completionTokens,
    totalTokens: group.totalTokens,
    cachedPromptTokens: group.clampedCachedPromptTokens,
  })
}

function summarizeCostList(costs: readonly ModelUsageCostTotal[]): {
  estimatedCostMicros: number | null
  costCurrency: ModelCostCurrency | null
  estimatedCosts?: ModelUsageCostTotal[] | undefined
} {
  const sorted = [...costs].sort((a, b) => a.currency.localeCompare(b.currency))
  if (sorted.length === 0) {
    return { estimatedCostMicros: null, costCurrency: null }
  }
  if (sorted.length === 1) {
    const only = sorted[0]!
    return {
      estimatedCostMicros: only.amountMicros,
      costCurrency: only.currency,
      estimatedCosts: sorted,
    }
  }
  const primary = [...sorted].sort(
    (a, b) => b.pricedCalls - a.pricedCalls || a.currency.localeCompare(b.currency),
  )[0]!
  return {
    estimatedCostMicros: primary.amountMicros,
    costCurrency: primary.currency,
    estimatedCosts: sorted,
  }
}

function buildLogsConditions(filters: {
  fromDate?: Date | undefined
  toDate?: Date | undefined
  modelKind?: ModelKind | undefined
  model?: string | undefined
  purpose?: ModelCallPurpose | undefined
  triggerSource?: ModelUsageOverviewQuery['triggerSource'] | undefined
}): SQL[] {
  const conds: SQL[] = []
  if (filters.fromDate) conds.push(gte(modelCallLogs.createdAt, filters.fromDate))
  if (filters.toDate) conds.push(lte(modelCallLogs.createdAt, filters.toDate))
  if (filters.modelKind) conds.push(eq(modelCallLogs.modelKind, filters.modelKind))
  if (filters.model) {
    conds.push(
      or(
        eq(modelCallLogs.requestedModel, filters.model),
        eq(modelCallLogs.responseModel, filters.model),
      )!,
    )
  }
  if (filters.purpose) conds.push(eq(modelCallLogs.purpose, filters.purpose))
  if (filters.triggerSource) conds.push(eq(modelCallLogs.triggerSource, filters.triggerSource))
  return conds
}

function buildDailyConditions(filters: {
  fromDay: string
  toDay: string
  modelKind?: ModelKind | undefined
  model?: string | undefined
  purpose?: ModelCallPurpose | undefined
}): SQL[] {
  const conds: SQL[] = [
    gte(modelUsageDaily.dayUtc, filters.fromDay),
    lte(modelUsageDaily.dayUtc, filters.toDay),
  ]
  if (filters.modelKind) conds.push(eq(modelUsageDaily.modelKind, filters.modelKind))
  if (filters.model) conds.push(eq(modelUsageDaily.requestedModel, filters.model))
  if (filters.purpose) conds.push(eq(modelUsageDaily.purpose, filters.purpose))
  return conds
}

function buildEmptyBucketKeys(
  fromDate: Date,
  toDate: Date,
  granularity: ModelUsageGranularity,
): string[] {
  const keys: string[] = []
  if (granularity === 'hour') {
    const startMs = Date.UTC(
      fromDate.getUTCFullYear(),
      fromDate.getUTCMonth(),
      fromDate.getUTCDate(),
      fromDate.getUTCHours(),
    )
    const endMs = toDate.getTime()
    for (let ts = startMs; ts <= endMs; ts += HOUR_MS) {
      keys.push(new Date(ts).toISOString())
    }
    if (!keys.length) keys.push(new Date(startMs).toISOString())
    return keys
  }

  const startMs = Date.UTC(fromDate.getUTCFullYear(), fromDate.getUTCMonth(), fromDate.getUTCDate())
  const endMs = Date.UTC(toDate.getUTCFullYear(), toDate.getUTCMonth(), toDate.getUTCDate())
  for (let ts = startMs; ts <= endMs; ts += DAY_MS) {
    keys.push(new Date(ts).toISOString())
  }
  if (!keys.length) keys.push(new Date(startMs).toISOString())
  return keys
}

function toLogListItem(
  row: Omit<
    typeof modelCallLogs.$inferSelect,
    | 'payloadPreview'
    | 'retryAttempts'
    | 'entryIds'
    | 'upstreamRequestId'
    | 'estimatedCostMicros'
    | 'costCurrency'
  >,
  hasPreview: boolean,
  pricing: readonly ModelPricingRule[],
): ModelCallLogItem {
  const cost = estimateCallCostMicros(pricing, {
    modelKind: row.modelKind,
    requestedModel: row.requestedModel,
    responseModel: row.responseModel,
    promptTokens: row.promptTokens,
    completionTokens: row.completionTokens,
    totalTokens: row.totalTokens,
    cachedPromptTokens: row.cachedPromptTokens,
  })
  return {
    id: row.id,
    modelKind: row.modelKind,
    purpose: row.purpose,
    subStage: row.subStage,
    triggerSource: row.triggerSource,
    taskKind: row.taskKind,
    baseUrlHost: row.baseUrlHost,
    requestedModel: row.requestedModel,
    responseModel: row.responseModel,
    reasoningEffort: row.reasoningEffort,
    reasoningFallback: row.reasoningFallback,
    isStream: row.isStream,
    status: row.status,
    httpStatus: row.httpStatus,
    errorCategory: row.errorCategory,
    errorMessage: row.errorMessage,
    attemptCount: row.attemptCount,
    durationMs: row.durationMs,
    ttftMs: row.ttftMs,
    finishReason: row.finishReason,
    usageStatus: row.usageStatus,
    promptTokens: row.promptTokens,
    completionTokens: row.completionTokens,
    totalTokens: row.totalTokens,
    cachedPromptTokens: row.cachedPromptTokens,
    cacheWriteTokens: row.cacheWriteTokens,
    reasoningTokens: row.reasoningTokens,
    inputCount: row.inputCount,
    inputChars: row.inputChars,
    outputChars: row.outputChars,
    estimatedCostMicros: cost.estimatedCostMicros,
    costCurrency: cost.costCurrency,
    entryShortIds: row.entryShortIds ?? [],
    dreamRunId: row.dreamRunId,
    jobId: row.jobId,
    apiKeyId: row.apiKeyId,
    hasPreview,
    createdAt: row.createdAt.toISOString(),
  }
}

export function modelUsageRoutes(deps: Deps) {
  return router()
    .openapi(overviewRoute, async (c) => {
      const query = c.req.valid('query')
      const [now, config] = await Promise.all([databaseNow(deps.db), loadModelUsageConfig(deps.db)])
      const { fromDate, toDate } = resolveTimeRange(query, now)
      const retentionCutoffMs = now.getTime() - config.retentionDays * DAY_MS
      const useDaily = fromDate.getTime() < retentionCutoffMs && !query.triggerSource

      const logsWhere = and(...buildLogsConditions({ ...query, fromDate, toDate }))

      // 细粒度百分位延迟、首字延迟与错误类别来自明细表
      const [latencyRows, errorCategoryRows] = await Promise.all([
        deps.db.execute<{ p95_duration_ms: string | null; avg_ttft_ms: string | null }>(sql`
          select
            percentile_cont(0.95) within group (order by ${modelCallLogs.durationMs}) as p95_duration_ms,
            avg(${modelCallLogs.ttftMs}) filter (where ${modelCallLogs.ttftMs} is not null) as avg_ttft_ms
          from ${modelCallLogs}
          where ${logsWhere}
        `),
        deps.db
          .select({
            category: modelCallLogs.errorCategory,
            count: sql<number>`count(*)::int`,
          })
          .from(modelCallLogs)
          .where(and(logsWhere, sql`${modelCallLogs.errorCategory} is not null`))
          .groupBy(modelCallLogs.errorCategory)
          .orderBy(desc(sql`count(*)`)),
      ])

      const latencyRow = [...latencyRows][0]
      const p95DurationMs = toNullableInt(latencyRow?.p95_duration_ms)
      const avgTtftMs = toNullableInt(latencyRow?.avg_ttft_ms)
      const byErrorCategory = errorCategoryRows
        .filter((r): r is { category: ModelErrorCategory; count: number } => r.category !== null)
        .map((r) => ({ category: r.category, count: toInt(r.count) }))

      if (useDaily) {
        const fromDay = toUtcDayString(fromDate)
        const toDay = toUtcDayString(toDate)
        const dailyWhere = and(
          ...buildDailyConditions({
            fromDay,
            toDay,
            modelKind: query.modelKind,
            model: query.model,
            purpose: query.purpose,
          }),
        )

        // 忽略历史残存的 cost_currency 分裂行，按模型与用途合并后依据当前单价实时估算
        const dailyRows = await deps.db
          .select({
            modelKind: modelUsageDaily.modelKind,
            model: modelUsageDaily.requestedModel,
            purpose: modelUsageDaily.purpose,
            totalCalls: sql<string>`coalesce(sum(${modelUsageDaily.callCount}), 0)`,
            okCalls: sql<string>`coalesce(sum(${modelUsageDaily.okCount}), 0)`,
            errorCalls: sql<string>`coalesce(sum(${modelUsageDaily.errorCount}), 0)`,
            cancelledCalls: sql<string>`coalesce(sum(${modelUsageDaily.cancelledCount}), 0)`,
            usageReportedCalls: sql<string>`coalesce(sum(${modelUsageDaily.usageReportedCount}), 0)`,
            promptTokens: sql<string>`coalesce(sum(${modelUsageDaily.promptTokens}), 0)`,
            completionTokens: sql<string>`coalesce(sum(${modelUsageDaily.completionTokens}), 0)`,
            cachedPromptTokens: sql<string>`coalesce(sum(${modelUsageDaily.cachedPromptTokens}), 0)`,
            clampedCachedPromptTokens: dailyClampedCachedExpr,
            embedTokens: dailyEmbedTokensExpr,
            cacheWriteTokens: sql<string>`coalesce(sum(${modelUsageDaily.cacheWriteTokens}), 0)`,
            reasoningTokens: sql<string>`coalesce(sum(${modelUsageDaily.reasoningTokens}), 0)`,
            totalTokens: sql<string>`coalesce(sum(${modelUsageDaily.totalTokens}), 0)`,
            totalDurationMs: sql<string>`coalesce(sum(${modelUsageDaily.totalDurationMs}), 0)`,
          })
          .from(modelUsageDaily)
          .where(dailyWhere)
          .groupBy(
            modelUsageDaily.modelKind,
            modelUsageDaily.requestedModel,
            modelUsageDaily.purpose,
          )

        let totalCalls = 0
        let okCalls = 0
        let errorCalls = 0
        let cancelledCalls = 0
        let usageReportedCalls = 0
        let promptTokens = 0
        let completionTokens = 0
        let cachedPromptTokens = 0
        let cacheWriteTokens = 0
        let reasoningTokens = 0
        let totalTokens = 0
        let totalDurationMs = 0
        const summaryCosts: CurrencyCostAcc = new Map()

        const purposeAgg = new Map<
          ModelCallPurpose,
          {
            totalCalls: number
            errorCalls: number
            promptTokens: number
            completionTokens: number
            totalTokens: number
            totalDurationMs: number
            costs: CurrencyCostAcc
          }
        >()
        const modelAgg = new Map<
          string,
          {
            modelKind: ModelKind
            model: string
            totalCalls: number
            errorCalls: number
            promptTokens: number
            completionTokens: number
            cachedPromptTokens: number
            totalTokens: number
            totalDurationMs: number
            costs: CurrencyCostAcc
          }
        >()

        for (const row of dailyRows) {
          const calls = toInt(row.totalCalls)
          const ok = toInt(row.okCalls)
          const err = toInt(row.errorCalls)
          const cancelled = toInt(row.cancelledCalls)
          const reported = toInt(row.usageReportedCalls)
          const pTokens = toInt(row.promptTokens)
          const cTokens = toInt(row.completionTokens)
          const cachedTokens = toInt(row.cachedPromptTokens)
          const clampedCached = toInt(row.clampedCachedPromptTokens)
          const embedTokens = toInt(row.embedTokens)
          const cWrite = toInt(row.cacheWriteTokens)
          const rTokens = toInt(row.reasoningTokens)
          const tTokens = toInt(row.totalTokens)
          const durMs = toInt(row.totalDurationMs)

          totalCalls += calls
          okCalls += ok
          errorCalls += err
          cancelledCalls += cancelled
          usageReportedCalls += reported
          promptTokens += pTokens
          completionTokens += cTokens
          cachedPromptTokens += cachedTokens
          cacheWriteTokens += cWrite
          reasoningTokens += rTokens
          totalTokens += tTokens
          totalDurationMs += durMs

          let purposeItem = purposeAgg.get(row.purpose)
          if (!purposeItem) {
            purposeItem = {
              totalCalls: 0,
              errorCalls: 0,
              promptTokens: 0,
              completionTokens: 0,
              totalTokens: 0,
              totalDurationMs: 0,
              costs: new Map(),
            }
            purposeAgg.set(row.purpose, purposeItem)
          }
          purposeItem.totalCalls += calls
          purposeItem.errorCalls += err
          purposeItem.promptTokens += pTokens
          purposeItem.completionTokens += cTokens
          purposeItem.totalTokens += tTokens
          purposeItem.totalDurationMs += durMs

          const modelKey = `${row.modelKind}\0${row.model}`
          let modelItem = modelAgg.get(modelKey)
          if (!modelItem) {
            modelItem = {
              modelKind: row.modelKind,
              model: row.model,
              totalCalls: 0,
              errorCalls: 0,
              promptTokens: 0,
              completionTokens: 0,
              cachedPromptTokens: 0,
              totalTokens: 0,
              totalDurationMs: 0,
              costs: new Map(),
            }
            modelAgg.set(modelKey, modelItem)
          }
          modelItem.totalCalls += calls
          modelItem.errorCalls += err
          modelItem.promptTokens += pTokens
          modelItem.completionTokens += cTokens
          modelItem.cachedPromptTokens += cachedTokens
          modelItem.totalTokens += tTokens
          modelItem.totalDurationMs += durMs

          const cost = estimateDailyGroupCost(config.pricing, {
            modelKind: row.modelKind,
            requestedModel: row.model,
            usageReportedCalls: reported,
            promptTokens: pTokens,
            completionTokens: cTokens,
            totalTokens: tTokens,
            embedTokens,
            clampedCachedPromptTokens: clampedCached,
          })
          if (cost.estimatedCostMicros !== null && cost.costCurrency !== null) {
            addCurrencyCost(summaryCosts, cost.costCurrency, cost.estimatedCostMicros, reported)
            addCurrencyCost(
              purposeItem.costs,
              cost.costCurrency,
              cost.estimatedCostMicros,
              reported,
            )
            addCurrencyCost(modelItem.costs, cost.costCurrency, cost.estimatedCostMicros, reported)
          }
        }

        const estimatedCosts = toCostList(summaryCosts)
        const byPurpose: ModelUsagePurposeStat[] = [...purposeAgg.entries()]
          .map(([purpose, v]) => ({
            purpose,
            totalCalls: v.totalCalls,
            errorCalls: v.errorCalls,
            promptTokens: v.promptTokens,
            completionTokens: v.completionTokens,
            totalTokens: v.totalTokens,
            avgDurationMs: v.totalCalls > 0 ? Math.round(v.totalDurationMs / v.totalCalls) : null,
            ...summarizeCostList(toCostList(v.costs)),
          }))
          .sort((a, b) => b.totalTokens - a.totalTokens || b.totalCalls - a.totalCalls)

        const byModel: ModelUsageModelStat[] = [...modelAgg.values()]
          .map((v) => ({
            modelKind: v.modelKind,
            model: v.model,
            totalCalls: v.totalCalls,
            errorCalls: v.errorCalls,
            promptTokens: v.promptTokens,
            completionTokens: v.completionTokens,
            cachedPromptTokens: v.cachedPromptTokens,
            cacheHitRate: computeRate(v.cachedPromptTokens, v.promptTokens),
            totalTokens: v.totalTokens,
            avgDurationMs: v.totalCalls > 0 ? Math.round(v.totalDurationMs / v.totalCalls) : null,
            ...summarizeCostList(toCostList(v.costs)),
          }))
          .sort((a, b) => b.totalTokens - a.totalTokens || b.totalCalls - a.totalCalls)

        return c.json(
          {
            from: fromDate.toISOString(),
            to: toDate.toISOString(),
            source: 'daily' as const,
            summary: {
              totalCalls,
              okCalls,
              errorCalls,
              cancelledCalls,
              successRate: computeRate(okCalls, totalCalls),
              usageReportedCalls,
              usageMissingCalls: Math.max(0, totalCalls - usageReportedCalls),
              promptTokens,
              completionTokens,
              cachedPromptTokens,
              cacheWriteTokens,
              cacheHitRate: computeRate(cachedPromptTokens, promptTokens),
              reasoningTokens,
              totalTokens,
              avgDurationMs: totalCalls > 0 ? Math.round(totalDurationMs / totalCalls) : null,
              p95DurationMs,
              avgTtftMs,
              estimatedCosts,
            },
            byPurpose,
            byModel,
            byErrorCategory,
          },
          200,
        )
      }

      // 按计费口径分组聚合，逐行截断 cached_prompt_tokens 防止跨行溢出，再按当前单价实时估算
      const logGroups = await deps.db
        .select({
          modelKind: modelCallLogs.modelKind,
          requestedModel: modelCallLogs.requestedModel,
          responseModel: modelCallLogs.responseModel,
          purpose: modelCallLogs.purpose,
          hasPrompt: logHasPromptExpr,
          hasCompletion: logHasCompletionExpr,
          hasTotal: logHasTotalExpr,
          totalCalls: sql<string>`count(*)`,
          okCalls: sql<string>`count(*) filter (where ${modelCallLogs.status} = 'ok')`,
          errorCalls: sql<string>`count(*) filter (where ${modelCallLogs.status} = 'error')`,
          cancelledCalls: sql<string>`count(*) filter (where ${modelCallLogs.status} = 'cancelled')`,
          usageReportedCalls: sql<string>`count(*) filter (where ${modelCallLogs.usageStatus} <> 'missing')`,
          promptTokens: sql<string>`coalesce(sum(${modelCallLogs.promptTokens}), 0)`,
          completionTokens: sql<string>`coalesce(sum(${modelCallLogs.completionTokens}), 0)`,
          cachedPromptTokens: sql<string>`coalesce(sum(${modelCallLogs.cachedPromptTokens}), 0)`,
          clampedCachedPromptTokens: logClampedCachedExpr,
          cacheWriteTokens: sql<string>`coalesce(sum(${modelCallLogs.cacheWriteTokens}), 0)`,
          reasoningTokens: sql<string>`coalesce(sum(${modelCallLogs.reasoningTokens}), 0)`,
          totalTokens: sql<string>`coalesce(sum(${modelCallLogs.totalTokens}), 0)`,
          totalDurationMs: sql<string>`coalesce(sum(${modelCallLogs.durationMs}), 0)`,
        })
        .from(modelCallLogs)
        .where(logsWhere)
        .groupBy(
          modelCallLogs.modelKind,
          modelCallLogs.requestedModel,
          modelCallLogs.responseModel,
          modelCallLogs.purpose,
          logHasPromptExpr,
          logHasCompletionExpr,
          logHasTotalExpr,
        )

      let totalCalls = 0
      let okCalls = 0
      let errorCalls = 0
      let cancelledCalls = 0
      let usageReportedCalls = 0
      let promptTokens = 0
      let completionTokens = 0
      let cachedPromptTokens = 0
      let cacheWriteTokens = 0
      let reasoningTokens = 0
      let totalTokens = 0
      let totalDurationMs = 0
      const summaryCosts: CurrencyCostAcc = new Map()

      const purposeAgg = new Map<
        ModelCallPurpose,
        {
          totalCalls: number
          errorCalls: number
          promptTokens: number
          completionTokens: number
          totalTokens: number
          totalDurationMs: number
          costs: CurrencyCostAcc
        }
      >()
      const modelAgg = new Map<
        string,
        {
          modelKind: ModelKind
          model: string
          totalCalls: number
          errorCalls: number
          promptTokens: number
          completionTokens: number
          cachedPromptTokens: number
          totalTokens: number
          totalDurationMs: number
          costs: CurrencyCostAcc
        }
      >()

      for (const row of logGroups) {
        const calls = toInt(row.totalCalls)
        const ok = toInt(row.okCalls)
        const err = toInt(row.errorCalls)
        const cancelled = toInt(row.cancelledCalls)
        const reported = toInt(row.usageReportedCalls)
        const pTokens = toInt(row.promptTokens)
        const cTokens = toInt(row.completionTokens)
        const cachedTokens = toInt(row.cachedPromptTokens)
        const clampedCached = toInt(row.clampedCachedPromptTokens)
        const cWrite = toInt(row.cacheWriteTokens)
        const rTokens = toInt(row.reasoningTokens)
        const tTokens = toInt(row.totalTokens)
        const durMs = toInt(row.totalDurationMs)

        totalCalls += calls
        okCalls += ok
        errorCalls += err
        cancelledCalls += cancelled
        usageReportedCalls += reported
        promptTokens += pTokens
        completionTokens += cTokens
        cachedPromptTokens += cachedTokens
        cacheWriteTokens += cWrite
        reasoningTokens += rTokens
        totalTokens += tTokens
        totalDurationMs += durMs

        let purposeItem = purposeAgg.get(row.purpose)
        if (!purposeItem) {
          purposeItem = {
            totalCalls: 0,
            errorCalls: 0,
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
            totalDurationMs: 0,
            costs: new Map(),
          }
          purposeAgg.set(row.purpose, purposeItem)
        }
        purposeItem.totalCalls += calls
        purposeItem.errorCalls += err
        purposeItem.promptTokens += pTokens
        purposeItem.completionTokens += cTokens
        purposeItem.totalTokens += tTokens
        purposeItem.totalDurationMs += durMs

        const modelKey = `${row.modelKind}\0${row.requestedModel}`
        let modelItem = modelAgg.get(modelKey)
        if (!modelItem) {
          modelItem = {
            modelKind: row.modelKind,
            model: row.requestedModel,
            totalCalls: 0,
            errorCalls: 0,
            promptTokens: 0,
            completionTokens: 0,
            cachedPromptTokens: 0,
            totalTokens: 0,
            totalDurationMs: 0,
            costs: new Map(),
          }
          modelAgg.set(modelKey, modelItem)
        }
        modelItem.totalCalls += calls
        modelItem.errorCalls += err
        modelItem.promptTokens += pTokens
        modelItem.completionTokens += cTokens
        modelItem.cachedPromptTokens += cachedTokens
        modelItem.totalTokens += tTokens
        modelItem.totalDurationMs += durMs

        const cost = estimateLogGroupCost(config.pricing, {
          modelKind: row.modelKind,
          requestedModel: row.requestedModel,
          responseModel: row.responseModel,
          hasPrompt: Boolean(row.hasPrompt),
          hasCompletion: Boolean(row.hasCompletion),
          hasTotal: Boolean(row.hasTotal),
          promptTokens: pTokens,
          completionTokens: cTokens,
          totalTokens: tTokens,
          clampedCachedPromptTokens: clampedCached,
        })
        if (cost.estimatedCostMicros !== null && cost.costCurrency !== null) {
          addCurrencyCost(summaryCosts, cost.costCurrency, cost.estimatedCostMicros, calls)
          addCurrencyCost(purposeItem.costs, cost.costCurrency, cost.estimatedCostMicros, calls)
          addCurrencyCost(modelItem.costs, cost.costCurrency, cost.estimatedCostMicros, calls)
        }
      }

      const estimatedCosts = toCostList(summaryCosts)
      const byPurpose: ModelUsagePurposeStat[] = [...purposeAgg.entries()]
        .map(([purpose, v]) => ({
          purpose,
          totalCalls: v.totalCalls,
          errorCalls: v.errorCalls,
          promptTokens: v.promptTokens,
          completionTokens: v.completionTokens,
          totalTokens: v.totalTokens,
          avgDurationMs: v.totalCalls > 0 ? Math.round(v.totalDurationMs / v.totalCalls) : null,
          ...summarizeCostList(toCostList(v.costs)),
        }))
        .sort((a, b) => b.totalTokens - a.totalTokens || b.totalCalls - a.totalCalls)

      const byModel: ModelUsageModelStat[] = [...modelAgg.values()]
        .map((v) => ({
          modelKind: v.modelKind,
          model: v.model,
          totalCalls: v.totalCalls,
          errorCalls: v.errorCalls,
          promptTokens: v.promptTokens,
          completionTokens: v.completionTokens,
          cachedPromptTokens: v.cachedPromptTokens,
          cacheHitRate: computeRate(v.cachedPromptTokens, v.promptTokens),
          totalTokens: v.totalTokens,
          avgDurationMs: v.totalCalls > 0 ? Math.round(v.totalDurationMs / v.totalCalls) : null,
          ...summarizeCostList(toCostList(v.costs)),
        }))
        .sort((a, b) => b.totalTokens - a.totalTokens || b.totalCalls - a.totalCalls)

      return c.json(
        {
          from: fromDate.toISOString(),
          to: toDate.toISOString(),
          source: 'logs' as const,
          summary: {
            totalCalls,
            okCalls,
            errorCalls,
            cancelledCalls,
            successRate: computeRate(okCalls, totalCalls),
            usageReportedCalls,
            usageMissingCalls: Math.max(0, totalCalls - usageReportedCalls),
            promptTokens,
            completionTokens,
            cachedPromptTokens,
            cacheWriteTokens,
            cacheHitRate: computeRate(cachedPromptTokens, promptTokens),
            reasoningTokens,
            totalTokens,
            avgDurationMs: totalCalls > 0 ? Math.round(totalDurationMs / totalCalls) : null,
            p95DurationMs,
            avgTtftMs,
            estimatedCosts,
          },
          byPurpose,
          byModel,
          byErrorCategory,
        },
        200,
      )
    })
    .openapi(timeseriesRoute, async (c) => {
      const query = c.req.valid('query')
      const [now, config] = await Promise.all([databaseNow(deps.db), loadModelUsageConfig(deps.db)])
      const { fromDate, toDate } = resolveTimeRange(query, now)
      const spanMs = toDate.getTime() - fromDate.getTime()
      const granularity: ModelUsageGranularity =
        query.granularity ??
        (query.range === '24h' || (!query.range && spanMs <= 48 * HOUR_MS) ? 'hour' : 'day')

      if (granularity === 'hour' && spanMs > MAX_HOUR_GRANULARITY_MS) {
        throw new MemoryError(400, '按小时统计的时间跨度不能超过 7 天')
      }

      const retentionCutoffMs = now.getTime() - config.retentionDays * DAY_MS
      const useDaily =
        granularity === 'day' && fromDate.getTime() < retentionCutoffMs && !query.triggerSource

      interface BucketAcc {
        totalCalls: number
        errorCalls: number
        promptTokens: number
        completionTokens: number
        cachedPromptTokens: number
        reasoningTokens: number
        totalTokens: number
        costs: CurrencyCostAcc
      }

      const bucketKeys = buildEmptyBucketKeys(fromDate, toDate, granularity)
      const accMap = new Map<string, BucketAcc>()
      for (const key of bucketKeys) {
        accMap.set(key, {
          totalCalls: 0,
          errorCalls: 0,
          promptTokens: 0,
          completionTokens: 0,
          cachedPromptTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
          costs: new Map(),
        })
      }

      if (useDaily) {
        const dailyWhere = and(
          ...buildDailyConditions({
            fromDay: toUtcDayString(fromDate),
            toDay: toUtcDayString(toDate),
            modelKind: query.modelKind,
            model: query.model,
            purpose: query.purpose,
          }),
        )
        const rows = await deps.db
          .select({
            dayUtc: modelUsageDaily.dayUtc,
            modelKind: modelUsageDaily.modelKind,
            model: modelUsageDaily.requestedModel,
            totalCalls: sql<string>`coalesce(sum(${modelUsageDaily.callCount}), 0)`,
            errorCalls: sql<string>`coalesce(sum(${modelUsageDaily.errorCount}), 0)`,
            usageReportedCalls: sql<string>`coalesce(sum(${modelUsageDaily.usageReportedCount}), 0)`,
            promptTokens: sql<string>`coalesce(sum(${modelUsageDaily.promptTokens}), 0)`,
            completionTokens: sql<string>`coalesce(sum(${modelUsageDaily.completionTokens}), 0)`,
            cachedPromptTokens: sql<string>`coalesce(sum(${modelUsageDaily.cachedPromptTokens}), 0)`,
            clampedCachedPromptTokens: dailyClampedCachedExpr,
            embedTokens: dailyEmbedTokensExpr,
            reasoningTokens: sql<string>`coalesce(sum(${modelUsageDaily.reasoningTokens}), 0)`,
            totalTokens: sql<string>`coalesce(sum(${modelUsageDaily.totalTokens}), 0)`,
          })
          .from(modelUsageDaily)
          .where(dailyWhere)
          .groupBy(
            modelUsageDaily.dayUtc,
            modelUsageDaily.modelKind,
            modelUsageDaily.requestedModel,
          )

        for (const row of rows) {
          const key = `${row.dayUtc}T00:00:00.000Z`
          const target = accMap.get(key)
          if (!target) continue
          const calls = toInt(row.totalCalls)
          const reported = toInt(row.usageReportedCalls)
          const pTokens = toInt(row.promptTokens)
          const cTokens = toInt(row.completionTokens)
          const cachedTokens = toInt(row.cachedPromptTokens)
          const clampedCached = toInt(row.clampedCachedPromptTokens)
          const embedTokens = toInt(row.embedTokens)
          const tTokens = toInt(row.totalTokens)

          target.totalCalls += calls
          target.errorCalls += toInt(row.errorCalls)
          target.promptTokens += pTokens
          target.completionTokens += cTokens
          target.cachedPromptTokens += cachedTokens
          target.reasoningTokens += toInt(row.reasoningTokens)
          target.totalTokens += tTokens

          const cost = estimateDailyGroupCost(config.pricing, {
            modelKind: row.modelKind,
            requestedModel: row.model,
            usageReportedCalls: reported,
            promptTokens: pTokens,
            completionTokens: cTokens,
            totalTokens: tTokens,
            embedTokens,
            clampedCachedPromptTokens: clampedCached,
          })
          if (cost.estimatedCostMicros !== null && cost.costCurrency !== null) {
            addCurrencyCost(target.costs, cost.costCurrency, cost.estimatedCostMicros, reported)
          }
        }
      } else {
        const logsWhere = and(...buildLogsConditions({ ...query, fromDate, toDate }))
        const bucketExpr =
          granularity === 'hour'
            ? sql<string>`to_char(date_trunc('hour', ${modelCallLogs.createdAt} at time zone 'UTC'), 'YYYY-MM-DD"T"HH24:00:00.000"Z"')`
            : sql<string>`to_char(date_trunc('day', ${modelCallLogs.createdAt} at time zone 'UTC'), 'YYYY-MM-DD"T"00:00:00.000"Z"')`

        const rows = await deps.db
          .select({
            bucketStart: bucketExpr,
            modelKind: modelCallLogs.modelKind,
            requestedModel: modelCallLogs.requestedModel,
            responseModel: modelCallLogs.responseModel,
            hasPrompt: logHasPromptExpr,
            hasCompletion: logHasCompletionExpr,
            hasTotal: logHasTotalExpr,
            totalCalls: sql<string>`count(*)`,
            errorCalls: sql<string>`count(*) filter (where ${modelCallLogs.status} = 'error')`,
            promptTokens: sql<string>`coalesce(sum(${modelCallLogs.promptTokens}), 0)`,
            completionTokens: sql<string>`coalesce(sum(${modelCallLogs.completionTokens}), 0)`,
            cachedPromptTokens: sql<string>`coalesce(sum(${modelCallLogs.cachedPromptTokens}), 0)`,
            clampedCachedPromptTokens: logClampedCachedExpr,
            reasoningTokens: sql<string>`coalesce(sum(${modelCallLogs.reasoningTokens}), 0)`,
            totalTokens: sql<string>`coalesce(sum(${modelCallLogs.totalTokens}), 0)`,
          })
          .from(modelCallLogs)
          .where(logsWhere)
          .groupBy(
            bucketExpr,
            modelCallLogs.modelKind,
            modelCallLogs.requestedModel,
            modelCallLogs.responseModel,
            logHasPromptExpr,
            logHasCompletionExpr,
            logHasTotalExpr,
          )

        for (const row of rows) {
          const target = accMap.get(row.bucketStart)
          if (!target) continue
          const calls = toInt(row.totalCalls)
          const pTokens = toInt(row.promptTokens)
          const cTokens = toInt(row.completionTokens)
          const cachedTokens = toInt(row.cachedPromptTokens)
          const clampedCached = toInt(row.clampedCachedPromptTokens)
          const tTokens = toInt(row.totalTokens)

          target.totalCalls += calls
          target.errorCalls += toInt(row.errorCalls)
          target.promptTokens += pTokens
          target.completionTokens += cTokens
          target.cachedPromptTokens += cachedTokens
          target.reasoningTokens += toInt(row.reasoningTokens)
          target.totalTokens += tTokens

          const cost = estimateLogGroupCost(config.pricing, {
            modelKind: row.modelKind,
            requestedModel: row.requestedModel,
            responseModel: row.responseModel,
            hasPrompt: Boolean(row.hasPrompt),
            hasCompletion: Boolean(row.hasCompletion),
            hasTotal: Boolean(row.hasTotal),
            promptTokens: pTokens,
            completionTokens: cTokens,
            totalTokens: tTokens,
            clampedCachedPromptTokens: clampedCached,
          })
          if (cost.estimatedCostMicros !== null && cost.costCurrency !== null) {
            addCurrencyCost(target.costs, cost.costCurrency, cost.estimatedCostMicros, calls)
          }
        }
      }

      const buckets: ModelUsageTimeseriesBucket[] = bucketKeys.map((bucketStart) => {
        const acc = accMap.get(bucketStart)!
        return {
          bucketStart,
          totalCalls: acc.totalCalls,
          errorCalls: acc.errorCalls,
          promptTokens: acc.promptTokens,
          completionTokens: acc.completionTokens,
          cachedPromptTokens: acc.cachedPromptTokens,
          reasoningTokens: acc.reasoningTokens,
          totalTokens: acc.totalTokens,
          ...summarizeCostList(toCostList(acc.costs)),
        }
      })

      return c.json(
        {
          from: fromDate.toISOString(),
          to: toDate.toISOString(),
          granularity,
          source: useDaily ? ('daily' as const) : ('logs' as const),
          buckets,
        },
        200,
      )
    })
    .openapi(logsRoute, async (c) => {
      const query = c.req.valid('query')
      const [dbNow, config] = await Promise.all([
        databaseNow(deps.db),
        loadModelUsageConfig(deps.db),
      ])
      const parsedBefore = query.before ? new Date(query.before) : null
      if (parsedBefore && Number.isNaN(parsedBefore.getTime())) {
        throw new MemoryError(400, '分页截止时间格式无效')
      }
      // JS Date 精度到毫秒，向上补齐 1ms 避免同毫秒内微秒级新行在首页被漏掉
      const snapshotBefore = parsedBefore ?? new Date(dbNow.getTime() + 1)

      let fromDate: Date | undefined
      let toDate: Date = snapshotBefore
      if (query.range || query.from || query.to) {
        const resolved = resolveTimeRange(query, snapshotBefore)
        fromDate = resolved.fromDate
        toDate =
          resolved.toDate.getTime() < snapshotBefore.getTime() ? resolved.toDate : snapshotBefore
      }

      const filters: SQL[] = buildLogsConditions({
        fromDate,
        toDate,
        modelKind: query.modelKind,
        model: query.model,
        purpose: query.purpose,
        triggerSource: query.triggerSource,
      })

      if (query.status) filters.push(eq(modelCallLogs.status, query.status))
      if (query.errorCategory) filters.push(eq(modelCallLogs.errorCategory, query.errorCategory))
      if (query.usageStatus) filters.push(eq(modelCallLogs.usageStatus, query.usageStatus))
      if (query.minDurationMs !== undefined) {
        filters.push(gte(modelCallLogs.durationMs, query.minDurationMs))
      }
      if (query.retriedOnly === true) {
        filters.push(gt(modelCallLogs.attemptCount, 1))
      }
      if (query.dreamRunId) filters.push(eq(modelCallLogs.dreamRunId, query.dreamRunId))
      if (query.jobId) filters.push(eq(modelCallLogs.jobId, query.jobId))
      if (query.entryShortId) {
        const shortId = query.entryShortId.trim().toLowerCase()
        filters.push(sql`${shortId} = any(${modelCallLogs.entryShortIds})`)
      }
      if (query.q) {
        const like = `%${escapeLike(query.q)}%`
        filters.push(
          or(
            ilike(modelCallLogs.requestedModel, like),
            ilike(modelCallLogs.responseModel, like),
            ilike(modelCallLogs.purpose, like),
            ilike(modelCallLogs.subStage, like),
            ilike(modelCallLogs.dreamRunId, like),
            ilike(modelCallLogs.jobId, like),
            ilike(modelCallLogs.upstreamRequestId, like),
            ilike(modelCallLogs.errorMessage, like),
            sql`exists (select 1 from unnest(coalesce(${modelCallLogs.entryShortIds}, '{}'::text[])) as sid where sid ilike ${like})`,
          )!,
        )
      }

      const whereExpr = filters.length ? and(...filters) : undefined
      const page = query.page
      const pageSize = query.pageSize
      const offset = (page - 1) * pageSize

      const [countRows, rows] = await Promise.all([
        deps.db
          .select({ total: sql<string>`count(*)` })
          .from(modelCallLogs)
          .where(whereExpr),
        deps.db
          .select({
            id: modelCallLogs.id,
            modelKind: modelCallLogs.modelKind,
            purpose: modelCallLogs.purpose,
            subStage: modelCallLogs.subStage,
            triggerSource: modelCallLogs.triggerSource,
            taskKind: modelCallLogs.taskKind,
            baseUrlHost: modelCallLogs.baseUrlHost,
            requestedModel: modelCallLogs.requestedModel,
            responseModel: modelCallLogs.responseModel,
            reasoningEffort: modelCallLogs.reasoningEffort,
            reasoningFallback: modelCallLogs.reasoningFallback,
            isStream: modelCallLogs.isStream,
            status: modelCallLogs.status,
            httpStatus: modelCallLogs.httpStatus,
            errorCategory: modelCallLogs.errorCategory,
            errorMessage: modelCallLogs.errorMessage,
            attemptCount: modelCallLogs.attemptCount,
            durationMs: modelCallLogs.durationMs,
            ttftMs: modelCallLogs.ttftMs,
            finishReason: modelCallLogs.finishReason,
            usageStatus: modelCallLogs.usageStatus,
            promptTokens: modelCallLogs.promptTokens,
            completionTokens: modelCallLogs.completionTokens,
            totalTokens: modelCallLogs.totalTokens,
            cachedPromptTokens: modelCallLogs.cachedPromptTokens,
            cacheWriteTokens: modelCallLogs.cacheWriteTokens,
            reasoningTokens: modelCallLogs.reasoningTokens,
            inputCount: modelCallLogs.inputCount,
            inputChars: modelCallLogs.inputChars,
            outputChars: modelCallLogs.outputChars,
            entryShortIds: modelCallLogs.entryShortIds,
            dreamRunId: modelCallLogs.dreamRunId,
            jobId: modelCallLogs.jobId,
            apiKeyId: modelCallLogs.apiKeyId,
            createdAt: modelCallLogs.createdAt,
            hasPreview: sql<boolean>`${modelCallLogs.payloadPreview} is not null`,
          })
          .from(modelCallLogs)
          .where(whereExpr)
          .orderBy(desc(modelCallLogs.createdAt), desc(modelCallLogs.id))
          .limit(pageSize)
          .offset(offset),
      ])

      const total = toInt(countRows[0]?.total)
      const totalPages = Math.max(1, Math.ceil(total / pageSize))

      return c.json(
        {
          items: rows.map((r) => toLogListItem(r, Boolean(r.hasPreview), config.pricing)),
          total,
          page,
          pageSize,
          totalPages,
          snapshotBefore: snapshotBefore.toISOString(),
        },
        200,
      )
    })
    .openapi(logDetailRoute, async (c) => {
      const { id } = c.req.valid('param')
      const [rows, config] = await Promise.all([
        deps.db.select().from(modelCallLogs).where(eq(modelCallLogs.id, id)).limit(1),
        loadModelUsageConfig(deps.db),
      ])
      const row = rows[0]
      if (!row) throw new MemoryError(404, '调用日志不存在')

      const entryIds = row.entryIds ?? []
      const shortIds = row.entryShortIds ?? []
      let resolvedEntries: {
        id: string
        shortId: string
        title: string | null
        deleted: boolean
      }[] = []
      if (entryIds.length > 0) {
        const entryRows = await deps.db
          .select({
            id: entries.id,
            shortId: entries.shortId,
            title: entries.title,
            deletedAt: entries.deletedAt,
          })
          .from(entries)
          .where(inArray(entries.id, entryIds))
        const byId = new Map(entryRows.map((e) => [e.id, e]))
        resolvedEntries = entryIds.map((entryId, idx) => {
          const found = byId.get(entryId)
          if (found) {
            return {
              id: found.id,
              shortId: found.shortId,
              title: found.title,
              deleted: found.deletedAt !== null,
            }
          }
          return {
            id: entryId,
            shortId: shortIds[idx] ?? '',
            title: null,
            deleted: true,
          }
        })
      } else if (shortIds.length > 0) {
        const entryRows = await deps.db
          .select({
            id: entries.id,
            shortId: entries.shortId,
            title: entries.title,
            deletedAt: entries.deletedAt,
          })
          .from(entries)
          .where(inArray(entries.shortId, shortIds))
        const byShort = new Map(entryRows.map((e) => [e.shortId, e]))
        resolvedEntries = shortIds.map((sid) => {
          const found = byShort.get(sid)
          if (found) {
            return {
              id: found.id,
              shortId: found.shortId,
              title: found.title,
              deleted: found.deletedAt !== null,
            }
          }
          return {
            id: '',
            shortId: sid,
            title: null,
            deleted: true,
          }
        })
      }

      return c.json(
        {
          ...toLogListItem(row, row.payloadPreview !== null, config.pricing),
          upstreamRequestId: row.upstreamRequestId,
          retryAttempts: row.retryAttempts,
          entryIds,
          entries: resolvedEntries,
          payloadPreview: row.payloadPreview,
        },
        200,
      )
    })
    .openapi(getConfigRoute, async (c) => {
      const [now, config] = await Promise.all([databaseNow(deps.db), loadModelUsageConfig(deps.db)])
      return c.json(toPublicModelUsageConfig(config, now.getTime()), 200)
    })
    .openapi(putConfigRoute, async (c) => {
      const body = c.req.valid('json')
      const updated = await saveModelUsageConfig(deps.db, body)
      deps.modelCallRecorder?.invalidateConfigCache()
      return c.json(updated, 200)
    })
    .openapi(purgeRoute, async (c) => {
      let body: PurgeModelUsageRequest = {}
      const rawText = await c.req.text()
      if (rawText.trim()) {
        let json: unknown
        try {
          json = JSON.parse(rawText)
        } catch {
          throw new MemoryError(400, '请求体不是合法的 JSON')
        }
        const parsed = PurgeModelUsageRequest.safeParse(json)
        if (!parsed.success) {
          throw new MemoryError(400, parsed.error.issues[0]?.message ?? '请求参数无效')
        }
        body = parsed.data
      }

      // 清理前先刷盘内存缓冲，防止在途遥测在清理后补写回表
      await deps.modelCallRecorder?.flush()

      if (body.beforeDays !== undefined) {
        const [deletedLogsRows, deletedDailyRows] = await Promise.all([
          deps.db.execute<{ cnt: number }>(sql`
            with d as (
              delete from ${modelCallLogs}
              where ${modelCallLogs.createdAt} < now() - make_interval(days => ${body.beforeDays}::int)
              returning 1
            )
            select count(*)::int as cnt from d
          `),
          deps.db.execute<{ cnt: number }>(sql`
            with d as (
              delete from ${modelUsageDaily}
              where ${modelUsageDaily.dayUtc} < ((now() at time zone 'UTC')::date - ${body.beforeDays}::int)
              returning 1
            )
            select count(*)::int as cnt from d
          `),
        ])
        return c.json(
          {
            deletedLogs: toInt([...deletedLogsRows][0]?.cnt),
            deletedDaily: toInt([...deletedDailyRows][0]?.cnt),
          },
          200,
        )
      }

      const [deletedLogsRows, deletedDailyRows] = await Promise.all([
        deps.db.execute<{ cnt: number }>(sql`
          with d as (
            delete from ${modelCallLogs}
            returning 1
          )
          select count(*)::int as cnt from d
        `),
        deps.db.execute<{ cnt: number }>(sql`
          with d as (
            delete from ${modelUsageDaily}
            returning 1
          )
          select count(*)::int as cnt from d
        `),
      ])
      return c.json(
        {
          deletedLogs: toInt([...deletedLogsRows][0]?.cnt),
          deletedDaily: toInt([...deletedDailyRows][0]?.cnt),
        },
        200,
      )
    })
}
