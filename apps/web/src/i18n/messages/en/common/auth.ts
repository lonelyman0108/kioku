import type { zhCNCommonAuthMessages } from '../../zh-CN/common/auth'

export const enCommonAuthMessages = {
  'setup.ssl.disable': 'disable (unencrypted)',
  'setup.ssl.require': 'require (encrypted, no cert verification)',
  'setup.ssl.verifyFull': 'verify-full (encrypted + verified cert)',

  'setup.verdict.passed': 'Passed',
  'setup.verdict.notice': 'Notice',
  'setup.verdict.blocked': 'Blocked',

  'setup.failureName.unreachable': 'Unreachable',
  'setup.failureName.host_not_found': 'Host not found',
  'setup.failureName.timeout': 'Connection timed out',
  'setup.failureName.auth_failed': 'Authentication failed',
  'setup.failureName.not_allowed': 'Connection rejected by server',
  'setup.failureName.database_missing': 'Database does not exist',
  'setup.failureName.permission_denied': 'Permission denied for database',
  'setup.failureName.ssl_unsupported': 'Server does not support SSL',
  'setup.failureName.ssl_failed': 'SSL handshake or certificate verification failed',
  'setup.failureName.busy': 'Server busy or starting up',
  'setup.failureName.unknown': 'Connection failed',

  'setup.failureHint.unreachable': 'Check host, port, and whether PostgreSQL is running.',
  'setup.failureHint.host_not_found': 'Check the hostname.',
  'setup.failureHint.timeout': 'Check network connectivity and firewall rules.',
  'setup.failureHint.auth_failed': 'Check the username and password.',
  'setup.failureHint.not_allowed':
    'Server pg_hba.conf does not allow this host, user, and database combination.',
  'setup.failureHint.database_missing': 'Create the database first, or switch to "Auto provision".',
  'setup.failureHint.permission_denied': 'This role lacks CONNECT privilege on the database.',
  'setup.failureHint.ssl_unsupported':
    'Change SSL mode to disable, or enable SSL on the database server.',
  'setup.failureHint.ssl_failed':
    'Check the server certificate; use require for self-signed certificates.',
  'setup.failureHint.busy': 'Try again shortly.',
  'setup.failureHint.unknown': 'See server logs for details.',

  'setup.source.env': 'DATABASE_URL environment variable',
  'setup.source.file': 'kioku.json in data directory',

  'setup.extensionState.installed': 'Installed',
  'setup.extensionState.available': 'Available (not installed)',
  'setup.extensionState.missing': 'Missing on server',

  'setup.existing.empty': 'Empty database',
  'setup.existing.migrated': 'Empty Kioku database',
  'setup.existing.kioku': 'Existing Kioku data',
  'setup.existing.pre_baseline': 'Legacy schema (incompatible with this version)',
  'setup.existing.newer': 'Migrated by a newer version',
  'setup.existing.kiokuWithAccounts': '{label} ({count} accounts)',
  'setup.existing.kiokuNotice':
    'Will connect to the existing instance. Sign in with an existing account afterward.',

  'setup.problemName.connection': 'Unreachable',
  'setup.problemName.extension_not_installed': 'Extension not installed in database',
  'setup.problemName.extension_missing': 'Extension missing on server',
  'setup.problemName.pre_baseline': 'Legacy schema detected; clear or use a fresh database',
  'setup.problemName.newer': 'Database contains unrecognized newer migrations',
  'setup.problemName.insufficient_privilege': 'Role lacks permissions on existing tables',
  'setup.problemName.inspect_failed': 'Failed to inspect database schema',

  'setup.problemHint.extension_not_installed':
    'Run CREATE EXTENSION {extension} as a superuser in this database, or switch to "Auto provision".',
  'setup.problemHint.extension_missing':
    'Use the Kioku PostgreSQL image, or install pgvector and zhparser on the server.',
  'setup.problemHint.pre_baseline':
    'This version is incompatible with legacy schemas. Clear or use a fresh empty database.',
  'setup.problemHint.newer': 'Start the server version matching this database schema.',
  'setup.problemHint.insufficient_privilege':
    'Tables owned by another role exist in this database. Connect as their owner or use a dedicated database.',
  'setup.problemHint.inspect_failed': 'See server logs for details.',

  'setup.row.connection': 'Connection',
  'setup.row.connectionOk': 'OK',
  'setup.row.role': 'Role',
  'setup.row.extension': 'Extension {name}',
  'setup.row.existing': 'Existing data',
  'setup.row.access': 'Schema access',
  'setup.row.unrelated': 'Other tables',
  'setup.row.unrelatedCount': '{count}',
  'setup.row.unrelatedDetail':
    'Database contains non-Kioku tables. A dedicated database is recommended.',

  'setup.fact.source': 'Source',
  'setup.fact.host': 'Host',
  'setup.fact.port': 'Port',
  'setup.fact.database': 'Database',
  'setup.fact.username': 'Username',
  'setup.fact.password': 'Password',
  'setup.fact.passwordSet': 'Set',
  'setup.fact.passwordUnset': 'Not set',
  'setup.fact.ssl': 'SSL',

  'setup.lockedHint.env': 'Update DATABASE_URL and restart the server.',
  'setup.lockedHint.file': 'Edit kioku.json in the data directory and restart the server.',

  'auth.login.title': 'Sign in',
  'auth.login.username': 'Username',
  'auth.login.password': 'Password',
  'auth.login.usernameRequired': 'Enter username',
  'auth.login.passwordRequired': 'Enter password',
  'auth.login.hidePasswordAria': 'Hide password',
  'auth.login.showPasswordAria': 'Show password',
  'auth.login.submit': 'Sign in',
  'auth.login.failed': 'Sign in failed',

  'auth.setup.title': 'Setup',
  'auth.setup.stepDatabase': '1 Database',
  'auth.setup.stepAdmin': '2 Account',
  'auth.setup.modeFill': 'Existing database',
  'auth.setup.modeProvision': 'Auto provision',
  'auth.setup.modeAria': 'Connection method',
  'auth.setup.loadFailed': 'Failed to load setup status',
  'auth.setup.missingCode': 'Enter the setup code',
  'auth.setup.checkFailed': 'Check failed',
  'auth.setup.connectFailed': 'Connection failed',
  'auth.setup.provisionFailed': 'Provisioning failed',
  'auth.setup.initFailed': 'Setup failed',
  'auth.setup.masterKeyMissingTitle': 'Master key not configured',
  'auth.setup.masterKeyMissingDetail':
    'Managed credentials and model API key encryption are unavailable. Set KIOKU_MASTER_KEY and restart the server.',
  'auth.setup.setupCode': 'Setup code',
  'auth.setup.setupCodeHelp': 'Printed in server startup logs',
  'auth.setup.hideDbPasswordAria': 'Hide database password',
  'auth.setup.showDbPasswordAria': 'Show database password',
  'auth.setup.check': 'Check',
  'auth.setup.connect': 'Save & connect',
  'auth.setup.provisionIntro':
    'Create an application role and database, saving only the application role credentials.',
  'auth.setup.provisionRuleLabel': 'Provisioning details',
  'auth.setup.provisionRuleDetail':
    'Creates an app role with a random password owning the new database and installs vector and zhparser extensions. The superuser password is used once and never saved or logged.',
  'auth.setup.superuser': 'Superuser',
  'auth.setup.superuserPassword': 'Superuser password',
  'auth.setup.hideSuperuserPasswordAria': 'Hide superuser password',
  'auth.setup.showSuperuserPasswordAria': 'Show superuser password',
  'auth.setup.maintenanceDb': 'Maintenance DB',
  'auth.setup.maintenanceDbHelp': 'Initial database for superuser connection',
  'auth.setup.newRole': 'New role',
  'auth.setup.newDatabase': 'New database',
  'auth.setup.identifierHelp': 'Lowercase letters, digits, and underscores',
  'auth.setup.createAndConnect': 'Create & connect',
  'auth.setup.checkResults': 'Check results',
  'auth.setup.adminIntro': 'Create the owner account for this instance.',
  'auth.setup.connectedDb': 'Connected to database {database}.',
  'auth.setup.connectedOverview': 'Connected to {database} ({host}:{port})',
  'auth.setup.connectionDetails': 'Details',
  'auth.setup.connectionFrom': 'Configured via {source}',
  'auth.setup.usernameHelp': 'Lowercase letters, digits, and _.-',
  'auth.setup.displayName': 'Display name',
  'auth.setup.passwordHelp': 'At least 10 characters',
  'auth.setup.hideAdminPasswordAria': 'Hide admin password',
  'auth.setup.showAdminPasswordAria': 'Show admin password',
  'auth.setup.createAndLogin': 'Create & sign in',

  'auth.authorize.title': 'Browser Authorization',
  'auth.authorize.codeIntro':
    'Enter the 8-letter verification code shown in the CLI to issue access keys.',
  'auth.authorize.codeLabel': 'Verification code',
  'auth.authorize.codePlaceholder': 'e.g. BCDF-GHJK',
  'auth.authorize.codeFormatError': 'Invalid verification code format',
  'auth.authorize.codeInvalidOrExpired':
    'Verification code is invalid or expired. Check the CLI output and try again.',
  'auth.authorize.codeLookupFailed': 'Failed to look up verification code',
  'auth.authorize.backToKeys': 'Back to Clients & Keys',
  'auth.authorize.goToMemories': 'Go to Memories',
  'auth.authorize.backToMemories': 'Back to Memories',
  'auth.authorize.expiredNotice':
    'This verification code has expired. Start browser authorization again from the CLI.',
  'auth.authorize.reenter': 'Re-enter code',
  'auth.authorize.factMachine': 'Client',
  'auth.authorize.factAddr': 'IP address',
  'auth.authorize.factExpires': 'Expires',
  'auth.authorize.targetsHeading': 'Target clients',
  'auth.authorize.keyNamePlaceholder': 'Access key name',
  'auth.authorize.keyNameAria': 'Access key name for {client}',
  'auth.authorize.keyNameMissing': 'Enter an access key name',
  'auth.authorize.keyNameWithClient': '{base} ({client})',
  'auth.authorize.selectClientError': 'Select at least one client',
  'auth.authorize.envAndPermHeading': 'Environments & permissions',
  'auth.authorize.envAndPermHint':
    'Environments match OS or custom host tags during startup loading and recall. Allowed realms enforce a hard boundary returning only matching and shared memories.',
  'auth.authorize.envsLabel': 'Environments (optional)',
  'auth.authorize.customEnvPlaceholder': 'e.g. home-24',
  'auth.authorize.customEnvAria': 'Custom environment',
  'auth.authorize.envsHelp':
    'Use OS tags (mac, linux, win) or custom host tags (e.g. home-24). Multiple tags match any; tag only the host slug to isolate host-specific memories.',
  'auth.authorize.allowedRealmsLabel': 'Allowed realms boundary',
  'auth.authorize.realmModeAll': 'All realms',
  'auth.authorize.realmModeScoped': 'Scoped realms',
  'auth.authorize.realmModeGeneric': 'Shared only',
  'auth.authorize.customRealmPlaceholder': 'Add realm',
  'auth.authorize.customRealmAria': 'Custom allowed realm',
  'auth.authorize.scopedEmptyHelp':
    'With no realms selected, access is equivalent to "Shared only" (unscoped memories only).',
  'auth.authorize.genericHelp':
    'Can access unscoped shared memories only. Credential resolution requires specific realms or "All realms".',
  'auth.authorize.focusRealmsLabel': 'Startup focus realms (optional)',
  'auth.authorize.customFocusPlaceholder': 'Add focus realm',
  'auth.authorize.customFocusAria': 'Custom startup focus realm',
  'auth.authorize.focusOutOfScope':
    'Focus realms {realms} are outside the allowed scope above; startup focus applies only within allowed realms.',
  'auth.authorize.focusHelp':
    'Used as the default focus for startup loading and recall without widening allowed realms.',
  'auth.authorize.canWrite': 'Allow writing memories',
  'auth.authorize.canWriteHelp':
    'When off, the key is read-only and will not create memories or record session summaries.',
  'auth.authorize.canResolveCredentials': 'Allow resolving managed credentials',
  'auth.authorize.credHelpBefore': 'Allows ',
  'auth.authorize.credHelpAfter': ' to resolve managed credentials within allowed realms.',
  'auth.authorize.matchingCredsBefore': 'Matches ',
  'auth.authorize.matchingCredsAfter': ' managed credentials under the current realm scope.',
  'auth.authorize.matchingCredsError': 'Unable to count matching credentials for this realm scope.',
  'auth.authorize.matchingCredsLoading': 'Counting matching credentials for this realm scope…',
  'auth.authorize.invalidCustomSlug': 'Fix invalid custom environment or realm tags first',
  'auth.authorize.deny': 'Deny',
  'auth.authorize.approve': 'Approve & issue',
  'auth.authorize.grantInvalidApprove':
    'This authorization request has expired or was already processed. Restart from the CLI.',
  'auth.authorize.approveFailed': 'Approval failed. Please try again.',
  'auth.authorize.grantInvalidDeny':
    'This authorization request has expired or was already processed.',
  'auth.authorize.denyFailed': 'Denial failed. Please try again.',
  'auth.authorize.approvedNotice':
    'Approved. The CLI client will retrieve the access keys within seconds.',
  'auth.authorize.viewKeys': 'View access keys',
  'auth.authorize.deniedNotice': 'Browser authorization request denied.',
  'auth.authorize.nextRequest': 'Handle another',

  'auth.dbUnavailable.title': 'Database Unavailable',
  'auth.dbUnavailable.reasonLabel': 'Reason',
  'auth.dbUnavailable.description':
    'The server cannot reach the database and is retrying automatically. The previous page will resume once the connection recovers.',
  'auth.dbUnavailable.troubleshoot':
    'If this persists, check whether the database is running. {hint}',
  'auth.dbUnavailable.recheck': 'Check again',
  'auth.dbUnavailable.checkFailed':
    'Connection check failed; the server is not responding. Retrying automatically.',
  'auth.dbUnavailable.lastChecked': 'Last checked: {time}',

  'auth.unavailable.assetsTitle': 'Page assets updated',
  'auth.unavailable.assetsDesc':
    'The server may have upgraded and cached page assets are outdated. Reload the page to return.',
  'auth.unavailable.assetsHint':
    'If reloading still fails, inspect the server process and reverse proxy.',
  'auth.unavailable.reloadPage': 'Reload page',
  'auth.unavailable.title': 'Unable to reach server',
  'auth.unavailable.desc':
    'The server may be restarting or upgrading. Retry shortly to return to the previous page.',
  'auth.unavailable.hint':
    'If this persists, check the server process, database, and reverse proxy status.',
  'auth.unavailable.stillUnreachable': 'Still unreachable ({time})',
} as const satisfies Record<keyof typeof zhCNCommonAuthMessages, string>
