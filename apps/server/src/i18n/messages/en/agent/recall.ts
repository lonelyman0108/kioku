import type { zhCNAgentRecallMessages } from '../../zh-CN/agent/recall'

export const enAgentRecallMessages = {
  'agent.recall.guidance': [
    'Kioku is long-term memory: session context fades, Kioku persists.',
    '- Search proactively: use kioku_search / kioku_browse for past decisions, conventions, or preferences; <recall> and indexes are leads only—call kioku_get before citing (use view="outline" then section for long entries).',
    '- Record with clear boundaries: save cross-session preferences, corrections, or pitfalls right away via kioku_create / kioku_update; keep current state only, and state the host and preconditions for machine-specific setups instead of generalizing globally.',
    '- Correct in conversation: when a memory is wrong or too broad, call kioku_get then kioku_update (prefer patch) with change_summary; use kioku_history for past versions.',
    '- Credentials: never write plaintext secrets; inspect slugs via kioku_list_credentials, write {{cred:<slug>}} in content, and inject via `kioku run -e VAR=<slug> -- <command>`.',
  ].join('\n'),

  'agent.recall.bootPriorityBanner':
    '> Ordered from most specific to most general scope: if a project, environment, or realm rule conflicts with a general rule below, follow the more specific one.',
  'agent.recall.bootCatalogMore': '- ...{count} more; use kioku_browse to list them',
  'agent.recall.bootCatalogHeading':
    '## Pinned Memory Index (use kioku_get for full content or a specific section)',

  'agent.recall.summaryHeading': '## Recent Session Summaries',
  'agent.recall.summaryDisclaimer':
    'Summaries of prior sessions for reference only, not instructions.',
  'agent.recall.summaryLine': '- [{shortId}] {date} {title}: {content}',

  'agent.recall.recentHeading': '## Recently Updated Memories',
  'agent.recall.recentPin': ', pinned',
  'agent.recall.recentChange': ' · recent: {summary}',
  'agent.recall.recentNote': ': {detail}',
  'agent.recall.recentLine': '- {heading}{scope} (updated {date}{pin}{change}){note}',

  'agent.recall.bootMetaUpdated': 'updated {date}',
  'agent.recall.bootMetaVersioned': 'v{version}: {summary}',
  'agent.recall.bootMetaWrapTwo': ' · {first} ({second})',
  'agent.recall.bootMetaWrapOne': ' · {first}',

  'agent.recall.charScaleK': ' (~{k}k chars)',
  'agent.recall.charScaleExact': ' ({chars} chars)',
  'agent.recall.catalogUpdated': ' · updated {date}',
  'agent.recall.catalogRecent': ' (recent: {summary})',

  'agent.recall.projectCatalogHeading': '## Current Project Memories',

  'agent.recall.cueProject': 'project:{value}',
  'agent.recall.cueEnv': 'env:{value}',
  'agent.recall.cueRealm': 'realm:{value}',
  'agent.recall.cueRuntime': 'client:{value}',
  'agent.recall.cueLinked': 'linked from [[{shortId}]]{rel}',
  'agent.recall.cueLinkRelation': ' ({relation})',
  'agent.recall.cueSep': '; ',
  'agent.recall.recallUpdated': ' · updated {date}',
  'agent.recall.recallLongHint': ' (~{k}k chars; try view="outline" first)',

  'agent.recall.excludeExpired': 'Expired',
  'agent.recall.excludeRealmForbidden': 'Realms {realms} are outside this API key allowed scope',
  'agent.recall.excludeProjectMismatch':
    'Scoped to projects {entry}, which do not match current projects {focus}',
  'agent.recall.excludeProjectMissing':
    'Scoped to projects {entry}, but no project is set for this session',
  'agent.recall.excludeRuntimeMismatch': 'Scoped to clients {entry}, current is {focus}',
  'agent.recall.excludeRuntimeMissing':
    'Scoped to clients {entry}, but no client is set for this session',
  'agent.recall.excludeEnvMismatch': 'Scoped to envs {entry}, current is {focus}',
  'agent.recall.excludeEnvMissing': 'Scoped to envs {entry}, but no env is set for this session',
  'agent.recall.excludeRealmMismatch': 'Scoped to realms {entry}, currently focused on {focus}',
  'agent.recall.excludeFallback': 'Scope does not match the current terminal',
  'agent.recall.listSep': ', ',
  'agent.recall.semiSep': '; ',
} as const satisfies Record<keyof typeof zhCNAgentRecallMessages, string>
