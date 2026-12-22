import { beforeEach, describe, expect, it, vi } from 'vitest'

import { resolveAllowedRealmsWithFocus } from '../../access/scope'
import {
  recordScrubSecrets,
  resetSecretScrubberForTest,
  SCRUB_REPLACEMENT,
  SECRET_PATTERN_REPLACEMENT,
} from '../../credential/secretScrubber'
import type { Db } from '../../db/client'
import { apiKeys, entries, settings, turnBuffer } from '../../db/schema'
import type { EntryService } from '../../memory/service'
import type { ChatMessage } from '../../models/client'

const capturedMessages: ChatMessage[][] = []
const capturedOptions: Record<string, unknown>[] = []
let nextChatPayload: unknown = {
  title: 'home-24 本机代理端口',
  summary: '仅适用于 home-24 机器，本地代理端口调整为 7890。',
}

vi.mock('../../models/store', () => {
  const mockResolvedChat = vi.fn(async (_db: unknown, _mk: unknown, slot: string) =>
    slot === 'embedding'
      ? null
      : {
          baseUrl: 'https://api.example.com/v1',
          model: 'test-model',
          apiKey: 'test-key',
        },
  )
  return {
    loadResolvedModelForSlot: mockResolvedChat,
  }
})

vi.mock('../../models/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../models/client')>()
  return {
    ...actual,
    chatComplete: vi.fn(
      async (_conn: unknown, messages: ChatMessage[], options?: Record<string, unknown>) => {
        capturedMessages.push(messages)
        capturedOptions.push(options ?? {})
        return {
          content: JSON.stringify(nextChatPayload),
        }
      },
    ),
  }
})

import { extractEpisodeBatch, isTrivialSingleTurnBucket } from '../extract'
import {
  allocateAdaptiveSlotExtras,
  buildEpisodeMessages,
  buildRollingEpisodeMessages,
  evaluateEpisodeResponse,
  MAX_REPLY_CHARS,
  MAX_SUMMARY_CHARS,
  MAX_TRANSCRIPT_CHARS,
  MAX_USER_CHARS,
  MIN_USER_CHARS,
} from '../prompt'
import { computeTurnHash, resetRecentTurnHashCacheForTest } from '../rollingEpisode'

interface FakeKeyRow {
  id: string
  name?: string | null
  envs: string[]
  allowedRealms: string[] | null
  focusRealms?: string[] | null
}

interface FakeTurnRow {
  id: number
  keyId: string
  deviceKey: string
  projectSlug: string
  sessionId: string
  turnHash?: string | null
  userText: string
  replyText: string
  createdAt: Date
}

function makeFakeExtractDb(options: {
  turns: FakeTurnRow[]
  keys: FakeKeyRow[]
  consumedHashes?: string[]
  onDelete?: () => void
}): Db {
  const deleteWhere = vi.fn(async () => {
    options.onDelete?.()
  })
  const dbObj = {
    select: vi.fn(() => ({
      from: (table: unknown) => ({
        where: () => {
          if (table === turnBuffer) {
            return {
              orderBy: async () => options.turns.map((row) => ({ turnHash: null, ...row })),
            }
          }
          if (table === apiKeys) {
            return Promise.resolve(
              options.keys.map((k) => ({
                id: k.id,
                name: k.name ?? null,
                envs: k.envs,
                allowedRealms: k.allowedRealms,
                focusRealms: k.focusRealms ?? null,
              })),
            )
          }
          if (table === settings) {
            return { limit: async () => [] }
          }
          if (table === entries) {
            const consumedRows = options.consumedHashes?.length
              ? [{ hashes: options.consumedHashes }]
              : []
            return Object.assign(Promise.resolve(consumedRows), {
              orderBy: () => ({ limit: async () => [] }),
            })
          }
          return Promise.resolve([])
        },
      }),
    })),
    delete: vi.fn(() => ({ where: deleteWhere })),
    execute: vi.fn(async () => [
      { micros: String(BigInt(Date.parse('2026-10-01T00:00:00.000Z')) * 1000n) },
    ]),
    transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(dbObj),
  }
  return dbObj as unknown as Db
}

