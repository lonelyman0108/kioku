import {
  buildCredentialReplacementPlan,
  CREDENTIAL_FIELDS_MAX,
  CREDENTIAL_LABEL_MAX,
  CREDENTIAL_TEMPLATES,
  CredentialFieldLabel,
  CredentialFieldName,
  CredentialSlug,
  extractCredentialPlaceholders,
  normalizeSlugList,
  type CredentialFieldMeta,
  type CredentialMeta,
  type CredentialReplacementPlan,
  type DreamSecretWarning,
  type ExtractCredentialMode,
  type SecretFieldSpan,
  type SecretReplacementMode,
  type StructuredSecretFinding,
} from '@kioku/contracts'

import { dedupeSlug, deriveCredentialSlug, localizeSecretMatchLabel } from '../credentials'
import { t } from '../i18n'
import type { CredentialActionRecommendation } from '../utils/credentialRecommend'
import { SLOT_CHOICE_NEW, type CaptureWriteSummary } from './credentialCaptureShared'

export { SLOT_CHOICE_NEW, type CaptureWriteSummary }

export interface CaptureAssignRow {
  uid: string
  sourceField: string | null
  sourceFields: string[]
  include: boolean
  slotChoice: string
  targetField: string
  displayLabel: string
  secret: boolean
  multiline: boolean
  value: string
  revealed: boolean
}

export interface ContextExcerpt {
  from: number
  to: number
  lines: Array<{ line: number; text: string }>
}

const PLAIN_FIELD_NAMES = new Set([
  'url',
  'host',
  'port',
  'database',
  'username',
  'endpoint',
  'public_key',
])

export function isDefaultPlainFieldName(name: string): boolean {
  return PLAIN_FIELD_NAMES.has(name.trim().toLowerCase())
}

function resolveExtractedFieldFlags(
  fieldName: string,
  value: string,
  finding: StructuredSecretFinding | null,
): { secret: boolean; multiline: boolean } {
  const lower = fieldName.trim().toLowerCase()
  const tplField = finding
    ? CREDENTIAL_TEMPLATES[finding.credentialKind].fields.find((f) => f.name === lower)
    : undefined
  if (tplField) {
    return {
      secret: tplField.secret,
      multiline: Boolean(tplField.multiline) || value.includes('\n'),
    }
  }
  const inSecretSpans = Boolean(finding?.secretSpans.some((s) => s.field.toLowerCase() === lower))
  const secret = inSecretSpans || !PLAIN_FIELD_NAMES.has(lower)
  const multiline =
    lower === 'private_key' ||
    lower === 'public_key' ||
    lower === 'recovery_codes' ||
    value.includes('\n')
  return { secret, multiline }
}

export function buildExtractedAssignRows(
  finding: StructuredSecretFinding | null,
  warning: DreamSecretWarning | null,
  makeUid: () => string,
  resolveLabel?: (fieldName: string) => string,
): CaptureAssignRow[] {
  const rows: CaptureAssignRow[] = []
  const seen = new Set<string>()
  const rawFields = finding?.fields ?? {}
  const orderedKeys = [...(finding?.suggestedFields ?? []), ...Object.keys(rawFields)]

  for (const key of orderedKeys) {
    const clean = key.trim().toLowerCase()
    if (!clean || seen.has(clean)) continue
    const val = rawFields[key] ?? rawFields[clean] ?? ''
    if (!val) continue
    seen.add(clean)
    const flags = resolveExtractedFieldFlags(clean, val, finding)
    rows.push({
      uid: makeUid(),
      sourceField: clean,
      sourceFields: [clean],
      include: true,
      slotChoice: SLOT_CHOICE_NEW,
      targetField: clean,
      displayLabel: '',
      secret: flags.secret,
      multiline: flags.multiline,
      value: val,
      revealed: false,
    })
  }

  // 模糊告警或仅抽到非敏感相邻字段时，补一条空密文行供补录并定位替换
  const hasSecretRow = rows.some((r) => r.secret)
  if (rows.length === 0 || (finding?.confidence === 'approximate' && !hasSecretRow)) {
    const fallbackField = (finding?.primaryField || warning?.suggestedFields?.[0] || 'value')
      .trim()
      .toLowerCase()
    const targetName = seen.has(fallbackField) ? 'value' : fallbackField
    if (!seen.has(targetName)) {
      rows.push({
        uid: makeUid(),
        sourceField: targetName,
        sourceFields: [targetName],
        include: true,
        slotChoice: SLOT_CHOICE_NEW,
        targetField: targetName,
        displayLabel: '',
        secret: true,
        multiline: targetName === 'private_key',
        value: '',
        revealed: false,
      })
    }
  }

  // 多字段结构化提取预填显示名；单值提取与手动框选保持空显示名，避免无意义默认标签
  if (rows.length > 1 && resolveLabel) {
    for (const row of rows) {
      const loc = resolveLabel(row.targetField).trim()
      if (loc && loc.toLowerCase() !== row.targetField.toLowerCase()) {
        row.displayLabel = loc
      }
    }
  }

  return rows
}

