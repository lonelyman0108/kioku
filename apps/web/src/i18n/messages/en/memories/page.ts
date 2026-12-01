import type { zhCNMemoriesPageMessages } from '../../zh-CN/memories/page'

export const enMemoriesPageMessages = {
  'memories.pageTitle': 'Memories',
  'memories.page.railTitle': 'Directory & Status',
  'memories.page.splitterLabel': 'Drag to resize list and detail panes',
  'memories.page.mainLabel': 'Memory details',
  'memories.page.emptyTitle': 'Select or create a memory',
  'memories.page.emptyDescription':
    'Pick a memory from the list, or start capturing new notes right away.',
  'memories.page.quickCapture': 'Quick capture',
  'memories.page.createMemory': 'New memory',
  'memories.page.goOrganize': 'Open Organize',
  'memories.page.batchStartedTidy': 'Started tidy task for {count} selected memories',
  'memories.page.batchStartedCross': 'Started dedupe & link task for {count} selected memories',
  'memories.page.batchAlreadyRunning': 'An organization task is already running',
  'memories.page.batchStartFailed': 'Failed to start batch organization',
  'memories.page.batchTidyTitle': 'Tidy {count} selected memories?',
  'memories.page.batchCrossTitle': 'Dedupe & link {count} selected memories?',
  'memories.page.batchTidyConsequence':
    'Calls the chat model to tidy each of the {count} selected memories.',
  'memories.page.batchCrossConsequence':
    'Calls the chat model to check for duplicates and links across the {count} selected memories.',
  'memories.page.batchSafeConsequence':
    'Results are saved as pending suggestions and will not modify existing memories directly.',
  'memories.page.batchAction': 'Start organizing',
} as const satisfies Record<keyof typeof zhCNMemoriesPageMessages, string>
