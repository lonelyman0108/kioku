import type { zhCNApiMessages } from '../zh-CN/api'

export const zhTWApiMessages = {
  'http.badRequest': '請求格式錯誤',
  'http.payloadTooLarge': '請求內容過大',
  'http.unsupportedMediaType': '請求內容類型（Content-Type）錯誤',
  'http.invalidRequest': '請求不合法',
  'http.internalError': '服務內部錯誤',
  'http.notFound': '介面不存在',
  'http.dbNotConfigured': '資料庫尚未設定',
  'http.dbUnavailable': '資料庫暫時無法連線',

  'auth.unauthorized': '尚未登入',
  'auth.invalidCredentials': '使用者名稱或密碼不正確',
  'auth.tooManyLoginAttempts': '登入失敗次數過多，請稍後再試',
  'auth.accountNotFound': '帳號不存在',
  'auth.tooManyPasswordAttempts': '密碼驗證失敗次數過多，請稍後再試',
  'auth.invalidCurrentPassword': '目前密碼不正確',
  'auth.sessionNotFound': '工作階段不存在',
  'auth.csrfBlocked': '已拒絕跨站請求',
  'auth.invalidApiKey': '存取金鑰無效',
  'auth.retryAfterSeconds': '請在 {seconds} 秒後重試',

  'setup.alreadyCompleted': '已完成初始化',
  'setup.codeLimited': '初始化碼錯誤次數過多，請稍後重試',
  'setup.codeInvalid': '初始化碼不正確',
  'setup.dbAlreadyConfigured': '資料庫已設定',
  'setup.dbCheckFailed': '資料庫未通過檢查',

  'settings.providerIdRequired': '沿用已儲存金鑰時須指定通道識別碼',
  'settings.embeddingNotConfigured': '尚未設定或啟用嵌入模型',
} as const satisfies Record<keyof typeof zhCNApiMessages, string>
