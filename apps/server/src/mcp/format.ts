import {
  DEFAULT_LOCALE,
  effectiveBootMode,
  extractMarkdownOutline,
  extractMarkdownSection,
  formatDistinctLinkRelation,
  localizeContractMessage,
  RECALL_EXACT_OFFSET_MAX,
  stripDuplicateLeadingHeading,
  type BootMode,
  type CredentialMeta,
  type EntryBrowseResponse,
  type EntryDetailResponse,
  type EntryHistoryResponse,
  type Locale,
} from '@kioku/contracts'

import { t, type ServerMessageKey } from '../i18n'
import type { AffectedBacklink } from '../memory/deleteHelpers'
import { extractUnresolvedWikiLinks } from '../memory/linkLiveness'
import { shouldHintHybridFallback, type ExactSearchResult } from '../recall/exactSearch'
import { RECALL_LONG_ENTRY_CHARS } from '../recall/recall'
import { clipChars, inlineText, oneLine } from '../recall/text'

export { extractUnresolvedWikiLinks }

export function getToolInternalError(locale: Locale = DEFAULT_LOCALE): string {
  return t(locale, 'agent.mcp.internalError')
}

const OUTLINE_HINT_MIN_CHARS = 4_000

const BOOT_MODE_KEYS: Record<BootMode, ServerMessageKey> = {
  none: 'agent.mcp.bootMode.none',
  index: 'agent.mcp.bootMode.index',
  full: 'agent.mcp.bootMode.full',
}

const EVENT_TYPE_KEYS: Record<string, ServerMessageKey> = {
  create: 'agent.mcp.eventType.create',
  update: 'agent.mcp.eventType.update',
  delete: 'agent.mcp.eventType.delete',
  undelete: 'agent.mcp.eventType.undelete',
  restore: 'agent.mcp.eventType.restore',
  archive_note: 'agent.mcp.eventType.archive_note',
}

function eventTypeLabel(eventType: string, locale: Locale): string {
  const key = EVENT_TYPE_KEYS[eventType]
  return key ? t(locale, key) : eventType
}

export interface FormatEntryDetailOptions {
  view?: 'full' | 'outline' | undefined
  section?: string | undefined
  locale?: Locale | undefined
  isRestrictedScope?: boolean | undefined
}

const MAX_DELETE_BACKLINKS_IN_TEXT = 20

export function formatDeleteResult(
  id: string,
  affectedBacklinks: readonly AffectedBacklink[],
  locale: Locale = DEFAULT_LOCALE,
): string {
  const base = t(locale, 'agent.mcp.deleted', { id })
  if (!affectedBacklinks.length) return base
  const lines = [
    base,
    '',
    t(locale, 'agent.mcp.deletedBacklinksHeading', { count: affectedBacklinks.length }),
  ]
  for (const item of affectedBacklinks.slice(0, MAX_DELETE_BACKLINKS_IN_TEXT)) {
    lines.push(
      t(locale, 'agent.mcp.deletedBacklinkLine', {
        shortId: item.shortId,
        title: inlineText(item.title),
      }),
    )
  }
  const hiddenCount = affectedBacklinks.length - MAX_DELETE_BACKLINKS_IN_TEXT
  if (hiddenCount > 0) {
    lines.push(t(locale, 'agent.mcp.deletedBacklinksMore', { count: hiddenCount }))
  }
  return lines.join('\n')
}

