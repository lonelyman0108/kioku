import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ModelClientError } from '../../models/client'

const { mockChatComplete } = vi.hoisted(() => ({
  mockChatComplete: vi.fn(),
}))

vi.mock('../../models/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../models/client')>()
  return {
    ...actual,
    chatComplete: mockChatComplete,
  }
})

import {
  BatchResilienceGuard,
  callDreamChat,
  resolveDreamTaskMaxTokens,
  stepDownReasoningEffort,
} from '../dreamResilience'

describe('Dream 思考等级自动降档与任务级 maxTokens', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('stepDownReasoningEffort 仅对 max / xhigh / high 逐级降档，其余返回 null', () => {
    expect(stepDownReasoningEffort('max')).toBe('high')
    expect(stepDownReasoningEffort('xhigh')).toBe('high')
    expect(stepDownReasoningEffort('high')).toBe('medium')
    expect(stepDownReasoningEffort('medium')).toBeNull()
    expect(stepDownReasoningEffort('low')).toBeNull()
    expect(stepDownReasoningEffort('minimal')).toBeNull()
    expect(stepDownReasoningEffort('off')).toBeNull()
    expect(stepDownReasoningEffort('default')).toBeNull()
  })

  it('resolveDreamTaskMaxTokens 按任务类型与思考档位分配合理输出上限', () => {
    expect(resolveDreamTaskMaxTokens('standard', 'xhigh')).toBe(24_576)
    expect(resolveDreamTaskMaxTokens('standard', 'high')).toBe(24_576)
    expect(resolveDreamTaskMaxTokens('standard', 'medium')).toBe(16_384)
    expect(resolveDreamTaskMaxTokens('standard', 'default')).toBe(16_384)
    expect(resolveDreamTaskMaxTokens('standard', 'off')).toBe(12_288)
    expect(resolveDreamTaskMaxTokens('tidy', 'xhigh')).toBe(24_576)
    expect(resolveDreamTaskMaxTokens('tidy', 'low')).toBe(12_288)
    expect(resolveDreamTaskMaxTokens('repair_json', 'off')).toBe(12_288)
    expect(resolveDreamTaskMaxTokens('repair_json', 'high')).toBe(16_384)
  })

  it('xhigh 遇 length_limit 自动按 xhigh -> high -> medium 逐级降档重试并保持原 conn 与 maxTokens', async () => {
    const conn = {
      baseUrl: 'http://127.0.0.1:18999/v1',
      model: 'reasoning-model',
      apiKey: null,
      reasoningEffort: 'xhigh' as const,
    }
    const lenErr = new ModelClientError('对话模型思考耗尽输出上限且未产出正文', {
      category: 'length_limit',
      retryable: false,
      outputChars: 0,
    })

    mockChatComplete
      .mockRejectedValueOnce(lenErr)
      .mockRejectedValueOnce(lenErr)
      .mockResolvedValueOnce({
        content: '{"suggestions":[]}',
        promptTokens: 500,
        completionTokens: 200,
      })

    const transitions: string[] = []
    let retryTicks = 0
    const budget = { used: 1, max: 5 }

    const res = await callDreamChat(conn, [{ role: 'user', content: 'dream' }], {
      task: 'standard',
      jsonMode: true,
      stream: true,
      taskKind: 'organize',
      subcallBudget: budget,
      onStepDown: ({ from, to }) => transitions.push(`${from}->${to}`),
      onAnyRetry: () => {
        retryTicks++
      },
    })

    expect(res.content).toBe('{"suggestions":[]}')
    expect(transitions).toEqual(['xhigh->high', 'high->medium'])
    expect(retryTicks).toBe(2)
    expect(budget.used).toBe(3)
    expect(mockChatComplete).toHaveBeenCalledTimes(3)
    expect(mockChatComplete.mock.calls[0]?.[0]).toBe(conn)
    expect(mockChatComplete.mock.calls[0]?.[2]).toMatchObject({ maxTokens: 24_576 })
    expect(mockChatComplete.mock.calls[0]?.[2]?.reasoningEffort).toBeUndefined()
    expect(mockChatComplete.mock.calls[1]?.[2]).toMatchObject({
      maxTokens: 24_576,
      reasoningEffort: 'high',
    })
    expect(mockChatComplete.mock.calls[2]?.[2]).toMatchObject({
      maxTokens: 24_576,
      reasoningEffort: 'medium',
    })
  })

  it('medium / off / default 或非 length_limit 错误、预算耗尽与外部中止均不触发降档重试', async () => {
    const lenErr = new ModelClientError('length cut', {
      category: 'length_limit',
      retryable: false,
      outputChars: 0,
    })

    // 1. medium 不再降档
    mockChatComplete.mockRejectedValueOnce(lenErr)
    await expect(
      callDreamChat(
        {
          baseUrl: 'http://127.0.0.1:18999/v1',
          model: 'm',
          apiKey: null,
          reasoningEffort: 'medium',
        },
        [{ role: 'user', content: 'x' }],
        { task: 'tidy' },
      ),
    ).rejects.toBe(lenErr)
    expect(mockChatComplete).toHaveBeenCalledTimes(1)

    // 2. 非 length_limit 错误（如 auth）即使 xhigh 也不降档
    vi.clearAllMocks()
    const authErr = new ModelClientError('unauthorized', { category: 'auth', retryable: false })
    mockChatComplete.mockRejectedValueOnce(authErr)
    await expect(
      callDreamChat(
        {
          baseUrl: 'http://127.0.0.1:18999/v1',
          model: 'm',
          apiKey: null,
          reasoningEffort: 'xhigh',
        },
        [{ role: 'user', content: 'x' }],
        { task: 'standard' },
      ),
    ).rejects.toBe(authErr)
    expect(mockChatComplete).toHaveBeenCalledTimes(1)

    // 3. subcallBudget 已达上限时不降档
    vi.clearAllMocks()
    mockChatComplete.mockRejectedValueOnce(lenErr)
    await expect(
      callDreamChat(
        {
          baseUrl: 'http://127.0.0.1:18999/v1',
          model: 'm',
          apiKey: null,
          reasoningEffort: 'xhigh',
        },
        [{ role: 'user', content: 'x' }],
        { task: 'standard', subcallBudget: { used: 3, max: 3 } },
      ),
    ).rejects.toBe(lenErr)
    expect(mockChatComplete).toHaveBeenCalledTimes(1)

    // 4. guard 已熔断或 signal 已中止时不降档
    vi.clearAllMocks()
    const guard = new BatchResilienceGuard(10)
    guard.recordFailure(authErr)
    mockChatComplete.mockRejectedValueOnce(lenErr)
    await expect(
      callDreamChat(
        {
          baseUrl: 'http://127.0.0.1:18999/v1',
          model: 'm',
          apiKey: null,
          reasoningEffort: 'high',
        },
        [{ role: 'user', content: 'x' }],
        { task: 'tidy', guard },
      ),
    ).rejects.toBe(lenErr)
    expect(mockChatComplete).toHaveBeenCalledTimes(1)
  })
})
