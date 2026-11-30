import type { zhCNCommonMessages } from '../zh-CN/common'

export const enCommonMessages = {
  'common.readFailed': 'Failed to load',
  'common.networkFailed': 'Network connection failed',
  'common.requestFailedHttp': 'Request failed: HTTP {status}',
  'common.singleTidyFailed': 'Failed to tidy memory',
  'common.singleTidyDisconnected': 'Connection interrupted before receiving the full tidy result',
  'common.save': 'Save',
  'common.saving': 'Saving…',
  'common.cancel': 'Cancel',
  'common.delete': 'Delete',
  'common.close': 'Close',
  'common.retry': 'Retry',
  'common.refresh': 'Refresh',
  'common.copy': 'Copy',
  'common.copied': 'Copied',
  'common.loading': 'Loading…',
  'common.search': 'Search',
  'common.clearFilters': 'Clear filters',
  'common.unknown': 'Unknown',
  'common.none': 'None',

  'nav.memories': 'Memories',
  'nav.organize': 'Organize',
  'nav.credentials': 'Credentials',
  'nav.settings': 'Settings',

  'locale.label': 'Language',
  'locale.system': 'Follow browser',
  'locale.systemWithCurrent': 'Follow browser ({current})',
  'locale.zhCN': '简体中文',
  'locale.zhTW': '繁體中文',
  'locale.en': 'English',
  'locale.instanceLabel': 'Instance default language',
  'locale.instanceDescription':
    'Used for background organization, session summaries, and client requests without a language header',
  'locale.saved': 'Instance default language updated',
} as const satisfies Record<keyof typeof zhCNCommonMessages, string>
