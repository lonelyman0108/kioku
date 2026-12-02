import { z } from 'zod'

import { ModelKind, REASONING_EFFORTS } from './settings'

export const MODEL_CALL_PURPOSES = [
  'embed_entry',
  'embed_backfill',
  'recall_prompt',
  'recall_api',
  'recall_mcp',
  'recall_console',
  'recall_capture',
  'extract_episode',
  'capture_plan',
  'capture_refine',
  'single_tidy',
  'revise_suggestion',
  'dream_standard',
  'dream_tidy',
  'dream_cross_memory',
  'single_cross_check',
  'model_test',
] as const
export const ModelCallPurpose = z.enum(MODEL_CALL_PURPOSES)
export type ModelCallPurpose = z.infer<typeof ModelCallPurpose>

export const MODEL_CALL_SUB_STAGES = [
  'repair_json',
  'reconcile_locate',
  'reconcile_patch',
  'cluster',
  'habit',
  'episode',
  'links',
  'boot_trim',
  'fallback_probe',
] as const
export const ModelCallSubStage = z.enum(MODEL_CALL_SUB_STAGES)
export type ModelCallSubStage = z.infer<typeof ModelCallSubStage>

export const MODEL_CALL_TRIGGER_SOURCES = [
  'console',
  'agent_lifecycle',
  'agent_mcp',
  'agent_api',
  'scheduled',
  'system',
] as const
export const ModelCallTriggerSource = z.enum(MODEL_CALL_TRIGGER_SOURCES)
export type ModelCallTriggerSource = z.infer<typeof ModelCallTriggerSource>

export const MODEL_CALL_TASK_KINDS = ['fast', 'organize'] as const
export const ModelCallTaskKind = z.enum(MODEL_CALL_TASK_KINDS)
export type ModelCallTaskKind = z.infer<typeof ModelCallTaskKind>

export const MODEL_CALL_STATUSES = ['ok', 'error', 'cancelled'] as const
export const ModelCallStatus = z.enum(MODEL_CALL_STATUSES)
export type ModelCallStatus = z.infer<typeof ModelCallStatus>

export const MODEL_USAGE_STATUSES = ['reported', 'partial', 'missing'] as const
export const ModelUsageStatus = z.enum(MODEL_USAGE_STATUSES)
export type ModelUsageStatus = z.infer<typeof ModelUsageStatus>

export const MODEL_ERROR_CATEGORIES = [
  'rate_limit',
  'server',
  'timeout',
  'stream_truncated',
  'network',
  'auth',
  'quota',
  'not_found',
  'bad_request',
  'context_length',
  'length_limit',
  'cancelled',
  'unknown',
] as const
export const ModelErrorCategory = z.enum(MODEL_ERROR_CATEGORIES)
export type ModelErrorCategory = z.infer<typeof ModelErrorCategory>

export const MODEL_COST_CURRENCIES = ['USD', 'CNY'] as const
export const ModelCostCurrency = z.enum(MODEL_COST_CURRENCIES)
export type ModelCostCurrency = z.infer<typeof ModelCostCurrency>

export const MODEL_USAGE_RANGES = ['24h', '7d', '30d', '90d'] as const
export const ModelUsageRange = z.enum(MODEL_USAGE_RANGES)
export type ModelUsageRange = z.infer<typeof ModelUsageRange>

export const MODEL_USAGE_GRANULARITIES = ['hour', 'day'] as const
export const ModelUsageGranularity = z.enum(MODEL_USAGE_GRANULARITIES)
export type ModelUsageGranularity = z.infer<typeof ModelUsageGranularity>

export const MODEL_USAGE_RETENTION_DAYS = [7, 30, 90] as const
export const ModelUsageRetentionDays = z.union([z.literal(7), z.literal(30), z.literal(90)])
export type ModelUsageRetentionDays = z.infer<typeof ModelUsageRetentionDays>

export const MODEL_RETRY_ATTEMPT_KINDS = ['retry', 'downgrade', 'expand'] as const
export const ModelRetryAttemptKind = z.enum(MODEL_RETRY_ATTEMPT_KINDS)
export type ModelRetryAttemptKind = z.infer<typeof ModelRetryAttemptKind>

function safeEnum<const T extends readonly [string, ...string[]]>(values: T, fallback: T[number]) {
  const allowed = new Set<string>(values)
  return z.preprocess(
    (v) => (v === null ? v : typeof v === 'string' && allowed.has(v) ? v : fallback),
    z.enum(values),
  )
}