export function reconcileAssignRowsForTarget(
  rows: CaptureAssignRow[],
  mode: ExtractCredentialMode,
  targetCredential: CredentialMeta | null,
): void {
  if (mode === 'create' || !targetCredential) {
    for (const row of rows) {
      row.slotChoice = SLOT_CHOICE_NEW
      if (row.sourceField !== null) {
        row.include = true
        row.targetField = row.sourceField
      }
    }
    return
  }

  const existingMap = new Map(targetCredential.fieldMeta.map((f) => [f.name.toLowerCase(), f.name]))
  const extractedRows = rows.filter((r) => r.sourceField !== null)

  if (extractedRows.length <= 1) {
    for (const row of rows) {
      row.include = true
      const preferred = (row.sourceField || row.targetField || 'value').trim().toLowerCase()
      const matched = existingMap.get(preferred)
      if (matched) {
        row.slotChoice = matched
        row.targetField = matched
      } else {
        row.slotChoice = SLOT_CHOICE_NEW
        row.targetField = preferred
      }
    }
    return
  }

  for (const row of rows) {
    if (row.sourceField === null) {
      const clean = row.targetField.trim().toLowerCase()
      const matched = clean ? existingMap.get(clean) : undefined
      row.slotChoice = matched ?? SLOT_CHOICE_NEW
      if (matched) row.targetField = matched
      continue
    }
    const preferred = row.sourceField.trim().toLowerCase()
    const matched = existingMap.get(preferred)
    if (matched) {
      row.slotChoice = matched
      row.targetField = matched
      // 目标凭据已有同名非敏感字段时默认收入下方保留列表，机密字段默认激活并标示覆盖
      row.include = row.secret
    } else {
      row.slotChoice = SLOT_CHOICE_NEW
      row.targetField = preferred
      row.include = true
    }
  }

  if (rows.length > 0 && !rows.some((r) => r.include)) {
    rows[0]!.include = true
  }
}

export function selectRowSlot(
  row: CaptureAssignRow,
  nextSlot: string,
  targetCredential: CredentialMeta | null,
): void {
  row.include = true
  const existingMeta = targetCredential?.fieldMeta ?? []
  const existingNames = new Set(existingMeta.map((m) => m.name.toLowerCase()))

  if (nextSlot === SLOT_CHOICE_NEW) {
    row.slotChoice = SLOT_CHOICE_NEW
    const cur = row.targetField.trim().toLowerCase()
    if (cur && !existingNames.has(cur)) return
    if (row.sourceField && !existingNames.has(row.sourceField.toLowerCase())) {
      row.targetField = row.sourceField.toLowerCase()
      return
    }
    row.targetField = ''
    return
  }

  const clean = nextSlot.trim().toLowerCase()
  const matched = existingMeta.find((m) => m.name.toLowerCase() === clean)
  const resolved = matched ? matched.name : clean
  row.slotChoice = resolved
  row.targetField = resolved
}

