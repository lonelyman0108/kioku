import {
  CREDENTIAL_TEMPLATES,
  getCredentialFieldLabel,
  isCompositeCredential,
  type BootBucket,
  type BootExcludeReason,
  type BootMode,
  type BootOmitReason,
  type CredentialFieldMeta,
  type CredentialKind,
  type DreamMode,
  type DreamOutcome,
  type DreamSuggestionKind,
  type DreamSuggestionSyncState,
  type DreamTrigger,
  type EntryActorKind,
  type EntryActorMeta,
  type EntryEventType,
  type EntryKind,
  type EntryTab,
  type HygieneSweepFixKind,
  type ModelCallPurpose,
  type ModelCallStatus,
  type ModelCallSubStage,
  type ModelCallTriggerSource,
  type ModelErrorCategory,
  type ModelKind,
  type ModelRetryAttemptKind,
  type ModelUsageRange,
  type ModelUsageStatus,
  type ReasoningEffort,
} from '@kioku/contracts'

import { activeLocale, t, type WebMessageKey } from './i18n'
import { icons } from './icons'
import { runtimeName } from './runtimes'

function reactiveRecord<K extends string>(
  keys: Readonly<Record<K, WebMessageKey>>,
): Record<K, string> {
  const target = {} as Record<K, string>
  for (const key of Object.keys(keys) as K[]) {
    const msgKey = keys[key]
    Object.defineProperty(target, key, {
      enumerable: true,
      configurable: false,
      get: () => t(msgKey),
    })
  }
  return target
}

export const entryKindLabels: Record<EntryKind, string> = reactiveRecord<EntryKind>({
  entry: 'labels.entryKind.entry',
  episode: 'labels.entryKind.episode',
})

export const entryTabLabels: Record<EntryTab, string> = reactiveRecord<EntryTab>({
  all: 'labels.entryTab.all',
  pinned: 'labels.entryTab.pinned',
  regular: 'labels.entryTab.regular',
  episodes: 'labels.entryTab.episodes',
  trash: 'labels.entryTab.trash',
})

export const entryTabIcons: Record<EntryTab, string> = {
  all: icons.layers,
  pinned: icons.pin,
  regular: icons.bookOpen,
  episodes: icons.messageSquare,
  trash: icons.remove,
}

export const envLabels: Record<string, string> = {
  mac: 'macOS',
  linux: 'Linux',
  win: 'Windows',
}

export function envDisplayName(slug: string): string {
  return envLabels[slug] ?? slug
}

export const eventTypeLabels: Record<EntryEventType, string> = reactiveRecord<EntryEventType>({
  create: 'labels.eventType.create',
  update: 'labels.eventType.update',
  delete: 'labels.eventType.delete',
  undelete: 'labels.eventType.undelete',
  restore: 'labels.eventType.restore',
  archive_note: 'labels.eventType.archive_note',
})

export const eventTypeIcons: Record<EntryEventType, string> = {
  create: icons.add,
  update: icons.edit,
  delete: icons.remove,
  undelete: icons.undelete,
  restore: icons.restore,
  archive_note: icons.history,
}

export const entryFieldLabels: Record<string, string> = reactiveRecord({
  title: 'labels.entryField.title',
  summary: 'labels.entryField.summary',
  content: 'labels.entryField.content',
  disclosure: 'labels.entryField.disclosure',
  isPinned: 'labels.entryField.isPinned',
  bootMode: 'labels.entryField.bootMode',
  topics: 'labels.entryField.topics',
  envs: 'labels.entryField.envs',
  realms: 'labels.entryField.realms',
  projects: 'labels.entryField.projects',
  runtimes: 'labels.entryField.runtimes',
  validTo: 'labels.entryField.validTo',
  kind: 'labels.entryField.kind',
  verifiedAt: 'labels.entryField.verifiedAt',
})

export function entryFieldLabel(field: string): string {
  return entryFieldLabels[field] ?? field
}

export const hygieneFixLabels: Record<HygieneSweepFixKind, string> =
  reactiveRecord<HygieneSweepFixKind>({
    strip_duplicate_heading: 'labels.hygieneFix.strip_duplicate_heading',
    strip_legacy_glossary: 'labels.hygieneFix.strip_legacy_glossary',
    rewrite_legacy_links: 'labels.hygieneFix.rewrite_legacy_links',
  })

export const hygieneFixIcons: Record<HygieneSweepFixKind, string> = {
  strip_duplicate_heading: icons.split,
  strip_legacy_glossary: icons.eraser,
  rewrite_legacy_links: icons.linkChain,
}

