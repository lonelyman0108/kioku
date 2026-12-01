import type { zhCNAgentDreamMessages } from '../../zh-CN/agent/dream'

export const enAgentDreamMessages = {
  'agent.dream.invalidJsonBody': 'Request body is not valid JSON',
  'agent.dream.chatModelDisabled': 'Chat model is not configured or enabled',
  'agent.dream.chatModelNotConfigured': 'Chat model is not configured',
  'agent.dream.jobsDisabled': 'Background job queue is not enabled',
  'agent.dream.runNotFound': 'Organize run not found',
  'agent.dream.runRetryNotAllowed':
    'Only failed, partial, or cancelled organize runs can be retried',
  'agent.dream.runNoFailedItems': 'This run has no failed items to retry individually',

  'agent.dream.queueDeferredByManual':
    'A manual organize task is running or queued; scheduled run deferred',
  'agent.dream.queueDuplicate': 'An identical organize task is already running or queued',
  'agent.dream.queueFull': 'Organize queue is full (max {limit} items); please try again later',
  'agent.dream.queueEnqueueFailed': 'Failed to enqueue organize task; please try again later',
  'agent.dream.manualCancel': 'Cancelled manually',
  'agent.dream.timeoutAbort': 'Task timed out and was aborted automatically',
  'agent.dream.dreamTimeoutAbort': 'Organize task timed out and was aborted automatically',
  'agent.dream.taskAborted': 'Task aborted',
  'agent.dream.upstreamUnavailable': 'Upstream model service is unavailable',
  'agent.dream.queueAbortedByUpstream':
    'Aborted due to upstream failure in an earlier task: {reason}',

  'agent.dream.quotaCircuitBreak':
    'Aborted remaining batches after {count} consecutive upstream quota errors',
  'agent.dream.lengthTimeoutCircuitBreak':
    'Aborted remaining batches after {count} consecutive length-limit or timeout errors',
  'agent.dream.runIncomplete': 'Organize run did not complete',
  'agent.dream.runFailuresMore': ' ({count} total)',
  'agent.dream.runFailuresPartial': '{prefix}{failed} of {total} failed: {preview}{suffix}',
  'agent.dream.runFailuresSingle': '{prefix}{shortId}: {reason}',
  'agent.dream.runFailuresAll': '{prefix}All {failed} items failed: {preview}{suffix}',
  'agent.dream.runFailurePreviewItem': '{shortId} ({reason})',
  'agent.dream.listSep': ', ',
  'agent.dream.semiSep': '; ',

  'agent.dream.crossPartialFailed': 'Some cross-memory organize tasks failed',
  'agent.dream.crossPartialWarning': 'Some cross-memory checks did not complete',
  'agent.dream.crossStageCluster': 'Duplicate & conflict audit',
  'agent.dream.crossStageHabit': 'Cross-session habit distillation',
  'agent.dream.crossStageEpisode': 'Session summary reconciliation',
  'agent.dream.crossStageReconcile': 'Related fact reconciliation',
  'agent.dream.crossStageLinks': 'Wiki-link coverage audit',
  'agent.dream.crossStageBootTrim': 'Pinned boot-tier audit',
  'agent.dream.dateRange': '{start} to {end}',

  'agent.dream.relBidirectional': 'Bidirectional link neighbor',
  'agent.dream.relOutbound': 'Outbound link neighbor',
  'agent.dream.relInbound': 'Backlink neighbor',
  'agent.dream.relSameProjVec': 'Same-project semantic neighbor',
  'agent.dream.relVec': 'Semantic neighbor',
  'agent.dream.relFts': 'Full-text related memory',
  'agent.dream.relSameProjRecent': 'Recent same-project memory',

  'agent.dream.detFixDupHeading': 'Remove duplicate leading heading',
  'agent.dream.detFixLegacyGlossary': 'Remove legacy glossary line',
  'agent.dream.detFixLegacyLinks': 'Convert {count} legacy references to wiki links',
  'agent.dream.detFixFallback': 'Structural hygiene fix',
  'agent.dream.detSuspectedSecret': 'Suspected {label}',
  'agent.dream.detChangeSummary': 'Hygiene check: {detail}',
  'agent.dream.detReason':
    'Detected deterministic structural fixes ({detail}); generated tidy suggestion directly',
  'agent.dream.extractCredentialReason':
    'Detected {count} suspected plaintext credential(s) ({kinds}); convert to managed credential(s) with placeholders',

  'agent.dream.entryNotFoundOrDeleted': 'Memory not found or moved to trash',
  'agent.dream.singleCrossEpisodeUnsupported':
    'Session summaries cannot be checked for duplicates directly; distill into a formal memory first',
  'agent.dream.singleCrossExpiredUnsupported':
    'Expired memories cannot be checked for duplicates; adjust expiration first',
  'agent.dream.singleCrossFailed': 'Duplicate & link check failed: {error}',

  'agent.dream.singleTidyEpisodeUnsupported':
    'Session summaries cannot be tidied directly; distill into a formal memory first',
  'agent.dream.singleTidyTooLong':
    'Content exceeds {limit} characters; single-memory tidy is not supported',
  'agent.dream.singleTidyStagePreclean': 'Running structural check and deterministic fixes...',
  'agent.dream.singleTidyStageLlm':
    'Calling chat model to refine title, summary, and content structure...',
  'agent.dream.singleTidyStageVerify':
    'Verifying wiki-link and credential placeholder integrity...',
  'agent.dream.singleTidyStageRepair':
    'Detected formatting or reference omissions; running a targeted repair...',
  'agent.dream.singleTidyStageReverify': 'Re-verifying integrity after repair...',
  'agent.dream.singleTidyLlmFailed': 'Model tidy failed: {error}',
  'agent.dream.singleTidyRepairFailed': 'Model tidy repair failed: {error}',
  'agent.dream.singleTidyNotNeededPrecleaned':
    'The model found no further rewrite needed, while structural checks automatically fixed duplicate headings, legacy glossary lines, or legacy link paths.',
  'agent.dream.singleTidyNotNeededClean':
    'Title, summary, and content structure are already clean; no further tidying needed.',
  'agent.dream.singleTidySecretsFound':
    'Title and content structure are clean, but suspected plaintext credentials were detected; convert them to managed credentials with placeholders.',
  'agent.dream.singleTidyPrecleanChangeSummary': 'Automatic structural hygiene fix',
  'agent.dream.singleTidyMissingRefs':
    'Blocked draft because original references were dropped ({refs})',
  'agent.dream.tidyDefaultChangeMeta': 'Refine title, summary, and metadata',
  'agent.dream.tidyDefaultChangeMetaAndBody': 'Refine title, content structure, and metadata',
  'agent.dream.tidyDefaultChangeFull': 'Refine title and content structure, archiving old logs',
  'agent.dream.tidyDefaultReason': 'Refine title and structure and add a current summary',
  'agent.dream.reconcileDefaultChange': 'Update outdated facts based on related memory',

  'agent.dream.captureAborted': 'Quick capture planning request was cancelled',
  'agent.dream.captureDefaultTitle': 'Quick capture',
  'agent.dream.captureReasonNoop': 'An existing memory already contains this information',
  'agent.dream.captureReasonCreate':
    'Topic differs from candidates; creating a new memory is recommended',
  'agent.dream.captureReasonUpdate': 'Matched an existing memory as the merge target',
  'agent.dream.captureFallbackAppendSuffix':
    ' ({detail}; safely fell back to appending at the end)',
  'agent.dream.captureOverflowCreate':
    'Merged content exceeds the {limit}-character limit; save as a new memory instead',
  'agent.dream.captureLockedTarget': 'Locked to the specified target memory',
  'agent.dream.captureMissingSection': 'No valid section heading specified',
  'agent.dream.captureEmptyReplacement': 'Replacement text is empty',
  'agent.dream.captureEmptyOldText': 'Text to replace is empty',
  'agent.dream.captureUnchangedSuffix': ' (content unchanged after patch; no write needed)',
  'agent.dream.captureManualNoCandidate':
    'No matching existing memory found; creating a new memory is recommended',
  'agent.dream.captureManualAppendedSection': 'Appended content to the end of section "{heading}"',
  'agent.dream.captureManualSectionMissing':
    'Section "{heading}" not found; appended to the end of the document',
  'agent.dream.captureManualAppendedEnd': 'Generated preview by appending to the end',
  'agent.dream.captureManualTopSection':
    'Selected top candidate and appended to section "{heading}"',
  'agent.dream.captureManualTopEnd': 'Selected top candidate and appended to the end',
  'agent.dream.captureRefineNoop': 'Memory already satisfies the revision instruction',
  'agent.dream.captureRefineUpdate': 'Generated revision plan from instructions',
  'agent.dream.captureRefineOverflow': 'Revised content exceeds the {limit}-character limit',
  'agent.dream.captureRefineUnchangedSuffix':
    ' (identical to the original memory; no write needed)',
  'agent.dream.captureRefineChangeContent': 'Revise memory content per instructions',
  'agent.dream.captureRefineChangeMeta': 'Revise memory metadata per instructions',
  'agent.dream.captureRefineTargetRequired': 'A target memory is required for refine mode',
  'agent.dream.captureRefineTargetNotFound': 'Target memory not found or cannot be refined',
  'agent.dream.captureTargetNotFound': 'Target memory not found or cannot be merged',
  'agent.dream.chatTimeoutRetry': 'Chat model timed out; please try again later',
  'agent.dream.captureRefineFailed': 'Revision failed: {error}',
  'agent.dream.captureRefineInvalidPlan':
    'Model did not return a valid revision plan; refine your instruction and retry',
  'agent.dream.captureRefineTruncatedRewrite':
    'Content is too long for full rewrite; narrow the change or specify a section and retry',
  'agent.dream.captureRefineLocateFailed':
    'Could not locate the exact snippet to edit; provide a more specific instruction and retry',
  'agent.dream.captureModelLengthLimit':
    'Chat model output was truncated at length limit; switched to manual append',
  'agent.dream.captureModelTimeout': 'Chat model timed out; switched to manual append',
  'agent.dream.captureModelUnavailable':
    'Chat model is temporarily unavailable; switched to manual append',
  'agent.dream.captureModelConfigUnavailable':
    'Chat model configuration is temporarily unavailable; switched to manual append',
  'agent.dream.captureModelNotConfigured': 'No chat model configured; switched to manual append',
  'agent.dream.captureInvalidPlan':
    'Model did not return a valid merge plan; switched to manual append',
  'agent.dream.captureInvalidTarget':
    'Model returned an invalid merge target; switched to manual append',

  'agent.dream.reviseDefaultReason': 'Revised draft per instructions',
  'agent.dream.reviseOverflow': 'Revised content exceeds the {limit}-character limit',
  'agent.dream.reviseRealmBlockedSuffix':
    ' (kept original realm boundary; realms were not widened)',
  'agent.dream.reviseDefaultChange': 'Revise organize suggestion per instructions',
  'agent.dream.reviseNotFound': 'Organize suggestion not found',
  'agent.dream.reviseAlreadyDecided': 'This organize suggestion has already been decided',
  'agent.dream.reviseKindUnsupported':
    'This suggestion kind does not support instruction-based revision',
  'agent.dream.reviseEntryDeleted': 'Linked memory was deleted; cannot revise this suggestion',
  'agent.dream.reviseMergeMinTwo':
    'Merge duplicate suggestions require at least two active memories',
  'agent.dream.reviseMergeNoEpisode': 'Session summaries cannot be merged as duplicates',
  'agent.dream.reviseMergeRealmMismatch':
    'Memories from different realms cannot be merged; maintain them separately',
  'agent.dream.reviseInvalidDraft': 'Model did not return a valid revised draft; please retry',

  'agent.dream.extractInvalidOutput': 'Session summary model output is invalid: {reason}',
  'agent.dream.parseInvalidJson': 'Model output is not valid JSON',
  'agent.dream.parseJsonFailed': 'Failed to parse JSON from model output',
  'agent.dream.parseNotJsonObject': 'Model output is not a JSON object',
  'agent.dream.parseMissingSummary': 'Model output is missing string field "summary"',
  'agent.dream.parseMissingSuggestions': 'Model output is missing array field "suggestions"',
  'agent.dream.parseMissingNeeded': 'Model output is missing boolean field "needed"',
  'agent.dream.parseLostRefs':
    'Blocked draft because original wiki links or credential placeholders were lost',
  'agent.dream.parseMissingConflicts': 'Model output is missing array field "conflicts"',
  'agent.dream.parseMissingOldText': 'Missing snippet field "old_text"',
  'agent.dream.parseMissingNewText': 'Missing replacement field "new_text"',
} as const satisfies Record<keyof typeof zhCNAgentDreamMessages, string>
