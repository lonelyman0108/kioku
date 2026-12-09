import { InboxResponse, type DreamSuggestionKind } from '@kioku/contracts'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { dreamSuggestions } from '../../db/schema'
import { EntryService } from '../../memory/service'
import {
  entryInput,
  openTestDatabase,
  resetDatabase,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { DIRECTIVE_CONFLICT_PRIORITY } from '../directiveConflict'
import { loadInbox } from '../dream'

describe.skipIf(!testDatabaseUrl)('待确认建议按影响优先级排序集成测试', () => {
  let database: Database
  const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

  beforeAll(async () => {
    database = await openTestDatabase()
  })

  beforeEach(async () => {
    await resetDatabase(database)
  })

  afterAll(async () => {
    await database.close()
  })

  it('loadInbox 严格按 priority DESC -> 影响类型层级 -> createdAt DESC -> id DESC 排序', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )

    const formalA = await entrySvc.create(
      consoleScope,
      entryInput({ title: '正式记忆甲', content: '甲内容' }),
    )
    const formalB = await entrySvc.create(
      consoleScope,
      entryInput({ title: '正式记忆乙', content: '乙内容' }),
    )
    const formalC = await entrySvc.create(
      consoleScope,
      entryInput({ title: '正式记忆丙', content: '丙内容' }),
    )
    const episode = await entrySvc.writeEpisode({
      title: '会话摘要样本',
      content: '记录了一条长期工程规范。',
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
    })

    const baseTime = Date.parse('2026-11-01T00:00:00.000Z')
    const atMin = (minutes: number) => new Date(baseTime + minutes * 60_000)

    // 刻意让低影响度建议拥有更新的 createdAt，确保排序由 priority 与影响层级主导而非单纯时间倒序
    const seeded: Array<{
      id: string
      label: string
      kind: DreamSuggestionKind
      priority: number
      entryIds: string[]
      entryVersions: number[]
      keepId?: string | null
      createdAt: Date
    }> = [
      {
        id: '00000000-0000-4000-8000-000000000001',
        label: 'urgent_update_old',
        kind: 'update',
        priority: DIRECTIVE_CONFLICT_PRIORITY,
        entryIds: [formalA.entry.id],
        entryVersions: [formalA.entry.version],
        createdAt: atMin(1),
      },
      {
        id: '00000000-0000-4000-8000-000000000002',
        label: 'urgent_update_new',
        kind: 'update',
        priority: DIRECTIVE_CONFLICT_PRIORITY,
        entryIds: [formalB.entry.id],
        entryVersions: [formalB.entry.version],
        createdAt: atMin(2),
      },
      {
        id: '00000000-0000-4000-8000-000000000003',
        label: 'normal_update_older',
        kind: 'update',
        priority: 0,
        entryIds: [formalA.entry.id],
        entryVersions: [formalA.entry.version],
        createdAt: atMin(10),
      },
      {
        id: '00000000-0000-4000-8000-000000000004',
        label: 'normal_update_newer',
        kind: 'update',
        priority: 0,
        entryIds: [formalB.entry.id],
        entryVersions: [formalB.entry.version],
        createdAt: atMin(15),
      },
      {
        id: '00000000-0000-4000-8000-000000000005',
        label: 'merge_duplicates',
        kind: 'merge_duplicates',
        priority: 0,
        entryIds: [formalA.entry.id, formalB.entry.id],
        entryVersions: [formalA.entry.version, formalB.entry.version],
        keepId: formalA.entry.id,
        createdAt: atMin(20),
      },
      {
        id: '00000000-0000-4000-8000-000000000006',
        label: 'distill_episode',
        kind: 'distill_episode',
        priority: 0,
        entryIds: [episode.id],
        entryVersions: [1],
        createdAt: atMin(30),
      },
      {
        id: '00000000-0000-4000-8000-000000000007',
        label: 'adjust_boot_mode',
        kind: 'adjust_boot_mode',
        priority: 0,
        entryIds: [formalA.entry.id],
        entryVersions: [formalA.entry.version],
        createdAt: atMin(40),
      },
      {
        id: '00000000-0000-4000-8000-000000000008',
        label: 'mark_stale',
        kind: 'mark_stale',
        priority: 0,
        entryIds: [formalC.entry.id],
        entryVersions: [formalC.entry.version],
        createdAt: atMin(50),
      },
      {
        id: '00000000-0000-4000-8000-000000000009',
        label: 'link_entries',
        kind: 'link_entries',
        priority: 0,
        entryIds: [formalA.entry.id],
        entryVersions: [formalA.entry.version],
        createdAt: atMin(60),
      },
      {
        id: '00000000-0000-4000-8000-000000000010',
        label: 'tidy_same_time_low_id',
        kind: 'tidy',
        priority: 0,
        entryIds: [formalA.entry.id],
        entryVersions: [formalA.entry.version],
        createdAt: atMin(70),
      },
      {
        id: '00000000-0000-4000-8000-000000000011',
        label: 'tidy_same_time_high_id',
        kind: 'tidy',
        priority: 0,
        entryIds: [formalB.entry.id],
        entryVersions: [formalB.entry.version],
        createdAt: atMin(70),
      },
      {
        id: '00000000-0000-4000-8000-000000000012',
        label: 'tidy_newest',
        kind: 'tidy',
        priority: 0,
        entryIds: [formalC.entry.id],
        entryVersions: [formalC.entry.version],
        createdAt: atMin(80),
      },
    ]

    // 乱序写入数据库，避免依赖物理插入顺序
    const shuffled = [...seeded].reverse()
    await database.db.insert(dreamSuggestions).values(
      shuffled.map((item) => ({
        id: item.id,
        kind: item.kind,
        priority: item.priority,
        entryIds: item.entryIds,
        entryVersions: item.entryVersions,
        keepId: item.keepId ?? null,
        proposedContent:
          item.kind === 'update' ||
          item.kind === 'merge_duplicates' ||
          item.kind === 'distill_episode' ||
          item.kind === 'tidy'
            ? `修订内容：${item.label}`
            : null,
        proposedTitle:
          item.kind === 'distill_episode' || item.kind === 'merge_duplicates'
            ? `标题：${item.label}`
            : null,
        proposedBootMode: item.kind === 'adjust_boot_mode' ? ('index' as const) : null,
        proposedLinks:
          item.kind === 'link_entries' ? [{ targetShortId: formalB.entry.shortId }] : null,
        reason: item.label,
        fingerprint: `fp-${item.label}`,
        status: 'pending' as const,
        createdAt: item.createdAt,
      })),
    )

    const inbox = InboxResponse.parse(await loadInbox(database.db))
    expect(inbox.items.map((item) => item.reason)).toEqual([
      'urgent_update_new',
      'urgent_update_old',
      'normal_update_newer',
      'normal_update_older',
      'merge_duplicates',
      'distill_episode',
      'adjust_boot_mode',
      'mark_stale',
      'link_entries',
      'tidy_newest',
      'tidy_same_time_high_id',
      'tidy_same_time_low_id',
    ])
  })
})