export function setRowIncluded(
  row: CaptureAssignRow,
  checked: boolean,
  mode: ExtractCredentialMode,
  targetCredential: CredentialMeta | null,
): void {
  row.include = checked
  if (!checked || mode !== 'update' || !targetCredential) return
  const preferred = (row.targetField || row.sourceField || '').trim().toLowerCase()
  const matched = targetCredential.fieldMeta.find((f) => f.name.toLowerCase() === preferred)
  if (matched) {
    row.slotChoice = matched.name
    row.targetField = matched.name
  } else {
    row.slotChoice = SLOT_CHOICE_NEW
  }
}

export function extractContextExcerpt(
  sourceContent: string,
  lineStart?: number,
  lineEnd?: number,
): ContextExcerpt | null {
  if (!sourceContent || !lineStart) return null
  const allLines = sourceContent.replace(/\r\n/g, '\n').split('\n')
  const from = Math.max(1, lineStart - 1)
  const to = Math.min(allLines.length, (lineEnd ?? lineStart) + 1)
  return {
    from,
    to,
    lines: allLines.slice(from - 1, to).map((text, idx) => ({ line: from + idx, text })),
  }
}

function locateLiteralInSource(
  sourceContent: string,
  baseFinding: StructuredSecretFinding | null,
  needle: string,
): { start: number; end: number; line: number } | null {
  const clean = needle.trim()
  if (!clean) return null
  let idx = -1
  if (baseFinding && baseFinding.blockEnd > baseFinding.blockStart) {
    const winStart = Math.max(0, baseFinding.blockStart - 120)
    const winEnd = Math.min(sourceContent.length, baseFinding.blockEnd + 120)
    const rel = sourceContent.slice(winStart, winEnd).indexOf(clean)
    if (rel !== -1) idx = winStart + rel
  }
  if (idx === -1) idx = sourceContent.indexOf(clean)
  if (idx === -1) return null
  return {
    start: idx,
    end: idx + clean.length,
    line: sourceContent.slice(0, idx).split('\n').length,
  }
}

export function computeTotalTargetFieldCount(
  mode: ExtractCredentialMode,
  includedRows: readonly CaptureAssignRow[],
  targetCredential: CredentialMeta | null,
): number {
  const names = new Set<string>()
  if (mode === 'update' && targetCredential) {
    for (const meta of targetCredential.fieldMeta) {
      names.add(meta.name.toLowerCase())
    }
  }
  for (const row of includedRows) {
    const clean = row.targetField.trim().toLowerCase()
    if (clean) names.add(clean)
  }
  return Math.max(1, names.size)
}

export function computeCaptureWriteSummary(params: {
  mode: ExtractCredentialMode
  effectiveSlug: string
  rows: readonly CaptureAssignRow[]
  targetCredential: CredentialMeta | null
}): CaptureWriteSummary {
  const existingSet = new Set(
    params.mode === 'update' && params.targetCredential
      ? params.targetCredential.fieldMeta.map((f) => f.name.toLowerCase())
      : [],
  )
  const added: string[] = []
  const overwrites: string[] = []
  const seen = new Set<string>()
  for (const row of params.rows) {
    if (!row.include) continue
    const key = row.targetField.trim().toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    if (params.mode === 'update' && existingSet.has(key)) {
      overwrites.push(key)
    } else {
      added.push(key)
    }
  }
  const totalNames = new Set<string>([...existingSet, ...seen])
  return {
    slug: params.effectiveSlug || 'slug',
    added,
    overwrites,
    totalFieldCount: Math.max(1, totalNames.size),
  }
}

export function buildFieldNameMap(
  includedRows: readonly CaptureAssignRow[],
): Record<string, string> {
  const map: Record<string, string> = {}
  for (const row of includedRows) {
    const target = row.targetField.trim().toLowerCase()
    if (!target) continue
    map[target] = target
    if (row.sourceField) map[row.sourceField.trim().toLowerCase()] = target
    for (const orig of row.sourceFields) {
      const cleanOrig = orig.trim().toLowerCase()
      if (cleanOrig) map[cleanOrig] = target
    }
  }
  return map
}

