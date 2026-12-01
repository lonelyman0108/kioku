import {
  applyContentReplacements,
  CredentialFieldLabel,
  CredentialFieldName,
  CredentialSlug,
  localizeContractMessage,
  SceneSlug,
  type CredentialContentReplacement,
  type CredentialFieldMeta,
  type CredentialListResponse,
  type CredentialMeta,
  type ExtractCredentialMode,
  type ExtractCredentialRequest,
  type ExtractCredentialResponse,
} from '@kioku/contracts'

import { api } from '../api/endpoints'
import { activeLocale, t } from '../i18n'

export const SLOT_CHOICE_NEW = '__new__'

export interface CaptureWriteSummary {
  slug: string
  added: string[]
  overwrites: string[]
  totalFieldCount: number
}

export function buildTargetCredentialOptions(
  credentials: readonly CredentialMeta[],
): Array<{ label: string; value: string }> {
  return credentials.map((c) => {
    const count = Math.max(1, c.fieldMeta.length)
    const fields =
      count === 1
        ? t('organize.extract.fieldCountOne')
        : t('organize.extract.fieldCountMany', { count })
    const realms = c.allowedRealms?.length
      ? c.allowedRealms.join(' / ')
      : t('credentials.realm.unscoped')
    return {
      label: t('organize.extract.targetOptionFull', {
        label: c.label,
        slug: c.slug,
        fields,
        realms,
      }),
      value: c.id,
    }
  })
}

export function formatExistingMetaSummary(fieldMeta: readonly CredentialFieldMeta[]): string {
  if (!fieldMeta.length) return ''
  return fieldMeta
    .map((meta) => {
      const cleanLabel = meta.label?.trim()
      return cleanLabel
        ? t('organize.extract.existingMetaItem', { name: meta.name, label: cleanLabel })
        : meta.name
    })
    .join(t('credentials.listSep'))
}

export function buildSlotOptions(
  fieldMeta: readonly CredentialFieldMeta[],
): Array<{ value: string; label: string }> {
  return [
    ...fieldMeta.map((meta) => {
      const cleanLabel = meta.label?.trim()
      return {
        value: meta.name,
        label: cleanLabel
          ? t('organize.extract.slotOptionOverwriteLabeled', { name: meta.name, label: cleanLabel })
          : t('organize.extract.slotOptionOverwrite', { name: meta.name }),
      }
    }),
    { value: SLOT_CHOICE_NEW, label: t('organize.extract.slotOptionNew') },
  ]
}

export function formatCaptureFootStatus(
  mode: ExtractCredentialMode,
  summary: CaptureWriteSummary,
): string {
  if (mode === 'create') {
    const count = Math.max(1, summary.added.length)
    return count === 1
      ? t('credentials.typedCapture.footStatusCreateOne', { slug: summary.slug })
      : t('credentials.typedCapture.footStatusCreateMany', { slug: summary.slug, count })
  }
  if (summary.overwrites.length > 0) {
    return summary.added.length > 0
      ? t('credentials.typedCapture.footStatusUpdateOverwriteAndAdd', {
          slug: summary.slug,
          overwrite: summary.overwrites.length,
          added: summary.added.length,
        })
      : t('credentials.typedCapture.footStatusUpdateOverwriteOnly', {
          slug: summary.slug,
          overwrite: summary.overwrites.length,
        })
  }
  if (summary.added.length === 1) {
    return t('credentials.typedCapture.footStatusUpdateAddedOne', { slug: summary.slug })
  }
  if (summary.added.length > 1) {
    return t('credentials.typedCapture.footStatusUpdateAddedMany', {
      slug: summary.slug,
      added: summary.added.length,
    })
  }
  return t('credentials.typedCapture.footStatusUpdateEmpty', { slug: summary.slug })
}

export function upsertCredentialListCache(
  old: CredentialListResponse | undefined,
  credential: CredentialMeta,
): CredentialListResponse | undefined {
  if (!old) return old
  const exists = old.items.some((c) => c.id === credential.id)
  return {
    ...old,
    items: exists
      ? old.items.map((c) => (c.id === credential.id ? credential : c))
      : [credential, ...old.items],
  }
}

export function parseCustomRealmInput(
  rawInput: string,
): { ok: true; realm: string | null } | { ok: false; error: string } {
  const raw = rawInput.trim()
  if (!raw) return { ok: true, realm: null }
  const parsed = SceneSlug.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]?.message
    return {
      ok: false,
      error: issue
        ? localizeContractMessage(issue, activeLocale.value)
        : t('credentials.validation.realmInvalid'),
    }
  }
  return { ok: true, realm: parsed.data }
}

