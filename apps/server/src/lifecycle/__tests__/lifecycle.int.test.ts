import { LifecycleEventResponse } from '@kioku/contracts'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { CredentialService } from '../../credential/service'
import type { Database } from '../../db/client'
import { turnBuffer } from '../../db/schema'
import { EntryService } from '../../memory/service'
import {
  createTestApp,
  entryInput,
  issueTestApiKey,
  openTestDatabase,
  resetDatabase,
  saveTestModelEndpoint,
  testDatabaseUrl,
  testMasterKey,
} from '../../testing/db'
import { HOST_CONTEXT_LIMIT, hostOutput, PROMPT_SEMANTIC_TIMEOUT_MS } from '../lifecycle'

describe('hostOutput 宿主输出格式兼容', () => {
  it('按运行时返回与已部署插件一致的 hostOutput 结构，并为主流客户端配置上下文上限', () => {
    expect(PROMPT_SEMANTIC_TIMEOUT_MS).toBe(3_000)
    expect(HOST_CONTEXT_LIMIT).toMatchObject({
      claudecode: 9_500,
      codex: 9_500,
      zcode: 9_500,
      agy: 11_000,
      gemini: 11_000,
      opencode: 11_000,
      pi: 11_000,
      omp: 11_000,
    })
    expect(hostOutput('claudecode', 'session.start', 'ctx')).toEqual({
      mode: 'stdout_json',
      value: { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'ctx' } },
    })
    expect(hostOutput('claudecode', 'prompt.submit', 'ctx')).toEqual({
      mode: 'stdout_text',
      value: 'ctx',
    })
    expect(hostOutput('codex', 'prompt.submit', 'ctx')).toEqual({
      mode: 'stdout_json',
      value: {
        hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'ctx' },
      },
    })
    expect(hostOutput('zcode', 'session.start', 'ctx')).toEqual({
      mode: 'stdout_json',
      value: {
        hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'ctx' },
      },
    })
    expect(hostOutput('zcode', 'prompt.submit', 'ctx')).toEqual({
      mode: 'stdout_json',
      value: {
        hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'ctx' },
      },
    })
    expect(hostOutput('gemini', 'prompt.submit', 'ctx')).toEqual({
      mode: 'stdout_json',
      value: { hookSpecificOutput: { hookEventName: 'BeforeAgent', additionalContext: 'ctx' } },
    })
    expect(hostOutput('agy', 'session.start', 'ctx')).toEqual({
      mode: 'stdout_json',
      value: { injectSteps: [{ systemMessage: { systemMessage: 'ctx' } }] },
    })
    expect(hostOutput('opencode', 'session.start', 'ctx')).toEqual({
      mode: 'return_value',
      value: { context: 'ctx' },
    })
    expect(hostOutput('hob', 'session.start', 'ctx')).toEqual({
      mode: 'return_value',
      value: { context: 'ctx' },
    })
    expect(hostOutput('hob', 'prompt.submit', 'ctx')).toEqual({
      mode: 'return_value',
      value: { context: 'ctx' },
    })
    expect(hostOutput('omp', 'session.start', 'ctx')).toEqual({
      mode: 'return_value',
      value: { context: 'ctx' },
    })
    expect(hostOutput('omp', 'prompt.submit', 'ctx')).toEqual({
      mode: 'return_value',
      value: { context: 'ctx' },
    })
    expect(hostOutput('claudecode', 'prompt.submit', '   ')).toEqual({
      mode: 'none',
      value: null,
    })
  })
})

