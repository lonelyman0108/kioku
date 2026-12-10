import { DEFAULT_LOCALE, type EntryActorMeta, type Locale } from '@kioku/contracts'
import { inArray } from 'drizzle-orm'

import type { Db, Tx } from '../db/client'
import { apiKeys } from '../db/schema'
import { t } from '../i18n'

const STATIC_RUNTIME_DISPLAY: Record<string, string> = {
  claudecode: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  agy: 'Antigravity',
  openclaw: 'OpenClaw',
  hermes: 'Hermes',
  hob: 'Hob',
  opencode: 'OpenCode',
  pi: 'Pi',
  omp: 'Oh My Pi',
  dsh: 'DSH',
  zcode: 'ZCode',
}

export function runtimeDisplayName(
  family: string | null | undefined,
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (!family) return t(locale, 'actor.accessKey')
  if (family === 'mcp') return t(locale, 'actor.runtimeMcp')
  if (family === 'generic') return t(locale, 'actor.runtimeGeneric')
  return STATIC_RUNTIME_DISPLAY[family] ?? family
}

export function resolveStaticActorMeta(
  actor: string,
  locale: Locale = DEFAULT_LOCALE,
): EntryActorMeta | null {
  if (actor === 'console')
    return { kind: 'console', label: t(locale, 'actor.console'), runtimeFamily: null }
  if (actor === 'tidy:single')
    return { kind: 'console', label: t(locale, 'actor.singleTidy'), runtimeFamily: null }
  if (actor === 'dream')
    return { kind: 'dream', label: t(locale, 'actor.dream'), runtimeFamily: null }
  if (actor === 'extraction')
    return { kind: 'extraction', label: t(locale, 'actor.extraction'), runtimeFamily: null }
  if (actor === 'capture')
    return { kind: 'capture', label: t(locale, 'actor.capture'), runtimeFamily: null }
  if (actor === 'hygiene:sweep')
    return { kind: 'system', label: t(locale, 'actor.hygieneSweep'), runtimeFamily: null }
  if (actor === 'import:lore')
    return { kind: 'system', label: t(locale, 'actor.importLore'), runtimeFamily: null }
  if (actor === 'import:kioku')
    return { kind: 'system', label: t(locale, 'actor.importKioku'), runtimeFamily: null }
  return null
}

export interface ResolveActorMetaOptions {
  // 终端密钥视角下脱敏其他密钥的名称，仅保留当前密钥自身名称与其他密钥的客户端家族
  ownKeyPrefix?: string | null | undefined
  redactOtherKeyNames?: boolean | undefined
  locale?: Locale | undefined
}

// 批量解析历史记录里的操作来源，向界面与 MCP 输出可读多语标识（不裸露内部 key: 前缀）
export async function resolveActorMetaMap(
  db: Db | Tx,
  actors: readonly string[],
  options: ResolveActorMetaOptions = {},
): Promise<Map<string, EntryActorMeta>> {
  const locale = options.locale ?? DEFAULT_LOCALE
  const result = new Map<string, EntryActorMeta>()
  const prefixes = new Set<string>()

  for (const actor of actors) {
    if (result.has(actor)) continue
    const staticMeta = resolveStaticActorMeta(actor, locale)
    if (staticMeta) {
      result.set(actor, staticMeta)
    } else if (actor.startsWith('key:')) {
      const prefix = actor.slice('key:'.length).trim()
      if (prefix) prefixes.add(prefix)
    } else {
      result.set(actor, { kind: 'system', label: t(locale, 'actor.system'), runtimeFamily: null })
    }
  }

  if (prefixes.size) {
    const rows = await db
      .select({
        prefix: apiKeys.prefix,
        name: apiKeys.name,
        runtimeFamily: apiKeys.runtimeFamily,
      })
      .from(apiKeys)
      .where(inArray(apiKeys.prefix, [...prefixes]))
    const byPrefix = new Map(rows.map((r) => [r.prefix, r]))
    for (const prefix of prefixes) {
      const actor = `key:${prefix}`
      const hit = byPrefix.get(prefix)
      if (hit) {
        const runtimeLabel = runtimeDisplayName(hit.runtimeFamily, locale)
        const allowName = !options.redactOtherKeyNames || prefix === options.ownKeyPrefix
        const namePart = allowName ? hit.name.trim() : ''
        const label =
          namePart && namePart.toLowerCase() !== runtimeLabel.toLowerCase()
            ? t(locale, 'actor.agentWithName', { runtime: runtimeLabel, name: namePart })
            : t(locale, 'actor.agentWithoutName', { runtime: runtimeLabel })
        result.set(actor, { kind: 'agent', label, runtimeFamily: hit.runtimeFamily })
      } else {
        result.set(actor, {
          kind: 'agent',
          label: t(locale, 'actor.agentUnknownKey'),
          runtimeFamily: null,
        })
      }
    }
  }

  return result
}
