import {
  DEFAULT_LOCALE,
  normalizeLocale,
  resolveBrowserLocale,
  type Locale,
  type LocalePreference,
} from '@kioku/contracts'
import { en, zh_cn, zh_tw } from '@nuxt/ui/locale'
import { computed, ref, type ComputedRef } from 'vue'

import { enMessages } from './messages/en'
import { zhCNMessages, type WebMessageKey } from './messages/zh-CN'
import { zhTWMessages } from './messages/zh-TW'

export type { WebMessageKey }

export const LOCALE_STORAGE_KEY = 'kioku.locale'

export const WEB_MESSAGES: Readonly<Record<Locale, Readonly<Record<WebMessageKey, string>>>> = {
  'zh-CN': zhCNMessages,
  'zh-TW': zhTWMessages,
  en: enMessages,
}

const NUXT_UI_LOCALES: Readonly<Record<Locale, typeof zh_cn>> = {
  'zh-CN': zh_cn,
  'zh-TW': zh_tw,
  en,
}

const INTL_LOCALES: Readonly<Record<Locale, string>> = {
  'zh-CN': 'zh-CN',
  'zh-TW': 'zh-TW',
  en: 'en-US',
}

function getStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage
    return null
  } catch {
    return null
  }
}

function readStoredRaw(): string | null {
  try {
    return getStorage()?.getItem(LOCALE_STORAGE_KEY) ?? null
  } catch {
    return null
  }
}

function parseStoredPreference(raw: string | null): LocalePreference {
  if (!raw || raw === 'system') return 'system'
  return normalizeLocale(raw) ?? 'system'
}

function readInitialPreference(): LocalePreference {
  return parseStoredPreference(readStoredRaw())
}

function readBrowserLanguages(): readonly string[] | undefined {
  if (typeof navigator === 'undefined') return undefined
  if (navigator.languages?.length) return navigator.languages
  return navigator.language ? [navigator.language] : undefined
}

export function resolveLocalePreference(
  pref: LocalePreference,
  browserLanguages?: readonly string[],
): Locale {
  if (pref !== 'system') return pref
  return resolveBrowserLocale(browserLanguages, 'en')
}

const hasExplicitStoredPreference = ref<boolean>(readStoredRaw() !== null)

export const localePreference = ref<LocalePreference>(readInitialPreference())

export const activeLocale: ComputedRef<Locale> = computed(() => {
  const pref = localePreference.value
  if (pref !== 'system') return pref
  // 测试环境下未显式写入偏好时固定为 zh-CN，避免宿主机器语言导致既有单测结果漂移
  if (import.meta.env.MODE === 'test' && !hasExplicitStoredPreference.value) {
    return DEFAULT_LOCALE
  }
  return resolveLocalePreference(pref, readBrowserLanguages())
})

export const nuxtUiLocale: ComputedRef<typeof zh_cn> = computed(
  () => NUXT_UI_LOCALES[activeLocale.value],
)

export const intlLocale: ComputedRef<string> = computed(() => INTL_LOCALES[activeLocale.value])

export function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (full, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : full,
  )
}

export function t(key: WebMessageKey, params?: Record<string, string | number>): string {
  return interpolate(WEB_MESSAGES[activeLocale.value][key], params)
}

export function syncDocumentLocale(): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = activeLocale.value
  }
}

export function setLocalePreference(pref: LocalePreference): void {
  localePreference.value = pref
  hasExplicitStoredPreference.value = true
  try {
    getStorage()?.setItem(LOCALE_STORAGE_KEY, pref)
  } catch {
    // 隐私模式或禁用存储时仅保留内存偏好
  }
  syncDocumentLocale()
}

export function syncLocaleFromStorage(): void {
  const raw = readStoredRaw()
  hasExplicitStoredPreference.value = raw !== null
  localePreference.value = parseStoredPreference(raw)
  syncDocumentLocale()
}

export function useI18n() {
  return {
    t,
    locale: activeLocale,
    preference: localePreference,
    setPreference: setLocalePreference,
    nuxtUiLocale,
    intlLocale,
  }
}
