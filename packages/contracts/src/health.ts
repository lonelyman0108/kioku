import { z } from 'zod'

import { DEFAULT_LOCALE, type Locale } from './i18n'

export const API_GENERATION = 3 as const

export const HealthResponse = z.object({
  status: z.literal('ok'),
  version: z.string(),
  api: z.literal(API_GENERATION),
})
export type HealthResponse = z.infer<typeof HealthResponse>

export const UnavailableHealthResponse = z.object({
  status: z.literal('unavailable'),
  version: z.string(),
  api: z.literal(API_GENERATION),
  database: z.enum(['unavailable', 'failed']),
})
export type UnavailableHealthResponse = z.infer<typeof UnavailableHealthResponse>

export const ErrorResponse = z.object({
  error: z.string(),
  code: z.string().optional(),
})
export type ErrorResponse = z.infer<typeof ErrorResponse>

// 提交的 sha（短的或完整的）
export const COMMIT_SHA = /^[0-9a-f]{7,40}$/i

// 语义化版本号：X.Y.Z，可选预发布后缀与构建元数据，前面可带 v
const SEMVER_VERSION =
  /^v?(\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[0-9A-Za-z][\w.-]*)?(?:\+[0-9A-Za-z][\w.-]*)?)$/

// git describe 输出格式：<base>-<ahead>-g<sha>[-dirty]
const GIT_DESCRIBE = /^(.+?)-(\d+)-g([0-9a-f]{7,40})(-dirty)?$/i

// 带 -dirty 后缀的版本字符串
const DIRTY_SUFFIX = /^(.+)-dirty$/i

export type VersionBadgeTone = 'warn' | 'neutral'

export interface VersionDisplay {
  primary: string
  badge: string | null
  badgeTone: VersionBadgeTone | null
  fullVersion: string
  shortCommit: string | null
}

// 正式版的版本号：X.Y.Z，前面可带 v；其余返回 null
export function releaseVersion(version: string): [number, number, number] | null {
  const match = /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/.exec(version.trim())
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

// 给人看的版本号：语义化版本（含预发布与构建后缀）前面补 v，其余原样
export function versionLabel(version: string): string {
  const trimmed = version.trim()
  const match = SEMVER_VERSION.exec(trimmed)
  return match ? `v${match[1]}` : trimmed
}

function normalizeCommit(commit?: string | null): string | null {
  const trimmed = commit?.trim()
  return trimmed && COMMIT_SHA.test(trimmed) ? trimmed.toLowerCase() : null
}

// 解析构建版本与提交信息，供窄左轨紧凑标与构建详情弹层复用
export function parseVersionDisplay(version: string, commit?: string | null): VersionDisplay {
  const raw = version.trim()
  const normalizedCommit = normalizeCommit(commit)
  const explicitShortCommit = normalizedCommit ? normalizedCommit.slice(0, 7) : null

  if (!raw) {
    return {
      primary: '',
      badge: null,
      badgeTone: null,
      fullVersion: '',
      shortCommit: explicitShortCommit,
    }
  }

  const fullVersion = versionLabel(raw)

  const describe = GIT_DESCRIBE.exec(raw)
  if (describe) {
    const base = describe[1]!
    const describedSha = describe[3]!.slice(0, 7).toLowerCase()
    const isDirty = Boolean(describe[4])
    return {
      primary: versionLabel(base),
      badge: isDirty ? 'dirty' : 'dev',
      badgeTone: isDirty ? 'warn' : 'neutral',
      fullVersion,
      shortCommit: explicitShortCommit ?? describedSha,
    }
  }

  const dirty = DIRTY_SUFFIX.exec(raw)
  if (dirty) {
    const base = dirty[1]!
    const isBareSha = COMMIT_SHA.test(base)
    const primary = isBareSha ? base.slice(0, 7).toLowerCase() : versionLabel(base)
    return {
      primary,
      badge: 'dirty',
      badgeTone: 'warn',
      fullVersion,
      shortCommit: explicitShortCommit ?? (isBareSha ? primary : null),
    }
  }

  if (raw.toLowerCase() === 'edge') {
    return {
      primary: 'edge',
      badge: explicitShortCommit,
      badgeTone: explicitShortCommit ? 'neutral' : null,
      fullVersion: 'edge',
      shortCommit: explicitShortCommit,
    }
  }

  if (COMMIT_SHA.test(raw)) {
    const shortSha = raw.slice(0, 7).toLowerCase()
    return {
      primary: shortSha,
      badge: null,
      badgeTone: null,
      fullVersion: raw,
      shortCommit: explicitShortCommit ?? shortSha,
    }
  }

  return {
    primary: fullVersion,
    badge: null,
    badgeTone: null,
    fullVersion,
    shortCommit: explicitShortCommit,
  }
}

export function formatBuildInfoText(
  info: {
    version: string
    commit?: string | null | undefined
    builtAt?: string | null | undefined
  },
  locale: Locale = DEFAULT_LOCALE,
): string {
  const display = parseVersionDisplay(info.version, info.commit)
  const lines = [display.fullVersion ? `Kioku ${display.fullVersion}` : 'Kioku']
  const commit = normalizeCommit(info.commit) ?? display.shortCommit
  if (commit) {
    lines.push(locale === 'en' ? `Commit: ${commit}` : `提交：${commit}`)
  }
  const builtAt = info.builtAt?.trim()
  if (builtAt) {
    lines.push(
      locale === 'en'
        ? `Built: ${builtAt}`
        : locale === 'zh-TW'
          ? `建置時間：${builtAt}`
          : `构建时间：${builtAt}`,
    )
  }
  return lines.join('\n')
}
