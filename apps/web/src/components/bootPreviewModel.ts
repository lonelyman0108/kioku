import {
  localizeContractMessage,
  SceneSlug,
  type ApiKeyView,
  type BootBucket,
  type BootExcludeReason,
  type BootOmitReason,
  type BootPreviewExpandedItem,
  type BootPreviewResponse,
} from '@kioku/contracts'

import { activeLocale, t } from '../i18n'
import { bootBucketIcons, envDisplayName } from '../labels'
import { runtimeName } from '../runtimes'

export const NONE_KEY = '__none__'
export const DEFAULT_OVERRIDE = '__default__'
export const CUSTOM_OVERRIDE = '__custom__'

export type BootPreviewTab = 'expanded' | 'indexed' | 'demoted' | 'excluded' | 'raw'

export const BOOT_BUCKET_ORDER: readonly BootBucket[] = ['exact', 'context', 'global']

export const PREVIEW_BUCKET_LABELS: Record<BootBucket, string> = {
  get exact() {
    return t('bootPreview.bucket.exact')
  },
  get context() {
    return t('bootPreview.bucket.context')
  },
  get global() {
    return t('bootPreview.bucket.global')
  },
}

export const PREVIEW_OMIT_LABELS: Record<BootOmitReason, string> = {
  get index() {
    return t('bootPreview.omit.index')
  },
  get oversized() {
    return t('bootPreview.omit.oversized')
  },
  get budget() {
    return t('bootPreview.omit.budget')
  },
}

export const PREVIEW_EXCLUDE_LABELS: Record<BootExcludeReason, string> = {
  get realm_forbidden() {
    return t('bootPreview.exclude.realm_forbidden')
  },
  get scene_conflict() {
    return t('bootPreview.exclude.scene_conflict')
  },
  get project_mismatch() {
    return t('bootPreview.exclude.project_mismatch')
  },
  get expired() {
    return t('bootPreview.exclude.expired')
  },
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
  fullOverheadChars: number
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
  const rawMsg = parsed.error.issues[0]?.message
  return rawMsg
    ? localizeContractMessage(rawMsg, activeLocale.value)
    : t('bootPreview.sceneSlugError')
}

export function buildKeyOptionDescription(key: ApiKeyView): string {
  const parts: string[] = [runtimeName(key.runtimeFamily)]
  if (key.envs.length) {
    parts.push(t('bootPreview.optEnv', { value: key.envs.map(envDisplayName).join('/') }))
  }
  if (key.allowedRealms === null) {
    parts.push(t('keyFilters.realm.unrestricted'))
  } else if (key.allowedRealms.length > 0) {
    parts.push(t('bootPreview.optAllowedRealms', { value: key.allowedRealms.join('/') }))
  } else {
    parts.push(t('keyFilters.realm.generic'))
  }
  if (key.focusRealms?.length) {
    parts.push(t('bootPreview.optFocusRealms', { value: key.focusRealms.join('/') }))
  }
  return parts.join(' · ')
}

export interface KeyTraitItem {
  key: string
  text: string
  kind: 'meta' | 'scope' | 'warn' | 'focus'
}

export function buildKeyTraitItems(key: ApiKeyView | null): KeyTraitItem[] {
  if (!key) {
    return [
      { key: 'realm-all', text: t('keyFilters.realm.unrestricted'), kind: 'meta' },
      { key: 'no-host-limit', text: t('bootPreview.traitNoHostLimit'), kind: 'meta' },
    ]
  }
  const traits: KeyTraitItem[] = [
    {
      key: 'client',
      text: t('bootPreview.traitClient', { value: runtimeName(key.runtimeFamily) }),
      kind: 'meta',
    },
  ]
  if (key.envs.length) {
    traits.push({
      key: 'env',
      text: t('bootPreview.traitEnv', { value: key.envs.map(envDisplayName).join('/') }),
      kind: 'scope',
    })
  }
  if (key.allowedRealms === null) {
    traits.push({ key: 'allowed-all', text: t('bootPreview.traitAllowedAll'), kind: 'meta' })
  } else if (key.allowedRealms.length > 0) {
    traits.push({
      key: 'allowed-scoped',
      text: t('bootPreview.traitAllowedScoped', { value: key.allowedRealms.join('/') }),
      kind: 'scope',
    })
  } else {
    traits.push({
      key: 'allowed-generic',
      text: t('bootPreview.traitAllowedGeneric'),
      kind: 'warn',
    })
  }
  if (key.focusRealms?.length) {
    traits.push({
      key: 'focus',
      text: t('bootPreview.traitFocus', { value: key.focusRealms.join('/') }),
      kind: 'focus',
    })
  }
  return traits
}

