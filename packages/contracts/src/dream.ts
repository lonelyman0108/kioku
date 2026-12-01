import { z } from 'zod'

import { AllowedRealms } from './auth'
import {
  CredentialDescription,
  CredentialExtraFields,
  CredentialFieldMetaList,
  CredentialFieldName,
  CredentialKind,
  CredentialLabel,
  CredentialMeta,
  CredentialSlug,
} from './credentials'
import {
  ArchivedHistoryNote,
  BootMode,
  CaptureIntegrity,
  ChangeSummary,
  Disclosure,
  EntryContent,
  EntryDetailResponse,
  EntryKind,
  EntrySummary,
  EntryTitle,
  HygieneSweepFixKind,
  SceneSlugList,
  TopicList,
} from './entries'
import {
  CREDENTIAL_FIELD_PATTERN,
  CREDENTIAL_PLACEHOLDER_PREFIX,
  CREDENTIAL_SLUG_PATTERN,
  normalizeShortId,
  ShortId,
} from './links'
import { ReasoningEffort } from './settings'

export const DREAM_KINDS = [
  'distill_episode',
  'merge_duplicates',
  'mark_stale',
  'update',
  'tidy',
  'link_entries',
  'adjust_boot_mode',
  'extract_credential',
] as const
export const DreamSuggestionKind = z.enum(DREAM_KINDS).meta({ id: 'DreamSuggestionKind' })
export type DreamSuggestionKind = z.infer<typeof DreamSuggestionKind>

export const DREAM_KIND_NAMES: Record<DreamSuggestionKind, string> = {
  distill_episode: '提炼摘要',
  merge_duplicates: '合并重复',
  mark_stale: '标记过时',
  update: '更新内容',
  tidy: '规范精简',
  link_entries: '补全双链',
  adjust_boot_mode: '调整常驻',
  extract_credential: '提取凭据',
}

export const DREAM_MODES = ['standard', 'tidy', 'cross_memory'] as const
export const DreamMode = z.enum(DREAM_MODES)
export type DreamMode = z.infer<typeof DreamMode>

export const DREAM_SCOPES = ['incremental', 'full_corpus'] as const
export const DreamScope = z.enum(DREAM_SCOPES)
export type DreamScope = z.infer<typeof DreamScope>

export const ProposedLinkItem = z.object({
  targetShortId: ShortId,
  targetTitle: z.string().max(160).optional(),
  relation: z.string().trim().max(64).nullable().optional(),
  anchorHeading: z.string().trim().max(120).nullable().optional(),
  reason: z.string().trim().max(240).nullable().optional(),
})
export type ProposedLinkItem = z.infer<typeof ProposedLinkItem>

export const MERGED_PROPOSED_LINKS_MAX = 12

export const ProposedSectionPatch = z.object({
  sectionHeading: z.string().max(200),
  oldText: z.string().min(1),
  newText: z.string().min(1),
})
export type ProposedSectionPatch = z.infer<typeof ProposedSectionPatch>

export const DREAM_SYNC_STATES = [
  'fresh',
  'replayable',
  'already_satisfied',
  'conflicted',
  'target_deleted',
] as const
export const DreamSuggestionSyncState = z.enum(DREAM_SYNC_STATES)
export type DreamSuggestionSyncState = z.infer<typeof DreamSuggestionSyncState>

export const DREAM_APPLY_OUTCOMES = ['applied', 'rebased', 'already_satisfied'] as const
export const DreamApplyOutcome = z.enum(DREAM_APPLY_OUTCOMES)
export type DreamApplyOutcome = z.infer<typeof DreamApplyOutcome>

export const DREAM_SECRET_WARNINGS_MAX = 8
export const DREAM_SECRET_WARNING_LABEL_MAX = 64
export const DREAM_SECRET_WARNING_LOCATION_MAX = 80
export const DREAM_SECRET_WARNING_ANCHOR_MAX = 80
export const DREAM_SECRET_WARNING_SNIPPET_MAX = 48

export const DREAM_SECRET_WARNING_SOURCES = ['deterministic', 'llm'] as const
export const DreamSecretWarningSource = z.enum(DREAM_SECRET_WARNING_SOURCES)
export type DreamSecretWarningSource = z.infer<typeof DreamSecretWarningSource>

