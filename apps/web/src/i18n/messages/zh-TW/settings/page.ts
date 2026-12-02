import type { zhCNSettingsPageMessages } from '../../zh-CN/settings/page'

export const zhTWSettingsPageMessages = {
  'settings.page.unconfigured': '未設定',
  'settings.page.indexProgress': '索引 {pct}%',
  'settings.page.groupConnect': '連線接入',
  'settings.page.groupModels': '模型與整理',
  'settings.page.groupAccount': '帳號與資料',
  'settings.page.navKeys': '終端機與金鑰',
  'settings.page.navModels': '模型庫',
  'settings.page.navRouting': '功能選用',
  'settings.page.navSchedule': '定時計畫',
  'settings.page.navUsage': '呼叫與用量',
  'settings.page.navAccount': '帳號與登入裝置',
  'settings.page.navTransfer': '備份與遷移',
  'settings.page.navAbout': '關於',
  'settings.page.navAria': '設定目錄',
  'settings.page.mobileNavAria': '設定子頁切換',
  'settings.page.errorCallsAria': '{count} 次失敗',

  'settings.about.title': '關於',
  'settings.about.subtitle': '檢視目前服務的版本號、提交指紋與建置時間。',
  'settings.about.buildSection': '服務版本',
  'settings.about.currentVersion': '目前版本',
  'settings.about.commit': '提交',
  'settings.about.builtAt': '建置時間',
  'settings.about.copyBuildInfo': '複製建置資訊',
  'settings.about.buildInfoCopied': '已複製建置資訊',
} as const satisfies Record<keyof typeof zhCNSettingsPageMessages, string>
