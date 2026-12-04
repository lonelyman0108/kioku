import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'

import { countToolCallsInRequest } from '../../routes/mcp'
import type { AppEnv } from '../env'
import { createLogger, parseLogLevel, recordMcpToolResult, requestLogger } from '../logger'

describe('http/logger', () => {
  it('parseLogLevel validates values and localizes invalid input errors', () => {
    expect(parseLogLevel(undefined)).toBe('info')
    expect(parseLogLevel('')).toBe('info')
    expect(parseLogLevel('  DEBUG ')).toBe('debug')
    expect(parseLogLevel('silent')).toBe('silent')
    expect(() => parseLogLevel('verbose', 'en')).toThrow(/KIOKU_LOG_LEVEL/)
    expect(() => parseLogLevel('trace', 'zh-CN')).toThrow(/KIOKU_LOG_LEVEL/)
  })

  it('respects silent, info noise filtering, and always-on audit channel', () => {
    const silentLines: string[] = []
    const silentLogger = createLogger({ level: 'silent', write: (l) => silentLines.push(l) })
    silentLogger.http({
      reqId: 'r1',
      method: 'GET',
      path: '/v1/whoami',
      status: 500,
      ms: 5,
      ip: '127.0.0.1',
      actor: 'anonymous',
    })
    silentLogger.audit({ action: 'credential.resolve', outcome: 'ok' })
    expect(silentLines).toHaveLength(0)

    const warnLines: string[] = []
    const warnLogger = createLogger({ level: 'warn', write: (l) => warnLines.push(l) })
    warnLogger.http({
      reqId: 'r2',
      method: 'GET',
      path: '/v1/whoami',
      status: 200,
      ms: 10,
      ip: '127.0.0.1',
      actor: 'key:kioku_abc',
    })
    warnLogger.audit({ action: 'credential.resolve', outcome: 'ok', reqId: 'r2' })
    expect(warnLines).toHaveLength(1)
    expect(JSON.parse(warnLines[0]!)).toMatchObject({
      kind: 'audit',
      action: 'credential.resolve',
      outcome: 'ok',
      reqId: 'r2',
    })

    const infoLines: string[] = []
    const infoLogger = createLogger({ level: 'info', write: (l) => infoLines.push(l) })
    // 正常健康检查、静态资源、轮询在 info 级别静默
    infoLogger.http({
      reqId: 'q1',
      method: 'GET',
      path: '/v1/health',
      status: 200,
      ms: 2,
      ip: null,
      actor: 'anonymous',
    })
    infoLogger.http({
      reqId: 'q2',
      method: 'GET',
      path: '/assets/app.js',
      status: 200,
      ms: 2,
      ip: null,
      actor: 'anonymous',
    })
    infoLogger.http({
      reqId: 'q3',
      method: 'GET',
      path: '/v1/console/inbox',
      status: 200,
      ms: 4,
      ip: null,
      actor: 'console:s1',
    })
    infoLogger.http({
      reqId: 'q4',
      method: 'POST',
      path: '/v1/device/token',
      status: 200,
      ms: 3,
      ip: null,
      actor: 'anonymous',
      skippedReason: 'device_pending',
    })
    expect(infoLines).toHaveLength(0)

    // 异常或慢请求即使在静默路径也会放行并升格 warn/error
    infoLogger.http({
      reqId: 'q5',
      method: 'GET',
      path: '/v1/health',
      status: 503,
      ms: 2,
      ip: null,
      actor: 'anonymous',
    })
    infoLogger.http({
      reqId: 'q6',
      method: 'GET',
      path: '/v1/console/inbox',
      status: 200,
      ms: 1200,
      ip: null,
      actor: 'console:s1',
    })
    expect(infoLines).toHaveLength(2)
    expect(JSON.parse(infoLines[0]!)).toMatchObject({ level: 'error', status: 503 })
    expect(JSON.parse(infoLines[1]!)).toMatchObject({ level: 'warn', slow: true })
  })

  it('recordMcpToolResult keeps sticky mcpIsError across batch calls and outputs single-line JSON', async () => {
    const lines: string[] = []
    const logger = createLogger({ level: 'info', write: (l) => lines.push(l) })
    const app = new Hono<AppEnv>()
    app.use('*', requestLogger(logger, 0))
    app.post('/v1/mcp', (c) => {
      recordMcpToolResult(c, { tool: 'kioku_create', isError: true, errorStatus: 403 })
      recordMcpToolResult(c, { tool: 'kioku_get', isError: false })
      return c.json({ ok: true }, 200)
    })

    const res = await app.request('http://127.0.0.1/v1/mcp?secretQuery=shouldNotAppear', {
      method: 'POST',
    })
    expect(res.status).toBe(200)
    expect(lines).toHaveLength(1)
    expect(lines[0]).not.toContain('\n')
    expect(lines[0]).not.toContain('shouldNotAppear')
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>
    expect(parsed).toMatchObject({
      kind: 'access',
      level: 'warn',
      path: '/v1/mcp',
      status: 200,
      mcpTool: 'kioku_create',
      mcpTools: ['kioku_create', 'kioku_get'],
      mcpIsError: true,
      mcpErrorStatus: 403,
    })
  })

  it('redacts secrets in path/targetId and logs 500 on non-Error throw', async () => {
    const lines: string[] = []
    const logger = createLogger({ level: 'info', write: (l) => lines.push(l) })
    const fakeKey = 'kioku_AbCdEf123456_SecretPath0123456789'
    logger.http({
      reqId: 's1',
      method: 'GET',
      path: `/v1/console/entries/${fakeKey}`,
      status: 404,
      ms: 2,
      ip: null,
      actor: 'anonymous',
    })
    logger.audit({
      action: 'credential.resolve',
      outcome: 'error',
      targetId: fakeKey,
    })
    logger.audit({
      action: 'credential.resolve',
      outcome: 'ok',
      targetId: 'kioku_postgres',
    })
    logger.audit({
      action: 'credential.resolve',
      outcome: 'ok',
      targetId: 'sk-openai-production',
    })
    expect(lines.join('\n')).not.toContain(fakeKey)
    expect(JSON.parse(lines[2]!)).toMatchObject({ targetId: 'kioku_postgres' })
    expect(JSON.parse(lines[3]!)).toMatchObject({ targetId: 'sk-openai-production' })

    const app = new Hono<AppEnv>()
    app.use('*', requestLogger(logger, 0))
    app.get('/v1/boom', () => {
      throw 'non-error-string'
    })
    await expect(app.request('http://127.0.0.1/v1/boom')).rejects.toBe('non-error-string')
    const boomLine = JSON.parse(lines.at(-1)!) as Record<string, unknown>
    expect(boomLine).toMatchObject({ path: '/v1/boom', status: 500, level: 'error' })
  })

  it('countToolCallsInRequest bounds inspection for >64KB and chunked MCP payloads', async () => {
    const smallBatch = JSON.stringify([
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'kioku_boot', arguments: {} },
      },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'kioku_get', arguments: {} } },
    ])
    const smallBytes = new TextEncoder().encode(smallBatch)
    const smallChunkedReq = new Request('http://127.0.0.1/v1/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(smallBytes.subarray(0, 40))
          controller.enqueue(smallBytes.subarray(40))
          controller.close()
        },
      }),
      duplex: 'half',
    } as RequestInit)
    expect(await countToolCallsInRequest(smallChunkedReq)).toBe(2)
    expect(await smallChunkedReq.text()).toBe(smallBatch)

    // Content-Type 按 RFC 9110 大小写不敏感匹配
    const mixedCaseHeaderReq = new Request('http://127.0.0.1/v1/mcp', {
      method: 'POST',
      headers: { 'content-type': 'Application/JSON; charset=UTF-8' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'kioku_create', arguments: { content: 'try' } },
      }),
    })
    expect(await countToolCallsInRequest(mixedCaseHeaderReq)).toBe(1)

    const largeBatch = JSON.stringify([
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'kioku_boot', arguments: {} },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'kioku_create', arguments: { content: 'p'.repeat(70 * 1024) } },
      },
    ])
    const largeWithLengthReq = new Request('http://127.0.0.1/v1/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(largeBatch, 'utf8')),
      },
      body: largeBatch,
    })
    expect(await countToolCallsInRequest(largeWithLengthReq)).toBe(Number.POSITIVE_INFINITY)
    expect(await largeWithLengthReq.text()).toBe(largeBatch)

    const largeBytes = new TextEncoder().encode(largeBatch)
    const largeChunkedReq = new Request('http://127.0.0.1/v1/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          const step = 8 * 1024
          for (let offset = 0; offset < largeBytes.byteLength; offset += step) {
            controller.enqueue(largeBytes.subarray(offset, offset + step))
          }
          controller.close()
        },
      }),
      duplex: 'half',
    } as RequestInit)
    expect(largeChunkedReq.headers.get('content-length')).toBeNull()
    expect(await countToolCallsInRequest(largeChunkedReq)).toBe(Number.POSITIVE_INFINITY)
    expect(await largeChunkedReq.text()).toBe(largeBatch)
  })
})