export const DreamSecretWarning = z.object({
  label: z.string().trim().min(1).max(DREAM_SECRET_WARNING_LABEL_MAX),
  credentialKind: CredentialKind.optional(),
  suggestedSlug: CredentialSlug.optional(),
  suggestedFields: z.array(CredentialFieldName).max(12).optional(),
  location: z.string().trim().min(1).max(DREAM_SECRET_WARNING_LOCATION_MAX).optional(),
  lineStart: z.number().int().min(1).max(100_000).optional(),
  lineEnd: z.number().int().min(1).max(100_000).optional(),
  anchorText: z.string().trim().min(1).max(DREAM_SECRET_WARNING_ANCHOR_MAX).optional(),
  maskedSnippet: z.string().trim().min(1).max(DREAM_SECRET_WARNING_SNIPPET_MAX).optional(),
  source: DreamSecretWarningSource.optional(),
})
export type DreamSecretWarning = z.infer<typeof DreamSecretWarning>

function isExactCredentialPlaceholder(value: string): boolean {
  if (!value.startsWith(CREDENTIAL_PLACEHOLDER_PREFIX) || !value.endsWith('}}')) return false
  const inner = value.slice(CREDENTIAL_PLACEHOLDER_PREFIX.length, -2)
  const hashIdx = inner.indexOf('#')
  if (hashIdx === -1) return CREDENTIAL_SLUG_PATTERN.test(inner)
  if (inner.indexOf('#', hashIdx + 1) !== -1) return false
  const slug = inner.slice(0, hashIdx)
  const field = inner.slice(hashIdx + 1)
  return CREDENTIAL_SLUG_PATTERN.test(slug) && CREDENTIAL_FIELD_PATTERN.test(field)
}

export const CredentialContentReplacement = z
  .object({
    start: z.number().int().min(0),
    end: z.number().int().min(0),
    placeholder: z.string().trim().min(1).max(160),
  })
  .superRefine((val, ctx) => {
    if (val.end <= val.start) {
      ctx.addIssue({
        code: 'custom',
        path: ['end'],
        message: '替换区间结束位置必须大于起始位置',
      })
    }
    if (!isExactCredentialPlaceholder(val.placeholder)) {
      ctx.addIssue({
        code: 'custom',
        path: ['placeholder'],
        message: '替换内容必须为合法的凭据占位符',
      })
    }
  })
export type CredentialContentReplacement = z.infer<typeof CredentialContentReplacement>

export const DREAM_STATUSES = ['pending', 'applied', 'rejected'] as const
export const DreamSuggestionStatus = z.enum(DREAM_STATUSES)
export type DreamSuggestionStatus = z.infer<typeof DreamSuggestionStatus>

export const DREAM_TRIGGERS = ['scheduled', 'manual'] as const
export const DreamTrigger = z.enum(DREAM_TRIGGERS)
export type DreamTrigger = z.infer<typeof DreamTrigger>

export const DREAM_OUTCOMES = ['ok', 'partial', 'skipped', 'cancelled', 'failed'] as const
export const DreamOutcome = z.enum(DREAM_OUTCOMES)
export type DreamOutcome = z.infer<typeof DreamOutcome>

export const EMBEDDING_BACKFILL_OUTCOMES = ['ok', 'cancelled', 'failed'] as const
export const EmbeddingBackfillOutcome = z.enum(EMBEDDING_BACKFILL_OUTCOMES)
export type EmbeddingBackfillOutcome = z.infer<typeof EmbeddingBackfillOutcome>

export const EmbeddingBackfillRunSummary = z.object({
  id: z.string(),
  outcome: EmbeddingBackfillOutcome,
  processed: z.number().int().min(0),
  total: z.number().int().min(0),
  updated: z.number().int().min(0),
  model: z.string().nullable(),
  error: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string(),
})
export type EmbeddingBackfillRunSummary = z.infer<typeof EmbeddingBackfillRunSummary>

export const EmbeddingBackfillState = z.object({
  running: z.boolean(),
  processed: z.number().int().min(0),
  total: z.number().int().min(0),
  model: z.string().nullable(),
  lastFinishedAt: z.string().nullable(),
  lastOutcome: EmbeddingBackfillOutcome.nullable(),
  lastUpdatedCount: z.number().int().min(0),
  lastError: z.string().nullable(),
  recentRuns: z.array(EmbeddingBackfillRunSummary).optional(),
})
export type EmbeddingBackfillState = z.infer<typeof EmbeddingBackfillState>