export function validateInlineCaptureDraft(params: {
  hasMasterKey: boolean
  mode: 'new' | 'append'
  effectiveFieldName: string
  displayLabel: string
  isOverwriteSlot: boolean
  value: string
  slug: string
  label: string
  scopeMode: 'scoped' | 'unscoped'
  allowedRealms: readonly string[]
  slugCollision: CredentialMeta | null
  targetCredential: CredentialMeta | null
}): string | null {
  if (!params.hasMasterKey) return t('credentials.validation.noMasterKeyCreate')
  const fieldCheck = CredentialFieldName.safeParse(params.effectiveFieldName)
  if (!fieldCheck.success) {
    const issue = fieldCheck.error.issues[0]?.message
    return issue
      ? localizeContractMessage(issue, activeLocale.value)
      : t('credentials.validation.fieldNameInvalid')
  }
  const cleanLabel = params.displayLabel.trim()
  if (!params.isOverwriteSlot && cleanLabel) {
    const labelCheck = CredentialFieldLabel.safeParse(cleanLabel)
    if (!labelCheck.success) {
      const issue = labelCheck.error.issues[0]?.message
      return issue
        ? localizeContractMessage(issue, activeLocale.value)
        : t('credentials.validation.fieldNameInvalid')
    }
  }
  if (!params.value) return t('credentials.validation.valueRequired')
  if (params.mode === 'new') {
    const slugCheck = CredentialSlug.safeParse(params.slug)
    if (!slugCheck.success) {
      const issue = slugCheck.error.issues[0]?.message
      return issue
        ? localizeContractMessage(issue, activeLocale.value)
        : t('credentials.validation.slugInvalid')
    }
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
  return null
}

export async function persistTypedCredentialCapture(params: {
  mode: ExtractCredentialMode
  slug: string
  label: string
  description: string
  scopeMode: 'scoped' | 'unscoped'
  scopeTouched: boolean
  allowedRealms: readonly string[]
  sourceRealms?: readonly string[]
  sourceContent: string
  targetCredentialId?: string
  fieldMeta: CredentialFieldMeta[]
  fields: Record<string, string>
  replacements: CredentialContentReplacement[]
  warningIndex?: number
  targetShortId?: string
  expectedVersion?: number
  submitHandler?: (payload: ExtractCredentialRequest) => Promise<ExtractCredentialResponse>
}): Promise<{
  credential: CredentialMeta
  response?: ExtractCredentialResponse
  replacedContent: string
  toastTitle: string
}> {
  const desc = params.description.trim()
  const explicitAllowedRealms = params.scopeMode === 'scoped' ? [...params.allowedRealms] : null
  // 未提供来源场域且未手动切换范围时省略 allowedRealms，交由服务端按记忆真实场域兜底收窄
  const omitAllowedRealms =
    Boolean(params.submitHandler) &&
    params.sourceRealms === undefined &&
    !params.scopeTouched &&
    params.scopeMode === 'unscoped'
  const baseCreate = {
    slug: params.slug.trim().toLowerCase(),
    label: params.label.trim(),
    ...(desc ? { description: desc } : {}),
  }

  let response: ExtractCredentialResponse | undefined
  let credential: CredentialMeta
  if (params.submitHandler) {
    response = await params.submitHandler({
      mode: params.mode,
      ...(params.mode === 'create'
        ? {
            ...baseCreate,
            ...(omitAllowedRealms ? {} : { allowedRealms: explicitAllowedRealms }),
          }
        : { credentialId: params.targetCredentialId! }),
      fieldMeta: params.fieldMeta,
      fields: params.fields,
      replacements: params.replacements,
      ...(params.warningIndex !== undefined ? { warningIndex: params.warningIndex } : {}),
      ...(params.targetShortId ? { targetShortId: params.targetShortId } : {}),
      ...(params.expectedVersion !== undefined ? { expectedVersion: params.expectedVersion } : {}),
    })
    credential = response.credential
  } else {
    credential =
      params.mode === 'create'
        ? await api.createCredential({
            ...baseCreate,
            allowedRealms: explicitAllowedRealms,
            fieldMeta: params.fieldMeta,
            fields: params.fields,
          })
        : await api.updateCredential(params.targetCredentialId!, {
            fields: params.fields,
            fieldMeta: params.fieldMeta,
          })
  }

  const replacedContent =
    response?.replacedContent ??
    (params.replacements.length
      ? applyContentReplacements(params.sourceContent, params.replacements)
      : params.sourceContent)
  const toastTitle = response?.autoApplied
    ? t('credentials.typedCapture.toastSavedReplacedAutoDone', { slug: credential.slug })
    : params.replacements.length
      ? t('credentials.typedCapture.toastSavedReplaced', { slug: credential.slug })
      : t('credentials.toast.saved', { slug: credential.slug })

  return {
    credential,
    ...(response ? { response } : {}),
    replacedContent,
    toastTitle,
  }
}
