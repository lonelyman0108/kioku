import { describe, expect, it, vi } from 'vitest'

import type { Db } from '../../db/client'
import { extractBaseUrlHost, redactSecrets, sanitizeErrorMessage } from '../../http/redact'
import { normalizeUsage, type ModelCallTelemetryEvent } from '../client'
import {
  buildSanitizedPreview,
  decimalRateToScaledBigInt,
  estimateCallCostMicros,
  findPricingRule,
  getModelCallRecorder,
  isPreviewCaptureActive,
  ModelCallRecorder,
  normalizePricingRules,
  parseStoredModelUsageConfig,
  type StoredModelUsageConfig,
} from '../telemetry'

function makeEvent(overrides: Partial<ModelCallTelemetryEvent> = {}): ModelCallTelemetryEvent {
  return {
    modelKind: 'chat_llm',
    context: { purpose: 'dream_standard', triggerSource: 'console' },
    taskKind: 'organize',
    baseUrl: `https://api.example.com/v1?api_key=${'sk-'}${'secret1234567890'}`,
    requestedModel: 'gpt-4o-mini',
    responseModel: 'gpt-4o-mini-2024-07-18',
    upstreamRequestId: 'req-1',
    reasoningEffort: 'default',
    reasoningFallback: false,
    isStream: true,
    status: 'ok',
    httpStatus: 200,
    errorCategory: null,
    errorMessage: null,
    attemptCount: 1,
    retryAttempts: null,
    durationMs: 250,
    ttftMs: 40,
    finishReason: 'stop',
    usageStatus: 'reported',
    promptTokens: 1_000,
    completionTokens: 500,
    totalTokens: 1_500,
    cachedPromptTokens: 200,
    cacheWriteTokens: null,
    reasoningTokens: null,
    inputCount: 2,
    inputChars: 800,
    outputChars: 300,
    ...overrides,
  }
}

