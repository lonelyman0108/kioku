import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { entries, entryEmbeddings } from '../../db/schema'
import { EntryService } from '../../memory/service'
import {
  entryInput,
  openTestDatabase,
  resetDatabase,
  saveTestModelEndpoint,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import {
  deterministicVector,
  startFakeOpenAi,
  type FakeOpenAiServer,
} from '../../testing/fakeOpenAi'
import { buildEmbeddingText, EMBEDDING_CONTENT_MAX_CHARS, embeddingContentHash } from '../text'
import { EMBED_BATCH_MAX_CHARS, embedEntryIds, type EmbedProgress } from '../worker'

const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

function expectVectorCloseTo(actual: readonly number[], expected: readonly number[]): void {
  expect(actual).toHaveLength(expected.length)
  let maxDiff = 0
  for (let i = 0; i < expected.length; i++) {
    const diff = Math.abs(actual[i]! - expected[i]!)
    if (diff > maxDiff) maxDiff = diff
  }
  expect(maxDiff).toBeLessThan(1e-5)
}

function extractEmbeddingInputs(requests: readonly { path: string; body: unknown }[]): string[][] {
  return requests
    .filter((req) => req.path.endsWith('/embeddings'))
    .map((req) => {
      const input = (req.body as { input?: unknown }).input
      return Array.isArray(input) ? input.map(String) : [String(input ?? '')]
    })
}

describe.skipIf(!testDatabaseUrl)('嵌入批处理字符预算与批量多行 UPSERT 集成测试', () => {
  let database: Database
  let fakeAi: FakeOpenAiServer

  beforeAll(async () => {
    database = await openTestDatabase()
    fakeAi = await startFakeOpenAi()
  })

  beforeEach(async () => {
    await resetDatabase(database)
    fakeAi.requests.length = 0
  })

  afterAll(async () => {
    await fakeAi.close()
    await database.close()
  })

  it('按字符预算拆批调用嵌入接口、完整保留长文尾部并批量写入数据库', async () => {
    const masterKey = testMasterKey()
    await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-embed-1024',
      apiKey: 'sk-test',
      enabled: true,
    })

    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )

    // 4 条约 7,500 字的长记忆：单条低于 8,000 字整篇保留，合计 ~30,000 字须按 24,000 字预算拆成 2 批（3 + 1）
    const createdIds: string[] = []
    for (let idx = 0; idx < 4; idx++) {
      const tailMarker = `tailmarker-${idx}-final-constraint`
      const body = `${'运维拓扑与发布流程规范说明。'.repeat(560)}\n## 尾部约束\n${tailMarker}`
      expect(body.length).toBeGreaterThan(7_000)
      expect(body.length).toBeLessThan(EMBEDDING_CONTENT_MAX_CHARS)

      const created = await entrySvc.create(
        consoleScope,
        entryInput({
          title: `超长运维手册-${idx}`,
          summary: `第 ${idx + 1} 份运维长文概要`,
          content: body,
        }),
      )
      createdIds.push(created.entry.id)
    }

    const progress: EmbedProgress[] = []
    const embedded = await embedEntryIds(database.db, masterKey, createdIds, undefined, (p) => {
      progress.push(p)
    })
    expect(embedded).toBe(4)

    const batchesSent = extractEmbeddingInputs(fakeAi.requests)
    expect(batchesSent.map((b) => b.length)).toEqual([3, 1])
    for (const batch of batchesSent) {
      const totalChars = batch.reduce((sum, text) => sum + text.length, 0)
      expect(totalChars).toBeLessThanOrEqual(EMBED_BATCH_MAX_CHARS)
    }
    const allSentTexts = batchesSent.flat().join('\n')
    for (let idx = 0; idx < 4; idx++) {
      expect(allSentTexts).toContain(`tailmarker-${idx}-final-constraint`)
    }

    expect(progress).toEqual([
      { processed: 0, total: 4, model: 'fake-embed-1024' },
      { processed: 3, total: 4, model: 'fake-embed-1024' },
      { processed: 4, total: 4, model: 'fake-embed-1024' },
    ])

    const dbRows = await database.db.select().from(entries).where(inArray(entries.id, createdIds))
    const embRows = await database.db
      .select()
      .from(entryEmbeddings)
      .where(inArray(entryEmbeddings.entryId, createdIds))
    expect(embRows).toHaveLength(4)

    const embByEntryId = new Map(embRows.map((row) => [row.entryId, row]))
    for (const row of dbRows) {
      const emb = embByEntryId.get(row.id)
      expect(emb).toBeDefined()
      const expectedText = buildEmbeddingText(row)
      expect(emb!.model).toBe('fake-embed-1024')
      expect(emb!.contentHash).toBe(embeddingContentHash(expectedText))
      const expectedVec = deterministicVector(expectedText)
      expectVectorCloseTo(emb!.embedding, expectedVec)
    }

    // 内容哈希未变化时再次调用应全部跳过，不发起新的嵌入请求
    const reqCountBefore = fakeAi.requests.length
    const rerunCount = await embedEntryIds(database.db, masterKey, createdIds)
    expect(rerunCount).toBe(0)
    expect(fakeAi.requests.length).toBe(reqCountBefore)
  })

  it('单条批量多行 UPSERT 同时覆盖冲突旧行与写入新增行，并跳过未变更词条', async () => {
    const masterKey = testMasterKey()
    await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-embed-1024',
      apiKey: 'sk-test',
      enabled: true,
    })

    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )

    const first = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '变更目标词条',
        content: '初始版本的架构约束说明 alphaorigin。',
      }),
    )
    const second = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '保持不变词条',
        content: '无需重复写入的稳定词条 betastable。',
      }),
    )
    const third = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '待首次嵌入词条',
        content: '本轮首次批量写入的新词条 gammanew。',
      }),
    )

    // 先写入前两条词条的向量，并将 updated_at 回拨一小时以便断言冲突更新刷新时间戳
    expect(await embedEntryIds(database.db, masterKey, [first.entry.id, second.entry.id])).toBe(2)
    await database.db
      .update(entryEmbeddings)
      .set({ updatedAt: sql`now() - interval '1 hour'` })
      .where(inArray(entryEmbeddings.entryId, [first.entry.id, second.entry.id]))

    const beforeRows = await database.db
      .select()
      .from(entryEmbeddings)
      .where(inArray(entryEmbeddings.entryId, [first.entry.id, second.entry.id]))
    const beforeById = new Map(beforeRows.map((row) => [row.entryId, row]))

    // 仅更新第一条词条正文
    await entrySvc.update(consoleScope, first.entry.shortId, {
      content: '修订后的架构约束说明 alpharevised。',
      expectedVersion: first.entry.version,
    })

    fakeAi.requests.length = 0
    const updatedCount = await embedEntryIds(database.db, masterKey, [
      first.entry.id,
      second.entry.id,
      third.entry.id,
    ])
    expect(updatedCount).toBe(2)

    const batchesSent = extractEmbeddingInputs(fakeAi.requests)
    expect(batchesSent).toHaveLength(1)
    expect(batchesSent[0]).toHaveLength(2)

    const afterRows = await database.db
      .select()
      .from(entryEmbeddings)
      .where(inArray(entryEmbeddings.entryId, [first.entry.id, second.entry.id, third.entry.id]))
    expect(afterRows).toHaveLength(3)
    const afterById = new Map(afterRows.map((row) => [row.entryId, row]))

    const [updatedFirstEntry] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, first.entry.id))
    const [thirdEntry] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, third.entry.id))

    const expectedFirstText = buildEmbeddingText(updatedFirstEntry!)
    const expectedThirdText = buildEmbeddingText(thirdEntry!)
    const expectedFirstHash = embeddingContentHash(expectedFirstText)
    const expectedThirdHash = embeddingContentHash(expectedThirdText)

    // 冲突行（first）：contentHash、embedding 与 updatedAt 均更新且向量与自身正文严格对应
    const afterFirst = afterById.get(first.entry.id)!
    const beforeFirst = beforeById.get(first.entry.id)!
    expect(afterFirst.contentHash).toBe(expectedFirstHash)
    expect(afterFirst.contentHash).not.toBe(beforeFirst.contentHash)
    expect(afterFirst.embedding).not.toEqual(beforeFirst.embedding)
    expectVectorCloseTo(afterFirst.embedding, deterministicVector(expectedFirstText))
    expect(afterFirst.updatedAt.getTime()).toBeGreaterThan(beforeFirst.updatedAt.getTime())

    // 未变更行（second）：哈希、向量与回拨后的 updatedAt 均保持原样
    const afterSecond = afterById.get(second.entry.id)!
    const beforeSecond = beforeById.get(second.entry.id)!
    expect(afterSecond.contentHash).toBe(beforeSecond.contentHash)
    expect(afterSecond.embedding).toEqual(beforeSecond.embedding)
    expect(afterSecond.updatedAt.getTime()).toBe(beforeSecond.updatedAt.getTime())

    // 新增行（third）：随同批次写入且向量与自身正文严格对应
    const afterThird = afterById.get(third.entry.id)!
    expect(afterThird.contentHash).toBe(expectedThirdHash)
    expect(afterThird.model).toBe('fake-embed-1024')
    expectVectorCloseTo(afterThird.embedding, deterministicVector(expectedThirdText))
  })
})
