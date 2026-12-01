import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SUPPORTED_LOCALES, type Locale } from '@kioku/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { enCliMessages } from '../../i18n/messages/en/cli'
import { zhCNCliMessages } from '../../i18n/messages/zh-CN/cli'
import { zhTWCliMessages } from '../../i18n/messages/zh-TW/cli'
import { getStatusHelp, renderReport, runStatus, type StatusReport } from '../commands/status'
import {
  databaseUrlOf,
  detectCliEnvLocale,
  extractLocaleOption,
  resolveCliLocale,
  UsageError,
} from '../common'
import { getCtlHelp, runCtl } from '../ctl'
import { stripAnsi } from '../format'

function extractPlaceholders(template: string): string[] {
  return [...template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]!).sort()
}

const CLI_CATALOGS: Record<Locale, Record<string, string>> = {
  'zh-CN': zhCNCliMessages,
  'zh-TW': zhTWCliMessages,
  en: enCliMessages,
}

describe('kioku-ctl 三语词典与参数解析', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('三语 CLI 词典键集合、非空与占位符完全一致', () => {
    const baseKeys = Object.keys(zhCNCliMessages).sort()
    expect(baseKeys.length).toBeGreaterThan(20)

    for (const locale of SUPPORTED_LOCALES) {
      const catalog = CLI_CATALOGS[locale]
      expect(Object.keys(catalog).sort(), `cli keys for ${locale}`).toEqual(baseKeys)
      for (const key of baseKeys) {
        const value = catalog[key]!
        expect(value.trim().length, `${locale}.${key} non-empty`).toBeGreaterThan(0)
        expect(extractPlaceholders(value), `cli placeholders for ${locale}.${key}`).toEqual(
          extractPlaceholders(CLI_CATALOGS['zh-CN'][key]!),
        )
      }
    }
  })

  it('环境变量按 KIOKU_LOCALE > KIOKU_LANG > LC_ALL > LC_MESSAGES > LANG > 生产默认 en（测试默认 zh-CN）解析', () => {
    expect(detectCliEnvLocale({})).toBe('en')
    expect(detectCliEnvLocale({ VITEST: 'true' })).toBe('zh-CN')
    expect(detectCliEnvLocale({ LANG: 'en_US.UTF-8' })).toBe('en')
    expect(detectCliEnvLocale({ LANG: 'en_US.UTF-8', LC_MESSAGES: 'zh_TW.UTF-8' })).toBe('zh-TW')
    expect(
      detectCliEnvLocale({
        LANG: 'en_US.UTF-8',
        LC_MESSAGES: 'zh_TW.UTF-8',
        LC_ALL: 'zh_CN.UTF-8',
      }),
    ).toBe('zh-CN')
    expect(
      detectCliEnvLocale({
        LANG: 'zh_CN.UTF-8',
        LC_ALL: 'zh_TW.UTF-8',
        KIOKU_LANG: 'en',
      }),
    ).toBe('en')
    expect(
      detectCliEnvLocale({
        KIOKU_LANG: 'en',
        KIOKU_LOCALE: 'zh-HK',
      }),
    ).toBe('zh-TW')
    expect(detectCliEnvLocale({ LANG: 'fr_FR.UTF-8' })).toBe('en')
    expect(detectCliEnvLocale({ LANG: 'fr_FR.UTF-8', VITEST: 'true' })).toBe('zh-CN')
  })

  it('extractLocaleOption 与 resolveCliLocale 正确处理 --lang / --locale 及错误提示', () => {
    expect(extractLocaleOption(['--lang', 'en', 'status', '--json'], {})).toEqual({
      locale: 'en',
      args: ['status', '--json'],
    })
    expect(extractLocaleOption(['status', '--locale=zh-HK'], {})).toEqual({
      locale: 'zh-TW',
      args: ['status'],
    })
    expect(extractLocaleOption(['status', '--', '--lang', 'en'], { LANG: 'zh_CN.UTF-8' })).toEqual({
      locale: 'zh-CN',
      args: ['status', '--', '--lang', 'en'],
    })

    expect(() => resolveCliLocale('fr', { KIOKU_LOCALE: 'en' })).toThrow(UsageError)
    expect(() => resolveCliLocale('fr', { KIOKU_LOCALE: 'en' })).toThrow(
      'Unsupported language option: fr (choices: zh-CN, zh-TW, en)',
    )
    expect(() => resolveCliLocale('fr', { KIOKU_LOCALE: 'zh-TW' })).toThrow(
      '不支援的語言參數：fr（可選：zh-CN、zh-TW、en）',
    )
    expect(() => extractLocaleOption(['--lang'], { KIOKU_LOCALE: 'en' })).toThrow(
      'Option --lang requires a language value (choices: zh-CN, zh-TW, en)',
    )
    expect(() => extractLocaleOption(['--locale='], { KIOKU_LOCALE: 'zh-CN' })).toThrow(
      '参数 --locale 缺少语言值（可选：zh-CN、zh-TW、en）',
    )
  })

  it('databaseUrlOf 在三种语言下抛出本地化缺少数据库提示', () => {
    const fakeConfig = { dataDir: '/tmp/kioku-data', database: null } as Parameters<
      typeof databaseUrlOf
    >[0]
    expect(() => databaseUrlOf(fakeConfig, 'zh-CN')).toThrow('缺少数据库连接')
    expect(() => databaseUrlOf(fakeConfig, 'zh-TW')).toThrow('缺少資料庫連線')
    expect(() => databaseUrlOf(fakeConfig, 'en')).toThrow('Missing database connection')
  })
})

