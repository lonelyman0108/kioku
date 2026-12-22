import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { serializeEpisodeSignals } from '@kioku/contracts'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { connect, type Database } from '../../db/client'
import { EMBEDDING_DIMENSIONS, entries, entryEmbeddings, settings } from '../../db/schema'
import { writeEpisodeRecord } from '../../extraction/rollingEpisode'
import { EntryService } from '../../memory/service'
import { ModelClientError } from '../../models/client'
import { loadResolvedModelForSlot } from '../../models/store'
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
import { saveModelCatalogWithEmbeddingSync } from '../catalogTransition'
import {
  countMissingEmbeddings,
  countPendingBackfillEmbeddings,
  EMBEDDING_TEXT_VERSION_SETTING_KEY,
  runBackfillEmbeddings,
} from '../jobs'
import {
  buildEmbeddingText,
  EMBEDDING_CONTENT_FALLBACK_CHARS,
  EMBEDDING_CONTENT_MAX_CHARS,
  EMBEDDING_TEXT_VERSION,
  embeddingContentHash,
} from '../text'
import {
  EMBED_BATCH_MAX_CHARS,
  embedEntryIds,
  purgeStaleEmbeddings,
  type EmbedProgress,
} from '../worker'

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

    const entrySvc = new EntryService(database.db, masterKey, null)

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

    const entrySvc = new EntryService(database.db, masterKey, null)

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

  it('嵌入文本版本升级后补齐任务自动重算已有超长记忆的旧哈希向量，并记录版本避免重复扫描', async () => {
    const masterKey = testMasterKey()
    await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-embed-1024',
      apiKey: 'sk-test',
      enabled: true,
    })

    const entrySvc = new EntryService(database.db, masterKey, null)

    const shortCreated = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '常规短记忆',
        content: '简短的日常开发规范，新旧上限生成的嵌入文本完全一致。',
      }),
    )
    const longBody = [
      '## 前段背景',
      '集群节点网络拓扑与端口规划说明。'.repeat(360),
      '',
      '## 尾部灾备要求',
      '升级后必须纳入向量的尾部灾备核对标记 legacytailtoken。',
    ].join('\n')
    expect(longBody.length).toBeGreaterThan(EMBEDDING_CONTENT_FALLBACK_CHARS)
    expect(longBody.length).toBeLessThan(EMBEDDING_CONTENT_MAX_CHARS)

    const longCreated = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '历史超长运维手册',
        summary: '覆盖升级前已按旧上限嵌入的长文档',
        content: longBody,
      }),
    )

    const [shortRow] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, shortCreated.entry.id))
    const [longRow] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, longCreated.entry.id))

    // 模拟历史库：两条记忆均已有向量行，其中长文为旧 2,500 字上限下的哈希与向量，且 settings 未记录版本号
    const shortText = buildEmbeddingText(shortRow!)
    const staleLongText = buildEmbeddingText(longRow!, EMBEDDING_CONTENT_FALLBACK_CHARS)
    const freshLongText = buildEmbeddingText(longRow!)
    expect(staleLongText).not.toBe(freshLongText)

    await database.db.insert(entryEmbeddings).values([
      {
        entryId: shortRow!.id,
        model: 'fake-embed-1024',
        contentHash: embeddingContentHash(shortText),
        embedding: deterministicVector(shortText),
        updatedAt: sql`now() - interval '2 hours'`,
      },
      {
        entryId: longRow!.id,
        model: 'fake-embed-1024',
        contentHash: embeddingContentHash(staleLongText),
        embedding: deterministicVector(staleLongText),
        updatedAt: sql`now() - interval '2 hours'`,
      },
    ])

    // countMissingEmbeddings 仍只统计真正缺失向量行的词条
    expect(await countMissingEmbeddings(database.db, 'fake-embed-1024')).toBe(0)

    fakeAi.requests.length = 0
    const updatedFirstRun = await runBackfillEmbeddings(database.db, masterKey)
    expect(updatedFirstRun).toBe(1)

    const batchesSent = extractEmbeddingInputs(fakeAi.requests)
    expect(batchesSent).toHaveLength(1)
    expect(batchesSent[0]).toHaveLength(1)
    expect(batchesSent[0]![0]).toContain('legacytailtoken')

    const [reembeddedLong] = await database.db
      .select()
      .from(entryEmbeddings)
      .where(eq(entryEmbeddings.entryId, longRow!.id))
    expect(reembeddedLong!.contentHash).toBe(embeddingContentHash(freshLongText))
    expectVectorCloseTo(reembeddedLong!.embedding, deterministicVector(freshLongText))

    const [versionRow] = await database.db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, EMBEDDING_TEXT_VERSION_SETTING_KEY))
    expect(versionRow?.value).toEqual({ 'fake-embed-1024': EMBEDDING_TEXT_VERSION })

    // 再次执行补齐时版本已一致且无缺失向量，零模型调用
    fakeAi.requests.length = 0
    const updatedSecondRun = await runBackfillEmbeddings(database.db, masterKey)
    expect(updatedSecondRun).toBe(0)
    expect(extractEmbeddingInputs(fakeAi.requests)).toHaveLength(0)
  })

  it('上游对超长输入返回 400 时二分拆批隔离并将超长单条降级 2,500 字入库，全局 400 配置错误与非载荷错误原样抛出', async () => {
    const mockRequests: string[][] = []
    let failMode: 'length_only' | 'universal_400' | 'dim_mismatch' | 'server_error' = 'length_only'

    const mockServer: Server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          input?: unknown
          model?: string
        }
        const inputs = Array.isArray(body.input)
          ? body.input.map(String)
          : [String(body.input ?? '')]
        mockRequests.push(inputs)

        if (failMode === 'server_error') {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'upstream internal failure' } }))
          return
        }
        if (failMode === 'dim_mismatch') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify({
              object: 'list',
              model: body.model ?? 'strict-embed',
              data: inputs.map((_, index) => ({
                object: 'embedding',
                index,
                embedding: new Array<number>(512).fill(0.1),
              })),
            }),
          )
          return
        }
        if (failMode === 'universal_400') {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'dimensions parameter is not supported' } }))
          return
        }
        if (inputs.some((text) => text.length > 4_000)) {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify({
              error: { message: "This model's maximum context length is 8192 tokens." },
            }),
          )
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            object: 'list',
            model: body.model ?? 'strict-embed',
            data: inputs.map((text, index) => ({
              object: 'embedding',
              index,
              embedding: deterministicVector(text),
            })),
          }),
        )
      })
    })

    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()))
    const { port } = mockServer.address() as AddressInfo
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      const masterKey = testMasterKey()
      await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        model: 'strict-embed',
        apiKey: 'sk-test',
        enabled: true,
      })

      const entrySvc = new EntryService(database.db, masterKey, null)

      const healthyFirst = await entrySvc.create(
        consoleScope,
        entryInput({ title: '正常词条甲', content: '同批可正常写入的第一条内容 alphaok。' }),
      )
      const longBody = [
        '## 前段配置',
        '容器编排与资源限制说明。'.repeat(420),
        '',
        '## 尾部步骤',
        '位于 5,000 字后的超长内容。',
      ].join('\n')
      expect(longBody.length).toBeGreaterThan(4_500)
      expect(longBody.length).toBeLessThan(EMBEDDING_CONTENT_MAX_CHARS)

      const oversizedEntry = await entrySvc.create(
        consoleScope,
        entryInput({ title: '触发模型上下文上限的长文', content: longBody }),
      )
      const healthyLast = await entrySvc.create(
        consoleScope,
        entryInput({ title: '正常词条乙', content: '同批可正常写入的第二条内容 betaok。' }),
      )

      const embedded = await embedEntryIds(database.db, masterKey, [
        healthyFirst.entry.id,
        oversizedEntry.entry.id,
        healthyLast.entry.id,
      ])
      expect(embedded).toBe(3)
      expect(warnSpy).toHaveBeenCalledTimes(1)

      const rows = await database.db
        .select()
        .from(entries)
        .where(
          inArray(entries.id, [
            healthyFirst.entry.id,
            oversizedEntry.entry.id,
            healthyLast.entry.id,
          ]),
        )
      const rowById = new Map(rows.map((r) => [r.id, r]))
      const embRows = await database.db
        .select()
        .from(entryEmbeddings)
        .where(
          inArray(entryEmbeddings.entryId, [
            healthyFirst.entry.id,
            oversizedEntry.entry.id,
            healthyLast.entry.id,
          ]),
        )
      const embById = new Map(embRows.map((r) => [r.entryId, r]))

      // 两条正常词条写入完整向量
      for (const id of [healthyFirst.entry.id, healthyLast.entry.id]) {
        const text = buildEmbeddingText(rowById.get(id)!)
        const emb = embById.get(id)
        expect(emb).toBeDefined()
        expect(emb!.contentHash).toBe(embeddingContentHash(text))
        expectVectorCloseTo(emb!.embedding, deterministicVector(text))
      }

      // 超长词条降级 2,500 字写入向量，但保存原始 8,000 字内容哈希以防后续反复重试
      const oversizedRow = rowById.get(oversizedEntry.entry.id)!
      const oversizedEmb = embById.get(oversizedEntry.entry.id)
      expect(oversizedEmb).toBeDefined()
      expect(oversizedEmb!.contentHash).toBe(embeddingContentHash(buildEmbeddingText(oversizedRow)))
      expectVectorCloseTo(
        oversizedEmb!.embedding,
        deterministicVector(buildEmbeddingText(oversizedRow, EMBEDDING_CONTENT_FALLBACK_CHARS)),
      )

      // 再次调用已成功的三条词条时，因原始哈希已落库应全部跳过
      const reqCountBefore = mockRequests.length
      expect(
        await embedEntryIds(database.db, masterKey, [
          healthyFirst.entry.id,
          oversizedEntry.entry.id,
          healthyLast.entry.id,
        ]),
      ).toBe(0)
      expect(mockRequests.length).toBe(reqCountBefore)

      // 全局 400 配置错误（如上游不支持 dimensions 参数）：无论长短词条均原样抛出，runBackfillEmbeddings 失败且不写版本号
      const extraShort = await entrySvc.create(
        consoleScope,
        entryInput({ title: '全局报错短词条', content: '短正文无法再缩短，须原样抛错。' }),
      )
      const extraLong = await entrySvc.create(
        consoleScope,
        entryInput({ title: '全局报错长词条', content: longBody }),
      )
      failMode = 'universal_400'
      await expect(
        embedEntryIds(database.db, masterKey, [extraShort.entry.id]),
      ).rejects.toMatchObject({
        name: ModelClientError.name,
        category: 'bad_request',
        status: 400,
      })
      await expect(
        embedEntryIds(database.db, masterKey, [extraLong.entry.id]),
      ).rejects.toMatchObject({
        name: ModelClientError.name,
        category: 'bad_request',
        status: 400,
      })
      await expect(runBackfillEmbeddings(database.db, masterKey)).rejects.toMatchObject({
        name: ModelClientError.name,
        category: 'bad_request',
        status: 400,
      })
      const [versionAfterFail] = await database.db
        .select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, EMBEDDING_TEXT_VERSION_SETTING_KEY))
      expect(versionAfterFail).toBeUndefined()

      // 非载荷错误（维度不匹配 200 与服务端 500）同样原样抛出
      failMode = 'dim_mismatch'
      await expect(
        embedEntryIds(database.db, masterKey, [extraShort.entry.id]),
      ).rejects.toMatchObject({
        name: ModelClientError.name,
        category: 'bad_request',
        status: 200,
      })

      failMode = 'server_error'
      await expect(
        embedEntryIds(database.db, masterKey, [extraShort.entry.id]),
      ).rejects.toMatchObject({
        name: ModelClientError.name,
        category: 'server',
        status: 500,
      })
    } finally {
      warnSpy.mockRestore()
      await new Promise<void>((resolve, reject) => {
        mockServer.close((err) => (err ? reject(err) : resolve()))
      })
    }
  })

  it('精确比对内容哈希补齐已变更词条与活跃摘要的陈旧向量，仅改非嵌入元数据时零误报零调用', async () => {
    const masterKey = testMasterKey()
    await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-embed-1024',
      apiKey: 'sk-test',
      enabled: true,
    })

    const entrySvc = new EntryService(database.db, masterKey, null)
    const edited = await entrySvc.create(
      consoleScope,
      entryInput({ title: '部署约定', content: '初始端口为 8080，供校验哈希漂移。' }),
    )
    const metadataOnly = await entrySvc.create(
      consoleScope,
      entryInput({ title: '稳定约定', content: '正文保持不变，仅改非嵌入元数据。' }),
    )
    const { row: episodeRow } = await writeEpisodeRecord(database.db, {
      title: '会话摘要甲',
      content: '排查了镜像构建缓存。',
      facts: ['构建镜像需要开启 BuildKit'],
      directives: ['提交前先跑快速检查'],
    })

    // 首次补齐写入全部向量与嵌入文本版本号
    expect(await runBackfillEmbeddings(database.db, masterKey)).toBe(3)
    expect(await countMissingEmbeddings(database.db, 'fake-embed-1024')).toBe(0)
    expect(await countPendingBackfillEmbeddings(database.db, 'fake-embed-1024')).toBe(0)

    // 仅修改非嵌入字段（topics、bootMode、verified）：updated_at 递增，但嵌入文本哈希未变，须保持零误报与零调用
    await entrySvc.update(consoleScope, metadataOnly.entry.shortId, {
      topics: ['ops', 'stable'],
      bootMode: 'index',
      verified: true,
      expectedVersion: metadataOnly.entry.version,
    })
    fakeAi.requests.length = 0
    expect(await countPendingBackfillEmbeddings(database.db, 'fake-embed-1024')).toBe(0)
    expect(await runBackfillEmbeddings(database.db, masterKey)).toBe(0)
    expect(extractEmbeddingInputs(fakeAi.requests)).toHaveLength(0)

    // 离线更新正式词条正文与摘要信号（未走异步队列）：缺失行仍为 0，待补齐精确检出 2 条
    await entrySvc.update(consoleScope, edited.entry.shortId, {
      content: '最新端口已调整为 18920，旧向量应被精确识别。',
      expectedVersion: edited.entry.version,
    })
    await database.db
      .update(entries)
      .set({
        disclosure: serializeEpisodeSignals({
          facts: ['构建镜像统一使用多架构 manifest'],
          directives: ['提交前先跑完整门禁'],
        }),
        updatedAt: sql`now()`,
      })
      .where(eq(entries.id, episodeRow.id))

    expect(await countMissingEmbeddings(database.db, 'fake-embed-1024')).toBe(0)
    expect(await countPendingBackfillEmbeddings(database.db, 'fake-embed-1024')).toBe(2)

    fakeAi.requests.length = 0
    expect(await runBackfillEmbeddings(database.db, masterKey)).toBe(2)
    const sent = extractEmbeddingInputs(fakeAi.requests).flat()
    expect(sent).toHaveLength(2)
    expect(sent.join('\n')).toContain('18920')
    expect(sent.join('\n')).toContain('多架构 manifest')
    expect(sent.join('\n')).not.toContain('稳定约定')

    // 修复完成后再次校验应为零待补齐、零模型调用
    fakeAi.requests.length = 0
    expect(await countPendingBackfillEmbeddings(database.db, 'fake-embed-1024')).toBe(0)
    expect(await runBackfillEmbeddings(database.db, masterKey)).toBe(0)
    expect(extractEmbeddingInputs(fakeAi.requests)).toHaveLength(0)
  })

  it('在途嵌入响应晚于并发编辑、软删、摘要失活或模型切换返回时，丢弃失效向量绝不覆盖新状态', async () => {
    const gate: {
      armed: boolean
      onReached: (() => void) | null
      release: (() => void) | null
    } = { armed: false, onReached: null, release: null }

    const barrierServer: Server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          input?: unknown
          model?: string
        }
        const inputs = Array.isArray(body.input)
          ? body.input.map(String)
          : [String(body.input ?? '')]

        const finish = () => {
          res.writeHead(200, { 'content-type': 'application/json', connection: 'close' })
          res.end(
            JSON.stringify({
              object: 'list',
              model: body.model ?? 'barrier-embed',
              data: inputs.map((text, index) => ({
                object: 'embedding',
                index,
                embedding: deterministicVector(text),
              })),
            }),
          )
        }

        if (gate.armed) {
          gate.armed = false
          const notify = gate.onReached
          gate.onReached = null
          gate.release = () => {
            gate.release = null
            finish()
          }
          notify?.()
          return
        }
        finish()
      })
    })

    await new Promise<void>((resolve) => barrierServer.listen(0, '127.0.0.1', () => resolve()))
    const { port } = barrierServer.address() as AddressInfo
    const baseUrl = `http://127.0.0.1:${port}/v1`

    const armGate = () => {
      gate.armed = true
      gate.release = null
      return new Promise<void>((resolve) => {
        gate.onReached = resolve
      })
    }

    try {
      const masterKey = testMasterKey()
      await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
        baseUrl,
        model: 'barrier-model-a',
        apiKey: 'sk-test',
        enabled: true,
      })
      const entrySvc = new EntryService(database.db, masterKey, null)

      // 场景一：旧请求晚于新编辑与新向量写回，须丢弃旧向量并回调通知漂移 ID，绝不覆盖新向量
      const raceEdited = await entrySvc.create(
        consoleScope,
        entryInput({ title: '并发编辑词条', content: '第一版正文内容 versiononealpha。' }),
      )
      const editGateReached = armGate()
      const staleSkippedEdit: string[] = []
      const slowEditPromise = embedEntryIds(
        database.db,
        masterKey,
        [raceEdited.entry.id],
        undefined,
        undefined,
        {
          onStaleSkipped: (ids) => {
            staleSkippedEdit.push(...ids)
          },
        },
      )
      await editGateReached

      await entrySvc.update(consoleScope, raceEdited.entry.shortId, {
        content: '第二版最新正文内容 versiontwobeta。',
        expectedVersion: raceEdited.entry.version,
      })
      expect(await embedEntryIds(database.db, masterKey, [raceEdited.entry.id])).toBe(1)

      gate.release?.()
      expect(await slowEditPromise).toBe(0)
      expect(staleSkippedEdit).toEqual([raceEdited.entry.id])

      const [latestEditRow] = await database.db
        .select()
        .from(entries)
        .where(eq(entries.id, raceEdited.entry.id))
      const [storedEditEmb] = await database.db
        .select()
        .from(entryEmbeddings)
        .where(eq(entryEmbeddings.entryId, raceEdited.entry.id))
      const expectedV2Text = buildEmbeddingText(latestEditRow!)
      expect(storedEditEmb!.contentHash).toBe(embeddingContentHash(expectedV2Text))
      expectVectorCloseTo(storedEditEmb!.embedding, deterministicVector(expectedV2Text))

      // 场景二：请求在途期间词条被软删除，须丢弃响应且不写入孤儿向量行
      const raceDeleted = await entrySvc.create(
        consoleScope,
        entryInput({ title: '并发删除词条', content: '即将被软删除的正文内容。' }),
      )
      const deleteGateReached = armGate()
      const staleSkippedDelete: string[] = []
      const slowDeletePromise = embedEntryIds(
        database.db,
        masterKey,
        [raceDeleted.entry.id],
        undefined,
        undefined,
        {
          onStaleSkipped: (ids) => {
            staleSkippedDelete.push(...ids)
          },
        },
      )
      await deleteGateReached
      await entrySvc.remove(consoleScope, raceDeleted.entry.shortId)
      gate.release?.()

      expect(await slowDeletePromise).toBe(0)
      expect(staleSkippedDelete).toEqual([])
      expect(
        await database.db
          .select()
          .from(entryEmbeddings)
          .where(eq(entryEmbeddings.entryId, raceDeleted.entry.id)),
      ).toHaveLength(0)

      // 场景三：请求在途期间会话摘要信号被清空或摘要过期，须丢弃响应且不写入向量行
      const { row: epCleared } = await writeEpisodeRecord(database.db, {
        title: '信号清空摘要',
        content: '记录临时排查过程。',
        facts: ['临时排查事实甲'],
      })
      const { row: epExpired } = await writeEpisodeRecord(database.db, {
        title: '并发过期摘要',
        content: '记录临时排查过程乙。',
        directives: ['临时流程指令乙'],
      })
      const epGateReached = armGate()
      const staleSkippedEp: string[] = []
      const slowEpPromise = embedEntryIds(
        database.db,
        masterKey,
        [epCleared.id, epExpired.id],
        undefined,
        undefined,
        {
          onStaleSkipped: (ids) => {
            staleSkippedEp.push(...ids)
          },
        },
      )
      await epGateReached
      await database.db
        .update(entries)
        .set({ disclosure: null, updatedAt: sql`now()` })
        .where(eq(entries.id, epCleared.id))
      await database.db
        .update(entries)
        .set({ validTo: sql`now() - interval '1 minute'`, updatedAt: sql`now()` })
        .where(eq(entries.id, epExpired.id))
      gate.release?.()

      expect(await slowEpPromise).toBe(0)
      expect(staleSkippedEp).toEqual([])
      expect(
        await database.db
          .select()
          .from(entryEmbeddings)
          .where(inArray(entryEmbeddings.entryId, [epCleared.id, epExpired.id])),
      ).toHaveLength(0)

      // 场景四：请求在途期间切换嵌入模型并清理旧模型向量，旧模型响应须丢弃绝不复活旧模型行
      const raceSwitched = await entrySvc.create(
        consoleScope,
        entryInput({ title: '并发切模型词条', content: '切换模型期间在途的词条正文。' }),
      )
      const switchGateReached = armGate()
      const slowSwitchPromise = embedEntryIds(database.db, masterKey, [raceSwitched.entry.id])
      await switchGateReached

      await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
        baseUrl,
        model: 'barrier-model-b',
        apiKey: 'sk-test',
        enabled: true,
      })
      await purgeStaleEmbeddings(database.db, 'barrier-model-b', {
        masterKey,
        model: 'barrier-model-b',
        baseUrl,
      })
      gate.release?.()

      expect(await slowSwitchPromise).toBe(0)
      expect(
        await database.db
          .select()
          .from(entryEmbeddings)
          .where(eq(entryEmbeddings.entryId, raceSwitched.entry.id)),
      ).toHaveLength(0)

      // 场景五：同名模型切换至另一端点并重建向量后，旧端点慢响应不得覆盖新端点向量；过期保存的清库调用亦不得误删新向量
      const altEndpointServer: Server = createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            input?: unknown
            model?: string
          }
          const inputs = Array.isArray(body.input)
            ? body.input.map(String)
            : [String(body.input ?? '')]
          res.writeHead(200, { 'content-type': 'application/json', connection: 'close' })
          res.end(
            JSON.stringify({
              object: 'list',
              model: body.model ?? 'shared-model',
              data: inputs.map((text, index) => ({
                object: 'embedding',
                index,
                embedding: deterministicVector(`endpoint-b-space ${text}`),
              })),
            }),
          )
        })
      })
      await new Promise<void>((resolve) =>
        altEndpointServer.listen(0, '127.0.0.1', () => resolve()),
      )
      const altBaseUrl = `http://127.0.0.1:${(altEndpointServer.address() as AddressInfo).port}/v1`
      try {
        await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
          baseUrl,
          model: 'shared-model',
          apiKey: 'sk-test',
          enabled: true,
        })
        const sameModelEntry = await entrySvc.create(
          consoleScope,
          entryInput({
            title: '同名异端点词条',
            content: '验证同名模型切换端点时的向量空间隔离。',
          }),
        )
        const endpointGateReached = armGate()
        const staleSkippedEndpoint: string[] = []
        const slowEndpointAPromise = embedEntryIds(
          database.db,
          masterKey,
          [sameModelEntry.entry.id],
          undefined,
          undefined,
          {
            onStaleSkipped: (ids) => {
              staleSkippedEndpoint.push(...ids)
            },
          },
        )
        await endpointGateReached

        await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
          baseUrl: altBaseUrl,
          model: 'shared-model',
          apiKey: 'sk-test',
          enabled: true,
        })
        await purgeStaleEmbeddings(database.db, null, {
          masterKey,
          model: 'shared-model',
          baseUrl: altBaseUrl,
        })
        expect(await embedEntryIds(database.db, masterKey, [sameModelEntry.entry.id])).toBe(1)

        // 放行旧端点 A 的在途响应：因 baseUrl 已切换，必须丢弃保留端点 B 的向量，并通知调用方补齐缺失项
        gate.release?.()
        expect(await slowEndpointAPromise).toBe(0)
        expect(staleSkippedEndpoint).toEqual([sameModelEntry.entry.id])

        const [sameModelRow] = await database.db
          .select()
          .from(entries)
          .where(eq(entries.id, sameModelEntry.entry.id))
        const expectedBVec = deterministicVector(
          `endpoint-b-space ${buildEmbeddingText(sameModelRow!)}`,
        )
        const [storedAfterEndpointSwitch] = await database.db
          .select()
          .from(entryEmbeddings)
          .where(eq(entryEmbeddings.entryId, sameModelEntry.entry.id))
        expectVectorCloseTo(storedAfterEndpointSwitch!.embedding, expectedBVec)

        // 模拟过期保存的滞后清库请求（仍携带旧端点 A）：必须因配置不匹配跳过，绝不误删端点 B 向量
        expect(
          await purgeStaleEmbeddings(database.db, null, {
            masterKey,
            model: 'shared-model',
            baseUrl,
          }),
        ).toBe(0)
        expect(
          await database.db
            .select()
            .from(entryEmbeddings)
            .where(eq(entryEmbeddings.entryId, sameModelEntry.entry.id)),
        ).toHaveLength(1)
      } finally {
        altEndpointServer.closeAllConnections()
        await new Promise<void>((resolve, reject) => {
          altEndpointServer.close((err) => (err ? reject(err) : resolve()))
        })
      }

      // 场景六：另一事务持有某词条行锁时，批量写回经 SKIP LOCKED 非阻塞跳过被锁词条、写入其余词条并回调延迟重试
      await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
        baseUrl,
        model: 'barrier-model-lock',
        apiKey: 'sk-test',
        enabled: true,
      })
      const freeEntry = await entrySvc.create(
        consoleScope,
        entryInput({ title: '未加锁词条', content: '应当在同批立即落库。' }),
      )
      const lockedEntry = await entrySvc.create(
        consoleScope,
        entryInput({ title: '并发加锁词条', content: '模拟合并反链或结构清理持有行锁。' }),
      )
      const secondDb = connect(testDatabaseUrl!, { max: 1 })
      let releaseHolder!: () => void
      const holderLocked = new Promise<void>((resolve) => {
        void secondDb.db.transaction(async (tx) => {
          await tx
            .select({ id: entries.id })
            .from(entries)
            .where(eq(entries.id, lockedEntry.entry.id))
            .for('update')
          resolve()
          await new Promise<void>((done) => {
            releaseHolder = done
          })
        })
      })
      try {
        await holderLocked
        const skippedLocked: string[] = []
        const writtenWhileLocked = await embedEntryIds(
          database.db,
          masterKey,
          [freeEntry.entry.id, lockedEntry.entry.id],
          undefined,
          undefined,
          {
            onStaleSkipped: (ids) => {
              skippedLocked.push(...ids)
            },
          },
        )
        expect(writtenWhileLocked).toBe(1)
        expect(skippedLocked).toEqual([lockedEntry.entry.id])
        expect(
          await database.db
            .select()
            .from(entryEmbeddings)
            .where(eq(entryEmbeddings.entryId, freeEntry.entry.id)),
        ).toHaveLength(1)
        expect(
          await database.db
            .select()
            .from(entryEmbeddings)
            .where(eq(entryEmbeddings.entryId, lockedEntry.entry.id)),
        ).toHaveLength(0)
      } finally {
        releaseHolder()
        await secondDb.close()
      }
    } finally {
      gate.release?.()
      barrierServer.closeAllConnections()
      await new Promise<void>((resolve, reject) => {
        barrierServer.close((err) => (err ? reject(err) : resolve()))
      })
    }
  })

  it('连续切换同名模型端点（A → B 不兼容 + B → C 兼容）在并发金丝雀探测下绝不残留 A 向量', async () => {
    const masterKey = testMasterKey()
    const entrySvc = new EntryService(database.db, masterKey, null)
    const { entry } = await entrySvc.create(
      consoleScope,
      entryInput({ title: '三端点切换词条', content: '用于验证连续换端点后绝不残留旧空间向量。' }),
    )

    const spaceAVec = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => (i === 0 ? 1 : 0))
    const spaceBCVec = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => (i === 1 ? 1 : 0))

    const endpointA = 'http://127.0.0.1:41001/v1'
    const endpointB = 'http://127.0.0.1:41002/v1'
    const endpointC = 'http://127.0.0.1:41003/v1'

    const catalogPatch = (baseUrl: string) => ({
      providers: [
        {
          id: 'p-emb',
          name: 'Embed Provider',
          baseUrl,
          enabled: true,
          apiKey: 'sk-test',
          models: [{ id: 'm-emb', kind: 'embedding' as const, model: 'shared-space-model' }],
        },
      ],
      bindings: {
        embedding: { modelRef: { providerId: 'p-emb', modelId: 'm-emb' } },
      },
    })

    // 1. 先切到端点 A 并写入一份空间 A 的向量
    await saveModelCatalogWithEmbeddingSync({
      db: database.db,
      masterKey,
      patch: catalogPatch(endpointA),
    })
    const [entryRow] = await database.db.select().from(entries).where(eq(entries.id, entry.id))
    const hash = embeddingContentHash(buildEmbeddingText(entryRow!))
    await database.db.insert(entryEmbeddings).values({
      entryId: entry.id,
      model: 'shared-space-model',
      contentHash: hash,
      embedding: spaceAVec,
    })

    // 2. 并发场景：请求一（A → B）在探测端点 B 时暂停；期间请求二（A → C）完成探测、提交 C 并原子清空 A 向量
    const probeGate: {
      holdFirstB: boolean
      notifyReached: (() => void) | null
      release: (() => void) | null
    } = { holdFirstB: true, notifyReached: null, release: null }
    const bProbeReached = new Promise<void>((resolve) => {
      probeGate.notifyReached = resolve
    })
    const bProbeGate = new Promise<void>((resolve) => {
      probeGate.release = resolve
    })

    const fakeCanaryEmbed = async (conn: { baseUrl: string }, texts: readonly string[]) => {
      if (conn.baseUrl === endpointB && probeGate.holdFirstB) {
        probeGate.holdFirstB = false
        probeGate.notifyReached?.()
        await bProbeGate
      }
      const vec = conn.baseUrl === endpointA ? spaceAVec : spaceBCVec
      return texts.map(() => vec)
    }

    const req1Promise = saveModelCatalogWithEmbeddingSync({
      db: database.db,
      masterKey,
      patch: catalogPatch(endpointB),
      embedFn: fakeCanaryEmbed,
    })
    await bProbeReached

    const req2Result = await saveModelCatalogWithEmbeddingSync({
      db: database.db,
      masterKey,
      patch: catalogPatch(endpointC),
      embedFn: fakeCanaryEmbed,
    })
    expect(req2Result.plan.action).toBe('purge')
    expect(req2Result.transition.triggerBackfill).toBe(true)
    expect(await database.db.select().from(entryEmbeddings)).toHaveLength(0)

    // 放行请求一：进入事务时发现生效端点已变为 C，须自动重测 C vs B（兼容），提交后仍保持 0 条 A 向量且待补齐为 1
    probeGate.release?.()
    const req1Result = await req1Promise
    expect(req1Result.plan).toMatchObject({ action: 'none', reason: 'canary_matched' })
    expect(req1Result.transition.seq).toBeGreaterThan(req2Result.transition.seq)
    expect((await loadResolvedModelForSlot(database.db, masterKey, 'embedding'))?.baseUrl).toBe(
      endpointB,
    )
    expect(await database.db.select().from(entryEmbeddings)).toHaveLength(0)
    expect(await countPendingBackfillEmbeddings(database.db, 'shared-space-model')).toBe(1)

    // 3. 顺序接力场景：先重新落盘 A 向量，再先提交 A → B（不兼容，同事务清库）紧接着提交 B → C（兼容），绝不残留 A 向量
    await saveModelCatalogWithEmbeddingSync({
      db: database.db,
      masterKey,
      patch: catalogPatch(endpointA),
      embedFn: fakeCanaryEmbed,
    })
    await database.db.insert(entryEmbeddings).values({
      entryId: entry.id,
      model: 'shared-space-model',
      contentHash: hash,
      embedding: spaceAVec,
    })
    const stepAB = await saveModelCatalogWithEmbeddingSync({
      db: database.db,
      masterKey,
      patch: catalogPatch(endpointB),
      embedFn: fakeCanaryEmbed,
    })
    expect(stepAB.plan.action).toBe('purge')
    const stepBC = await saveModelCatalogWithEmbeddingSync({
      db: database.db,
      masterKey,
      patch: catalogPatch(endpointC),
      embedFn: fakeCanaryEmbed,
    })
    expect(stepBC.plan).toMatchObject({ action: 'none', reason: 'canary_matched' })
    expect(await database.db.select().from(entryEmbeddings)).toHaveLength(0)
    expect(await countPendingBackfillEmbeddings(database.db, 'shared-space-model')).toBe(1)

    // 4. 升级兼容场景：停用态残留旧版遗留的同名端点 A 向量，重新启用端点 B 时必须全量清空而非保留
    await saveModelCatalogWithEmbeddingSync({
      db: database.db,
      masterKey,
      patch: {
        providers: [
          {
            id: 'p-emb',
            name: 'Embed Provider',
            baseUrl: endpointA,
            enabled: false,
            apiKey: 'sk-test',
            models: [{ id: 'm-emb', kind: 'embedding' as const, model: 'shared-space-model' }],
          },
        ],
        bindings: { embedding: { modelRef: { providerId: 'p-emb', modelId: 'm-emb' } } },
      },
    })
    await database.db.insert(entryEmbeddings).values({
      entryId: entry.id,
      model: 'shared-space-model',
      contentHash: hash,
      embedding: spaceAVec,
    })
    const reEnabled = await saveModelCatalogWithEmbeddingSync({
      db: database.db,
      masterKey,
      patch: catalogPatch(endpointB),
      embedFn: fakeCanaryEmbed,
    })
    expect(reEnabled.plan).toEqual({
      action: 'purge',
      keepModel: null,
      triggerBackfill: true,
      reason: 'enabled',
    })
    expect(await database.db.select().from(entryEmbeddings)).toHaveLength(0)

    // 5. 无效引用拦截：切换端点同时提交不存在的 organize 引用，须在发出任何金丝雀探测前直接抛 400
    const canarySpy = vi.fn(fakeCanaryEmbed)
    await expect(
      saveModelCatalogWithEmbeddingSync({
        db: database.db,
        masterKey,
        patch: {
          ...catalogPatch(endpointC),
          bindings: {
            embedding: { modelRef: { providerId: 'p-emb', modelId: 'm-emb' } },
            organize: {
              modelRef: { providerId: 'missing-provider', modelId: 'missing-model' },
              reasoningEffort: 'default',
            },
          },
        },
        embedFn: canarySpy,
      }),
    ).rejects.toMatchObject({ status: 400 })
    expect(canarySpy).not.toHaveBeenCalled()
  })
})
