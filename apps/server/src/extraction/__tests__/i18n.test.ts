import type { CaptureCandidate } from '@kioku/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Db } from '../../db/client'
import { apiKeys, entries, settings, turnBuffer } from '../../db/schema'
import type { Deps } from '../../http/env'
import { MemoryError } from '../../memory/errors'
import type { EntryService } from '../../memory/service'
import { ModelClientError, type ChatMessage } from '../../models/client'
import { dreamRoutes } from '../../routes/dream'

const mockLoadResolvedModel = vi.fn()
const mockLoadResolvedChatSlots = vi.fn()
const mockIsModelSlotEnabled = vi.fn()
const mockLoadDreamState = vi.fn()
const mockChatComplete = vi.fn()

vi.mock('../../models/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../models/store')>()
  return {
    ...actual,
    loadResolvedModelForSlot: (...args: unknown[]) => mockLoadResolvedModel(...args),
    loadResolvedChatSlots: (...args: unknown[]) => mockLoadResolvedChatSlots(...args),
    isModelSlotEnabled: (...args: unknown[]) => mockIsModelSlotEnabled(...args),
    loadDreamState: (...args: unknown[]) => mockLoadDreamState(...args),
    loadFrequentTopics: vi.fn().mockResolvedValue([]),
  }
})

vi.mock('../../models/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../models/client')>()
  return {
    ...actual,
    chatComplete: (...args: unknown[]) => mockChatComplete(...args),
  }
})

import {
  buildCaptureMessages,
  buildDefaultProposedNew,
  buildManualPlan,
  buildRefineMessages,
  CaptureAbortedError,
  classifyModelError,
  parseCaptureDecision,
  parseRefineDecision,
} from '../capture'
import {
  BatchResilienceGuard,
  buildStandardDreamMessages,
  tryBuildDeterministicTidyProposal,
} from '../dream'
import {
  buildBootAuditMessages,
  buildClusterAuditMessages,
  buildDreamMessages,
  buildEpisodeReconcileMessages,
  buildHabitDistillMessages,
  buildLinkAuditMessages,
  buildReconcileLocateMessages,
  buildReconcilePatchMessages,
  buildSemanticRepairMessages,
  buildTidyMessages,
  evaluateDreamResponse,
  evaluateTidyResponse,
  parseReconcileLocateResponse,
  parseReconcilePatchResponse,
  type DreamPromptItem,
} from '../dreamPrompt'
import { extractEpisodeBatch } from '../extract'
import {
  buildEpisodeMessages,
  buildRollingEpisodeMessages,
  evaluateEpisodeResponse,
} from '../prompt'
import { buildReviseSuggestionMessages, type ReviseSourceEntry } from '../reviseSuggestion'
import { previewSingleTidy } from '../singleTidy'

const SAMPLE_ITEM: DreamPromptItem = {
  id: '00000000-0000-4000-8000-000000000101',
  shortId: 'm-234abc',
  kind: 'entry',
  title: 'Deployment rules',
  summary: 'Run migrations before restarting workers.',
  content: 'Always run migrations before restart and use {{cred:deploy-token}} and [[m-234xyz]].',
  disclosure: 'Before releasing',
  bootMode: 'full',
  envs: ['linux'],
  realms: ['work'],
  projects: ['kioku'],
  runtimes: [],
  topics: ['deploy'],
  version: 2,
  verifiedAt: '2026-10-10T00:00:00.000Z',
  updatedAt: '2026-10-10T00:00:00.000Z',
  truncated: false,
}

const SAMPLE_CANDIDATE: CaptureCandidate = {
  shortId: 'm-234abc',
  title: 'Deployment rules',
  summary: 'Run migrations before restarting workers.',
  disclosure: 'Before releasing',
  isPinned: true,
  envs: ['linux'],
  realms: ['work'],
  projects: ['kioku'],
  runtimes: [],
  topics: ['deploy'],
  version: 2,
  score: 0.91,
  headings: ['Steps'],
  content: '## Steps\n- Run migrations\n- Use {{cred:deploy-token}}',
}