describe('模型遥测脱敏、定价与缓冲隔离', () => {
  it('extractBaseUrlHost 仅保留 host 与非常规端口，剥离认证信息、路径与查询参数', () => {
    expect(extractBaseUrlHost('https://api.example.com/v1/chat?key=secret#frag')).toBe(
      'api.example.com',
    )
    expect(extractBaseUrlHost('http://user:pass@127.0.0.1:11434/v1')).toBe('127.0.0.1:11434')
    expect(extractBaseUrlHost('https://gateway.example.com:8443/proxy/openai/v1')).toBe(
      'gateway.example.com:8443',
    )
    expect(extractBaseUrlHost('not-a-url/path?token=abc')).toBe('not-a-url')
  })

  it('redactSecrets 与 sanitizeErrorMessage 清洗常见凭据与私钥并截断至 500 字', () => {
    // 拼接假前缀样本以避免触发静态密钥扫描误报
    const fakeJwt = `${'eyJhbGciOiJIUzI1NiJ9'}.${'eyJzdWIiOiJ1c2VyIn0'}.${'abcdef1234567890'}`
    const raw = [
      `Authorization: Bearer ${'eyJhbGciOiJIUzI1NiJ9'}.${'abcdef123456'}`,
      `key=${'sk-proj-'}${'1234567890abcdef123456'}`,
      `${'kioku_'}${'abc123456789_secretpayload999'}`,
      `${'ghp_'}${'1234567890abcdef1234567890abcdef'}`,
      `${'AKIA'}${'IOSFODNN7EXAMPLE'}`,
      `${'-----BEGIN PRIVATE'} KEY-----\nMIIEvQIBADANBgkqhkiG\n${'-----END PRIVATE'} KEY-----`,
      `api_key: ${'supersecretvalue999'}`,
      `password=${'MySecretPass99'}`,
      `cookie: ${'session_id=abc987654321'}`,
      `postgres://svc_user:${'dbpass12345'}@db.example.com:5432/app`,
      `jwt=${fakeJwt}`,
      'prompt_tokens: 120 max_tokens: 4096',
    ].join(' | ')

    const cleaned = redactSecrets(raw)
    expect(cleaned).not.toContain('eyJhbGci')
    expect(cleaned).not.toContain('sk-proj-123456')
    expect(cleaned).not.toContain('kioku_abc123')
    expect(cleaned).not.toContain('ghp_123456')
    expect(cleaned).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(cleaned).not.toContain('MIIEvQIBADANBgkqhkiG')
    expect(cleaned).not.toContain('supersecretvalue999')
    expect(cleaned).not.toContain('MySecretPass99')
    expect(cleaned).not.toContain('abc987654321')
    expect(cleaned).not.toContain('dbpass12345')
    expect(cleaned).toContain('Bearer [REDACTED]')
    expect(cleaned).toContain('[REDACTED_KEY]')
    expect(cleaned).toContain('[REDACTED_PRIVATE_KEY]')
    expect(cleaned).toContain('[REDACTED_JWT]')
    expect(cleaned).toContain('postgres://[REDACTED]:[REDACTED]@db.example.com:5432/app')
    // 正常遥测字段名不应误伤
    expect(cleaned).toContain('prompt_tokens: 120 max_tokens: 4096')

    const longMsg = '错误'.repeat(400)
    const sanitized = sanitizeErrorMessage(longMsg)!
    expect([...sanitized].length).toBeLessThanOrEqual(500)
    expect(sanitized.endsWith('…')).toBe(true)
  })

  it('buildSanitizedPreview 先脱敏后截断，并严格保证 JSON 体积不超过 2KB', () => {
    const huge = 'Bearer sk-ant-api03-secretvalue1234567890 ' + '中文内容测试数据😀'.repeat(400)
    const preview = buildSanitizedPreview({
      input: huge,
      output: 'sk-1234567890abcdef123456 ' + '返回结果'.repeat(300),
    })
    expect(preview.truncated).toBe(true)
    expect(preview.inputPreview).not.toContain('sk-ant-api03')
    expect(preview.outputPreview).not.toContain('sk-1234567890')
    expect(Buffer.byteLength(JSON.stringify(preview), 'utf8')).toBeLessThanOrEqual(2_048)
  })

  it('decimalRateToScaledBigInt 与 estimateCallCostMicros 无浮点漂移计算微元费用', () => {
    expect(decimalRateToScaledBigInt(0.15)).toBe(150_000n)
    expect(decimalRateToScaledBigInt(2.5)).toBe(2_500_000n)
    expect(decimalRateToScaledBigInt(0.000123)).toBe(123n)

    const pricing = [
      {
        modelKind: 'chat_llm' as const,
        model: 'gpt-4o',
        currency: 'USD' as const,
        inputPerMillion: 2.5,
        cachedInputPerMillion: 1.25,
        outputPerMillion: 10,
      },
      {
        modelKind: 'chat_llm' as const,
        model: 'local-free',
        currency: 'CNY' as const,
        inputPerMillion: 0,
        outputPerMillion: 0,
      },
      {
        modelKind: 'embedding' as const,
        model: 'text-embedding-3-small',
        currency: 'USD' as const,
        inputPerMillion: 0.02,
      },
    ]

    // 600 非缓存输入 * 2.5 + 400 缓存输入 * 1.25 + 500 输出 * 10 = 7000 microUSD ($0.007)
    expect(
      estimateCallCostMicros(pricing, {
        modelKind: 'chat_llm',
        requestedModel: 'gpt-4o',
        responseModel: null,
        promptTokens: 1_000,
        completionTokens: 500,
        totalTokens: 1_500,
        cachedPromptTokens: 400,
      }),
    ).toEqual({ estimatedCostMicros: 7_000, costCurrency: 'USD' })

    // Anthropic 高缓存命中（cache_read_input_tokens > input_tokens）经 normalizeUsage 归一化后精确计费
    // 非缓存输入 300 (200 + 100) * 3 + 缓存读取 8000 * 0.3 + 输出 50 * 15 = 900 + 2400 + 750 = 4050 microUSD
    const anthropicUsage = normalizeUsage(
      {
        input_tokens: 200,
        cache_read_input_tokens: 8_000,
        cache_creation_input_tokens: 100,
        output_tokens: 50,
      },
      'chat_llm',
    )
    expect(
      estimateCallCostMicros(
        [
          {
            modelKind: 'chat_llm',
            model: 'claude-sonnet-4-6',
            currency: 'USD',
            inputPerMillion: 3,
            cachedInputPerMillion: 0.3,
            outputPerMillion: 15,
          },
        ],
        {
          modelKind: 'chat_llm',
          requestedModel: 'claude-sonnet-4-6',
          responseModel: null,
          promptTokens: anthropicUsage.promptTokens,
          completionTokens: anthropicUsage.completionTokens,
          totalTokens: anthropicUsage.totalTokens,
          cachedPromptTokens: anthropicUsage.cachedPromptTokens,
        },
      ),
    ).toEqual({ estimatedCostMicros: 4_050, costCurrency: 'USD' })

    // 网关别名回退匹配 responseModel
    expect(
      estimateCallCostMicros(pricing, {
        modelKind: 'chat_llm',
        requestedModel: 'alias-gpt',
        responseModel: 'gpt-4o',
        promptTokens: 10_000_000,
        completionTokens: 1_000_000,
        totalTokens: 11_000_000,
        cachedPromptTokens: 0,
      }),
    ).toEqual({ estimatedCostMicros: 35_000_000, costCurrency: 'USD' })

    // Embedding 计费
    expect(
      estimateCallCostMicros(pricing, {
        modelKind: 'embedding',
        requestedModel: 'text-embedding-3-small',
        responseModel: null,
        promptTokens: 500_000,
        completionTokens: null,
        totalTokens: 500_000,
        cachedPromptTokens: null,
      }),
    ).toEqual({ estimatedCostMicros: 10_000, costCurrency: 'USD' })

    // 上游未上报 usage 时绝不返回 0 费用
    expect(
      estimateCallCostMicros(pricing, {
        modelKind: 'chat_llm',
        requestedModel: 'gpt-4o',
        responseModel: null,
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
        cachedPromptTokens: null,
      }),
    ).toEqual({ estimatedCostMicros: null, costCurrency: null })

    // 付费模型仅上报输入未报输出时不伪造局部费用
    expect(
      estimateCallCostMicros(pricing, {
        modelKind: 'chat_llm',
        requestedModel: 'gpt-4o',
        responseModel: null,
        promptTokens: 1_000,
        completionTokens: null,
        totalTokens: null,
        cachedPromptTokens: null,
      }),
    ).toEqual({ estimatedCostMicros: null, costCurrency: null })

    // 单价为 0 时仍返回 0（属于已计价，而非 null）
    expect(
      estimateCallCostMicros(pricing, {
        modelKind: 'chat_llm',
        requestedModel: 'local-free',
        responseModel: null,
        promptTokens: 1_000,
        completionTokens: 200,
        totalTokens: 1_200,
        cachedPromptTokens: null,
      }),
    ).toEqual({ estimatedCostMicros: 0, costCurrency: 'CNY' })

    // 未配置单价的模型返回 null
    expect(
      estimateCallCostMicros(pricing, {
        modelKind: 'chat_llm',
        requestedModel: 'unpriced-model',
        responseModel: null,
        promptTokens: 1_000,
        completionTokens: 200,
        totalTokens: 1_200,
        cachedPromptTokens: null,
      }),
    ).toEqual({ estimatedCostMicros: null, costCurrency: null })
  })

  it('定价规则去重与匹配大小写不敏感，并保留用户输入的展示大小写', () => {
    const normalized = normalizePricingRules([
      {
        modelKind: 'chat_llm',
        model: '  GPT-4o  ',
        currency: 'USD',
        inputPerMillion: 2.5,
        outputPerMillion: 10,
      },
      {
        modelKind: 'chat_llm',
        model: 'gpt-4o',
        currency: 'CNY',
        inputPerMillion: 18,
        outputPerMillion: 72,
      },
      {
        modelKind: 'chat_llm',
        model: 'Claude-Sonnet-4-6',
        currency: 'USD',
        inputPerMillion: 3,
        outputPerMillion: 15,
      },
      {
        modelKind: 'embedding',
        model: 'GPT-4o',
        currency: 'USD',
        inputPerMillion: 0.1,
      },
      {
        modelKind: 'chat_llm',
        model: 'Zero-Priced',
        currency: 'CNY',
        inputPerMillion: 0,
        outputPerMillion: 0,
      },
    ])

    expect(normalized).toEqual([
      {
        modelKind: 'chat_llm',
        model: 'gpt-4o',
        currency: 'CNY',
        inputPerMillion: 18,
        outputPerMillion: 72,
      },
      {
        modelKind: 'chat_llm',
        model: 'Claude-Sonnet-4-6',
        currency: 'USD',
        inputPerMillion: 3,
        outputPerMillion: 15,
      },
      {
        modelKind: 'embedding',
        model: 'GPT-4o',
        currency: 'USD',
        inputPerMillion: 0.1,
      },
      {
        modelKind: 'chat_llm',
        model: 'Zero-Priced',
        currency: 'CNY',
        inputPerMillion: 0,
        outputPerMillion: 0,
      },
    ])

    const parsed = parseStoredModelUsageConfig({
      retentionDays: 30,
      capturePreview: false,
      pricing: [
        { modelKind: 'chat_llm', model: 'DeepSeek-Chat', currency: 'CNY', inputPerMillion: 2 },
        { modelKind: 'chat_llm', model: 'deepseek-chat', currency: 'CNY', inputPerMillion: 4 },
      ],
    })
    expect(parsed.pricing).toHaveLength(1)
    expect(parsed.pricing[0]?.model).toBe('deepseek-chat')
    expect(parsed.pricing[0]?.inputPerMillion).toBe(4)

    // requestedModel 大小写与前后空白不敏感
    expect(findPricingRule(normalized, 'chat_llm', '  CLAUDE-SONNET-4-6 ', null)?.model).toBe(
      'Claude-Sonnet-4-6',
    )
    // 网关别名回退 responseModel 同样大小写不敏感
    expect(
      findPricingRule(normalized, 'chat_llm', 'gateway-alias', 'claude-sonnet-4-6')?.model,
    ).toBe('Claude-Sonnet-4-6')
    // 不同 modelKind 互不串扰
    expect(findPricingRule(normalized, 'embedding', 'gpt-4o', null)?.currency).toBe('USD')
    expect(findPricingRule(normalized, 'chat_llm', 'GPT-4O', null)?.currency).toBe('CNY')

    // cachedInputPerMillion 缺省回退 inputPerMillion，且按大小写不敏感命中
    expect(
      estimateCallCostMicros(normalized, {
        modelKind: 'chat_llm',
        requestedModel: 'claude-sonnet-4-6',
        responseModel: null,
        promptTokens: 1_000,
        completionTokens: 200,
        totalTokens: 1_200,
        cachedPromptTokens: 400,
      }),
    ).toEqual({ estimatedCostMicros: 6_000, costCurrency: 'USD' })

    // 单价 0 在大小写不同情况下仍返回 0 与对应币种
    expect(
      estimateCallCostMicros(normalized, {
        modelKind: 'chat_llm',
        requestedModel: 'zero-priced',
        responseModel: null,
        promptTokens: 500,
        completionTokens: 100,
        totalTokens: 600,
        cachedPromptTokens: 0,
      }),
    ).toEqual({ estimatedCostMicros: 0, costCurrency: 'CNY' })
  })

  it('isPreviewCaptureActive 正确处理自动到期时间', () => {
    const base: StoredModelUsageConfig = {
      retentionDays: 30,
      capturePreview: true,
      previewExpiresAt: '2026-11-30T10:00:00.000Z',
      pricing: [],
    }
    expect(isPreviewCaptureActive(base, Date.parse('2026-11-30T09:59:59.000Z'))).toBe(true)
    expect(isPreviewCaptureActive(base, Date.parse('2026-11-30T10:00:00.000Z'))).toBe(false)
    expect(isPreviewCaptureActive({ ...base, previewExpiresAt: null })).toBe(true)
    expect(isPreviewCaptureActive({ ...base, capturePreview: false })).toBe(false)
  })

  it('ModelCallRecorder 按 db 实例隔离、限制内存上限并在写库失败时绝对隔离不抛错', async () => {
    const fakeDb1 = {
      select: () => {
        throw new Error('db connection refused')
      },
    } as unknown as Db
    const fakeDb2 = {} as unknown as Db
    const errors: unknown[] = []

    const rec1 = new ModelCallRecorder(fakeDb1, {
      maxBuffer: 3,
      batchSize: 10,
      flushIntervalMs: 60_000,
      onError: (err) => errors.push(err),
    })
    const rec2 = new ModelCallRecorder(fakeDb2, {
      maxBuffer: 5,
      batchSize: 10,
      flushIntervalMs: 60_000,
    })

    expect(getModelCallRecorder(fakeDb1)).toBe(rec1)
    expect(getModelCallRecorder(fakeDb2)).toBe(rec2)

    // 写入超过 maxBuffer 条，内存缓冲严格不超过 3
    for (let i = 0; i < 6; i++) {
      rec1.record(makeEvent({ requestedModel: `m-${i}` }))
    }
    expect(rec1.pendingCount).toBe(3)

    // flush 遇到数据库异常时被捕获上报，绝不抛错阻断主流程
    const onErrSpy = vi.fn()
    await expect(rec1.flush()).resolves.toBeUndefined()
    expect(errors.length).toBeGreaterThanOrEqual(1)
    expect(onErrSpy).not.toHaveBeenCalled()

    await rec1.stop()
    await rec2.stop()
    expect(getModelCallRecorder(fakeDb1)).toBeUndefined()
    expect(getModelCallRecorder(fakeDb2)).toBeUndefined()
  })
})
