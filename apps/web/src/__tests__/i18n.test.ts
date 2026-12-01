import { SUPPORTED_LOCALES } from '@kioku/contracts'
import { en, zh_cn, zh_tw } from '@nuxt/ui/locale'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed } from 'vue'

import { ApiError, NetworkError, readFailure, request } from '../api/client'
import { api } from '../api/endpoints'
import {
  activeLocale,
  intlLocale,
  LOCALE_STORAGE_KEY,
  nuxtUiLocale,
  resolveLocalePreference,
  setLocalePreference,
  syncDocumentLocale,
  syncLocaleFromStorage,
  t,
  useI18n,
  WEB_MESSAGES,
  type WebMessageKey,
} from '../i18n'

function extractPlaceholders(template: string): string[] {
  return [...template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]!).sort()
}

function installBrowserEnv(initialLangs: string[] = ['en-US']) {
  const store = new Map<string, string>()
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
  }
  const docEl = { lang: 'zh-CN' }
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('document', { documentElement: docEl })
  vi.stubGlobal('navigator', { languages: initialLangs, language: initialLangs[0] ?? '' })
  return { store, docEl }
}

afterEach(() => {
  vi.unstubAllGlobals()
  syncLocaleFromStorage()
})

describe('前端多语言词典完整性', () => {
  it('三语词典键完全对齐、非空且占位符集合一致', () => {
    const baseKeys = Object.keys(WEB_MESSAGES['zh-CN']).sort()
    expect(baseKeys.length).toBeGreaterThan(20)

    for (const locale of SUPPORTED_LOCALES) {
      const catalog = WEB_MESSAGES[locale]
      expect(Object.keys(catalog).sort(), `keys for ${locale}`).toEqual(baseKeys)
      for (const key of baseKeys as WebMessageKey[]) {
        const text = catalog[key]
        expect(text.trim().length, `${locale}.${key} non-empty`).toBeGreaterThan(0)
        expect(extractPlaceholders(text), `placeholders for ${locale}.${key}`).toEqual(
          extractPlaceholders(WEB_MESSAGES['zh-CN'][key]),
        )
      }
    }
  })
})

describe('语言偏好解析、持久化与响应式切换', () => {
  it('resolveLocalePreference 正确解析浏览器首选语言并回退英文', () => {
    expect(resolveLocalePreference('system', ['zh-CN', 'en-US'])).toBe('zh-CN')
    expect(resolveLocalePreference('system', ['zh-TW'])).toBe('zh-TW')
    expect(resolveLocalePreference('system', ['zh-HK', 'en'])).toBe('zh-TW')
    expect(resolveLocalePreference('system', ['en-US'])).toBe('en')
    expect(resolveLocalePreference('system', ['ja-JP', 'fr-FR'])).toBe('en')
    expect(resolveLocalePreference('system', undefined)).toBe('en')
    expect(resolveLocalePreference('zh-TW', ['en-US'])).toBe('zh-TW')
    expect(resolveLocalePreference('en', ['zh-CN'])).toBe('en')
  })

  it('测试模式下未设置本地存储时默认确定为 zh-CN；显式切换后响应式联动 Nuxt UI、Intl 与 html lang', () => {
    const { store, docEl } = installBrowserEnv(['zh-HK', 'en-US'])
    syncLocaleFromStorage()

    expect(activeLocale.value).toBe('zh-CN')
    expect(nuxtUiLocale.value).toBe(zh_cn)
    expect(intlLocale.value).toBe('zh-CN')

    const { locale, preference, setPreference } = useI18n()
    const reactiveTitle = computed(() => t('nav.memories'))
    expect(reactiveTitle.value).toBe('记忆')

    setPreference('en')
    expect(store.get(LOCALE_STORAGE_KEY)).toBe('en')
    expect(preference.value).toBe('en')
    expect(locale.value).toBe('en')
    expect(nuxtUiLocale.value).toBe(en)
    expect(intlLocale.value).toBe('en-US')
    expect(docEl.lang).toBe('en')
    expect(reactiveTitle.value).toBe('Memories')

    setPreference('zh-TW')
    expect(store.get(LOCALE_STORAGE_KEY)).toBe('zh-TW')
    expect(locale.value).toBe('zh-TW')
    expect(nuxtUiLocale.value).toBe(zh_tw)
    expect(intlLocale.value).toBe('zh-TW')
    expect(docEl.lang).toBe('zh-TW')
    expect(reactiveTitle.value).toBe('記憶')

    // 显式选择 system 时按浏览器语言列表解析（zh-HK -> zh-TW）
    setPreference('system')
    expect(store.get(LOCALE_STORAGE_KEY)).toBe('system')
    expect(locale.value).toBe('zh-TW')
    expect(docEl.lang).toBe('zh-TW')

    // 模拟重启后从 localStorage 恢复
    store.set(LOCALE_STORAGE_KEY, 'en')
    syncLocaleFromStorage()
    expect(locale.value).toBe('en')
    expect(docEl.lang).toBe('en')

    // syncDocumentLocale 同步 documentElement.lang
    docEl.lang = 'stale'
    syncDocumentLocale()
    expect(docEl.lang).toBe('en')
  })
})

describe('API 客户端语言头注入与错误提示本地化', () => {
  it('自动携带当前 activeLocale 作为 Accept-Language，并尊重显式覆盖', async () => {
    installBrowserEnv(['en-US'])
    syncLocaleFromStorage()

    const fetchMock = vi.fn(async () => Response.json({ locale: 'en' }))
    vi.stubGlobal('fetch', fetchMock)

    setLocalePreference('en')
    await api.getLocaleSettings()
    const [, init1] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect((init1.headers as Record<string, string>)['accept-language']).toBe('en')

    setLocalePreference('zh-TW')
    await api.updateLocaleSettings({ locale: 'zh-TW' })
    const [, init2] = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    expect((init2.headers as Record<string, string>)['accept-language']).toBe('zh-TW')

    // 调用方显式指定 Accept-Language 时不覆盖
    await request('GET', '/custom', { headers: { 'Accept-Language': 'zh-CN' } })
    const [, init3] = fetchMock.mock.calls[2] as unknown as [string, RequestInit]
    expect(init3.headers).toEqual({ 'Accept-Language': 'zh-CN' })
  })

  it('NetworkError、readFailure 兜底与 HTTP 状态兜底按当前语言输出', async () => {
    installBrowserEnv(['en-US'])
    syncLocaleFromStorage()

    setLocalePreference('en')
    expect(new NetworkError(new Error('offline')).message).toBe('Network connection failed')
    expect(readFailure(new Error('boom'))).toBe('Failed to load')

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('oops', { status: 502 })),
    )
    const errEn = (await request('GET', '/x').catch((e: unknown) => e)) as ApiError
    expect(errEn.message).toBe('Request failed: HTTP 502')

    setLocalePreference('zh-TW')
    expect(new NetworkError(new Error('offline')).message).toBe('網路連線失敗')
    expect(readFailure(new Error('boom'))).toBe('讀取失敗')
    const errTw = (await request('GET', '/x').catch((e: unknown) => e)) as ApiError
    expect(errTw.message).toBe('請求失敗：HTTP 502')
  })
})