describe.skipIf(!testDatabaseUrl)('生命周期事件接口 /v1/lifecycle/event', () => {
  let database: Database

  beforeAll(async () => {
    database = await openTestDatabase()
  })

  beforeEach(async () => {
    await resetDatabase(database)
  })

  afterAll(async () => {
    await database.close()
  })

  it('完整处理 session.start、prompt.submit 与 turn.end，并静默兼容旧版 context 字段', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    const pinned = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '代码风格',
        content: '使用 TypeScript 严格模式与 pnpm。',
        isPinned: true,
        envs: ['mac'],
      }),
    )
    const recallTarget = await entrySvc.create(
      consoleScope,
      entryInput({
        title: 'pgvector 索引构建参数',
        content: 'HNSW 索引采用 vector_cosine_ops 算子。',
        disclosure: '排查向量检索性能或重建索引时参考',
        envs: ['mac'],
      }),
    )

    const key = await issueTestApiKey(database, {
      runtimeFamily: 'claudecode',
      envs: ['mac'],
      canWrite: true,
    })

    // 1. session.start 返回常驻记忆与指南（含旧插件附带的多余 context 字段不报错）
    const startRes = await app.request('/v1/lifecycle/event', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        event: 'session.start',
        sessionId: 'sess-1',
        deviceKey: 'dev-mac',
        project: { repoName: 'kioku' },
        context: { chatType: 'direct', legacyExtraField: 'ignored' },
      }),
    })
    expect(startRes.status).toBe(200)
    const started = LifecycleEventResponse.parse(await startRes.json())
    expect(started.hostOutput.mode).toBe('stdout_json')
    expect(started.shortIds).toContain(pinned.entry.shortId)

    // 2. prompt.submit 召回关联记忆
    const promptRes = await app.request('/v1/lifecycle/event', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        event: 'prompt.submit',
        sessionId: 'sess-1',
        prompt: 'pgvector HNSW 索引参数怎么配？',
      }),
    })
    expect(promptRes.status).toBe(200)
    const prompted = LifecycleEventResponse.parse(await promptRes.json())
    expect(prompted.hostOutput.mode).toBe('stdout_text')
    expect(prompted.shortIds).toContain(recallTarget.entry.shortId)
    expect(String(prompted.hostOutput.value)).toContain('<recall session_id="sess-1">')
    expect(String(prompted.hostOutput.value)).toContain('pgvector 索引构建参数')

    // 3. turn.end 启用对话模型后写入缓冲表
    await saveTestModelEndpoint(database.db, masterKey, 'chat_llm', {
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-test',
      enabled: true,
    })
    const turnRes = await app.request('/v1/lifecycle/event', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        event: 'turn.end',
        sessionId: 'sess-1',
        deviceKey: 'dev-mac',
        project: { dirName: '/work/kioku' },
        user: '我们决定了什么？',
        reply: '统一采用扁平记忆结构。',
      }),
    })
    expect(turnRes.status).toBe(200)
    const turned = LifecycleEventResponse.parse(await turnRes.json())
    expect(turned.hostOutput).toEqual({ mode: 'none', value: null })
    expect(await database.db.select().from(turnBuffer)).toHaveLength(1)
  })

  it('session.start 支持自定义 runtime 覆盖、过滤跨项目近期记录并将本项目非常驻词条优先补入相关目录', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    const zcodePinned = await entrySvc.create(
      consoleScope,
      entryInput({
        title: 'ZCode 专属约定',
        content: '仅在 zcode 会话生效。',
        bootMode: 'full',
        runtimes: ['zcode'],
      }),
    )
    const indexManual = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '网络分层参考手册',
        summary: '主路由与分流规则速查。',
        content: '长篇参考内容。',
        bootMode: 'index',
      }),
    )
    const projUnpinned = await entrySvc.create(
      consoleScope,
      entryInput({
        title: '核心模块接口清单',
        summary: '列出本仓库对外接口约定。',
        content: '详细接口说明，正文不重复项目名。',
        projects: ['demo-proj'],
      }),
    )
    await entrySvc.create(
      consoleScope,
      entryInput({
        title: '其他项目排错记录',
        content: '不应泄露到当前项目的近期更新。',
        projects: ['unrelated-proj'],
      }),
    )
    // 正文偶发提及当前项目名，但环境与当前焦点 mac 互斥，不应经关键词兜底串入相关目录
    const conflictingEnvMention = await entrySvc.create(
      consoleScope,
      entryInput({
        title: 'Windows 专属构建说明',
        content: '在 Windows 上编译 demo-proj 时使用专用脚本。',
        envs: ['win'],
      }),
    )

    const key = await issueTestApiKey(database, {
      runtimeFamily: 'generic',
      envs: ['mac'],
      canWrite: true,
    })

    const res = await app.request('/v1/lifecycle/event', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        event: 'session.start',
        sessionId: 'sess-zcode',
        runtime: 'zcode',
        project: { repoName: 'org/demo-proj', dirName: '/work/demo-proj-wt' },
      }),
    })
    expect(res.status).toBe(200)
    const body = LifecycleEventResponse.parse(await res.json())
    const text = String((body.hostOutput.value as { context?: string }).context ?? '')
    expect(body.shortIds).toContain(zcodePinned.entry.shortId)
    expect(body.shortIds).toContain(projUnpinned.entry.shortId)
    expect(text).toContain('ZCode 专属约定')
    expect(text).toContain('网络分层参考手册')
    expect(text).toContain('## 当前项目相关记忆')
    expect(text).toContain('核心模块接口清单')
    expect(text).toContain('列出本仓库对外接口约定。')
    expect(text).not.toContain('其他项目排错记录')
    expect(body.shortIds).not.toContain(conflictingEnvMention.entry.shortId)
    expect(text).not.toContain('Windows 专属构建说明')
    // 目录常驻项与已入选当前项目相关的条目不重复出现在「近期更新的记忆」
    const recentIdx = text.indexOf('## 近期更新的记忆')
    if (recentIdx >= 0) {
      expect(text.slice(recentIdx)).not.toContain(indexManual.entry.shortId)
      expect(text.slice(recentIdx)).not.toContain(projUnpinned.entry.shortId)
    }

    // zcode 密钥走内置运行时焦点与 stdout_json 输出格式
    const zcodeKey = await issueTestApiKey(database, {
      runtimeFamily: 'zcode',
      envs: ['mac'],
      canWrite: true,
    })
    const zcodeStart = await app.request('/v1/lifecycle/event', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${zcodeKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        event: 'session.start',
        sessionId: 'sess-zcode-native',
        project: { repoName: 'org/demo-proj' },
      }),
    })
    expect(zcodeStart.status).toBe(200)
    const zcodeBody = LifecycleEventResponse.parse(await zcodeStart.json())
    expect(zcodeBody.hostOutput.mode).toBe('stdout_json')
    const zcodeHook = (
      zcodeBody.hostOutput.value as {
        hookSpecificOutput?: { hookEventName?: string; additionalContext?: string }
      }
    ).hookSpecificOutput
    expect(zcodeHook?.hookEventName).toBe('SessionStart')
    expect(zcodeHook?.additionalContext).toContain('ZCode 专属约定')

    const zcodePrompt = await app.request('/v1/lifecycle/event', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${zcodeKey.key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        event: 'prompt.submit',
        sessionId: 'sess-zcode-native',
        prompt: 'ZCode 专属约定',
      }),
    })
    expect(zcodePrompt.status).toBe(200)
    const zcodePromptBody = LifecycleEventResponse.parse(await zcodePrompt.json())
    expect(zcodePromptBody.hostOutput.mode).toBe('stdout_json')
    const zcodePromptHook = (
      zcodePromptBody.hostOutput.value as {
        hookSpecificOutput?: { hookEventName?: string; additionalContext?: string }
      }
    ).hookSpecificOutput
    expect(zcodePromptHook?.hookEventName).toBe('UserPromptSubmit')
    expect(zcodePromptHook?.additionalContext).toContain('ZCode 专属约定')
  })

  it('prompt.submit 跳过极短纯确认句免调嵌入，session.start 在项目相关满 5 条时收缩近期列表并截断长会话摘要', async () => {
    const masterKey = testMasterKey()
    const app = createTestApp(database, { masterKey })
    const entrySvc = new EntryService(
      database.db,
      masterKey,
      new CredentialService(database.db, masterKey),
      null,
    )
    const consoleScope = { kind: 'console' as const, accountId: 'acc', sessionId: 'sess' }

    // 启动本地计数桩服务：若 prompt.submit 对纯确认句仍触发嵌入请求，将立刻命中计数并暴露问题
    let embedHits = 0
    const fakeServer = await import('node:http').then(
      ({ createServer }) =>
        new Promise<{ baseUrl: string; close: () => Promise<void> }>((resolve) => {
          const srv = createServer((_req, res) => {
            embedHits++
            res.writeHead(500)
            res.end('should not be called')
          })
          srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address()
            const port = typeof addr === 'object' && addr ? addr.port : 0
            resolve({
              baseUrl: `http://127.0.0.1:${port}/v1`,
              close: () => new Promise<void>((done) => srv.close(() => done())),
            })
          })
        }),
    )

    try {
      await saveTestModelEndpoint(database.db, masterKey, 'embedding', {
        baseUrl: fakeServer.baseUrl,
        model: 'embed-test',
        apiKey: null,
        enabled: true,
      })

      // 建立 5 条当前项目专属记忆（其中第 1 条为超 2,000 字长手册）+ 5 条通用近期记忆 + 1 条超长会话摘要
      for (let i = 1; i <= 5; i++) {
        await entrySvc.create(
          consoleScope,
          entryInput({
            title: `本项目规范 ${i}`,
            summary: `本项目规范摘要 ${i}`,
            content:
              i === 1
                ? '本项目 alpha-proj 长篇架构规范与接口明细。'.repeat(120)
                : `本项目 alpha-proj 的第 ${i} 条规范。`,
            projects: ['alpha-proj'],
          }),
        )
      }
      for (let i = 1; i <= 5; i++) {
        await entrySvc.create(
          consoleScope,
          entryInput({
            title: `通用近期记录 ${i}`,
            summary: `通用近期摘要 ${i}`,
            content: `跨项目通用近期记录正文 ${i}。`,
          }),
        )
      }
      await entrySvc.writeEpisode({
        title: '长篇排查会话',
        content: '排查数据库慢查询并调整索引配置与连接池参数。'.repeat(20),
        deviceKey: 'dev-mac',
        projectSlug: 'alpha-proj',
        envs: ['mac'],
        realms: [],
        projects: ['alpha-proj'],
      })

      const key = await issueTestApiKey(database, {
        runtimeFamily: 'generic',
        envs: ['mac'],
        canWrite: true,
      })

      // 1. 纯确认句 prompt.submit 直接短路，零嵌入请求、零召回注入
      for (const prompt of ['继续', '好的，谢谢！', '   ']) {
        const res = await app.request('/v1/lifecycle/event', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${key.key}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            event: 'prompt.submit',
            sessionId: 'sess-skip',
            prompt,
          }),
        })
        expect(res.status).toBe(200)
        const parsed = LifecycleEventResponse.parse(await res.json())
        expect(parsed).toEqual({
          hostOutput: { mode: 'none', value: null },
          shortIds: [],
        })
      }
      expect(embedHits).toBe(0)

      // 2. 项目相关已满 5 条时，近期更新的记忆收缩为 3 条，且长会话摘要被单行截断
      const fullProjRes = await app.request('/v1/lifecycle/event', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key.key}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          event: 'session.start',
          sessionId: 'sess-full-proj',
          deviceKey: 'dev-mac',
          project: { repoName: 'org/alpha-proj' },
        }),
      })
      expect(fullProjRes.status).toBe(200)
      const fullProjBody = LifecycleEventResponse.parse(await fullProjRes.json())
      const fullText = String((fullProjBody.hostOutput.value as { context?: string }).context ?? '')
      const summaryLine = fullText.split('\n').find((line) => line.includes('长篇排查会话：')) ?? ''
      expect(summaryLine.endsWith('…')).toBe(true)
      const longRelatedLine =
        fullText.split('\n').find((line) => line.includes('本项目规范 1')) ?? ''
      expect(longRelatedLine).toContain('view="outline"')
      const recentSection = fullText.split('## 近期更新的记忆')[1] ?? ''
      const recentBullets = recentSection.split('\n').filter((line) => line.trim().startsWith('- '))
      expect(recentBullets).toHaveLength(3)

      // 3. 无项目相关命中时，近期更新的记忆保持最多 5 条
      const emptyProjRes = await app.request('/v1/lifecycle/event', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key.key}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          event: 'session.start',
          sessionId: 'sess-empty-proj',
          deviceKey: 'dev-mac',
          project: { repoName: 'org/other-proj' },
        }),
      })
      expect(emptyProjRes.status).toBe(200)
      const emptyProjBody = LifecycleEventResponse.parse(await emptyProjRes.json())
      const emptyText = String(
        (emptyProjBody.hostOutput.value as { context?: string }).context ?? '',
      )
      const emptyRecentSection = emptyText.split('## 近期更新的记忆')[1] ?? ''
      const emptyRecentBullets = emptyRecentSection
        .split('\n')
        .filter((line) => line.trim().startsWith('- '))
      expect(emptyRecentBullets).toHaveLength(5)
    } finally {
      await fakeServer.close()
    }
  })
})
