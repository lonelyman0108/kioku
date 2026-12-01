import type { zhCNMemoriesMessages } from '../zh-CN/memories'
import { enMemoriesBootMessages } from './memories/boot'
import { enMemoriesCaptureMessages } from './memories/capture'
import { enMemoriesEditorMessages } from './memories/editor'
import { enMemoriesHistoryMessages } from './memories/history'
import { enMemoriesListMessages } from './memories/list'
import { enMemoriesPageMessages } from './memories/page'
import { enMemoriesTidyMessages } from './memories/tidy'

export const enMemoriesMessages = {
  ...enMemoriesPageMessages,
  ...enMemoriesListMessages,
  ...enMemoriesEditorMessages,
  ...enMemoriesHistoryMessages,
  ...enMemoriesBootMessages,
  ...enMemoriesCaptureMessages,
  ...enMemoriesTidyMessages,
} as const satisfies Record<keyof typeof zhCNMemoriesMessages, string>