export function formatEntryDetail(
  detail: EntryDetailResponse,
  options: FormatEntryDetailOptions = {},
): string {
  const locale = options.locale ?? DEFAULT_LOCALE
  const { entry, outboundLinks, backlinks, recentHistory, warnings } = detail
  const updatedDate = entry.updatedAt.slice(0, 10)
  const verifiedPart = entry.verifiedAt
    ? t(locale, 'agent.mcp.detail.verifiedPart', { date: entry.verifiedAt.slice(0, 10) })
    : ''
  const bootMode = effectiveBootMode(entry)
  const kindLabel = t(
    locale,
    entry.kind === 'episode' ? 'agent.mcp.kind.episode' : 'agent.mcp.kind.entry',
  )
  const lines: string[] = [
    `# ${inlineText(entry.title)} (${entry.shortId})`,
    t(locale, 'agent.mcp.detail.metaLine', {
      kind: kindLabel,
      bootMode: t(locale, BOOT_MODE_KEYS[bootMode]),
      version: entry.version,
      updated: updatedDate,
      verified: verifiedPart,
    }),
  ]
  if (entry.lastChangeSummary) {
    const historyHint =
      recentHistory && recentHistory.length > 1 ? t(locale, 'agent.mcp.detail.historyHint') : ''
    lines.push(
      t(locale, 'agent.mcp.detail.lastChange', {
        summary: inlineText(entry.lastChangeSummary),
        hint: historyHint,
      }),
    )
  } else if (recentHistory && recentHistory.length > 1) {
    lines.push(t(locale, 'agent.mcp.detail.historySummary', { count: recentHistory.length }))
  }
  if (entry.summary) {
    lines.push(t(locale, 'agent.mcp.detail.summary', { summary: inlineText(entry.summary) }))
  }

  const meta: string[] = []
  if (entry.projects.length) {
    meta.push(t(locale, 'agent.mcp.detail.metaProjects', { value: entry.projects.join(', ') }))
  }
  if (entry.envs.length) {
    meta.push(t(locale, 'agent.mcp.detail.metaEnvs', { value: entry.envs.join(', ') }))
  }
  if (entry.realms.length) {
    meta.push(t(locale, 'agent.mcp.detail.metaRealms', { value: entry.realms.join(', ') }))
  }
  if (entry.runtimes.length) {
    meta.push(t(locale, 'agent.mcp.detail.metaRuntimes', { value: entry.runtimes.join(', ') }))
  }
  if (entry.topics.length) {
    meta.push(t(locale, 'agent.mcp.detail.metaTopics', { value: entry.topics.join(', ') }))
  }
  if (entry.validTo) {
    meta.push(t(locale, 'agent.mcp.detail.metaValidTo', { value: entry.validTo }))
  }
  if (meta.length) lines.push(meta.join(' | '))
  if (entry.disclosure) {
    lines.push(
      t(locale, 'agent.mcp.detail.disclosure', { disclosure: inlineText(entry.disclosure) }),
    )
  }

  const cleanContent = stripDuplicateLeadingHeading(entry.title, entry.content)

  if (options.section) {
    const matched = extractMarkdownSection(cleanContent, options.section)
    if (matched) {
      lines.push('', matched.content)
    } else {
      const outline = extractMarkdownOutline(cleanContent)
      const listSep = t(locale, 'agent.mcp.detail.listSep')
      const available = outline.length
        ? outline
            .map((s) => t(locale, 'agent.mcp.detail.sectionQuote', { heading: s.heading }))
            .join(listSep)
        : t(locale, 'agent.mcp.detail.noSections')
      lines.push(
        '',
        t(locale, 'agent.mcp.detail.sectionNotFound', {
          section: inlineText(options.section),
          available,
        }),
      )
    }
  } else if (options.view === 'outline') {
    const outline = extractMarkdownOutline(cleanContent)
    lines.push('', t(locale, 'agent.mcp.detail.outlineHeading', { chars: cleanContent.length }))
    if (outline.length) {
      for (const sec of outline) {
        const preview = sec.preview ? ` — ${inlineText(sec.preview)}` : ''
        lines.push(
          t(locale, 'agent.mcp.detail.outlineItem', {
            heading: sec.heading,
            chars: sec.charCount,
            preview,
          }),
        )
      }
      lines.push('', t(locale, 'agent.mcp.detail.outlineTip'))
    } else {
      lines.push(clipChars(cleanContent, 500))
    }
  } else {
    if (cleanContent.length >= OUTLINE_HINT_MIN_CHARS) {
      const outline = extractMarkdownOutline(cleanContent)
      if (outline.length >= 2) {
        const items = outline
          .map((s) =>
            t(locale, 'agent.mcp.detail.sectionDirItem', {
              heading: s.heading,
              chars: s.charCount,
            }),
          )
          .join(' / ')
        lines.push('', t(locale, 'agent.mcp.detail.sectionDirLine', { items }))
      }
    }
    lines.push('', cleanContent)
  }

  const unresolvedLinks =
    detail.unresolvedLinks ??
    extractUnresolvedWikiLinks(entry.shortId, entry.content, outboundLinks)

  if (outboundLinks.length || backlinks.length || unresolvedLinks.length) {
    lines.push('', t(locale, 'agent.mcp.detail.linksHeading'))
    for (const link of outboundLinks) {
      const displayTitle = inlineText(link.title)
      const distinctRel = formatDistinctLinkRelation(
        link.relation ? inlineText(link.relation) : null,
        displayTitle,
      )
      const rel = distinctRel
        ? t(locale, 'agent.mcp.detail.linkRelation', { relation: distinctRel })
        : ''
      lines.push(
        t(locale, 'agent.mcp.detail.outboundLine', {
          shortId: link.shortId,
          title: displayTitle,
          rel,
        }),
      )
    }
    const entryDisplayTitle = inlineText(entry.title)
    for (const link of backlinks) {
      const displayTitle = inlineText(link.title)
      const distinctRel = formatDistinctLinkRelation(
        link.relation ? inlineText(link.relation) : null,
        entryDisplayTitle,
      )
      const rel = distinctRel
        ? t(locale, 'agent.mcp.detail.linkRelation', { relation: distinctRel })
        : ''
      lines.push(
        t(locale, 'agent.mcp.detail.backlinkLine', {
          shortId: link.shortId,
          title: displayTitle,
          rel,
        }),
      )
    }
    const unresolvedKey: ServerMessageKey = options.isRestrictedScope
      ? 'agent.mcp.detail.unresolvedLineRestricted'
      : 'agent.mcp.detail.unresolvedLineFull'
    for (const shortId of unresolvedLinks) {
      lines.push(t(locale, unresolvedKey, { shortId }))
    }
  }

  if (warnings?.length) {
    lines.push('', t(locale, 'agent.mcp.detail.warningsHeading'))
    for (const w of warnings) {
      lines.push(`- [${w.code}] ${localizeContractMessage(w.message, locale)}`)
    }
  }

  return lines.join('\n')
}

