import { DrizzleQueryError } from 'drizzle-orm/errors'
import { describe, expect, it } from 'vitest'

import type { Tx } from '../../db/client'
import { insertWithAllocatedShortId } from '../shortId'

function uniqueErr(constraintName: string): DrizzleQueryError {
  const cause = Object.assign(new Error('duplicate key value violates unique constraint'), {
    code: '23505',
    constraint_name: constraintName,
  })
  return new DrizzleQueryError('insert into "entries" ("short_id") values ($1)', [], cause)
}

function fakeTx(): Tx {
  const tx = {
    transaction: async <T>(fn: (sp: Tx) => Promise<T>): Promise<T> => fn(tx as unknown as Tx),
  }
  return tx as unknown as Tx
}

describe('insertWithAllocatedShortId', () => {
  it('命中基线唯一约束名 entries_shortId_unique 时回滚并重试分配', async () => {
    const seen: string[] = []
    let calls = 0
    const res = await insertWithAllocatedShortId(fakeTx(), async (_sp, shortId) => {
      seen.push(shortId)
      calls += 1
      if (calls <= 2) throw uniqueErr('entries_shortId_unique')
      return `ok-${calls}`
    })

    expect(calls).toBe(3)
    expect(res.value).toBe('ok-3')
    expect(seen).toHaveLength(3)
  })

  it('连续碰撞 8 次后自动升位为 7 位短 ID 并兼容 snake_case 约束名', async () => {
    const seen: string[] = []
    let calls = 0
    const res = await insertWithAllocatedShortId(fakeTx(), async (_sp, shortId) => {
      seen.push(shortId)
      calls += 1
      if (calls <= 8) throw uniqueErr('entries_short_id_unique')
      return shortId
    })

    expect(calls).toBe(9)
    expect(seen[0]!.length).toBe(8) // m- + 6 位
    expect(res.shortId.length).toBe(9) // m- + 7 位
  })

  it('非短 ID 唯一约束冲突直接向外抛出不重试', async () => {
    let calls = 0
    await expect(
      insertWithAllocatedShortId(fakeTx(), async () => {
        calls += 1
        throw uniqueErr('entries_other_unique')
      }),
    ).rejects.toThrow('Failed query')
    expect(calls).toBe(1)
  })
})