export function resolveWholeBlockField(params: {
  mode: ExtractCredentialMode
  baseFinding: StructuredSecretFinding | null
  sourceContent: string
  allRows: readonly CaptureAssignRow[]
  includedRows: readonly CaptureAssignRow[]
  targetCredential: CredentialMeta | null
  totalTargetFieldCount: number
}): string | null {
  if (params.mode !== 'update' || params.totalTargetFieldCount <= 1) return null
  const extractedRows = params.allRows.filter((r) => r.sourceField !== null)

  // 单提取值放入多字段凭据时，整段替换也显式指向对应字段，避免误指向其他已有字段
  if (extractedRows.length === 1) {
    const sole = extractedRows[0]!
    if (sole.include) {
      const field = sole.targetField.trim().toLowerCase()
      if (field) return field
    }
  }
  if (extractedRows.length === 0 && params.includedRows.length === 1) {
    const field = params.includedRows[0]!.targetField.trim().toLowerCase()
    if (field) return field
  }

  // 单值连接串拆出多字段并放入含无关旧密文的凭据时，显式指向承载该整串的目标字段
  if (params.baseFinding && params.targetCredential) {
    const { blockStart, blockEnd } = params.baseFinding
    if (blockStart >= 0 && blockEnd > blockStart && blockEnd <= params.sourceContent.length) {
      const blockSlice = params.sourceContent.slice(blockStart, blockEnd).trim()
      const exactRow = params.includedRows.find((r) => r.value.trim() === blockSlice)
      if (exactRow) {
        const targetField = exactRow.targetField.trim().toLowerCase()
        const extractedNames = new Set(
          extractedRows.map((r) => r.targetField.trim().toLowerCase()).filter(Boolean),
        )
        const hasUnrelatedExistingSecret = params.targetCredential.fieldMeta.some(
          (m) => m.secret && !extractedNames.has(m.name.toLowerCase()),
        )
        if (targetField && hasUnrelatedExistingSecret) return targetField
      }
    }
  }

  return null
}

function buildEffectiveFindingForPlan(params: {
  baseFinding: StructuredSecretFinding | null
  sourceContent: string
  includedRows: readonly CaptureAssignRow[]
  fieldNameMap: Readonly<Record<string, string>>
  replacementMode: SecretReplacementMode
  manualReplaceText: string
  effectiveSlug: string
  fallbackLabel: string
}): StructuredSecretFinding | null {
  const {
    baseFinding: f,
    sourceContent,
    includedRows,
    fieldNameMap,
    replacementMode,
    manualReplaceText,
    effectiveSlug,
    fallbackLabel,
  } = params

  const primaryRow =
    includedRows.find((r) => r.secret && r.targetField.trim()) ??
    includedRows.find((r) => r.targetField.trim()) ??
    null
  const fallbackField = primaryRow?.targetField.trim().toLowerCase() || 'value'

  if (f) {
    let secretSpans = [...f.secretSpans]
    const activeSet = new Set<string>()
    for (const row of includedRows) {
      const target = row.targetField.trim().toLowerCase()
      if (target) activeSet.add(target)
      if (row.sourceField) activeSet.add(row.sourceField.trim().toLowerCase())
      for (const orig of row.sourceFields) activeSet.add(orig.trim().toLowerCase())
    }
    const hasActiveSpan =
      activeSet.size === 0 ||
      secretSpans.some((s) => {
        const lower = s.field.toLowerCase()
        const mapped = fieldNameMap[lower] ?? lower
        return activeSet.has(lower) || activeSet.has(mapped)
      })
    const manual = manualReplaceText.trim()
    if (
      replacementMode === 'secret_only' &&
      (manual.length > 0 || secretSpans.length === 0 || !hasActiveSpan)
    ) {
      const candidates = manual
        ? [{ field: fallbackField, text: manual }]
        : includedRows
            .filter((r) => r.secret && r.value.trim().length >= 4)
            .map((r) => ({ field: r.targetField.trim().toLowerCase(), text: r.value.trim() }))
      let matched: SecretFieldSpan | null = null
      for (const cand of candidates) {
        if (!cand.field) continue
        const hit = locateLiteralInSource(sourceContent, f, cand.text)
        if (hit) {
          matched = { field: cand.field, value: cand.text, secret: true, ...hit }
          break
        }
      }
      if (matched) secretSpans = [matched]
      else if (manual) secretSpans = []
    }
    return { ...f, secretSpans }
  }

  const manual = manualReplaceText.trim()
  const fallbackRow = manual
    ? null
    : (includedRows.find((r) => r.secret && r.value.trim().length >= 4) ?? null)
  const fallbackNeedle = manual || fallbackRow?.value.trim() || ''
  const spanField = manual
    ? fallbackField
    : (fallbackRow?.targetField.trim().toLowerCase() ?? fallbackField)
  const hit = fallbackNeedle ? locateLiteralInSource(sourceContent, null, fallbackNeedle) : null
  if (!hit) return null
  return {
    label: fallbackLabel,
    credentialKind: 'secret',
    suggestedSlug: effectiveSlug || 'service-cred',
    suggestedFields: [spanField],
    primaryField: spanField,
    lineStart: hit.line,
    lineEnd: hit.line,
    blockStart: hit.start,
    blockEnd: hit.end,
    maskedSnippet: '',
    fields: {},
    secretSpans: [{ field: spanField, value: fallbackNeedle, secret: true, ...hit }],
    defaultReplacementMode: 'secret_only',
    source: 'llm',
    confidence: 'approximate',
  }
}

