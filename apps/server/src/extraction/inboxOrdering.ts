import { desc, sql, type SQL } from 'drizzle-orm'

import { dreamSuggestions } from '../db/schema'

// 按影响度排序待确认建议：高优指令冲突置顶，其次按建议类型影响层级，最后按时间与 ID 降序确定性排列
export function inboxOrderByClauses(): SQL[] {
  return [
    desc(dreamSuggestions.priority),
    sql`case ${dreamSuggestions.kind} when 'update' then 1 when 'merge_duplicates' then 2 when 'distill_episode' then 3 when 'adjust_boot_mode' then 4 when 'mark_stale' then 5 when 'link_entries' then 6 when 'tidy' then 7 else 8 end asc`,
    desc(dreamSuggestions.createdAt),
    desc(dreamSuggestions.id),
  ]
}
