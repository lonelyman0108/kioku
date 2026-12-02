import {
  Disclosure,
  ENTRY_CONTENT_MAX,
  EntrySummary,
  lintEntryHygiene,
  localizeContractMessage,
  NewEntryTitle,
  PINNED_FULL_SOFT_WARN_CHARS,
  TOPICS_MAX,
  TopicTag,
  type BootMode,
} from '@kioku/contracts'

import type { SceneScopeValue } from './components/SceneScopePicker.vue'
import { activeLocale, intlLocale, t, type WebMessageKey } from './i18n'
import { validToTooSoon } from './time'

export interface EntryCreateDraftFields {
  title: string
  summary?: string
  content: string
  disclosure: string
  topics: readonly string[]
  validTo?: string
}

function localizeIssue(issues: readonly { message: string }[], fallbackKey: WebMessageKey): string {
  const msg = issues[0]?.message
  return msg ? localizeContractMessage(msg, activeLocale.value) : t(fallbackKey)
}

export function validateEntryCreateDraft(
  draft: EntryCreateDraftFields,
  options?: { requireContent?: boolean },
): string | null {
  if (draft.title.trim()) {
    const parsed = NewEntryTitle.safeParse(draft.title)
    if (!parsed.success) return localizeIssue(parsed.error.issues, 'memories.create.invalidTitle')
  }
  if (draft.summary?.trim()) {
    const parsed = EntrySummary.safeParse(draft.summary)
    if (!parsed.success) return localizeIssue(parsed.error.issues, 'memories.create.invalidSummary')
  }
  if (draft.disclosure.trim()) {
    const parsed = Disclosure.safeParse(draft.disclosure)
    if (!parsed.success) {
      return localizeIssue(parsed.error.issues, 'memories.create.invalidRecallCue')
    }
  }
  if (options?.requireContent && !draft.content.trim()) {
    return t('memories.capture.contentRequired')
  }
  if (draft.content.length > ENTRY_CONTENT_MAX) {
    return t('memories.create.contentTooLong', {
      max: ENTRY_CONTENT_MAX.toLocaleString(intlLocale.value),
    })
  }
  if (draft.topics.length > TOPICS_MAX) {
    return t('memories.create.topicsTooMany', { max: TOPICS_MAX })
  }
  for (const tag of draft.topics) {
    const parsed = TopicTag.safeParse(tag)
    if (!parsed.success) return localizeIssue(parsed.error.issues, 'memories.create.invalidTopic')
  }
  if (draft.validTo && validToTooSoon(draft.validTo)) {
    return t('memories.create.validToTooSoon')
  }
  return null
}

export interface BootModeWarningItem {
  code: 'pinned_oversized' | 'pinned_missing_summary'
  message: string
}

export function collectCreateBootWarnings(
  draft: {
    title: string
    summary: string
    content: string
    bootMode: BootMode
    scope: SceneScopeValue
  },
  options?: { includeMissingSummary?: boolean },
): BootModeWarningItem[] {
  const includeMissing = options?.includeMissingSummary ?? true
  return lintEntryHygiene({
    title: draft.title,
    content: draft.content,
    summary: draft.summary,
    bootMode: draft.bootMode,
    envs: draft.scope.envs,
    realms: draft.scope.realms,
    projects: draft.scope.projects,
    runtimes: draft.scope.runtimes,
  })
    .filter(
      (w): w is typeof w & { code: BootModeWarningItem['code'] } =>
        w.code === 'pinned_oversized' || (includeMissing && w.code === 'pinned_missing_summary'),
    )
    .map((w) => ({
      code: w.code,
      message:
        w.code === 'pinned_oversized'
          ? t('memories.editor.warnPinnedOversized', {
              count: draft.content.length,
              limit: PINNED_FULL_SOFT_WARN_CHARS,
            })
          : draft.bootMode === 'index'
            ? t('memories.editor.warnIndexMissingSummary')
            : t('memories.editor.warnFullMissingSummary', { count: draft.content.length }),
    }))
}
