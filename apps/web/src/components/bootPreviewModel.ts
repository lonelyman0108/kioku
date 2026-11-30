import {
  SceneSlug,
  type ApiKeyView,
  type BootBucket,
  type BootExcludeReason,
  type BootOmitReason,
  type BootPreviewExpandedItem,
  type BootPreviewResponse,
} from '@kioku/contracts'

import { bootBucketIcons, envDisplayName } from '../labels'
import { runtimeName } from '../runtimes'

export const NONE_KEY = '__none__'
export const DEFAULT_OVERRIDE = '__default__'
export const CUSTOM_OVERRIDE = '__custom__'

export type BootPreviewTab = 'expanded' | 'indexed' | 'demoted' | 'excluded' | 'raw'

export const BOOT_BUCKET_ORDER: readonly BootBucket[] = ['exact', 'context', 'global']

export const PREVIEW_BUCKET_LABELS: Record<BootBucket, string> = {
  exact: '当前场景命中',
  context: '环境与场域',
  global: '全局通用',
}

export const PREVIEW_OMIT_LABELS: Record<BootOmitReason, string> = {
  index: '目录常驻',
  oversized: '单条超限转目录',
  budget: '超预算转目录',
}

export const PREVIEW_EXCLUDE_LABELS: Record<BootExcludeReason, string> = {
  realm_forbidden: '场域不匹配',
  scene_conflict: '场景冲突',
  project_mismatch: '项目不符',
  expired: '已过期',
}

export interface ScopeTagView {
  key: string
  text: string
  mono?: boolean
}

export interface ExpandedRowView extends BootPreviewExpandedItem {
  sharePct: number
  barWidthPct: number
  scopeTags: ScopeTagView[]
}

export interface ExpandedBucketGroup {
  bucket: BootBucket
  label: string
  icon: string
  items: ExpandedRowView[]
  sumChars: number
  sumPct: number
  capChars: number | null
}

export interface BudgetMetricsView {
  hostPct: number | null
  hostTone: '' | 'is-warn' | 'is-err'
  catalogPct: number
  globalNearCap: boolean
  bucketCounts: Record<BootBucket, number>
  bucketChars: Record<BootBucket, number>
  segmentWidths: Record<BootBucket, number>
}

export interface ProjectComboboxOption {
  value: string
  label: string
  meta: string
  kind: 'none' | 'preset' | 'custom'
  selected: boolean
}

export function validSceneSlug(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const parsed = SceneSlug.safeParse(trimmed)
  return parsed.success ? parsed.data : undefined
}

export function sceneSlugError(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const parsed = SceneSlug.safeParse(trimmed)
  if (parsed.success) return undefined
  return parsed.error.issues[0]?.message ?? '仅支持小写字母、数字、中文、.、- 或 _'
}

export function buildKeyOptionDescription(key: ApiKeyView): string {
  const parts: string[] = [runtimeName(key.runtimeFamily)]
  if (key.envs.length) parts.push(`环境 ${key.envs.map(envDisplayName).join('/')}`)
  if (key.allowedRealms === null) {
    parts.push('不限场域')
  } else if (key.allowedRealms.length > 0) {
    parts.push(`允许 ${key.allowedRealms.join('/')}`)
  } else {
    parts.push('仅通用记忆')
  }
  if (key.focusRealms?.length) parts.push(`聚焦 ${key.focusRealms.join('/')}`)
  return parts.join(' · ')
}

export function buildKeyTraits(key: ApiKeyView | null): string[] {
  if (!key) return ['不限场域', '无客户端上限']
  const traits: string[] = [`客户端：${runtimeName(key.runtimeFamily)}`]
  if (key.envs.length) traits.push(`环境：${key.envs.map(envDisplayName).join('/')}`)
  if (key.allowedRealms === null) {
    traits.push('允许：不限场域')
  } else if (key.allowedRealms.length > 0) {
    traits.push(`允许：${key.allowedRealms.join('/')}`)
  } else {
    traits.push('允许：仅通用记忆')
  }
  if (key.focusRealms?.length) traits.push(`聚焦：${key.focusRealms.join('/')}`)
  return traits
}

export function formatFocusSummary(focus: BootPreviewResponse['focus']): string {
  const parts: string[] = []
  if (focus.projects.length) parts.push(`项目 ${focus.projects.join('/')}`)
  if (focus.runtimes.length) parts.push(focus.runtimes.map(runtimeName).join('/'))
  if (focus.envs.length) parts.push(focus.envs.map(envDisplayName).join('/'))
  if (focus.realms.length) parts.push(`场域 ${focus.realms.join('/')}`)
  return parts.length ? `生效焦点：${parts.join(' · ')}` : '生效焦点：全局通用'
}

export function countActiveOverrides(overrides: {
  env: string
  realm: string
  runtime: string
}): number {
  return [overrides.env, overrides.realm, overrides.runtime].filter(
    (v) => validSceneSlug(v) !== undefined,
  ).length
}

export function isRealmBlockedByKey(key: ApiKeyView | null, realmOverride: string): boolean {
  const normalized = validSceneSlug(realmOverride)
  if (!key || !normalized || key.allowedRealms === null) return false
  return !key.allowedRealms.includes(normalized)
}

