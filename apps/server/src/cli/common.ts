import { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { DEFAULT_LOCALE, normalizeLocale, type Locale } from '@kioku/contracts'

import type { Config } from '../config'
import { DATA_FILE } from '../dataDir'
import { t } from '../i18n'

// 命令行工具共用的收尾：用法错误打印原因和帮助、退出码 2；其余错误只打印原因、退出码 1
export class UsageError extends Error {}

export function detectCliEnvLocale(env: NodeJS.ProcessEnv = process.env): Locale {
  return (
    normalizeLocale(env.KIOKU_LOCALE) ??
    normalizeLocale(env.KIOKU_LANG) ??
    normalizeLocale(env.LC_ALL) ??
    normalizeLocale(env.LC_MESSAGES) ??
    normalizeLocale(env.LANG) ??
    (env.VITEST ? DEFAULT_LOCALE : 'en')
  )
}

export function resolveCliLocale(
  explicit?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): Locale {
  if (explicit !== undefined && explicit !== null) {
    const normalized = normalizeLocale(explicit)
    if (!normalized) {
      throw new UsageError(t(detectCliEnvLocale(env), 'cli.invalidLocale', { value: explicit }))
    }
    return normalized
  }
  return detectCliEnvLocale(env)
}

export function extractLocaleOption(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  fallbackLocale?: Locale,
): { locale: Locale; args: string[] } {
  const args: string[] = []
  let explicit: string | undefined
  let afterDoubleDash = false

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (afterDoubleDash) {
      args.push(token)
      continue
    }
    if (token === '--') {
      afterDoubleDash = true
      args.push(token)
      continue
    }
    if (token === '--lang' || token === '--locale') {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('-')) {
        throw new UsageError(
          t(fallbackLocale ?? detectCliEnvLocale(env), 'cli.missingLocaleValue', { flag: token }),
        )
      }
      explicit = next
      i++
      continue
    }
    if (token.startsWith('--lang=') || token.startsWith('--locale=')) {
      const eq = token.indexOf('=')
      const flag = token.slice(0, eq)
      const val = token.slice(eq + 1)
      if (!val) {
        throw new UsageError(
          t(fallbackLocale ?? detectCliEnvLocale(env), 'cli.missingLocaleValue', { flag }),
        )
      }
      explicit = val
      continue
    }
    args.push(token)
  }

  const locale =
    explicit !== undefined
      ? resolveCliLocale(explicit, env)
      : (fallbackLocale ?? detectCliEnvLocale(env))
  return { locale, args }
}

export function isMainModule(metaUrl: string): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  const self = fileURLToPath(metaUrl)
  try {
    return realpathSync(self) === realpathSync(entry)
  } catch {
    return resolve(self) === resolve(entry)
  }
}

export async function runCli(
  help: string,
  main: (argv: string[]) => Promise<void | number>,
  argv: string[] = process.argv.slice(2),
): Promise<number> {
  try {
    const code = await main(argv)
    return typeof code === 'number' ? code : 0
  } catch (err: unknown) {
    if (err instanceof UsageError) {
      console.error(`${err.message}\n\n${help}`)
      return 2
    }
    console.error(err instanceof Error ? err.message : err)
    return 1
  }
}

// 命令行工具连哪个库：和服务同一个读取顺序（环境变量 DATABASE_URL 优先，其次数据目录的 kioku.json，见 dataDir.ts）
export function databaseUrlOf(config: Config, locale: Locale = DEFAULT_LOCALE): string {
  if (config.database) return config.database.url
  throw new UsageError(
    t(locale, 'cli.missingDatabaseUrl', { file: join(config.dataDir, DATA_FILE) }),
  )
}

export function getDatabaseEnvHelp(locale: Locale = DEFAULT_LOCALE): string {
  return t(locale, 'cli.databaseEnvHelp')
}

// 帮助里「环境变量」一节共用的两行
export const DATABASE_ENV_HELP = getDatabaseEnvHelp(DEFAULT_LOCALE)
