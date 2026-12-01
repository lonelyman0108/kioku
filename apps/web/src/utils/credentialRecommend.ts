import {
  extractCredentialPlaceholders,
  normalizeSlugList,
  type CredentialMeta,
  type DreamSecretWarning,
  type StructuredSecretFinding,
} from '@kioku/contracts'

import { buildLineRanges } from './editorLocate'

export interface CredentialActionRecommendation {
  mode: 'create' | 'update'
  credential?: CredentialMeta
  reason: 'referenced' | 'slug_match' | 'service_match' | 'new'
}

const HEADING_RE = /^ {0,3}(#{2,3})[ \t]+(.+?)[ \t]*#*$/
const RECOMMENDATION_THRESHOLD = 60
const SHARED_PLAIN_FIELDS = new Set(['url', 'host', 'endpoint', 'database', 'port', 'username'])

const GENERIC_TOKENS = new Set(
  (
    'api db database pg postgres postgresql mysql mariadb redis mongo mongodb amqp ssh login ' +
    'account cred credential credentials service secret key keys token pass password pwd auth ' +
    'admin root user username prod production dev development staging stage test testing local ' +
    'localhost main default primary backup base server host url endpoint port www com org net ' +
    'io cn internal example http https panel console portal private public access client ' +
    '凭据 凭证 密钥 金钥 密码 账号 账户 登录 令牌 服务 数据库 主库 连接 后台 管理 地址 生产 测试 默认 通用 接口 认证 访问 配置 记录 环境'
  ).split(' '),
)

const ZH_GENERIC_SUFFIX_RE =
  /(?:凭据|凭证|密钥|金钥|密码|账号|账户|登录|令牌|服务|数据库|连接|后台|管理|地址|配置|记录|信息|入口|系统)+$/g

const normalizeHeading = (raw: string | undefined) =>
  raw
    ? raw
        .replace(/^#{1,6}\s*/, '')
        .trim()
        .toLowerCase()
    : ''

const tokenizeSlug = (slug: string) =>
  slug
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/i)
    .filter((tok) => tok.length >= 2 && !/^\d+$/.test(tok) && !GENERIC_TOKENS.has(tok))

function extractHostTokens(raw: string | undefined): string[] {
  const trimmed = raw?.trim() ?? ''
  if (!trimmed) return []
  let host = trimmed
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) host = new URL(trimmed).hostname
  } catch {
    host = trimmed
  }
  // 跳过纯 IPv4/IPv6 地址，避免把内网网段数字误作服务标识
  if (/^\d+(?:\.\d+){3}$/.test(host) || host.includes(':')) return []
  return host
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter((tok) => tok.length >= 2 && !/^\d+$/.test(tok) && !GENERIC_TOKENS.has(tok))
}

function tokenizeText(raw: string | undefined): string[] {
  if (!raw) return []
  const cleaned = raw.replace(/\{\{cred:[^}]+\}\}/gi, ' ').replace(/\[\[[^\]]+\]\]/g, ' ')
  const tokens = new Set<string>()
  for (const part of cleaned.split(/[^a-z0-9\u4e00-\u9fff]+/i)) {
    const lower = part.toLowerCase().trim()
    if (!lower || /^\d+$/.test(lower)) continue
    if (/^[\u4e00-\u9fff]+$/.test(lower)) {
      const stripped = lower.replace(ZH_GENERIC_SUFFIX_RE, '')
      if (lower.length >= 2 && !GENERIC_TOKENS.has(lower)) tokens.add(lower)
      if (stripped.length >= 2 && !GENERIC_TOKENS.has(stripped)) tokens.add(stripped)
      continue
    }
    if (lower.length >= 2 && !GENERIC_TOKENS.has(lower)) tokens.add(lower)
  }
  return [...tokens]
}

function findNearbyReferencedSlugs(
  sourceContent: string,
  lineStart: number | null,
  lineEnd: number | null,
): Set<string> {
  const result = new Set<string>()
  if (!sourceContent.includes('{{cred:')) return result
  const placeholders = extractCredentialPlaceholders(sourceContent)
  if (!placeholders.length) return result

  const lines = buildLineRanges(sourceContent)
  const headingsByLine: string[] = []
  let currentHeading = ''
  for (const info of lines) {
    const m = HEADING_RE.exec(info.text)
    if (m?.[2]) currentHeading = normalizeHeading(m[2])
    headingsByLine.push(currentHeading)
  }
  const lineAtOffset = (offset: number) =>
    lines.find((l, i) => offset <= l.end || i === lines.length - 1)?.line ?? 1
  const targetHeading = lineStart !== null ? (headingsByLine[Math.max(0, lineStart - 1)] ?? '') : ''

  for (const ph of placeholders) {
    if (lineStart === null) {
      result.add(ph.slug.toLowerCase())
      continue
    }
    const phLine = lineAtOffset(ph.start)
    const phHeading = headingsByLine[Math.max(0, phLine - 1)] ?? ''
    if (targetHeading && phHeading && phHeading !== targetHeading) continue
    const sameSection = Boolean(targetHeading && phHeading === targetHeading)
    const withinWindow = phLine >= lineStart - 10 && phLine <= (lineEnd ?? lineStart) + 10
    if (sameSection || withinWindow) result.add(ph.slug.toLowerCase())
  }
  return result
}

