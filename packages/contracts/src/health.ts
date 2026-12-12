import { z } from 'zod'

import { DEFAULT_LOCALE, LOCALE_NATIVE_NAMES, LocaleSchema, type Locale } from './i18n'

export const API_GENERATION = 3 as const

export const HealthResponse = z.object({
  status: z.literal('ok'),
  version: z.string(),
  commit: z.string().nullable().optional(),
  builtAt: z.string().nullable().optional(),
  api: z.literal(API_GENERATION),
})
export type HealthResponse = z.infer<typeof HealthResponse>

export const UnavailableHealthResponse = z.object({
  status: z.literal('unavailable'),
  version: z.string(),
  commit: z.string().nullable().optional(),
  builtAt: z.string().nullable().optional(),
  api: z.literal(API_GENERATION),
  database: z.enum(['unavailable', 'failed']),
})
export type UnavailableHealthResponse = z.infer<typeof UnavailableHealthResponse>

export const SYSTEM_LOG_LEVELS = ['debug', 'info', 'warn', 'error', 'silent'] as const
export const SystemLogLevelSchema = z.enum(SYSTEM_LOG_LEVELS)
export type SystemLogLevel = z.infer<typeof SystemLogLevelSchema>

export const SystemExtensionInfo = z.object({
  name: z.string(),
  installed: z.boolean(),
  version: z.string().nullable(),
})
export type SystemExtensionInfo = z.infer<typeof SystemExtensionInfo>

export const UPDATE_CHANNELS = ['stable', 'edge', 'dev'] as const
export const UpdateChannelSchema = z.enum(UPDATE_CHANNELS)
export type UpdateChannel = z.infer<typeof UpdateChannelSchema>

export const UPDATE_CHECK_STATUSES = [
  'up_to_date',
  'update_available',
  'ahead',
  'uncomparable',
  'error',
] as const
export const UpdateCheckStatusSchema = z.enum(UPDATE_CHECK_STATUSES)
export type UpdateCheckStatus = z.infer<typeof UpdateCheckStatusSchema>

export const UPDATE_CHECK_ERROR_CODES = [
  'timeout',
  'rate_limited',
  'network_error',
  'invalid_response',
] as const
export const UpdateCheckErrorCodeSchema = z.enum(UPDATE_CHECK_ERROR_CODES)
export type UpdateCheckErrorCode = z.infer<typeof UpdateCheckErrorCodeSchema>

export const UpdateCheckResult = z.object({
  channel: UpdateChannelSchema,
  status: UpdateCheckStatusSchema,
  latestVersion: z.string().nullable(),
  latestCommit: z.string().nullable(),
  aheadBy: z.number().int().positive().nullable(),
  releaseUrl: z.string().nullable(),
  compareUrl: z.string().nullable(),
  publishedAt: z.string().nullable(),
  checkedAt: z.string(),
  errorCode: UpdateCheckErrorCodeSchema.nullable(),
})
export type UpdateCheckResult = z.infer<typeof UpdateCheckResult>

export const SystemUpdateCheckState = z.object({
  channel: UpdateChannelSchema,
  autoCheckEnabled: z.boolean(),
  lastResult: UpdateCheckResult.nullable(),
  stale: z.boolean(),
})
export type SystemUpdateCheckState = z.infer<typeof SystemUpdateCheckState>

export const CheckUpdateRequest = z.object({
  force: z.boolean().optional(),
})
export type CheckUpdateRequest = z.infer<typeof CheckUpdateRequest>

export const UpdateCheckPreferenceRequest = z.object({
  enabled: z.boolean(),
})
export type UpdateCheckPreferenceRequest = z.infer<typeof UpdateCheckPreferenceRequest>

export const UpdateCheckPreferenceResponse = z.object({
  autoCheckEnabled: z.boolean(),
})
export type UpdateCheckPreferenceResponse = z.infer<typeof UpdateCheckPreferenceResponse>

export const SystemInfoResponse = z.object({
  build: z.object({
    version: z.string(),
    commit: z.string().nullable(),
    builtAt: z.string().nullable(),
    api: z.literal(API_GENERATION),
  }),
  runtime: z.object({
    nodeVersion: z.string(),
    uptimeSeconds: z.number().int().nonnegative(),
    logLevel: SystemLogLevelSchema,
    locale: LocaleSchema,
  }),
  database: z.object({
    version: z.string().nullable(),
    sizeBytes: z.number().int().nonnegative().nullable(),
    extensions: z.array(SystemExtensionInfo),
  }),
  masterKey: z.object({
    configured: z.boolean(),
    keyId: z.string().nullable(),
  }),
  counts: z.object({
    entries: z.number().int().nonnegative(),
    episodes: z.number().int().nonnegative(),
    credentials: z.number().int().nonnegative(),
  }),
  updateCheck: SystemUpdateCheckState,
})
export type SystemInfoResponse = z.infer<typeof SystemInfoResponse>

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
export type VersionNonReleaseTag = 'dev' | 'edge' | 'dirty'

