import type { zhCNSettingsAccountMessages } from '../../zh-CN/settings/account'

export const zhTWSettingsAccountMessages = {
  'settings.account.title': '帳號與登入裝置',
  'settings.account.usernameStatus': '使用者名稱：',
  'settings.account.sessionCount': '{count} 台已登入裝置',
  'settings.account.kickOthers': '下線其他裝置',

  'settings.account.profileSection': '帳號資料',
  'settings.account.username': '使用者名稱',
  'settings.account.displayName': '顯示名稱',
  'settings.account.displayNameUpdated': '顯示名稱已更新',
  'settings.account.saveFailed': '儲存失敗',

  'settings.account.languageSection': '語言與地區',
  'settings.account.displayLanguage': '介面語言',
  'settings.account.displayLanguageHint': '僅影響目前瀏覽器介面，切換後立即生效。',
  'settings.account.instanceLanguage': '服務預設語言',
  'settings.account.instanceLanguageHint': '用於背景整理、工作階段摘要與未指定語言的用戶端上下文。',
  'settings.account.instanceLanguageSaved': '服務預設語言已更新',
  'settings.account.instanceLanguagePendingHint': '現有 {count} 條待確認建議可在整理頁重新整理',

  'settings.account.passwordSection': '修改密碼',
  'settings.account.currentPassword': '目前密碼',
  'settings.account.currentPasswordPlaceholder': '輸入目前密碼',
  'settings.account.hideCurrentPassword': '隱藏目前密碼',
  'settings.account.showCurrentPassword': '顯示目前密碼',
  'settings.account.newPassword': '新密碼',
  'settings.account.newPasswordHelp': '至少 10 個字元',
  'settings.account.newPasswordRemaining': '至少 10 個字元，還差 {count} 個字元',
  'settings.account.newPasswordPlaceholder': '輸入新密碼',
  'settings.account.hideNewPassword': '隱藏新密碼',
  'settings.account.showNewPassword': '顯示新密碼',
  'settings.account.confirmPassword': '確認新密碼',
  'settings.account.confirmPasswordPlaceholder': '再次輸入新密碼',
  'settings.account.hideConfirmPassword': '隱藏確認新密碼',
  'settings.account.showConfirmPassword': '顯示確認新密碼',
  'settings.account.passwordMismatch': '兩次輸入的新密碼不一致',
  'settings.account.passwordCheckFormat': '請檢查密碼格式',
  'settings.account.passwordUpdated': '密碼已更新，其餘登入裝置已自動下線',
  'settings.account.passwordUpdateFailed': '修改密碼失敗',
  'settings.account.updatePassword': '更新密碼',
  'settings.account.reset': '重設',

  'settings.account.devicesSection': '登入裝置',
  'settings.account.currentDevice': '目前裝置',
  'settings.account.unknownAddress': '未知位址',
  'settings.account.signedInAt': '登入於',
  'settings.account.lastActive': '最近活動',
  'settings.account.logoutCurrent': '登出目前裝置',
  'settings.account.revokeDevice': '下線',
  'settings.account.revokedDeviceToast': '已下線裝置「{device}」',
  'settings.account.actionFailed': '操作失敗',
  'settings.account.kickedOthersToast': '已下線其餘 {count} 台裝置',
  'settings.account.kickedOthersPartialError':
    '已下線 {succeeded} 台，仍有 {failed} 台未能下線，請重試',

  'settings.account.revokeOneTitle': '下線裝置「{device}」？',
  'settings.account.revokeOneConsequence1':
    '來自 {address} 的登入工作階段將立即失效，須重新輸入密碼登入。',
  'settings.account.revokeConsequenceKeysSafe': '已簽發的存取金鑰不受影響。',
  'settings.account.revokeOneAction': '下線此裝置',

  'settings.account.kickOthersTitle': '下線其餘 {count} 台登入裝置？',
  'settings.account.kickOthersConsequence1':
    '除目前裝置外的 {count} 個登入工作階段將立即失效，須重新輸入密碼登入。',
  'settings.account.kickOthersAction': '下線其餘裝置',
} as const satisfies Record<keyof typeof zhCNSettingsAccountMessages, string>
