import type { zhCNCredentialsMessages } from '../zh-CN/credentials'

export const enCredentialsMessages = {
  'credentials.listSep': ', ',

  'credentials.filter.all': 'All credentials',
  'credentials.filter.pillTag': 'Tag: {tag}',
  'credentials.filter.pillRealm': 'Realm: {realm}',
  'credentials.filter.removePillAria': 'Remove {label}',
  'credentials.realm.unscoped': 'Unrestricted',
  'credentials.realm.empty': 'Unscoped',

  'credentials.action.new': 'New',
  'credentials.action.newCredential': 'New credential',
  'credentials.action.edit': 'Edit',
  'credentials.action.history': 'Access log',
  'credentials.action.add': 'Add',
  'credentials.action.back': 'Back',
  'credentials.action.backToList': 'Back to list',
  'credentials.action.exitEdit': 'Exit edit',
  'credentials.action.discard': 'Discard',
  'credentials.action.show': 'Show',
  'credentials.action.hide': 'Hide',
  'credentials.action.setDefault': 'Set default',
  'credentials.action.removeField': 'Remove',
  'credentials.action.saveCredential': 'Save credential',
  'credentials.action.saveChanges': 'Save changes',

  'credentials.noMasterKeyRead':
    'Master key KIOKU_MASTER_KEY is not configured. Encrypted credentials cannot be created or read.',

  'credentials.shell.railTitle': 'Filter credentials',
  'credentials.shell.listLabel': 'Credential list',
  'credentials.shell.mainLabel': 'Credential details',
  'credentials.list.searchPlaceholder': 'Search name, URL, username, or notes…',
  'credentials.list.searchAriaLabel': 'Search credentials',
  'credentials.list.barAriaLabel': 'Filter and create credentials',

  'credentials.empty.filteredTitle': 'No matching credentials',
  'credentials.empty.filteredDesc': 'Try adjusting the filters or search query.',
  'credentials.empty.listTitle': 'No credentials yet',
  'credentials.empty.listDesc':
    'Create a credential to inject secrets via CLI without exposing plaintext in conversation context.',
  'credentials.empty.selectTitle': 'Select or create a credential',
  'credentials.empty.selectDesc':
    'Choose a credential from the list. Passwords and tokens stay encrypted in Kioku for on-demand injection or viewing.',
  'credentials.notFound.title': 'Credential not found',
  'credentials.notFound.desc':
    'No credential with identifier "{slug}" was found. It may have been deleted or the identifier may be incorrect.',

  'credentials.deleteModal.title': 'Delete credential {slug}?',
  'credentials.deleteModal.action': 'Delete credential',
  'credentials.deleteModal.consequencePermanent':
    'Encrypted credential {slug} and all of its fields will be permanently deleted and cannot be recovered.',
  'credentials.deleteModal.consequenceUnresolved':
    'CLI commands and tools resolving this identifier will no longer obtain a value.',
  'credentials.deleteModal.deletedToast': 'Deleted credential {slug}',
  'credentials.deleteModal.deleteFailed': 'Failed to delete credential',

  'credentials.rail.ariaLabel': 'Credential filter directory',
  'credentials.rail.overviewAria': 'Credentials overview',
  'credentials.rail.tagsHeading': 'Tags',
  'credentials.rail.filterByTagAria': 'Filter by credential tag',
  'credentials.rail.collapseTags': 'Collapse tags',
  'credentials.rail.moreTags': 'More tags ({count})',
  'credentials.rail.realmsHeading': 'Realms',
  'credentials.rail.filterByRealmAria': 'Filter by allowed realm',
  'credentials.rail.collapseRealms': 'Collapse realms',
  'credentials.rail.moreRealms': 'More realms ({count})',

  'credentials.field.defaultTag': 'Default',
  'credentials.field.secretTag': 'Secret',
  'credentials.field.plainTag': 'Plain',

  'credentials.accessKeys.heading': 'Authorized access keys',
  'credentials.accessKeys.manageKeys': 'Manage access keys',
  'credentials.accessKeys.empty':
    'No access keys can resolve this credential. Enable "Resolve managed credentials" on matching keys in Settings.',
  'credentials.accessKeys.capResolveOnly': 'Resolve only',
  'credentials.accessKeys.capReveal': 'Resolve & reveal',

  'credentials.scope.heading': 'Allowed realms',
  'credentials.scope.policyLabel': 'Allowed realms policy',
  'credentials.scope.scoped': 'Scoped',
  'credentials.scope.statusScoped': 'Scoped',
  'credentials.scope.inlineScoped': 'Scoped: {realms}',
  'credentials.scope.adjustTitle': 'Adjust allowed realms',
  'credentials.scope.scopedDesc':
    'Only access keys overlapping the selected realms with credential resolution enabled can resolve this.',
  'credentials.scope.unscopedDesc':
    'Only unrestricted access keys with credential resolution enabled can resolve this.',
  'credentials.scope.selectRealmsLabel': 'Select allowed realms',
  'credentials.scope.addRealmPlaceholder': 'Add realm',
  'credentials.scope.customRealmAria': 'Custom allowed realm',
  'credentials.scope.selectAtLeastOne': 'Select at least one realm, or switch to "Unrestricted".',
  'credentials.scope.matchedKeysOne':
    'With this setting, 1 access key can resolve this credential.',
  'credentials.scope.matchedKeysMany':
    'With this setting, {count} access keys can resolve this credential.',
  'credentials.scope.saveRealms': 'Save realms',
  'credentials.scope.selectedRealmsPlaceholder': 'the selected realms',
  'credentials.scope.formScopedHintOne':
    'After saving, 1 access key permitted for {realms} can resolve this credential.',
  'credentials.scope.formScopedHintMany':
    'After saving, {count} access keys permitted for {realms} can resolve this credential.',
  'credentials.scope.formUnscopedHint':
    'After saving, only unrestricted access keys with credential resolution enabled can resolve this credential (currently {count}).',

  'credentials.read.plainHeading': 'Access details',
  'credentials.read.urlLabel': 'URL',
  'credentials.read.usernameLabel': 'Username',
  'credentials.read.openUrlAria': 'Open {url} in new tab',
  'credentials.read.lastUsedLabel': 'Last resolved',
  'credentials.read.neverUsed': 'Never',
  'credentials.read.updatedLabel': 'Updated',
  'credentials.read.createdLabel': 'Created',
  'credentials.read.copySlugTitle': 'Copy credential identifier: {slug}',
  'credentials.read.copySlugAria': 'Copy credential identifier {slug}',
  'credentials.read.slugPrefix': 'ID: ',
  'credentials.read.showAll': 'Show all',
  'credentials.read.hideAll': 'Hide all',
  'credentials.read.hiddenAria': 'Hidden',
  'credentials.read.plainUnrevealedHint': 'Collapsed; click Show to load',
  'credentials.read.cliRefLabel': 'CLI injection',
  'credentials.read.cliRefCommand': 'kioku run -e VAR={slug} -- <command>',
  'credentials.read.cliRefFieldHint': 'Target a field with {slug}#{field}',

  'credentials.form.editTitle': 'Edit credential · {slug}',
  'credentials.form.mobileEditTitle': 'Edit · {slug}',
  'credentials.form.slugImmutableBefore': 'Identifier ',
  'credentials.form.slugImmutableAfter': ' cannot be changed after creation',
  'credentials.form.noMasterKey':
    'Master key KIOKU_MASTER_KEY is not configured. Encrypted credentials cannot be created or saved.',
  'credentials.form.externalUpdateNotice':
    'This credential was updated in the background. Unsaved local changes have been kept.',
  'credentials.form.reloadLatest': 'Load latest',
  'credentials.form.dismissNotice': 'Dismiss',
  'credentials.form.basicHeading': 'Basic info',
  'credentials.form.nameLabel': 'Name',
  'credentials.form.namePlaceholder': 'e.g. Production primary DB',
  'credentials.form.slugLabel': 'Identifier',
  'credentials.form.slugHelp':
    'Used for CLI injection and API lookup. Lowercase letters, digits, and ._- only; immutable after creation.',
  'credentials.form.slugPlaceholder': 'e.g. prod-pg-main',
  'credentials.form.descriptionLabel': 'Notes',
  'credentials.form.descriptionHelp':
    'Brief purpose for search and client context; do not include sensitive values',
  'credentials.form.descriptionPlaceholder': 'e.g. Read-only diagnostics and migration scripts',
  'credentials.form.tagsLabel': 'Tags',
  'credentials.form.tagsHelp': 'Labels for grouping and filtering, e.g. db, ssh, cloud',
  'credentials.form.addTagPlaceholder': 'Add tag',
  'credentials.form.customTagAria': 'Custom credential tag',
  'credentials.form.urlLabel': 'URL',
  'credentials.form.urlPlaceholder': 'e.g. https://console.example.com',
  'credentials.form.usernameLabel': 'Username',
  'credentials.form.usernamePlaceholder': 'e.g. admin or ops@example.com',
  'credentials.form.primaryValueLabel': 'Password / Secret',
  'credentials.form.primaryValuePlaceholder': 'Enter password, token, or paste a multiline key',
  'credentials.form.primaryValueHelp':
    'Supports multiline keys or configs; stored encrypted verbatim',
  'credentials.form.primaryKeyHint': 'Field: {name}',
  'credentials.form.extraFieldsHeading': 'Additional fields',
  'credentials.form.extraFieldsEmptyHint':
    'Add extra fields such as ports, hosts, secondary tokens, or certificates, and mark each as secret or plain.',
  'credentials.form.extraFieldsSecretHint':
    'Mark each field as Secret (masked by default) or Plain (ordinary config shown directly).',
  'credentials.form.fieldsHeading': 'Fields',
  'credentials.form.addField': 'Add field',
  'credentials.form.fieldKeyPlaceholder': 'Field key',
  'credentials.form.fieldKeyAria': 'Field key',
  'credentials.form.fieldKeepExistingPlaceholder': 'Leave blank to keep existing value',
  'credentials.form.fieldClearRemovesPlaceholder': 'Leave blank to remove on save',
  'credentials.form.fieldValuePlaceholder': 'Enter field value',
  'credentials.form.fieldFallbackName': 'Field',
  'credentials.form.fieldValueAria': '{field} value',
  'credentials.form.toggleSecretToPlainTitle': 'Secret field; click to switch to plain',
  'credentials.form.togglePlainToSecretTitle': 'Plain field; click to switch to secret',
  'credentials.form.loadFieldRevealTitle': 'Load and show existing value',
  'credentials.form.unloadedSecretRevealTitle': 'Enter a new value to toggle visibility',
  'credentials.form.multilineEmptyHideTitle': 'Enter a value to toggle visibility',
  'credentials.form.multilineMaskedMetaOne': 'Hidden · 1 line',
  'credentials.form.multilineMaskedMeta': 'Hidden · {lines} lines',
  'credentials.form.editSecretHint':
    'Leave unchanged fields blank to keep their values; click Show on any field to load and edit it.',
  'credentials.form.editSecretLoadedHint':
    'Unchanged fields keep their values; clearing a loaded field removes it on save.',

  'credentials.diff.unset': 'Not set',
  'credentials.diff.cleared': 'Cleared',
  'credentials.diff.primaryField': 'Default reference field',
  'credentials.diff.fieldCountOne': '1 field',
  'credentials.diff.fieldCountMany': '{count} fields',
  'credentials.diff.touchedCountOne': '1 change',
  'credentials.diff.touchedCountMany': '{count} changes',

  'credentials.validation.noMasterKeySave':
    'Master key KIOKU_MASTER_KEY is not configured; cannot save encrypted credentials',
  'credentials.validation.labelRequired': 'Please enter a credential name',
  'credentials.validation.slugInvalid': 'Invalid identifier format',
  'credentials.validation.fieldKeyInvalid': 'Invalid field key format',
  'credentials.validation.realmRequired':
    'Select at least one allowed realm, or switch to Unrestricted',
  'credentials.validation.realmInvalid':
    'Only lowercase letters, digits, CJK characters, ., -, and _ are allowed',
  'credentials.validation.realmsMax': 'At most {max} allowed realms permitted',
  'credentials.validation.tagsMax': 'At most {max} tags allowed',
  'credentials.validation.missingFieldValue': 'Please enter a value for field {name}',
  'credentials.validation.duplicateFieldKey': 'Duplicate field key {name}',
  'credentials.validation.atLeastOneField': 'Keep at least one non-empty credential field',
  'credentials.validation.maxFields': 'At most {max} fields allowed',

  'credentials.toast.saved': 'Saved credential {slug}',
  'credentials.toast.updated': 'Updated credential {slug}',
  'credentials.toast.realmsUpdated': 'Updated allowed realms',

  'credentials.error.loadSecretFailed': 'Failed to reveal field value',
  'credentials.error.copyFieldFailed': 'Failed to copy field value',
  'credentials.error.updateRealmsFailed': 'Failed to update allowed realms',
  'credentials.error.saveFailed': 'Failed to save credential. Please try again.',
} as const satisfies Record<keyof typeof zhCNCredentialsMessages, string>