export function buildTypedCaptureReplacementPlan(params: {
  mode: ExtractCredentialMode
  baseFinding: StructuredSecretFinding | null
  sourceContent: string
  allRows: readonly CaptureAssignRow[]
  includedRows: readonly CaptureAssignRow[]
  targetCredential: CredentialMeta | null
  replacementMode: SecretReplacementMode
  manualReplaceText: string
  effectiveSlug: string
  fallbackLabel: string
}): CredentialReplacementPlan | null {
  const fieldNameMap = buildFieldNameMap(params.includedRows)
  const effectiveFinding = buildEffectiveFindingForPlan({
    baseFinding: params.baseFinding,
    sourceContent: params.sourceContent,
    includedRows: params.includedRows,
    fieldNameMap,
    replacementMode: params.replacementMode,
    manualReplaceText: params.manualReplaceText,
    effectiveSlug: params.effectiveSlug,
    fallbackLabel: params.fallbackLabel,
  })
  if (!effectiveFinding || !params.sourceContent) return null

  const slug = params.effectiveSlug || 'slug'
  const totalTargetFieldCount = computeTotalTargetFieldCount(
    params.mode,
    params.includedRows,
    params.targetCredential,
  )
  const activeFieldSet = new Set<string>()
  for (const row of params.includedRows) {
    const target = row.targetField.trim().toLowerCase()
    if (target) activeFieldSet.add(target)
    if (row.sourceField) activeFieldSet.add(row.sourceField.trim().toLowerCase())
    for (const orig of row.sourceFields) {
      const cleanOrig = orig.trim().toLowerCase()
      if (cleanOrig) activeFieldSet.add(cleanOrig)
    }
  }
  const activeFields = [...activeFieldSet]
  const wholeBlockField = resolveWholeBlockField({
    mode: params.mode,
    baseFinding: params.baseFinding,
    sourceContent: params.sourceContent,
    allRows: params.allRows,
    includedRows: params.includedRows,
    targetCredential: params.targetCredential,
    totalTargetFieldCount,
  })

  return buildCredentialReplacementPlan(params.sourceContent, effectiveFinding, {
    slug,
    mode: params.replacementMode,
    fieldNameMap,
    totalTargetFieldCount,
    wholeBlockField,
    ...(activeFields.length ? { activeFields } : {}),
  })
}

export function canToggleCaptureReplacementMode(params: {
  secretOnlyPlan: CredentialReplacementPlan | null
  wholeBlockPlan: CredentialReplacementPlan | null
  showContextExcerpt: boolean
  canUseWholeBlock: boolean
  currentMode: SecretReplacementMode
}): boolean {
  const secretCount = params.secretOnlyPlan?.replacements.length ?? 0
  const wholeCount = params.wholeBlockPlan?.replacements.length ?? 0
  if (secretCount > 0 && wholeCount > 0) {
    return params.secretOnlyPlan!.replacedContent !== params.wholeBlockPlan!.replacedContent
  }
  if (params.showContextExcerpt && params.canUseWholeBlock) return true
  if (params.currentMode === 'secret_only' && secretCount === 0 && wholeCount > 0) return true
  if (params.currentMode === 'whole_block' && wholeCount === 0 && secretCount > 0) return true
  return false
}

