import type { zhCNCliMessages } from '../zh-CN/cli'

export const zhTWCliMessages = {
  'cli.statusTitle': 'Kioku 服務狀態',
  'cli.unknownCommand': '未知命令：{command}',
  'cli.invalidLocale': '不支援的語言參數：{value}（可選：zh-CN、zh-TW、en）',
  'cli.missingLocaleValue': '參數 {flag} 缺少語言值（可選：zh-CN、zh-TW、en）',
  'cli.ctlBoxTitle': 'Kioku · 伺服端維運',
  'cli.ctlUsage': '用法：kioku-ctl <子命令> [參數…]',
  'cli.ctlSubcommandHelpHint': '查看子命令用法：kioku-ctl <子命令> --help',
  'cli.ctlStatusDesc': '檢查資料庫、擴充套件、遷移與主金鑰狀態',
  'cli.ctlHelp': `Kioku 伺服端維運工具。

用法：kioku-ctl <子命令> [參數…]

  status          檢查資料庫、擴充套件、遷移與主金鑰狀態

  --lang <語言>   指定輸出語言（zh-CN、zh-TW、en）
  -h, --help      顯示本說明
  -v, --version   顯示版本號

查看子命令用法：kioku-ctl <子命令> --help`,
  'cli.ctlUnknownSubcommand': 'kioku-ctl：無法識別的子命令 {sub}',
  'cli.missingDatabaseUrl':
    '缺少資料庫連線：請設定環境變數 DATABASE_URL，或讓 KIOKU_DATA_DIR 指向服務的資料目錄（讀取其中的 {file}）',
  'cli.databaseEnvHelp': `  DATABASE_URL               Kioku 的資料庫；未設定時讀取 KIOKU_DATA_DIR 下的 kioku.json，與服務相同
  KIOKU_DATA_DIR             服務的資料目錄，與服務相同`,
  'cli.statusBoxTitle': 'Kioku · 狀態檢查',
  'cli.statusConfigError': '設定錯誤：{error}',
  'cli.statusHelp': `檢查伺服端設定、資料庫連線、擴充套件、遷移與主金鑰狀態（唯讀，不修改資料庫）。

用法：kioku-ctl status [--json] [--lang <zh-CN|zh-TW|en>]

  --json           輸出結構化 JSON（不含任何密碼或金鑰明文）
  --lang <語言>    指定輸出語言（zh-CN、zh-TW、en）
  -h, --help       顯示說明

環境變數：
{databaseEnvHelp}
  KIOKU_MASTER_KEY           主金鑰
  KIOKU_MASTER_KEY_PREVIOUS  輪換期間的舊主金鑰
  KIOKU_LOCALE               預設輸出語言（優先於 KIOKU_LANG 與 LANG）

退出碼：0 資料庫與主金鑰均就緒；1 未設定、無法連線、存在阻斷問題、有待執行遷移或主金鑰不相符；2 參數錯誤`,
  'cli.statusWebUiServed': '已託管',
  'cli.statusWebUiMissing': '找不到建置產物',
  'cli.statusWebUiOff': '未設定目錄',
  'cli.statusRowVersion': '版本',
  'cli.statusRowWebUi': '管理介面',
  'cli.statusRowDatabase': '資料庫',
  'cli.statusRowConnection': '連線狀態',
  'cli.statusRowRole': '角色',
  'cli.statusRowExtensions': '擴充套件',
  'cli.statusRowSchema': '資料庫結構',
  'cli.statusRowPendingMigrations': '待執行遷移',
  'cli.statusRowAccounts': '帳號數',
  'cli.statusRowMasterKey': '主金鑰',
  'cli.statusDbNotConfigured': '尚未設定（將啟動初始化頁）',
  'cli.statusUnknown': '未知',
  'cli.statusConnOk': '正常',
  'cli.statusConnBlocked': '存在阻斷問題',
  'cli.statusSuperuserSuffix': '（超級使用者）',
  'cli.statusMigrationsUpToDate': '0（已是最新）',
  'cli.statusMigrationsPending': '{count} 個',
  'cli.statusMasterKeyNotConfigured': '未設定（無法儲存加密憑證或模型 API Key）',
  'cli.statusMasterKeyMatched': '已相符',
  'cli.statusMasterKeyMismatched': '不相符',
  'cli.statusMasterKeyConfigured': '已設定',
  'cli.statusReady': '狀態就緒',
  'cli.statusNotReady': '尚未就緒',
  'cli.extJoiner': '，',
} as const satisfies Record<keyof typeof zhCNCliMessages, string>