function safeNullableEnum<const T extends readonly [string, ...string[]]>(
  values: T,
  fallback: T[number] | null,
) {
  const allowed = new Set<string>(values)
  return z.preprocess(
    (v) => (v == null ? null : typeof v === 'string' && allowed.has(v) ? v : fallback),
    z.enum(values).nullable(),
  )
}

const SafeModelCallSubStage = safeNullableEnum(MODEL_CALL_SUB_STAGES, null)
const SafeModelCallTriggerSource = safeEnum(MODEL_CALL_TRIGGER_SOURCES, 'system')
const SafeModelCallTaskKind = safeNullableEnum(MODEL_CALL_TASK_KINDS, null)
const SafeReasoningEffort = safeNullableEnum(REASONING_EFFORTS, null)
const SafeModelErrorCategory = safeEnum(MODEL_ERROR_CATEGORIES, 'unknown')
const SafeNullableModelErrorCategory = safeNullableEnum(MODEL_ERROR_CATEGORIES, 'unknown')
const SafeModelUsageStatus = safeEnum(MODEL_USAGE_STATUSES, 'missing')
const SafeModelCostCurrency = safeNullableEnum(MODEL_COST_CURRENCIES, null)
const SafeModelRetryAttemptKind = safeEnum(MODEL_RETRY_ATTEMPT_KINDS, 'retry')

export const ModelRetryAttempt = z.object({
  attempt: z.number().int().min(1),
  kind: SafeModelRetryAttemptKind,
  httpStatus: z.number().int().nullable(),
  errorCategory: SafeNullableModelErrorCategory,
  durationMs: z.number().int().min(0),
  promptTokens: z.number().int().min(0).nullable(),
  completionTokens: z.number().int().min(0).nullable(),
  note: z.string().max(240).nullable(),
})
export type ModelRetryAttempt = z.infer<typeof ModelRetryAttempt>

export const ModelPayloadPreview = z.object({
  inputPreview: z.string(),
  outputPreview: z.string().nullable(),
  truncated: z.boolean(),
})
export type ModelPayloadPreview = z.infer<typeof ModelPayloadPreview>

export const ModelPricingRule = z.object({
  modelKind: ModelKind,
  model: z
    .string()
    .trim()
    .min(1, '请填写模型名称')
    .max(200, '模型名称最多 200 个字符')
    .regex(/^\P{Cc}*$/u, '模型名称不能含控制字符'),
  currency: ModelCostCurrency,
  inputPerMillion: z.number().finite().min(0).max(1_000_000),
  cachedInputPerMillion: z.number().finite().min(0).max(1_000_000).nullable().optional(),
  outputPerMillion: z.number().finite().min(0).max(1_000_000).nullable().optional(),
})
export type ModelPricingRule = z.infer<typeof ModelPricingRule>

export const ModelUsageConfigResponse = z.object({
  retentionDays: ModelUsageRetentionDays,
  capturePreview: z.boolean(),
  previewExpiresAt: z.string().nullable(),
  pricing: z.array(ModelPricingRule),
})
export type ModelUsageConfigResponse = z.infer<typeof ModelUsageConfigResponse>

export const UpdateModelUsageConfigRequest = z.object({
  retentionDays: ModelUsageRetentionDays.optional(),
  capturePreview: z.boolean().optional(),
  previewHours: z.number().int().min(1).max(168).nullable().optional(),
  pricing: z.array(ModelPricingRule).max(100).optional(),
})
export type UpdateModelUsageConfigRequest = z.infer<typeof UpdateModelUsageConfigRequest>

export const PurgeModelUsageRequest = z.object({
  beforeDays: z.number().int().min(1).max(3650).optional(),
})
export type PurgeModelUsageRequest = z.infer<typeof PurgeModelUsageRequest>

export const PurgeModelUsageResponse = z.object({
  deletedLogs: z.number().int().min(0),
  deletedDaily: z.number().int().min(0),
})
export type PurgeModelUsageResponse = z.infer<typeof PurgeModelUsageResponse>

export const ModelUsageCostTotal = z.object({
  currency: ModelCostCurrency,
  amountMicros: z.number().int().min(0),
  pricedCalls: z.number().int().min(0),
})
export type ModelUsageCostTotal = z.infer<typeof ModelUsageCostTotal>