const RAW_KEY_PREFIX = 'key:'

export type ActorFilterGroup = 'self' | 'agent' | 'dream'

// 将事件来源归一化为可读标注与筛选分组，避免把内部前缀暴露到界面
export function resolveActorDisplay(
  actor: string,
  actorMeta?: EntryActorMeta | null,
): { kind: EntryActorKind; label: string; group: ActorFilterGroup } {
  if (actorMeta) {
    const cleanLabel =
      actorMeta.label.trim() && !actorMeta.label.trim().toLowerCase().startsWith(RAW_KEY_PREFIX)
        ? actorMeta.label.trim()
        : actorMeta.kind === 'agent' && actorMeta.runtimeFamily
          ? runtimeName(actorMeta.runtimeFamily)
          : fallbackLabelForKind(actorMeta.kind)
    return {
      kind: actorMeta.kind,
      label: cleanLabel,
      group: groupForKind(actorMeta.kind),
    }
  }

  const normalized = actor.trim().toLowerCase()
  if (normalized === 'console') {
    return { kind: 'console', label: t('labels.actor.console'), group: 'self' }
  }
  if (normalized === 'tidy:single') {
    return { kind: 'console', label: t('labels.actor.tidySingle'), group: 'self' }
  }
  if (normalized === 'capture') {
    return { kind: 'capture', label: t('labels.actor.capture'), group: 'self' }
  }
  if (normalized === 'dream') {
    return { kind: 'dream', label: t('labels.actor.dream'), group: 'dream' }
  }
  if (normalized === 'extraction') {
    return { kind: 'extraction', label: t('labels.actor.extraction'), group: 'dream' }
  }
  if (
    normalized === 'system' ||
    normalized === 'hygiene' ||
    normalized === 'hygiene:sweep' ||
    normalized === 'hygiene_sweep'
  ) {
    return { kind: 'system', label: t('labels.actor.hygiene'), group: 'dream' }
  }
  if (normalized === 'import:lore') {
    return { kind: 'system', label: t('labels.actor.importLore'), group: 'dream' }
  }
  if (normalized === 'import:kioku') {
    return { kind: 'system', label: t('labels.actor.importKioku'), group: 'dream' }
  }
  if (normalized.startsWith(RAW_KEY_PREFIX)) {
    return { kind: 'agent', label: t('labels.actor.agent'), group: 'agent' }
  }
  return {
    kind: 'system',
    label: actor.trim() || t('labels.actor.system'),
    group: 'dream',
  }
}

function fallbackLabelForKind(kind: EntryActorKind): string {
  switch (kind) {
    case 'console':
      return t('labels.actor.console')
    case 'capture':
      return t('labels.actor.capture')
    case 'agent':
      return t('labels.actor.agent')
    case 'dream':
      return t('labels.actor.dream')
    case 'extraction':
      return t('labels.actor.extraction')
    case 'system':
      return t('labels.actor.system')
  }
}

function groupForKind(kind: EntryActorKind): ActorFilterGroup {
  if (kind === 'console' || kind === 'capture') return 'self'
  if (kind === 'agent') return 'agent'
  return 'dream'
}

export function formatActorLabel(actor: string, actorMeta?: EntryActorMeta | null): string {
  return resolveActorDisplay(actor, actorMeta).label
}

export const dreamKindLabels: Record<DreamSuggestionKind, string> =
  reactiveRecord<DreamSuggestionKind>({
    distill_episode: 'labels.dreamKind.distill_episode',
    merge_duplicates: 'labels.dreamKind.merge_duplicates',
    mark_stale: 'labels.dreamKind.mark_stale',
    update: 'labels.dreamKind.update',
    tidy: 'labels.dreamKind.tidy',
    link_entries: 'labels.dreamKind.link_entries',
    adjust_boot_mode: 'labels.dreamKind.adjust_boot_mode',
    extract_credential: 'labels.dreamKind.extract_credential',
  })

export const dreamKindIcons: Record<DreamSuggestionKind, string> = {
  adjust_boot_mode: icons.pin,
  link_entries: icons.links,
  merge_duplicates: icons.merge,
  tidy: icons.tidy,
  distill_episode: icons.promote,
  update: icons.updateDoc,
  mark_stale: icons.stale,
  extract_credential: icons.credentials,
}

