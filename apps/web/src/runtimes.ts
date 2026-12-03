import { RUNTIME_FAMILIES, type RuntimeFamily } from '@kioku/contracts'

import { t, type WebMessageKey } from './i18n'

const STATIC_RUNTIME_NAMES: Partial<Record<RuntimeFamily, string>> = {
  claudecode: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  agy: 'Antigravity',
  opencode: 'OpenCode',
  pi: 'Pi',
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

const RUNTIME_HINT_KEYS: Record<RuntimeFamily, WebMessageKey> = {
  claudecode: 'runtime.hint.cliHooks',
  codex: 'runtime.hint.cliHooks',
  gemini: 'runtime.hint.cliHooks',
  agy: 'runtime.hint.cliHooks',
  opencode: 'runtime.hint.processExt',
  pi: 'runtime.hint.processExt',
  dsh: 'runtime.hint.cordisPlugin',
  zcode: 'runtime.hint.cliHooks',
  openclaw: 'runtime.hint.memoryPlugin',
  hermes: 'runtime.hint.memoryPlugin',
  hob: 'runtime.hint.memoryPlugin',
  mcp: 'runtime.hint.standardMcp',
  generic: 'runtime.hint.generic',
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

export const RUNTIME_HINTS: Record<RuntimeFamily, string> = (() => {
  const target = {} as Record<RuntimeFamily, string>
  for (const family of RUNTIME_FAMILIES) {
    const hintKey = RUNTIME_HINT_KEYS[family]
    Object.defineProperty(target, family, {
      enumerable: true,
      configurable: false,
      get: () => t(hintKey),
    })
  }
  return target
})()

export function runtimeName(family: string): string {
  return Object.hasOwn(RUNTIME_NAMES, family) ? RUNTIME_NAMES[family as RuntimeFamily] : family
}

export function runtimeHint(family: string): string {
  return Object.hasOwn(RUNTIME_HINTS, family) ? RUNTIME_HINTS[family as RuntimeFamily] : ''
}

export const RUNTIME_OPTIONS = RUNTIME_FAMILIES.map((value) => ({
  value,
  get label() {
    return RUNTIME_NAMES[value]
  },
  get hint() {
    return RUNTIME_HINTS[value]
  },
}))
