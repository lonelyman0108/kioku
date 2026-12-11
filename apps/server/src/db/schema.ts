import type {
  ArchivedHistoryNote,
  AuditActorType,
  AuditCategory,
  AuditOutcome,
  AuditTargetType,
  BootMode,
  CredentialFieldMeta,
  CredentialKind,
  DreamSecretWarning,
  DreamSuggestionKind,
  DreamSuggestionStatus,
  EntryDiffMeta,
  EntryEventType,
  EntryKind,
  EntrySnapshot,
  ModelCallPurpose,
  ModelCallStatus,
  ModelCallSubStage,
  ModelCallTaskKind,
  ModelCallTriggerSource,
  ModelErrorCategory,
  ModelKind,
  ModelPayloadPreview,
  ModelRetryAttempt,
  ModelUsageStatus,
  ProposedLinkItem,
  ProposedSectionPatch,
  ReasoningEffort,
  RuntimeFamily,
} from '@kioku/contracts'
import { sql } from 'drizzle-orm'
import {
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core'

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' })
const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' })

// 整个实例共用同一个向量维度（1024 维在 pgvector HNSW 索引上限 2000 之内）
export const EMBEDDING_DIMENSIONS = 1024

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()

// ---- 单人账号、会话与实例配置 ----

export const accounts = pgTable('accounts', {
  id: uuid().primaryKey().defaultRandom(),
  username: text().notNull().unique(),
  displayName: text().notNull(),
  passwordHash: text().notNull(),
  createdAt: createdAt(),
})

export const sessions = pgTable(
  'sessions',
  {
    id: uuid().primaryKey().defaultRandom(),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    tokenHash: text().notNull().unique(),
    clientAddress: text(),
    userAgent: text(),
    createdAt: createdAt(),
    lastActiveAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    index('sessions_account_idx').on(t.accountId),
    index('sessions_expires_idx').on(t.expiresAt),
  ],
)

export const settings = pgTable('settings', {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedAt: updatedAt(),
})

// ---- 终端访问密钥与浏览器设备授权 ----

export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    runtimeFamily: text().$type<RuntimeFamily>().notNull().default('generic'),
    prefix: text().notNull().unique(),
    secretHash: text().notNull(),
    envs: text()
      .array()
      .notNull()
      .default(sql`'{}'`),
    // null 表示不限场域；非 null 时为硬性静态场域边界
    allowedRealms: text().array(),
    // 可空：仅作为启动加载与召回的默认聚焦场域，不影响 allowed_realms 安全边界
    focusRealms: text().array(),
    canWrite: boolean().notNull().default(true),
    canResolveCredentials: boolean().notNull().default(false),
    canRevealCredentials: boolean().notNull().default(false),
    createdAt: createdAt(),
    lastUsedAt: timestamp({ withTimezone: true }),
    revokedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    check(
      'api_keys_reveal_requires_resolve',
      sql`not ${t.canRevealCredentials} or ${t.canResolveCredentials}`,
    ),
  ],
)

export interface DeviceGrantPlatform {
  runtimeFamily: RuntimeFamily
  clientName: string | null
}

export type DeviceGrantSelection =
  | { runtimeFamily: RuntimeFamily; skip: true }
  | {
      runtimeFamily: RuntimeFamily
      keyName: string
    }

export const deviceGrants = pgTable(
  'device_grants',
  {
    id: uuid().primaryKey().defaultRandom(),
    deviceHash: text().notNull().unique(),
    userHash: text().notNull().unique(),
    runtimeFamily: text().$type<RuntimeFamily>(),
    platforms: jsonb().$type<DeviceGrantPlatform[]>(),
    clientName: text(),
    clientAddress: text(),
    clientKey: text().notNull(),
    status: text().$type<'pending' | 'approved' | 'denied'>().notNull().default('pending'),
    selections: jsonb().$type<DeviceGrantSelection[]>(),
    keyName: text(),
    envs: text().array(),
    allowedRealms: text().array(),
    focusRealms: text().array(),
    canWrite: boolean(),
    canResolveCredentials: boolean(),
    canRevealCredentials: boolean(),
    approvedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    lastPolledAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index('device_grants_expires_idx').on(t.expiresAt),
    index('device_grants_client_key_idx').on(t.clientKey),
    check('device_grants_status_check', sql`${t.status} in ('pending', 'approved', 'denied')`),
    check(
      'device_grants_platforms_shape',
      sql`(${t.runtimeFamily} is null) <> (${t.platforms} is null)`,
    ),
    check(
      'device_grants_reveal_requires_resolve',
      sql`not coalesce(${t.canRevealCredentials}, false) or coalesce(${t.canResolveCredentials}, false)`,
    ),
  ],
)

