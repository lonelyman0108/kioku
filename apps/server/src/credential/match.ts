import { isIP } from 'node:net'

import type { CredentialMeta } from '@kioku/contracts'

export const CREDENTIAL_LIST_DEFAULT_LIMIT = 50
export const CREDENTIAL_LIST_MAX_LIMIT = 200

export interface NormalizedEndpoint {
  host: string
  port: number | null
  isIp: boolean
}

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//

// 规范化网址或裸 host:port：主机名小写、去除尾部点、剥除 80/443 默认端口，识别 IPv4/IPv6
export function parseNormalizedEndpoint(raw: string): NormalizedEndpoint | null {
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed)) return null

  const hadScheme = SCHEME_RE.test(trimmed)
  const candidate = hadScheme ? trimmed : `http://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    return null
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/\.+$/, '')
  if (!rawHost) return null

  const bareHost = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost
  const isIp = isIP(bareHost) !== 0

  let port: number | null = parsed.port ? Number(parsed.port) : null
  if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    return null
  }
  if (
    port !== null &&
    ((!hadScheme && (port === 80 || port === 443)) ||
      (parsed.protocol === 'http:' && port === 80) ||
      (parsed.protocol === 'https:' && port === 443))
  ) {
    port = null
  }

  return { host: bareHost, port, isIp }
}

export function extractNormalizedHosts(uris: readonly string[]): string[] {
  const hosts: string[] = []
  const seen = new Set<string>()
  for (const uri of uris) {
    const ep = parseNormalizedEndpoint(uri)
    if (!ep || seen.has(ep.host)) continue
    seen.add(ep.host)
    hosts.push(ep.host)
  }
  return hosts
}

// 三档 URL 匹配：
// Tier 1: host 与 port 完全一致
// Tier 2: host 完全一致（查询指定端口时仅接受无端口条目，不混入其他显式端口；查询无端口时接受该主机全部端口）
// Tier 3: 仅域名（排除 IP 与 localhost），已存 host 是查询 host 的点号边界父域（不做截后两段归并）
export function matchUrlEndpoints(
  query: NormalizedEndpoint,
  stored: NormalizedEndpoint,
): 1 | 2 | 3 | null {
  if (query.host === stored.host) {
    if (query.port === stored.port) return 1
    if (query.port === null || stored.port === null) return 2
    return null
  }

  if (query.isIp || stored.isIp) return null
  if (query.host === 'localhost' || stored.host === 'localhost') return null
  if (!stored.host.includes('.')) return null
  if (query.port !== null && stored.port !== null && query.port !== stored.port) return null

  if (query.host.endsWith(`.${stored.host}`)) return 3
  return null
}

function bestUrlTierForCredential(
  queryEp: NormalizedEndpoint | null,
  rawQueryLower: string,
  cred: CredentialMeta,
): 1 | 2 | 3 | null {
  if (!cred.uris.length) return null
  if (!queryEp) {
    return cred.uris.some((uri) => uri.toLowerCase().includes(rawQueryLower)) ? 3 : null
  }
  let best: 1 | 2 | 3 | null = null
  for (const uri of cred.uris) {
    const storedEp = parseNormalizedEndpoint(uri)
    if (!storedEp) continue
    const tier = matchUrlEndpoints(queryEp, storedEp)
    if (tier !== null && (best === null || tier < best)) {
      best = tier
      if (best === 1) return 1
    }
  }
  return best
}

// 四档关键词匹配（按空格分词、大小写不敏感，全部词项均须命中）：
// Tier 1: slug 精确命中
// Tier 2: label 精确或前缀命中
// Tier 3: uris 或 username 子串命中
// Tier 4: description / tags / slug / label 其余子串命中
export function matchQueryTier(query: string, cred: CredentialMeta): 1 | 2 | 3 | 4 | null {
  const full = query.trim().toLowerCase()
  if (!full) return null
  const tokens = full.split(/\s+/).filter(Boolean)
  if (!tokens.length) return null

  const slug = cred.slug.toLowerCase()
  const label = cred.label.toLowerCase()
  const uris = cred.uris.map((u) => u.toLowerCase())
  const username = (cred.username ?? '').toLowerCase()
  const description = (cred.description ?? '').toLowerCase()
  const tags = cred.tags.map((tg) => tg.toLowerCase())

  let bestTokenTier: 1 | 2 | 3 | 4 = 4
  for (const token of tokens) {
    let tier: 1 | 2 | 3 | 4 | null = null
    if (slug === token) {
      tier = 1
    } else if (label === token || (token.length >= 2 && label.startsWith(token))) {
      tier = 2
    } else if (
      uris.some((u) => u.includes(token)) ||
      (username !== '' && username.includes(token))
    ) {
      tier = 3
    } else if (
      slug.includes(token) ||
      label.includes(token) ||
      description.includes(token) ||
      tags.some((tg) => tg.includes(token))
    ) {
      tier = 4
    }
    if (tier === null) return null
    if (tier < bestTokenTier) bestTokenTier = tier
  }

  if (slug === full) return 1
  if (label === full || (full.length >= 2 && label.startsWith(full))) return 2
  return bestTokenTier
}

function timestampDesc(a: string | null, b: string | null): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return b.localeCompare(a)
}

export interface CredentialSearchOptions {
  url?: string | undefined
  query?: string | undefined
  limit?: number | undefined
}

export interface CredentialSearchResult {
  items: CredentialMeta[]
  total: number
  truncated: boolean
}

export function filterAndRankCredentials(
  all: readonly CredentialMeta[],
  options: CredentialSearchOptions = {},
): CredentialSearchResult {
  const rawUrl = options.url?.trim() ?? ''
  const rawQuery = options.query?.trim() ?? ''
  const limit = Math.min(
    CREDENTIAL_LIST_MAX_LIMIT,
    Math.max(1, Math.trunc(options.limit ?? CREDENTIAL_LIST_DEFAULT_LIMIT)),
  )

  const queryEp = rawUrl ? parseNormalizedEndpoint(rawUrl) : null
  const rawUrlLower = rawUrl.toLowerCase()

  const scored: Array<{
    item: CredentialMeta
    urlTier: number
    queryTier: number
  }> = []

  for (const item of all) {
    let urlTier = 0
    if (rawUrl) {
      const matched = bestUrlTierForCredential(queryEp, rawUrlLower, item)
      if (matched === null) continue
      urlTier = matched
    }

    let queryTier = 0
    if (rawQuery) {
      const matched = matchQueryTier(rawQuery, item)
      if (matched === null) continue
      queryTier = matched
    }

    scored.push({ item, urlTier, queryTier })
  }

  scored.sort((a, b) => {
    if (a.urlTier !== b.urlTier) return a.urlTier - b.urlTier
    if (a.queryTier !== b.queryTier) return a.queryTier - b.queryTier
    const lastUsedCmp = timestampDesc(a.item.lastUsedAt, b.item.lastUsedAt)
    if (lastUsedCmp !== 0) return lastUsedCmp
    const updatedCmp = timestampDesc(a.item.updatedAt, b.item.updatedAt)
    if (updatedCmp !== 0) return updatedCmp
    return a.item.slug.localeCompare(b.item.slug)
  })

  const total = scored.length
  const items = scored.slice(0, limit).map((s) => s.item)
  return { items, total, truncated: total > items.length }
}