export interface VersionDisplay {
  primary: string
  badge: string | null
  badgeTone: VersionBadgeTone | null
  aheadCount: number | null
  nonReleaseTag: VersionNonReleaseTag | null
  fullVersion: string
  shortCommit: string | null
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

// 解析构建版本与提交信息，供顶栏非正式版微标、菜单入口与关于页复用
export function parseVersionDisplay(version: string, commit?: string | null): VersionDisplay {
  const raw = version.trim()
  const normalizedCommit = normalizeCommit(commit)
  const explicitShortCommit = normalizedCommit ? normalizedCommit.slice(0, 7) : null

  if (!raw) {
    return {
      primary: '',
      badge: null,
      badgeTone: null,
      aheadCount: null,
      nonReleaseTag: null,
      fullVersion: '',
      shortCommit: explicitShortCommit,
    }
  }

  const fullVersion = versionLabel(raw)

  const describe = GIT_DESCRIBE.exec(raw)
  if (describe) {
    const base = describe[1]!
    const ahead = Number(describe[2]!)
    const describedSha = describe[3]!.slice(0, 7).toLowerCase()
    const isDirty = Boolean(describe[4])
    return {
      primary: versionLabel(base),
      badge: isDirty ? 'dirty' : 'dev',
      badgeTone: isDirty ? 'warn' : 'neutral',
      aheadCount: Number.isFinite(ahead) ? ahead : null,
      nonReleaseTag: isDirty ? 'dirty' : 'dev',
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
      aheadCount: null,
      nonReleaseTag: 'dirty',
      fullVersion,
      shortCommit: explicitShortCommit ?? (isBareSha ? primary : null),
    }
  }

  if (raw.toLowerCase() === 'edge') {
    return {
      primary: 'edge',
      badge: explicitShortCommit,
      badgeTone: explicitShortCommit ? 'neutral' : null,
      aheadCount: null,
      nonReleaseTag: 'edge',
      fullVersion: 'edge',
      shortCommit: explicitShortCommit,
    }
  }

  if (raw.toLowerCase() === 'dev') {
    return {
      primary: 'dev',
      badge: null,
      badgeTone: null,
      aheadCount: null,
      nonReleaseTag: 'dev',
      fullVersion: 'dev',
      shortCommit: explicitShortCommit,
    }
  }

  if (COMMIT_SHA.test(raw)) {
    const shortSha = raw.slice(0, 7).toLowerCase()
    return {
      primary: shortSha,
      badge: null,
      badgeTone: null,
      aheadCount: null,
      nonReleaseTag: 'dev',
      fullVersion: raw,
      shortCommit: explicitShortCommit ?? shortSha,
    }
  }

  return {
    primary: fullVersion,
    badge: null,
    badgeTone: null,
    aheadCount: null,
    nonReleaseTag: null,
    fullVersion,
    shortCommit: explicitShortCommit,
  }
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB'] as const
  let value = bytes / 1024
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx++
  }
  if (value >= 1023.5 && idx < units.length - 1) {
    value /= 1024
    idx++
  }
  const fixed = value >= 100 ? value.toFixed(0) : value.toFixed(1).replace(/\.0$/, '')
  return `${fixed} ${units[idx]}`
}

export function extensionDisplayName(name: string): string {
  return name === 'vector' ? 'pgvector' : name
}

export function resolveUpdateChannel(version: string): UpdateChannel {
  const display = parseVersionDisplay(version)
  if (display.nonReleaseTag === 'edge') return 'edge'
  if (display.nonReleaseTag === 'dev' || display.nonReleaseTag === 'dirty') return 'dev'
  return parseSemver(display.primary) ? 'stable' : 'dev'
}

interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: readonly string[]
}

const STRICT_SEMVER =
  /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const DIGITS_ONLY = /^\d+$/

export function parseSemver(version: string): ParsedSemver | null {
  const m = STRICT_SEMVER.exec(version.trim())
  if (!m) return null
  const major = Number(m[1])
  const minor = Number(m[2])
  const patch = Number(m[3])
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null
  }
  const prerelease = m[4] ? m[4].split('.') : []
  return { major, minor, patch, prerelease }
}

export function compareSemver(a: ParsedSemver, b: ParsedSemver): -1 | 0 | 1 {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const len = Math.max(a.prerelease.length, b.prerelease.length)
  for (let i = 0; i < len; i++) {
    const left = a.prerelease[i]
    const right = b.prerelease[i]
    if (left === undefined) return -1
    if (right === undefined) return 1
    if (left === right) continue
    const leftNum = DIGITS_ONLY.test(left)
    const rightNum = DIGITS_ONLY.test(right)
    if (leftNum && rightNum) {
      const leftBig = BigInt(left)
      const rightBig = BigInt(right)
      if (leftBig !== rightBig) return leftBig < rightBig ? -1 : 1
      continue
    }
    if (leftNum !== rightNum) return leftNum ? -1 : 1
    return left < right ? -1 : 1
  }
  return 0
}

