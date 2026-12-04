import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'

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
    logger.http({
      reqId: 's1',
      method: 'GET',
      path: '/v1/console/entries/kioku_secretpath12345',
      status: 404,
      ms: 2,
      ip: null,
      actor: 'anonymous',
    })
    logger.audit({
      action: 'credential.resolve',
      outcome: 'error',
      targetId: 'kioku_secretpath12345',
    })
    expect(lines.join('\n')).not.toContain('kioku_secretpath12345')

    const app = new Hono<AppEnv>()
    app.use('*', requestLogger(logger, 0))
    app.get('/v1/boom', () => {
      throw 'non-error-string'
    })
    await expect(app.request('http://127.0.0.1/v1/boom')).rejects.toBe('non-error-string')
    const boomLine = JSON.parse(lines.at(-1)!) as Record<string, unknown>
    expect(boomLine).toMatchObject({ path: '/v1/boom', status: 500, level: 'error' })
  })
})