export const dreamSyncStateLabels: Record<DreamSuggestionSyncState, string> =
  reactiveRecord<DreamSuggestionSyncState>({
    fresh: 'labels.dreamSync.fresh',
    replayable: 'labels.dreamSync.replayable',
    already_satisfied: 'labels.dreamSync.already_satisfied',
    conflicted: 'labels.dreamSync.conflicted',
    target_deleted: 'labels.dreamSync.target_deleted',
  })

export const dreamSyncStateShortLabels: Record<DreamSuggestionSyncState, string> =
  reactiveRecord<DreamSuggestionSyncState>({
    fresh: 'labels.dreamSyncShort.fresh',
    replayable: 'labels.dreamSyncShort.replayable',
    already_satisfied: 'labels.dreamSyncShort.already_satisfied',
    conflicted: 'labels.dreamSyncShort.conflicted',
    target_deleted: 'labels.dreamSyncShort.target_deleted',
  })

export const dreamSyncStateIcons: Record<DreamSuggestionSyncState, string> = {
  fresh: icons.check,
  replayable: icons.refresh,
  already_satisfied: icons.checkCircle,
  conflicted: icons.warning,
  target_deleted: icons.remove,
}

export const dreamModeLabels: Record<DreamMode, string> = reactiveRecord<DreamMode>({
  standard: 'labels.dreamMode.standard',
  cross_memory: 'labels.dreamMode.cross_memory',
  tidy: 'labels.dreamMode.tidy',
})

export const dreamTriggerLabels: Record<DreamTrigger, string> = reactiveRecord<DreamTrigger>({
  scheduled: 'labels.dreamTrigger.scheduled',
  manual: 'labels.dreamTrigger.manual',
})

export const dreamOutcomeLabels: Record<DreamOutcome, string> = reactiveRecord<DreamOutcome>({
  ok: 'labels.dreamOutcome.ok',
  partial: 'labels.dreamOutcome.partial',
  skipped: 'labels.dreamOutcome.skipped',
  cancelled: 'labels.dreamOutcome.cancelled',
  failed: 'labels.dreamOutcome.failed',
})

export const reasoningEffortLabels: Record<ReasoningEffort, string> =
  reactiveRecord<ReasoningEffort>({
    default: 'labels.reasoning.default',
    off: 'labels.reasoning.off',
    minimal: 'labels.reasoning.minimal',
    low: 'labels.reasoning.low',
    medium: 'labels.reasoning.medium',
    high: 'labels.reasoning.high',
    xhigh: 'labels.reasoning.xhigh',
    max: 'labels.reasoning.max',
  })

export const reasoningEffortWireValues: Record<ReasoningEffort, string | null> = {
  default: null,
  off: 'none',
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max',
}

export const reasoningEffortDescriptions: Record<ReasoningEffort, string> =
  reactiveRecord<ReasoningEffort>({
    default: 'labels.reasoningDesc.default',
    off: 'labels.reasoningDesc.off',
    minimal: 'labels.reasoningDesc.minimal',
    low: 'labels.reasoningDesc.low',
    medium: 'labels.reasoningDesc.medium',
    high: 'labels.reasoningDesc.high',
    xhigh: 'labels.reasoningDesc.xhigh',
    max: 'labels.reasoningDesc.max',
  })

export const bootModeLabels: Record<BootMode, string> = reactiveRecord<BootMode>({
  none: 'labels.bootMode.none',
  index: 'labels.bootMode.index',
  full: 'labels.bootMode.full',
})

export const bootModeIcons: Record<BootMode, string> = {
  none: icons.bookOpen,
  index: icons.bookmark,
  full: icons.pin,
}

export const bootModeDescriptions: Record<BootMode, string> = reactiveRecord<BootMode>({
  none: 'labels.bootModeDesc.none',
  index: 'labels.bootModeDesc.index',
  full: 'labels.bootModeDesc.full',
})

export const bootBucketLabels: Record<BootBucket, string> = reactiveRecord<BootBucket>({
  exact: 'labels.bootBucket.exact',
  context: 'labels.bootBucket.context',
  global: 'labels.bootBucket.global',
})

export const bootBucketIcons: Record<BootBucket, string> = {
  exact: icons.targetExact,
  context: icons.layers,
  global: icons.globe,
}

export const bootOmitReasonLabels: Record<BootOmitReason, string> = reactiveRecord<BootOmitReason>({
  index: 'labels.bootOmit.index',
  oversized: 'labels.bootOmit.oversized',
  budget: 'labels.bootOmit.budget',
})

export const bootOmitReasonIcons: Record<BootOmitReason, string> = {
  index: icons.bookmark,
  oversized: icons.warning,
  budget: icons.gauge,
}

