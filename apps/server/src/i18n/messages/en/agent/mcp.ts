import type { zhCNAgentMcpMessages } from '../../zh-CN/agent/mcp'

export const enAgentMcpMessages = {
  'agent.mcp.getUnsupported': 'GET subscriptions are not supported',
  'agent.mcp.internalError': 'Internal server error; please try again later',
  'agent.mcp.searchEmpty': 'No relevant memories found.',
  'agent.mcp.search.includeEpisodesHint':
    'Tip: recent session summaries are excluded by default; pass `include_episodes: true` to include them.',
  'agent.mcp.searchHybridLimitExceeded':
    'limit cannot exceed {max} in hybrid mode (use mode: "exact" for larger pages)',
  'agent.mcp.deleted': 'Moved {id} to trash.',
  'agent.mcp.deletedBacklinksHeading':
    'Note: {count} memory item(s) still link to this memory; consider cleaning up or updating their links:',
  'agent.mcp.deletedBacklinkLine': '- [[{shortId}]] {title}',
  'agent.mcp.deletedBacklinksMore': '- {count} more omitted; search by short ID to locate them',

  'agent.mcp.exact.empty': 'No exact literal matches found for "{query}" (0 total).',
  'agent.mcp.exact.sceneFilterHint':
    'Tip: no matches under the current scope filter; retry without env, realm, project, or runtime filters.',
  'agent.mcp.exact.hybridFallbackHint':
    'Tip: no exact literal match found; for semantic or topic search, use the default mode: "hybrid".',
  'agent.mcp.exact.outOfRange':
    'Exact search matched {total} total; offset={offset} is past the end of results.',
  'agent.mcp.exact.heading': '## Exact Matches ({total} total, showing {start}-{end})',
  'agent.mcp.exact.snippetLine': '  Match: {snippet}',
  'agent.mcp.exact.moreTip':
    'Tip: {remaining} more matches available; pass `offset: {nextOffset}` for the next page.',
  'agent.mcp.exact.moreLimitReachedTip':
    'Tip: {remaining} more matches exist, but the pagination offset limit ({maxOffset}) has been reached; narrow the keyword or add env, realm, project, or client filters.',

  'agent.mcp.bootMode.none': 'On-demand',
  'agent.mcp.bootMode.index': 'Index pinned',
  'agent.mcp.bootMode.full': 'Full pinned',

  'agent.mcp.eventType.create': 'Created',
  'agent.mcp.eventType.update': 'Updated',
  'agent.mcp.eventType.delete': 'Moved to trash',
  'agent.mcp.eventType.undelete': 'Recovered',
  'agent.mcp.eventType.restore': 'Restored version',
  'agent.mcp.eventType.archive_note': 'Archived note',

  'agent.mcp.kind.entry': 'Formal memory',
  'agent.mcp.kind.episode': 'Session summary',

  'agent.mcp.detail.verifiedPart': ' (verified: {date})',
  'agent.mcp.detail.metaLine':
    'Kind: {kind} | Boot mode: {bootMode} | Version: v{version} | Updated: {updated}{verified}',
  'agent.mcp.detail.historyHint': ' (more history available via kioku_history)',
  'agent.mcp.detail.lastChange': 'Last change: {summary}{hint}',
  'agent.mcp.detail.historySummary':
    'History: {count}+ recent changes recorded; call kioku_history to inspect',
  'agent.mcp.detail.summary': 'Summary: {summary}',
  'agent.mcp.detail.metaProjects': 'Projects: {value}',
  'agent.mcp.detail.metaEnvs': 'Envs: {value}',
  'agent.mcp.detail.metaRealms': 'Realms: {value}',
  'agent.mcp.detail.metaRuntimes': 'Clients: {value}',
  'agent.mcp.detail.metaTopics': 'Topics: {value}',
  'agent.mcp.detail.metaValidTo': 'Valid until: {value}',
  'agent.mcp.detail.disclosure': 'Recall cue: {disclosure}',
  'agent.mcp.detail.noSections': '(no level-2 sections in content)',
  'agent.mcp.detail.sectionQuote': '"{heading}"',
  'agent.mcp.detail.listSep': ', ',
  'agent.mcp.detail.sectionNotFound':
    'Section "{section}" not found. Available sections: {available}',
  'agent.mcp.detail.outlineHeading': '## Content Outline ({chars} chars total)',
  'agent.mcp.detail.outlineItem': '- {heading} ({chars} chars){preview}',
  'agent.mcp.detail.outlineTip':
    'Tip: pass `section: "<heading>"` to kioku_get to read a specific section.',
  'agent.mcp.detail.sectionDirLine': 'Sections: {items}',
  'agent.mcp.detail.sectionDirItem': '{heading} ({chars} chars)',
  'agent.mcp.detail.linksHeading': '## Linked Memories',
  'agent.mcp.detail.linkRelation': ' ({relation})',
  'agent.mcp.detail.outboundLine': '- Outbound: [[{shortId}]] {title}{rel}',
  'agent.mcp.detail.backlinkLine': '- Backlink: [[{shortId}]] {title}{rel}',
  'agent.mcp.detail.unresolvedLineFull': '- Unresolved: [[{shortId}]] (target missing or deleted)',
  'agent.mcp.detail.unresolvedLineRestricted':
    '- Unresolved: [[{shortId}]] (unresolved in current scope)',
  'agent.mcp.detail.warningsHeading': '## Structure Notes (non-blocking, saved)',

  'agent.mcp.history.versionNotFound': 'No history found for {target} version v{version}.',
  'agent.mcp.history.empty': 'No history found for {target}.',
  'agent.mcp.history.systemActor': 'System',
  'agent.mcp.history.snapshotHeading': '# {target} · Version v{version}',
  'agent.mcp.history.snapshotMeta': 'Time: {time} | Action: {action} | Source: {actor}',
  'agent.mcp.history.changeSummary': 'Change note: {text}',
  'agent.mcp.history.title': 'Title: {title}',
  'agent.mcp.history.timelineHeading': '# {target} · Change History ({count})',
  'agent.mcp.history.archivedLabel': 'Archived',
  'agent.mcp.history.deltaPos': ' (+{delta} chars)',
  'agent.mcp.history.deltaNeg': ' ({delta} chars)',
  'agent.mcp.history.changedFields': 'Changed fields: {fields}{delta}',
  'agent.mcp.history.contentChanged': 'Content changed{delta}',
  'agent.mcp.history.timelineItem': '- {ver} · {time} · {kind} ({actor}){suffix}',
  'agent.mcp.history.tip':
    'Tip: pass `version: <number>` to kioku_history to view the full snapshot of a specific version.',

  'agent.mcp.browse.empty': 'No matching memories found.',
  'agent.mcp.browse.groupHeading': '## {label} ({count})',
  'agent.mcp.browse.pinFull': ' [full pinned]',
  'agent.mcp.browse.pinIndex': ' [index pinned]',
  'agent.mcp.browse.charsK': ' · {k}k chars',
  'agent.mcp.browse.truncated': 'Results truncated; add filters to narrow the list.',

  'agent.mcp.cred.empty': 'No available credentials.',
  'agent.mcp.cred.emptyFiltered':
    'No matching credentials found; call kioku_list_credentials with no arguments to browse the full catalog.',
  'agent.mcp.cred.heading': '## Available Credentials (Metadata Only)',
  'agent.mcp.cred.realmsBadge': ' [realms: {realms}]',
  'agent.mcp.cred.tagsBadge': ' [tags: {tags}]',
  'agent.mcp.cred.itemLine': '- `{slug}`{labelPart}{realms}{desc}',
  'agent.mcp.cred.urisLine': '  - URLs: {uris}',
  'agent.mcp.cred.usernameLine': '  - Username: `{username}`',
  'agent.mcp.cred.secret': 'secret',
  'agent.mcp.cred.plain': 'plain',
  'agent.mcp.cred.primarySuffix': ', default',
  'agent.mcp.cred.fieldItem': '`{name}` ({level}{primary})',
  'agent.mcp.cred.availableFields': '  - Available fields: {fields}',
  'agent.mcp.cred.defaultField': '  - Default field: `{field}`',
  'agent.mcp.cred.updatedAtLine': '  - Updated: `{updatedAt}`',
  'agent.mcp.cred.truncated':
    'Showing first {shown} of {total} matching credentials; pass url, query, or a higher limit to narrow results.',
  'agent.mcp.cred.tip':
    'Tip: all credential values are encrypted; run commands with `kioku run -e VAR=<slug> -- <command>` (default field) or `kioku run -e VAR=<slug>#<field> -- <command>` (named field; unknown fields fail immediately).',
  'agent.mcp.cred.tipRevealSuffix':
    'For browser login or interactive prompts, call kioku_reveal_credential(slug, fields, purpose) on demand and never echo plaintext.',
  'agent.mcp.cred.tipRevealOnly':
    'Tip: all credential values are encrypted; for browser login or interactive prompts, call kioku_reveal_credential(slug, fields, purpose) on demand and never echo plaintext.',
  'agent.mcp.cred.savedCreated':
    'Created managed credential `{slug}` ({label}), updatedAt: {updatedAt}.',
  'agent.mcp.cred.savedUpdated':
    'Updated managed credential `{slug}` ({label}), updatedAt: {updatedAt}.',
  'agent.mcp.cred.revealHeading':
    '## Credential Plaintext: `{slug}` (never write into memories or repeat in replies)',
  'agent.mcp.cred.revealFieldLine': '- `{field}`: {value}',

  'agent.mcp.patch.kind':
    'Local patch mode: replace (exact snippet replacement), insert_under_heading (append inside a level-2 section), or append (append at end of document)',
  'agent.mcp.patch.oldText': 'Exact snippet to replace when kind=replace (must match uniquely)',
  'agent.mcp.patch.newText':
    'Replacement snippet when kind=replace (describe current state and rationale directly; avoid transition phrasing such as "no longer / switched to / replaced with"; pass empty string "" to delete the matched snippet)',
  'agent.mcp.patch.heading': 'Level-2 section heading when kind=insert_under_heading',
  'agent.mcp.patch.text':
    'Text to write when kind=insert_under_heading or append (describe current state and rationale only; no changelogs or transition phrasing like "no longer / switched to")',

  'agent.mcp.tool.boot.desc':
    'Load pinned memories and recent session summaries for the current access key and scene',
  'agent.mcp.tool.boot.project': 'Current project slug',
  'agent.mcp.tool.boot.deviceKey': 'Current device identifier',
  'agent.mcp.tool.boot.env': 'Temporary environment focus override, e.g. mac, win, linux',
  'agent.mcp.tool.boot.realm':
    'Temporary realm focus override (affects boot focus only; never widens access key authorization)',
  'agent.mcp.tool.boot.runtime':
    'Temporary client identifier override (custom client names supported)',

  'agent.mcp.tool.search.desc':
    'Search long-term memories. Always use the default mode="hybrid" (vector + weighted full-text + scope affinity + one-hop wiki links) for semantic, topic, or natural-language queries; switch to mode="exact" only for deterministic literal lookups with short keywords (short IDs, domains, IPs, code symbols, deprecated terms) with pagination—searching m-xxxxxx finds every memory referencing that ID even if the target was deleted',
  'agent.mcp.tool.search.query':
    'Search query or exact literal keyword (for mode="exact", pass a short literal term; ASCII queries must be at least 2 characters)',
  'agent.mcp.tool.search.mode':
    'Search mode: hybrid (default for semantic/topic recall) or exact (case-insensitive literal substring match for short IDs, domains, IPs, code symbols, or deprecated terms, with pagination)',
  'agent.mcp.tool.search.limit':
    'Maximum results to return (default 10; up to 30 in hybrid mode, up to 50 in exact mode)',
  'agent.mcp.tool.search.offset':
    'Pagination offset, effective only in mode="exact" (default 0, max 5000)',
  'agent.mcp.tool.search.env':
    'Environment filter/focus (temporary ranking focus in hybrid mode; strict tag filter in exact mode, excluding entries without matching env tags), e.g. mac, win, linux',
  'agent.mcp.tool.search.realm':
    'Realm filter/focus (temporary ranking focus in hybrid mode; strict tag filter in exact mode, excluding entries without matching realm tags; never widens access key authorization)',
  'agent.mcp.tool.search.project':
    'Project filter/focus (temporary ranking focus in hybrid mode; strict tag filter in exact mode, excluding entries without matching project tags)',
  'agent.mcp.tool.search.runtime':
    'Client filter/focus (temporary ranking focus in hybrid mode; strict tag filter in exact mode, excluding entries without matching client tags)',
  'agent.mcp.tool.search.includeEpisodes':
    'Include active unexpired recent session summaries (default false; in hybrid mode uses an isolated full-text channel for reference only, in exact mode includes both formal memories and active summaries)',

  'agent.mcp.tool.get.desc':
    'Read memory content, summary, update time, and linked neighbors by short ID (m-xxxxxx) or exact title; supports outline view or direct level-2 section extraction',
  'agent.mcp.tool.get.id': 'Memory short ID (e.g. m-234abc) or exact title',
  'agent.mcp.tool.get.view':
    'View mode: full (default full content) or outline (summary and level-2 section outline only)',
  'agent.mcp.tool.get.section':
    'Read only the specified level-2 section (## heading), ideal for large manuals',

  'agent.mcp.tool.history.desc':
    'Read a memory semantic change timeline, or inspect a specific historical snapshot by version (omits large snapshots by default to save context)',
  'agent.mcp.tool.history.id': 'Memory short ID (e.g. m-234abc) or exact title',
  'agent.mcp.tool.history.limit': 'Number of recent events to return (default 10)',
  'agent.mcp.tool.history.version':
    'When provided, return the full snapshot content for that version',

  'agent.mcp.tool.browse.desc':
    'Browse visible memory directory grouped by project, env, realm, client, topic, or kind (with update times and sizes)',
  'agent.mcp.tool.browse.groupBy': 'Grouping dimension (default project)',
  'agent.mcp.tool.browse.kind': 'Filter by kind: entry or episode',
  'agent.mcp.tool.browse.topic': 'Filter by topic tag',
  'agent.mcp.tool.browse.project': 'Filter by project',
  'agent.mcp.tool.browse.env': 'Filter by environment',
  'agent.mcp.tool.browse.realm': 'Filter by realm',
  'agent.mcp.tool.browse.runtime': 'Filter by client',
  'agent.mcp.tool.browse.pinnedOnly': 'Only include boot-pinned memories',
  'agent.mcp.tool.browse.query': 'Filter by title or short ID keyword',
  'agent.mcp.tool.browse.limit': 'Maximum number of items to return',

  'agent.mcp.tool.create.desc':
    'Create a flat long-term memory; write title, summary, content, and change_summary in {language} (keep proper nouns, code, commands, and identifiers as-is); keep titles short and stable without dates or changelogs, write only current state and lasting rationale without changelogs or transition phrasing, state the host and preconditions for machine-specific setups to avoid over-generalizing, link other memories with bare [[m-xxxxxx]] by default (readers and UI resolve current titles automatically; never copy titles into |..., use [[m-xxxxxx|context]] only for brief context); for service accounts record only host, port, role, and credential slug—never plaintext secrets or passwords',
  'agent.mcp.tool.create.title':
    'Short stable topic title (recommended <=24 chars, max 80 chars); never include dates or changelogs',
  'agent.mcp.tool.create.summary':
    '1-2 sentence current summary (<=300 chars) for boot indexes and search previews',
  'agent.mcp.tool.create.content':
    'Markdown content (write only current state and lasting rationale without changelogs or transition phrasing; for single-host setups, local paths, or conditional rules, specify the host and preconditions; do not repeat the title on the first line)',
  'agent.mcp.tool.create.changeSummary':
    'Initial creation context (single line, recorded in version history)',
  'agent.mcp.tool.create.topics': 'List of topic tags',
  'agent.mcp.tool.create.envs':
    'Applicable environments or host identifiers, supporting OS names (e.g. ["mac", "linux", "win"]) and custom host slugs (e.g. ["home-24"]); envs match by overlap, so for single-host isolation tag only the host slug without mixing in a generic OS name',
  'agent.mcp.tool.create.realms':
    'Applicable realms, e.g. ["work"]; unrestricted keys omit for global scope, while realm-scoped keys inherit default realms when omitted (cannot pass an explicit empty array)',
  'agent.mcp.tool.create.projects': 'List of applicable project slugs',
  'agent.mcp.tool.create.runtimes':
    'List of applicable client identifiers (custom names supported)',
  'agent.mcp.tool.create.bootMode':
    'Boot loading mode: full (inject full content at session start; reserve for concise cross-session core rules, <=1200 chars), index (inject summary line only, ideal for long references), none (on-demand recall, default)',
  'agent.mcp.tool.create.isPinned':
    'Legacy alias: true maps to boot_mode=full, false maps to none; boot_mode takes precedence when both are provided',
  'agent.mcp.tool.create.disclosure':
    'Brief recall cue describing when to remember this entry (include host and preconditions for single-machine or conditional rules)',
  'agent.mcp.tool.create.validTo':
    'Expiration timestamp (ISO 8601 with timezone); omit for no expiry',

  'agent.mcp.tool.update.desc':
    'Update an existing memory current state, summary, or metadata; write updated text and change_summary in {language} (keep proper nouns, code, commands, and identifiers as-is); also used during conversation to tighten scope or fix preconditions upon user correction; prefer patch for a single local edit or patches for multiple scattered edits (applied sequentially and atomically in array order; pass new_text="" on replace to delete matched text) over full content replacement, keep content and summary strictly to current state without historical transition phrasing (such as "no longer / switched to / replaced with"), link other memories with bare [[m-xxxxxx]] by default (readers and UI resolve current titles automatically; never copy titles into |..., use [[m-xxxxxx|context]] only for brief context), adjust envs/projects/disclosure together, and record what changed and why in change_summary',
  'agent.mcp.tool.update.id': 'Memory short ID (e.g. m-234abc) or exact title',
  'agent.mcp.tool.update.expectedVersion': 'Expected version number (optimistic lock)',
  'agent.mcp.tool.update.title':
    'Stable short topic title (recommended <=24 chars); never include dates or changelogs',
  'agent.mcp.tool.update.summary':
    '1-2 sentence current summary (describe current state and conclusion only, without change history or transition phrasing; pass null to clear)',
  'agent.mcp.tool.update.content':
    'Full content replacement (mutually exclusive with patch and patches); keep current state and rationale only, without historical logs or transition phrasing like "no longer / switched to / deprecated" (put change history in change_summary)',
  'agent.mcp.tool.update.patch':
    'Single local patch update (mutually exclusive with content and patches), preferred for long documents to avoid dropping unrelated sections; pass new_text="" on replace to delete matched text, and write only current state and rationale without transition phrasing (put change history in change_summary)',
  'agent.mcp.tool.update.patches':
    'Array of 1-10 local patches (mutually exclusive with content and patch), applied sequentially and atomically in array order (any failure rolls back the entire update); prefer this for scattered small edits instead of full content rewrites, and pass new_text="" on replace to delete matched text',
  'agent.mcp.tool.update.changeSummary':
    'What changed and why (single line), stored in version history and shown in recall/listings',
  'agent.mcp.tool.update.verified': 'Set to true to refresh the last-verified timestamp',
  'agent.mcp.tool.update.topics': 'Replace list of topic tags',
  'agent.mcp.tool.update.envs':
    'Replace applicable environments or host identifiers (mac/linux/win or custom host slugs like home-24; overlap match, use host slug alone for single-host isolation)',
  'agent.mcp.tool.update.realms': 'Replace list of applicable realms',
  'agent.mcp.tool.update.projects': 'Replace list of applicable projects',
  'agent.mcp.tool.update.runtimes': 'Replace list of applicable clients (custom names supported)',
  'agent.mcp.tool.update.bootMode':
    'Change boot loading mode: full (concise cross-session core rules), index (summary index line only), none (on-demand recall)',
  'agent.mcp.tool.update.isPinned':
    'Legacy alias: true pins as full, false unpins to none; boot_mode takes precedence when both are provided',
  'agent.mcp.tool.update.disclosure': 'Recall cue description (pass null to clear)',
  'agent.mcp.tool.update.validTo':
    'Expiration timestamp (ISO 8601 with timezone; pass null to make permanent)',

  'agent.mcp.tool.delete.desc': 'Soft-delete a memory (moves to trash; recoverable in console)',
  'agent.mcp.tool.delete.id': 'Memory short ID (e.g. m-234abc) or exact title',
  'agent.mcp.tool.delete.expectedVersion': 'Expected version number',
  'agent.mcp.tool.delete.changeSummary':
    'Reason for deletion or retirement (in {language}; recorded in history)',

  'agent.mcp.tool.listCredentials.desc':
    'Search or list managed credential metadata accessible to this access key (slug, label, URLs, username, tags, field names, allowed realms; never returns secret values). Prefer passing only url or query; fall back to no arguments to scan the full catalog',
  'agent.mcp.tool.listCredentials.url':
    'Match by URL, domain, or IP:port (e.g. https://panel.example.com or 192.0.2.20:5432)',
  'agent.mcp.tool.listCredentials.query':
    'Keyword search across slug, label, URLs, username, description, and tags',
  'agent.mcp.tool.listCredentials.limit': 'Max items to return (default 50, max 200)',

  'agent.mcp.tool.saveCredentials.desc':
    'Save or update an encrypted managed credential. Write label and description in {language} (keep proper nouns, URLs, usernames, slugs, and identifiers as-is). Call this directly for user-provided or newly deployed secrets (for incidental .env/config secrets seen during troubleshooting, ask once before saving), confirming briefly without echoing plaintext. Returns 409 with a non-secret summary if slug or a visible (host, username) collides; pass slug and expected_updated_at to update an existing credential (secret writes to its existing default field; omit secret and pass fields to update only non-default fields like password on database or passphrase on ssh, or metadata)',
  'agent.mcp.tool.saveCredentials.label':
    'Display name in {language} (e.g. "Home NAS Admin", "GitHub Release Token")',
  'agent.mcp.tool.saveCredentials.url':
    'Optional login URL, endpoint, or host:port (newline-separated for multiple; indexed as plain; never include embedded credentials or password-bearing DSNs)',
  'agent.mcp.tool.saveCredentials.username':
    'Optional username or account identifier (indexed as plain)',
  'agent.mcp.tool.saveCredentials.secret':
    'Primary secret value (required on create, optional on update; on update writes to the credential default field—omit when updating other fields via fields)',
  'agent.mcp.tool.saveCredentials.fields':
    'Optional extra key-value fields (host/port/database are plain metadata by default, others secret; on update with secret omitted, updates specified fields directly)',
  'agent.mcp.tool.saveCredentials.description': 'Optional usage description (in {language})',
  'agent.mcp.tool.saveCredentials.realms':
    'Optional allowed realms (defaults to key scope when omitted)',
  'agent.mcp.tool.saveCredentials.tags': 'Optional tags for discovery',
  'agent.mcp.tool.saveCredentials.slug':
    'Optional credential slug (auto-generated on create if omitted; required when updating)',
  'agent.mcp.tool.saveCredentials.expectedUpdatedAt':
    'Optional optimistic-lock timestamp (updatedAt from list or 409 conflict summary) when updating',

  'agent.mcp.tool.revealCredentials.desc':
    'Reveal specific plaintext fields of a single credential on demand (always audited and rate-limited). Use only for browser login, interactive prompts, or shell-less assistants; prefer kioku run for CLI tasks. Never repeat plaintext in replies or memories',
  'agent.mcp.tool.revealCredentials.slug': 'Target credential slug (from kioku_list_credentials)',
  'agent.mcp.tool.revealCredentials.fields':
    'Optional field names to reveal (max 8; defaults to the primary field when omitted)',
  'agent.mcp.tool.revealCredentials.purpose':
    'Required brief reason for revealing this credential (in {language}; recorded in audit logs)',
} as const satisfies Record<keyof typeof zhCNAgentMcpMessages, string>