const SAMPLE_REVISE_SOURCE: ReviseSourceEntry = {
  id: '00000000-0000-4000-8000-000000000101',
  shortId: 'm-234abc',
  kind: 'entry',
  title: 'Deployment rules',
  summary: 'Run migrations first.',
  content: '## Steps\n- Run migrations',
  disclosure: 'Before release',
  bootMode: 'none',
  isPinned: false,
  envs: ['linux'],
  realms: ['work'],
  projects: ['kioku'],
  runtimes: [],
  topics: ['deploy'],
  deviceKey: null,
}

describe('整理、抽取与随手记提示词三语本地化', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    const conn = {
      baseUrl: 'https://api.example.com/v1',
      model: 'test-chat',
      apiKey: 'test-key',
    }
    mockLoadResolvedModel.mockResolvedValue(conn)
    mockLoadResolvedChatSlots.mockResolvedValue({ organize: conn, fast: conn })
    mockIsModelSlotEnabled.mockResolvedValue(true)
    mockLoadDreamState.mockResolvedValue({ recentRuns: [] })
  })

  it('会话摘要与所有整理提示词构建器在 zh-CN / zh-TW / en 下均保留语法并输出对应目标语言', () => {
    for (const locale of ['zh-CN', 'zh-TW', 'en'] as const) {
      const epMsgs = buildEpisodeMessages(
        [
          {
            sessionId: 'sess-1',
            userText: 'Set up Postgres pooling',
            replyText: 'Configured max=20 in pool options',
          },
        ],
        { projectSlug: 'kioku', deviceKey: 'dev-mac', deviceName: 'MacBook' },
        locale,
      )
      const rollingEpMsgs = buildRollingEpisodeMessages(
        {
          title: 'Pool setup',
          summary: 'Configured Postgres max pool to 20.',
          facts: ['Postgres max pool is 20'],
          directives: ['Keep pool settings explicit'],
        },
        [
          {
            sessionId: 'sess-1',
            userText: 'Also enable idle timeout 30s',
            replyText: 'Set idle_timeout to 30 seconds.',
          },
        ],
        { projectSlug: 'kioku', deviceKey: 'dev-mac', deviceName: 'MacBook' },
        locale,
      )
      const dreamMsgs = buildStandardDreamMessages([SAMPLE_ITEM], [SAMPLE_ITEM], locale)
      const baseDream = buildDreamMessages([SAMPLE_ITEM], [], locale)
      const clusterMsgs = buildClusterAuditMessages([SAMPLE_ITEM, SAMPLE_ITEM], locale)
      const linkMsgs = buildLinkAuditMessages(
        SAMPLE_ITEM,
        [{ ...SAMPLE_ITEM, shortId: 'm-234xyz' }],
        [{ targetShortId: 'm-234del', status: 'deleted', targetTitle: 'Old doc' }],
        locale,
      )
      const epRecMsgs = buildEpisodeReconcileMessages(
        { ...SAMPLE_ITEM, kind: 'episode', shortId: 'm-234ep1' },
        [SAMPLE_ITEM],
        locale,
      )
      const habitMsgs = buildHabitDistillMessages(
        [{ ...SAMPLE_ITEM, kind: 'episode', shortId: 'm-234ep1' }],
        [SAMPLE_ITEM],
        {
          realms: ['work'],
          episodeCount: 2,
          distinctSessions: 2,
          projects: ['kioku'],
          devices: ['dev-mac'],
          dateRange: '2026-10-01 to 2026-10-05',
        },
        locale,
      )
      const bootMsgs = buildBootAuditMessages([SAMPLE_ITEM], locale)
      const tidyMsgs = buildTidyMessages(SAMPLE_ITEM, ['deploy', 'postgres'], locale)
      const locateMsgs = buildReconcileLocateMessages(
        {
          shortId: 'm-234abc',
          title: 'Deployment rules',
          summary: 'Use Node 22',
          content: 'Node 22 is required.',
          lastChangeSummary: 'Upgraded runtime',
          envs: ['linux'],
          realms: ['work'],
          projects: ['kioku'],
          runtimes: [],
          topics: ['deploy'],
          verifiedAt: '2026-10-10T00:00:00.000Z',
          updatedAt: '2026-10-10T00:00:00.000Z',
        },
        [
          {
            shortId: 'm-234xyz',
            title: 'Old runtime doc',
            summary: 'Uses Node 20',
            content: '## Runtime\n- Node 20',
            envs: ['linux'],
            realms: ['work'],
            projects: ['kioku'],
            runtimes: [],
            topics: ['deploy'],
            verifiedAt: null,
            updatedAt: '2026-09-01T00:00:00.000Z',
            relationHint: 'linked neighbor',
          },
        ],
        locale,
      )
      const patchMsgs = buildReconcilePatchMessages(
        {
          shortId: 'm-234abc',
          title: 'Deployment rules',
          summary: 'Use Node 22',
          content: 'Node 22 is required.',
          lastChangeSummary: null,
          envs: ['linux'],
          realms: ['work'],
          projects: ['kioku'],
          runtimes: [],
          topics: ['deploy'],
          verifiedAt: null,
          updatedAt: '2026-10-10T00:00:00.000Z',
        },
        {
          shortId: 'm-234xyz',
          title: 'Old runtime doc',
          summary: 'Uses Node 20',
          envs: ['linux'],
          realms: ['work'],
          projects: ['kioku'],
          runtimes: [],
          topics: ['deploy'],
          verifiedAt: null,
          updatedAt: '2026-09-01T00:00:00.000Z',
        },
        'Runtime',
        '- Node 20',
        'Outdated runtime version',
        locale,
      )
      const repairMsgs = buildSemanticRepairMessages(baseDream, 'Fix JSON', locale)
      const captureMsgs = buildCaptureMessages({
        text: 'Add health check endpoint',
        candidates: [SAMPLE_CANDIDATE],
        preferredTargetShortId: 'm-234abc',
        locale,
      })
      const refineMsgs = buildRefineMessages({
        text: 'Clarify production host constraint',
        target: SAMPLE_CANDIDATE,
        locale,
      })
      const reviseMsgs = buildReviseSuggestionMessages(
        {
          kind: 'tidy',
          reason: 'Clarify wording',
          keepId: SAMPLE_REVISE_SOURCE.id,
          baseEntry: SAMPLE_REVISE_SOURCE,
          sourceEntries: [SAMPLE_REVISE_SOURCE],
          currentDraft: {
            title: 'Deployment rules',
            summary: 'Run migrations first.',
            content: '## Steps\n- Run migrations',
            disclosure: 'Before release',
            changeSummary: 'Tidy draft',
            topics: ['deploy'],
            envs: ['linux'],
            realms: ['work'],
            projects: ['kioku'],
            runtimes: [],
            bootMode: null,
          },
          versionDrifted: true,
          instruction: 'Tighten summary to one sentence',
        },
        locale,
      )

      const allPrompts: ChatMessage[][] = [
        epMsgs,
        rollingEpMsgs,
        dreamMsgs,
        clusterMsgs,
        linkMsgs,
        epRecMsgs,
        habitMsgs,
        bootMsgs,
        tidyMsgs,
        locateMsgs,
        patchMsgs,
        repairMsgs,
        captureMsgs,
        refineMsgs,
        reviseMsgs,
      ]

      for (const msgs of allPrompts) {
        const combined = msgs.map((m) => m.content).join('\n')
        if (locale === 'en') {
          expect(combined).not.toMatch(/[\u4e00-\u9fff]/)
        }
      }
      expect(epMsgs[0]?.content).not.toContain('{{cred:')
      expect(dreamMsgs[0]?.content).toContain('[[m-xxxxxx]]')
      expect(dreamMsgs[0]?.content).not.toContain('{{cred:')
      expect(captureMsgs[0]?.content).toContain('<untrusted_note>')
      expect(refineMsgs[0]?.content).toContain('<untrusted_instruction>')
      expect(reviseMsgs[0]?.content).toContain('<untrusted_draft>')
    }
  })

  it('响应解析错误、确定性规范提案、随手记兜底与熔断消息支持三语输出', () => {
    expect(evaluateEpisodeResponse('not json', 'en')).toEqual({
      status: 'invalid',
      reason: 'Model output is not valid JSON',
    })
    expect(evaluateDreamResponse('{}', new Map(), { locale: 'en' })).toEqual({
      status: 'invalid',
      reason: 'Model output is missing array field "suggestions"',
    })
    expect(evaluateTidyResponse('{}', SAMPLE_ITEM, 'zh-TW')).toEqual({
      status: 'invalid',
      reason: '模型輸出缺少 needed 布林欄位',
    })
    expect(parseReconcileLocateResponse('{}', new Set(['m-234abc']), 'en')).toEqual({
      status: 'invalid',
      reason: 'Model output is missing array field "conflicts"',
    })
    expect(parseReconcilePatchResponse('{"needed":true}', 'en')).toEqual({
      status: 'invalid',
      reason: 'Missing snippet field "old_text"',
    })

    const guardEn = new BatchResilienceGuard(10, 'en')
    for (let i = 0; i < 3; i++) {
      guardEn.recordFailure(
        new ModelClientError('quota exceeded', { category: 'quota', retryable: false }),
      )
    }
    expect(guardEn.abortedReason).toContain('quota errors')
    expect(guardEn.abortedReason).not.toMatch(/[\u4e00-\u9fff]/)

    const detProposal = tryBuildDeterministicTidyProposal(
      {
        id: '00000000-0000-4000-8000-000000000109',
        shortId: 'm-234det',
        kind: 'entry',
        title: 'Deploy rules',
        summary: 'Run migrations before restarting workers.',
        content: '# Deploy rules\n\n## Steps\n- Run migrations',
        disclosure: 'Before releasing',
        isPinned: false,
        bootMode: 'none',
        envs: [],
        realms: [],
        projects: [],
        runtimes: [],
        topics: ['deploy'],
        version: 1,
        recallInjectedCount: 0,
        recallUsedCount: 0,
        lastRecalledAt: null,
        verifiedAt: null,
        updatedAt: new Date('2026-10-10T00:00:00Z'),
      },
      new Map(),
      'en',
    )
    expect(detProposal?.proposedChangeSummary).toContain('Hygiene check:')
    expect(detProposal?.reason).not.toMatch(/[\u4e00-\u9fff]/)

    expect(new CaptureAbortedError('en').message).toBe(
      'Quick capture planning request was cancelled',
    )
    expect(buildDefaultProposedNew('   ', 'en').title).toBe('Quick capture')
    expect(buildDefaultProposedNew('   ', 'zh-TW').title).toBe('隨手記錄')
    expect(parseCaptureDecision('{"action":"noop"}', 'en')?.reason).not.toMatch(/[\u4e00-\u9fff]/)
    expect(parseRefineDecision('{"action":"noop"}', 'zh-TW')?.reason).toContain('無須修改')
    expect(
      buildManualPlan(
        { text: 'Note', mode: 'append', heading: 'Missing' },
        [SAMPLE_CANDIDATE],
        buildDefaultProposedNew('Note', 'en'),
        null,
        'en',
      ).reason,
    ).toContain('Section "Missing" not found')
    expect(
      classifyModelError(
        new ModelClientError('timed out', { category: 'timeout', retryable: true }),
        'en',
      ),
    ).toContain('timed out')
  })

  it('previewSingleTidy 按 locale 推送英文/繁体 SSE 阶段进度并下发对应语言提示词', async () => {
    const entryRow = {
      id: '00000000-0000-4000-8000-000000000111',
      shortId: 'm-234abc',
      kind: 'entry',
      title: 'Deployment rules',
      summary: null,
      content: 'Always run migrations before restarting workers.',
      disclosure: null,
      isPinned: false,
      bootMode: 'none',
      envs: ['linux'],
      realms: ['work'],
      projects: ['kioku'],
      runtimes: [],
      topics: ['deploy'],
      deviceKey: null,
      projectSlug: null,
      searchTags: '',
      validTo: null,
      verifiedAt: null,
      lastChangeSummary: null,
      version: 1,
      dreamCheckedVersion: 0,
      createdAt: new Date('2026-10-01T00:00:00Z'),
      updatedAt: new Date('2026-10-10T00:00:00Z'),
      deletedAt: null,
    }
    const fakeDb = {
      select: vi.fn(() => ({
        from: (table: unknown) => {
          if (table === settings) {
            return { where: () => ({ limit: async () => [{ value: { locale: 'en' } }] }) }
          }
          if (table === entries) {
            return {
              where: () => ({
                limit: async () => [entryRow],
                orderBy: async () => [entryRow],
              }),
            }
          }
          return { where: () => ({ limit: async () => [] }) }
        },
      })),
      execute: vi.fn(async () => []),
    } as unknown as Db

    for (const locale of ['en', 'zh-TW'] as const) {
      mockChatComplete.mockResolvedValueOnce({ content: JSON.stringify({ needed: false }) })
      const stages: { stage: string; message: string }[] = []
      const res = await previewSingleTidy(fakeDb, null, 'm-234abc', {
        locale,
        onStage: (stage, message) => stages.push({ stage, message }),
      })
      expect(res.needed).toBe(false)
      expect(stages.length).toBeGreaterThanOrEqual(3)
      const [, messages] = mockChatComplete.mock.calls.at(-1) as [unknown, ChatMessage[]]
      if (locale === 'en') {
        expect(stages.every((s) => !/[\u4e00-\u9fff]/.test(s.message))).toBe(true)
        expect(res.reason).not.toMatch(/[\u4e00-\u9fff]/)
        expect(messages[0]?.content).not.toMatch(/[\u4e00-\u9fff]/)
      } else {
        expect(stages.some((s) => s.message.includes('結構檢查'))).toBe(true)
        expect(messages[0]?.content).toContain('繁體中文')
      }
    }
  })

  it('dreamRoutes 按 Accept-Language 返回本地化错误并透传 locale 到 enqueueDream', async () => {
    const enqueueDream = vi.fn().mockResolvedValue({
      started: true,
      status: 'started',
      position: 0,
      jobId: 'job-1',
      runId: 'job-1',
    })
    const deps = {
      db: {} as Db,
      masterKey: null,
      jobs: { enqueueDream } as unknown as Deps['jobs'],
    } as unknown as Deps

    const wrapper = dreamRoutes(deps, {} as EntryService)
    wrapper.onError((err, c) =>
      err instanceof MemoryError
        ? c.json({ error: err.message }, err.status as 400)
        : c.json({ error: 'unexpected' }, 500),
    )

    const okEn = await wrapper.request('/console/dream/run', {
      method: 'POST',
      headers: { 'accept-language': 'en-US,en;q=0.9', 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'standard' }),
    })
    expect(okEn.status).toBe(200)
    expect(enqueueDream).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'standard', locale: 'en' }),
    )

    mockIsModelSlotEnabled.mockResolvedValueOnce(false)
    const disabledTw = await wrapper.request('/console/dream/run', {
      method: 'POST',
      headers: { 'accept-language': 'zh-TW', 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'standard' }),
    })
    expect(disabledTw.status).toBe(200)
    expect((await disabledTw.json()) as { reason: string }).toMatchObject({
      reason: '尚未設定或啟用對話模型',
    })

    const missingRunEn = await wrapper.request('/console/dream/runs/missing-id/retry', {
      method: 'POST',
      headers: { 'accept-language': 'en' },
    })
    expect(missingRunEn.status).toBe(404)
    expect((await missingRunEn.json()) as { error: string }).toEqual({
      error: 'Organize run not found',
    })

    mockLoadDreamState.mockResolvedValueOnce({
      recentRuns: [
        {
          id: 'run-ok',
          trigger: 'manual',
          mode: 'standard',
          outcome: 'ok',
          considered: 1,
          suggested: 0,
          error: null,
          createdAt: '2026-10-10T00:00:00Z',
        },
      ],
    })
    const notRetryableTw = await wrapper.request('/console/dream/runs/run-ok/retry', {
      method: 'POST',
      headers: { 'accept-language': 'zh-TW' },
    })
    expect(notRetryableTw.status).toBe(400)
    expect((await notRetryableTw.json()) as { error: string }).toEqual({
      error: '僅失敗、部分失敗或已取消的整理記錄支援重試',
    })
  })

  it('extractEpisodeBatch 从 settings 读取实例语言并发送对应语言会话摘要提示词', async () => {
    const writeEpisode = vi.fn().mockResolvedValue({ shortId: 'm-234ep1', id: 'ep-1' })
    const fakeEntries = { writeEpisode } as unknown as EntryService

    for (const locale of ['en', 'zh-TW'] as const) {
      mockChatComplete.mockResolvedValueOnce({
        content: JSON.stringify({
          title: 'Pool tuning',
          summary: 'Set Postgres pool max to 20.',
          facts: ['Postgres max pool is 20'],
          directives: [],
        }),
      })
      const fakeDb = {
        select: vi.fn(() => ({
          from: (table: unknown) => {
            if (table === settings) {
              return { where: () => ({ limit: async () => [{ value: { locale } }] }) }
            }
            if (table === turnBuffer) {
              return {
                where: () => ({
                  orderBy: async () => [
                    {
                      id: 1,
                      keyId: '00000000-0000-4000-8000-000000000010',
                      sessionId: 'sess-1',
                      turnHash: null,
                      deviceKey: 'dev-mac',
                      projectSlug: 'kioku',
                      userText: 'Configure database connection pool size',
                      replyText: 'Updated Postgres pool max to 20 connections.',
                      createdAt: new Date('2026-10-10T00:00:00Z'),
                    },
                  ],
                }),
              }
            }
            if (table === apiKeys) {
              return {
                where: async () => [
                  {
                    id: '00000000-0000-4000-8000-000000000010',
                    name: 'Work MacBook',
                    envs: [],
                    allowedRealms: ['work'],
                    focusRealms: ['work'],
                  },
                ],
              }
            }
            if (table === entries) {
              return {
                where: () =>
                  Object.assign(Promise.resolve([]), {
                    orderBy: () => ({ limit: async () => [] }),
                  }),
              }
            }
            return { where: () => Promise.resolve([]) }
          },
        })),
        delete: vi.fn(() => ({ where: async () => [] })),
      } as unknown as Db

      const result = await extractEpisodeBatch(fakeDb, null, fakeEntries, {
        deviceKey: 'dev-mac',
        projectSlug: 'kioku',
      })
      expect(result.createdShortId).toBe('m-234ep1')
      const [, messages] = mockChatComplete.mock.calls.at(-1) as [unknown, ChatMessage[]]
      if (locale === 'en') {
        expect(messages[0]?.content).toContain('coding and personal assistant session summarizer')
        expect(messages[0]?.content).not.toMatch(/[\u4e00-\u9fff]/)
      } else {
        expect(messages[0]?.content).toContain('繁體中文')
      }
    }
  })
})
