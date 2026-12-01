// useColorMode 不从 @nuxt/ui/composables 导出。Nuxt UI 自己的组件（ColorModeButton）从 #imports 取，
// 这个名字由它的 Vite 插件解析，这里照做；类型见 tsconfig.app.json 的 paths，用例在 useColorPreference.test.ts
import { useColorMode } from '#imports'

import { t } from '../i18n'
import { icons } from '../icons'

export type ColorPreference = 'system' | 'light' | 'dark'

// 主题的三个选项。偏好由 Nuxt UI 的 color mode 记住，这里不另存一份；默认跟随系统
export const COLOR_PREFERENCES: { value: ColorPreference; label: string; icon: string }[] = [
  {
    value: 'system',
    get label() {
      return t('theme.system')
    },
    icon: icons.themeSystem,
  },
  {
    value: 'light',
    get label() {
      return t('theme.light')
    },
    icon: icons.themeLight,
  },
  {
    value: 'dark',
    get label() {
      return t('theme.dark')
    },
    icon: icons.themeDark,
  },
]

export function useColorPreference() {
  const mode = useColorMode()
  return {
    current: () => mode.preference ?? 'system',
    set: (value: ColorPreference) => {
      mode.preference = value
    },
  }
}
