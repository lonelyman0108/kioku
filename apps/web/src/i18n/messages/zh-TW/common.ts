import type { zhCNCommonMessages } from '../zh-CN/common'
import { zhTWCommonAuthMessages } from './common/auth'
import { zhTWCommonBaseMessages } from './common/base'
import { zhTWCommonHelpersMessages } from './common/helpers'
import { zhTWCommonKeyFiltersMessages } from './common/keyFilters'
import { zhTWCommonLabelsMessages } from './common/labels'
import { zhTWCommonUiMessages } from './common/ui'

export const zhTWCommonMessages = {
  ...zhTWCommonBaseMessages,
  ...zhTWCommonLabelsMessages,
  ...zhTWCommonKeyFiltersMessages,
  ...zhTWCommonHelpersMessages,
  ...zhTWCommonUiMessages,
  ...zhTWCommonAuthMessages,
} as const satisfies Record<keyof typeof zhCNCommonMessages, string>
