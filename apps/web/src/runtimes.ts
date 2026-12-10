import { RUNTIME_FAMILIES, type RuntimeFamily } from '@kioku/contracts'

import { t, type WebMessageKey } from './i18n'

const STATIC_RUNTIME_NAMES: Partial<Record<RuntimeFamily, string>> = {
  claudecode: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  agy: 'Antigravity',
  opencode: 'OpenCode',
  pi: 'Pi',
  omp: 'Oh My Pi',
  dsh: 'DSH',
  zcode: 'ZCode',
  openclaw: 'OpenClaw',
  hermes: 'Hermes',
  hob: 'Hob',
}

const LOCALIZED_RUNTIME_NAME_KEYS: Partial<Record<RuntimeFamily, WebMessageKey>> = {
  mcp: 'runtime.name.mcp',
  generic: 'runtime.name.generic',
}

export const RUNTIME_NAMES: Record<RuntimeFamily, string> = (() => {
  const target = {} as Record<RuntimeFamily, string>
  for (const family of RUNTIME_FAMILIES) {
    const localizedKey = LOCALIZED_RUNTIME_NAME_KEYS[family]
    Object.defineProperty(target, family, {
      enumerable: true,
      configurable: false,
      get: () => (localizedKey ? t(localizedKey) : STATIC_RUNTIME_NAMES[family]!),
    })
  }
  return target
})()

export function runtimeName(family: string): string {
  return Object.hasOwn(RUNTIME_NAMES, family) ? RUNTIME_NAMES[family as RuntimeFamily] : family
}

export const RUNTIME_OPTIONS = RUNTIME_FAMILIES.map((value) => ({
  value,
  get label() {
    return RUNTIME_NAMES[value]
  },
}))