export function compareStableVersion(
  currentVersion: string,
  latestReleaseVersion: string,
): Exclude<UpdateCheckStatus, 'error'> {
  const latest = parseSemver(latestReleaseVersion)
  if (!latest) return 'uncomparable'
  const display = parseVersionDisplay(currentVersion)
  const current = parseSemver(display.primary)
  if (!current) return 'uncomparable'
  const cmp = compareSemver(current, latest)
  if (cmp < 0) return 'update_available'
  if (cmp > 0) return 'ahead'
  // git describe 带 ahead > 0 表示当前提交领先该正式版标签
  if (display.aheadCount !== null && display.aheadCount > 0) return 'ahead'
  return 'up_to_date'
}

export function commitsMatch(
  currentCommit: string | null | undefined,
  remoteCommit: string,
): boolean {
  const cur = normalizeCommit(currentCommit)
  const rem = normalizeCommit(remoteCommit)
  if (!cur || !rem) return false
  return cur === rem || cur.startsWith(rem) || rem.startsWith(cur)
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

export function formatDiagnosticInfoText(
  info: SystemInfoResponse,
  locale: Locale = DEFAULT_LOCALE,
): string {
  const display = parseVersionDisplay(info.build.version, info.build.commit)
  const versionPart = display.fullVersion ? `Kioku ${display.fullVersion}` : 'Kioku'
  const lines = [`${versionPart} (API v${info.build.api})`]

  const commit = normalizeCommit(info.build.commit) ?? display.shortCommit
  if (commit) {
    lines.push(locale === 'en' ? `Commit: ${commit}` : `提交：${commit}`)
  }
  const builtAt = info.build.builtAt?.trim()
  if (builtAt) {
    lines.push(
      locale === 'en'
        ? `Built: ${builtAt}`
        : locale === 'zh-TW'
          ? `建置時間：${builtAt}`
          : `构建时间：${builtAt}`,
    )
  }

  lines.push(
    locale === 'en'
      ? `Runtime: Node.js ${info.runtime.nodeVersion}`
      : locale === 'zh-TW'
        ? `執行環境：Node.js ${info.runtime.nodeVersion}`
        : `运行环境：Node.js ${info.runtime.nodeVersion}`,
  )

  const extParts = info.database.extensions.map((ext) => {
    const extName = extensionDisplayName(ext.name)
    if (!ext.installed) {
      const missing = locale === 'en' ? 'missing' : locale === 'zh-TW' ? '未安裝' : '未安装'
      return `${extName} ${missing}`
    }
    return ext.version ? `${extName} ${ext.version}` : extName
  })
  const dbBase = info.database.version
    ? `PostgreSQL ${info.database.version}`
    : locale === 'en'
      ? 'Unknown'
      : '未知'
  const dbText = extParts.length
    ? locale === 'en'
      ? `${dbBase} (${extParts.join(', ')})`
      : `${dbBase}（${extParts.join('、')}）`
    : dbBase
  lines.push(
    locale === 'en'
      ? `Database: ${dbText}`
      : locale === 'zh-TW'
        ? `資料庫：${dbText}`
        : `数据库：${dbText}`,
  )

  if (locale === 'en') {
    const mkStatus = info.masterKey.configured
      ? info.masterKey.keyId
        ? `Configured (${info.masterKey.keyId})`
        : 'Configured'
      : 'Not configured'
    lines.push(`Master key: ${mkStatus}`)
  } else if (locale === 'zh-TW') {
    const mkStatus = info.masterKey.configured
      ? info.masterKey.keyId
        ? `已設定（${info.masterKey.keyId}）`
        : '已設定'
      : '未設定'
    lines.push(`主金鑰：${mkStatus}`)
  } else {
    const mkStatus = info.masterKey.configured
      ? info.masterKey.keyId
        ? `已配置（${info.masterKey.keyId}）`
        : '已配置'
      : '未配置'
    lines.push(`主密钥：${mkStatus}`)
  }

  const localeText = `${LOCALE_NATIVE_NAMES[info.runtime.locale]} (${info.runtime.locale})`
  lines.push(
    locale === 'en'
      ? `Log & locale: ${info.runtime.logLevel} · ${localeText}`
      : locale === 'zh-TW'
        ? `日誌與語言：${info.runtime.logLevel} · ${localeText}`
        : `日志与语言：${info.runtime.logLevel} · ${localeText}`,
  )

  const sizeSuffix =
    info.database.sizeBytes !== null
      ? locale === 'en'
        ? ` (${formatByteSize(info.database.sizeBytes)})`
        : `（${formatByteSize(info.database.sizeBytes)}）`
      : ''
  if (locale === 'en') {
    lines.push(
      `Data: ${info.counts.entries} memories, ${info.counts.episodes} session summaries, ${info.counts.credentials} credentials${sizeSuffix}`,
    )
  } else if (locale === 'zh-TW') {
    lines.push(
      `資料規模：${info.counts.entries} 條正式記憶、${info.counts.episodes} 條會話摘要、${info.counts.credentials} 條憑證${sizeSuffix}`,
    )
  } else {
    lines.push(
      `数据规模：${info.counts.entries} 条正式记忆、${info.counts.episodes} 条会话摘要、${info.counts.credentials} 条凭据${sizeSuffix}`,
    )
  }

  return lines.join('\n')
}