export function formatEntryHistory(
  targetLabel: string,
  res: EntryHistoryResponse,
  requestedVersion?: number,
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (!res.items.length) {
    return requestedVersion !== undefined
      ? t(locale, 'agent.mcp.history.versionNotFound', {
          target: targetLabel,
          version: requestedVersion,
        })
      : t(locale, 'agent.mcp.history.empty', { target: targetLabel })
  }

  const systemActor = t(locale, 'agent.mcp.history.systemActor')

  if (requestedVersion !== undefined) {
    const item = res.items[0]!
    const time = (item.occurredAt ?? item.createdAt).slice(0, 19).replace('T', ' ')
    const actor = item.actorMeta?.label ?? systemActor
    const lines = [
      t(locale, 'agent.mcp.history.snapshotHeading', {
        target: targetLabel,
        version: requestedVersion,
      }),
      t(locale, 'agent.mcp.history.snapshotMeta', {
        time,
        action: eventTypeLabel(item.eventType, locale),
        actor,
      }),
    ]
    if (item.changeSummary) {
      lines.push(
        t(locale, 'agent.mcp.history.changeSummary', { text: inlineText(item.changeSummary) }),
      )
    }
    if (item.snapshot) {
      lines.push(t(locale, 'agent.mcp.history.title', { title: inlineText(item.snapshot.title) }))
      if (item.snapshot.summary) {
        lines.push(
          t(locale, 'agent.mcp.detail.summary', { summary: inlineText(item.snapshot.summary) }),
        )
      }
      lines.push('', item.snapshot.content)
    }
    return lines.join('\n')
  }

  const lines: string[] = [
    t(locale, 'agent.mcp.history.timelineHeading', {
      target: targetLabel,
      count: res.items.length,
    }),
    '',
  ]
  for (const item of res.items) {
    const time = (item.occurredAt ?? item.createdAt).slice(0, 10)
    const ver =
      item.version !== null && item.version !== undefined
        ? `v${item.version}`
        : t(locale, 'agent.mcp.history.archivedLabel')
    const kind = eventTypeLabel(item.eventType, locale)
    const actor = item.actorMeta?.label ?? systemActor
    let detail = item.changeSummary ? inlineText(item.changeSummary) : ''
    if (!detail && item.diffMeta) {
      const delta = item.diffMeta.contentCharsAfter - item.diffMeta.contentCharsBefore
      const deltaText =
        delta === 0
          ? ''
          : delta > 0
            ? t(locale, 'agent.mcp.history.deltaPos', { delta })
            : t(locale, 'agent.mcp.history.deltaNeg', { delta })
      detail = item.diffMeta.changedFields.length
        ? t(locale, 'agent.mcp.history.changedFields', {
            fields: item.diffMeta.changedFields.join(', '),
            delta: deltaText,
          })
        : t(locale, 'agent.mcp.history.contentChanged', { delta: deltaText })
    }
    const suffix = detail ? ` — ${clipChars(detail, 140)}` : ''
    lines.push(t(locale, 'agent.mcp.history.timelineItem', { ver, time, kind, actor, suffix }))
  }
  lines.push('', t(locale, 'agent.mcp.history.tip'))
  return lines.join('\n')
}

