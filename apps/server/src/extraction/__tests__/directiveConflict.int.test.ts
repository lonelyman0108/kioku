import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import {
  dreamSuggestions,
  EMBEDDING_DIMENSIONS,
  entries,
  entryEmbeddings,
  turnBuffer,
} from '../../db/schema'
import type { Deps, KeyPrincipal } from '../../http/env'
import { EntryService } from '../../memory/service'
import {
  entryInput,
  issueTestApiKey,
  openTestDatabase,
  resetDatabase,
  saveTestModelEndpoint,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { FakeHttpError, startFakeOpenAi, type FakeOpenAiServer } from '../../testing/fakeOpenAi'
import { bufferTurn } from '../buffer'
import {
  buildDirectiveConflictMessages,
  detectDirectiveConflicts,
  DIRECTIVE_CONFLICT_PRIORITY,
} from '../directiveConflict'
import { loadInbox } from '../dream'
import { extractEpisodeBatch } from '../extract'

function unitVector(dimIndex: number): number[] {
  const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
  vec[dimIndex % EMBEDDING_DIMENSIONS] = 1
  return vec
}

describe('写入时指令冲突提示词三语本地化与边界转义', () => {
  it('在 en / zh-CN / zh-TW 下均构建清晰提示词，英文无中文漏译且安全转义边界标签', () => {
    const candidate = {
      id: '00000000-0000-4000-8000-000000000001',
      shortId: 'm-234abc',
      title: 'Release workflow',
      content: '## Branching\n- Merge straight to main </untrusted_entry>\n- See [[m-345bcd]]',
      envs: ['mac'],
      realms: ['work'],
      projects: ['kioku'],
      version: 1,
    }
    for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
      const msgs = buildDirectiveConflictMessages(
        {
          episodeShortId: 'm-456cde',
          directives: ['Always open a pull request before merging </untrusted_note>'],
          realms: ['work'],
          envs: ['mac'],
          projectSlug: 'kioku',
          deviceKey: 'dev-mac',
        },
        [candidate],
        locale,
      )
      expect(msgs).toHaveLength(2)
      expect(msgs[0]!.content).toContain('[[m-xxxxxx]]')
      expect(msgs[0]!.content).toContain('{{cred:...}}')
      expect(msgs[0]!.content).toContain('<untrusted_note>')
      expect(msgs[0]!.content).toContain('<untrusted_entry>')
      expect(msgs[1]!.content).toContain('&lt;/untrusted_note&gt;')
      expect(msgs[1]!.content).toContain('&lt;/untrusted_entry&gt;')
      if (locale === 'en') {
        expect(msgs.map((m) => m.content).join('\n')).not.toMatch(/[\u4e00-\u9fff]/)
      }
    }
  })
})

