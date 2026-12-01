import type { zhCNCommonMessages } from '../zh-CN/common'
import { enCommonAuthMessages } from './common/auth'
import { enCommonBaseMessages } from './common/base'
import { enCommonHelpersMessages } from './common/helpers'
import { enCommonKeyFiltersMessages } from './common/keyFilters'
import { enCommonLabelsMessages } from './common/labels'
import { enCommonUiMessages } from './common/ui'

export const enCommonMessages = {
  ...enCommonBaseMessages,
  ...enCommonLabelsMessages,
  ...enCommonKeyFiltersMessages,
  ...enCommonHelpersMessages,
  ...enCommonUiMessages,
  ...enCommonAuthMessages,
} as const satisfies Record<keyof typeof zhCNCommonMessages, string>