export function splitPlaceholderSegments(
  text: string,
): Array<{ text: string; isPlaceholder: boolean }> {
  const placeholders = extractCredentialPlaceholders(text)
  if (!placeholders.length) return [{ text, isPlaceholder: false }]
  const segments: Array<{ text: string; isPlaceholder: boolean }> = []
  let cursor = 0
  for (const ph of placeholders) {
    if (ph.start > cursor) {
      segments.push({ text: text.slice(cursor, ph.start), isPlaceholder: false })
    }
    segments.push({ text: text.slice(ph.start, ph.end), isPlaceholder: true })
    cursor = ph.end
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), isPlaceholder: false })
  return segments
}

export function validateCaptureAssignRows(
  rows: readonly CaptureAssignRow[],
  mode: ExtractCredentialMode,
  targetCredential: CredentialMeta | null,
  localizeIssue: (issue: string | undefined) => string,
): string | null {
  const included = rows.filter((r) => r.include)
  if (included.length === 0) {
    return t('organize.extract.validationAtLeastOneIncluded')
  }
  const seen = new Set<string>()
  for (const row of included) {
    const clean = row.targetField.trim().toLowerCase()
    if (!clean) return t('organize.extract.validationFieldNameRequired')
    const check = CredentialFieldName.safeParse(clean)
    if (!check.success) return localizeIssue(check.error.issues[0]?.message)
    const cleanLabel = row.displayLabel.trim()
    if (cleanLabel && !(mode === 'update' && row.slotChoice !== SLOT_CHOICE_NEW)) {
      const labelCheck = CredentialFieldLabel.safeParse(cleanLabel)
      if (!labelCheck.success) return localizeIssue(labelCheck.error.issues[0]?.message)
    }
    if (!row.value.length) {
      return t('organize.extract.validationFieldValueRequired', { name: clean })
    }
    if (seen.has(clean)) return t('credentials.validation.duplicateFieldKey', { name: clean })
    seen.add(clean)
  }

  const totalCount =
    mode === 'update' && targetCredential
      ? new Set([...targetCredential.fieldMeta.map((f) => f.name.toLowerCase()), ...seen]).size
      : seen.size
  if (totalCount > CREDENTIAL_FIELDS_MAX) {
    return t('credentials.validation.maxFields', { max: CREDENTIAL_FIELDS_MAX })
  }
  return null
}

export function mergeUpdatedFieldMeta(
  existingMeta: readonly CredentialFieldMeta[],
  enteredMeta: readonly CredentialFieldMeta[],
): CredentialFieldMeta[] {
  const merged = [...existingMeta]
  for (const item of enteredMeta) {
    const idx = merged.findIndex((m) => m.name === item.name)
    if (idx >= 0) {
      const prev = merged[idx]!
      merged[idx] = {
        ...prev,
        ...item,
        ...(prev.label ? { label: prev.label } : {}),
      }
    } else {
      merged.push(item)
    }
  }
  return merged
}

