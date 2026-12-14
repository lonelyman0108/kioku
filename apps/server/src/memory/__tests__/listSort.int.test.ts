import {
  EntryListQuery,
  EntryListResponse,
  type EntryListSortMode,
  type EntrySortDirection,
} from '@kioku/contracts'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { Database } from '../../db/client'
import { entries } from '../../db/schema'
import {
  consoleHeaders,
  createOwnerSession,
  createTestApp,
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
    // 5 条样本总字数（title + content）严格互异：186 > 29 > 22 > 15 > 9
    const specs = [
      {
        title: '短篇老记忆',
        content: '简短正文',
        topics: ['notes'],
        createdAt: new Date('2026-10-01T10:00:00.000Z'),
        updatedAt: new Date('2026-12-01T10:00:00.000Z'),
        lastRecalledAt: new Date('2026-12-14T10:00:00.000Z'),
      },
      {
        title: '中篇未召回',
        content: '这是一段中等长度的记忆正文内容，用于校验字数排序。',
        topics: ['docker'],
        createdAt: new Date('2026-11-15T10:00:00.000Z'),
        updatedAt: new Date('2026-12-13T10:00:00.000Z'),
        lastRecalledAt: null,
      },
      {
        title: '长篇最新更新',
        content: '长篇正文内容'.repeat(30),
        topics: ['architecture'],
        createdAt: new Date('2026-11-01T10:00:00.000Z'),
        updatedAt: new Date('2026-12-14T12:00:00.000Z'),
        lastRecalledAt: new Date('2026-12-10T10:00:00.000Z'),
      },
      {
        title: '新创建未召回',
        content: '包含备份关键字正文',
        topics: ['docker', 'backup'],
        createdAt: new Date('2026-12-14T08:00:00.000Z'),
        updatedAt: new Date('2026-12-12T10:00:00.000Z'),
        lastRecalledAt: null,
      },
      {
        title: '备份专题指南',
        content: '关于数据库日常备份与恢复的说明。',
        topics: ['postgres', 'backup'],
        createdAt: new Date('2026-11-20T10:00:00.000Z'),
        updatedAt: new Date('2026-12-05T10:00:00.000Z'),
        lastRecalledAt: new Date('2026-12-12T10:00:00.000Z'),
      },
    ]

    for (const s of specs) {
      const created = await svc.create(
        consoleScope,
        entryInput({ title: s.title, content: s.content, topics: s.topics }),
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

  it('召回时间降序将从未召回排后、升序将从未召回排最前，且微秒平局跨页无漏重', async () => {
    await seedEntries()

    const descTitles = await collectAllPages({ sort: 'recalled', order: 'desc', limit: 2 })
    expect(descTitles.slice(0, 3)).toEqual(['短篇老记忆', '备份专题指南', '长篇最新更新'])
    expect(new Set(descTitles.slice(3))).toEqual(new Set(['中篇未召回', '新创建未召回']))

    const ascTitles = await collectAllPages({ sort: 'recalled', order: 'asc', limit: 2 })
    expect(new Set(ascTitles.slice(0, 2))).toEqual(new Set(['中篇未召回', '新创建未召回']))
    expect(ascTitles.slice(2)).toEqual(['长篇最新更新', '备份专题指南', '短篇老记忆'])

    // 写入带非零微秒的完全相同时间戳，验证 id tie-breaker 逐条翻页无漏重
    await database.db.execute(sql`
      update entries
      set updated_at = '2026-12-14T12:34:56.789123Z'::timestamptz,
          last_recalled_at = '2026-12-14T11:22:33.456789Z'::timestamptz
    `)

    for (const sort of ['updated', 'recalled'] as const) {
      for (const order of ['desc', 'asc'] as const) {
        const titles = await collectAllPages({ sort, order, limit: 1 })
        expect(titles).toHaveLength(5)
        expect(new Set(titles).size).toBe(5)
      }
    }
  })

  it('搜索态显式排序走 FTS 分词与多词命中，回收站支持删除时间排序，会话摘要与特殊符号搜索稳定', async () => {
    await seedEntries()

    // 多词 + 主题标签检索在显式切到 updated 排序时仍能通过 entries.fts 命中
    expect(
      await collectAllPages({ q: 'docker 备份', sort: 'updated', order: 'desc', limit: 2 }),
    ).toEqual(['新创建未召回'])

    // 搜索「备份」并显式按 updated desc：新创建未召回（12-12）排在 备份专题指南（12-05）前
    expect(await collectAllPages({ q: '备份', sort: 'updated', order: 'desc', limit: 1 })).toEqual([
      '新创建未召回',
      '备份专题指南',
    ])

    // 创建带特殊符号的会话摘要，验证 episodes 检索与 %/_/\ 与纯标点不报错
    const ep1 = await svc.create(
      consoleScope,
      entryInput({
        title: '部署复盘 100%_ok\\final',
        content: '会话摘要记录了网络排查步骤与回滚命令。',
      }),
      'zh-CN',
    )
    const ep2 = await svc.create(
      consoleScope,
      entryInput({
        title: '网络排查笔记',
        content: '包含关键字 100%_ok\\final 的补充说明。',
      }),
      'zh-CN',
    )
    await database.db
      .update(entries)
      .set({ kind: 'episode', updatedAt: new Date('2026-12-10T10:00:00.000Z') })
      .where(eq(entries.id, ep1.entry.id))
    await database.db
      .update(entries)
      .set({ kind: 'episode', updatedAt: new Date('2026-12-14T10:00:00.000Z') })
      .where(eq(entries.id, ep2.entry.id))

    expect(
      await collectAllPages({ tab: 'episodes', q: '100%_ok\\final', sort: 'relevance', limit: 1 }),
    ).toEqual(['部署复盘 100%_ok\\final', '网络排查笔记'])
    expect(
      await collectAllPages({ tab: 'episodes', q: '...', sort: 'relevance', limit: 2 }),
    ).toEqual([])
    expect(
      await collectAllPages({ tab: 'episodes', sort: 'updated', order: 'asc', limit: 1 }),
    ).toEqual(['部署复盘 100%_ok\\final', '网络排查笔记'])

    // 软删除两条正式记忆并设不同 deleted_at，验证回收站默认/显式 deleted 排序与相关度搜索
    const all = await database.db.select({ id: entries.id, title: entries.title }).from(entries)
    for (const row of all) {
      if (row.title === '新创建未召回') {
        await database.db
          .update(entries)
          .set({ deletedAt: new Date('2026-12-14T14:00:00.000Z') })
          .where(eq(entries.id, row.id))
      } else if (row.title === '备份专题指南') {
        await database.db
          .update(entries)
          .set({ deletedAt: new Date('2026-12-14T15:00:00.000Z') })
          .where(eq(entries.id, row.id))
      }
    }

    expect(await collectAllPages({ tab: 'trash', limit: 1 })).toEqual([
      '备份专题指南',
      '新创建未召回',
    ])
    expect(
      await collectAllPages({ tab: 'trash', sort: 'deleted', order: 'asc', limit: 1 }),
    ).toEqual(['新创建未召回', '备份专题指南'])
    expect(await collectAllPages({ tab: 'trash', q: '备份', sort: 'relevance', limit: 1 })).toEqual(
      ['备份专题指南', '新创建未召回'],
    )
  })

  it('HTTP 路由 /v1/console/entries 校验合法与非法 sort/order 参数并返回 lastRecalledAt', async () => {
    await seedEntries()
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const { cookie } = await createOwnerSession(database)

    const okRes = await app.request('/v1/console/entries?sort=chars&order=asc&limit=3', {
      headers: consoleHeaders(cookie),
    })
    expect(okRes.status).toBe(200)
    const okBody = EntryListResponse.parse(await okRes.json())
    expect(okBody.items.map((item) => item.title)).toEqual([
      '短篇老记忆',
      '新创建未召回',
      '备份专题指南',
    ])
    expect(okBody.items[0]!.lastRecalledAt).toBe('2026-12-14T10:00:00.000Z')
    expect(okBody.items[1]!.lastRecalledAt).toBeNull()

    const badSort = await app.request('/v1/console/entries?sort=bogus', {
      headers: consoleHeaders(cookie),
    })
    expect(badSort.status).toBe(400)

    const badOrder = await app.request('/v1/console/entries?sort=updated&order=sideways', {
      headers: consoleHeaders(cookie),
    })
    expect(badOrder.status).toBe(400)
  })
})