export const ModelUsageOverviewQuery = z.object({
  range: ModelUsageRange.optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  modelKind: ModelKind.optional(),
  model: z.string().trim().min(1).max(200).optional(),
  purpose: ModelCallPurpose.optional(),
  triggerSource: ModelCallTriggerSource.optional(),
})
export type ModelUsageOverviewQuery = z.infer<typeof ModelUsageOverviewQuery>

export const ModelUsageSummary = z.object({
  totalCalls: z.number().int().min(0),
  okCalls: z.number().int().min(0),
  errorCalls: z.number().int().min(0),
  cancelledCalls: z.number().int().min(0),
  successRate: z.number().min(0).max(1).nullable(),
  usageReportedCalls: z.number().int().min(0),
  usageMissingCalls: z.number().int().min(0),
  promptTokens: z.number().int().min(0),
  completionTokens: z.number().int().min(0),
  cachedPromptTokens: z.number().int().min(0),
  cacheWriteTokens: z.number().int().min(0),
  cacheHitRate: z.number().min(0).max(1).nullable(),
  reasoningTokens: z.number().int().min(0),
  totalTokens: z.number().int().min(0),
  avgDurationMs: z.number().int().min(0).nullable(),
  p95DurationMs: z.number().int().min(0).nullable(),
  avgTtftMs: z.number().int().min(0).nullable(),
  estimatedCosts: z.array(ModelUsageCostTotal),
})
export type ModelUsageSummary = z.infer<typeof ModelUsageSummary>

export const ModelUsagePurposeStat = z.object({
  purpose: ModelCallPurpose,
  totalCalls: z.number().int().min(0),
  errorCalls: z.number().int().min(0),
  promptTokens: z.number().int().min(0),
  completionTokens: z.number().int().min(0),
  totalTokens: z.number().int().min(0),
  avgDurationMs: z.number().int().min(0).nullable(),
  estimatedCostMicros: z.number().int().min(0).nullable(),
  costCurrency: ModelCostCurrency.nullable(),
  estimatedCosts: z.array(ModelUsageCostTotal).optional(),
})
export type ModelUsagePurposeStat = z.infer<typeof ModelUsagePurposeStat>

export const ModelUsageModelStat = z.object({
  modelKind: ModelKind,
  model: z.string(),
  totalCalls: z.number().int().min(0),
  errorCalls: z.number().int().min(0),
  promptTokens: z.number().int().min(0),
  completionTokens: z.number().int().min(0),
  cachedPromptTokens: z.number().int().min(0),
  cacheHitRate: z.number().min(0).max(1).nullable(),
  totalTokens: z.number().int().min(0),
  avgDurationMs: z.number().int().min(0).nullable(),
  estimatedCostMicros: z.number().int().min(0).nullable(),
  costCurrency: ModelCostCurrency.nullable(),
  estimatedCosts: z.array(ModelUsageCostTotal).optional(),
})
export type ModelUsageModelStat = z.infer<typeof ModelUsageModelStat>

export const ModelUsageErrorCategoryStat = z.object({
  category: SafeModelErrorCategory,
  count: z.number().int().min(0),
})
export type ModelUsageErrorCategoryStat = z.infer<typeof ModelUsageErrorCategoryStat>

export const ModelUsageOverviewResponse = z.object({
  from: z.string(),
  to: z.string(),
  source: z.enum(['logs', 'daily']),
  summary: ModelUsageSummary,
  byPurpose: z.array(ModelUsagePurposeStat),
  byModel: z.array(ModelUsageModelStat),
  byErrorCategory: z.array(ModelUsageErrorCategoryStat),
})
export type ModelUsageOverviewResponse = z.infer<typeof ModelUsageOverviewResponse>

export const ModelUsageTimeseriesQuery = ModelUsageOverviewQuery.extend({
  granularity: ModelUsageGranularity.optional(),
})
export type ModelUsageTimeseriesQuery = z.infer<typeof ModelUsageTimeseriesQuery>

export const ModelUsageTimeseriesBucket = z.object({
  bucketStart: z.string(),
  totalCalls: z.number().int().min(0),
  errorCalls: z.number().int().min(0),
  promptTokens: z.number().int().min(0),
  completionTokens: z.number().int().min(0),
  cachedPromptTokens: z.number().int().min(0),
  reasoningTokens: z.number().int().min(0),
  totalTokens: z.number().int().min(0),
  estimatedCostMicros: z.number().int().min(0).nullable(),
  costCurrency: ModelCostCurrency.nullable(),
  estimatedCosts: z.array(ModelUsageCostTotal).optional(),
})
export type ModelUsageTimeseriesBucket = z.infer<typeof ModelUsageTimeseriesBucket>

