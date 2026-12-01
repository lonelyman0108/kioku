import { zhCNCommonAuthMessages } from './common/auth'
import { zhCNCommonBaseMessages } from './common/base'
import { zhCNCommonHelpersMessages } from './common/helpers'
import { zhCNCommonKeyFiltersMessages } from './common/keyFilters'
import { zhCNCommonLabelsMessages } from './common/labels'
import { zhCNCommonUiMessages } from './common/ui'

export const zhCNCommonMessages = {
  ...zhCNCommonBaseMessages,
  ...zhCNCommonLabelsMessages,
  ...zhCNCommonKeyFiltersMessages,
  ...zhCNCommonHelpersMessages,
  ...zhCNCommonUiMessages,
  ...zhCNCommonAuthMessages,
} as const