export const CancelTaskResponse = z.object({
  cancelled: z.boolean(),
})
export type CancelTaskResponse = z.infer<typeof CancelTaskResponse>

export const DreamProgress = z.object({
  mode: DreamMode,
  stage: z.string().optional(),
  processed: z.number().int().min(0),
  total: z.number().int().min(0),
  suggested: z.number().int().min(0),
  failed: z.number().int().min(0),
})
export type DreamProgress = z.infer<typeof DreamProgress>

export const DreamFailedItem = z.object({
  shortId: ShortId,
  title: z.string(),
  kind: z.string(),
  reason: z.string(),
})
export type DreamFailedItem = z.infer<typeof DreamFailedItem>

export const DREAM_QUEUE_LIMIT = 5

export const DreamRunParams = z.object({
  scope: DreamScope.optional(),
  limit: z.number().int().min(1).max(200).optional(),
  all: z.boolean().optional(),
  pinnedFirst: z.boolean().optional(),
  targetShortIds: z.array(ShortId).min(1).max(200).optional(),
})
export type DreamRunParams = z.infer<typeof DreamRunParams>

export function normalizeDreamRunParams(
  input:
    | {
        scope?: DreamScope | undefined
        limit?: number | undefined
        all?: boolean | undefined
        pinnedFirst?: boolean | undefined
        targetShortIds?: readonly string[] | undefined
      }
    | null
    | undefined,
): DreamRunParams | undefined {
  if (!input) return undefined
  const targetShortIds = input.targetShortIds?.length
    ? [...new Set(input.targetShortIds.map(normalizeShortId))].sort()
    : undefined
  const params: DreamRunParams = {
    ...(input.scope !== undefined ? { scope: input.scope } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
    ...(input.all !== undefined ? { all: input.all } : {}),
    ...(input.pinnedFirst !== undefined ? { pinnedFirst: input.pinnedFirst } : {}),
    ...(targetShortIds?.length ? { targetShortIds } : {}),
  }
  return Object.keys(params).length > 0 ? params : undefined
}

export function dreamTaskSignature(input: {
  mode?: DreamMode | undefined
  scope?: DreamScope | undefined
  limit?: number | undefined
  all?: boolean | undefined
  pinnedFirst?: boolean | undefined
  targetShortIds?: readonly string[] | undefined
}): string {
  const mode: DreamMode =
    input.mode === 'tidy' || input.mode === 'cross_memory' ? input.mode : 'standard'
  const ids = input.targetShortIds?.length
    ? [...new Set(input.targetShortIds.map(normalizeShortId))].sort()
    : []
  const all = Boolean(input.all)
  const scope =
    mode === 'cross_memory'
      ? (input.scope ?? (ids.length ? 'incremental' : 'full_corpus'))
      : (input.scope ?? '')
  const pinnedFirst = mode === 'tidy' ? input.pinnedFirst !== false : Boolean(input.pinnedFirst)
  const limit =
    mode === 'tidy'
      ? all || ids.length > 0
        ? ''
        : String(input.limit ?? 10)
      : input.limit !== undefined
        ? String(input.limit)
        : ''
  return `${mode}|scope=${scope}|limit=${limit}|all=${all ? '1' : '0'}|pin=${pinnedFirst ? '1' : '0'}|ids=${ids.join(',')}`
}

export const DreamRunSummary = z.object({
  id: z.string(),
  trigger: DreamTrigger,
  mode: DreamMode.optional(),
  outcome: DreamOutcome,
  considered: z.number().int(),
  suggested: z.number().int(),
  error: z.string().nullable(),
  failedItems: z.array(DreamFailedItem).optional(),
  retriedCount: z.number().int().min(0).optional(),
  abortedReason: z.string().nullable().optional(),
  params: DreamRunParams.optional(),
  retriedByRunId: z.string().optional(),
  createdAt: z.string(),
})
export type DreamRunSummary = z.infer<typeof DreamRunSummary>

export const QueuedDreamTask = z.object({
  id: z.string(),
  mode: DreamMode,
  trigger: DreamTrigger,
  params: DreamRunParams.optional(),
  targetCount: z.number().int().min(0).optional(),
  enqueuedAt: z.string(),
})
export type QueuedDreamTask = z.infer<typeof QueuedDreamTask>

export const DreamModeScheduleState = z.object({
  enabled: z.boolean(),
  intervalHours: z.number().int(),
  lastRunAt: z.string().nullable(),
  nextRunAt: z.string().nullable(),
})
export type DreamModeScheduleState = z.infer<typeof DreamModeScheduleState>

export const DreamState = z.object({
  enabled: z.boolean(),
  intervalHours: z.number().int(),
  schedules: z
    .object({
      standard: DreamModeScheduleState,
      crossMemory: DreamModeScheduleState,
      tidy: DreamModeScheduleState,
    })
    .optional(),
  running: z.boolean(),
  progress: DreamProgress.nullable().optional(),
  activeJobId: z.string().nullable().optional(),
  activeTask: QueuedDreamTask.nullable().optional(),
  queued: z.array(QueuedDreamTask).optional(),
  queueLimit: z.number().int().min(1).optional(),
  lastRunAt: z.string().nullable(),
  lastOutcome: DreamOutcome.nullable(),
  lastError: z.string().nullable(),
  recentRuns: z.array(DreamRunSummary),
})
export type DreamState = z.infer<typeof DreamState>

export const DreamEntrySnapshot = z.object({
  id: z.uuid(),
  shortId: ShortId,
  kind: EntryKind,
  title: z.string(),
  summary: z.string().nullable().optional(),
  content: z.string(),
  disclosure: z.string().nullable(),
  isPinned: z.boolean(),
  bootMode: BootMode.optional(),
  envs: z.array(z.string()),
  realms: z.array(z.string()),
  projects: z.array(z.string()),
  runtimes: z.array(z.string()),
  topics: z.array(z.string()),
  deviceKey: z.string().nullable().optional(),
  verifiedAt: z.string().nullable().optional(),
  lastChangeSummary: z.string().nullable().optional(),
  version: z.number().int(),
  updatedAt: z.string(),
})
export type DreamEntrySnapshot = z.infer<typeof DreamEntrySnapshot>

export const DreamSuggestionView = z.object({
  id: z.uuid(),
  kind: DreamSuggestionKind,
  entryIds: z.array(z.uuid()),
  entryVersions: z.array(z.number().int()),
  keepId: z.uuid().nullable(),
  entries: z.array(DreamEntrySnapshot),
  proposedTitle: z.string().nullable(),
  proposedSummary: z.string().nullable().optional(),
  proposedContent: z.string().nullable(),
  proposedDisclosure: z.string().nullable(),
  proposedChangeSummary: z.string().nullable().optional(),
  archivedNotes: z.array(ArchivedHistoryNote).nullable().optional(),
  proposedTopics: z.array(z.string()).nullable(),
  proposedEnvs: z.array(z.string()).nullable(),
  proposedRealms: z.array(z.string()).nullable(),
  proposedProjects: z.array(z.string()).nullable(),
  proposedRuntimes: z.array(z.string()).nullable(),
  proposedLinks: z.array(ProposedLinkItem).nullable().optional(),
  proposedBootMode: BootMode.nullable().optional(),
  secretWarnings: z.array(DreamSecretWarning).nullable().optional(),
  affectedBacklinkCount: z.number().int().min(0).optional(),
  syncState: DreamSuggestionSyncState.optional(),
  reason: z.string(),
  status: DreamSuggestionStatus,
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
})
export type DreamSuggestionView = z.infer<typeof DreamSuggestionView>

export const OrganizeModelSummary = z.object({
  configured: z.boolean(),
  providerName: z.string().nullable(),
  providerEnabled: z.boolean(),
  model: z.string().nullable(),
  label: z.string().nullable(),
  reasoningEffort: ReasoningEffort,
})
export type OrganizeModelSummary = z.infer<typeof OrganizeModelSummary>

export const InboxResponse = z.object({
  items: z.array(DreamSuggestionView),
  pendingCount: z.number().int(),
  tidyPendingCount: z.number().int().min(0),
  dreamState: DreamState,
  organizeModel: OrganizeModelSummary,
  embeddingBackfill: EmbeddingBackfillState.optional(),
})
export type InboxResponse = z.infer<typeof InboxResponse>

// 应用建议时可选附带编辑后的草稿字段（编辑后应用或分项应用）
export const ApplySuggestionRequest = z.object({
  title: EntryTitle.optional(),
  summary: EntrySummary.nullable().optional(),
  content: EntryContent.optional(),
  disclosure: Disclosure.nullable().optional(),
  changeSummary: ChangeSummary.nullable().optional(),
  applyArchivedNotes: z.boolean().optional(),
  topics: TopicList.optional(),
  envs: SceneSlugList.optional(),
  realms: SceneSlugList.optional(),
  projects: SceneSlugList.optional(),
  runtimes: SceneSlugList.optional(),
  isPinned: z.boolean().optional(),
  bootMode: BootMode.optional(),
  proposedLinks: z.array(ProposedLinkItem).optional(),
  expectedEntryVersions: z.array(z.number().int().min(1)).max(20).optional(),
})
export type ApplySuggestionRequest = z.infer<typeof ApplySuggestionRequest>

export const ApplySuggestionResponse = z.object({
  entry: z
    .object({
      id: z.uuid(),
      shortId: ShortId,
      title: z.string(),
      version: z.number().int().optional(),
      previousVersion: z.number().int().optional(),
    })
    .nullable(),
  redirectedBacklinkCount: z.number().int().min(0).optional(),
  outcome: DreamApplyOutcome.optional(),
})
export type ApplySuggestionResponse = z.infer<typeof ApplySuggestionResponse>

export const BatchApplySuggestionItem = z.object({
  id: z.uuid(),
  overrides: ApplySuggestionRequest.optional(),
})
export type BatchApplySuggestionItem = z.infer<typeof BatchApplySuggestionItem>

export const BatchApplySuggestionsRequest = z.object({
  items: z.array(BatchApplySuggestionItem).min(1).max(100),
})
export type BatchApplySuggestionsRequest = z.infer<typeof BatchApplySuggestionsRequest>

export const BATCH_APPLY_ITEM_STATUSES = [
  'applied',
  'rebased',
  'already_satisfied',
  'failed',
] as const
export const BatchApplyItemStatus = z.enum(BATCH_APPLY_ITEM_STATUSES)
export type BatchApplyItemStatus = z.infer<typeof BatchApplyItemStatus>

export const BatchApplySuggestionResult = z.object({
  id: z.uuid(),
  status: BatchApplyItemStatus,
  error: z.string().optional(),
  code: z.string().optional(),
  entry: ApplySuggestionResponse.shape.entry.optional(),
  redirectedBacklinkCount: z.number().int().min(0).optional(),
})
export type BatchApplySuggestionResult = z.infer<typeof BatchApplySuggestionResult>

export const BatchApplySuggestionsResponse = z.object({
  results: z.array(BatchApplySuggestionResult),
  appliedCount: z.number().int().min(0),
  rebasedCount: z.number().int().min(0),
  alreadySatisfiedCount: z.number().int().min(0),
  failedCount: z.number().int().min(0),
})
export type BatchApplySuggestionsResponse = z.infer<typeof BatchApplySuggestionsResponse>

export const TriggerDreamRequest = z.object({
  mode: DreamMode.default('standard'),
  scope: DreamScope.optional(),
  limit: z.number().int().min(1).max(200).optional(),
  all: z.boolean().optional(),
  pinnedFirst: z.boolean().optional(),
  targetShortIds: z.array(ShortId).min(1).max(200).optional(),
})
export type TriggerDreamRequest = z.infer<typeof TriggerDreamRequest>

export const DREAM_ENQUEUE_STATUSES = ['started', 'queued', 'rejected'] as const
export const DreamEnqueueStatus = z.enum(DREAM_ENQUEUE_STATUSES)
export type DreamEnqueueStatus = z.infer<typeof DreamEnqueueStatus>

export const TriggerDreamResponse = z.object({
  started: z.boolean(),
  status: DreamEnqueueStatus.optional(),
  position: z.number().int().min(0).optional(),
  jobId: z.string().nullable().optional(),
  runId: z.string().nullable(),
  reason: z.string().nullable().optional(),
})
export type TriggerDreamResponse = z.infer<typeof TriggerDreamResponse>

export const RemoveQueuedDreamResponse = z.object({
  removed: z.boolean(),
})
export type RemoveQueuedDreamResponse = z.infer<typeof RemoveQueuedDreamResponse>

export const ClearDreamQueueResponse = z.object({
  removed: z.number().int().min(0),
})
export type ClearDreamQueueResponse = z.infer<typeof ClearDreamQueueResponse>

export const DREAM_RETRY_SCOPES = ['failed_only', 'full'] as const
export const DreamRetryScope = z.enum(DREAM_RETRY_SCOPES)
export type DreamRetryScope = z.infer<typeof DreamRetryScope>

export const RetryDreamRunRequest = z.object({
  scope: DreamRetryScope.optional(),
})
export type RetryDreamRunRequest = z.infer<typeof RetryDreamRunRequest>

// ---- 编辑页主动单条规范整理与深度查重关联契约 ----

export const SingleTidyPreviewResponse = z.object({
  shortId: ShortId,
  baseVersion: z.number().int().min(1),
  needed: z.boolean(),
  reason: z.string(),
  preCleanedFixes: z.array(HygieneSweepFixKind),
  before: z.object({
    title: z.string(),
    summary: z.string().nullable(),
    content: z.string(),
    topics: z.array(z.string()),
    disclosure: z.string().nullable(),
  }),
  proposed: z.object({
    title: z.string(),
    summary: z.string().nullable(),
    content: z.string(),
    topics: z.array(z.string()),
    disclosure: z.string().nullable(),
    changeSummary: z.string(),
    archivedNotes: z.array(ArchivedHistoryNote),
  }),
  integrity: CaptureIntegrity,
  secretWarnings: z.array(DreamSecretWarning).optional(),
})
export type SingleTidyPreviewResponse = z.infer<typeof SingleTidyPreviewResponse>

export const SingleTidyApplyRequest = z.object({
  expectedVersion: z.number().int().min(1),
  title: EntryTitle,
  summary: EntrySummary.nullable(),
  content: EntryContent,
  topics: TopicList.optional(),
  disclosure: Disclosure.nullable().optional(),
  changeSummary: ChangeSummary.nullable().optional(),
  archivedNotes: z.array(ArchivedHistoryNote).max(20).optional(),
  applyArchivedNotes: z.boolean().optional(),
  stageToInbox: z.boolean().optional(),
  reason: z.string().trim().max(300).optional(),
  secretWarnings: z.array(DreamSecretWarning).max(DREAM_SECRET_WARNINGS_MAX).optional(),
})
export type SingleTidyApplyRequest = z.infer<typeof SingleTidyApplyRequest>

export const SingleTidyApplyResponse = z.object({
  stagedSuggestionId: z.uuid().nullable(),
  entry: EntryDetailResponse.nullable(),
})
export type SingleTidyApplyResponse = z.infer<typeof SingleTidyApplyResponse>

export const SingleCrossCheckResponse = z.object({
  shortId: ShortId,
  consideredNeighbors: z.number().int().min(0),
  createdCount: z.number().int().min(0),
  suggestions: z.array(DreamSuggestionView),
  retriedCount: z.number().int().min(0).optional(),
  warnings: z.array(z.string()).optional(),
})
export type SingleCrossCheckResponse = z.infer<typeof SingleCrossCheckResponse>

// ---- 待处理建议单轮无状态按说明修订契约 ----

export const REVISABLE_DREAM_KINDS = [
  'distill_episode',
  'update',
  'merge_duplicates',
  'tidy',
] as const
export const RevisableDreamKind = z.enum(REVISABLE_DREAM_KINDS)
export type RevisableDreamKind = z.infer<typeof RevisableDreamKind>

export const REVISE_INSTRUCTION_MAX = 500

export const ReviseSuggestionRequest = z.object({
  instruction: z
    .string()
    .trim()
    .min(1, '请输入修订说明')
    .max(REVISE_INSTRUCTION_MAX, `修订说明最多 ${REVISE_INSTRUCTION_MAX} 个字符`),
  title: EntryTitle.optional(),
  summary: EntrySummary.nullable().optional(),
  content: EntryContent.optional(),
  disclosure: Disclosure.nullable().optional(),
  changeSummary: ChangeSummary.nullable().optional(),
  topics: TopicList.optional(),
  envs: SceneSlugList.optional(),
  realms: SceneSlugList.optional(),
  projects: SceneSlugList.optional(),
  runtimes: SceneSlugList.optional(),
  bootMode: BootMode.optional(),
})
export type ReviseSuggestionRequest = z.infer<typeof ReviseSuggestionRequest>

export const ReviseSuggestionResponse = z.object({
  proposedTitle: z.string().nullable(),
  proposedSummary: z.string().nullable(),
  proposedContent: z.string(),
  proposedDisclosure: z.string().nullable(),
  proposedChangeSummary: z.string().nullable(),
  proposedTopics: z.array(z.string()).nullable(),
  proposedEnvs: z.array(z.string()).nullable(),
  proposedRealms: z.array(z.string()).nullable(),
  proposedProjects: z.array(z.string()).nullable(),
  proposedRuntimes: z.array(z.string()).nullable(),
  proposedBootMode: BootMode.nullable(),
  reason: z.string(),
  integrity: CaptureIntegrity,
  revisedEntryVersions: z.array(z.number().int().min(1)).optional(),
  secretWarnings: z.array(DreamSecretWarning).max(DREAM_SECRET_WARNINGS_MAX).optional(),
})
export type ReviseSuggestionResponse = z.infer<typeof ReviseSuggestionResponse>

// ---- 原子凭据提取与占位符替换契约 ----

export const EXTRACT_CREDENTIAL_MODES = ['create', 'update'] as const
export const ExtractCredentialMode = z.enum(EXTRACT_CREDENTIAL_MODES)
export type ExtractCredentialMode = z.infer<typeof ExtractCredentialMode>

export const ExtractCredentialRequest = z
  .object({
    mode: ExtractCredentialMode.default('create'),
    credentialId: z.uuid().optional(),
    slug: CredentialSlug.optional(),
    label: CredentialLabel.optional(),
    description: CredentialDescription.nullable().optional(),
    kind: CredentialKind.optional(),
    primaryField: CredentialFieldName.optional(),
    fieldMeta: CredentialFieldMetaList.optional(),
    fields: CredentialExtraFields,
    allowedRealms: AllowedRealms.nullable().optional(),
    targetShortId: ShortId.optional(),
    expectedVersion: z.number().int().min(1).optional(),
    replacements: z
      .array(CredentialContentReplacement)
      .min(1, '请至少提供一处替换区间')
      .max(32, '一次最多 32 项'),
    warningIndex: z
      .number()
      .int()
      .min(0)
      .max(DREAM_SECRET_WARNINGS_MAX - 1)
      .optional(),
  })
  .superRefine((val, ctx) => {
    if (val.mode === 'create') {
      if (!val.slug) {
        ctx.addIssue({
          code: 'custom',
          path: ['slug'],
          message: '请填写凭据标识',
        })
      }
      if (!val.label) {
        ctx.addIssue({
          code: 'custom',
          path: ['label'],
          message: '请填写名称',
        })
      }
    } else if (!val.credentialId) {
      ctx.addIssue({
        code: 'custom',
        path: ['credentialId'],
        message: '请选择已有凭据',
      })
    }
    if (Object.keys(val.fields).length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['fields'],
        message: '请至少填写一个凭据字段值',
      })
    }
    const sorted = val.replacements
      .map((r, index) => ({ start: r.start, end: r.end, index }))
      .sort((a, b) => a.start - b.start || a.end - b.end)
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i]!.start < sorted[i - 1]!.end) {
        ctx.addIssue({
          code: 'custom',
          path: ['replacements', sorted[i]!.index],
          message: '替换区间不能重叠',
        })
        break
      }
    }
  })
export type ExtractCredentialRequest = z.infer<typeof ExtractCredentialRequest>

export const ExtractCredentialResponse = z.object({
  credential: CredentialMeta,
  entryShortId: ShortId.optional(),
  entryVersion: z.number().int().min(1).optional(),
  replacedContent: z.string().optional(),
  suggestion: DreamSuggestionView.nullable().optional(),
  autoApplied: z.boolean().optional(),
  affectedSuggestionIds: z.array(z.uuid()).optional(),
})
export type ExtractCredentialResponse = z.infer<typeof ExtractCredentialResponse>