export function buildKeyTraits(key: ApiKeyView | null): string[] {
  return buildKeyTraitItems(key).map((item) => item.text)
}

export function formatFocusSummary(focus: BootPreviewResponse['focus']): string {
  const parts: string[] = []
  if (focus.projects.length) {
    parts.push(t('bootPreview.focusProject', { value: focus.projects.join('/') }))
  }
  if (focus.runtimes.length) parts.push(focus.runtimes.map(runtimeName).join('/'))
  if (focus.envs.length) parts.push(focus.envs.map(envDisplayName).join('/'))
  if (focus.realms.length) {
    parts.push(t('bootPreview.focusRealm', { value: focus.realms.join('/') }))
  }
  return parts.length
    ? t('bootPreview.focusSummary', { value: parts.join(' · ') })
    : t('bootPreview.focusGlobal')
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
  for (const p of item.projects) {
    tags.push({ key: `p:${p}`, text: t('bootPreview.tagProject', { value: p }), mono: true })
  }
  for (const rt of item.runtimes) {
    tags.push({ key: `rt:${rt}`, text: t('bootPreview.tagClient', { value: runtimeName(rt) }) })
  }
  for (const e of item.envs) {
    tags.push({ key: `e:${e}`, text: t('bootPreview.tagEnv', { value: envDisplayName(e) }) })
  }
  for (const r of item.realms) {
    tags.push({ key: `r:${r}`, text: t('bootPreview.tagRealm', { value: r }) })
  }
  if (!tags.length && bucket && bucket !== 'global') {
    tags.push({ key: 'global', text: t('bootPreview.bucket.global') })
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
  const rawBucketSum = bucketChars.exact + bucketChars.context + bucketChars.global
  const fullOverheadChars = Math.max(0, preview.usedFullChars - rawBucketSum)

  return {
    hostPct,
    hostTone,
    catalogPct,
    globalNearCap,
    bucketCounts,
    bucketChars,
    fullOverheadChars,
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
    const capChars = bucket === 'global' ? preview.globalCapChars : null
    const pctDenominator = capChars !== null && capChars > 0 ? capChars : fullBudget
    const items: ExpandedRowView[] = rawItems.map((item) => ({
      ...item,
      sharePct: Math.max(1, Math.round((item.charCount / pctDenominator) * 100)),
      barWidthPct: Math.min(100, Math.max(4, Math.round((item.charCount / 1_800) * 100))),
      scopeTags: buildDifferentialScopeTags(item, bucket),
    }))
    groups.push({
      bucket,
      label: PREVIEW_BUCKET_LABELS[bucket],
      icon: bootBucketIcons[bucket],
      items,
      sumChars,
      sumPct: Math.round((sumChars / pctDenominator) * 100),
      capChars,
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
  const noneLabel = t('bootPreview.project.none')

  if (!q || noneLabel.toLowerCase().includes(q)) {
    options.push({
      value: '',
      label: noneLabel,
      meta: t('bootPreview.project.noneMeta'),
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
        meta: t('bootPreview.project.presetMeta'),
        kind: 'preset',
        selected: cur === lower,
      })
    }
  }

  if (q && !exactMatch) {
    options.push({
      value: trimmedQuery,
      label: trimmedQuery,
      meta: t('bootPreview.project.customMeta'),
      kind: 'custom',
      selected: cur === q,
    })
  }

  return options
}