export function validateTypedCaptureDraft(params: {
  hasMasterKey: boolean
  mode: ExtractCredentialMode
  slug: string
  label: string
  scopeMode: 'scoped' | 'unscoped'
  allowedRealms: readonly string[]
  slugCollision: CredentialMeta | null
  targetCredential: CredentialMeta | null
  rows: readonly CaptureAssignRow[]
  requireReplacement: boolean
  replacementCount: number
  localizeIssue: (issue: string | undefined, fallbackKey: 'fieldKey' | 'slug') => string
}): string | null {
  if (!params.hasMasterKey) return t('credentials.validation.noMasterKeyCreate')
  const fieldErr = validateCaptureAssignRows(
    params.rows,
    params.mode,
    params.targetCredential,
    (issue) => params.localizeIssue(issue, 'fieldKey'),
  )
  if (fieldErr) return fieldErr
  if (params.mode === 'create') {
    const slugCheck = CredentialSlug.safeParse(params.slug)
    if (!slugCheck.success) return params.localizeIssue(slugCheck.error.issues[0]?.message, 'slug')
    if (params.slugCollision) {
      return t('credentials.validation.slugExists', { slug: params.slugCollision.slug })
    }
    if (!params.label.trim()) return t('credentials.validation.labelRequired')
    if (params.scopeMode === 'scoped' && !params.allowedRealms.length) {
      return t('credentials.validation.realmRequired')
    }
  } else if (!params.targetCredential) {
    return t('credentials.validation.targetRequired')
  }
  if (params.requireReplacement && params.replacementCount === 0) {
    return t('credentials.typedCapture.validationReplacementRequired')
  }
  return null
}

export function collectIncludedFieldEntries(
  includedRows: readonly CaptureAssignRow[],
  mode: ExtractCredentialMode = 'create',
): { fields: Record<string, string>; meta: CredentialFieldMeta[] } {
  const fields: Record<string, string> = {}
  const meta: CredentialFieldMeta[] = []
  for (const row of includedRows) {
    if (!row.include) continue
    const clean = row.targetField.trim().toLowerCase()
    if (!clean || !row.value.length) continue
    const multiline = row.multiline || row.value.includes('\n')
    const isOverwriteSlot = mode === 'update' && row.slotChoice !== SLOT_CHOICE_NEW
    const cleanLabel = isOverwriteSlot ? '' : row.displayLabel.trim()
    fields[clean] = row.value
    meta.push({
      name: clean,
      ...(cleanLabel ? { label: cleanLabel } : {}),
      secret: row.secret,
      ...(multiline ? { multiline: true } : {}),
    })
  }
  return { fields, meta }
}

export function buildInitialCaptureDraft(params: {
  finding: StructuredSecretFinding | null
  warning: DreamSecretWarning | null
  sourceTitle: string
  sourceRealms?: readonly string[]
  existingCredentials: readonly CredentialMeta[]
  recommendation?: CredentialActionRecommendation | null
  makeUid: () => string
  resolveLabel?: (fieldName: string) => string
}) {
  const { finding: f, warning: w, recommendation } = params
  const rawLabel = localizeSecretMatchLabel(w?.label || f?.label || '').trim()
  const label = (
    rawLabel ||
    params.sourceTitle.trim() ||
    t('credentials.typedCapture.title')
  ).slice(0, CREDENTIAL_LABEL_MAX)
  const baseSlug =
    f?.suggestedSlug || w?.suggestedSlug || deriveCredentialSlug(label) || 'service-cred'
  const slug = dedupeSlug(
    baseSlug,
    params.existingCredentials.map((c) => c.slug),
  )
  const inheritedRealms = normalizeSlugList(params.sourceRealms ?? [])
  const recommendedTarget =
    recommendation?.mode === 'update' &&
    recommendation.credential &&
    params.existingCredentials.some((c) => c.id === recommendation.credential!.id)
      ? recommendation.credential
      : null
  const mode: ExtractCredentialMode = recommendedTarget ? 'update' : 'create'
  const rows = buildExtractedAssignRows(f, w, params.makeUid, params.resolveLabel)
  reconcileAssignRowsForTarget(rows, mode, recommendedTarget)

  return {
    form: {
      mode,
      label,
      slug,
      slugTouched: Boolean(slug),
      description: '',
      targetCredentialId: recommendedTarget?.id ?? params.existingCredentials[0]?.id ?? '',
      scopeMode: inheritedRealms.length > 0 ? ('scoped' as const) : ('unscoped' as const),
      scopeTouched: false,
      allowedRealms: inheritedRealms,
      replacementMode:
        f && f.secretSpans.length === 0 && f.blockEnd > f.blockStart
          ? ('whole_block' as const)
          : (f?.defaultReplacementMode ?? ('secret_only' as const)),
    },
    rows,
  }
}
