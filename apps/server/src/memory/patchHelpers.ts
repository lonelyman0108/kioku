import {
  applyCapturePatch,
  DEFAULT_LOCALE,
  ENTRY_CONTENT_MAX,
  localizeContractMessage,
  type EntryPatchInput,
  type Locale,
} from '@kioku/contracts'

import { localizedMemoryError } from './errors'

// 顺序原子应用单块或多块局部补丁（用户/MCP 更新允许 replace 传空串删行，并统一守卫最终正文非空与长度上限）
export function applyEntryContentPatches(
  initialContent: string,
  input: {
    content?: string | undefined
    patch?: EntryPatchInput | undefined
    patches?: readonly EntryPatchInput[] | undefined
  },
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (input.content !== undefined) return input.content

  const list =
    input.patches !== undefined ? input.patches : input.patch !== undefined ? [input.patch] : null
  if (!list) return initialContent

  const isMulti = input.patches !== undefined
  let nextContent = initialContent

  for (let i = 0; i < list.length; i++) {
    const patched = applyCapturePatch(nextContent, list[i]!, {
      allowEmptyReplacement: true,
      allowEmptyResult: true,
      skipLengthLimit: true,
    })
    if (!patched.ok) {
      const reason = localizeContractMessage(patched.reason, locale)
      if (isMulti) {
        throw localizedMemoryError(400, locale, 'memory.patchItemFailed', {
          index: i + 1,
          reason,
        })
      }
      throw localizedMemoryError(400, locale, 'memory.patchFailed', { reason })
    }
    nextContent = patched.content
  }

  if (!nextContent.trim()) {
    throw localizedMemoryError(400, locale, 'memory.patchEmptyResult')
  }
  if (nextContent.length > ENTRY_CONTENT_MAX) {
    throw localizedMemoryError(400, locale, 'memory.patchTooLong', { max: ENTRY_CONTENT_MAX })
  }

  return nextContent
}
