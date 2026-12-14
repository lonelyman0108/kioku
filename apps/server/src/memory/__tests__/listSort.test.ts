import { describe, expect, it } from 'vitest'

import { encodeTimeCursor } from '../../db/paging'
import { MemoryError } from '../errors'
import { buildEntryListSortSpec, resolveEntryListSort, shouldUseRecallSearch } from '../listSort'

describe('记忆列表排序解析与游标校验', () => {
  it('按 Tab、搜索词与显式 sort 决定是否走语义召回支路', () => {
    expect(shouldUseRecallSearch({ tab: 'all', q: '架构' })).toBe(true)
    expect(shouldUseRecallSearch({ tab: 'pinned', q: '架构', sort: 'relevance' })).toBe(true)
    expect(shouldUseRecallSearch({ tab: 'regular', q: '架构', sort: 'updated' })).toBe(false)
    expect(shouldUseRecallSearch({ tab: 'all', q: '   ' })).toBe(false)
    expect(shouldUseRecallSearch({ tab: 'trash', q: '架构' })).toBe(false)
    expect(shouldUseRecallSearch({ tab: 'episodes', q: '架构' })).toBe(false)
  })

  it('正确解析各视图默认排序与显式字段方向', () => {
    expect(resolveEntryListSort({ tab: 'all' })).toEqual({
      kind: 'timestamp',
      column: 'updatedAt',
      dir: 'desc',
    })
    expect(resolveEntryListSort({ tab: 'trash' })).toEqual({
      kind: 'timestamp',
      column: 'deletedAt',
      dir: 'desc',
    })
    expect(resolveEntryListSort({ tab: 'trash', order: 'asc' })).toEqual({
      kind: 'timestamp',
      column: 'deletedAt',
      dir: 'asc',
    })
    expect(resolveEntryListSort({ tab: 'trash', sort: 'deleted', order: 'asc' })).toEqual({
      kind: 'timestamp',
      column: 'deletedAt',
      dir: 'asc',
    })
    // 非回收站视图传入 sort=deleted 时安全回落为 updatedAt
    expect(resolveEntryListSort({ tab: 'all', sort: 'deleted', order: 'asc' })).toEqual({
      kind: 'timestamp',
      column: 'updatedAt',
      dir: 'asc',
    })
    expect(resolveEntryListSort({ tab: 'all', order: 'asc' })).toEqual({
      kind: 'timestamp',
      column: 'updatedAt',
      dir: 'asc',
    })
    expect(resolveEntryListSort({ tab: 'pinned', pinnedGroup: 'global_full' })).toEqual({
      kind: 'chars',
      dir: 'desc',
    })
    expect(
      resolveEntryListSort({ tab: 'pinned', pinnedGroup: 'global_full', order: 'asc' }),
    ).toEqual({
      kind: 'chars',
      dir: 'asc',
    })
    expect(
      resolveEntryListSort({
        tab: 'pinned',
        pinnedGroup: 'global_full',
        sort: 'updated',
        order: 'asc',
      }),
    ).toEqual({
      kind: 'timestamp',
      column: 'updatedAt',
      dir: 'asc',
    })
    expect(resolveEntryListSort({ tab: 'all', sort: 'created', order: 'asc' })).toEqual({
      kind: 'timestamp',
      column: 'createdAt',
      dir: 'asc',
    })
    expect(resolveEntryListSort({ tab: 'all', sort: 'recalled', order: 'asc' })).toEqual({
      kind: 'recalled',
      dir: 'asc',
    })
    expect(resolveEntryListSort({ tab: 'all', sort: 'chars', order: 'asc' })).toEqual({
      kind: 'chars',
      dir: 'asc',
    })
    expect(resolveEntryListSort({ tab: 'trash', q: '网络' })).toEqual({
      kind: 'relevance',
      query: '网络',
    })
    expect(resolveEntryListSort({ tab: 'episodes', q: '部署', sort: 'relevance' })).toEqual({
      kind: 'relevance',
      query: '部署',
    })
    expect(
      resolveEntryListSort({ tab: 'trash', q: '网络', sort: 'updated', order: 'asc' }),
    ).toEqual({
      kind: 'timestamp',
      column: 'updatedAt',
      dir: 'asc',
    })
  })

  it('拒绝非法或越界游标并抛出 400 MemoryError', () => {
    const id = '00000000-0000-4000-8000-000000000001'
    expect(() =>
      buildEntryListSortSpec({ kind: 'chars', dir: 'desc' }, 'not-base64-json', 'zh-CN'),
    ).toThrow(MemoryError)

    const overflowCursor = encodeTimeCursor('999999999999', id)
    expect(() =>
      buildEntryListSortSpec({ kind: 'chars', dir: 'asc' }, overflowCursor, 'zh-CN'),
    ).toThrow(MemoryError)
    expect(() =>
      buildEntryListSortSpec({ kind: 'relevance', query: 'abc' }, overflowCursor, 'zh-CN'),
    ).toThrow(MemoryError)
  })
})