describe('extractEpisodeBatch 透传设备标识、场域安全拆组与去重跳过', () => {
  beforeEach(() => {
    capturedMessages.length = 0
    capturedOptions.length = 0
    resetRecentTurnHashCacheForTest()
  })

  it('查询 api_keys.name 与 bucket.deviceKey 并写入会话摘要提示词头部', async () => {
    const turn = {
      id: 11,
      keyId: '00000000-0000-4000-8000-000000000011',
      deviceKey: 'home-24',
      projectSlug: 'kioku',
      sessionId: 'sess-home',
      userText: '家里 .24 这台 macOS 本地代理端口改为 7890',
      replyText: '已确认仅在 home-24 本机使用 7890 端口。',
      createdAt: new Date('2026-10-01T00:00:00Z'),
    }
    const fakeDb = makeFakeExtractDb({
      turns: [turn],
      keys: [
        {
          id: turn.keyId,
          name: 'Claude Code（home-24）',
          envs: ['mac', 'home-24'],
          allowedRealms: ['work'],
        },
      ],
    })

    const writeEpisode = vi.fn(async () => ({ shortId: 'm-234abc' }))
    const fakeEntryService = { writeEpisode } as unknown as EntryService

    const outcome = await extractEpisodeBatch(fakeDb, null, fakeEntryService, {
      deviceKey: 'home-24',
      projectSlug: 'kioku',
    })

    expect(outcome).toEqual({ turns: 1, createdShortId: 'm-234abc' })
    expect(capturedMessages).toHaveLength(1)
    const [systemMsg, userMsg] = capturedMessages[0]!
    expect(systemMsg?.content).toContain('单机配置')
    expect(systemMsg?.content).toContain('不得泛化为通用系统或全局配置')
    expect(userMsg?.content).toContain('项目：kioku · 设备：home-24（Claude Code（home-24））')
    expect(writeEpisode).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'home-24 本机代理端口',
        content: '仅适用于 home-24 机器，本地代理端口调整为 7890。',
        deviceKey: 'home-24',
        projectSlug: 'kioku',
        sessionId: 'sess-home',
        episodeTurnHashes: [computeTurnHash(turn.userText, turn.replyText)],
        envs: ['mac', 'home-24'],
        realms: ['work'],
        projects: ['kioku'],
        autoCheckedWhenNoSignals: true,
        consumeTurnBufferIds: [11],
      }),
    )
  })

  it('api_keys 行缺少 name 字段时安全降级且不抛异常', async () => {
    const fakeDb = makeFakeExtractDb({
      turns: [
        {
          id: 12,
          keyId: '00000000-0000-4000-8000-000000000012',
          deviceKey: 'home-24',
          projectSlug: 'kioku',
          sessionId: 'sess-fallback',
          userText: '单机端口配置',
          replyText: '已记录。',
          createdAt: new Date('2026-10-01T00:00:00Z'),
        },
      ],
      keys: [
        {
          id: '00000000-0000-4000-8000-000000000012',
          envs: ['mac'],
          allowedRealms: null,
        },
      ],
    })

    const writeEpisode = vi.fn(async () => ({ shortId: 'm-345bcd' }))
    const fakeEntryService = { writeEpisode } as unknown as EntryService

    const outcome = await extractEpisodeBatch(fakeDb, null, fakeEntryService, {
      deviceKey: 'home-24',
      projectSlug: 'kioku',
    })

    expect(outcome).toEqual({ turns: 1, createdShortId: 'm-345bcd' })
    expect(capturedMessages[0]?.[1]?.content).toMatch(/^项目：kioku · 设备：home-24\n\n/)
  })

  it('严格按 (sessionId, realms) 安全拆组，不跨会话或跨场域混入同一次提示词，并按 focusRealms ∩ allowedRealms 归因', async () => {
    nextChatPayload = {
      title: '拆 PR 规范与测试库端口',
      summary: '确认按职责拆分 PR 提交，并记录测试库端口 55432。',
      facts: ['本地测试 PostgreSQL 映射端口为 55432'],
      directives: ['按职责拆分 PR 提交', 'PR 合并后清理工作区与本地分支'],
    }
    try {
      const workKeyId = '00000000-0000-4000-8000-000000000021'
      const personalKeyId = '00000000-0000-4000-8000-000000000022'
      const fakeDb = makeFakeExtractDb({
        turns: [
          {
            id: 21,
            keyId: workKeyId,
            deviceKey: 'mac-work',
            projectSlug: 'kioku',
            sessionId: 'sess-alpha',
            userText: '以后修改记得按职责拆分 PR',
            replyText: '好的，会拆分 PR 并清理工作区。',
            createdAt: new Date('2026-10-01T00:00:00Z'),
          },
          {
            id: 22,
            keyId: personalKeyId,
            deviceKey: 'mac-work',
            projectSlug: 'kioku',
            sessionId: 'sess-alpha',
            userText: '个人备忘：周末换路由器固件',
            replyText: '已记录个人安排。',
            createdAt: new Date('2026-10-01T00:05:00Z'),
          },
          {
            id: 23,
            keyId: workKeyId,
            deviceKey: 'mac-work',
            projectSlug: 'kioku',
            sessionId: 'sess-beta',
            userText: '测试库端口改成 55432 了',
            replyText: '已记录。',
            createdAt: new Date('2026-10-01T01:00:00Z'),
          },
        ],
        keys: [
          {
            id: workKeyId,
            name: 'Work Mac',
            envs: ['mac'],
            allowedRealms: ['work', 'personal'],
            focusRealms: ['work'],
          },
          {
            id: personalKeyId,
            name: 'Personal Key',
            envs: ['mac'],
            allowedRealms: ['personal'],
          },
        ],
      })

      let seq = 0
      const shortIds = ['m-456cd1', 'm-456cd2', 'm-456cd3']
      const writeEpisode = vi.fn(async () => ({ shortId: shortIds[seq++]! }))
      const fakeEntryService = { writeEpisode } as unknown as EntryService

      const outcome = await extractEpisodeBatch(fakeDb, null, fakeEntryService, {
        deviceKey: 'mac-work',
        projectSlug: 'kioku',
      })

      expect(outcome).toEqual({
        turns: 3,
        createdShortId: 'm-456cd3',
        createdShortIds: ['m-456cd1', 'm-456cd2', 'm-456cd3'],
      })
      // 必须严格拆成 3 次独立模型调用，绝不把 personal 轮次或另一 session 混入 work 提示词
      expect(capturedMessages).toHaveLength(3)
      expect(capturedMessages[0]?.[1]?.content).toContain('拆分 PR')
      expect(capturedMessages[0]?.[1]?.content).not.toContain('路由器固件')
      expect(capturedMessages[0]?.[1]?.content).not.toContain('55432')
      expect(capturedMessages[1]?.[1]?.content).toContain('路由器固件')
      expect(capturedMessages[1]?.[1]?.content).not.toContain('拆分 PR')
      expect(capturedMessages[2]?.[1]?.content).toContain('55432')

      expect(writeEpisode).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          sessionId: 'sess-alpha',
          realms: ['work'],
          consumeTurnBufferIds: [21],
          facts: ['本地测试 PostgreSQL 映射端口为 55432'],
          directives: ['按职责拆分 PR 提交', 'PR 合并后清理工作区与本地分支'],
          autoCheckedWhenNoSignals: true,
        }),
      )
      expect(writeEpisode).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          sessionId: 'sess-alpha',
          realms: ['personal'],
          consumeTurnBufferIds: [22],
        }),
      )
      expect(writeEpisode).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({
          sessionId: 'sess-beta',
          realms: ['work'],
          consumeTurnBufferIds: [23],
        }),
      )
    } finally {
      nextChatPayload = {
        title: 'home-24 本机代理端口',
        summary: '仅适用于 home-24 机器，本地代理端口调整为 7890。',
      }
    }
  })

  it('严守仅通用密钥 allowedRealms=[] 边界，不被 focusRealms 绕过写入受限场域', async () => {
    expect(resolveAllowedRealmsWithFocus([], ['work'])).toEqual([])
    expect(resolveAllowedRealmsWithFocus(['work'], ['personal'])).toEqual(['work'])
    expect(resolveAllowedRealmsWithFocus(['work', 'personal'], ['work'])).toEqual(['work'])
    expect(resolveAllowedRealmsWithFocus(null, ['work'])).toEqual(['work'])

    const fakeDb = makeFakeExtractDb({
      turns: [
        {
          id: 31,
          keyId: '00000000-0000-4000-8000-000000000031',
          deviceKey: 'mac-universal',
          projectSlug: 'kioku',
          sessionId: 'sess-univ',
          userText: '通用脚本说明',
          replyText: '已记录。',
          createdAt: new Date('2026-10-01T00:00:00Z'),
        },
      ],
      keys: [
        {
          id: '00000000-0000-4000-8000-000000000031',
          name: 'Universal Only Key',
          envs: ['mac'],
          allowedRealms: [],
          focusRealms: ['work'],
        },
      ],
    })

    const writeEpisode = vi.fn(async () => ({ shortId: 'm-567def' }))
    const fakeEntryService = { writeEpisode } as unknown as EntryService

    const outcome = await extractEpisodeBatch(fakeDb, null, fakeEntryService, {
      deviceKey: 'mac-universal',
      projectSlug: 'kioku',
    })
    expect(outcome.createdShortId).toBe('m-567def')
    expect(writeEpisode).toHaveBeenCalledWith(
      expect.objectContaining({
        realms: [],
      }),
    )
  })

  it('HTTP 层启用 1 次退避重试，跳过极短纯确认单轮桶与已消费重复轮次且清空对应 turn_buffer', async () => {
    expect(isTrivialSingleTurnBucket([{ userText: '好的', replyText: '收到，随时告诉我。' }])).toBe(
      true,
    )
    expect(
      isTrivialSingleTurnBucket([{ userText: 'ok, thank you!', replyText: 'You are welcome!' }]),
    ).toBe(true)
    expect(isTrivialSingleTurnBucket([{ userText: '继续', replyText: '行' }])).toBe(true)
    expect(isTrivialSingleTurnBucket([{ userText: '看下', replyText: '好的' }])).toBe(true)
    expect(isTrivialSingleTurnBucket([{ userText: '   ', replyText: '有什么可以帮您？' }])).toBe(
      true,
    )
    // 简短中文偏好与指令不可误杀
    expect(isTrivialSingleTurnBucket([{ userText: '别用分号', replyText: '好的。' }])).toBe(false)
    expect(isTrivialSingleTurnBucket([{ userText: '用 pnpm', replyText: '收到' }])).toBe(false)
    expect(isTrivialSingleTurnBucket([{ userText: '用中文', replyText: '好的' }])).toBe(false)
    // 行动/测试类短消息配较长诊断回复不可误杀
    expect(
      isTrivialSingleTurnBucket([
        { userText: '测试', replyText: '测试失败：向量扩展版本不匹配，请升级至目标版本。' },
      ]),
    ).toBe(false)
    expect(
      isTrivialSingleTurnBucket([
        {
          userText: '好的',
          replyText: '已完成全部迁移脚本校验，并同步更新了三份配置清单与监控阈值。',
        },
      ]),
    ).toBe(false)
    expect(
      isTrivialSingleTurnBucket([
        { userText: '继续', replyText: '已完成迁移：\n```sql\nselect 1;\n```' },
      ]),
    ).toBe(false)
    expect(
      isTrivialSingleTurnBucket([
        { userText: '集群证书为什么告警？', replyText: '内部 CA 证书昨天到期。' },
      ]),
    ).toBe(false)
    expect(
      isTrivialSingleTurnBucket([
        { userText: '好的', replyText: '收到' },
        { userText: '继续', replyText: '行' },
      ]),
    ).toBe(false)

    let deletedCount = 0
    const trivialDb = makeFakeExtractDb({
      turns: [
        {
          id: 99,
          keyId: '00000000-0000-4000-8000-000000000099',
          deviceKey: 'home-24',
          projectSlug: 'kioku',
          sessionId: 'sess-ack',
          userText: '好的，谢谢！',
          replyText: '不客气，有问题随时找我。',
          createdAt: new Date('2026-10-01T00:00:00Z'),
        },
      ],
      keys: [
        {
          id: '00000000-0000-4000-8000-000000000099',
          name: 'Home Mac',
          envs: ['mac'],
          allowedRealms: ['work'],
        },
      ],
      onDelete: () => {
        deletedCount++
      },
    })
    const writeEpisode = vi.fn(async () => ({ shortId: 'm-unused' }))
    const fakeEntryService = { writeEpisode } as unknown as EntryService

    const skippedOutcome = await extractEpisodeBatch(trivialDb, null, fakeEntryService, {
      deviceKey: 'home-24',
      projectSlug: 'kioku',
    })
    expect(skippedOutcome).toEqual({
      turns: 1,
      createdShortId: null,
      skippedReason: 'trivial_turn',
    })
    expect(deletedCount).toBe(1)
    expect(capturedMessages).toHaveLength(0)
    expect(writeEpisode).not.toHaveBeenCalled()

    // 已在近 24h episode_turn_hashes 中消费过的轮次，直接跳过 LLM 并清理 turn_buffer
    const dupUser = '已经消费过的长排查对话内容'
    const dupReply = '已经记录的排查结果。'
    const dupHash = computeTurnHash(dupUser, dupReply)
    let dupDeletedCount = 0
    const dupDb = makeFakeExtractDb({
      turns: [
        {
          id: 101,
          keyId: '00000000-0000-4000-8000-000000000100',
          deviceKey: 'home-24',
          projectSlug: 'kioku',
          sessionId: 'sess-dup',
          turnHash: dupHash,
          userText: dupUser,
          replyText: dupReply,
          createdAt: new Date('2026-10-01T00:00:00Z'),
        },
      ],
      keys: [
        {
          id: '00000000-0000-4000-8000-000000000100',
          name: 'Home Mac',
          envs: ['mac'],
          allowedRealms: ['work'],
        },
      ],
      consumedHashes: [dupHash],
      onDelete: () => {
        dupDeletedCount++
      },
    })
    const dupOutcome = await extractEpisodeBatch(dupDb, null, fakeEntryService, {
      deviceKey: 'home-24',
      projectSlug: 'kioku',
    })
    expect(dupOutcome).toEqual({
      turns: 1,
      createdShortId: null,
      skippedReason: 'duplicate_turn',
    })
    expect(dupDeletedCount).toBe(1)
    expect(capturedMessages).toHaveLength(0)

    // 正常单轮桶调用 chatComplete 时启用 1 次内置退避重试且 taskKind 为 fast
    const normalDb = makeFakeExtractDb({
      turns: [
        {
          id: 100,
          keyId: '00000000-0000-4000-8000-000000000100',
          deviceKey: 'home-24',
          projectSlug: 'kioku',
          sessionId: 'sess-real',
          userText: '把本地代理端口从 7890 改成 7897 了',
          replyText: '已确认当前机器代理端口更新为 7897。',
          createdAt: new Date('2026-10-01T00:00:00Z'),
        },
      ],
      keys: [
        {
          id: '00000000-0000-4000-8000-000000000100',
          name: 'Home Mac',
          envs: ['mac'],
          allowedRealms: ['work'],
        },
      ],
    })

    await extractEpisodeBatch(normalDb, null, fakeEntryService, {
      deviceKey: 'home-24',
      projectSlug: 'kioku',
    })
    expect(capturedOptions).toHaveLength(1)
    expect(capturedOptions[0]).toMatchObject({
      maxRetries: 1,
      retryBaseMs: 2_000,
      taskKind: 'fast',
    })
  })
})