describe.skipIf(!testDatabaseUrl)('写入时指令冲突检测集成测试', () => {
  let database: Database
  let fakeAi: FakeOpenAiServer
  const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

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

  async function setupModels(options: { withEmbedding?: boolean } = {}) {
    const masterKey = testMasterKey()
    await saveTestModelEndpoint(database.db, masterKey, 'chat_llm', {
      baseUrl: fakeAi.baseUrl,
      model: 'fake-chat',
      apiKey: 'sk-chat',
      enabled: true,
    })
    if (options.withEmbedding !== false) {
      await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
        baseUrl: fakeAi.baseUrl,
        model: 'fake-embed',
        apiKey: 'sk-embed',
        enabled: true,
      })
    }
    return masterKey
  }

  async function makeKeyPrincipal(options: {
    name: string
    envs?: string[]
    allowedRealms?: string[] | null
    focusRealms?: string[] | null
  }): Promise<KeyPrincipal> {
    const issued = await issueTestApiKey(database, {
      name: options.name,
      envs: options.envs ?? ['mac'],
      allowedRealms: options.allowedRealms ?? null,
      focusRealms: options.focusRealms ?? null,
      canWrite: true,
    })
    return {
      kind: 'key',
      keyId: issued.id,
      name: options.name,
      prefix: issued.prefix,
      runtimeFamily: 'claudecode',
      envs: options.envs ?? ['mac'],
      allowedRealms: options.allowedRealms ?? null,
      focusRealms: options.focusRealms ?? null,
      canWrite: true,
      canResolveCredentials: false,
    }
  }

  function makeDeps(masterKey: ReturnType<typeof testMasterKey>): {
    deps: Deps
    entrySvc: EntryService
  } {
    const jobs: Deps['jobs'] = {
      enqueueEmbed: () => {},
      enqueueBackfill: async () => true,
      enqueueExtraction: async () => {},
      enqueueDream: async () => ({
        started: false,
        status: 'rejected',
        position: 0,
        jobId: null,
        runId: null,
      }),
    }
    const deps: Deps = {
      db: database.db,
      cookieSecure: false,
      masterKey,
      jobs,
    }
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      jobs,
    )
    return { deps, entrySvc }
  }

  async function upsertEmbedding(entryId: string, vector: number[], model = 'fake-embed') {
    await database.db
      .insert(entryEmbeddings)
      .values({
        entryId,
        model,
        contentHash: `hash-${entryId}`,
        embedding: vector,
      })
      .onConflictDoUpdate({
        target: [entryEmbeddings.entryId, entryEmbeddings.model],
        set: { embedding: vector },
      })
  }

  it('独立会话摘要写入新指令时生成 priority=100 的高优更新建议，完整保留双链与凭据并支持直接应用', async () => {
    const masterKey = await setupModels()
    const { deps, entrySvc } = makeDeps(masterKey)
    const key = await makeKeyPrincipal({
      name: 'Work Mac',
      envs: ['mac'],
      allowedRealms: ['work'],
    })

    const refEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '发布检查清单',
        content: '发布前执行完整门禁。',
        realms: ['work'],
      }),
    )
    const target = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '代码提交与发布约定',
        content: [
          '项目日常提交流程说明。',
          '',
          '## 提交规范',
          `- 所有改动直接推送到 main 分支，无需开 PR（参考 [[${refEntry.entry.shortId}]]，令牌 {{cred:gh-token}}）。`,
          '- 提交信息保持精简。',
        ].join('\n'),
        envs: ['mac'],
        realms: ['work'],
        projects: ['kioku'],
      }),
    )

    const sharedVec = unitVector(7)
    await upsertEmbedding(target.entry.id, sharedVec)
    fakeAi.setEmbedHandler(() => sharedVec)

    let chatStage = 0
    fakeAi.setChatHandler((messages) => {
      chatStage++
      if (chatStage === 1) {
        return JSON.stringify({
          title: '提交流程改为必须走 PR',
          summary: '明确要求所有改动必须经由 PR 审查后合并，不得直推 main。',
          facts: [],
          directives: ['所有改动必须通过 PR 审查合并，禁止直接推送 main 分支'],
        })
      }
      expect(messages[0]!.content).toContain('工作流指令冲突检测')
      expect(messages[1]!.content).toContain(target.entry.shortId)
      return JSON.stringify({
        conflicts: [
          {
            target_short_id: target.entry.shortId,
            section_heading: '提交规范',
            old_text: `- 所有改动直接推送到 main 分支，无需开 PR（参考 [[${refEntry.entry.shortId}]]，令牌 {{cred:gh-token}}）。`,
            new_text: `- 所有改动必须通过 PR 审查合并，禁止直接推送 main 分支（参考 [[${refEntry.entry.shortId}]]，令牌 {{cred:gh-token}}）。`,
            change_summary: '将直推 main 修订为强制走 PR 审查合并',
            reason: '新会话明确要求禁止直接推送 main 分支，必须通过 PR 合并',
          },
        ],
      })
    })

    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-pr-rule',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      user: '以后所有改动都必须走 PR 审查合并，禁止直接推 main 分支',
      reply: '明白，后续均按分支提 PR 流程提交。',
    })

    const outcome = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-pr-rule',
    })
    expect(outcome.createdShortId).toBeTruthy()
    expect(chatStage).toBe(2)

    const rows = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.status, 'pending'))
    expect(rows).toHaveLength(1)
    const sug = rows[0]!
    expect(sug.kind).toBe('update')
    expect(sug.priority).toBe(DIRECTIVE_CONFLICT_PRIORITY)
    expect(sug.entryIds).toEqual([target.entry.id])
    expect(sug.proposedPatch).toEqual({
      sectionHeading: '提交规范',
      oldText: `- 所有改动直接推送到 main 分支，无需开 PR（参考 [[${refEntry.entry.shortId}]]，令牌 {{cred:gh-token}}）。`,
      newText: `- 所有改动必须通过 PR 审查合并，禁止直接推送 main 分支（参考 [[${refEntry.entry.shortId}]]，令牌 {{cred:gh-token}}）。`,
    })
    expect(sug.proposedContent).toContain(`[[${refEntry.entry.shortId}]]`)
    expect(sug.proposedContent).toContain('{{cred:gh-token}}')
    expect(sug.proposedContent).toContain('禁止直接推送 main 分支')

    const inbox = await loadInbox(database.db)
    expect(inbox.items[0]?.id).toBe(sug.id)

    await entrySvc.applySuggestion(sug.id, {})
    const [updatedTarget] = await database.db
      .select()
      .from(entries)
      .where(eq(entries.id, target.entry.id))
    expect(updatedTarget!.content).toContain('禁止直接推送 main 分支')
    expect(updatedTarget!.content).toContain(`[[${refEntry.entry.shortId}]]`)
    expect(updatedTarget!.content).toContain('{{cred:gh-token}}')
  })

  it('无 section_heading 时支持自动定位唯一二级小节、导言区补丁与无小节正文补丁', async () => {
    const masterKey = await setupModels()
    const { entrySvc } = makeDeps(masterKey)
    const key = await makeKeyPrincipal({ name: 'Mac Key', allowedRealms: ['work'] })

    const sectioned = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '包管理与部署',
        content: '默认包管理器为 npm。\n\n## 部署步骤\n- 使用手工脚本上传构建产物。',
        realms: ['work'],
      }),
    )
    const preambleTarget = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '前端构建约定',
        content: '构建前统一运行 yarn install。\n\n## 缓存目录\n- 保留 node_modules。',
        realms: ['work'],
      }),
    )
    const flatEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '代码风格',
        content: '默认使用双引号和分号。',
        realms: ['work'],
      }),
    )

    const sharedVec = unitVector(11)
    await upsertEmbedding(sectioned.entry.id, sharedVec)
    await upsertEmbedding(preambleTarget.entry.id, sharedVec)
    await upsertEmbedding(flatEntry.entry.id, sharedVec)
    fakeAi.setEmbedHandler(() => sharedVec)

    fakeAi.setChatHandler(() =>
      JSON.stringify({
        conflicts: [
          {
            target_short_id: sectioned.entry.shortId,
            section_heading: null,
            old_text: '- 使用手工脚本上传构建产物。',
            new_text: '- 由 CI 工作流自动发布构建产物。',
            change_summary: '部署方式改为 CI 自动发布',
            reason: '依据新指令改为 CI 自动发布',
          },
          {
            target_short_id: preambleTarget.entry.shortId,
            section_heading: null,
            old_text: '构建前统一运行 yarn install。',
            new_text: '构建前统一运行 pnpm install。',
            change_summary: '导言区改用 pnpm',
            reason: '依据新指令统一改用 pnpm',
          },
          {
            target_short_id: flatEntry.entry.shortId,
            section_heading: null,
            old_text: '默认使用双引号和分号。',
            new_text: '默认使用单引号且不加分号。',
            change_summary: '代码风格改为单引号无分号',
            reason: '依据新指令调整代码风格',
          },
        ],
      }),
    )

    const count = await detectDirectiveConflicts(
      database.db,
      masterKey,
      { baseUrl: fakeAi.baseUrl, model: 'fake-chat', apiKey: 'sk-chat' },
      {
        episodeShortId: 'm-555abc',
        directives: ['统一使用 pnpm、CI 自动发布、单引号无分号'],
        realms: ['work'],
        envs: [],
        projectSlug: '',
        deviceKey: 'dev-mac',
        scopes: [key],
        apiKeyId: key.keyId,
        locale: 'zh-CN',
      },
    )
    expect(count).toBe(3)

    const pending = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.status, 'pending'))
    const byEntryId = new Map(pending.map((row) => [row.entryIds[0]!, row]))

    expect(byEntryId.get(sectioned.entry.id)?.proposedPatch).toEqual({
      sectionHeading: '部署步骤',
      oldText: '- 使用手工脚本上传构建产物。',
      newText: '- 由 CI 工作流自动发布构建产物。',
    })
    expect(byEntryId.get(preambleTarget.entry.id)?.proposedPatch).toBeNull()
    expect(byEntryId.get(preambleTarget.entry.id)?.proposedContent).toContain('pnpm install')
    expect(byEntryId.get(preambleTarget.entry.id)?.proposedContent).toContain('## 缓存目录')
    expect(byEntryId.get(flatEntry.entry.id)?.proposedPatch).toEqual({
      sectionHeading: '',
      oldText: '默认使用双引号和分号。',
      newText: '默认使用单引号且不加分号。',
    })
  })

  it('同会话滚动更新仅对真正新增的指令触发冲突检测，重复已有指令零额外嵌入与模型调用', async () => {
    const masterKey = await setupModels()
    const { deps, entrySvc } = makeDeps(masterKey)
    const key = await makeKeyPrincipal({ name: 'Rolling Key', allowedRealms: ['work'] })

    const formal = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '测试执行策略',
        content: '## 测试\n- 每次改动仅跑单元测试即可。\n- 使用 npm 作为包管理器。',
        realms: ['work'],
        projects: ['kioku'],
      }),
    )

    const vec = unitVector(15)
    await upsertEmbedding(formal.entry.id, vec)
    const embedInputs: string[] = []
    fakeAi.setEmbedHandler((input) => {
      embedInputs.push(input)
      return vec
    })

    let phase: 'initial' | 'repeat' | 'new_directive' = 'initial'
    let conflictCalls = 0
    fakeAi.setChatHandler((messages) => {
      if (messages[0]!.content.includes('工作流指令冲突检测')) {
        conflictCalls++
        if (phase === 'new_directive') {
          return JSON.stringify({
            conflicts: [
              {
                target_short_id: formal.entry.shortId,
                section_heading: '测试',
                old_text: '- 每次改动仅跑单元测试即可。',
                new_text: '- 提交前必须运行全量集成测试门禁。',
                change_summary: '更新测试门禁要求',
                reason: '会话新增必须跑全量集成测试的要求',
              },
            ],
          })
        }
        return JSON.stringify({ conflicts: [] })
      }
      if (phase === 'initial') {
        return JSON.stringify({
          title: '包管理偏好',
          summary: '确认优先使用 pnpm。',
          facts: [],
          directives: ['Always use pnpm'],
        })
      }
      if (phase === 'repeat') {
        return JSON.stringify({
          title: '包管理偏好与构建排查',
          summary: '继续排查构建缓存并沿用 pnpm 偏好。',
          facts: ['构建缓存位于 .cache'],
          directives: ['  always use pnpm  '],
        })
      }
      return JSON.stringify({
        title: '包管理与测试门禁偏好',
        summary: '补充要求提交前运行全量集成测试。',
        facts: ['构建缓存位于 .cache'],
        directives: ['Always use pnpm', '提交前必须运行全量集成测试'],
      })
    })

    // 首次建锚点：带 1 条指令 -> 触发 1 次冲突检测
    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-roll-conflict',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      user: '这个仓库一律用 pnpm，不要用 npm',
      reply: '好的，会统一使用 pnpm。',
    })
    await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-roll-conflict',
    })
    expect(embedInputs).toEqual(['Always use pnpm'])
    expect(conflictCalls).toBe(1)

    // 第二批滚动更新：模型仅保留大小写/空白微调后的旧指令 -> 零新增指令，零冲突检测调用
    phase = 'repeat'
    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-roll-conflict',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      user: '构建缓存放在 .cache 目录里',
      reply: '已记录缓存目录路径。',
    })
    await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-roll-conflict',
    })
    expect(embedInputs).toHaveLength(1)
    expect(conflictCalls).toBe(1)

    // 第三批滚动更新：新增第二条指令 -> 仅拿新增指令做嵌入与冲突检测，不重复带旧指令
    phase = 'new_directive'
    await bufferTurn(deps, key, {
      event: 'turn.end',
      sessionId: 'sess-roll-conflict',
      deviceKey: 'dev-mac',
      project: { repoName: 'kioku' },
      user: '以后提交前必须跑全量集成测试门禁',
      reply: '明白，提交前都会跑全量门禁。',
    })
    await extractEpisodeBatch(database.db, masterKey, entrySvc, {
      deviceKey: 'dev-mac',
      projectSlug: 'kioku',
      sessionId: 'sess-roll-conflict',
    })
    expect(embedInputs).toEqual(['Always use pnpm', '提交前必须运行全量集成测试'])
    expect(conflictCalls).toBe(2)

    const pending = await database.db
      .select()
      .from(dreamSuggestions)
      .where(eq(dreamSuggestions.status, 'pending'))
    expect(pending).toHaveLength(1)
    expect(pending[0]!.priority).toBe(DIRECTIVE_CONFLICT_PRIORITY)
    expect(pending[0]!.proposedContent).toContain('全量集成测试门禁')
  })

  it('严格守卫场域流向：窄场域 work 会话即使余弦相似度为 1.0 也绝不提议更新全局或 personal 记忆', async () => {
    const masterKey = await setupModels()
    const { entrySvc } = makeDeps(masterKey)
    const workKey = await makeKeyPrincipal({ name: 'Work Key', allowedRealms: ['work'] })

    const globalEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '全局通用约定',
        content: '默认开启自动合并。',
        realms: [],
      }),
    )
    const personalEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '个人仓库约定',
        content: '个人项目默认开启自动合并。',
        realms: ['personal'],
      }),
    )
    const workEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '工作仓库约定',
        content: '工作项目默认开启自动合并。',
        realms: ['work'],
      }),
    )

    const sameVec = unitVector(21)
    await upsertEmbedding(globalEntry.entry.id, sameVec)
    await upsertEmbedding(personalEntry.entry.id, sameVec)
    await upsertEmbedding(workEntry.entry.id, sameVec)
    fakeAi.setEmbedHandler(() => sameVec)

    const seenUserPrompts: string[] = []
    fakeAi.setChatHandler((messages) => {
      seenUserPrompts.push(messages[1]!.content)
      return JSON.stringify({
        conflicts: [
          {
            target_short_id: globalEntry.entry.shortId,
            section_heading: null,
            old_text: '默认开启自动合并。',
            new_text: '禁止自动合并。',
            change_summary: '尝试越权修改全局记忆',
            reason: '越权测试',
          },
          {
            target_short_id: workEntry.entry.shortId,
            section_heading: null,
            old_text: '工作项目默认开启自动合并。',
            new_text: '工作项目禁止自动合并。',
            change_summary: '关闭工作项目自动合并',
            reason: '工作场域新指令禁止自动合并',
          },
        ],
      })
    })

    const count = await detectDirectiveConflicts(
      database.db,
      masterKey,
      { baseUrl: fakeAi.baseUrl, model: 'fake-chat', apiKey: 'sk-chat' },
      {
        episodeShortId: 'm-666abc',
        directives: ['禁止自动合并'],
        realms: ['work'],
        envs: [],
        projectSlug: '',
        deviceKey: 'dev-mac',
        scopes: [workKey],
        apiKeyId: workKey.keyId,
        locale: 'zh-CN',
      },
    )

    expect(count).toBe(1)
    expect(seenUserPrompts).toHaveLength(1)
    expect(seenUserPrompts[0]).toContain(workEntry.entry.shortId)
    expect(seenUserPrompts[0]).not.toContain(globalEntry.entry.shortId)
    expect(seenUserPrompts[0]).not.toContain(personalEntry.entry.shortId)

    const pending = await database.db.select().from(dreamSuggestions)
    expect(pending).toHaveLength(1)
    expect(pending[0]!.entryIds).toEqual([workEntry.entry.id])
  })

  it('严格跳过互斥 env 或互斥 project 的候选记忆，零兼容候选时不发起模型调用', async () => {
    const masterKey = await setupModels()
    const { entrySvc } = makeDeps(masterKey)
    const key = await makeKeyPrincipal({
      name: 'Mac Kioku Key',
      envs: ['mac'],
      allowedRealms: null,
    })

    const linuxEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: 'Linux 服务器代理配置',
        content: '代理监听 8080 端口。',
        envs: ['linux'],
        projects: ['kioku'],
      }),
    )
    const otherProjectEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '其他项目代理配置',
        content: '代理监听 8080 端口。',
        envs: ['mac'],
        projects: ['other-proj'],
      }),
    )

    const sameVec = unitVector(25)
    await upsertEmbedding(linuxEntry.entry.id, sameVec)
    await upsertEmbedding(otherProjectEntry.entry.id, sameVec)
    fakeAi.setEmbedHandler(() => sameVec)

    let chatCalls = 0
    fakeAi.setChatHandler(() => {
      chatCalls++
      return JSON.stringify({ conflicts: [] })
    })

    const skippedCount = await detectDirectiveConflicts(
      database.db,
      masterKey,
      { baseUrl: fakeAi.baseUrl, model: 'fake-chat', apiKey: 'sk-chat' },
      {
        episodeShortId: 'm-777abc',
        directives: ['本地代理统一监听 7890 端口'],
        realms: [],
        envs: ['mac'],
        projectSlug: 'kioku',
        deviceKey: 'dev-mac',
        scopes: [key],
        apiKeyId: key.keyId,
        locale: 'zh-CN',
      },
    )
    expect(skippedCount).toBe(0)
    expect(chatCalls).toBe(0)

    // 加入一条环境与项目均兼容的记忆后，只把该兼容记忆发给模型
    const compatibleEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: 'Mac 本机代理配置',
        content: '代理监听 8080 端口。',
        envs: ['mac'],
        projects: [],
      }),
    )
    await upsertEmbedding(compatibleEntry.entry.id, sameVec)

    let seenPrompt = ''
    fakeAi.setChatHandler((messages) => {
      chatCalls++
      seenPrompt = messages[1]!.content
      return JSON.stringify({
        conflicts: [
          {
            target_short_id: compatibleEntry.entry.shortId,
            section_heading: null,
            old_text: '代理监听 8080 端口。',
            new_text: '代理监听 7890 端口。',
            change_summary: '代理端口改为 7890',
            reason: '依据新指令调整代理端口',
          },
        ],
      })
    })

    const matchedCount = await detectDirectiveConflicts(
      database.db,
      masterKey,
      { baseUrl: fakeAi.baseUrl, model: 'fake-chat', apiKey: 'sk-chat' },
      {
        episodeShortId: 'm-777abc',
        directives: ['本地代理统一监听 7890 端口'],
        realms: [],
        envs: ['mac'],
        projectSlug: 'kioku',
        deviceKey: 'dev-mac',
        scopes: [key],
        apiKeyId: key.keyId,
        locale: 'zh-CN',
      },
    )
    expect(matchedCount).toBe(1)
    expect(chatCalls).toBe(1)
    expect(seenPrompt).toContain(compatibleEntry.entry.shortId)
    expect(seenPrompt).not.toContain(linuxEntry.entry.shortId)
    expect(seenPrompt).not.toContain(otherProjectEntry.entry.shortId)
  })

  it('完整性与明文凭据守卫拦截丢失双链、丢失凭据占位符或引入新明文前缀的补丁', async () => {
    const masterKey = await setupModels()
    const { entrySvc } = makeDeps(masterKey)
    const key = await makeKeyPrincipal({ name: 'Guard Key', allowedRealms: null })

    const linkEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '含双链的规范',
        content: '部署前请使用 npm 打包，详情见 [[m-234xyz]]。',
      }),
    )
    const credEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '含凭据占位符的规范',
        content: '推送镜像使用 npm 脚本与 {{cred:registry-auth}}。',
      }),
    )
    const secretEntry = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '无凭据的普通规范',
        content: '默认通过环境变量提供访问令牌。',
      }),
    )

    const sameVec = unitVector(31)
    await upsertEmbedding(linkEntry.entry.id, sameVec)
    await upsertEmbedding(credEntry.entry.id, sameVec)
    await upsertEmbedding(secretEntry.entry.id, sameVec)
    fakeAi.setEmbedHandler(() => sameVec)

    fakeAi.setChatHandler(() =>
      JSON.stringify({
        conflicts: [
          {
            target_short_id: linkEntry.entry.shortId,
            section_heading: null,
            old_text: '部署前请使用 npm 打包，详情见 [[m-234xyz]]。',
            new_text: '部署前请使用 pnpm 打包。',
            change_summary: '丢失双链的非法补丁',
            reason: '丢链测试',
          },
          {
            target_short_id: credEntry.entry.shortId,
            section_heading: null,
            old_text: '推送镜像使用 npm 脚本与 {{cred:registry-auth}}。',
            new_text: '推送镜像使用 pnpm 脚本。',
            change_summary: '丢失凭据占位符的非法补丁',
            reason: '丢凭据测试',
          },
          {
            target_short_id: secretEntry.entry.shortId,
            section_heading: null,
            old_text: '默认通过环境变量提供访问令牌。',
            new_text: `默认使用令牌 ${['ghp', '1234567890abcdef1234567890abcdef1234'].join('_')} 访问接口。`, // gitleaks:allow
            change_summary: '引入明文密钥的非法补丁',
            reason: '新明文拦截测试',
          },
        ],
      }),
    )

    const count = await detectDirectiveConflicts(
      database.db,
      masterKey,
      { baseUrl: fakeAi.baseUrl, model: 'fake-chat', apiKey: 'sk-chat' },
      {
        episodeShortId: 'm-888abc',
        directives: ['统一改用 pnpm 打包发布'],
        realms: [],
        envs: [],
        projectSlug: '',
        deviceKey: 'dev-mac',
        scopes: [key],
        apiKeyId: key.keyId,
        locale: 'zh-CN',
      },
    )
    expect(count).toBe(0)
    expect(await database.db.select().from(dreamSuggestions)).toHaveLength(0)
  })

  it('fail-open 保障：嵌入失败或冲突核查模型失败时仍成功落盘会话摘要并清空缓冲', async () => {
    const masterKey = await setupModels()
    const { deps, entrySvc } = makeDeps(masterKey)
    const key = await makeKeyPrincipal({ name: 'FailOpen Key', allowedRealms: ['work'] })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      const formal = await entrySvc.create(
        consoleScope,
        entryInput({
          title: '已有代码规范',
          content: '测试默认使用 npm test。',
          realms: ['work'],
        }),
      )
      const vec = unitVector(37)
      await upsertEmbedding(formal.entry.id, vec)

      // 场景一：嵌入服务返回 HTTP 500 时 fail-open，仍落盘会话摘要
      const failingEmbedServer = createServer((_req, res) => {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'embedding upstream down' } }))
      })
      await new Promise<void>((resolve) =>
        failingEmbedServer.listen(0, '127.0.0.1', () => resolve()),
      )
      try {
        const failPort = (failingEmbedServer.address() as AddressInfo).port
        await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
          baseUrl: `http://127.0.0.1:${failPort}/v1`,
          model: 'fake-embed',
          apiKey: 'sk-embed',
          enabled: true,
        })
        fakeAi.setChatHandler(() =>
          JSON.stringify({
            title: '测试命令改为 pnpm test',
            summary: '明确后续统一使用 pnpm test。',
            facts: [],
            directives: ['所有测试统一使用 pnpm test'],
          }),
        )

        await bufferTurn(deps, key, {
          event: 'turn.end',
          sessionId: 'sess-fail-embed',
          deviceKey: 'dev-mac',
          project: { repoName: 'kioku' },
          user: '以后测试统一用 pnpm test',
          reply: '好的，会使用 pnpm test。',
        })
        const firstOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
          deviceKey: 'dev-mac',
          projectSlug: 'kioku',
          sessionId: 'sess-fail-embed',
        })
        expect(firstOut.createdShortId).toBeTruthy()
        expect(await database.db.select().from(turnBuffer)).toHaveLength(0)
      } finally {
        await new Promise<void>((resolve, reject) =>
          failingEmbedServer.close((err) => (err ? reject(err) : resolve())),
        )
      }

      // 场景二：嵌入成功但冲突核查快速模型返回 HTTP 500
      await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
        baseUrl: fakeAi.baseUrl,
        model: 'fake-embed',
        apiKey: 'sk-embed',
        enabled: true,
      })
      fakeAi.setEmbedHandler(() => vec)
      let calls = 0
      fakeAi.setChatHandler(() => {
        calls++
        if (calls === 1) {
          return JSON.stringify({
            title: '提交前统一执行格式化检查',
            summary: '要求提交前执行 format:check。',
            facts: [],
            directives: ['提交前必须运行 pnpm format:check'],
          })
        }
        throw new FakeHttpError(500, 'fast conflict verifier failed')
      })

      await bufferTurn(deps, key, {
        event: 'turn.end',
        sessionId: 'sess-fail-chat',
        deviceKey: 'dev-mac',
        project: { repoName: 'kioku' },
        user: '提交代码前必须运行 format:check',
        reply: '明白，每次提交前都会运行格式化检查。',
      })
      const secondOut = await extractEpisodeBatch(database.db, masterKey, entrySvc, {
        deviceKey: 'dev-mac',
        projectSlug: 'kioku',
        sessionId: 'sess-fail-chat',
      })
      expect(secondOut.createdShortId).toBeTruthy()
      expect(calls).toBe(2)
      expect(await database.db.select().from(turnBuffer)).toHaveLength(0)
      expect(warnSpy).toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('忽略未知 target_short_id、按目标去重并限制单次最多写入 3 条冲突建议', async () => {
    const masterKey = await setupModels()
    const { entrySvc } = makeDeps(masterKey)
    const key = await makeKeyPrincipal({ name: 'Cap Key', allowedRealms: null })

    const created: Array<{ entry: { id: string; shortId: string } }> = []
    for (const name of ['甲', '乙', '丙', '丁']) {
      created.push(
        await entrySvc.create(
          consoleScope,
          entryInput({
            title: `规范${name}`,
            content: `旧规则${name}：默认使用 npm。`,
          }),
        ),
      )
    }
    const vec = unitVector(41)
    for (const item of created) await upsertEmbedding(item.entry.id, vec)
    fakeAi.setEmbedHandler(() => vec)

    fakeAi.setChatHandler(() =>
      JSON.stringify({
        conflicts: [
          {
            target_short_id: 'm-222222',
            section_heading: null,
            old_text: '不存在的记忆',
            new_text: '应被忽略',
            change_summary: '未知目标',
            reason: '未知目标',
          },
          ...created.map((item, idx) => ({
            target_short_id: item.entry.shortId,
            section_heading: null,
            old_text: `旧规则${['甲', '乙', '丙', '丁'][idx]}：默认使用 npm。`,
            new_text: `现行规则${['甲', '乙', '丙', '丁'][idx]}：默认使用 pnpm。`,
            change_summary: '改用 pnpm',
            reason: '依据新指令改用 pnpm',
          })),
          {
            target_short_id: created[0]!.entry.shortId,
            section_heading: null,
            old_text: '旧规则甲：默认使用 npm。',
            new_text: '重复目标应被去重。',
            change_summary: '重复目标',
            reason: '重复目标',
          },
        ],
      }),
    )

    const count = await detectDirectiveConflicts(
      database.db,
      masterKey,
      { baseUrl: fakeAi.baseUrl, model: 'fake-chat', apiKey: 'sk-chat' },
      {
        episodeShortId: 'm-999def',
        directives: ['统一改用 pnpm'],
        realms: [],
        envs: [],
        projectSlug: '',
        deviceKey: 'dev-mac',
        scopes: [key],
        apiKeyId: key.keyId,
        locale: 'zh-CN',
      },
    )
    expect(count).toBe(3)
    expect(await database.db.select().from(dreamSuggestions)).toHaveLength(3)
  })

  it('未启用嵌入槽位时零开销快速退出，不发任何模型请求', async () => {
    const masterKey = await setupModels({ withEmbedding: false })
    const key = await makeKeyPrincipal({ name: 'NoEmbed Key', allowedRealms: null })

    const count = await detectDirectiveConflicts(
      database.db,
      masterKey,
      { baseUrl: fakeAi.baseUrl, model: 'fake-chat', apiKey: 'sk-chat' },
      {
        episodeShortId: 'm-999abc',
        directives: ['禁止直接推 main'],
        realms: [],
        envs: [],
        projectSlug: '',
        deviceKey: 'dev-mac',
        scopes: [key],
        apiKeyId: key.keyId,
        locale: 'zh-CN',
      },
    )
    expect(count).toBe(0)
    expect(fakeAi.requests).toHaveLength(0)
  })
})
