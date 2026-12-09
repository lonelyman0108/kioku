import { fileURLToPath } from 'node:url'

import type { Locale } from '@kioku/contracts'

import { parseMasterKey } from './crypto/envelope'
import { keyIdOf, type Keyring } from './crypto/keyring'
import { resolveDatabaseUrl, type ResolvedDatabase } from './dataDir'
import { parseLogLevel, type LogLevel } from './http/logger'
import { getEnvDefaultLocale, t } from './i18n'

export interface Config {
  port: number
  // 环境变量 DATABASE_URL 优先，其次数据目录的 kioku.json；都没有时为 null，服务只提供初始化
  database: ResolvedDatabase | null
  // 数据目录：放 kioku.json
  dataDir: string
  // 设了 KIOKU_SETUP_CODE 时用它作初始化码，否则启动时随机生成
  setupCode: string | null
  migrationsFolder: string
  cookieSecure: boolean
  masterKey: Keyring | null
  trustedProxies: number
  logLevel: LogLevel
  recallMinScore?: number | undefined
  webDir: string
}

// 迁移目录相对本文件所在目录的上一级解析：src/config.ts 与打包后的 dist/index.mjs 都在 apps/server 下一层
export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  locale: Locale = getEnvDefaultLocale(env),
): Config {
  // 默认是仓库里的 apps/server/.data（已在 .gitignore 里）；镜像里是 /data
  const dataDir = env.KIOKU_DATA_DIR || fileURLToPath(new URL('../.data', import.meta.url))
  const recallMinScore = parseRecallMinScore(env.KIOKU_RECALL_MIN_SCORE, locale)
  return {
    port: Number(env.PORT ?? 18920),
    database: resolveDatabaseUrl(env, dataDir, locale),
    dataDir,
    setupCode: parseSetupCode(env.KIOKU_SETUP_CODE, locale),
    migrationsFolder:
      env.KIOKU_MIGRATIONS_DIR ?? fileURLToPath(new URL('../migrations', import.meta.url)),
    // 浏览器只在 HTTPS 或 localhost 下接受 Secure Cookie；用局域网 HTTP 地址访问时设为 false
    cookieSecure: env.KIOKU_COOKIE_SECURE !== 'false',
    // 生成：openssl rand -base64 32。用于托管凭据与模型渠道密钥加密，丢失后已有密文无法解密
    masterKey: parseMasterKeys(env.KIOKU_MASTER_KEY, env.KIOKU_MASTER_KEY_PREVIOUS, locale),
    // 前面有几层受信任的反向代理；没有代理时保持 0，否则 X-Forwarded-For 可以伪造
    trustedProxies: parseTrustedProxies(env.KIOKU_TRUSTED_PROXIES, locale),
    // stdout 结构化日志级别（debug / info / warn / error / silent），默认 info
    logLevel: parseLogLevel(env.KIOKU_LOG_LEVEL, locale),
    // 可选：仅在启用混合向量检索时生效的标定最低分阈值（0–1），纯全文回退保持默认阈值
    ...(recallMinScore !== undefined ? { recallMinScore } : {}),
    // 默认取仓库里 apps/web/dist：src/config.ts 与 dist/index.mjs 都在 apps/server 下一层
    webDir: env.KIOKU_WEB_DIR ?? fileURLToPath(new URL('../../web/dist', import.meta.url)),
  }
}

// 轮换主密钥时同时配置新旧两个密钥：KIOKU_MASTER_KEY 是新密钥，KIOKU_MASTER_KEY_PREVIOUS 是旧密钥，
// 启动时同步用旧密钥解密并以新密钥完成重封，启动重封完成后即可移除旧密钥
function parseMasterKeys(
  current: string | undefined,
  previous: string | undefined,
  locale: Locale,
): Keyring | null {
  if (!current) {
    if (previous) throw new Error(t(locale, 'config.previousMasterKeyWithoutCurrent'))
    return null
  }
  const key = parseMasterKey(current, locale)
  if (!previous) return { current: key, previous: null }
  const old = parseMasterKey(previous, locale)
  if (keyIdOf(old) === keyIdOf(key)) {
    throw new Error(t(locale, 'config.sameMasterKeys'))
  }
  return { current: key, previous: old }
}

function parseTrustedProxies(value: string | undefined, locale: Locale): number {
  if (value === undefined || value === '') return 0
  const n = Number(value)
  if (!Number.isInteger(n) || n < 0 || n > 10) {
    throw new Error(t(locale, 'config.invalidTrustedProxies'))
  }
  return n
}

const DECIMAL_UNIT_INTERVAL_RE = /^(?:0(?:\.\d+)?|1(?:\.0+)?)$/

function parseRecallMinScore(value: string | undefined, locale: Locale): number | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  if (!DECIMAL_UNIT_INTERVAL_RE.test(trimmed)) {
    throw new Error(t(locale, 'config.invalidRecallMinScore'))
  }
  const n = Number(trimmed)
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new Error(t(locale, 'config.invalidRecallMinScore'))
  }
  return n
}

// 初始化码比对前的写法：去掉空白与连字符、转大写，随机生成的码按四位一组显示，照抄时带不带连字符都认
export function normalizeSetupCode(value: string): string {
  return value.replace(/[\s-]/g, '').toUpperCase()
}

function parseSetupCode(value: string | undefined, locale: Locale): string | null {
  if (value === undefined || value === '') return null
  const length = normalizeSetupCode(value).length
  // 码短了能猜：初始化页对外开着时，防猜只靠码本身的强度
  if (length < 16 || length > 128) {
    throw new Error(t(locale, 'config.invalidSetupCode'))
  }
  return value
}
