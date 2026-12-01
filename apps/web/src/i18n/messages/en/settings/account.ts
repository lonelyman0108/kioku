import type { zhCNSettingsAccountMessages } from '../../zh-CN/settings/account'

export const enSettingsAccountMessages = {
  'settings.account.title': 'Account & Sessions',
  'settings.account.usernameStatus': 'Username: ',
  'settings.account.sessionCount': 'Signed-in sessions: {count}',
  'settings.account.kickOthers': 'Sign out other devices',

  'settings.account.profileSection': 'Account Profile',
  'settings.account.username': 'Username',
  'settings.account.displayName': 'Display name',
  'settings.account.displayNameUpdated': 'Display name updated',
  'settings.account.saveFailed': 'Failed to save',

  'settings.account.languageSection': 'Language',
  'settings.account.displayLanguage': 'Display language',
  'settings.account.displayLanguageHint':
    'Applies only to this browser and takes effect immediately.',
  'settings.account.instanceLanguage': 'Instance default',
  'settings.account.instanceLanguageHint':
    'Default language for background organization, summaries, and agent context when clients do not specify one.',
  'settings.account.instanceLanguageSaved': 'Instance default language updated',
  'settings.account.instanceLanguagePendingHint':
    '{count} pending suggestions can be reorganized on the Organize page',

  'settings.account.passwordSection': 'Change Password',
  'settings.account.currentPassword': 'Current password',
  'settings.account.currentPasswordPlaceholder': 'Enter current password',
  'settings.account.hideCurrentPassword': 'Hide current password',
  'settings.account.showCurrentPassword': 'Show current password',
  'settings.account.newPassword': 'New password',
  'settings.account.newPasswordHelp': 'At least 10 characters',
  'settings.account.newPasswordPlaceholder': 'Enter new password',
  'settings.account.hideNewPassword': 'Hide new password',
  'settings.account.showNewPassword': 'Show new password',
  'settings.account.confirmPassword': 'Confirm new password',
  'settings.account.confirmPasswordPlaceholder': 'Re-enter new password',
  'settings.account.hideConfirmPassword': 'Hide confirmation password',
  'settings.account.showConfirmPassword': 'Show confirmation password',
  'settings.account.passwordMismatch': 'New passwords do not match',
  'settings.account.passwordCheckFormat': 'Check password format',
  'settings.account.passwordUpdated': 'Password updated; all other sessions signed out',
  'settings.account.passwordUpdateFailed': 'Failed to update password',
  'settings.account.updatePassword': 'Update password',
  'settings.account.reset': 'Reset',
  'settings.account.hide': 'Hide',
  'settings.account.show': 'Show',

  'settings.account.devicesSection': 'Signed-in Devices',
  'settings.account.currentDevice': 'This device',
  'settings.account.unknownAddress': 'Unknown address',
  'settings.account.signedInAt': 'Signed in',
  'settings.account.lastActive': 'Last active',
  'settings.account.logoutCurrent': 'Sign out this device',
  'settings.account.revokeDevice': 'Sign out',
  'settings.account.revokedDeviceToast': 'Signed out "{device}"',
  'settings.account.actionFailed': 'Action failed',
  'settings.account.kickedOthersToast': 'Signed out {count} other devices',
  'settings.account.kickedOthersPartialError':
    'Signed out {succeeded}; {failed} could not be signed out. Try again.',

  'settings.account.versionSection': 'Service Version',
  'settings.account.copyBuildInfo': 'Copy build info',
  'settings.account.buildInfoCopied': 'Build info copied',
  'settings.account.currentVersion': 'Version',
  'settings.account.commit': 'Commit',
  'settings.account.builtAt': 'Built',

  'settings.account.revokeOneTitle': 'Sign out "{device}"?',
  'settings.account.revokeOneConsequence1':
    'The session from {address} will end immediately and require a password to sign in again.',
  'settings.account.revokeConsequenceKeysSafe': 'Issued access keys are not affected.',
  'settings.account.revokeOneAction': 'Sign out device',

  'settings.account.kickOthersTitle': 'Sign out {count} other sessions?',
  'settings.account.kickOthersConsequence1':
    '{count} sessions other than this device will end immediately and require a password to sign in again.',
  'settings.account.kickOthersAction': 'Sign out other devices',
} as const satisfies Record<keyof typeof zhCNSettingsAccountMessages, string>
