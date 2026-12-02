import { describe, expect, it, vi } from 'vitest'

import type { Db } from '../../db/client'
import { dreamSuggestions, entries, settings } from '../../db/schema'
import { countTidyPending, loadSlugIndexIfNeeded } from '../tidyQueries'

describe('tidyQueries 惰性索引与邮戳缓存', () => {
  it('loadSlugIndexIfNeeded 仅在正文存在旧路径或非短 ID 双链时查询词条表', async () => {
    const select = vi.fn(() => ({
      from: () => ({
        where: () => ({
          orderBy: async () => [
            {
              id: '10000000-0000-4000-8000-000000000001',
              shortId: 'm-234abc',
              title: '主数据库配置',
              realms: [],
              topics: ['db-main'],
              projects: [],
            },
          ],
        }),
      }),
    }))
    const fakeDb = { select } as unknown as Db

    const emptyIndex = await loadSlugIndexIfNeeded(fakeDb, [
      { content: '常规正文，引用 [[m-234abc]] 无需旧引用索引。' },
    ])
    expect(emptyIndex.size).toBe(0)
    expect(select).not.toHaveBeenCalled()

    const loadedIndex = await loadSlugIndexIfNeeded(fakeDb, [
      { content: '仍残留旧链接 infra://hosts/db-main 需要改写。' },
    ])
    expect(loadedIndex.get('db-main')?.shortId).toBe('m-234abc')
    expect(select).toHaveBeenCalledTimes(1)
  })

  it('countTidyPending 在邮戳未变时命中缓存且不重读词条正文，邮戳变动后立即重算', async () => {
    let stamp = '1:1:t1:id1:id1|0:::|'
    let rows: Array<{
      id: string
      title: string
      summary: string | null
      content: string
      isPinned: boolean
      bootMode: 'none' | 'index' | 'full'
      topics: string[]
      version: number
    }> = [
      {
        id: '10000000-0000-4000-8000-000000000001',
        title: '缺少概要的目录常驻记忆',
        summary: null,
        content: '简短正文',
        isPinned: true,
        bootMode: 'index',
        topics: ['ops'],
        version: 1,
      },
    ]

    const select = vi.fn(() => ({
      from: (table: unknown) => {
        if (table === entries) {
          return { where: async () => rows }
        }
        if (table === dreamSuggestions) {
          return { where: async () => [] }
        }
        if (table === settings) {
          return { where: () => ({ limit: async () => [] }) }
        }
        return { where: async () => [] }
      },
    }))
    const execute = vi.fn(async () => [{ stamp }])
    const fakeDb = { select, execute } as unknown as Db

    expect(await countTidyPending(fakeDb)).toBe(1)
    expect(select).toHaveBeenCalledTimes(3)

    // 邮戳不变：直接命中缓存，不再查询 entries/dream_suggestions/settings
    expect(await countTidyPending(fakeDb)).toBe(1)
    expect(select).toHaveBeenCalledTimes(3)
    expect(execute).toHaveBeenCalledTimes(2)

    // 邮戳变动：重新扫描并刷新缓存
    stamp = '1:2:t2:id1:id1|0:::|'
    rows = [{ ...rows[0]!, summary: '已补充现行概要。', version: 2 }]
    expect(await countTidyPending(fakeDb)).toBe(0)
    expect(select).toHaveBeenCalledTimes(6)
  })
})