export const bootExcludeReasonLabels: Record<BootExcludeReason, string> =
  reactiveRecord<BootExcludeReason>({
    realm_forbidden: 'labels.bootExclude.realm_forbidden',
    scene_conflict: 'labels.bootExclude.scene_conflict',
    project_mismatch: 'labels.bootExclude.project_mismatch',
    expired: 'labels.bootExclude.expired',
  })

export const bootExcludeReasonIcons: Record<BootExcludeReason, string> = {
  realm_forbidden: icons.lock,
  scene_conflict: icons.filterX,
  project_mismatch: icons.folderX,
  expired: icons.clock,
}

export const CREDENTIAL_SHAPE_ORDER = ['single', 'multi'] as const
export type CredentialShape = (typeof CREDENTIAL_SHAPE_ORDER)[number]

export const credentialShapeLabels: Record<CredentialShape, string> =
  reactiveRecord<CredentialShape>({
    single: 'labels.credentialShape.single',
    multi: 'labels.credentialShape.multi',
  })

export const credentialShapeIcons: Record<CredentialShape, string> = {
  single: icons.keys,
  multi: icons.layers,
}

export function getCredentialShape(meta: {
  fieldMeta: readonly CredentialFieldMeta[]
}): CredentialShape {
  return isCompositeCredential(meta) ? 'multi' : 'single'
}

export const CREDENTIAL_KIND_ORDER: readonly CredentialKind[] = [
  'login',
  'api',
  'database',
  'ssh',
  'secret',
]

export const credentialKindLabels: Record<CredentialKind, string> = reactiveRecord<CredentialKind>({
  login: 'labels.credentialKind.login',
  api: 'labels.credentialKind.api',
  database: 'labels.credentialKind.database',
  ssh: 'labels.credentialKind.ssh',
  secret: 'labels.credentialKind.secret',
})

export const credentialKindIcons: Record<CredentialKind, string> = {
  login: icons.account,
  api: icons.plug,
  database: icons.database,
  ssh: icons.terminal,
  secret: icons.keys,
}

const CREDENTIAL_FIELD_FALLBACK_LABELS: Readonly<Record<string, string>> = reactiveRecord({
  url: 'labels.credentialField.url',
  host: 'labels.credentialField.host',
  port: 'labels.credentialField.port',
  database: 'labels.credentialField.database',
  username: 'labels.credentialField.username',
  password: 'labels.credentialField.password',
  recovery_codes: 'labels.credentialField.recovery_codes',
  endpoint: 'labels.credentialField.endpoint',
  token: 'labels.credentialField.token',
  api_secret: 'labels.credentialField.api_secret',
  public_key: 'labels.credentialField.public_key',
  private_key: 'labels.credentialField.private_key',
  passphrase: 'labels.credentialField.passphrase',
  value: 'labels.credentialField.value',
})

export function credentialFieldLabel(
  kind: CredentialKind,
  fieldName: string,
  explicitLabel?: string,
): string {
  const cleanExplicit = explicitLabel?.trim()
  if (cleanExplicit) return cleanExplicit
  const fromTemplate = CREDENTIAL_TEMPLATES[kind].fields.find((f) => f.name === fieldName)
  if (fromTemplate) return getCredentialFieldLabel(kind, fieldName, activeLocale.value)
  return CREDENTIAL_FIELD_FALLBACK_LABELS[fieldName] ?? fieldName
}

export function credentialFieldDisplayLabel(fieldName: string, explicitLabel?: string): string {
  const clean = explicitLabel?.trim()
  if (clean) {
    for (const kind of CREDENTIAL_KIND_ORDER) {
      const loc = getCredentialFieldLabel(kind, fieldName, activeLocale.value)
      if (
        loc !== fieldName &&
        (['zh-CN', 'zh-TW', 'en'] as const).some(
          (l) => clean === getCredentialFieldLabel(kind, fieldName, l),
        )
      ) {
        return loc
      }
    }
    return clean
  }
  return CREDENTIAL_FIELD_FALLBACK_LABELS[fieldName] ?? fieldName
}

export const modelKindLabels: Record<ModelKind, string> = reactiveRecord<ModelKind>({
  chat_llm: 'labels.modelKind.chat_llm',
  embedding: 'labels.modelKind.embedding',
})

export const modelUsageRangeLabels: Record<ModelUsageRange, string> =
  reactiveRecord<ModelUsageRange>({
    '24h': 'labels.usageRange.24h',
    '7d': 'labels.usageRange.7d',
    '30d': 'labels.usageRange.30d',
    '90d': 'labels.usageRange.90d',
  })