describe('buildEpisodeMessages 与 evaluateEpisodeResponse 细节边界', () => {
  it('交替 sessionId 复用原会话编号，混合空 sessionId 单独标注，并按上限保留最新轮次', () => {
    const msgs = buildEpisodeMessages(
      [
        { sessionId: 'sess-a', userText: '甲首轮', replyText: '答甲首轮' },
        { sessionId: 'sess-b', userText: '乙首轮', replyText: '答乙首轮' },
        { sessionId: '', userText: '未标识轮', replyText: '答未标识轮' },
        { sessionId: 'sess-a', userText: '甲次轮', replyText: '答甲次轮' },
      ],
      { projectSlug: 'kioku' },
    )
    const userContent = msgs[1]!.content
    const markers = userContent.match(/--- .* ---/g)
    expect(markers).toEqual([
      '--- 会话 1 ---',
      '--- 会话 2 ---',
      '--- 未标识会话 ---',
      '--- 会话 1 ---',
    ])

    // 超出 12,000 字符时保留最新轮次、裁掉较早轮次
    const longTurns = Array.from({ length: 20 }, (_, i) => ({
      sessionId: 'sess-long',
      userText: `第${i + 1}轮：${'甲'.repeat(800)}`,
      replyText: `答${i + 1}：${'乙'.repeat(200)}`,
    }))
    const clipped = buildEpisodeMessages(longTurns, {})[1]!.content
    expect(clipped).toContain('第20轮：')
    expect(clipped).not.toContain('第1轮：')
    expect(clipped.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)
  })

  it('摘要回复按批次自适应头尾截断：常规轮次放宽至 600 字，10 轮满千字输入至少保留 9 轮且不超预算', () => {
    const replyHead = '好的，我先排查连接池与查询计划。'
    const replyMiddle = '中间诊断输出：'.repeat(200)
    const replyTail = '根因确认：迁移缺局部索引；修复命令 pnpm test 已全绿。'
    const longReply = `${replyHead}${replyMiddle}${replyTail}`

    const singleContent = buildEpisodeMessages(
      [{ sessionId: 'sess-tail', userText: '查下慢查询原因', replyText: longReply }],
      {},
      'zh-CN',
    )[1]!.content
    expect(singleContent).toContain(replyHead)
    expect(singleContent).toContain(replyTail)
    expect(singleContent).toContain('…')
    const singleReplyLine =
      singleContent.split('\n').find((line) => line.startsWith('助手：')) ?? ''
    expect([...singleReplyLine.slice('助手：'.length)]).toHaveLength(600)

    // 滚动重写提示词同样对回复应用头尾截断，且在 10 轮满千字输入下不因放宽上限而多挤掉轮次
    const rollingAnchor = {
      title: '慢查询排查与索引定位',
      summary: '已确认部分接口存在慢查询，正在逐项排查连接池与迁移索引。'.repeat(15),
      facts: ['数据库端口 55432', '生产环境禁用全表扫描'],
      directives: ['修复后执行全量测试'],
    }
    const rollingSingle = buildRollingEpisodeMessages(
      rollingAnchor,
      [{ sessionId: 'sess-tail', userText: '最新排查结论？', replyText: longReply }],
      {},
      'zh-CN',
    )[1]!.content
    expect(rollingSingle).toContain(replyHead)
    expect(rollingSingle).toContain(replyTail)
    expect(rollingSingle.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)

    // 常规 10 轮长回复对话全部装入 12,000 预算，且每轮回复完整展开至 600 字头尾
    const regularTenTurns = Array.from({ length: 10 }, (_, i) => ({
      sessionId: 'sess-ten',
      userText: `常规第${i + 1}轮问题：${'问'.repeat(300)}`,
      replyText: `开头${i + 1}：${'详'.repeat(1_200)}结论${i + 1}`,
    }))
    const regularPacked = buildEpisodeMessages(regularTenTurns, {}, 'zh-CN')[1]!.content
    expect(regularPacked.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)
    const regularReplyLines = regularPacked.split('\n').filter((line) => line.startsWith('助手：'))
    expect(regularReplyLines).toHaveLength(10)
    for (let i = 1; i <= 10; i++) {
      expect(regularPacked).toContain(`常规第${i}轮问题：`)
      expect(regularPacked).toContain(`开头${i}：`)
      expect(regularPacked).toContain(`结论${i}`)
      expect([...regularReplyLines[i - 1]!.slice('助手：'.length)]).toHaveLength(600)
    }

    // 高密度 10 轮（每轮 1,000 字用户输入 + 2,000 字长回复）：自适应收缩回复预算，至少保留 9 轮且保住头尾
    const heavyTenTurns = Array.from({ length: 10 }, (_, i) => ({
      sessionId: 'sess-heavy',
      userText: `重输入第${i + 1}轮：${'贴'.repeat(1_000)}`,
      replyText: `重回复头${i + 1}：${'赘'.repeat(2_000)}重回复尾结论${i + 1}`,
    }))
    for (const locale of ['zh-CN', 'en'] as const) {
      const heavyPacked = buildEpisodeMessages(heavyTenTurns, {}, locale)[1]!.content
      expect(heavyPacked.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)
      const retainedIndices = Array.from({ length: 10 }, (_, idx) => idx + 1).filter((idx) =>
        heavyPacked.includes(`重输入第${idx}轮：`),
      )
      expect(retainedIndices.length).toBeGreaterThanOrEqual(9)
      for (const idx of retainedIndices) {
        expect(heavyPacked).toContain(`重回复头${idx}：`)
        expect(heavyPacked).toContain(`重回复尾结论${idx}`)
      }
    }

    // 滚动重写路径在高密度 10 轮千字输入下同样收缩回复预算，至少保留 8 轮且不超预算
    const rollingHeavy = buildRollingEpisodeMessages(rollingAnchor, heavyTenTurns, {}, 'zh-CN')[1]!
      .content
    expect(rollingHeavy.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)
    const rollingRetained = Array.from({ length: 10 }, (_, idx) => idx + 1).filter((idx) =>
      rollingHeavy.includes(`重输入第${idx}轮：`),
    )
    expect(rollingRetained.length).toBeGreaterThanOrEqual(8)
    for (const idx of rollingRetained) {
      expect(rollingHeavy).toContain(`重回复头${idx}：`)
      expect(rollingHeavy).toContain(`重回复尾结论${idx}`)
    }

    // 非 BMP 表情长回复触发 UTF-16 长度安全回退时，仍严格不超总预算且保留全部已定轮次
    const emojiHeavyTurns = Array.from({ length: 10 }, (_, i) => ({
      sessionId: 'sess-emoji',
      userText: `表情第${i + 1}轮：${'问'.repeat(450)}`,
      replyText: `首${i + 1}：${'🚀'.repeat(700)}尾${i + 1}`,
    }))
    const emojiPacked = buildEpisodeMessages(emojiHeavyTurns, {}, 'zh-CN')[1]!.content
    expect(emojiPacked.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)
    const emojiRetained = Array.from({ length: 10 }, (_, idx) => idx + 1).filter((idx) =>
      emojiPacked.includes(`表情第${idx}轮：`),
    )
    expect(emojiRetained).toHaveLength(10)
    expect(emojiPacked).toContain('首10：')
    expect(emojiPacked).toContain('尾10')
  })

  it('两阶段保底自适应输入预算：长用户输入放宽至 2,400 且保留 65% 头部，高密度长输入零额外丢轮', () => {
    // 1. 水位均衡分配纯逻辑验证
    expect(allocateAdaptiveSlotExtras([], 1_000)).toEqual([])
    expect(allocateAdaptiveSlotExtras([100, 200], 0)).toEqual([0, 0])
    expect(allocateAdaptiveSlotExtras([1_400, 300, 1_400, 300], 4_000)).toEqual([
      1_400, 300, 1_400, 300,
    ])
    // 剩余预算紧张时先满足短需求槽位（回复 +300），再将余量均分给长用户输入槽位
    expect(allocateAdaptiveSlotExtras([1_400, 300, 1_400, 300], 1_600)).toEqual([
      500, 300, 500, 300,
    ])
    // 整数余量按较新槽位稳定补齐，不浪费可用预算
    expect(allocateAdaptiveSlotExtras([100, 100], 1)).toEqual([0, 1])
    expect(allocateAdaptiveSlotExtras([1, 100, 100], 4)).toEqual([1, 1, 2])

    // 2. 单轮超长用户输入 + 长回复：用户放宽至 2,400（65% 头部约 1,559 字保护开头约束）且回复放宽至 600
    const userHead = '开头约束：每周五前先发摘要结论。'
    const userMidHeadMarker = '【头部65%内关键约束】'
    const userDroppedMid = '中段填充：'.repeat(350)
    const userTail = '结尾补充：输出用精简表格呈现。'
    // 将关键约束放在约第 1,100 字符处：默认 20% 头部（480 字）会砍掉，65% 头部（1,559 字）必然保留
    const longUser = `${userHead}${'背'.repeat(1_050)}${userMidHeadMarker}${userDroppedMid}${userTail}`
    const longReply = `回复头：${'详'.repeat(1_000)}回复尾结论。`

    const singleMsgs = buildEpisodeMessages(
      [{ sessionId: 'sess-adapt', userText: longUser, replyText: longReply }],
      { projectSlug: 'kioku', deviceKey: 'mac-mini' },
      'zh-CN',
    )
    const singleBody = singleMsgs[1]!.content
    expect(singleBody.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)
    const singleUserLine = singleBody.split('\n').find((line) => line.startsWith('用户：')) ?? ''
    const singleReplyLine = singleBody.split('\n').find((line) => line.startsWith('助手：')) ?? ''
    expect([...singleUserLine.slice('用户：'.length)]).toHaveLength(MAX_USER_CHARS)
    expect([...singleReplyLine.slice('助手：'.length)]).toHaveLength(MAX_REPLY_CHARS)
    expect(singleUserLine).toContain(userHead)
    expect(singleUserLine).toContain(userMidHeadMarker)
    expect(singleUserLine).toContain(userTail)
    expect(singleUserLine).toContain('…')

    // 滚动重写路径同样自适应放宽长用户输入并保留 65% 头部与尾部
    const rollingAnchor = {
      title: '双场景协作记录',
      summary: '已确认周报输出规范与日常工具栈。',
      facts: ['主力设备为 Mac mini'],
      directives: ['周报先列结论'],
    }
    const rollingSingle = buildRollingEpisodeMessages(
      rollingAnchor,
      [{ sessionId: 'sess-adapt', userText: longUser, replyText: longReply }],
      { projectSlug: 'kioku' },
      'zh-CN',
    )[1]!.content
    expect(rollingSingle.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)
    expect(rollingSingle).toContain(userMidHeadMarker)
    expect(rollingSingle).toContain(userTail)

    // 3. 中密度 5 轮长输入 + 长回复：全部 5 轮装入且用户与回复均自适应展开超出保底
    const fiveLongTurns = Array.from({ length: 5 }, (_, i) => ({
      sessionId: 'sess-five',
      userText: `第${i + 1}轮头：${'甲'.repeat(2_500)}第${i + 1}轮尾`,
      replyText: `答头${i + 1}：${'乙'.repeat(1_200)}答尾${i + 1}`,
    }))
    const fivePacked = buildEpisodeMessages(fiveLongTurns, {}, 'zh-CN')[1]!.content
    expect(fivePacked.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)
    const fiveUserLines = fivePacked.split('\n').filter((line) => line.startsWith('用户：'))
    const fiveReplyLines = fivePacked.split('\n').filter((line) => line.startsWith('助手：'))
    expect(fiveUserLines).toHaveLength(5)
    expect(fiveReplyLines).toHaveLength(5)
    for (const line of fiveUserLines) {
      const len = [...line.slice('用户：'.length)].length
      expect(len).toBeGreaterThan(MIN_USER_CHARS)
      expect(len).toBeLessThanOrEqual(MAX_USER_CHARS)
    }
    for (const line of fiveReplyLines) {
      expect([...line.slice('助手：'.length)]).toHaveLength(MAX_REPLY_CHARS)
    }

    // 4. 高密度 10 轮超长用户（每轮 2,600 字）+ 超长回复（每轮 2,000 字）：
    //    第一阶段严格按 1,000 / 300 保底锁窗，零额外丢轮（至少保留 9 轮），且每轮保留开头需求与结尾诉求
    const superHeavyTurns = Array.from({ length: 10 }, (_, i) => ({
      sessionId: 'sess-super',
      userText: `超重需求头${i + 1}：${'述'.repeat(550)}【前65%要点${i + 1}】${'冗'.repeat(2_000)}超重结尾${i + 1}`,
      replyText: `超重答头${i + 1}：${'详'.repeat(2_000)}超重答尾${i + 1}`,
    }))
    const superHeavyPacked = buildEpisodeMessages(superHeavyTurns, {}, 'zh-CN')[1]!.content
    expect(superHeavyPacked.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)
    const superRetained = Array.from({ length: 10 }, (_, idx) => idx + 1).filter((idx) =>
      superHeavyPacked.includes(`超重需求头${idx}：`),
    )
    expect(superRetained.length).toBeGreaterThanOrEqual(9)
    for (const idx of superRetained) {
      expect(superHeavyPacked).toContain(`【前65%要点${idx}】`)
      expect(superHeavyPacked).toContain(`超重结尾${idx}`)
      expect(superHeavyPacked).toContain(`超重答头${idx}：`)
      expect(superHeavyPacked).toContain(`超重答尾${idx}`)
    }

    // 5. 多会话混合 + 上下文头部 + 召回块在第二阶段自适应扩展后仍严格不超 MAX_TRANSCRIPT_CHARS
    const multiSessionLongTurns = Array.from({ length: 6 }, (_, i) => ({
      sessionId: i % 2 === 0 ? 'sess-alpha' : 'sess-beta',
      userText: `多会话${i + 1}：${'文'.repeat(2_500)}末${i + 1}`,
      replyText: `回${i + 1}：${'答'.repeat(1_000)}终${i + 1}`,
    }))
    const multiSessionPacked = buildEpisodeMessages(
      multiSessionLongTurns,
      {
        projectSlug: 'kioku',
        deviceKey: 'mac-mini',
        deviceName: 'Mac Mini',
        recalledEntries: [{ shortId: 'm-234abc', title: '常用部署规范' }],
      },
      'zh-CN',
    )[1]!.content
    expect(multiSessionPacked.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)

    // 6. 非 BMP 尾部代理对防额外丢轮：10 轮 1,000 普通字符 + 350 🚀 用户输入与 300 字回复
    //    首次抽取与滚动抽取均保持原有轮次（9 轮 / 8 轮），不因头尾截断拉长 UTF-16 成本而挤掉轮次
    const nonBmpTailTurns = Array.from({ length: 10 }, (_, i) => ({
      sessionId: 'sess-nonbmp',
      userText: `第${String(i + 1).padStart(2, '0')}轮${'甲'.repeat(996)}${'🚀'.repeat(350)}`,
      replyText: '乙'.repeat(300),
    }))
    const nonBmpStandalone = buildEpisodeMessages(nonBmpTailTurns, {}, 'zh-CN')[1]!.content
    expect(nonBmpStandalone.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)
    const nonBmpStandaloneCount = Array.from({ length: 10 }, (_, idx) => idx + 1).filter((idx) =>
      nonBmpStandalone.includes(`第${String(idx).padStart(2, '0')}轮`),
    ).length
    expect(nonBmpStandaloneCount).toBe(9)

    const nonBmpRolling = buildRollingEpisodeMessages(
      rollingAnchor,
      nonBmpTailTurns,
      {},
      'zh-CN',
    )[1]!.content
    expect(nonBmpRolling.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)
    const nonBmpRollingCount = Array.from({ length: 10 }, (_, idx) => idx + 1).filter((idx) =>
      nonBmpRolling.includes(`第${String(idx).padStart(2, '0')}轮`),
    ).length
    expect(nonBmpRollingCount).toBe(9)

    // 7. 第一阶段核算多会话标记成本：9 轮交替会话含尾部代理对（含/不含召回块）均严守 12,000 上限
    const altSessionTurns = Array.from({ length: 9 }, (_, i) => ({
      sessionId: i % 2 === 0 ? 'sess-one' : 'sess-two',
      userText: `${'甲'.repeat(1_000)}${'🚀'.repeat(20)}`,
      replyText: '乙'.repeat(300),
    }))
    const altWithoutRecalled = buildEpisodeMessages(altSessionTurns, {}, 'zh-CN')[1]!.content
    expect(altWithoutRecalled.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)
    const altWithRecalled = buildEpisodeMessages(
      altSessionTurns,
      { recalledEntries: [{ shortId: 'm-234abc', title: '会话边界约束' }] },
      'zh-CN',
    )[1]!.content
    expect(altWithRecalled.length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)

    // 8. 精确边界零丢轮：n-1 个分隔符核算下，刚好拼满 12,000 字的 10 轮输入必须全部保留
    const exactFitTurns = Array.from({ length: 10 }, (_, i) => ({
      sessionId: 'sess-exact',
      userText: '甲'.repeat(i === 0 ? 892 : 890),
      replyText: '乙'.repeat(300),
    }))
    const exactFitBody = buildEpisodeMessages(exactFitTurns, { deviceName: 'kioku' }, 'zh-CN')[1]!
      .content
    expect(exactFitBody.length).toBe(MAX_TRANSCRIPT_CHARS)
    expect(exactFitBody.split('\n').filter((line) => line.startsWith('用户：'))).toHaveLength(10)
  })

  it('三语抽取与滚动提示词覆盖编码与个人助理双场景，显式排除临时杂事、推测画像与无关第三方信息', () => {
    const sampleTurns = [
      { sessionId: 's1', userText: '记住我固定在东八区工作', replyText: '好的。' },
    ]
    const sampleAnchor = {
      title: '协作约定',
      summary: '记录日常工作与沟通习惯。',
      facts: ['东八区工作'],
      directives: [],
    }
    const checks = {
      en: {
        role: 'coding and personal assistant session',
        personalFact: 'durable personal context',
        excludeChatter: 'transient schedule chatter',
        excludeProfile: 'speculative profiling',
        excludeThirdParty: 'unrelated third-party personal details',
        excludeAllFields: 'in title, summary, facts, or directives',
      },
      'zh-CN': {
        role: '编码与个人助理会话',
        personalFact: '长期有效',
        excludeChatter: '临时日程流水',
        excludeProfile: '推测性画像',
        excludeThirdParty: '第三方个人信息',
        excludeAllFields: '写入 title、summary、facts 或 directives',
      },
      'zh-TW': {
        role: '程式開發與個人助理工作階段',
        personalFact: '長期有效',
        excludeChatter: '臨時行程流水帳',
        excludeProfile: '推測性畫像',
        excludeThirdParty: '第三方個人資訊',
        excludeAllFields: '寫入 title、summary、facts 或 directives',
      },
    } as const

    for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
      const expected = checks[locale]
      const standaloneSys = buildEpisodeMessages(sampleTurns, {}, locale)[0]!.content
      const rollingSys = buildRollingEpisodeMessages(sampleAnchor, sampleTurns, {}, locale)[0]!
        .content
      for (const sys of [standaloneSys, rollingSys]) {
        expect(sys).toContain(expected.role)
        expect(sys).toContain(expected.personalFact)
        expect(sys).toContain(expected.excludeChatter)
        expect(sys).toContain(expected.excludeProfile)
        expect(sys).toContain(expected.excludeThirdParty)
        expect(sys).toContain(expected.excludeAllFields)
        expect(sys).toContain('500')
      }
      if (locale === 'en') {
        expect(standaloneSys).not.toMatch(/[\u4e00-\u9fff]/)
        expect(rollingSys).not.toMatch(/[\u4e00-\u9fff]/)
      }
    }

    // 提示词要求 <= 500 字，解析层放宽至 MAX_SUMMARY_CHARS (800) 作容错上限
    const midSummary = '摘'.repeat(650)
    const parsedMid = evaluateEpisodeResponse(
      JSON.stringify({ title: '容错摘要', summary: midSummary, facts: [], directives: [] }),
    )
    expect(parsedMid.status).toBe('summary')
    if (parsedMid.status === 'summary') {
      expect(parsedMid.data.summary).toBe(midSummary)
    }

    const overSummary = '超'.repeat(950)
    const parsedOver = evaluateEpisodeResponse(
      JSON.stringify({ title: '超限摘要', summary: overSummary, facts: [], directives: [] }),
    )
    expect(parsedOver.status).toBe('summary')
    if (parsedOver.status === 'summary') {
      expect([...parsedOver.data.summary]).toHaveLength(MAX_SUMMARY_CHARS)
    }
  })

  it('保留信号中的比较符与泛型尖括号，兼容空 summary 回退与旧版无信号响应', () => {
    const withAngles = evaluateEpisodeResponse(
      JSON.stringify({
        title: '版本约束',
        summary: '',
        facts: ['Node >= 22 且 valid_to <= now() 视为过期', '泛型使用 Array<string>'],
        directives: ['确保版本 >= 22 才发布'],
      }),
    )
    expect(withAngles.status).toBe('summary')
    if (withAngles.status === 'summary') {
      expect(withAngles.data.facts).toEqual([
        'Node >= 22 且 valid_to <= now() 视为过期',
        '泛型使用 Array<string>',
      ])
      expect(withAngles.data.directives).toEqual(['确保版本 >= 22 才发布'])
      expect(withAngles.data.summary).toContain('确保版本 >= 22 才发布')
    }

    const legacy = evaluateEpisodeResponse(
      JSON.stringify({
        title: '旧版格式',
        summary: '仅包含标题和摘要。',
      }),
    )
    expect(legacy).toEqual({
      status: 'summary',
      data: {
        title: '旧版格式',
        summary: '仅包含标题和摘要。',
        facts: [],
        directives: [],
      },
    })
  })

  it('extractEpisodeBatch 在出站前补洗存量缓冲与新入 LRU 凭据，并对模型回显明文做输出端兜底', async () => {
    const t0 = Date.now()
    const laterSavedSecret = 'LaterSaved#VaultPass2026'
    const rawOpenAiKey = ['sk', 'proj', 'EchoBackSecret1234567890abcdef'].join('-')
    const pemBegin = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')
    const pemBody = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj'

    // 模拟轮次写入缓冲时该凭据尚未存入凭据库，抽取消耗前才进入 LRU
    recordScrubSecrets([laterSavedSecret], t0)
    try {
      const db = makeFakeExtractDb({
        keys: [{ id: 'k-sec', envs: ['mac'], allowedRealms: ['work'] }],
        turns: [
          {
            id: 1,
            keyId: 'k-sec',
            deviceKey: 'mac-mini',
            projectSlug: 'kioku',
            sessionId: 'sess-sec',
            turnHash: computeTurnHash('u-sec', 'r-sec'),
            userText: `排查接口鉴权，临时用 ${laterSavedSecret}\n${pemBegin}\n${pemBody}\n请定位根因`,
            replyText: `已核查请求头中的 ${rawOpenAiKey}，确认是上游网关超时。`,
            createdAt: new Date(t0),
          },
        ],
      })

      // 模拟模型未遵守软规则，在 title / summary / facts / directives 中回显明文密钥
      nextChatPayload = {
        title: `修复 ${rawOpenAiKey} 超时`,
        summary: `网关超时与 ${laterSavedSecret} 无关，已调大超时阈值。`,
        facts: [rawOpenAiKey, `上游超时阈值已调至 30s，避免误用 ${rawOpenAiKey}`],
        directives: [laterSavedSecret, `不要在调试日志中打印 ${rawOpenAiKey}`],
      }

      const written: unknown[] = []
      const fakeEntries = {
        writeEpisode: vi.fn(async (input: unknown) => {
          written.push(input)
          return { shortId: 'm-sec001' }
        }),
      } as unknown as EntryService

      const res = await extractEpisodeBatch(db, null, fakeEntries, {
        deviceKey: 'mac-mini',
        projectSlug: 'kioku',
        sessionId: 'sess-sec',
      })

      expect(res.createdShortId).toBe('m-sec001')
      // 断言发往上游模型的提示词不含任何明文（且未闭合 PEM 在折叠多行前已被完整清理）
      const outbound = JSON.stringify(capturedMessages)
      expect(outbound).not.toContain(laterSavedSecret)
      expect(outbound).not.toContain(rawOpenAiKey)
      expect(outbound).not.toContain(pemBody)
      expect(outbound).toContain(SCRUB_REPLACEMENT)
      expect(outbound).toContain(SECRET_PATTERN_REPLACEMENT)
      expect(outbound).toContain('请定位根因')

      // 断言写库前的输出端脱敏兜底生效，且仅含占位符的单条信号已被剔除
      expect(written).toHaveLength(1)
      const record = written[0] as {
        title: string
        content: string
        facts?: string[]
        directives?: string[]
      }
      expect(record.title).toBe(`修复 ${SECRET_PATTERN_REPLACEMENT} 超时`)
      expect(record.content).toBe(`网关超时与 ${SCRUB_REPLACEMENT} 无关，已调大超时阈值。`)
      expect(record.facts).toEqual([
        `上游超时阈值已调至 30s，避免误用 ${SECRET_PATTERN_REPLACEMENT}`,
      ])
      expect(record.directives).toEqual([`不要在调试日志中打印 ${SECRET_PATTERN_REPLACEMENT}`])

      // 若模型仅输出纯密钥且脱敏后无任何有效语义，应降级为 empty 跳过写库并正常消费缓冲
      capturedMessages.length = 0
      const deletedSpy = vi.fn()
      const emptyDb = makeFakeExtractDb({
        keys: [{ id: 'k-sec', envs: ['mac'], allowedRealms: ['work'] }],
        turns: [
          {
            id: 2,
            keyId: 'k-sec',
            deviceKey: 'mac-mini',
            projectSlug: 'kioku',
            sessionId: 'sess-sec-empty',
            turnHash: computeTurnHash('u-only-secret', 'r-only-secret'),
            userText: `核对配置 ${rawOpenAiKey}`,
            replyText: '已确认配置内容。',
            createdAt: new Date(t0),
          },
        ],
        onDelete: deletedSpy,
      })
      nextChatPayload = {
        title: rawOpenAiKey,
        summary: `${rawOpenAiKey} ${laterSavedSecret}`,
        facts: [rawOpenAiKey],
        directives: [laterSavedSecret],
      }
      const writeSpy = vi.fn()
      const emptyRes = await extractEpisodeBatch(
        emptyDb,
        null,
        { writeEpisode: writeSpy } as unknown as EntryService,
        {
          deviceKey: 'mac-mini',
          projectSlug: 'kioku',
          sessionId: 'sess-sec-empty',
        },
      )
      expect(emptyRes.createdShortId).toBeNull()
      expect(emptyRes.skippedReason).toBe('no_summary')
      expect(writeSpy).not.toHaveBeenCalled()
      expect(deletedSpy).toHaveBeenCalled()

      // 截断前脱敏回归：超 100 字 JWT、title 为空 48 字回退截断 DB URI、多短 LRU 凭据膨胀越界均零泄露
      const jwt = [
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
        'eyJzdWIiOiJ1c2VyLTQyIiwicm9sZSI6ImFkbWluIn0',
        'K9xM2pQ7wV4nB8zL1tR6yF3cH5dJ0sA',
      ].join('.')
      const dbUri = ['postgres://svc_app', 'Pr0dSynthPass99@db.prod.internal:5432/orders'].join(':')
      const shortSecrets = ['SecPass1', 'SecPass2', 'SecPass3', 'SecPass4', 'SecPass5']
      recordScrubSecrets(shortSecrets, t0)

      const evaluatedClip = evaluateEpisodeResponse(
        JSON.stringify({
          title: '',
          summary: `排查生产订单数据库连接异常时误记录了 ${dbUri} 需立刻清理`,
          facts: [`不要在请求头中打印 Bearer ${jwt}`, shortSecrets.join(' ')],
          directives: [shortSecrets.join(' / ')],
        }),
        'zh-CN',
        { scrubSecrets: true },
      )
      expect(evaluatedClip.status).toBe('summary')
      if (evaluatedClip.status === 'summary') {
        expect(evaluatedClip.data.title).not.toContain('Pr0dSynth')
        expect(evaluatedClip.data.title).toContain(SECRET_PATTERN_REPLACEMENT)
        expect(evaluatedClip.data.summary).not.toContain('Pr0dSynthPass99')
        expect(evaluatedClip.data.facts).toEqual([
          `不要在请求头中打印 Bearer ${SECRET_PATTERN_REPLACEMENT}`,
        ])
        expect(evaluatedClip.data.directives).toEqual([])
      }

      // 控制字符夹带密钥或纯控制字符标题同样被规整过滤并回退有效标题
      const withCtrl = evaluateEpisodeResponse(
        JSON.stringify({
          title: '\u0007',
          summary: '有效摘要正文用于标题回退。',
          facts: [`\u0007${rawOpenAiKey}`],
          directives: [`\u0007${laterSavedSecret}\u0007`],
        }),
        'zh-CN',
        { scrubSecrets: true },
      )
      expect(withCtrl.status).toBe('summary')
      if (withCtrl.status === 'summary') {
        expect(withCtrl.data.title).toBe('有效摘要正文用于标题回退。')
        expect(withCtrl.data.facts).toEqual([])
        expect(withCtrl.data.directives).toEqual([])
      }

      // 纯占位符单轮桶由 isTrivialSingleTurnBucket 前置跳过，避免无产出快速模型调用
      expect(
        isTrivialSingleTurnBucket([
          {
            userText: `${SECRET_PATTERN_REPLACEMENT} ${SCRUB_REPLACEMENT}`,
            replyText: '已收到。',
          },
        ]),
      ).toBe(true)

      // 超长用户输入跨 65% 截断边界含明文密钥时，必须先脱敏再头尾截断，严禁半截密钥逃逸出站
      const headSecretKey = ['sk', 'proj', 'HeadZoneSecret112233445566778899'].join('-')
      const cutBoundaryKey = ['sk', 'proj', 'CutBoundarySecret9876543210abcdef'].join('-')
      const longSecretUser = `${headSecretKey}${'前'.repeat(1_530)}${cutBoundaryKey}${'后'.repeat(1_400)}结尾问题`
      capturedMessages.length = 0
      nextChatPayload = {
        title: '长输入先脱敏后截断',
        summary: '已完成超长输入脱敏验证。',
        facts: ['服务监听 18920 端口'],
        directives: [],
      }
      const cutDb = makeFakeExtractDb({
        keys: [{ id: 'k-cut', envs: ['mac'], allowedRealms: ['work'] }],
        turns: [
          {
            id: 2,
            keyId: 'k-cut',
            deviceKey: 'mac-mini',
            projectSlug: 'kioku',
            sessionId: 'sess-cut',
            turnHash: computeTurnHash('u-cut', 'r-cut'),
            userText: longSecretUser,
            replyText: '已收到，按规范处理。',
            createdAt: new Date(t0),
          },
        ],
      })
      const cutEntries = {
        writeEpisode: vi.fn(async () => ({ shortId: 'm-sec002' })),
      } as unknown as EntryService
      await extractEpisodeBatch(cutDb, null, cutEntries, {
        deviceKey: 'mac-mini',
        projectSlug: 'kioku',
        sessionId: 'sess-cut',
      })
      const cutOutbound = JSON.stringify(capturedMessages)
      expect(cutOutbound).not.toContain('sk-proj')
      expect(cutOutbound).not.toContain('HeadZoneSecret')
      expect(cutOutbound).not.toContain('CutBoundarySecret')
      expect(cutOutbound).not.toContain('9876543210abcdef')
      expect(cutOutbound).toContain(SECRET_PATTERN_REPLACEMENT)
      expect(cutOutbound).toContain('[REDACTED_SE…')
      expect(cutOutbound).toContain('结尾问题')
    } finally {
      resetSecretScrubberForTest()
    }
  })
})
