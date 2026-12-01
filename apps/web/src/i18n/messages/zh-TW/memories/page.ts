import type { zhCNMemoriesPageMessages } from '../../zh-CN/memories/page'

export const zhTWMemoriesPageMessages = {
  'memories.pageTitle': '記憶',
  'memories.page.railTitle': '目錄與狀態',
  'memories.page.splitterLabel': '拖曳調整清單與詳情寬度',
  'memories.page.mainLabel': '記憶詳情',
  'memories.page.emptyTitle': '選擇或新建一條記憶',
  'memories.page.emptyDescription': '從左側目錄與清單切換記憶，或直接使用隨手記與新建沉澱內容。',
  'memories.page.quickCapture': '隨手記',
  'memories.page.createMemory': '新建記憶',
  'memories.page.goOrganize': '前往整理',
  'memories.page.batchStartedTidy': '已發起所選 {count} 條記憶的規範整理任務',
  'memories.page.batchStartedCross': '已發起所選 {count} 條記憶的查重與關聯任務',
  'memories.page.batchAlreadyRunning': '已有整理任務正在執行',
  'memories.page.batchStartFailed': '發起批次整理失敗',
  'memories.page.batchTidyTitle': '對所選 {count} 條記憶發起規範整理？',
  'memories.page.batchCrossTitle': '對所選 {count} 條記憶發起查重與關聯？',
  'memories.page.batchTidyConsequence': '將對所選 {count} 條記憶呼叫對話模型執行逐條規範整理。',
  'memories.page.batchCrossConsequence': '將對所選 {count} 條記憶呼叫對話模型執行查重與關聯。',
  'memories.page.batchSafeConsequence': '整理結果僅寫入待確認建議，不會直接修改現有記憶。',
  'memories.page.batchAction': '開始整理',
} as const satisfies Record<keyof typeof zhCNMemoriesPageMessages, string>
