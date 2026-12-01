import { useToast } from '@nuxt/ui/composables'

import { t } from '../i18n'

export interface CopyOptions {
  success?: string
  fallback?: string
}

// 复制到剪贴板并提示；浏览器不允许时提示手动复制
export function useCopy() {
  const toast = useToast()
  return async (text: string, options?: CopyOptions): Promise<boolean> => {
    const success = options?.success ?? t('common.copied')
    const fallback = options?.fallback ?? t('copy.manualFallback')
    try {
      await navigator.clipboard.writeText(text)
      toast.add({ title: success, color: 'success' })
      return true
    } catch {
      toast.add({ title: fallback, color: 'warning' })
      return false
    }
  }
}
