export const zhCNCliMessages = {
  'cli.statusTitle': 'Kioku 服务状态',
  'cli.unknownCommand': '未知命令：{command}',
  'cli.invalidLocale': '不支持的语言参数：{value}（可选：zh-CN、zh-TW、en）',
  'cli.missingLocaleValue': '参数 {flag} 缺少语言值（可选：zh-CN、zh-TW、en）',
  'cli.ctlBoxTitle': 'Kioku · 服务端运维',
  'cli.ctlUsage': '用法：kioku-ctl <子命令> [参数…]',
  'cli.ctlSubcommandHelpHint': '查看子命令用法：kioku-ctl <子命令> --help',
  'cli.ctlStatusDesc': '检查数据库、扩展、迁移与主密钥状态',
  'cli.ctlHelp': `Kioku 服务端运维工具。

用法：kioku-ctl <子命令> [参数…]

  status          检查数据库、扩展、迁移与主密钥状态

  --lang <语言>   指定输出语言（zh-CN、zh-TW、en）
  -h, --help      显示本说明
  -v, --version   显示版本号

查看子命令用法：kioku-ctl <子命令> --help`,
  'cli.ctlUnknownSubcommand': 'kioku-ctl：不认识的子命令 {sub}',
  'cli.missingDatabaseUrl':
    '缺少数据库连接：设置环境变量 DATABASE_URL，或者让 KIOKU_DATA_DIR 指向服务的数据目录（读其中的 {file}）',
  'cli.databaseEnvHelp': `  DATABASE_URL               Kioku 的数据库；不设时读 KIOKU_DATA_DIR 下的 kioku.json，与服务相同
  KIOKU_DATA_DIR             服务的数据目录，与服务相同`,
  'cli.statusBoxTitle': 'Kioku · 状态检查',
  'cli.statusConfigError': '配置错误：{error}',
  'cli.statusHelp': `检查服务端配置、数据库连接、扩展、迁移与主密钥状态（只读，不修改数据库）。

用法：kioku-ctl status [--json] [--lang <zh-CN|zh-TW|en>]

  --json           输出结构化 JSON（不含任何密码或密钥明文）
  --lang <语言>    指定输出语言（zh-CN、zh-TW、en）
  -h, --help       显示帮助

环境变量：
{databaseEnvHelp}
  KIOKU_MASTER_KEY           主密钥
  KIOKU_MASTER_KEY_PREVIOUS  轮换期间的旧主密钥
  KIOKU_LOCALE               默认输出语言（优先级高于 KIOKU_LANG 与 LANG）

退出码：0 数据库与主密钥均就绪；1 未配置、无法连接、存在阻断问题、有待执行迁移或主密钥不匹配；2 参数错误`,
  'cli.statusWebUiServed': '已托管',
  'cli.statusWebUiMissing': '未找到构建产物',
  'cli.statusWebUiOff': '未配置目录',
  'cli.statusRowVersion': '版本',
  'cli.statusRowWebUi': '管理界面',
  'cli.statusRowDatabase': '数据库',
  'cli.statusRowConnection': '连接状态',
  'cli.statusRowRole': '角色',
  'cli.statusRowExtensions': '扩展',
  'cli.statusRowSchema': '库结构',
  'cli.statusRowPendingMigrations': '待执行迁移',
  'cli.statusRowAccounts': '账号数',
  'cli.statusRowMasterKey': '主密钥',
  'cli.statusDbNotConfigured': '尚未配置（将启动初始化页）',
  'cli.statusUnknown': '未知',
  'cli.statusConnOk': '正常',
  'cli.statusConnBlocked': '存在阻断问题',
  'cli.statusSuperuserSuffix': '（超级用户）',
  'cli.statusMigrationsUpToDate': '0（已是最新）',
  'cli.statusMigrationsPending': '{count} 个',
  'cli.statusMasterKeyNotConfigured': '未配置（无法保存加密凭据或模型 API Key）',
  'cli.statusMasterKeyMatched': '已匹配',
  'cli.statusMasterKeyMismatched': '不匹配',
  'cli.statusMasterKeyConfigured': '已配置',
  'cli.statusReady': '状态就绪',
  'cli.statusNotReady': '尚未就绪',
  'cli.extJoiner': '，',
} as const
