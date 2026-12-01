import type { zhCNMemoriesMessages } from '../zh-CN/memories'
import { zhTWMemoriesBootMessages } from './memories/boot'
import { zhTWMemoriesCaptureMessages } from './memories/capture'
import { zhTWMemoriesEditorMessages } from './memories/editor'
import { zhTWMemoriesHistoryMessages } from './memories/history'
import { zhTWMemoriesListMessages } from './memories/list'
import { zhTWMemoriesPageMessages } from './memories/page'
import { zhTWMemoriesTidyMessages } from './memories/tidy'

export const zhTWMemoriesMessages = {
  ...zhTWMemoriesPageMessages,
  ...zhTWMemoriesListMessages,
  ...zhTWMemoriesEditorMessages,
  ...zhTWMemoriesHistoryMessages,
  ...zhTWMemoriesBootMessages,
  ...zhTWMemoriesCaptureMessages,
  ...zhTWMemoriesTidyMessages,
} as const satisfies Record<keyof typeof zhCNMemoriesMessages, string>
