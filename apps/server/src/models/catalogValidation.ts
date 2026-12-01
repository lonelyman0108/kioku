import {
  DEFAULT_LOCALE,
  type Locale,
  type ModelBindingsConfig,
  type ModelKind,
  type ModelRef,
} from '@kioku/contracts'

import { t } from '../i18n'
import { MemoryError } from '../memory/errors'
import type { StoredModelProvider } from './store'

export function validateCatalogReferences(
  providers: readonly StoredModelProvider[],
  bindings: ModelBindingsConfig,
  locale: Locale = DEFAULT_LOCALE,
): void {
  const providerById = new Map<string, StoredModelProvider>()
  for (const p of providers) {
    if (providerById.has(p.id)) throw new MemoryError(400, t(locale, 'models.duplicateProviderId'))
    const modelIds = new Set<string>()
    for (const m of p.models) {
      if (modelIds.has(m.id)) {
        throw new MemoryError(400, t(locale, 'models.duplicateModelIdInProvider', { name: p.name }))
      }
      modelIds.add(m.id)
    }
    providerById.set(p.id, p)
  }
  const slotChecks: { ref: ModelRef | null; expectedKind: ModelKind; label: string }[] = [
    {
      ref: bindings.embedding.modelRef,
      expectedKind: 'embedding',
      label: t(locale, 'models.slotEmbedding'),
    },
    {
      ref: bindings.organize.modelRef,
      expectedKind: 'chat_llm',
      label: t(locale, 'models.slotOrganize'),
    },
  ]
  if (bindings.fast.mode === 'custom') {
    slotChecks.push({
      ref: bindings.fast.modelRef,
      expectedKind: 'chat_llm',
      label: t(locale, 'models.slotFast'),
    })
  }
  const missingSlots: string[] = []
  for (const check of slotChecks) {
    if (!check.ref) continue
    const provider = providerById.get(check.ref.providerId)
    const model = provider?.models.find((m) => m.id === check.ref!.modelId)
    if (!model) {
      missingSlots.push(check.label)
      continue
    }
    if (model.kind !== check.expectedKind) {
      const kind = t(
        locale,
        check.expectedKind === 'embedding' ? 'models.kindEmbedding' : 'models.kindChat',
      )
      throw new MemoryError(400, t(locale, 'models.slotKindMismatch', { slot: check.label, kind }))
    }
  }
  if (missingSlots.length > 0) {
    const slots =
      locale === 'en'
        ? missingSlots.map((s) => `"${s}"`).join(', ')
        : missingSlots.map((s) => `「${s}」`).join('')
    throw new MemoryError(400, t(locale, 'models.missingSlotRefs', { slots }))
  }
}
