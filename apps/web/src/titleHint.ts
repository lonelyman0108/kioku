import {
  CHANGE_SUMMARY_MAX,
  ENTRY_TITLE_RECOMMENDED_MAX,
  getTitleVisualLength,
  isTitleDirty,
  lintEntryHygiene,
  splitTitleLogSuffix,
  type HygieneWarning,
} from '@kioku/contracts'

import { t } from './i18n'

export interface TitleHintResult {
  dirty: boolean
  warnings: HygieneWarning[]
  message: string | null
  splittable: { cleanTitle: string; extractedNote: string } | null
}

// 标题非阻断轻提示：检测超长标题或夹带日期、更新日志后缀，并提供可拆出的干净短标题
export function analyzeTitleHint(
  title: string,
  content = '',
  mode: 'edit' | 'create' = 'edit',
): TitleHintResult {
  const trimmed = title.trim()
  if (!trimmed) {
    return { dirty: false, warnings: [], message: null, splittable: null }
  }

  const visualLen = getTitleVisualLength(trimmed)
  const warnings: HygieneWarning[] = lintEntryHygiene({ title: trimmed, content })
    .filter((w) => w.code === 'title_too_long' || w.code === 'title_has_date_or_log')
    .map((w) => ({
      code: w.code,
      message:
        w.code === 'title_too_long'
          ? t('titleHint.tooLong', {
              length: visualLen,
              max: ENTRY_TITLE_RECOMMENDED_MAX,
            })
          : mode === 'create'
            ? t('titleHint.createLog')
            : t('titleHint.editLog'),
    }))
  const dirty = isTitleDirty(trimmed)
  const splittable = splitTitleLogSuffix(trimmed)

  let message: string | null = null
  if (warnings.length > 0) {
    const hasLog = warnings.some((w) => w.code === 'title_has_date_or_log')
    const hasLong = warnings.some((w) => w.code === 'title_too_long')
    if (mode === 'create') {
      if (hasLog && hasLong) {
        message = t('titleHint.createLongAndLog', {
          length: visualLen,
          max: ENTRY_TITLE_RECOMMENDED_MAX,
        })
      } else if (hasLog) {
        message = t('titleHint.createLog')
      } else {
        message = warnings[0]!.message
      }
    } else if (hasLog && hasLong) {
      message = t('titleHint.editLongAndLog', {
        length: visualLen,
        max: ENTRY_TITLE_RECOMMENDED_MAX,
      })
    } else {
      message = warnings[0]!.message
    }
  }

  return { dirty, warnings, message, splittable }
}

// 将拆出的标题后缀合并进已有变更说明，避免重复拼接并严格控制在长度上限内
export function appendExtractedChangeNote(existing: string, extractedNote: string): string {
  const cleanExisting = existing.trim()
  const cleanNote = extractedNote.trim()
  if (!cleanNote) return cleanExisting.slice(0, CHANGE_SUMMARY_MAX)
  if (!cleanExisting) return cleanNote.slice(0, CHANGE_SUMMARY_MAX)
  if (cleanExisting.includes(cleanNote)) return cleanExisting.slice(0, CHANGE_SUMMARY_MAX)
  return `${cleanExisting}${t('common.semicolonSep')}${cleanNote}`.slice(0, CHANGE_SUMMARY_MAX)
}
