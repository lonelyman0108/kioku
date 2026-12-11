import { DEFAULT_LOCALE, parseAcceptLanguage, type Locale } from '@kioku/contracts'
import type { Context } from 'hono'

import type { AppEnv } from '../http/env'
import { enAgentMessages } from './messages/en/agent'
import { enApiMessages } from './messages/en/api'
import { enCliMessages } from './messages/en/cli'
import { zhCNAgentMessages } from './messages/zh-CN/agent'
import { zhCNApiMessages } from './messages/zh-CN/api'
import { zhCNCliMessages } from './messages/zh-CN/cli'
import { zhTWAgentMessages } from './messages/zh-TW/agent'
import { zhTWApiMessages } from './messages/zh-TW/api'
import { zhTWCliMessages } from './messages/zh-TW/cli'
import { getEnvDefaultLocale } from './store'

export {
  getEnvDefaultLocale,
  loadInstanceLocale,
  LOCALE_SETTING_KEY,
  saveInstanceLocale,
} from './store'

const zhCNMessages = {
  ...zhCNApiMessages,
  ...zhCNCliMessages,
  ...zhCNAgentMessages,
} as const

export type ServerMessageKey = keyof typeof zhCNMessages

const zhTWMessages = {
  ...zhTWApiMessages,
  ...zhTWCliMessages,
  ...zhTWAgentMessages,
} as const satisfies Record<ServerMessageKey, string>

const enMessages = {
  ...enApiMessages,
  ...enCliMessages,
  ...enAgentMessages,
} as const satisfies Record<ServerMessageKey, string>

export const SERVER_MESSAGES: Readonly<Record<Locale, Readonly<Record<ServerMessageKey, string>>>> =
  {
    'zh-CN': zhCNMessages,
    'zh-TW': zhTWMessages,
    en: enMessages,
  }

export function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (full, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : full,
  )
}

export function t(
  locale: Locale,
  key: ServerMessageKey,
  params?: Record<string, string | number>,
): string {
  return interpolate(SERVER_MESSAGES[locale][key], params)
}

const LOCALE_NAME_KEYS: Record<Locale, ServerMessageKey> = {
  'zh-CN': 'agent.locale.zhCN',
  'zh-TW': 'agent.locale.zhTW',
  en: 'agent.locale.en',
}

export function localeNameIn(uiLocale: Locale, targetLocale: Locale): string {
  return t(uiLocale, LOCALE_NAME_KEYS[targetLocale])
}

export function resolveRequestLocale(
  acceptLanguage: string | null | undefined,
  instanceLocale: Locale = DEFAULT_LOCALE,
): Locale {
  return parseAcceptLanguage(acceptLanguage) ?? instanceLocale
}

export function localeOf(c: Context<AppEnv>): Locale {
  return (
    c.get('locale') ?? resolveRequestLocale(c.req.header('accept-language'), getEnvDefaultLocale())
  )
}
