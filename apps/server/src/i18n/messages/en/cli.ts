import type { zhCNCliMessages } from '../zh-CN/cli'

export const enCliMessages = {
  'cli.statusTitle': 'Kioku service status',
  'cli.unknownCommand': 'Unknown command: {command}',
  'cli.invalidLocale': 'Unsupported language option: {value} (choices: zh-CN, zh-TW, en)',
  'cli.missingLocaleValue': 'Option {flag} requires a language value (choices: zh-CN, zh-TW, en)',
  'cli.ctlBoxTitle': 'Kioku · Server CLI',
  'cli.ctlUsage': 'Usage: kioku-ctl <command> [options...]',
  'cli.ctlSubcommandHelpHint': 'Command help: kioku-ctl <command> --help',
  'cli.ctlStatusDesc': 'Check database, extensions, migrations, and master key status',
  'cli.ctlHelp': `Kioku server operations CLI.

Usage: kioku-ctl <command> [options...]

  status          Check database, extensions, migrations, and master key status

  --lang <lang>   Set output language (zh-CN, zh-TW, en)
  -h, --help      Show this help
  -v, --version   Show version

Command help: kioku-ctl <command> --help`,
  'cli.ctlUnknownSubcommand': 'kioku-ctl: unknown command "{sub}"',
  'cli.missingDatabaseUrl':
    'Missing database connection: set DATABASE_URL or point KIOKU_DATA_DIR to the service data directory (reads {file})',
  'cli.databaseEnvHelp': `  DATABASE_URL               Kioku database URL; falls back to kioku.json in KIOKU_DATA_DIR
  KIOKU_DATA_DIR             Service data directory (same as server)`,
  'cli.statusBoxTitle': 'Kioku · Status Check',
  'cli.statusConfigError': 'Config error: {error}',
  'cli.statusHelp': `Inspect server configuration, database connection, extensions, migrations, and master key status (read-only).

Usage: kioku-ctl status [--json] [--lang <zh-CN|zh-TW|en>]

  --json           Output structured JSON (no passwords or secret keys)
  --lang <lang>    Set output language (zh-CN, zh-TW, en)
  -h, --help       Show help

Environment variables:
{databaseEnvHelp}
  KIOKU_MASTER_KEY           Master key
  KIOKU_MASTER_KEY_PREVIOUS  Previous master key during rotation
  KIOKU_LOCALE               Default output language (overrides KIOKU_LANG and LANG)

Exit codes: 0 ready; 1 not configured, unreachable, blocking issues, pending migrations, or master key mismatch; 2 usage error`,
  'cli.statusWebUiServed': 'Served',
  'cli.statusWebUiMissing': 'Build output not found',
  'cli.statusWebUiOff': 'Disabled',
  'cli.statusRowVersion': 'Version',
  'cli.statusRowWebUi': 'Web UI',
  'cli.statusRowDatabase': 'Database',
  'cli.statusRowConnection': 'Connection',
  'cli.statusRowRole': 'Role',
  'cli.statusRowExtensions': 'Extensions',
  'cli.statusRowSchema': 'Schema',
  'cli.statusRowPendingMigrations': 'Pending migrations',
  'cli.statusRowAccounts': 'Accounts',
  'cli.statusRowMasterKey': 'Master key',
  'cli.statusDbNotConfigured': 'Not configured (setup page will be served)',
  'cli.statusUnknown': 'Unknown',
  'cli.statusConnOk': 'OK',
  'cli.statusConnBlocked': 'Blocking issues detected',
  'cli.statusSuperuserSuffix': ' (superuser)',
  'cli.statusMigrationsUpToDate': '0 (up to date)',
  'cli.statusMigrationsPending': '{count} pending',
  'cli.statusMasterKeyNotConfigured':
    'Not configured (cannot save encrypted credentials or model API keys)',
  'cli.statusMasterKeyMatched': 'Matched',
  'cli.statusMasterKeyMismatched': 'Mismatched',
  'cli.statusMasterKeyConfigured': 'Configured',
  'cli.statusReady': 'Ready',
  'cli.statusNotReady': 'Not ready',
  'cli.extJoiner': ', ',
} as const satisfies Record<keyof typeof zhCNCliMessages, string>
