import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { EMBEDDING_DIMENSIONS, entryEmbeddings } from '../../db/schema'
import { EntryService } from '../../memory/service'
import {
  entryInput,
  openTestDatabase,
  resetDatabase,
  saveTestModelEndpoint,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { startFakeOpenAi, type FakeOpenAiServer } from '../../testing/fakeOpenAi'
import { findVectorPairsForSeeds } from '../crossMemory'
import { runDream } from '../dream'

const CONSOLE = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

function unitVec(x: number, y: number, z = 0): number[] {
  const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
  const norm = Math.hypot(x, y, z) || 1
  vec[0] = x / norm
  vec[1] = y / norm
  vec[2] = z / norm
  return vec
}

describe.skipIf(!testDatabaseUrl)('crossMemory 向量对去对称重复边集成测试', () => {
  let database: Database
  let fakeAi: FakeOpenAiServer

  beforeAll(async () => {
    database = await openTestDatabase()
    fakeAi = await startFakeOpenAi()
  })

  afterAll(async () => {
    await fakeAi.close()
    await database.close()
  })

  beforeEach(async () => {
    await resetDatabase(database)
    fakeAi.requests.length = 0
  })

  it('findVectorPairsForSeeds 在全种子集合去对称重复、单种子/混合集合保留跨向非种子邻居', async () => {
    const masterKey = testMasterKey()
    const credSvc = new CredentialService(database.db, masterKey)
    const entrySvc = new EntryService(database.db, masterKey, credSvc, null)

    const e1 = (await entrySvc.create(CONSOLE, entryInput({ title: '节点甲', content: '正文甲' })))
      .entry
    const e2 = (await entrySvc.create(CONSOLE, entryInput({ title: '节点乙', content: '正文乙' })))
      .entry
    const e3 = (await entrySvc.create(CONSOLE, entryInput({ title: '节点丙', content: '正文丙' })))
      .entry

    // 按 UUID 字典序排列，确定性覆盖 a < b 与 a > b 两种方向
    const [low, mid, high] = [e1, e2, e3].sort((x, y) => x.id.localeCompare(y.id)) as [
      typeof e1,
      typeof e2,
      typeof e3,
    ]

    // 三条向量两两余弦均 > 0.9，且配对相似度有轻微区分便于排序验证
    await database.db.insert(entryEmbeddings).values([
      { entryId: low.id, model: 'test-emb', contentHash: 'h-low', embedding: unitVec(1, 0, 0) },
      { entryId: mid.id, model: 'test-emb', contentHash: 'h-mid', embedding: unitVec(1, 0.1, 0) },
      {
        entryId: high.id,
        model: 'test-emb',
        contentHash: 'h-high',
        embedding: unitVec(1, 0.25, 0),
      },
    ])

    // 1) 全部都在 seeds 中：3 个节点应返回恰好 3 条无向唯一对（严格 entry_a < entry_b），无对称重复
    const allPairs = await findVectorPairsForSeeds(database.db, [low.id, mid.id, high.id], 0.8, 10)
    expect(allPairs).toHaveLength(3)
    for (const pair of allPairs) {
      expect(pair.entry_a < pair.entry_b).toBe(true)
    }
    const allKeys = allPairs.map((p) => `${p.entry_a}|${p.entry_b}`).sort()
    expect(allKeys).toEqual(
      [`${low.id}|${mid.id}`, `${low.id}|${high.id}`, `${mid.id}|${high.id}`].sort(),
    )

    // limit=2 时应返回 2 条不同的唯一对，而不是把同一对的正反两条塞满配额
    const limitedPairs = await findVectorPairsForSeeds(
      database.db,
      [low.id, mid.id, high.id],
      0.8,
      2,
    )
    expect(limitedPairs).toHaveLength(2)
    const undirectedKeys = new Set(
      limitedPairs.map((p) =>
        p.entry_a < p.entry_b ? `${p.entry_a}|${p.entry_b}` : `${p.entry_b}|${p.entry_a}`,
      ),
    )
    expect(undirectedKeys.size).toBe(2)

    // 2) 单种子 mid（low.id < mid.id < high.id）：必须同时保留 (mid, low) 与 (mid, high)，绝不丢失 UUID 更小的非种子邻居
    const singleSeedPairs = await findVectorPairsForSeeds(database.db, [mid.id], 0.8, 10)
    expect(singleSeedPairs).toHaveLength(2)
    expect(singleSeedPairs.every((p) => p.entry_a === mid.id)).toBe(true)
    expect(singleSeedPairs.map((p) => p.entry_b).sort()).toEqual([low.id, high.id].sort())

    // 3) 混合集合 seeds = [mid, high]、非种子 = [low]：保留 (mid, low)、(high, low) 及唯一一条 (mid, high)，不返回 (high, mid)
    const mixedPairs = await findVectorPairsForSeeds(database.db, [mid.id, high.id], 0.8, 10)
    expect(mixedPairs).toHaveLength(3)
    expect(mixedPairs.map((p) => `${p.entry_a}|${p.entry_b}`).sort()).toEqual(
      [`${mid.id}|${low.id}`, `${high.id}|${low.id}`, `${mid.id}|${high.id}`].sort(),
    )
  })

  it('双方均为种子且 SQL 去对称后，中等相似度单向可流转场域仍会为较大 UUID 的种子补充反向双链候选', async () => {
    const masterKey = testMasterKey()
    await saveTestModelEndpoint(database.db, masterKey, 'chat_llm', {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-chat',
      apiKey: 'sk-chat',
      enabled: true,
    })

    const credSvc = new CredentialService(database.db, masterKey)
    const entrySvc = new EntryService(database.db, masterKey, credSvc, null)

    // 创建两条记忆，再把 UUID 较小的设为全局（realms: []），UUID 较大的设为 work（realms: ['work']）。
    // 场域流转规则允许 work -> [] 建链，禁止 [] -> work 建链；
    // SQL 去对称只返回 (smallerUuid, largerUuid)，消费侧必须补齐 largerUuid -> smallerUuid 候选。
    const first = (
      await entrySvc.create(CONSOLE, entryInput({ title: '候选一', content: '通用部署前置说明。' }))
    ).entry
    const second = (
      await entrySvc.create(CONSOLE, entryInput({ title: '候选二', content: '工作环境部署步骤。' }))
    ).entry
    const [smaller, larger] = first.id < second.id ? [first, second] : [second, first]

    await entrySvc.update(CONSOLE, smaller.shortId, { realms: [], expectedVersion: 1 })
    await entrySvc.update(CONSOLE, larger.shortId, { realms: ['work'], expectedVersion: 1 })

    // 构造中等相似度（cos ≈ 0.78，介于 LINK_COSINE_MIN=0.70 与 CLUSTER_COSINE_THRESHOLD=0.84 之间）
    const vecA = unitVec(1, 0, 0)
    const vecB = unitVec(0.78, Math.sqrt(1 - 0.78 * 0.78), 0)
    await database.db.insert(entryEmbeddings).values([
      { entryId: smaller.id, model: 'test-emb', contentHash: 'h-small', embedding: vecA },
      { entryId: larger.id, model: 'test-emb', contentHash: 'h-large', embedding: vecB },
    ])

    let linkTaskMatched = false
    fakeAi.setChatHandler((messages) => {
      const userText = messages.find((m) => m.role === 'user')?.content ?? ''
      if (userText.includes('## 核心记忆') && userText.includes('## 尚未互链的相关候选记忆')) {
        const [corePart = '', candPart = ''] = userText.split('## 尚未互链的相关候选记忆')
        if (corePart.includes(larger.shortId) && candPart.includes(smaller.shortId)) {
          linkTaskMatched = true
          return JSON.stringify({
            suggestions: [
              {
                kind: 'link_entries',
                target_short_ids: [larger.shortId],
                links: [{ target_short_id: smaller.shortId }],
                reason: '工作环境部署步骤依赖通用部署前置说明',
              },
            ],
          })
        }
      }
      return JSON.stringify({ suggestions: [] })
    })

    const out = await runDream(database.db, masterKey, {
      runId: 'cross-sym-link-check',
      trigger: 'manual',
      mode: 'cross_memory',
      scope: 'full_corpus',
      limit: 6,
      locale: 'zh-CN',
    })

    expect(out.outcome).toBe('ok')
    expect(linkTaskMatched).toBe(true)
    expect(out.suggested).toBe(1)
  })
})