export function formatBrowseResponse(
  res: EntryBrowseResponse,
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (!res.groups.length) return t(locale, 'agent.mcp.browse.empty')
  const lines: string[] = []
  for (const group of res.groups) {
    lines.push(
      t(locale, 'agent.mcp.browse.groupHeading', {
        label: inlineText(group.label),
        count: group.count,
      }),
    )
    for (const item of group.items) {
      const mode = effectiveBootMode(item)
      const pin =
        mode === 'full'
          ? t(locale, 'agent.mcp.browse.pinFull')
          : mode === 'index'
            ? t(locale, 'agent.mcp.browse.pinIndex')
            : ''
      const updated = item.updatedAt ? ` · ${item.updatedAt.slice(0, 10)}` : ''
      const chars =
        item.contentLength && item.contentLength >= 1000
          ? t(locale, 'agent.mcp.browse.charsK', { k: (item.contentLength / 1000).toFixed(1) })
          : ''
      const desc = item.summary?.trim() || item.disclosure?.trim() || ''
      const note = desc ? ` — ${clipChars(inlineText(desc), 100)}` : ''
      lines.push(`- ${item.shortId} · ${inlineText(item.title)}${pin}${updated}${chars}${note}`)
    }
    lines.push('')
  }
  if (res.truncated) lines.push(t(locale, 'agent.mcp.browse.truncated'))
  return lines.join('\n').trim()
}

export interface FormatCredentialListOptions {
  total?: number | undefined
  truncated?: boolean | undefined
  filtered?: boolean | undefined
  canReveal?: boolean | undefined
  supportsCli?: boolean | undefined
}

export function formatCredentialMetadataList(
  items: readonly CredentialMeta[],
  locale: Locale = DEFAULT_LOCALE,
  options: FormatCredentialListOptions = {},
): string {
  if (!items.length) {
    return t(locale, options.filtered ? 'agent.mcp.cred.emptyFiltered' : 'agent.mcp.cred.empty')
  }
  const listSep = t(locale, 'agent.mcp.detail.listSep')
  const lines: string[] = [t(locale, 'agent.mcp.cred.heading'), '']
  for (const item of items) {
    const cleanDesc = item.description ? inlineText(item.description) : ''
    const desc = cleanDesc ? ` — ${cleanDesc}` : ''
    const cleanLabel = inlineText(item.label)
    const labelPart = cleanLabel ? (locale === 'en' ? ` (${cleanLabel})` : `（${cleanLabel}）`) : ''
    const realms = item.allowedRealms?.length
      ? t(locale, 'agent.mcp.cred.realmsBadge', { realms: item.allowedRealms.join(', ') })
      : ''
    const tags = item.tags.length
      ? t(locale, 'agent.mcp.cred.tagsBadge', { tags: item.tags.join(', ') })
      : ''
    lines.push(
      t(locale, 'agent.mcp.cred.itemLine', {
        slug: item.slug,
        labelPart,
        realms: `${realms}${tags}`,
        desc,
      }),
    )
    if (item.uris.length) {
      lines.push(t(locale, 'agent.mcp.cred.urisLine', { uris: item.uris.join(listSep) }))
    }
    if (item.username) {
      lines.push(t(locale, 'agent.mcp.cred.usernameLine', { username: inlineText(item.username) }))
    }
    if (item.fieldMeta.length) {
      const fieldSummary = item.fieldMeta
        .map((field) => {
          const level = t(locale, field.secret ? 'agent.mcp.cred.secret' : 'agent.mcp.cred.plain')
          const primary =
            field.name === item.primaryField ? t(locale, 'agent.mcp.cred.primarySuffix') : ''
          return t(locale, 'agent.mcp.cred.fieldItem', { name: field.name, level, primary })
        })
        .join(listSep)
      lines.push(t(locale, 'agent.mcp.cred.availableFields', { fields: fieldSummary }))
    } else {
      lines.push(t(locale, 'agent.mcp.cred.defaultField', { field: item.primaryField }))
    }
    lines.push(t(locale, 'agent.mcp.cred.updatedAtLine', { updatedAt: item.updatedAt }))
  }
  if (options.truncated && options.total !== undefined) {
    lines.push(
      '',
      t(locale, 'agent.mcp.cred.truncated', { shown: items.length, total: options.total }),
    )
  }
  const supportsCli = options.supportsCli ?? true
  const canReveal = options.canReveal ?? false
  if (supportsCli && canReveal) {
    const sep = locale === 'en' ? ' ' : ''
    lines.push(
      '',
      `${t(locale, 'agent.mcp.cred.tip')}${sep}${t(locale, 'agent.mcp.cred.tipRevealSuffix')}`,
    )
  } else if (!supportsCli && canReveal) {
    lines.push('', t(locale, 'agent.mcp.cred.tipRevealOnly'))
  } else if (supportsCli) {
    lines.push('', t(locale, 'agent.mcp.cred.tip'))
  }
  return lines.join('\n')
}