function matchesSlugStem(suggestedSlug: string, candSlug: string): boolean {
  if (!suggestedSlug || !candSlug) return false
  if (suggestedSlug === candSlug) return true
  const sugTokens = tokenizeSlug(suggestedSlug)
  const candTokens = tokenizeSlug(candSlug)
  if (!sugTokens.length || !candTokens.length) return false
  if (sugTokens.join('-') === candTokens.join('-')) return true
  return (
    (sugTokens.length === 1 && sugTokens[0]!.length >= 3 && candTokens.includes(sugTokens[0]!)) ||
    (candTokens.length === 1 && candTokens[0]!.length >= 3 && sugTokens.includes(candTokens[0]!))
  )
}

export function recommendCredentialAction(params: {
  finding: StructuredSecretFinding | null
  warning?: DreamSecretWarning | null
  sourceContent: string
  sourceTitle?: string
  sourceRealms?: readonly string[]
  existingCredentials: readonly CredentialMeta[]
}): CredentialActionRecommendation {
  const { finding, warning, sourceContent, sourceTitle, existingCredentials } = params
  if (!existingCredentials.length) return { mode: 'create', reason: 'new' }

  const suggestedSlug = (finding?.suggestedSlug ?? warning?.suggestedSlug ?? '')
    .trim()
    .toLowerCase()
  const lineStart = finding?.lineStart ?? warning?.lineStart ?? null
  const lineEnd = finding?.lineEnd ?? warning?.lineEnd ?? lineStart
  const sourceRealms = normalizeSlugList(params.sourceRealms ?? [])
  const extractedFields = new Set(
    [
      ...Object.keys(finding?.fields ?? {}),
      ...(finding ? [] : (warning?.suggestedFields ?? [])),
    ].map((f) => f.toLowerCase()),
  )

  const nearbyRefs = findNearbyReferencedSlugs(sourceContent, lineStart, lineEnd)
  // 仅从本次发现自身的标识与主机提取服务词，防止同章节已转换的其他服务占位符误抢推荐
  const ownServiceTokens = new Set<string>([
    ...tokenizeSlug(suggestedSlug),
    ...extractHostTokens(finding?.fields.host),
    ...extractHostTokens(finding?.fields.url),
    ...extractHostTokens(finding?.fields.endpoint),
    ...tokenizeText(finding?.fields.database),
  ])
  const contextTokens = new Set<string>([
    ...tokenizeText(finding?.location),
    ...tokenizeText(warning?.location),
    ...tokenizeText(warning?.label),
    ...tokenizeText(finding?.label),
    ...tokenizeText(sourceTitle),
    ...ownServiceTokens,
  ])

  let best: {
    credential: CredentialMeta
    reason: 'referenced' | 'slug_match' | 'service_match'
    score: number
    baseScore: number
    sameRealm: boolean
  } | null = null

  for (const cand of existingCredentials) {
    let sameRealm = false
    if (sourceRealms.length > 0 && cand.allowedRealms !== null) {
      if (!cand.allowedRealms.some((r) => sourceRealms.includes(r))) continue
      sameRealm = true
    }

    const candSlug = cand.slug.toLowerCase()
    const candTokens = new Set<string>([
      ...tokenizeSlug(candSlug),
      ...tokenizeText(cand.label),
      ...tokenizeText(cand.description ?? undefined),
    ])
    const conflictsWithOwnService =
      ownServiceTokens.size > 0 &&
      candTokens.size > 0 &&
      ![...ownServiceTokens].some((tok) => candTokens.has(tok))

    let baseScore = 0
    let reason: 'referenced' | 'slug_match' | 'service_match' | null = null

    if (nearbyRefs.has(candSlug) && !conflictsWithOwnService) {
      baseScore = 100
      reason = 'referenced'
    } else if (matchesSlugStem(suggestedSlug, candSlug)) {
      baseScore = 75
      reason = 'slug_match'
    } else if (contextTokens.size > 0) {
      const shared = [...candTokens].filter((t) => contextTokens.has(t))
      const strong =
        shared.some((t) => (/^[\u4e00-\u9fff]+$/.test(t) ? t.length >= 2 : t.length >= 3)) ||
        shared.length >= 2
      if (strong) {
        baseScore = 55 + (shared.length >= 2 ? 10 : 0)
        reason = 'service_match'
      }
    }

    if (!reason || baseScore === 0) continue

    const existingFieldSet = new Set(cand.fieldMeta.map((f) => f.name.toLowerCase()))
    const hasNewField = [...extractedFields].some((name) => !existingFieldSet.has(name))
    const sharesPlainField = [...extractedFields].some(
      (name) => SHARED_PLAIN_FIELDS.has(name) && existingFieldSet.has(name),
    )
    const totalScore =
      baseScore + (hasNewField ? 15 : 0) + (sharesPlainField ? 10 : 0) + (sameRealm ? 10 : 0)
    if (totalScore < RECOMMENDATION_THRESHOLD) continue

    if (
      !best ||
      totalScore > best.score ||
      (totalScore === best.score && baseScore > best.baseScore) ||
      (totalScore === best.score && baseScore === best.baseScore && sameRealm && !best.sameRealm) ||
      (totalScore === best.score &&
        baseScore === best.baseScore &&
        sameRealm === best.sameRealm &&
        cand.updatedAt > best.credential.updatedAt)
    ) {
      best = { credential: cand, reason, score: totalScore, baseScore, sameRealm }
    }
  }

  return best
    ? { mode: 'update', credential: best.credential, reason: best.reason }
    : { mode: 'create', reason: 'new' }
}
