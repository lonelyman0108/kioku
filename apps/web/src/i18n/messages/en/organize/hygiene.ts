import type { zhCNOrganizeHygieneMessages } from '../../zh-CN/organize/hygiene'

export const enOrganizeHygieneMessages = {
  'organize.hygiene.title': 'Hygiene check',
  'organize.hygiene.description':
    'Detect and clean duplicate headings, broken wiki links, and startup structure issues',
  'organize.hygiene.previewLoadFailed': 'Failed to load diff preview',
  'organize.hygiene.appliedWithSkipped': 'Fixed {applied} memories, skipped {skipped}',
  'organize.hygiene.applied': 'Fixed {applied} memories',
  'organize.hygiene.applyFailed': 'Auto-fix failed; please retry',
  'organize.hygiene.scannedSummary': 'Scanned {count} active memories',
  'organize.hygiene.rescan': 'Rescan',
  'organize.hygiene.statFixable': 'Auto-fixable',
  'organize.hygiene.statFixableHint': 'Duplicate headings and deterministic fixes',
  'organize.hygiene.statReferences': 'Reference issues',
  'organize.hygiene.statReferencesHint': 'Broken wiki links and unresolved refs',
  'organize.hygiene.statNotices': 'Structure notices',
  'organize.hygiene.statNoticesHint': 'Startup pins, dated titles, and changelogs',
  'organize.hygiene.countItems': '{count}',
  'organize.hygiene.cleanAllGoodTitle': 'Memory structure looks clean',
  'organize.hygiene.cleanAllGoodDesc':
    'Checked {count} active memories for duplicate headings, wiki-link integrity, and startup structure; no issues found.',
  'organize.hygiene.scopeNote':
    'Checks cover duplicate leading headings, broken wiki links and invalid references, index-pinned memories missing summaries, oversized full-pinned bodies, dated titles, and changelog sections. Auto-fixes preserve full version history.',
  'organize.hygiene.sectionAutoFix': 'Auto-fixable items',
  'organize.hygiene.applySelected': 'Apply selected ({count})',
  'organize.hygiene.selectItemAria': 'Select {title}',
  'organize.hygiene.charsDelta': '{before} → {after} chars',
  'organize.hygiene.hideDiff': 'Hide diff',
  'organize.hygiene.previewDiff': 'Preview diff',
  'organize.hygiene.listSeparator': ', ',
  'organize.hygiene.semiSeparator': '; ',
  'organize.hygiene.unresolvedRefs': 'Unmatched legacy references kept as-is: {refs}',
  'organize.hygiene.sectionReferences': 'Reference issues',
  'organize.hygiene.sectionReferencesDesc':
    'Wiki links pointing to trashed, expired, or missing memories; inspect the matching line to restore or edit',
  'organize.hygiene.openEdit': 'Open editor',
  'organize.hygiene.brokenLinksCount': '{count} broken',
  'organize.hygiene.brokenStatusDeleted': 'In trash',
  'organize.hygiene.brokenStatusExpired': 'Expired',
  'organize.hygiene.brokenStatusMissing': 'Missing',
  'organize.hygiene.brokenOriginalTitle': 'Original: "{title}"',
  'organize.hygiene.sectionUnresolvedLegacyRefs': 'Unresolved legacy references',
  'organize.hygiene.sectionUnresolvedLegacyRefsDesc':
    'Legacy paths or non-short-ID references that could not be uniquely matched; open to replace with wiki links or remove',
  'organize.hygiene.unresolvedLegacyRefsCount': '{count} unresolved',
  'organize.hygiene.sectionNotices': 'Structure notices',
  'organize.hygiene.sectionNoticesDesc':
    'Structural items affecting startup loading or current-state hygiene; open each memory to edit',
  'organize.hygiene.noticePinnedMissingSummary': 'Index pin missing summary',
  'organize.hygiene.noticePinnedOversized': 'Oversized full pin · {count} chars',
  'organize.hygiene.noticeTitleHasDate': 'Dated title',
  'organize.hygiene.noticeContentHasChangelog': 'Changelog in body',
} as const satisfies Record<keyof typeof zhCNOrganizeHygieneMessages, string>
