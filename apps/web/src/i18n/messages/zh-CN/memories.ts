import { zhCNMemoriesCaptureMessages } from './memories/capture'
import { zhCNMemoriesEditorMessages } from './memories/editor'
import { zhCNMemoriesHistoryMessages } from './memories/history'
import { zhCNMemoriesListMessages } from './memories/list'
import { zhCNMemoriesPageMessages } from './memories/page'
import { zhCNMemoriesTidyMessages } from './memories/tidy'

export const zhCNMemoriesMessages = {
  ...zhCNMemoriesPageMessages,
  ...zhCNMemoriesListMessages,
  ...zhCNMemoriesEditorMessages,
  ...zhCNMemoriesHistoryMessages,
  ...zhCNMemoriesCaptureMessages,
  ...zhCNMemoriesTidyMessages,
} as const
