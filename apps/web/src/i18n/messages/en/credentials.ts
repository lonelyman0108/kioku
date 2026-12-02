import type { zhCNCredentialsMessages } from '../zh-CN/credentials'

export const enCredentialsMessages = {
  'credentials.listSep': ', ',

  'credentials.filter.all': 'All credentials',
  'credentials.filter.pillKind': 'Type: {kind}',
  'credentials.filter.pillRealm': 'Realm: {realm}',
  'credentials.filter.removePillAria': 'Remove {label}',
  'credentials.realm.unscoped': 'Unrestricted',
  'credentials.realm.empty': 'Unscoped',

  'credentials.action.new': 'New',
  'credentials.action.newCredential': 'New credential',
  'credentials.action.edit': 'Edit',
  'credentials.action.add': 'Add',
  'credentials.action.back': 'Back',
  'credentials.action.backToList': 'Back to list',
  'credentials.action.exitEdit': 'Exit edit',
  'credentials.action.discard': 'Discard',
  'credentials.action.show': 'Show',
  'credentials.action.hide': 'Hide',
  'credentials.action.copyPlaceholder': 'Copy placeholder',
  'credentials.action.copyPlaceholderTitle': 'Copy placeholder: {placeholder}',
  'credentials.action.copyRef': 'Copy ref',
  'credentials.action.saveCredential': 'Save credential',
  'credentials.action.saveChanges': 'Save changes',

  'credentials.noMasterKeyRead':
    'Master key KIOKU_MASTER_KEY is not configured. Encrypted credentials cannot be created or read.',

  'credentials.shell.railTitle': 'Filter credentials',
  'credentials.shell.splitterLabel': 'Drag to resize list and detail panes',
  'credentials.shell.listLabel': 'Credential list',
  'credentials.shell.mainLabel': 'Credential details',
  'credentials.list.searchPlaceholder': 'Search name, identifier, or notes…',
  'credentials.list.searchAriaLabel': 'Search credentials',
  'credentials.list.barAriaLabel': 'Filter and create credentials',

  'credentials.empty.filteredTitle': 'No matching credentials',
  'credentials.empty.filteredDesc': 'Try adjusting the filters or search query.',
  'credentials.empty.listTitle': 'No credentials yet',
  'credentials.empty.listDesc':
    'Create a credential to insert placeholders in memories without exposing plaintext secrets.',
  'credentials.empty.selectTitle': 'Select or create a credential',
  'credentials.empty.selectDesc':
    'Choose a credential from the list. Passwords and tokens stay encrypted in Kioku while memories store only placeholders.',

  'credentials.deleteModal.title': 'Delete credential {slug}?',
  'credentials.deleteModal.action': 'Delete credential',
  'credentials.deleteModal.consequencePermanent':
    'Encrypted credential {slug} and all of its fields will be permanently deleted and cannot be recovered.',
  'credentials.deleteModal.consequenceRefsOne':
    '1 memory currently references this credential ({ids}). Deleting it will break that reference.',
  'credentials.deleteModal.consequenceRefsMany':
    '{count} memories currently reference this credential ({ids}). Deleting it will break those references.',
  'credentials.deleteModal.consequenceRefsMore':
    '{count} memories currently reference this credential ({ids}, and more). Deleting it will break those references.',
  'credentials.deleteModal.consequenceUnresolved':
    'Memories and CLI commands referencing this placeholder will no longer resolve a value.',
  'credentials.deleteModal.deletedToast': 'Deleted credential {slug}',
  'credentials.deleteModal.deleteFailed': 'Failed to delete credential',

  'credentials.rail.ariaLabel': 'Credential filter directory',
  'credentials.rail.filterByKindAria': 'Filter by credential type',
  'credentials.rail.kindsGroupAria': 'Credential types',
  'credentials.rail.realmsHeading': 'Realms',
  'credentials.rail.filterByRealmAria': 'Filter by allowed realm',
  'credentials.rail.collapseRealms': 'Collapse realms',
  'credentials.rail.moreRealms': 'More realms ({count})',

  'credentials.field.defaultTag': 'Default',
  'credentials.readRail.cliHeading': 'CLI injection',
  'credentials.readRail.placeholderLabel': 'Memory placeholder',
  'credentials.readRail.runCommandLabel': 'One-line run example',
  'credentials.readRail.referencesHeading': 'Referenced in memories',
  'credentials.readRail.referencesFailed': 'Failed to load references. Please try again later.',
  'credentials.readRail.refTitleTooltip': '{title} ({shortId})',
  'credentials.readRail.referencesEmpty': 'No active memories reference this credential.',
  'credentials.readRail.accessHeading': 'Access & info',
  'credentials.readRail.noKeysCanResolve': 'No access keys can resolve this credential',
  'credentials.readRail.oneKeyCanResolve': '1 access key can resolve this credential',
  'credentials.readRail.keysCanResolve': '{count} access keys can resolve this credential',
  'credentials.readRail.noKeysHint':
    'Enable "Resolve managed credentials" on matching access keys in Settings.',
  'credentials.readRail.manageKeys': 'Manage access keys',
  'credentials.readRail.createdAt': 'Created',
  'credentials.readRail.updatedAt': 'Updated',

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

  'credentials.read.updatedRelative': 'Updated {time}',
  'credentials.read.copySlugTitle': 'Copy credential identifier: {slug}',
  'credentials.read.copySlugAria': 'Copy credential identifier {slug}',
  'credentials.read.slugPrefix': 'ID: ',
  'credentials.read.showAll': 'Show all',
  'credentials.read.hideAll': 'Hide all',
  'credentials.read.hiddenAria': 'Hidden',
  'credentials.read.auxRailAria': 'Credential details rail',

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
  'credentials.form.templateLabel': 'Credential template',
  'credentials.form.basicHeading': 'Basic info',
  'credentials.form.nameLabel': 'Name',
  'credentials.form.namePlaceholder': 'e.g. Production primary DB',
  'credentials.form.slugLabel': 'Identifier',
  'credentials.form.slugHelp':
    'Used in {{cred:slug}} placeholders. Lowercase letters, digits, and ._- only; immutable after creation.',
  'credentials.form.slugPlaceholder': 'e.g. prod-pg-main',
  'credentials.form.kindLabel': 'Credential type',
  'credentials.form.descriptionLabel': 'Notes',
  'credentials.form.descriptionOptionalLabel': 'Notes (optional)',
  'credentials.form.descriptionHelp':
    'Brief purpose for search and client context; do not include sensitive values',
  'credentials.form.descriptionPlaceholder': 'e.g. Read-only diagnostics and migration scripts',
  'credentials.form.fieldsHeading': 'Fields',
  'credentials.form.loadExistingValues': 'Load existing values',
  'credentials.form.addCustomField': 'Add custom field',
  'credentials.form.plainLoadFailedNotice':
    'Some non-sensitive fields could not be loaded. Their existing values are preserved and will not be cleared on save.',
  'credentials.form.retryLoadPlain': 'Retry',
  'credentials.form.fieldKeyPlaceholder': 'Field key',
  'credentials.form.customFieldKeyAria': 'Custom field key',
  'credentials.form.fieldLoadingPlaceholder': 'Loading field value…',
  'credentials.form.fieldKeepExistingPlaceholder': 'Leave blank to keep existing value',
  'credentials.form.fieldClearRemovesPlaceholder': 'Leave blank to remove on save',
  'credentials.form.fieldValuePlaceholder': 'Enter field value',
  'credentials.form.fieldFallbackName': 'Field',
  'credentials.form.fieldValueAria': '{field} value',
  'credentials.form.unloadedSecretRevealTitle':
    'Enter a new value or load existing values first to toggle visibility',
  'credentials.form.multilineEmptyHideTitle': 'Enter a value to toggle visibility',
  'credentials.form.multilineMaskedMetaOne': 'Hidden · 1 line',
  'credentials.form.multilineMaskedMeta': 'Hidden · {lines} lines',
  'credentials.form.fieldOptions': 'Options',
  'credentials.form.editSecretHint':
    'Leave unchanged secret fields blank to keep their existing values, or use "Load existing values" above to edit them.',
  'credentials.form.editSecretLoadedHint':
    'Unchanged fields keep their values; clearing a loaded field removes it on save.',

  'credentials.fieldMenu.isDefaultRef': 'Default reference',
  'credentials.fieldMenu.setDefaultRef': 'Set as default reference',
  'credentials.fieldMenu.makePlain': 'Show by default',
  'credentials.fieldMenu.makeSecret': 'Hide by default',
  'credentials.fieldMenu.makeSingleline': 'Use single-line input',
  'credentials.fieldMenu.makeMultiline': 'Use multi-line input',
  'credentials.fieldMenu.removeField': 'Remove field',

  'credentials.diff.unset': 'Not set',
  'credentials.diff.cleared': 'Cleared',
  'credentials.diff.primaryField': 'Default reference field',
  'credentials.diff.fieldCountOne': '1 field',
  'credentials.diff.fieldCountMany': '{count} fields',
  'credentials.diff.touchedCountOne': '1 change',
  'credentials.diff.touchedCountMany': '{count} changes',

  'credentials.capture.defaultTitle': 'Save as managed credential',
  'credentials.capture.defaultAction': 'Save & replace',
  'credentials.capture.noMasterKey':
    'Master key KIOKU_MASTER_KEY is not configured. Encrypted credentials cannot be created or updated.',
  'credentials.capture.saveModeLabel': 'Credential save mode',
  'credentials.capture.modeNew': 'New credential',
  'credentials.capture.modeAppend': 'Append to existing',
  'credentials.capture.namePlaceholder': 'e.g. Production database',
  'credentials.capture.slugPlaceholder': 'e.g. prod-db',
  'credentials.capture.slugCollisionBefore': 'A credential with identifier ',
  'credentials.capture.slugCollisionAfter':
    ' ({label}) already exists. Choose another identifier or append as a new field.',
  'credentials.capture.appendToThis': 'Append to this credential',
  'credentials.capture.fieldNameLabel': 'Field name',
  'credentials.capture.fieldNamePlaceholder': 'e.g. token / password / url / value',
  'credentials.capture.scopedHint':
    'Only access keys permitted for the selected realms with credential resolution enabled can resolve this.',
  'credentials.capture.targetLabel': 'Target credential',
  'credentials.capture.targetOptionLabel': '{label} ({slug})',
  'credentials.capture.appendFieldPlaceholder': 'e.g. password / api_secret',
  'credentials.capture.overwriteBefore': 'Target credential already contains field ',
  'credentials.capture.overwriteAfter': '. Saving will overwrite its current value.',
  'credentials.capture.valueLabel': 'Credential value',
  'credentials.capture.markSecret': 'Mark as secret field',
  'credentials.capture.valuePlaceholder': 'Enter value to store encrypted',
  'credentials.capture.placeholderPreviewBefore': 'Placeholder after saving: ',
  'credentials.capture.placeholderPreviewAfter': '.',

  'credentials.preset.sshPrivateKey': 'SSH private key',
  'credentials.preset.database': 'Database connection',
  'credentials.preset.githubToken': 'GitHub token',
  'credentials.preset.awsAccess': 'AWS access credential',
  'credentials.preset.slackToken': 'Slack token',
  'credentials.preset.openaiService': 'OpenAI service credential',
  'credentials.preset.anthropicService': 'Anthropic service credential',
  'credentials.preset.kiokuService': 'Kioku service credential',
  'credentials.preset.apiAuthToken': 'API auth token',

  'credentials.validation.noMasterKeyCreate':
    'Master key KIOKU_MASTER_KEY is not configured; cannot create encrypted credentials',
  'credentials.validation.noMasterKeySave':
    'Master key KIOKU_MASTER_KEY is not configured; cannot save encrypted credentials',
  'credentials.validation.labelRequired': 'Please enter a credential name',
  'credentials.validation.slugInvalid': 'Invalid identifier format',
  'credentials.validation.slugExists': 'Credential identifier {slug} already exists',
  'credentials.validation.fieldNameInvalid': 'Invalid field name format',
  'credentials.validation.fieldKeyInvalid': 'Invalid field key format',
  'credentials.validation.valueRequired': 'Please enter a credential value',
  'credentials.validation.realmRequired':
    'Select at least one allowed realm, or switch to Unrestricted',
  'credentials.validation.realmInvalid':
    'Only lowercase letters, digits, CJK characters, ., -, and _ are allowed',
  'credentials.validation.targetRequired': 'Please select a target credential',
  'credentials.validation.missingCustomFieldValue': 'Please enter a value for custom field {name}',
  'credentials.validation.duplicateFieldKey': 'Duplicate field key {name}',
  'credentials.validation.atLeastOneField': 'Keep at least one non-empty credential field',
  'credentials.validation.maxFields': 'At most {max} fields allowed',

  'credentials.toast.saved': 'Saved credential {slug}',
  'credentials.toast.updated': 'Updated credential {slug}',
  'credentials.toast.updatedField': 'Updated credential {slug}#{field}',
  'credentials.toast.realmsUpdated': 'Updated allowed realms',

  'credentials.error.loadPlainFailed': 'Failed to load non-sensitive fields',
  'credentials.error.loadSecretFailed': 'Failed to reveal secret field',
  'credentials.error.loadSecretsFailed': 'Failed to load secret fields',
  'credentials.error.copyFieldFailed': 'Failed to copy field value',
  'credentials.error.updateRealmsFailed': 'Failed to update allowed realms',
  'credentials.error.saveFailed': 'Failed to save credential. Please try again.',
} as const satisfies Record<keyof typeof zhCNCredentialsMessages, string>