describe('kioku-ctl 帮助、状态渲染与 --json 机器字段稳定', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('runCtl 在 --help、子命令帮助与未知命令时输出三语文本', async () => {
    const logs: string[] = []
    const errs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((msg) => logs.push(String(msg)))
    vi.spyOn(console, 'error').mockImplementation((msg) => errs.push(String(msg)))

    expect(await runCtl(['--lang', 'en', '--help'], {})).toBe(0)
    expect(logs.at(-1)).toContain('Kioku server operations CLI.')

    expect(await runCtl(['--locale=zh-TW', 'help'], {})).toBe(0)
    expect(logs.at(-1)).toContain('Kioku 伺服端維運工具。')

    expect(await runCtl(['--lang', 'en', 'status', '--help'], {})).toBe(0)
    expect(logs.at(-1)).toContain('Usage: kioku-ctl status [--json]')

    expect(await runCtl(['status', '--lang', 'zh-TW', '--help'], {})).toBe(0)
    expect(logs.at(-1)).toContain('用法：kioku-ctl status [--json]')
    expect(logs.at(-1)).toContain('檢查伺服端設定')

    expect(await runCtl(['--lang', 'en', 'nope'], {})).toBe(2)
    expect(errs.at(-1)).toContain('kioku-ctl: unknown command "nope"')

    expect(await runCtl(['--lang', 'bad'], { KIOKU_LOCALE: 'en' })).toBe(2)
    expect(errs.at(-1)).toContain('Unsupported language option: bad')
    expect(errs.at(-1)).toContain(getCtlHelp('en'))

    expect(await runStatus(['--lang', 'en', '--unknown-flag'], undefined, {})).toBe(2)
    expect(errs.at(-1)).toContain(getStatusHelp('en'))
  })

  it('renderReport 在三语下本地化全部标签、枚举与状态', () => {
    const configErrReport: StatusReport = {
      ready: false,
      version: '1.0.0',
      commit: null,
      configError: 'bad config',
      database: null,
      masterKey: null,
      webUi: null,
    }
    expect(stripAnsi(renderReport(configErrReport, 'zh-CN'))).toContain('配置错误：bad config')
    expect(stripAnsi(renderReport(configErrReport, 'zh-TW'))).toContain('設定錯誤：bad config')
    expect(stripAnsi(renderReport(configErrReport, 'en'))).toContain('Config error: bad config')

    const fullReport: StatusReport = {
      ready: false,
      version: '1.2.3',
      commit: '1234567890abcdef1234567890abcdef12345678',
      configError: null,
      database: {
        configured: true,
        source: 'env',
        summary: {
          host: '127.0.0.1',
          port: 5432,
          database: 'kioku',
          username: 'kioku',
          passwordSet: true,
          ssl: 'disable',
        },
        ready: false,
        failure: 'timeout',
        existing: 'kioku',
        role: { name: 'kioku', superuser: true },
        extensions: [
          { name: 'vector', state: 'installed' },
          { name: 'zhparser', state: 'missing' },
        ],
        problems: ['example problem'],
        pendingMigrations: 2,
        accounts: 1,
        unrelatedTables: 0,
      },
      masterKey: {
        configured: true,
        currentId: 'k1',
        previousId: null,
        matched: false,
        error: 'mismatch',
      },
      webUi: 'served',
    }

    const cn = stripAnsi(renderReport(fullReport, 'zh-CN'))
    expect(cn).toContain('Kioku · 状态检查')
    expect(cn).toContain('环境变量 DATABASE_URL')
    expect(cn).toContain('连接超时')
    expect(cn).toContain('kioku（超级用户）')
    expect(cn).toContain('vector: 已安装，zhparser: 服务器上缺少')
    expect(cn).toContain('2 个')
    expect(cn).toContain('不匹配')
    expect(cn).toContain('尚未就绪')

    const tw = stripAnsi(renderReport(fullReport, 'zh-TW'))
    expect(tw).toContain('Kioku · 狀態檢查')
    expect(tw).toContain('環境變數 DATABASE_URL')
    expect(tw).toContain('連線逾時')
    expect(tw).toContain('kioku（超級使用者）')
    expect(tw).toContain('vector: 已安裝，zhparser: 伺服器缺少')
    expect(tw).toContain('2 個')
    expect(tw).toContain('不相符')
    expect(tw).toContain('尚未就緒')

    const en = stripAnsi(renderReport(fullReport, 'en'))
    expect(en).toContain('Kioku · Status Check')
    expect(en).toContain('DATABASE_URL env var')
    expect(en).toContain('Connection timed out')
    expect(en).toContain('kioku (superuser)')
    expect(en).toContain('vector: Installed, zhparser: Missing on server')
    expect(en).toContain('2 pending')
    expect(en).toContain('Mismatched')
    expect(en).toContain('Not ready')
  })

  it('kioku-ctl status --json 在不同语言下保持机器字段结构与枚举完全一致', async () => {
    const emptyDir = mkdtempSync(join(tmpdir(), 'kioku-ctl-status-'))
    tempDirs.push(emptyDir)

    const outputs = new Map<Locale, StatusReport>()
    for (const locale of SUPPORTED_LOCALES) {
      const logs: string[] = []
      vi.spyOn(console, 'log').mockImplementation((msg) => logs.push(String(msg)))
      const code = await runCtl(['--lang', locale, 'status', '--json'], {
        KIOKU_DATA_DIR: emptyDir,
      })
      expect(code).toBe(1)
      outputs.set(locale, JSON.parse(logs.join('\n')) as StatusReport)
      vi.restoreAllMocks()
    }

    const base = outputs.get('zh-CN')!
    expect(base.ready).toBe(false)
    expect(base.database?.configured).toBe(false)
    expect(base.masterKey?.configured).toBe(false)
    expect(['missing', 'served', 'off']).toContain(base.webUi)

    for (const locale of ['zh-TW', 'en'] as const) {
      expect(outputs.get(locale)).toEqual(base)
    }

    // 配置错误时 JSON 字段名不变，但 configError 按所选语言本地化
    const errReports = new Map<Locale, StatusReport>()
    for (const locale of SUPPORTED_LOCALES) {
      const logs: string[] = []
      vi.spyOn(console, 'log').mockImplementation((msg) => logs.push(String(msg)))
      const code = await runCtl(['status', '--json', '--lang', locale], {
        KIOKU_DATA_DIR: emptyDir,
        KIOKU_TRUSTED_PROXIES: '99',
      })
      expect(code).toBe(1)
      errReports.set(locale, JSON.parse(logs.join('\n')) as StatusReport)
      vi.restoreAllMocks()
    }

    expect(Object.keys(errReports.get('en')!).sort()).toEqual(
      Object.keys(errReports.get('zh-CN')!).sort(),
    )
    expect(errReports.get('zh-CN')!.configError).toContain('应为 0 到 10 之间的整数')
    expect(errReports.get('zh-TW')!.configError).toContain('應為 0 到 10 之間的整數')
    expect(errReports.get('en')!.configError).toContain('must be an integer between 0 and 10')
  })
})
