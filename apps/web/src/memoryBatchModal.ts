import { t } from './i18n'
import { icons } from './icons'

export type PendingMemoryBatchAction =
  | { kind: 'dream'; mode: 'tidy' | 'cross_memory' | 'standard'; shortIds: string[] }
  | { kind: 'trash_episodes'; shortIds: string[] }

export interface PendingMemoryBatchModalView {
  tone: 'primary' | 'error'
  title: string
  icon: string
  consequences: string[]
  action: string
}

export function buildPendingMemoryBatchModal(
  pending: PendingMemoryBatchAction | null,
): PendingMemoryBatchModalView | null {
  if (!pending) return null
  const count = pending.shortIds.length
  if (pending.kind === 'trash_episodes') {
    return {
      tone: 'error',
      title: t('memories.page.batchTrashEpisodeTitle', { count }),
      icon: icons.remove,
      consequences: [t('memories.page.batchTrashEpisodeConsequence', { count })],
      action: t('memories.page.batchTrashAction'),
    }
  }
  if (pending.mode === 'standard') {
    return {
      tone: 'primary',
      title: t('memories.page.batchStandardTitle', { count }),
      icon: icons.sparkles,
      consequences: [
        t('memories.page.batchStandardConsequence', { count }),
        t('memories.page.batchSafeConsequence'),
      ],
      action: t('memories.page.batchAction'),
    }
  }
  return {
    tone: 'primary',
    title: t(
      pending.mode === 'tidy' ? 'memories.page.batchTidyTitle' : 'memories.page.batchCrossTitle',
      { count },
    ),
    icon: pending.mode === 'tidy' ? icons.tidy : icons.links,
    consequences: [
      t(
        pending.mode === 'tidy'
          ? 'memories.page.batchTidyConsequence'
          : 'memories.page.batchCrossConsequence',
        { count },
      ),
      t('memories.page.batchSafeConsequence'),
    ],
    action: t('memories.page.batchAction'),
  }
}
