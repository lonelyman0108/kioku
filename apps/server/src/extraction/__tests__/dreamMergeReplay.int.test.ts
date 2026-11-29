import {
  ApplySuggestionResponse,
  BatchApplySuggestionsResponse,
  InboxResponse,
  type CreateEntryRequest,
  type RestoreEntryRequest,
  type UpdateEntryRequest,
} from '@kioku/contracts'
import { desc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import {
  dreamSuggestions,
  EMBEDDING_DIMENSIONS,
  entries,
  entryEmbeddings,
  entryEvents,
} from '../../db/schema'
import type { ConsolePrincipal } from '../../http/env'
import type { Jobs } from '../../jobs/queue'
import { MemoryError } from '../../memory/errors'
import { EntryService } from '../../memory/service'
import {
  CHAT_LLM_SETTING_KEY,
  EMBEDDING_SETTING_KEY,
  loadTidyCheckedVersions,
  markTidyCheckedVersion,
  saveModelEndpoint,
} from '../../models/store'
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
import { startFakeOpenAi, type FakeOpenAiServer } from '../../testing/fakeOpenAi'
import {
  insertDreamProposal,
  loadInbox,
  loadOutboundShortIdsMap,
  runDream,
  suggestionFingerprint,
} from '../dream'
import type { ParsedDreamProposal } from '../dreamPrompt'
import { reviseSuggestion } from '../reviseSuggestion'

function reconcileDisc(shortId: string, version: number): string {
  return `reconcile:${shortId}:v${version}`
}

function makeProposal(
  overrides: Partial<ParsedDreamProposal> &
    Pick<ParsedDreamProposal, 'kind' | 'entryIds' | 'reason'>,
): ParsedDreamProposal {
  return {
    keepId: null,
    proposedTitle: null,
    proposedSummary: null,
    proposedContent: null,
    proposedDisclosure: null,
    proposedChangeSummary: null,
    archivedNotes: null,
    proposedTopics: null,
    proposedEnvs: null,
    proposedRealms: null,
    proposedProjects: null,
    proposedRuntimes: null,
    proposedLinks: null,
    proposedBootMode: null,
    proposedPatch: null,
    ...overrides,
  }
}

describe.skipIf(!testDatabaseUrl)('同记忆建议合并、分级安全重放与批量应用', () => {
  let database: Database
  let fakeAi: FakeOpenAiServer

  const CONSOLE: ConsolePrincipal = {
    kind: 'console',
    accountId: '00000000-0000-4000-8000-000000000001',
    sessionId: '00000000-0000-4000-8000-000000000002',
  }

  beforeAll(async () => {
    database = await openTestDatabase()
    fakeAi = await startFakeOpenAi()
  })

  beforeEach(async () => {
    await resetDatabase(database)
  })

  afterAll(async () => {
    await fakeAi.close()
    await database.close()
  })

  function insertProposal(prop: ParsedDreamProposal, versions: readonly number[]) {
    const rowById = new Map(
      prop.entryIds.map((id, idx) => [id, { id, version: versions[idx] ?? 1 }]),
    )
    return insertDreamProposal(database.db, prop, rowById)
  }

  function makeEntryService(embedLog?: string[]) {
    const masterKey = testMasterKey()
    const jobs: Jobs | null = embedLog
      ? {
          enqueueEmbed: (id) => {
            embedLog.push(id)
          },
          enqueueBackfill: async () => true,
          enqueueExtraction: async () => {},
          enqueueDream: async () => ({
            started: true,
            status: 'started',
            position: 0,
            jobId: 'job-1',
            runId: 'run-1',
          }),
          isDreamRunning: async () => false,
          enqueueCleanup: async () => true,
        }
      : null
    const raw = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      jobs,
    )
    const entrySvc = {
      createEntry: async (input: CreateEntryRequest) => (await raw.create(CONSOLE, input)).entry,
      updateEntry: async (shortId: string, input: UpdateEntryRequest) =>
        (await raw.update(CONSOLE, shortId, input)).entry,
      deleteEntry: async (shortId: string) => raw.remove(CONSOLE, shortId),
      deletePermanent: async (shortId: string) => raw.remove(CONSOLE, shortId, { permanent: true }),
      restoreEntry: async (shortId: string, input: RestoreEntryRequest) =>
        (await raw.restore(CONSOLE, shortId, input)).entry,
      writeEpisode: raw.writeEpisode.bind(raw),
      applySuggestion: raw.applySuggestion.bind(raw),
      applySuggestionsBatch: raw.applySuggestionsBatch.bind(raw),
    }
    return { masterKey, entrySvc, jobs }
  }

  it('insertDreamProposal 事务内合并单记忆 link_entries、规避历史 23505 指纹冲突并支持并发串行', async () => {
    const { entrySvc } = makeEntryService()
    const main = await entrySvc.createEntry(
      entryInput({ title: '主架构说明', content: '系统主文档。' }),
    )
    const exist = await entrySvc.createEntry(
      entryInput({ title: '已存在双链目标', content: '已有正文' }),
    )
    // 将已存在目标先写入主文档，验证落库双链会被过滤
    const mainV2 = await entrySvc.updateEntry(main.shortId, {
      content: `系统主文档，关联 [[${exist.shortId}]]。`,
    })

    const targets = await Promise.all(
      Array.from({ length: 14 }, (_, idx) =>
        entrySvc.createEntry(
          entryInput({ title: `关联文档 ${idx + 1}`, content: `内容 ${idx + 1}` }),
        ),
      ),
    )

    // 先插入一条已拒绝的历史 link_entries，其 fingerprint 恰好对应合并后组合 (targets[0], targets[1])
    const sortedPair = [targets[0]!.shortId, targets[1]!.shortId].sort().join(',')
    const historicalFp = suggestionFingerprint(
      'link_entries',
      [mainV2.id],
      [mainV2.version],
      `links:${sortedPair}`,
    )
    await database.db.insert(dreamSuggestions).values({
      kind: 'link_entries',
      entryIds: [mainV2.id],
      entryVersions: [mainV2.version],
      proposedLinks: [
        { targetShortId: targets[0]!.shortId },
        { targetShortId: targets[1]!.shortId },
      ],
      reason: '历史曾拒绝的组合',
      fingerprint: historicalFp,
      status: 'rejected',
      decidedAt: new Date(),
    })

    // 第一次写入含已落库链接 + 自指链接 + targets[0]（简略版）
    const firstId = await insertProposal(
      makeProposal({
        kind: 'link_entries',
        entryIds: [mainV2.id],
        proposedLinks: [
          { targetShortId: exist.shortId, reason: '已存在应被过滤' },
          { targetShortId: mainV2.shortId, reason: '自指应被过滤' },
          { targetShortId: targets[0]!.shortId },
        ],
        reason: '发现基础双链',
      }),
      [mainV2.version],
    )
    expect(firstId).toBeTruthy()

    // 第二次写入相同子集返回 null（no-op）
    const dupSubset = await insertProposal(
      makeProposal({
        kind: 'link_entries',
        entryIds: [mainV2.id],
        proposedLinks: [{ targetShortId: targets[0]!.shortId }],
        reason: '重复子集',
      }),
      [mainV2.version],
    )
    expect(dupSubset).toBeNull()

    // 第三次合并 targets[0]（更完整字段）+ targets[1]，尽管新指纹命中 historicalFp 仍规避 23505 并完成合并
    const mergedId = await insertProposal(
      makeProposal({
        kind: 'link_entries',
        entryIds: [mainV2.id],
        proposedLinks: [
          {
            targetShortId: targets[0]!.shortId,
            targetTitle: targets[0]!.title,
            relation: '依赖',
            anchorHeading: '部署结构',
            reason: '完整理由',
          },
          {
            targetShortId: targets[1]!.shortId,
            targetTitle: targets[1]!.title,
            reason: '互补说明',
          },
        ],
        reason: '补充第二条双链',
      }),
      [mainV2.version],
    )
    expect(mergedId).toBe(firstId)

    const [rowAfterMerge] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, firstId!))
    expect(rowAfterMerge?.proposedLinks).toHaveLength(2)
    expect(
      rowAfterMerge?.proposedLinks?.find((l) => l.targetShortId === targets[0]!.shortId)?.relation,
    ).toBe('依赖')
    expect(rowAfterMerge?.reason).toContain('发现基础双链')
    expect(rowAfterMerge?.reason).toContain('补充第二条双链')

    // loadOutboundShortIdsMap 纳入 pending link_entries
    const outboundMap = await loadOutboundShortIdsMap(database.db, [mainV2.id])
    expect(outboundMap.get(mainV2.id)).toContain(exist.shortId)
    expect(outboundMap.get(mainV2.id)).toContain(targets[0]!.shortId)
    expect(outboundMap.get(mainV2.id)).toContain(targets[1]!.shortId)

    // 并发写入其余 12 个目标与多条互斥 adjust_boot_mode：FOR UPDATE 串行化，无 23505，双链上限 12，理由 ≤ 300 字
    const concurrentLinkCalls = targets.slice(2).map((t, i) =>
      insertProposal(
        makeProposal({
          kind: 'link_entries',
          entryIds: [mainV2.id],
          proposedLinks: [{ targetShortId: t.shortId, reason: `并发关联 ${i}` }],
          reason: `并发批次理由_${i}_${'长'.repeat(40)}`,
        }),
        [mainV2.version],
      ),
    )
    const concurrentBootCalls = (['index', 'none', 'full'] as const).map((mode) =>
      insertProposal(
        makeProposal({
          kind: 'adjust_boot_mode',
          entryIds: [mainV2.id],
          proposedBootMode: mode,
          actionDiscriminator: `boot:${mode}`,
          reason: `并发调整启动加载为 ${mode}`,
        }),
        [mainV2.version],
      ),
    )
    await Promise.all([...concurrentLinkCalls, ...concurrentBootCalls])

    const pendingLinks = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.kind, 'link_entries'))
    const activePendingLinks = pendingLinks.filter((r) => r.status === 'pending')
    expect(activePendingLinks).toHaveLength(1)
    expect(activePendingLinks[0]!.proposedLinks).toHaveLength(12)
    expect(activePendingLinks[0]!.reason.length).toBeLessThanOrEqual(300)

    const pendingBoots = (
      await database.db
        .select()
        .from(dreamSuggestions)
        .where(eq(dreamSuggestions.kind, 'adjust_boot_mode'))
    ).filter((r) => r.status === 'pending')
    expect(pendingBoots).toHaveLength(1)
  })

  it('同类互斥建议自动淘汰旧 pending，且不同来源 update 可并存、已拒绝重复不误淘汰活跃建议', async () => {
    const { entrySvc } = makeEntryService()
    const target = await entrySvc.createEntry(
      entryInput({ title: '服务端口清单', content: '端口 8080' }),
    )

    // 1. 跨版本 tidy：先插第 1 版，再推进到第 2 版后插新版，旧版被自动淘汰为 rejected
    const tidyFirst = await insertProposal(
      makeProposal({
        kind: 'tidy',
        entryIds: [target.id],
        proposedTitle: '服务端口清单（规范第一版）',
        reason: '第一版规范',
      }),
      [1],
    )
    expect(tidyFirst).toBeTruthy()
    await entrySvc.updateEntry(target.shortId, { content: '端口 8443' })
    const tidySecond = await insertProposal(
      makeProposal({
        kind: 'tidy',
        entryIds: [target.id],
        proposedTitle: '服务端口清单（规范第二版）',
        reason: '第二版规范',
      }),
      [2],
    )
    expect(tidySecond).toBeTruthy()
    const [rowFirst] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, tidyFirst!))
    expect(rowFirst?.status).toBe('rejected')

    // 重复写入与已拒绝第一版相同指纹时直接返回 null，绝不误淘汰活跃的第二版
    const retryFirst = await insertProposal(
      makeProposal({
        kind: 'tidy',
        entryIds: [target.id],
        proposedTitle: '服务端口清单（规范第一版）',
        reason: '第一版规范',
      }),
      [1],
    )
    expect(retryFirst).toBeNull()
    const [rowSecondStillPending] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, tidySecond!))
    expect(rowSecondStillPending?.status).toBe('pending')

    // 2. 同来源 update 互相淘汰，不同来源 update 可并存
    const recA1 = await insertProposal(
      makeProposal({
        kind: 'update',
        entryIds: [target.id],
        proposedContent: '端口 9000',
        actionDiscriminator: reconcileDisc('m-src234', 1),
        reason: '来源 1 对账第一版',
      }),
      [2],
    )
    const recB1 = await insertProposal(
      makeProposal({
        kind: 'update',
        entryIds: [target.id],
        proposedContent: '端口 9001',
        actionDiscriminator: reconcileDisc('m-src567', 1),
        reason: '来源 2 对账第一版',
      }),
      [2],
    )
    const recA2 = await insertProposal(
      makeProposal({
        kind: 'update',
        entryIds: [target.id],
        proposedContent: '端口 9002',
        actionDiscriminator: reconcileDisc('m-src234', 2),
        reason: '来源 1 对账第二版',
      }),
      [2],
    )
    const updates = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.kind, 'update'))
    const statusById = new Map(updates.map((u) => [u.id, u.status]))
    expect(statusById.get(recA1!)).toBe('rejected')
    expect(statusById.get(recA2!)).toBe('pending')
    expect(statusById.get(recB1!)).toBe('pending')
  })

  it('link_entries 版本漂移后安全重放（含 8 秒撤销与水位顺延）、幂等 already_satisfied 与场域 fail-closed', async () => {
    const { entrySvc } = makeEntryService()
    const main = await entrySvc.createEntry(
      entryInput({
        title: '开发环境搭建',
        content: '## 依赖工具\n- Node 22\n',
        realms: ['work'],
      }),
    )
    const peerA = await entrySvc.createEntry(
      entryInput({ title: '代理配置', content: '代理规则', realms: ['work'] }),
    )
    const peerB = await entrySvc.createEntry(
      entryInput({ title: '个人笔记', content: '个人事项', realms: ['personal'] }),
    )

    // 先把水位拉到当前版本 1，验证 link_entries 重放后水位顺延
    await database.db.update(entries).set({ dreamCheckedVersion: 1 }).where(eq(entries.id, main.id))
    await markTidyCheckedVersion(database.db, main.id, 1)

    const linkSugId = await insertProposal(
      makeProposal({
        kind: 'link_entries',
        entryIds: [main.id],
        proposedLinks: [
          {
            targetShortId: peerA.shortId,
            targetTitle: peerA.title,
            relation: '参考',
            reason: '开发依赖代理',
          },
        ],
        reason: '补充代理关联',
      }),
      [1],
    )

    // 期间主词条升级到版本 2（正文改动）
    const mainV2 = await entrySvc.updateEntry(main.shortId, {
      content: '## 依赖工具\n- Node 22\n- pnpm 10\n',
    })
    expect(mainV2.version).toBe(2)
    await database.db.update(entries).set({ dreamCheckedVersion: 2 }).where(eq(entries.id, main.id))
    await markTidyCheckedVersion(database.db, main.id, 2)

    // 应用旧版 link_entries：跳过严格版本锁，安全重放并返回实时 previousVersion = 2
    const applied = await entrySvc.applySuggestion(linkSugId!)
    expect(applied.outcome).toBe('rebased')
    expect(applied.entry?.version).toBe(3)
    expect(applied.entry?.previousVersion).toBe(2)

    const [afterRow] = await database.db.select().from(entries).where(eq(entries.id, main.id))
    expect(afterRow?.content).toContain(`[[${peerA.shortId}|`)
    expect(afterRow?.content).toContain('pnpm 10')
    expect(afterRow?.dreamCheckedVersion).toBe(3)
    expect((await loadTidyCheckedVersions(database.db))[main.id]).toBe(3)

    // 验证 8 秒撤销（restoreEntry）可正常恢复到版本 2
    const restored = await entrySvc.restoreEntry(main.shortId, {
      version: applied.entry!.previousVersion!,
      expectedVersion: applied.entry!.version,
    })
    expect(restored.version).toBe(4)
    expect(restored.content).not.toContain(peerA.shortId)

    // 重新写回 peerA 双链后再建一条包含相同双链的建议：验证幂等 already_satisfied（不涨版本、不写空事件、不返回 previousVersion）
    await entrySvc.updateEntry(main.shortId, {
      content: `## 依赖工具\n- Node 22\n- [[${peerA.shortId}|${peerA.title}]]\n`,
    })
    const [preSatisfiedRow] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, main.id))
    const eventsBefore = await database.db
      .select()
      .from(entryEvents)
      .where(eq(entryEvents.entryId, main.id))

    const [satisfiedSug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'link_entries',
        entryIds: [main.id],
        entryVersions: [preSatisfiedRow!.version],
        proposedLinks: [{ targetShortId: peerA.shortId, targetTitle: peerA.title }],
        reason: '已存在双链',
        fingerprint: 'manual-already-satisfied-fp',
        status: 'pending',
      })
      .returning()

    const satisfiedRes = await entrySvc.applySuggestion(satisfiedSug!.id)
    expect(satisfiedRes.outcome).toBe('already_satisfied')
    expect(satisfiedRes.entry?.version).toBe(preSatisfiedRow!.version)
    expect(satisfiedRes.entry?.previousVersion).toBeUndefined()

    const eventsAfter = await database.db
      .select()
      .from(entryEvents)
      .where(eq(entryEvents.entryId, main.id))
    expect(eventsAfter).toHaveLength(eventsBefore.length)

    // 场域 fail-closed：work 词条尝试链接 personal 词条一律 409 links_unavailable
    const [crossRealmSug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'link_entries',
        entryIds: [main.id],
        entryVersions: [preSatisfiedRow!.version],
        proposedLinks: [{ targetShortId: peerB.shortId, targetTitle: peerB.title }],
        reason: '跨场域非法链接',
        fingerprint: 'manual-cross-realm-fp',
        status: 'pending',
      })
      .returning()

    await expect(entrySvc.applySuggestion(crossRealmSug!.id)).rejects.toMatchObject({
      status: 409,
      code: 'links_unavailable',
    })
  })

  it('adjust_boot_mode 与纯元数据 tidy/update 正交漂移安全重放，重叠字段严格冲突', async () => {
    const { entrySvc } = makeEntryService()
    const doc = await entrySvc.createEntry(
      entryInput({
        title: '发布流程手册（旧标题）',
        summary: '旧概要',
        content: '## 步骤\n1. 构建镜像\n2. 推送仓库',
        bootMode: 'full',
        topics: ['release'],
      }),
    )

    const bootSugId = await insertProposal(
      makeProposal({
        kind: 'adjust_boot_mode',
        entryIds: [doc.id],
        proposedBootMode: 'index',
        proposedSummary: '建议生成时的概要',
        reason: '正文较长建议降为目录常驻',
      }),
      [1],
    )
    const tidySugId = await insertProposal(
      makeProposal({
        kind: 'tidy',
        entryIds: [doc.id],
        proposedTitle: '发布流程手册',
        proposedTopics: ['release', 'deploy'],
        proposedContent: '## 步骤\n1. 构建镜像\n2. 推送仓库',
        reason: '规范标题并补全主题',
      }),
      [1],
    )

    // 期间手工更新了概要与正文（版本 2）
    await entrySvc.updateEntry(doc.shortId, {
      summary: '手工写的新概要',
      content: '## 步骤\n1. 构建镜像\n2. 校验签名\n3. 推送仓库',
    })

    // 1. adjust_boot_mode 重放：期间 summary 已变化且未传 overrides.summary，保留最新手工 summary，只改 bootMode
    const bootRes = await entrySvc.applySuggestion(bootSugId!)
    expect(bootRes.outcome).toBe('rebased')
    const [afterBoot] = await database.db.select().from(entries).where(eq(entries.id, doc.id))
    expect(afterBoot?.bootMode).toBe('index')
    expect(afterBoot?.isPinned).toBe(true)
    expect(afterBoot?.summary).toBe('手工写的新概要')

    // 2. 纯元数据 tidy（未改动正文）在 bootMode、summary、content 均已变动时仍与待改字段 (title, topics) 不相交 → 安全重放
    const tidyRes = await entrySvc.applySuggestion(tidySugId!)
    expect(tidyRes.outcome).toBe('rebased')
    const [afterTidy] = await database.db.select().from(entries).where(eq(entries.id, doc.id))
    expect(afterTidy?.title).toBe('发布流程手册')
    expect(afterTidy?.topics).toEqual(['release', 'deploy'])
    expect(afterTidy?.bootMode).toBe('index')
    expect(afterTidy?.content).toContain('校验签名')

    // 3. 目标已满足的 adjust_boot_mode 返回 already_satisfied
    const [alreadyBoot] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'adjust_boot_mode',
        entryIds: [doc.id],
        entryVersions: [afterTidy!.version],
        proposedBootMode: 'index',
        reason: '已是目录常驻',
        fingerprint: 'manual-already-boot-fp',
        status: 'pending',
      })
      .returning()
    const alreadyRes = await entrySvc.applySuggestion(alreadyBoot!.id)
    expect(alreadyRes.outcome).toBe('already_satisfied')
    expect(alreadyRes.entry?.previousVersion).toBeUndefined()

    // 4. adjust_boot_mode 传入人工 overrides.content 且正文已漂移 → 严格 409 version_conflict
    const bootOverrideId = await insertProposal(
      makeProposal({
        kind: 'adjust_boot_mode',
        entryIds: [doc.id],
        proposedBootMode: 'none',
        reason: '降级按需',
      }),
      [afterTidy!.version],
    )
    await entrySvc.updateEntry(doc.shortId, {
      content: `${afterTidy!.content}\n4. 通知值班群`,
    })
    await expect(
      entrySvc.applySuggestion(bootOverrideId!, { content: '人工改写旧版正文' }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'version_conflict',
    })
    const [latestDoc] = await database.db.select().from(entries).where(eq(entries.id, doc.id))

    // 5. 重叠元数据漂移：建议改标题为 A，期间用户已把标题改为 B → 严格 409 version_conflict
    const conflictTidyId = await insertProposal(
      makeProposal({
        kind: 'tidy',
        entryIds: [doc.id],
        proposedTitle: '标题方案甲',
        proposedContent: latestDoc!.content,
        reason: '规范标题',
      }),
      [latestDoc!.version],
    )
    await entrySvc.updateEntry(doc.shortId, { title: '标题方案乙' })
    await expect(entrySvc.applySuggestion(conflictTidyId!)).rejects.toMatchObject({
      status: 409,
      code: 'version_conflict',
    })
  })

  it('reconcile 局部 proposed_patch 在无关小节变动后安全重放，目标小节变动则严格冲突', async () => {
    const { entrySvc } = makeEntryService()
    const ref = await entrySvc.createEntry(
      entryInput({ title: '监控面板', content: 'Grafana 地址' }),
    )
    const doc = await entrySvc.createEntry(
      entryInput({
        title: '生产部署清单',
        content: [
          '## 网络端口',
          '- API 监听 8080',
          `- 关联监控见 [[${ref.shortId}|监控面板]]`,
          '',
          '## 备注',
          '- 初始备注',
        ].join('\n'),
      }),
    )

    const patchOkId = await insertProposal(
      makeProposal({
        kind: 'update',
        entryIds: [doc.id],
        proposedContent: doc.content.replace('8080', '8443'),
        proposedPatch: {
          sectionHeading: '## 网络端口',
          oldText: '- API 监听 8080',
          newText: '- API 监听 8443',
        },
        actionDiscriminator: reconcileDisc('m-ep2345', 1),
        reason: '最新会话确认端口改为 8443',
      }),
      [1],
    )

    // 期间仅改动「## 备注」小节
    await entrySvc.updateEntry(doc.shortId, {
      content: doc.content.replace('- 初始备注', '- 补充值班联系人'),
    })

    const rebased = await entrySvc.applySuggestion(patchOkId!)
    expect(rebased.outcome).toBe('rebased')
    const [afterOk] = await database.db.select().from(entries).where(eq(entries.id, doc.id))
    expect(afterOk?.content).toContain('- API 监听 8443')
    expect(afterOk?.content).toContain('- 补充值班联系人')
    expect(afterOk?.content).toContain(`[[${ref.shortId}|监控面板]]`)

    // 若目标小节原文已被改写，proposed_patch 匹配失败 → 严格 409 version_conflict
    const patchFailId = await insertProposal(
      makeProposal({
        kind: 'update',
        entryIds: [doc.id],
        proposedContent: afterOk!.content.replace('8443', '9443'),
        proposedPatch: {
          sectionHeading: '## 网络端口',
          oldText: '- API 监听 8443',
          newText: '- API 监听 9443',
        },
        actionDiscriminator: reconcileDisc('m-ep6789', 1),
        reason: '再次升级端口',
      }),
      [afterOk!.version],
    )
    await entrySvc.updateEntry(doc.shortId, {
      content: afterOk!.content.replace('- API 监听 8443', '- API 监听 18443（手工调整）'),
    })
    await expect(entrySvc.applySuggestion(patchFailId!)).rejects.toMatchObject({
      status: 409,
      code: 'version_conflict',
    })
  })

  it('整篇 tidy/update 在期间仅有双链追加与合并重定向时自动 Rebase 零丢失，人工编辑或传 overrides.content 必拒', async () => {
    const { entrySvc } = makeEntryService()
    const keepPeer = await entrySvc.createEntry(
      entryInput({ title: '保留目标', content: '保留内容' }),
    )
    const dupPeer = await entrySvc.createEntry(
      entryInput({ title: '重复来源', content: '重复内容' }),
    )
    const extraPeer = await entrySvc.createEntry(
      entryInput({ title: '补充关联', content: '补充内容' }),
    )
    const main = await entrySvc.createEntry(
      entryInput({
        title: '服务运维规范',
        content: `## 规范\n- 参考旧文档 [[${dupPeer.shortId}|重复来源]]\n- 保留凭据 {{cred:prod-db}}\n\n## 历史记录\n- 2025-01 旧记录`,
      }),
    )

    // 基于 main 版本 1 生成整篇精简建议（仍引用 dupPeer）
    const wholeTidyId = await insertProposal(
      makeProposal({
        kind: 'tidy',
        entryIds: [main.id],
        proposedTitle: '服务运维规范',
        proposedContent: `## 规范\n- 现行依赖 [[${dupPeer.shortId}|重复来源]] 与 {{cred:prod-db}}`,
        archivedNotes: [{ occurredAt: '2025-01-01T00:00:00Z', note: '旧记录已归档' }],
        reason: '剥离历史记录',
      }),
      [1],
    )

    // 期间事件 1：通过 dream link_entries 给 main 追加 [[extraPeer]]
    const linkSugId = await insertProposal(
      makeProposal({
        kind: 'link_entries',
        entryIds: [main.id],
        proposedLinks: [
          { targetShortId: extraPeer.shortId, targetTitle: extraPeer.title, relation: '延伸' },
        ],
        reason: '追加延伸双链',
      }),
      [1],
    )
    await entrySvc.applySuggestion(linkSugId!)

    // 期间事件 2：通过 merge_duplicates 把 dupPeer 合并到 keepPeer，触发对 main 的反链自动重定向
    const mergeSugId = await insertProposal(
      makeProposal({
        kind: 'merge_duplicates',
        entryIds: [keepPeer.id, dupPeer.id],
        keepId: keepPeer.id,
        proposedTitle: keepPeer.title,
        proposedContent: '保留内容 + 重复内容',
        reason: '合并重复词条',
      }),
      [keepPeer.version, dupPeer.version],
    )
    const mergeRes = await entrySvc.applySuggestion(mergeSugId!)
    expect(mergeRes.redirectedBacklinkCount).toBe(1)

    // 人工传 overrides.content 遇正文漂移时必须 fail-closed 409
    await expect(
      entrySvc.applySuggestion(wholeTidyId!, { content: '人工改写正文' }),
    ).rejects.toMatchObject({ status: 409, code: 'version_conflict' })

    // 直接应用整篇 tidy：自动将 [[dupPeer]] 重定向为 [[keepPeer]] 并带回净增的 [[extraPeer]]
    const rebased = await entrySvc.applySuggestion(wholeTidyId!)
    expect(rebased.outcome).toBe('rebased')
    const [afterRebase] = await database.db.select().from(entries).where(eq(entries.id, main.id))
    expect(afterRebase?.content).toContain(`[[${keepPeer.shortId}`)
    expect(afterRebase?.content).not.toContain(dupPeer.shortId)
    expect(afterRebase?.content).toContain(`[[${extraPeer.shortId}`)
    expect(afterRebase?.content).toContain('{{cred:prod-db}}')

    // 若期间发生了人工正文编辑，整篇 tidy 必须严格 409 version_conflict
    const manualConflictId = await insertProposal(
      makeProposal({
        kind: 'tidy',
        entryIds: [main.id],
        proposedContent: '精简后的另一版正文',
        reason: '再次精简',
      }),
      [afterRebase!.version],
    )
    await entrySvc.updateEntry(main.shortId, {
      content: `${afterRebase!.content}\n- 人工手写新增规则`,
    })
    await expect(entrySvc.applySuggestion(manualConflictId!)).rejects.toMatchObject({
      status: 409,
      code: 'version_conflict',
    })
  })

  it('高风险类型遇版本漂移严格 409，且 mark_stale/merge_duplicates/distill_episode 软删时级联清理其他 pending', async () => {
    const { entrySvc } = makeEntryService()

    // 1. mark_stale：漂移 409；应用后级联清理同记忆其余 pending
    const staleDoc = await entrySvc.createEntry(
      entryInput({ title: '旧版网关配置', content: '已废弃' }),
    )
    const staleSugId = await insertProposal(
      makeProposal({
        kind: 'mark_stale',
        entryIds: [staleDoc.id],
        reason: '旧网关已下线',
      }),
      [1],
    )
    await entrySvc.updateEntry(staleDoc.shortId, { content: '手工补充说明' })
    await expect(entrySvc.applySuggestion(staleSugId!)).rejects.toMatchObject({
      status: 409,
      code: 'version_conflict',
    })

    const staleSugV2 = await insertProposal(
      makeProposal({
        kind: 'mark_stale',
        entryIds: [staleDoc.id],
        reason: '再次确认已下线',
      }),
      [2],
    )
    const siblingTidyId = await insertProposal(
      makeProposal({
        kind: 'tidy',
        entryIds: [staleDoc.id],
        proposedTitle: '新标题',
        reason: '规范标题',
      }),
      [2],
    )
    await entrySvc.applySuggestion(staleSugV2!)
    const [siblingAfterStale] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, siblingTidyId!))
    expect(siblingAfterStale?.status).toBe('rejected')

    // 2. merge_duplicates：漂移 409；应用后级联清理引用被合并成员的其他 pending
    const keepDoc = await entrySvc.createEntry(
      entryInput({ title: '保留文档', content: '保留正文' }),
    )
    const dropDoc = await entrySvc.createEntry(
      entryInput({ title: '重复文档', content: '重复正文' }),
    )
    const dropSiblingId = await insertProposal(
      makeProposal({
        kind: 'tidy',
        entryIds: [dropDoc.id],
        proposedTitle: '重复文档规范',
        reason: '待清理',
      }),
      [1],
    )
    const mergeDriftedId = await insertProposal(
      makeProposal({
        kind: 'merge_duplicates',
        entryIds: [keepDoc.id, dropDoc.id],
        keepId: keepDoc.id,
        proposedTitle: keepDoc.title,
        proposedContent: '合并正文',
        reason: '合并',
      }),
      [1, 1],
    )
    await entrySvc.updateEntry(keepDoc.shortId, { content: '保留正文修订版' })
    await expect(entrySvc.applySuggestion(mergeDriftedId!)).rejects.toMatchObject({
      status: 409,
      code: 'version_conflict',
    })
    const mergeOkId = await insertProposal(
      makeProposal({
        kind: 'merge_duplicates',
        entryIds: [keepDoc.id, dropDoc.id],
        keepId: keepDoc.id,
        proposedTitle: keepDoc.title,
        proposedContent: '保留正文修订版 + 重复正文',
        reason: '基于最新版合并',
      }),
      [2, 1],
    )
    await entrySvc.applySuggestion(mergeOkId!)
    const [dropSiblingAfterMerge] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, dropSiblingId!))
    expect(dropSiblingAfterMerge?.status).toBe('rejected')

    // 3. distill_episode：版本漂移 409；应用后级联清理引用源摘要的其他 pending
    const ep = await entrySvc.writeEpisode({
      title: '调试记录',
      content: '确认使用 pnpm test 运行测试。',
      realms: ['work'],
    })
    const distillDriftedId = await insertProposal(
      makeProposal({
        kind: 'distill_episode',
        entryIds: [ep.id],
        proposedTitle: '旧版提炼',
        proposedContent: '旧版提炼正文',
        proposedRealms: ['work'],
        reason: '旧版提炼',
      }),
      [1],
    )
    await entrySvc.updateEntry(ep.shortId, { content: '补充记录：还需跑 pnpm typecheck。' })
    await expect(entrySvc.applySuggestion(distillDriftedId!)).rejects.toMatchObject({
      status: 409,
      code: 'version_conflict',
    })
    const epSiblingId = await insertProposal(
      makeProposal({
        kind: 'mark_stale',
        entryIds: [ep.id],
        reason: '摘要可清理',
      }),
      [2],
    )
    const distillId = await insertProposal(
      makeProposal({
        kind: 'distill_episode',
        entryIds: [ep.id],
        proposedTitle: '测试运行约定',
        proposedContent: '统一使用 pnpm test 运行测试。',
        proposedRealms: ['work'],
        reason: '提炼为正式记忆',
      }),
      [2],
    )
    await entrySvc.applySuggestion(distillId!)
    const [epSiblingAfterDistill] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, epSiblingId!))
    expect(epSiblingAfterDistill?.status).toBe('rejected')
  })

  it('reviseSuggestion 在原记忆版本前进时保持无状态不写库，须带 revisedEntryVersions 与编辑稿方可应用，软删记忆报 409 entry_deleted', async () => {
    const { masterKey, entrySvc } = makeEntryService()
    await saveModelEndpoint(database.db, masterKey, CHAT_LLM_SETTING_KEY, {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-chat',
      apiKey: 'sk-chat',
      enabled: true,
    })

    const doc = await entrySvc.createEntry(entryInput({ title: '代理配置', content: '端口 7890' }))
    const sugId = await insertProposal(
      makeProposal({
        kind: 'update',
        entryIds: [doc.id],
        proposedTitle: '代理配置',
        proposedContent: '端口 7891',
        reason: '旧版建议',
      }),
      [1],
    )

    // 记忆版本前进到版本 2
    await entrySvc.updateEntry(doc.shortId, { content: '端口 7890，仅限家里主机' })

    fakeAi.setChatHandler(() =>
      JSON.stringify({
        proposedTitle: '家里主机代理配置',
        proposedSummary: '仅适用于 home-24',
        proposedContent: '端口 7891，仅限家里主机 home-24。',
        proposedDisclosure: '配置 home-24 代理时参考',
        proposedChangeSummary: '结合新版内容并收紧主机范围',
        proposedTopics: ['network'],
        proposedEnvs: ['home-24'],
        proposedRealms: [],
        proposedProjects: [],
        proposedRuntimes: [],
        proposedBootMode: 'none',
        reason: '已结合最新正文修订',
      }),
    )

    const revised = await reviseSuggestion(database.db, masterKey, sugId!, {
      instruction: '收紧到 home-24 主机',
    })
    expect(revised.proposedEnvs).toEqual(['home-24'])
    expect(revised.revisedEntryVersions).toEqual([2])

    // 无状态修订绝不改写数据库 entry_versions；若用户取消编辑后直接点应用仍须严格报 409 避免静默覆盖
    const [untouchedSug] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, sugId!))
    expect(untouchedSug?.entryVersions).toEqual([1])
    await expect(entrySvc.applySuggestion(sugId!, {})).rejects.toMatchObject({
      status: 409,
      code: 'version_conflict',
    })

    // 若修订与提交之间记忆再次变动到版本 3，携带旧 revisedEntryVersions: [2] 仍严格报 409
    await entrySvc.updateEntry(doc.shortId, { content: '端口 7890，仅限家里主机（新增备忘）' })
    await expect(
      entrySvc.applySuggestion(sugId!, {
        title: revised.proposedTitle ?? undefined,
        content: revised.proposedContent,
        envs: revised.proposedEnvs ?? undefined,
        expectedEntryVersions: revised.revisedEntryVersions,
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'version_conflict',
    })

    // 基于最新版本 3 再次修订并携带匹配的 expectedEntryVersions 与编辑稿提交方可成功应用
    const revisedLatest = await reviseSuggestion(database.db, masterKey, sugId!, {
      instruction: '保留新增备忘并收紧到 home-24',
    })
    expect(revisedLatest.revisedEntryVersions).toEqual([3])
    const applied = await entrySvc.applySuggestion(sugId!, {
      title: revisedLatest.proposedTitle ?? undefined,
      content: revisedLatest.proposedContent,
      envs: revisedLatest.proposedEnvs ?? undefined,
      expectedEntryVersions: revisedLatest.revisedEntryVersions,
    })
    expect(applied.outcome).toBe('applied')
    expect(applied.entry?.version).toBe(4)

    // 软删目标仍严格报 409 entry_deleted
    const delDoc = await entrySvc.createEntry(entryInput({ title: '待删文档', content: '内容' }))
    const delSugId = await insertProposal(
      makeProposal({
        kind: 'tidy',
        entryIds: [delDoc.id],
        proposedTitle: '新标题',
        reason: '规范',
      }),
      [1],
    )
    await entrySvc.deleteEntry(delDoc.shortId)
    await expect(
      reviseSuggestion(database.db, masterKey, delSugId!, { instruction: '改一下' }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'entry_deleted',
    })
  })

  it('POST /v1/console/inbox/batch-apply 按目标记忆同事务顺次安全应用、合并单次向量化并隔离单项失败，且 syncState 计算准确', async () => {
    const embedLog: string[] = []
    const { masterKey, entrySvc, jobs } = makeEntryService(embedLog)
    const app = createTestApp(database, { masterKey, jobs })
    const { cookie } = await createOwnerSession(database)

    const doc = await entrySvc.createEntry(
      entryInput({
        title: '前端构建指南（旧）',
        summary: '旧概要',
        content: '## 构建步骤\n- 执行 pnpm build',
        bootMode: 'full',
      }),
    )
    const peer = await entrySvc.createEntry(
      entryInput({ title: '依赖管理规范', content: 'pnpm 规范' }),
    )
    const badPeer = await entrySvc.createEntry(
      entryInput({ title: '个人私有词条', content: '私密内容', realms: ['personal'] }),
    )
    const conflictDoc = await entrySvc.createEntry(
      entryInput({ title: '冲突测试文档', content: '初始正文' }),
    )
    const deletedDoc = await entrySvc.createEntry(
      entryInput({ title: '已删测试文档', content: '待删除' }),
    )

    // 给 doc 同时挂 3 条不同种类的安全建议（均基于版本 1）
    const bootId = await insertProposal(
      makeProposal({
        kind: 'adjust_boot_mode',
        entryIds: [doc.id],
        proposedBootMode: 'index',
        reason: '降级目录常驻',
      }),
      [1],
    )
    const tidyId = await insertProposal(
      makeProposal({
        kind: 'tidy',
        entryIds: [doc.id],
        proposedTitle: '前端构建指南',
        proposedSummary: 'Vite + TypeScript 构建指南',
        proposedContent: '## 构建步骤\n- 执行 pnpm build',
        reason: '规范标题并补概要',
      }),
      [1],
    )
    const linkId = await insertProposal(
      makeProposal({
        kind: 'link_entries',
        entryIds: [doc.id],
        proposedLinks: [{ targetShortId: peer.shortId, targetTitle: peer.title, relation: '配套' }],
        reason: '补充依赖规范双链',
      }),
      [1],
    )

    // 另造一条会失败的跨场域 link_entries（针对工作区词条）
    const workDoc = await entrySvc.createEntry(
      entryInput({ title: '工作区指南', content: '正文', realms: ['work'] }),
    )
    const [badLinkSug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'link_entries',
        entryIds: [workDoc.id],
        entryVersions: [1],
        proposedLinks: [{ targetShortId: badPeer.shortId, targetTitle: badPeer.title }],
        reason: '跨场域链接',
        fingerprint: 'batch-bad-link-fp',
        status: 'pending',
      })
      .returning()

    // 造一条 already_satisfied 的 adjust_boot_mode
    const [satisfiedBootSug] = await database.db
      .insert(dreamSuggestions)
      .values({
        kind: 'adjust_boot_mode',
        entryIds: [workDoc.id],
        entryVersions: [1],
        proposedBootMode: 'none',
        reason: '已是按需',
        fingerprint: 'batch-already-sat-fp',
        status: 'pending',
      })
      .returning()

    // 造一条 conflicted 的整篇 update 与一条 target_deleted 的 tidy，校验 GET /inbox 的 syncState
    const conflictId = await insertProposal(
      makeProposal({
        kind: 'update',
        entryIds: [conflictDoc.id],
        proposedContent: '旧版建议重写正文',
        reason: '整篇重写',
      }),
      [1],
    )
    await entrySvc.updateEntry(conflictDoc.shortId, { content: '用户手工改写的新正文' })

    const deletedSugId = await insertProposal(
      makeProposal({
        kind: 'tidy',
        entryIds: [deletedDoc.id],
        proposedTitle: '新标题',
        reason: '待删',
      }),
      [1],
    )
    await entrySvc.deleteEntry(deletedDoc.shortId)

    // 校验 GET /v1/console/inbox 的 syncState
    const inboxRes = await app.request('/v1/console/inbox', { headers: { cookie } })
    expect(inboxRes.status).toBe(200)
    const inbox = InboxResponse.parse(await inboxRes.json())
    const syncById = new Map(inbox.items.map((item) => [item.id, item.syncState]))
    expect(syncById.get(bootId!)).toBe('fresh')
    expect(syncById.get(satisfiedBootSug!.id)).toBe('already_satisfied')
    expect(syncById.get(conflictId!)).toBe('conflicted')
    expect(syncById.get(deletedSugId!)).toBe('target_deleted')

    // 校验 replayable 状态：先让 workDoc 漂移版本
    await entrySvc.updateEntry(workDoc.shortId, { summary: '新增概要' })
    const inboxAfterDrift = await loadInbox(database.db)
    expect(inboxAfterDrift.items.find((i) => i.id === badLinkSug!.id)?.syncState).toBe('replayable')

    // 发起批量应用：故意乱序传入（link 在前，boot 在后），验证服务端组内自动排序 + 单次去重 embed + 失败隔离
    embedLog.length = 0
    const batchRes = await app.request('/v1/console/inbox/batch-apply', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        items: [
          {
            id: linkId!,
            overrides: {
              proposedLinks: [
                { targetShortId: peer.shortId, targetTitle: peer.title, relation: '配套' },
              ],
            },
          },
          {
            id: tidyId!,
            overrides: {
              title: '前端构建指南',
              summary: 'Vite + TypeScript 构建指南',
              applyArchivedNotes: false,
            },
          },
          { id: bootId! },
          { id: satisfiedBootSug!.id },
          { id: badLinkSug!.id },
        ],
      }),
    })
    expect(batchRes.status).toBe(200)
    const batchBody = BatchApplySuggestionsResponse.parse(await batchRes.json())
    expect(batchBody.appliedCount + batchBody.rebasedCount).toBe(3)
    expect(batchBody.alreadySatisfiedCount).toBe(1)
    expect(batchBody.failedCount).toBe(1)

    const resultById = new Map(batchBody.results.map((r) => [r.id, r]))
    expect(resultById.get(bootId!)?.status).toBe('applied')
    expect(resultById.get(tidyId!)?.status).toBe('rebased')
    expect(resultById.get(linkId!)?.status).toBe('rebased')
    expect(resultById.get(satisfiedBootSug!.id)?.status).toBe('already_satisfied')
    expect(resultById.get(badLinkSug!.id)).toMatchObject({
      status: 'failed',
      code: 'links_unavailable',
    })

    // 同一 doc 顺次应用了 3 条建议，最终保留全部 3 项结果且仅触发 1 次 enqueueEmbed
    const [finalDoc] = await database.db.select().from(entries).where(eq(entries.id, doc.id))
    expect(finalDoc?.bootMode).toBe('index')
    expect(finalDoc?.title).toBe('前端构建指南')
    expect(finalDoc?.summary).toBe('Vite + TypeScript 构建指南')
    expect(finalDoc?.content).toContain(`[[${peer.shortId}|`)
    expect(embedLog.filter((id) => id === doc.id)).toHaveLength(1)
  })

  it('跨记忆整理中 Task A 写入 link_entries 后内存同步阻断 Task B 重复调用，仅保留 1 条待确认双链建议', async () => {
    const { masterKey, entrySvc } = makeEntryService()
    await saveModelEndpoint(database.db, masterKey, CHAT_LLM_SETTING_KEY, {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-chat',
      apiKey: 'sk-chat',
      enabled: true,
    })
    await saveModelEndpoint(database.db, masterKey, EMBEDDING_SETTING_KEY, {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-embed',
      apiKey: 'sk-embed',
      enabled: true,
    })

    // 两个高相似向量词条（余弦 0.85 → 落入高相似簇，Task A 先处理，随后 Task B 审视候补链接）
    const a = await entrySvc.createEntry(
      entryInput({ title: '家庭路由架构', content: '主路由运行 OpenWrt 并负责拨号。' }),
    )
    const b = await entrySvc.createEntry(
      entryInput({ title: '旁路由代理服务', content: '旁路由负责分流与 DNS 解析。' }),
    )

    const vecA = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
    const vecB = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
    vecA[0] = 1
    vecB[0] = 0.85
    vecB[1] = Math.sqrt(1 - 0.85 * 0.85)
    await database.db.insert(entryEmbeddings).values([
      { entryId: a.id, model: 'fake-embed', contentHash: 'h-a', embedding: vecA },
      { entryId: b.id, model: 'fake-embed', contentHash: 'h-b', embedding: vecB },
    ])

    let chatCalls = 0
    fakeAi.setChatHandler((messages) => {
      chatCalls++
      const userMsg = messages.map((m) => m.content).join('\n')
      // Task A（簇决策）同时给 a→b 和 b→a 补双链
      if (userMsg.includes(a.shortId) && userMsg.includes(b.shortId)) {
        return JSON.stringify({
          suggestions: [
            {
              kind: 'link_entries',
              target_short_ids: [a.shortId],
              reason: '主路由与旁路由互补',
              proposed_links: [
                { target_short_id: b.shortId, relation: '协作', reason: '分流由旁路由承接' },
              ],
            },
            {
              kind: 'link_entries',
              target_short_ids: [b.shortId],
              reason: '旁路由依赖主路由网关',
              proposed_links: [
                { target_short_id: a.shortId, relation: '依赖', reason: '上游网关为主路由' },
              ],
            },
          ],
        })
      }
      return JSON.stringify({ suggestions: [] })
    })

    const res = await runDream(database.db, masterKey, {
      runId: 'run-cross-1',
      trigger: 'manual',
      mode: 'cross_memory',
      scope: 'full_corpus',
    })
    expect(res.outcome).toBe('ok')

    // Task A 仅调用 1 次 LLM 即覆盖全部候选双链，Task B 因候选已被 pendingLinks 覆盖净空而跳过调用
    expect(chatCalls).toBe(1)
    const linkRows = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.kind, 'link_entries'))
      .orderBy(desc(dreamSuggestions.createdAt))
    expect(linkRows).toHaveLength(2)
    expect(linkRows.every((r) => r.status === 'pending' && r.proposedLinks?.length === 1)).toBe(
      true,
    )
  })

  it('已决断建议再次应用抛 409 suggestion_already_decided，已删除记忆抛 409 entry_deleted', async () => {
    const { entrySvc } = makeEntryService()
    const doc = await entrySvc.createEntry(
      entryInput({ title: '测试词条', content: '初始内容', bootMode: 'full' }),
    )
    const sugId = await insertProposal(
      makeProposal({
        kind: 'adjust_boot_mode',
        entryIds: [doc.id],
        proposedBootMode: 'index',
        reason: '调整常驻',
      }),
      [1],
    )
    const res = ApplySuggestionResponse.parse(await entrySvc.applySuggestion(sugId!))
    expect(res.outcome).toBe('applied')
    await expect(entrySvc.applySuggestion(sugId!)).rejects.toMatchObject({
      status: 409,
      code: 'suggestion_already_decided',
    })

    const sug2Id = await insertProposal(
      makeProposal({
        kind: 'adjust_boot_mode',
        entryIds: [doc.id],
        proposedBootMode: 'none',
        reason: '改为按需',
      }),
      [2],
    )
    await entrySvc.deleteEntry(doc.shortId)
    await expect(entrySvc.applySuggestion(sug2Id!)).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof MemoryError && err.status === 409 && err.code === 'entry_deleted',
    )
  })

  it('adjust_boot_mode 期间用户手工改过启动加载方式时严格报 409，不静默覆盖用户设置', async () => {
    const { entrySvc } = makeEntryService()
    const doc = await entrySvc.createEntry(
      entryInput({
        title: '常驻规则手册',
        summary: '初始概要',
        content: '规则正文内容',
        bootMode: 'full',
      }),
    )
    const sugId = await insertProposal(
      makeProposal({
        kind: 'adjust_boot_mode',
        entryIds: [doc.id],
        proposedBootMode: 'index',
        reason: '建议改为目录常驻',
      }),
      [1],
    )

    // 建议生成后用户主动改为按需召回
    await entrySvc.updateEntry(doc.shortId, { bootMode: 'none' })
    await expect(entrySvc.applySuggestion(sugId!)).rejects.toMatchObject({
      status: 409,
      code: 'version_conflict',
    })

    // 确认用户设置未被覆盖
    const [afterRow] = await database.db.select().from(entries).where(eq(entries.id, doc.id))
    expect(afterRow?.bootMode).toBe('none')
    expect(afterRow?.isPinned).toBe(false)
  })

  it('batch-apply 后端强拦高风险、明文凭据告警与实质正文变更建议（返回 unsafe_for_batch），仅放行合法安全项', async () => {
    const { masterKey, entrySvc, jobs } = makeEntryService([])
    const app = createTestApp(database, { masterKey, jobs })
    const { cookie } = await createOwnerSession(database)

    const safeDoc = await entrySvc.createEntry(
      entryInput({ title: '可快批文档', content: '正文', bootMode: 'full' }),
    )
    const keepDoc = await entrySvc.createEntry(
      entryInput({ title: '重复主文档', content: '主文档正文' }),
    )
    const dupDoc = await entrySvc.createEntry(
      entryInput({ title: '重复副文档', content: '副文档正文' }),
    )
    const staleDoc = await entrySvc.createEntry(
      entryInput({ title: '待过时文档', content: '旧文档' }),
    )
    const ep = await entrySvc.writeEpisode({ title: '临时摘要', content: '待提炼内容' })
    const rewriteDoc = await entrySvc.createEntry(
      entryInput({ title: '待重写文档', content: '## 章节\n- 原始配置 A' }),
    )
    const secretDoc = await entrySvc.createEntry(
      entryInput({ title: '含告警文档', content: '正文内容', bootMode: 'full' }),
    )

    const safeBootId = await insertProposal(
      makeProposal({
        kind: 'adjust_boot_mode',
        entryIds: [safeDoc.id],
        proposedBootMode: 'index',
        reason: '降级目录常驻',
      }),
      [1],
    )
    const mergeId = await insertProposal(
      makeProposal({
        kind: 'merge_duplicates',
        entryIds: [keepDoc.id, dupDoc.id],
        keepId: keepDoc.id,
        proposedTitle: keepDoc.title,
        proposedContent: '合并正文',
        reason: '合并重复',
      }),
      [1, 1],
    )
    const staleId = await insertProposal(
      makeProposal({
        kind: 'mark_stale',
        entryIds: [staleDoc.id],
        reason: '过时',
      }),
      [1],
    )
    const distillId = await insertProposal(
      makeProposal({
        kind: 'distill_episode',
        entryIds: [ep.id],
        proposedTitle: '提炼文档',
        proposedContent: '提炼正文',
        reason: '提炼',
      }),
      [1],
    )
    const updateId = await insertProposal(
      makeProposal({
        kind: 'update',
        entryIds: [rewriteDoc.id],
        proposedContent: '## 章节\n- 改写配置 B',
        reason: '更新正文',
      }),
      [1],
    )
    const bodyTidyId = await insertProposal(
      makeProposal({
        kind: 'tidy',
        entryIds: [rewriteDoc.id],
        proposedTitle: '新标题',
        proposedContent: '## 章节\n- 实质改写正文内容',
        reason: '改写正文',
      }),
      [1],
    )
    const secretBootId = await insertProposal(
      makeProposal({
        kind: 'adjust_boot_mode',
        entryIds: [secretDoc.id],
        proposedBootMode: 'index',
        secretWarnings: [
          {
            label: '疑似密钥',
            maskedSnippet: 'sk-****1234',
            location: '第 1 行',
          },
        ],
        reason: '含疑似明文告警',
      }),
      [1],
    )

    const res = await app.request('/v1/console/inbox/batch-apply', {
      method: 'POST',
      headers: consoleHeaders(cookie, true),
      body: JSON.stringify({
        items: [
          { id: mergeId! },
          { id: staleId! },
          { id: distillId! },
          { id: updateId! },
          { id: bodyTidyId! },
          { id: secretBootId! },
          { id: safeBootId! },
        ],
      }),
    })
    expect(res.status).toBe(200)
    const body = BatchApplySuggestionsResponse.parse(await res.json())
    expect(body.appliedCount).toBe(1)
    expect(body.failedCount).toBe(6)

    const byId = new Map(body.results.map((r) => [r.id, r]))
    expect(byId.get(safeBootId!)?.status).toBe('applied')
    for (const blockedId of [
      mergeId!,
      staleId!,
      distillId!,
      updateId!,
      bodyTidyId!,
      secretBootId!,
    ]) {
      expect(byId.get(blockedId)).toMatchObject({
        status: 'failed',
        code: 'unsafe_for_batch',
      })
    }

    // 确认被拦截的高风险建议仍保持 pending，且未改动对应记忆
    const stillPending = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.status, 'pending'))
    expect(stillPending).toHaveLength(6)
  })

  it('分项取消正文且传入最新正文不误报 409，永久删除记忆时同步清理关联 pending 建议', async () => {
    const { entrySvc } = makeEntryService()
    const doc = await entrySvc.createEntry(entryInput({ title: '旧标题', content: '初始正文内容' }))
    const tidyId = await insertProposal(
      makeProposal({
        kind: 'tidy',
        entryIds: [doc.id],
        proposedTitle: '规范标题',
        proposedContent: '精简后的另一版正文',
        reason: '规范标题与正文',
      }),
      [1],
    )

    // 期间正文被修改，随后用户刷新取得最新正文并分项仅应用标题（content 传入最新正文）
    const latest = await entrySvc.updateEntry(doc.shortId, { content: '最新手工正文内容' })
    const partialRes = await entrySvc.applySuggestion(tidyId!, {
      title: '规范标题',
      content: latest.content,
      applyArchivedNotes: false,
    })
    expect(partialRes.outcome).toBe('rebased')
    const [afterPartial] = await database.db.select().from(entries).where(eq(entries.id, doc.id))
    expect(afterPartial?.title).toBe('规范标题')
    expect(afterPartial?.content).toBe('最新手工正文内容')

    // 永久删除记忆时自动淘汰指向该记忆的 pending 建议，不留孤儿行
    const orphanSugId = await insertProposal(
      makeProposal({
        kind: 'adjust_boot_mode',
        entryIds: [doc.id],
        proposedBootMode: 'index',
        reason: '待清理',
      }),
      [afterPartial!.version],
    )
    await entrySvc.deleteEntry(doc.shortId)
    await entrySvc.deletePermanent(doc.shortId)
    const [orphanAfter] = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.id, orphanSugId!))
    expect(orphanAfter?.status).toBe('rejected')
  })
})