export function formatSavedCredentialResult(
  credential: CredentialMeta,
  created: boolean,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return t(locale, created ? 'agent.mcp.cred.savedCreated' : 'agent.mcp.cred.savedUpdated', {
    slug: credential.slug,
    label: inlineText(credential.label),
    updatedAt: credential.updatedAt,
  })
}

export function formatCredentialRevealText(
  slug: string,
  fields: readonly { field: string; value: string }[],
  locale: Locale = DEFAULT_LOCALE,
): string {
  const lines: string[] = [t(locale, 'agent.mcp.cred.revealHeading', { slug }), '']
  for (const item of fields) {
    lines.push(
      t(locale, 'agent.mcp.cred.revealFieldLine', { field: item.field, value: item.value }),
    )
  }
  return lines.join('\n')
}

export interface FormatExactSearchOptions {
  query: string
  hasExplicitSceneFilter?: boolean | undefined
  includeEpisodes?: boolean | undefined
  locale?: Locale | undefined
}

export function formatExactSearchResponse(
  res: ExactSearchResult,
  options: FormatExactSearchOptions,
): string {
  const locale = options.locale ?? DEFAULT_LOCALE
  const trimmedQuery = options.query.trim()
  if (!res.candidates.length) {
    if (res.total > 0 && res.offset > 0) {
      return t(locale, 'agent.mcp.exact.outOfRange', {
        total: res.total,
        offset: res.offset,
      })
    }
    const lines = [t(locale, 'agent.mcp.exact.empty', { query: oneLine(trimmedQuery) })]
    if (options.hasExplicitSceneFilter) {
      lines.push(t(locale, 'agent.mcp.exact.sceneFilterHint'))
    }
    if (!options.includeEpisodes) {
      lines.push(t(locale, 'agent.mcp.search.includeEpisodesHint'))
    }
    if (shouldHintHybridFallback(trimmedQuery)) {
      lines.push(t(locale, 'agent.mcp.exact.hybridFallbackHint'))
    }
    return lines.join('\n')
  }

  const start = res.offset + 1
  const end = res.offset + res.candidates.length
  const lines: string[] = [
    t(locale, 'agent.mcp.exact.heading', {
      total: res.total,
      start,
      end,
    }),
  ]
  if (res.candidates.some((item) => item.kind === 'episode')) {
    lines.push(t(locale, 'agent.recall.episodeReferenceNote'))
  }

  for (const item of res.candidates) {
    const kindBadge = item.kind === 'episode' ? '[episode] ' : ''
    const tags = [...item.projects, ...item.envs, ...item.realms, ...item.runtimes]
    const scopeHint = tags.length ? ` [${tags.join(', ')}]` : ''
    const updated = item.updatedAt
      ? t(locale, 'agent.recall.recallUpdated', { date: item.updatedAt.slice(0, 10) })
      : ''
    const sizeHint =
      item.charCount !== undefined && item.charCount >= RECALL_LONG_ENTRY_CHARS
        ? t(locale, 'agent.recall.recallLongHint', { k: (item.charCount / 1000).toFixed(1) })
        : ''
    lines.push(
      `- ${kindBadge}${item.shortId} · ${inlineText(item.title)}${scopeHint}${updated}${sizeHint}`,
    )
    if (item.snippet) {
      lines.push(t(locale, 'agent.mcp.exact.snippetLine', { snippet: item.snippet }))
    } else if (item.summary?.trim()) {
      lines.push(
        t(locale, 'agent.mcp.exact.snippetLine', {
          snippet: clipChars(inlineText(item.summary), 160),
        }),
      )
    }
  }

  const nextOffset = res.offset + res.candidates.length
  if (nextOffset < res.total) {
    lines.push(
      '',
      nextOffset <= RECALL_EXACT_OFFSET_MAX
        ? t(locale, 'agent.mcp.exact.moreTip', {
            remaining: res.total - nextOffset,
            nextOffset,
          })
        : t(locale, 'agent.mcp.exact.moreLimitReachedTip', {
            remaining: res.total - nextOffset,
            maxOffset: RECALL_EXACT_OFFSET_MAX,
          }),
    )
  }

  return lines.join('\n')
}
