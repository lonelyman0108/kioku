import { EntryListQuery, type EntryListSortMode, type EntrySortDirection } from '@kioku/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { Database } from '../../db/client'
import { entries } from '../../db/schema'
import {
  entryInput,
  openTestDatabase,
  resetDatabase,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { EntryService } from '../service'

const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

describe.skipIf(!testDatabaseUrl)('记忆列表多维排序与游标翻页集成测试', () => {
  let database: Database
  let svc: EntryService

  beforeAll(async () => {
    database = await openTestDatabase()
    svc = new EntryService(database.db, testMasterKey(), null)
  })

  beforeEach(async () => {
    await resetDatabase(database)
  })

  afterAll(async () => {
    await database.close()
  })

  async function collectAllPages(params: {
    tab?: 'all' | 'pinned' | 'regular' | 'episodes' | 'trash'
    q?: string
    sort?: EntryListSortMode
    order?: EntrySortDirection
    limit: number
  }) {
    const out: string[] = []
    let cursor: string | undefined
    for (let guard = 0; guard < 20; guard++) {
      const page = await svc.listConsole(
        consoleScope,
        EntryListQuery.parse({ ...params, cursor }),
        'zh-CN',
      )
      out.push(...page.items.map((item) => item.title))
      if (!page.nextCursor) break
      cursor = page.nextCursor
    }
    return out
  }

  async function seedEntries() {
    const specs = [
      {
        title: '短篇老记忆',
        content: '简短正文',
        createdAt: new Date('2026-10-01T10:00:00.000Z'),
        updatedAt: new Date('2026-12-01T10:00:00.000Z'),
        lastRecalledAt: new Date('2026-12-14T10:00:00.000Z'),
      },
      {
        title: '中篇未召回',
        content: '这是一段中等长度的记忆正文内容，用于校验字数排序。',
        createdAt: new Date('2026-11-15T10:00:00.000Z'),
        updatedAt: new Date('2026-12-13T10:00:00.000Z'),
        lastRecalledAt: null,
      },
      {
        title: '长篇最新更新',
        content: '长篇正文内容'.repeat(30),
        createdAt: new Date('2026-11-01T10:00:00.000Z'),
        updatedAt: new Date('2026-12-14T12:00:00.000Z'),
        lastRecalledAt: new Date('2026-12-10T10:00:00.000Z'),
      },
      {
        title: '新创建未召回',
        content: '包含关键字备份的正文。',
        createdAt: new Date('2026-12-14T08:00:00.000Z'),
        updatedAt: new Date('2026-12-12T10:00:00.000Z'),
        lastRecalledAt: null,
      },
      {
        title: '备份专题指南',
        content: '关于数据库备份的说明。',
        createdAt: new Date('2026-11-20T10:00:00.000Z'),
        updatedAt: new Date('2026-12-05T10:00:00.000Z'),
        lastRecalledAt: new Date('2026-12-12T10:00:00.000Z'),
      },
    ]

    for (const s of specs) {
      const created = await svc.create(
        consoleScope,
        entryInput({ title: s.title, content: s.content }),
        'zh-CN',
      )
      await database.db
        .update(entries)
        .set({
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
          lastRecalledAt: s.lastRecalledAt,
        })
        .where(eq(entries.id, created.entry.id))
    }
  }

  it('支持更新时间、创建时间、字数的正/倒序及多页游标翻页不漏不重', async () => {
    await seedEntries()

    expect(await collectAllPages({ sort: 'updated', order: 'desc', limit: 2 })).toEqual([
      '长篇最新更新',
      '中篇未召回',
      '新创建未召回',
      '备份专题指南',
      '短篇老记忆',
    ])

    expect(await collectAllPages({ sort: 'updated', order: 'asc', limit: 2 })).toEqual([
      '短篇老记忆',
      '备份专题指南',
      '新创建未召回',
      '中篇未召回',
      '长篇最新更新',
    ])

    expect(await collectAllPages({ sort: 'created', order: 'desc', limit: 2 })).toEqual([
      '新创建未召回',
      '备份专题指南',
      '中篇未召回',
      '长篇最新更新',
      '短篇老记忆',
    ])

    expect(await collectAllPages({ sort: 'created', order: 'asc', limit: 2 })).toEqual([
      '短篇老记忆',
      '长篇最新更新',
      '中篇未召回',
      '备份专题指南',
      '新创建未召回',
    ])

    expect(await collectAllPages({ sort: 'chars', order: 'desc', limit: 2 })).toEqual([
      '长篇最新更新',
      '中篇未召回',
      '备份专题指南',
      '新创建未召回',
      '短篇老记忆',
    ])

    expect(await collectAllPages({ sort: 'chars', order: 'asc', limit: 2 })).toEqual([
      '短篇老记忆',
      '新创建未召回',
      '备份专题指南',
      '中篇未召回',
      '长篇最新更新',
    ])
  })

  it('召回时间降序将从未召回排后、升序将从未召回排最前，且多页翻页无漏重', async () => {
    await seedEntries()

    const descTitles = await collectAllPages({ sort: 'recalled', order: 'desc', limit: 2 })
    expect(descTitles.slice(0, 3)).toEqual(['短篇老记忆', '备份专题指南', '长篇最新更新'])
    expect(new Set(descTitles.slice(3))).toEqual(new Set(['中篇未召回', '新创建未召回']))

    const ascTitles = await collectAllPages({ sort: 'recalled', order: 'asc', limit: 2 })
    expect(new Set(ascTitles.slice(0, 2))).toEqual(new Set(['中篇未召回', '新创建未召回']))
    expect(ascTitles.slice(2)).toEqual(['长篇最新更新', '备份专题指南', '短篇老记忆'])
  })

  it('搜索态显式指定非相关度排序时按指定字段分页，回收站搜索默认按相关度优先', async () => {
    await seedEntries()

    // 搜索「备份」并显式按 updated desc：新创建未召回（12-12）应排在 备份专题指南（12-05）前面
    expect(await collectAllPages({ q: '备份', sort: 'updated', order: 'desc', limit: 1 })).toEqual([
      '新创建未召回',
      '备份专题指南',
    ])

    // 软删除这两条后在回收站搜索「备份」：标题命中的「备份专题指南」应排在仅正文命中的「新创建未召回」前面
    const all = await database.db.select({ id: entries.id, title: entries.title }).from(entries)
    for (const row of all) {
      if (row.title === '新创建未召回' || row.title === '备份专题指南') {
        await database.db
          .update(entries)
          .set({ deletedAt: new Date('2026-12-14T14:00:00.000Z') })
          .where(eq(entries.id, row.id))
      }
    }

    expect(await collectAllPages({ tab: 'trash', q: '备份', sort: 'relevance', limit: 1 })).toEqual(
      ['备份专题指南', '新创建未召回'],
    )
  })
})
