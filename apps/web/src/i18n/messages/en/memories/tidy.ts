import type { zhCNMemoriesTidyMessages } from '../../zh-CN/memories/tidy'

export const enMemoriesTidyMessages = {
  'memories.tidy.drawerTitleTidy': 'Tidy this memory',
  'memories.tidy.drawerTitleCross': 'Dedupe & link',
  'memories.tidy.drawerDescTidy': 'Run structure checks and single-memory tidying on "{title}"',
  'memories.tidy.drawerDescCross':
    'Check "{title}" for duplicates, factual conflicts, and missing links',
  'memories.tidy.stagePreparing': 'Preparing tidy preview…',
  'memories.tidy.stageCrossChecking':
    'Searching similar memories, linked neighbors, and broken links for model review…',
  'memories.tidy.stageRunning': 'Running organization…',
  'memories.tidy.runFailed': 'Failed to run organization. Please try again later.',
  'memories.tidy.entryDeletedError': 'This memory is in the trash and cannot be tidied.',
  'memories.tidy.refreshedVersionToast':
    'Refreshed to the latest version (v{version}). Review and submit when ready.',
  'memories.tidy.refreshVersionFailed':
    'Failed to refresh to the latest version. Please try again.',
  'memories.tidy.summaryTitleAndStructure': 'Tidy title and structure',
  'memories.tidy.summaryJoiner': ' and ',
  'memories.tidy.summaryFallback': 'Tidy memory',
  'memories.tidy.stagedToast': 'Staged to Organize for later review',
  'memories.tidy.appliedToast': 'Tidy changes applied',
  'memories.tidy.versionConflictError':
    'This memory was updated elsewhere. Refresh to the latest version before submitting.',
  'memories.tidy.applyFailedRetry': 'Failed to apply changes. Please try again.',
  'memories.tidy.applyFailed': 'Failed to apply',
  'memories.tidy.suggestionAlreadySatisfiedEntry': '"{title}" is already satisfied and archived',
  'memories.tidy.suggestionAlreadySatisfied': 'Suggestion already satisfied and archived',
  'memories.tidy.suggestionRebasedEntry': 'Auto-merged and applied to "{title}"',
  'memories.tidy.suggestionRebasedEntryRedirected':
    'Auto-merged and applied to "{title}" ({count} backlinks redirected)',
  'memories.tidy.suggestionAppliedEntry': 'Applied to "{title}"',
  'memories.tidy.suggestionAppliedEntryRedirected':
    'Applied to "{title}" ({count} backlinks redirected)',
  'memories.tidy.suggestionApplied': 'Suggestion applied',
  'memories.tidy.suggestionAppliedRedirected': 'Suggestion applied ({count} backlinks redirected)',
  'memories.tidy.crossConflictToast': 'Related memory or suggestion changed; list refreshed',
  'memories.tidy.crossConflictDesc':
    'Rescan to generate updated suggestions from the latest content.',
  'memories.tidy.dismissedToast': 'Suggestion dismissed',
  'memories.tidy.alreadyDecidedToast': 'This suggestion has already been resolved',
  'memories.tidy.dismissFailed': 'Failed to dismiss',
  'memories.tidy.refreshVersion': 'Refresh version',
  'memories.tidy.resubmit': 'Resubmit',
  'memories.tidy.plainCredWarning':
    'Detected {count} potential plaintext credential(s). Save as managed credentials and replace with placeholders.',
  'memories.tidy.editAndSaveCred': 'Edit & save as credential',
  'memories.tidy.newCred': 'New credential',
  'memories.tidy.alreadyCleanTitle': 'Memory is already well-structured',
  'memories.tidy.preCleanedLabel': 'Auto-fixed',
  'memories.tidy.selectPartsAria': 'Tidy changes to apply',
  'memories.tidy.selectPartsLabel': 'Select changes to apply',
  'memories.tidy.partTitle': 'Tidy title',
  'memories.tidy.partSummaryUpdate': 'Update summary',
  'memories.tidy.partSummaryClear': 'Clear summary',
  'memories.tidy.partTopics': 'Refine topics',
  'memories.tidy.partRecallCueUpdate': 'Update recall cue',
  'memories.tidy.partRecallCueClear': 'Clear recall cue',
  'memories.tidy.partContent': 'Tidy content',
  'memories.tidy.partArchivedNotes': 'Record {count} extracted note(s) in version history',
  'memories.tidy.compareTitleLabel': 'Title',
  'memories.tidy.proposedSummaryLabel': 'Proposed summary',
  'memories.tidy.clearSummaryLabel': 'Summary will be cleared',
  'memories.tidy.compareTopicsLabel': 'Topics',
  'memories.tidy.listSep': ', ',
  'memories.tidy.topicsUnset': 'No topics',
  'memories.tidy.topicsCleared': 'Clear topics',
  'memories.tidy.proposedRecallCueLabel': 'Proposed recall cue',
  'memories.tidy.clearRecallCueLabel': 'Recall cue will be cleared',
  'memories.tidy.guardMissingRefs':
    'Missing links or credential placeholders detected; review the diff below',
  'memories.tidy.guardSevereShrink':
    'Content shortened significantly; review archived notes and the diff below',
  'memories.tidy.guardIntact': 'Links and credential placeholders intact',
  'memories.tidy.guardLinks': 'Links {before} → {after}',
  'memories.tidy.guardCreds': 'Credentials {before} → {after}',
  'memories.tidy.guardLength': 'Length {before} → {after} chars ({delta})',
  'memories.tidy.archivedNotesHeading': 'Archived notes to record in version history ({count})',
  'memories.tidy.crossSummary':
    'Compared {neighbors} neighboring memories; found {created} new suggestion(s)',
  'memories.tidy.crossRelatedTag': 'Includes {count} related-memory suggestion(s)',
  'memories.tidy.rescan': 'Rescan',
  'memories.tidy.crossPartialWarning': 'Some checks did not finish; results may be incomplete.',
  'memories.tidy.warnSep': '; ',
  'memories.tidy.crossEmptyPartialTitle': 'Some checks were incomplete; no suggestions found yet',
  'memories.tidy.crossEmptyCleanTitle': 'No duplicates or missing links found',
  'memories.tidy.crossEmptyPartialDesc':
    'Completed checks found no duplicates or missing links. Rescan later to retry unfinished checks.',
  'memories.tidy.crossEmptyCleanDesc':
    'This memory is distinct from its neighbors with no merges, updates, or links needed.',
  'memories.tidy.crossDirectHeading': 'Suggestions for this memory',
  'memories.tidy.crossRelatedHeading': 'Suggestions for related memories',
  'memories.tidy.countInParens': '({count})',
  'memories.tidy.crossRelatedDesc':
    'Found while comparing this memory. Applying affects the target related memory, not this one.',
  'memories.tidy.regenerate': 'Regenerate',
  'memories.tidy.stageToOrganize': 'Stage to Organize',
  'memories.tidy.applyChanges': 'Apply changes',
  'memories.tidy.discardCardsTitle': 'Discard unsaved suggestion edits?',
  'memories.tidy.discardPreviewTitle': 'Close tidy preview?',
  'memories.tidy.discardCardsLine1':
    'Unsaved suggestion edits in this drawer will be discarded when closed.',
  'memories.tidy.discardCardsLine2': 'Pending suggestions remain available on the Organize page.',
  'memories.tidy.discardPreviewLine1':
    'This tidy preview has not been applied or staged and will be discarded when closed.',
  'memories.tidy.discardPreviewLine2': 'Stage to Organize first if it should be reviewed later.',
  'memories.tidy.discardAction': 'Discard and close',
  'memories.tidy.secretConvertedToast': 'Saved credential {slug} and updated tidy preview',
  'memories.tidy.locateNotFoundToast':
    'Could not locate that line in the diff preview; open the memory editor to jump there',
} as const satisfies Record<keyof typeof zhCNMemoriesTidyMessages, string>
