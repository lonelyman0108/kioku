import { COMMIT_SHA, DEFAULT_LOCALE, versionLabel, type Locale } from '@kioku/contracts'

import { t, type ServerMessageKey } from '../i18n'
import { BUILD } from '../version'
import { runStatus } from './commands/status'
import { detectCliEnvLocale, extractLocaleOption, isMainModule, UsageError } from './common'
import { dim, formatRows, renderStrataBox } from './format'

interface Subcommand {
  descriptionKey: ServerMessageKey
  run: (argv: string[], locale?: Locale, env?: NodeJS.ProcessEnv) => Promise<number>
}

const COMMANDS: Record<string, Subcommand> = {
  status: {
    descriptionKey: 'cli.ctlStatusDesc',
    run: runStatus,
  },
}

function versionText(): string {
  const label = versionLabel(BUILD.version)
  const commit =
    BUILD.commit && COMMIT_SHA.test(BUILD.commit) ? ` (${BUILD.commit.slice(0, 7)})` : ''
  return `kioku-ctl ${label}${commit}`
}

export function getCtlHelp(locale: Locale = DEFAULT_LOCALE): string {
  return t(locale, 'cli.ctlHelp')
}

export const CTL_HELP = getCtlHelp(DEFAULT_LOCALE)

function renderOverview(locale: Locale): string {
  if (!process.stdout.isTTY) return getCtlHelp(locale)
  const ver = versionLabel(BUILD.version)
  const rows = Object.entries(COMMANDS).map(([name, info]): [string, string] => [
    name,
    t(locale, info.descriptionKey),
  ])
  return renderStrataBox(
    t(locale, 'cli.ctlBoxTitle'),
    [
      t(locale, 'cli.ctlUsage'),
      { divider: true },
      ...formatRows(rows, { stream: process.stdout }),
      { divider: true },
      dim(t(locale, 'cli.ctlSubcommandHelpHint'), process.stdout),
    ],
    { stream: process.stdout, badge: ver },
  )
}

export async function runCtl(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let locale: Locale
  let cleanedArgv: string[]
  try {
    const extracted = extractLocaleOption(argv, env)
    locale = extracted.locale
    cleanedArgv = extracted.args
  } catch (err) {
    if (err instanceof UsageError) {
      const fallback = detectCliEnvLocale(env)
      console.error(`${err.message}\n\n${getCtlHelp(fallback)}`)
      return 2
    }
    throw err
  }

  const [sub, ...rest] = cleanedArgv
  if (!sub || sub === '-h' || sub === '--help') {
    console.log(renderOverview(locale))
    return 0
  }
  if (sub === '-v' || sub === '--version') {
    console.log(versionText())
    return 0
  }
  if (sub === 'help') {
    if (!rest.length) {
      console.log(renderOverview(locale))
      return 0
    }
    const target = rest[0]!
    if (!Object.hasOwn(COMMANDS, target)) {
      console.error(
        `${t(locale, 'cli.ctlUnknownSubcommand', { sub: target })}\n\n${getCtlHelp(locale)}`,
      )
      return 2
    }
    return COMMANDS[target]!.run(['--help'], locale, env)
  }
  if (!Object.hasOwn(COMMANDS, sub)) {
    console.error(`${t(locale, 'cli.ctlUnknownSubcommand', { sub })}\n\n${getCtlHelp(locale)}`)
    return 2
  }
  return COMMANDS[sub]!.run(rest, locale, env)
}

if (isMainModule(import.meta.url)) {
  void runCtl(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}
