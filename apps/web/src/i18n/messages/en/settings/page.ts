import type { zhCNSettingsPageMessages } from '../../zh-CN/settings/page'

export const enSettingsPageMessages = {
  'settings.page.unconfigured': 'Not set',
  'settings.page.indexProgress': 'Indexed {pct}%',
  'settings.page.groupConnect': 'Connect',
  'settings.page.groupModels': 'Models & Organize',
  'settings.page.groupAccount': 'Account & Data',
  'settings.page.navKeys': 'Clients & Keys',
  'settings.page.navModels': 'Models',
  'settings.page.navRouting': 'Routing',
  'settings.page.navSchedule': 'Schedules',
  'settings.page.navUsage': 'Usage & Logs',
  'settings.page.navAccount': 'Account & Sessions',
  'settings.page.navTransfer': 'Backup & Migration',
  'settings.page.navAbout': 'About',
  'settings.page.navAria': 'Settings navigation',
  'settings.page.mobileNavAria': 'Settings sections',
  'settings.page.errorCallsAria': '{count} failed',

  'settings.about.title': 'About',
  'settings.about.subtitle': 'Current service version, commit hash, and build timestamp.',
  'settings.about.buildSection': 'Service Version',
  'settings.about.currentVersion': 'Version',
  'settings.about.commit': 'Commit',
  'settings.about.builtAt': 'Built',
  'settings.about.copyBuildInfo': 'Copy build info',
  'settings.about.buildInfoCopied': 'Build info copied',
} as const satisfies Record<keyof typeof zhCNSettingsPageMessages, string>