// ---- 扁平核心记忆、向量、双链与版本历史 ----

export const entries = pgTable(
  'entries',
  {
    id: uuid().primaryKey().defaultRandom(),
    shortId: text().notNull().unique(),
    kind: text().$type<EntryKind>().notNull().default('entry'),
    title: text().notNull(),
    summary: text(),
    content: text().notNull(),
    disclosure: text(),
    isPinned: boolean().notNull().default(false),
    bootMode: text().$type<BootMode>().notNull().default('none'),
    envs: text()
      .array()
      .notNull()
      .default(sql`'{}'`),
    realms: text()
      .array()
      .notNull()
      .default(sql`'{}'`),
    projects: text()
      .array()
      .notNull()
      .default(sql`'{}'`),
    runtimes: text()
      .array()
      .notNull()
      .default(sql`'{}'`),
    topics: text()
      .array()
      .notNull()
      .default(sql`'{}'`),
    deviceKey: text(),
    projectSlug: text(),
    sessionId: text(),
    episodeTurnHashes: text().array(),
    // 写入时同步拼接短 ID、主题与场景标签，保证下方 generated 全文索引列只调用不可变函数
    searchTags: text().notNull().default(''),
    validTo: timestamp({ withTimezone: true }),
    verifiedAt: timestamp({ withTimezone: true }),
    lastChangeSummary: text(),
    version: integer().notNull().default(1),
    dreamCheckedVersion: integer().notNull().default(0),
    // 按每次会话摘要抽取分组计数（非单次 prompt.submit），保持 0 <= recall_used_count <= recall_injected_count
    recallInjectedCount: integer().notNull().default(0),
    recallUsedCount: integer().notNull().default(0),
    lastRecalledAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp({ withTimezone: true }),
    fts: tsvector().generatedAlwaysAs(
      sql`setweight(to_tsvector('kioku_zh'::regconfig, coalesce(title, '')), 'A') || setweight(to_tsvector('kioku_zh'::regconfig, coalesce(summary, '') || ' ' || coalesce(disclosure, '') || ' ' || coalesce(search_tags, '')), 'B') || setweight(to_tsvector('kioku_zh'::regconfig, content), 'C')`,
    ),
  },
  (t) => [
    index('entries_fts_idx').using('gin', t.fts),
    index('entries_realms_gin_idx').using('gin', t.realms),
    index('entries_projects_gin_idx').using('gin', t.projects),
    index('entries_topics_gin_idx').using('gin', t.topics),
    index('entries_episodes_scope_idx')
      .on(t.deviceKey, t.projectSlug, t.createdAt)
      .where(sql`${t.kind} = 'episode' and ${t.deletedAt} is null`),
    index('entries_episodes_session_idx')
      .on(t.deviceKey, t.projectSlug, t.sessionId, t.updatedAt.desc())
      .where(sql`${t.kind} = 'episode' and ${t.sessionId} is not null`),
    index('entries_pinned_active_idx')
      .on(t.createdAt, t.shortId)
      .where(sql`${t.isPinned} = true and ${t.deletedAt} is null`),
    index('entries_deleted_idx')
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} is not null`),
    check('entries_short_id_format', sql`${t.shortId} ~ '^m-[2-9a-hjkmnp-tv-z]{6,8}$'`),
    check('entries_kind_check', sql`${t.kind} in ('entry', 'episode')`),
    check('entries_episode_not_pinned', sql`${t.kind} <> 'episode' or not ${t.isPinned}`),
    check('entries_boot_mode_check', sql`${t.bootMode} in ('none', 'index', 'full')`),
    check('entries_boot_mode_pinned_sync', sql`${t.isPinned} = (${t.bootMode} <> 'none')`),
    check('entries_version_positive', sql`${t.version} >= 1`),
  ],
)

export const entryEmbeddings = pgTable(
  'entry_embeddings',
  {
    entryId: uuid()
      .notNull()
      .references(() => entries.id, { onDelete: 'cascade' }),
    model: text().notNull(),
    contentHash: text().notNull(),
    embedding: vector({ dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.entryId, t.model] }),
    index('entry_embeddings_hnsw_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
  ],
)

export const entryLinks = pgTable(
  'entry_links',
  {
    sourceEntryId: uuid()
      .notNull()
      .references(() => entries.id, { onDelete: 'cascade' }),
    targetShortId: text().notNull(),
    relation: text(),
    contextSnippet: text(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.sourceEntryId, t.targetShortId] }),
    index('entry_links_target_idx').on(t.targetShortId),
    check('entry_links_target_format', sql`${t.targetShortId} ~ '^m-[2-9a-hjkmnp-tv-z]{6,8}$'`),
  ],
)

export type ArchiveNoteSnapshot = Pick<EntrySnapshot, 'realms'>
export type EntryEventSnapshot = EntrySnapshot | ArchiveNoteSnapshot

export const entryEvents = pgTable(
  'entry_events',
  {
    id: bigserial({ mode: 'number' }).primaryKey(),
    entryId: uuid()
      .notNull()
      .references(() => entries.id, { onDelete: 'cascade' }),
    eventType: text().$type<EntryEventType>().notNull(),
    actor: text().notNull(),
    changeSummary: text(),
    diffMeta: jsonb().$type<EntryDiffMeta | null>(),
    occurredAt: timestamp({ withTimezone: true }),
    snapshot: jsonb().$type<EntryEventSnapshot>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('entry_events_entry_idx').on(t.entryId, t.id),
    check(
      'entry_events_type_check',
      sql`${t.eventType} in ('create', 'update', 'delete', 'undelete', 'restore', 'archive_note')`,
    ),
  ],
)

// ---- 极简托管加密凭据 ----

export const credentials = pgTable(
  'credentials',
  {
    id: uuid().primaryKey().defaultRandom(),
    slug: text().notNull().unique(),
    label: text().notNull(),
    description: text(),
    kind: text().$type<CredentialKind>().notNull().default('secret'),
    primaryField: text().notNull().default('value'),
    fieldMeta: jsonb()
      .$type<CredentialFieldMeta[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    // 从 secret === false 字段派生的明文检索索引；NULL 表示尚未回填
    uris: text().array(),
    username: text(),
    tags: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    allowedRealms: text().array(),
    ciphertext: bytea().notNull(),
    wrappedKey: bytea().notNull(),
    keyId: text().notNull(),
    lastUsedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('credentials_key_id_idx').on(t.keyId),
    check('credentials_slug_format', sql`${t.slug} ~ '^[a-z0-9][a-z0-9._-]{0,63}$'`),
    check(
      'credentials_kind_check',
      sql`${t.kind} in ('secret', 'login', 'api', 'database', 'ssh')`,
    ),
    check(
      'credentials_primary_field_format',
      sql`${t.primaryField} ~ '^[a-z0-9][a-z0-9_-]{0,63}$'`,
    ),
  ],
)

// ---- 会话轮次缓冲与整理待确认建议 ----

export const turnBuffer = pgTable(
  'turn_buffer',
  {
    id: bigserial({ mode: 'number' }).primaryKey(),
    keyId: uuid()
      .notNull()
      .references(() => apiKeys.id, { onDelete: 'cascade' }),
    deviceKey: text().notNull().default(''),
    projectSlug: text().notNull().default(''),
    sessionId: text().notNull(),
    turnHash: text(),
    userText: text().notNull(),
    replyText: text().notNull(),
    recalledShortIds: text()
      .array()
      .notNull()
      .default(sql`'{}'`),
    createdAt: createdAt(),
  },
  (t) => [index('turn_buffer_scope_idx').on(t.deviceKey, t.projectSlug, t.id)],
)

export const dreamSuggestions = pgTable(
  'dream_suggestions',
  {
    id: uuid().primaryKey().defaultRandom(),
    kind: text().$type<DreamSuggestionKind>().notNull(),
    entryIds: uuid().array().notNull(),
    entryVersions: integer().array().notNull(),
    keepId: uuid(),
    proposedTitle: text(),
    proposedSummary: text(),
    proposedContent: text(),
    proposedDisclosure: text(),
    proposedChangeSummary: text(),
    archivedNotes: jsonb().$type<ArchivedHistoryNote[] | null>(),
    proposedTopics: text().array(),
    proposedEnvs: text().array(),
    proposedRealms: text().array(),
    proposedProjects: text().array(),
    proposedRuntimes: text().array(),
    proposedLinks: jsonb().$type<ProposedLinkItem[] | null>(),
    proposedBootMode: text().$type<BootMode | null>(),
    proposedPatch: jsonb().$type<ProposedSectionPatch | null>(),
    secretWarnings: jsonb().$type<DreamSecretWarning[] | null>(),
    priority: integer().notNull().default(0),
    reason: text().notNull(),
    fingerprint: text().notNull().unique(),
    status: text().$type<DreamSuggestionStatus>().notNull().default('pending'),
    createdAt: createdAt(),
    decidedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index('dream_suggestions_status_idx').on(t.status, t.createdAt),
    uniqueIndex('dream_suggestions_pending_link_entries_uidx')
      .on(sql`(${t.entryIds}[1])`)
      .where(
        sql`${t.status} = 'pending' and ${t.kind} = 'link_entries' and array_length(${t.entryIds}, 1) = 1`,
      ),
    check(
      'dream_suggestions_kind_check',
      sql`${t.kind} in ('distill_episode', 'merge_duplicates', 'mark_stale', 'update', 'tidy', 'link_entries', 'adjust_boot_mode')`,
    ),
    check(
      'dream_suggestions_boot_mode_check',
      sql`${t.proposedBootMode} is null or ${t.proposedBootMode} in ('none', 'index', 'full')`,
    ),
    check('dream_suggestions_status_check', sql`${t.status} in ('pending', 'applied', 'rejected')`),
    check(
      'dream_suggestions_entries_check',
      sql`cardinality(${t.entryIds}) >= 1 and cardinality(${t.entryIds}) = cardinality(${t.entryVersions})`,
    ),
  ],
)

// ---- 模型调用日志与日级用量汇总 ----

export const modelCallLogs = pgTable(
  'model_call_logs',
  {
    id: uuid().primaryKey().defaultRandom(),
    modelKind: text().$type<ModelKind>().notNull(),
    purpose: text().$type<ModelCallPurpose>().notNull(),
    subStage: text().$type<ModelCallSubStage | null>(),
    triggerSource: text().$type<ModelCallTriggerSource>().notNull(),
    taskKind: text().$type<ModelCallTaskKind | null>(),
    baseUrlHost: text().notNull(),
    requestedModel: text().notNull(),
    responseModel: text(),
    upstreamRequestId: text(),
    reasoningEffort: text().$type<ReasoningEffort | null>(),
    reasoningFallback: boolean().notNull().default(false),
    isStream: boolean().notNull().default(false),
    status: text().$type<ModelCallStatus>().notNull(),
    httpStatus: integer(),
    errorCategory: text().$type<ModelErrorCategory | null>(),
    errorMessage: text(),
    attemptCount: integer().notNull().default(1),
    retryAttempts: jsonb().$type<ModelRetryAttempt[] | null>(),
    durationMs: integer().notNull(),
    ttftMs: integer(),
    finishReason: text(),
    usageStatus: text().$type<ModelUsageStatus>().notNull(),
    promptTokens: integer(),
    completionTokens: integer(),
    totalTokens: integer(),
    cachedPromptTokens: integer(),
    cacheWriteTokens: integer(),
    reasoningTokens: integer(),
    inputCount: integer().notNull().default(1),
    inputChars: integer().notNull().default(0),
    outputChars: integer().notNull().default(0),
    entryIds: uuid().array(),
    entryShortIds: text().array(),
    dreamRunId: text(),
    jobId: text(),
    apiKeyId: uuid(),
    payloadPreview: jsonb().$type<ModelPayloadPreview | null>(),
    createdAt: createdAt(),
  },
  (t) => [
    index('model_call_logs_created_id_idx').on(t.createdAt.desc(), t.id.desc()),
    index('model_call_logs_purpose_created_idx').on(t.purpose, t.createdAt.desc()),
    index('model_call_logs_model_created_idx').on(
      t.modelKind,
      t.requestedModel,
      t.createdAt.desc(),
    ),
    index('model_call_logs_dream_run_idx')
      .on(t.dreamRunId)
      .where(sql`${t.dreamRunId} is not null`),
    index('model_call_logs_error_created_idx')
      .on(t.createdAt.desc())
      .where(sql`${t.status} <> 'ok'`),
    check('model_call_logs_model_kind_check', sql`${t.modelKind} in ('embedding', 'chat_llm')`),
    check('model_call_logs_status_check', sql`${t.status} in ('ok', 'error', 'cancelled')`),
    check(
      'model_call_logs_usage_status_check',
      sql`${t.usageStatus} in ('reported', 'partial', 'missing')`,
    ),
    check('model_call_logs_attempt_positive', sql`${t.attemptCount} >= 1`),
    check('model_call_logs_duration_nonneg', sql`${t.durationMs} >= 0`),
  ],
)

export const modelUsageDaily = pgTable(
  'model_usage_daily',
  {
    dayUtc: date({ mode: 'string' }).notNull(),
    modelKind: text().$type<ModelKind>().notNull(),
    requestedModel: text().notNull(),
    purpose: text().$type<ModelCallPurpose>().notNull(),
    costCurrency: text().notNull().default(''),
    callCount: integer().notNull().default(0),
    okCount: integer().notNull().default(0),
    errorCount: integer().notNull().default(0),
    cancelledCount: integer().notNull().default(0),
    usageReportedCount: integer().notNull().default(0),
    promptTokens: bigint({ mode: 'number' }).notNull().default(0),
    completionTokens: bigint({ mode: 'number' }).notNull().default(0),
    cachedPromptTokens: bigint({ mode: 'number' }).notNull().default(0),
    cacheWriteTokens: bigint({ mode: 'number' }).notNull().default(0),
    reasoningTokens: bigint({ mode: 'number' }).notNull().default(0),
    totalTokens: bigint({ mode: 'number' }).notNull().default(0),
    totalDurationMs: bigint({ mode: 'number' }).notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({
      columns: [t.dayUtc, t.modelKind, t.requestedModel, t.purpose, t.costCurrency],
    }),
    check('model_usage_daily_model_kind_check', sql`${t.modelKind} in ('embedding', 'chat_llm')`),
    check('model_usage_daily_cost_currency_check', sql`${t.costCurrency} in ('', 'USD', 'CNY')`),
  ],
)

// ---- 轻量安全与变更审计（无外键级联，仅记低频高危动作，按保留期定期清理） ----

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigserial({ mode: 'number' }).primaryKey(),
    category: text().$type<AuditCategory>().notNull(),
    action: text().notNull(),
    outcome: text().$type<AuditOutcome>().notNull(),
    actorType: text().$type<AuditActorType>().notNull(),
    actorId: uuid(),
    actorKeyPrefix: text(),
    actorName: text(),
    actorRuntime: text(),
    targetType: text().$type<AuditTargetType>(),
    targetId: text(),
    clientIp: text(),
    meta: jsonb().$type<Record<string, unknown> | null>(),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_logs_created_id_idx').on(t.createdAt.desc(), t.id.desc()),
    index('audit_logs_target_created_idx')
      .on(t.targetType, t.targetId, t.createdAt.desc(), t.id.desc())
      .where(sql`${t.targetType} is not null and ${t.targetId} is not null`),
    index('audit_logs_actor_key_created_idx')
      .on(t.actorKeyPrefix, t.createdAt.desc(), t.id.desc())
      .where(sql`${t.actorKeyPrefix} is not null`),
    check(
      'audit_logs_category_check',
      sql`${t.category} in ('credential', 'auth', 'key', 'data', 'config')`,
    ),
    check(
      'audit_logs_action_format',
      sql`${t.action} ~ '^[a-z][a-z0-9_]{1,31}\\.[a-z][a-z0-9_]{1,31}$'`,
    ),
    check('audit_logs_outcome_check', sql`${t.outcome} in ('ok', 'denied', 'error')`),
    check(
      'audit_logs_actor_type_check',
      sql`${t.actorType} in ('console', 'key', 'system', 'anonymous')`,
    ),
    check(
      'audit_logs_target_type_check',
      sql`${t.targetType} is null or ${t.targetType} in ('credential', 'api_key', 'device_grant', 'session', 'account', 'entry', 'transfer', 'settings')`,
    ),
  ],
)