export const modelCallPurposeLabels: Record<ModelCallPurpose, string> =
  reactiveRecord<ModelCallPurpose>({
    embed_entry: 'labels.callPurpose.embed_entry',
    embed_backfill: 'labels.callPurpose.embed_backfill',
    recall_prompt: 'labels.callPurpose.recall_prompt',
    recall_api: 'labels.callPurpose.recall_api',
    recall_mcp: 'labels.callPurpose.recall_mcp',
    recall_console: 'labels.callPurpose.recall_console',
    recall_capture: 'labels.callPurpose.recall_capture',
    extract_episode: 'labels.callPurpose.extract_episode',
    capture_plan: 'labels.callPurpose.capture_plan',
    capture_refine: 'labels.callPurpose.capture_refine',
    single_tidy: 'labels.callPurpose.single_tidy',
    single_cross_check: 'labels.callPurpose.single_cross_check',
    revise_suggestion: 'labels.callPurpose.revise_suggestion',
    dream_standard: 'labels.callPurpose.dream_standard',
    dream_tidy: 'labels.callPurpose.dream_tidy',
    dream_cross_memory: 'labels.callPurpose.dream_cross_memory',
    model_test: 'labels.callPurpose.model_test',
  })

export const modelCallSubStageLabels: Record<ModelCallSubStage, string> =
  reactiveRecord<ModelCallSubStage>({
    repair_json: 'labels.callSubStage.repair_json',
    cluster: 'labels.callSubStage.cluster',
    habit: 'labels.callSubStage.habit',
    episode: 'labels.callSubStage.episode',
    links: 'labels.callSubStage.links',
    boot_trim: 'labels.callSubStage.boot_trim',
    reconcile_locate: 'labels.callSubStage.reconcile_locate',
    reconcile_patch: 'labels.callSubStage.reconcile_patch',
    fallback_probe: 'labels.callSubStage.fallback_probe',
  })

export const modelCallTriggerLabels: Record<ModelCallTriggerSource, string> =
  reactiveRecord<ModelCallTriggerSource>({
    console: 'labels.callTrigger.console',
    agent_api: 'labels.callTrigger.agent_api',
    agent_mcp: 'labels.callTrigger.agent_mcp',
    agent_lifecycle: 'labels.callTrigger.agent_lifecycle',
    scheduled: 'labels.callTrigger.scheduled',
    system: 'labels.callTrigger.system',
  })

export const modelCallStatusLabels: Record<ModelCallStatus, string> =
  reactiveRecord<ModelCallStatus>({
    ok: 'labels.callStatus.ok',
    error: 'labels.callStatus.error',
    cancelled: 'labels.callStatus.cancelled',
  })

export const modelUsageStatusLabels: Record<ModelUsageStatus, string> =
  reactiveRecord<ModelUsageStatus>({
    reported: 'labels.usageStatus.reported',
    partial: 'labels.usageStatus.partial',
    missing: 'labels.usageStatus.missing',
  })

export const modelErrorCategoryLabels: Record<ModelErrorCategory, string> =
  reactiveRecord<ModelErrorCategory>({
    auth: 'labels.errorCategory.auth',
    quota: 'labels.errorCategory.quota',
    rate_limit: 'labels.errorCategory.rate_limit',
    timeout: 'labels.errorCategory.timeout',
    stream_truncated: 'labels.errorCategory.stream_truncated',
    network: 'labels.errorCategory.network',
    server: 'labels.errorCategory.server',
    not_found: 'labels.errorCategory.not_found',
    bad_request: 'labels.errorCategory.bad_request',
    context_length: 'labels.errorCategory.context_length',
    length_limit: 'labels.errorCategory.length_limit',
    cancelled: 'labels.errorCategory.cancelled',
    unknown: 'labels.errorCategory.unknown',
  })

export const modelRetryAttemptKindLabels: Record<ModelRetryAttemptKind, string> =
  reactiveRecord<ModelRetryAttemptKind>({
    retry: 'labels.retryKind.retry',
    downgrade: 'labels.retryKind.downgrade',
    expand: 'labels.retryKind.expand',
  })

export function formatModelCallPurpose(purpose: string, subStage?: string | null): string {
  const base = (modelCallPurposeLabels as Record<string, string>)[purpose] ?? purpose
  if (!subStage) return base
  const stage = (modelCallSubStageLabels as Record<string, string>)[subStage] ?? subStage
  return `${base} · ${stage}`
}