export function buildDifferentialScopeTags(
  item: {
    projects: readonly string[]
    runtimes: readonly string[]
    envs: readonly string[]
    realms: readonly string[]
  },
  bucket?: BootBucket,
): ScopeTagView[] {
  const tags: ScopeTagView[] = []
  for (const p of item.projects) tags.push({ key: `p:${p}`, text: `项目：${p}`, mono: true })
  for (const rt of item.runtimes) {
    tags.push({ key: `rt:${rt}`, text: `客户端：${runtimeName(rt)}` })
  }
  for (const e of item.envs) tags.push({ key: `e:${e}`, text: `环境：${envDisplayName(e)}` })
  for (const r of item.realms) tags.push({ key: `r:${r}`, text: `场域：${r}` })
  if (!tags.length && bucket && bucket !== 'global') {
    tags.push({ key: 'global', text: '全局通用' })
  }
  return tags
}

export function computeBudgetMetrics(preview: BootPreviewResponse): BudgetMetricsView {
  const bucketCounts: Record<BootBucket, number> = { exact: 0, context: 0, global: 0 }
  const bucketChars: Record<BootBucket, number> = { exact: 0, context: 0, global: 0 }
  for (const item of preview.expanded) {
    bucketCounts[item.bucket] += 1
    bucketChars[item.bucket] += item.charCount
  }

  const fullBudget = Math.max(preview.fullBudget, 1)
  const scopedUsed = Math.max(0, preview.usedFullChars - preview.globalUsedChars)
  const rawScopedSum = bucketChars.exact + bucketChars.context
  const exactForBar =
    rawScopedSum > 0 ? Math.round((scopedUsed * bucketChars.exact) / rawScopedSum) : 0
  const contextForBar = Math.max(0, scopedUsed - exactForBar)
  const globalForBar = preview.globalUsedChars

  const exactPct = Math.min(100, (exactForBar / fullBudget) * 100)
  const contextPct = Math.min(100 - exactPct, (contextForBar / fullBudget) * 100)
  const globalPct = Math.min(100 - exactPct - contextPct, (globalForBar / fullBudget) * 100)

  const hostPct =
    preview.hostLimit && preview.hostLimit > 0
      ? Math.round((preview.totalRenderedChars / preview.hostLimit) * 100)
      : null
  const hostTone: BudgetMetricsView['hostTone'] =
    hostPct !== null && hostPct >= 95
      ? 'is-err'
      : hostPct !== null && hostPct >= 80
        ? 'is-warn'
        : ''
  const catalogPct = Math.min(
    100,
    Math.round((preview.usedCatalogChars / Math.max(preview.catalogBudget, 1)) * 100),
  )
  const globalNearCap =
    preview.globalCapChars > 0 && preview.globalUsedChars / preview.globalCapChars >= 0.85

  return {
    hostPct,
    hostTone,
    catalogPct,
    globalNearCap,
    bucketCounts,
    bucketChars,
    segmentWidths: {
      exact: Number(exactPct.toFixed(2)),
      context: Number(contextPct.toFixed(2)),
      global: Number(globalPct.toFixed(2)),
    },
  }
}

export function groupExpandedByBucket(preview: BootPreviewResponse): ExpandedBucketGroup[] {
  const fullBudget = Math.max(preview.fullBudget, 1)
  const groups: ExpandedBucketGroup[] = []

  for (const bucket of BOOT_BUCKET_ORDER) {
    const rawItems = preview.expanded.filter((item) => item.bucket === bucket)
    if (!rawItems.length) continue
    const sumChars = rawItems.reduce((acc, item) => acc + item.charCount, 0)
    const items: ExpandedRowView[] = rawItems.map((item) => ({
      ...item,
      sharePct: Math.max(1, Math.round((item.charCount / fullBudget) * 100)),
      barWidthPct: Math.min(100, Math.max(4, Math.round((item.charCount / 1_800) * 100))),
      scopeTags: buildDifferentialScopeTags(item, bucket),
    }))
    groups.push({
      bucket,
      label: PREVIEW_BUCKET_LABELS[bucket],
      icon: bootBucketIcons[bucket],
      items,
      sumChars,
      sumPct: Math.round((sumChars / fullBudget) * 100),
      capChars: bucket === 'global' ? preview.globalCapChars : null,
    })
  }

  return groups
}

export function filterProjectOptions(
  projects: readonly string[],
  query: string,
  currentValue: string,
): ProjectComboboxOption[] {
  const trimmedQuery = query.trim()
  const q = trimmedQuery.toLowerCase()
  const cur = currentValue.trim().toLowerCase()
  const options: ProjectComboboxOption[] = []

  if (!q || '无项目'.includes(q)) {
    options.push({
      value: '',
      label: '无项目',
      meta: '不限定项目',
      kind: 'none',
      selected: cur === '',
    })
  }

  let exactMatch = false
  for (const project of projects) {
    const lower = project.toLowerCase()
    if (lower === q) exactMatch = true
    if (!q || lower.includes(q)) {
      options.push({
        value: project,
        label: project,
        meta: '已有项目',
        kind: 'preset',
        selected: cur === lower,
      })
    }
  }

  if (q && !exactMatch) {
    options.push({
      value: trimmedQuery,
      label: trimmedQuery,
      meta: '自定义项目',
      kind: 'custom',
      selected: cur === q,
    })
  }

  return options
}