export const ModelUsageTimeseriesResponse = z.object({
  from: z.string(),
  to: z.string(),
  granularity: ModelUsageGranularity,
  source: z.enum(['logs', 'daily']),
  buckets: z.array(ModelUsageTimeseriesBucket),
})
export type ModelUsageTimeseriesResponse = z.infer<typeof ModelUsageTimeseriesResponse>

export const ModelCallLogsQuery = z.object({
  range: ModelUsageRange.optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  modelKind: ModelKind.optional(),
  model: z.string().trim().min(1).max(200).optional(),
  purpose: ModelCallPurpose.optional(),
  status: ModelCallStatus.optional(),
  errorCategory: ModelErrorCategory.optional(),
  triggerSource: ModelCallTriggerSource.optional(),
  usageStatus: ModelUsageStatus.optional(),
  minDurationMs: z.coerce.number().int().min(0).max(3_600_000).optional(),
  retriedOnly: z.preprocess(
    (v) => (v === 'true' ? true : v === 'false' ? false : v),
    z.boolean().optional(),
  ),
  q: z.string().trim().min(1).max(200).optional(),
  dreamRunId: z.string().trim().min(1).max(160).optional(),
  jobId: z.string().trim().min(1).max(160).optional(),
  entryShortId: z.string().trim().min(1).max(32).optional(),
  before: z.iso.datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})
export type ModelCallLogsQuery = z.infer<typeof ModelCallLogsQuery>

export const ModelCallLogItem = z.object({
  id: z.string(),
  modelKind: ModelKind,
  purpose: ModelCallPurpose,
  subStage: SafeModelCallSubStage,
  triggerSource: SafeModelCallTriggerSource,
  taskKind: SafeModelCallTaskKind,
  baseUrlHost: z.string(),
  requestedModel: z.string(),
  responseModel: z.string().nullable(),
  reasoningEffort: SafeReasoningEffort,
  reasoningFallback: z.boolean(),
  isStream: z.boolean(),
  status: ModelCallStatus,
  httpStatus: z.number().int().nullable(),
  errorCategory: SafeNullableModelErrorCategory,
  errorMessage: z.string().nullable(),
  attemptCount: z.number().int().min(1),
  durationMs: z.number().int().min(0),
  ttftMs: z.number().int().min(0).nullable(),
  finishReason: z.string().nullable(),
  usageStatus: SafeModelUsageStatus,
  promptTokens: z.number().int().min(0).nullable(),
  completionTokens: z.number().int().min(0).nullable(),
  totalTokens: z.number().int().min(0).nullable(),
  cachedPromptTokens: z.number().int().min(0).nullable(),
  cacheWriteTokens: z.number().int().min(0).nullable(),
  reasoningTokens: z.number().int().min(0).nullable(),
  inputCount: z.number().int().min(0),
  inputChars: z.number().int().min(0),
  outputChars: z.number().int().min(0),
  estimatedCostMicros: z.number().int().min(0).nullable(),
  costCurrency: SafeModelCostCurrency,
  entryShortIds: z.array(z.string()),
  dreamRunId: z.string().nullable(),
  jobId: z.string().nullable(),
  apiKeyId: z.string().nullable(),
  hasPreview: z.boolean(),
  createdAt: z.string(),
})
export type ModelCallLogItem = z.infer<typeof ModelCallLogItem>

export const ModelCallLogListResponse = z.object({
  items: z.array(ModelCallLogItem),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(100),
  totalPages: z.number().int().min(1),
  snapshotBefore: z.iso.datetime({ offset: true }),
})
export type ModelCallLogListResponse = z.infer<typeof ModelCallLogListResponse>

export const ModelCallLogEntryRef = z.object({
  id: z.string(),
  shortId: z.string(),
  title: z.string().nullable(),
  deleted: z.boolean(),
})
export type ModelCallLogEntryRef = z.infer<typeof ModelCallLogEntryRef>

export const ModelCallLogDetail = ModelCallLogItem.extend({
  upstreamRequestId: z.string().nullable(),
  retryAttempts: z.array(ModelRetryAttempt).nullable(),
  entryIds: z.array(z.string()),
  entries: z.array(ModelCallLogEntryRef),
  payloadPreview: ModelPayloadPreview.nullable(),
})
export type ModelCallLogDetail = z.infer<typeof ModelCallLogDetail>
