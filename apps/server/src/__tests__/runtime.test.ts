import { DrizzleQueryError } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createApp } from '../app'
import type { Config } from '../config'
import { MasterKeyError } from '../crypto/rotation'
import {
  invalidUrlCheck,
  isRuntimeDbTransientError,
  probeDatabase,
  problemsOf,
  summarize,
} from '../db/probe'
import { startRuntime, type Runtime } from '../runtime'
import { StartupError, type Service } from '../service'

function baseConfig(database: Config['database']): Config {
  return {
    port: 18920,
    database,
    dataDir: '/tmp/kioku-runtime-test',
    setupCode: 'ABCD-EFGH-JKLM-NPQR',
    migrationsFolder: '/tmp/kioku-migrations',
    cookieSecure: false,
    masterKey: null,
    trustedProxies: 0,
    logLevel: 'silent',
    webDir: '/tmp/kioku-nonexistent-web',
  }
}

function fakeService(accountsCount: number): Service {
  return {
    app: {
      fetch: () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    } as unknown as Service['app'],
    database: {
      db: {} as Service['database']['db'],
      url: 'postgres://kioku:pass@127.0.0.1:5432/kioku',
      close: async () => {},
    },
    jobs: {
      stop: async () => {},
    } as unknown as Service['jobs'],
    modelCallRecorder: {
      stop: async () => {},
    } as unknown as Service['modelCallRecorder'],
    accounts: async () => accountsCount,
  }
}

const runtimes: Runtime[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  while (runtimes.length) {
    await runtimes.pop()!.stop()
  }
})

describe('数据库探针与只读诊断启动状态机', () => {
  it('畸形连接串不抛未捕获异常，返回 invalid_url 且 summarize 为 null', async () => {
    const check = await probeDatabase('postgres://kioku:p@ss@127.0.0.1:5432/kioku', '/tmp')
    expect(check).toEqual(invalidUrlCheck())
    expect(summarize('postgres://kioku:p@ss@127.0.0.1:5432/kioku')).toBeNull()
  })

  it('缺乏建表或建模式权限时 problemsOf 返回 insufficient_write_privilege', () => {
    const problems = problemsOf({
      role: { name: 'kioku', superuser: false },
      extensions: [
        { name: 'vector', state: 'installed' },
        { name: 'zhparser', state: 'installed' },
      ],
      existing: 'empty',
      accounts: null,
      unrelatedTables: 0,
      writable: false,
    })
    expect(problems).toEqual([{ code: 'insufficient_write_privilege' }])
  })

  it('扩展缺失或缺少写权限时进入只读诊断态 failed，不生成初始化码，在线修好后重检热恢复', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let fixed = false
    const runtime = await startRuntime(
      baseConfig({
        url: 'postgres://kioku:pass@127.0.0.1:5432/kioku',
        source: 'env',
      }),
      {
        log: () => {},
        recheckCooldownMs: 0,
        probe: async () =>
          fixed
            ? {
                failure: null,
                role: { name: 'kioku', superuser: false },
                extensions: [
                  { name: 'vector', state: 'installed' },
                  { name: 'zhparser', state: 'installed' },
                ],
                existing: 'empty',
                accounts: null,
                unrelatedTables: 0,
                writable: true,
                problems: [],
                ready: true,
              }
            : {
                failure: null,
                role: { name: 'kioku', superuser: false },
                extensions: [
                  { name: 'vector', state: 'available' },
                  { name: 'zhparser', state: 'installed' },
                ],
                existing: 'empty',
                accounts: null,
                unrelatedTables: 0,
                writable: false,
                problems: [
                  { code: 'extension_not_installed', extension: 'vector' },
                  { code: 'insufficient_write_privilege' },
                ],
                ready: false,
              },
        start: async () => fakeService(0),
      },
    )
    runtimes.push(runtime)

    expect(runtime.state()).toBe('failed')
    expect(runtime.gate.isOpen).toBe(false)

    const healthRes = await runtime.fetch(new Request('http://127.0.0.1/v1/health'))
    expect(healthRes.status).toBe(503)
    expect(await healthRes.json()).toMatchObject({ status: 'unavailable', database: 'failed' })

    const statusRes = await runtime.fetch(new Request('http://127.0.0.1/v1/setup/status'))
    expect(statusRes.status).toBe(200)
    const statusJson = (await statusRes.json()) as {
      needsSetup: boolean
      database: { state: string; check: { writable: boolean; problems: { code: string }[] } }
    }
    expect(statusJson.needsSetup).toBe(false)
    expect(statusJson.database.state).toBe('failed')
    expect(statusJson.database.check.writable).toBe(false)
    expect(statusJson.database.check.problems.map((p) => p.code)).toEqual([
      'extension_not_installed',
      'insufficient_write_privilege',
    ])

    const apiRes = await runtime.fetch(new Request('http://127.0.0.1/v1/console/entries'))
    expect(apiRes.status).toBe(503)

    fixed = true
    const retryRes = await runtime.fetch(
      new Request('http://127.0.0.1/v1/setup/database/retry', { method: 'POST' }),
    )
    expect(retryRes.status).toBe(200)
    const retryJson = (await retryRes.json()) as {
      needsSetup: boolean
      database: { state: string }
    }
    expect(retryJson.database.state).toBe('ready')
    expect(retryJson.needsSetup).toBe(true)
    expect(runtime.state()).toBe('ready')
    expect(runtime.gate.isOpen).toBe(true)
  })

  it('主密钥校验失败进入只读诊断态并标注 startupProblem，不泄露密文明细', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const runtime = await startRuntime(
      baseConfig({
        url: 'postgres://kioku:pass@127.0.0.1:5432/kioku',
        source: 'env',
      }),
      {
        log: () => {},
        probe: async () => ({
          failure: null,
          role: { name: 'kioku', superuser: false },
          extensions: [
            { name: 'vector', state: 'installed' },
            { name: 'zhparser', state: 'installed' },
          ],
          existing: 'kioku',
          accounts: 1,
          unrelatedTables: 0,
          writable: true,
          problems: [],
          ready: true,
        }),
        start: async () => {
          throw new StartupError('master_key', new MasterKeyError('mismatch', 'cannot decrypt'))
        },
      },
    )
    runtimes.push(runtime)

    expect(runtime.state()).toBe('failed')
    expect(runtime.gate.isOpen).toBe(false)

    const statusRes = await runtime.fetch(new Request('http://127.0.0.1/v1/setup/status'))
    const body = (await statusRes.json()) as {
      database: { state: string; startupProblem: string; check: { existing: string } }
    }
    expect(body.database.state).toBe('failed')
    expect(body.database.startupProblem).toBe('master_key_mismatch')
    expect(body.database.check.existing).toBe('kioku')
  })

  it('并发手动重新检查复用单飞探测且不重复启动服务', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let probeCalls = 0
    let startCalls = 0
    let releaseSecondProbe!: () => void
    const secondProbeGate = new Promise<void>((resolve) => {
      releaseSecondProbe = resolve
    })

    const runtime = await startRuntime(
      baseConfig({
        url: 'postgres://kioku:pass@127.0.0.1:5432/kioku',
        source: 'env',
      }),
      {
        log: () => {},
        recheckCooldownMs: 0,
        probe: async () => {
          probeCalls += 1
          if (probeCalls === 1) {
            return {
              failure: null,
              role: { name: 'kioku', superuser: false },
              extensions: [
                { name: 'vector', state: 'available' },
                { name: 'zhparser', state: 'installed' },
              ],
              existing: 'empty',
              accounts: null,
              unrelatedTables: 0,
              writable: true,
              problems: [{ code: 'extension_not_installed', extension: 'vector' }],
              ready: false,
            }
          }
          await secondProbeGate
          return {
            failure: null,
            role: { name: 'kioku', superuser: false },
            extensions: [
              { name: 'vector', state: 'installed' },
              { name: 'zhparser', state: 'installed' },
            ],
            existing: 'empty',
            accounts: null,
            unrelatedTables: 0,
            writable: true,
            problems: [],
            ready: true,
          }
        },
        start: async () => {
          startCalls += 1
          return fakeService(1)
        },
      },
    )
    runtimes.push(runtime)
    expect(runtime.state()).toBe('failed')

    const req1 = runtime.fetch(
      new Request('http://127.0.0.1/v1/setup/database/retry', { method: 'POST' }),
    )
    const req2 = runtime.fetch(
      new Request('http://127.0.0.1/v1/setup/database/retry', { method: 'POST' }),
    )
    releaseSecondProbe()
    const [res1, res2] = await Promise.all([req1, req2])
    expect(res1.status).toBe(200)
    expect(res2.status).toBe(200)
    expect(probeCalls).toBe(2)
    expect(startCalls).toBe(1)
    expect(runtime.state()).toBe('ready')
  })

  it('慢速探测结束后才开始计算冷却，防止超时期间绕过重检节流', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let probeCalls = 0
    const failedResult = {
      failure: null,
      role: { name: 'kioku', superuser: false },
      extensions: [
        { name: 'vector' as const, state: 'available' as const },
        { name: 'zhparser' as const, state: 'installed' as const },
      ],
      existing: 'empty' as const,
      accounts: null,
      unrelatedTables: 0,
      writable: true,
      problems: [{ code: 'extension_not_installed' as const, extension: 'vector' as const }],
      ready: false,
    }
    const runtime = await startRuntime(
      baseConfig({
        url: 'postgres://kioku:pass@127.0.0.1:5432/kioku',
        source: 'env',
      }),
      {
        log: () => {},
        recheckCooldownMs: 60,
        probe: async () => {
          probeCalls += 1
          if (probeCalls === 2) {
            await new Promise((resolve) => setTimeout(resolve, 80))
          }
          return failedResult
        },
        start: async () => fakeService(1),
      },
    )
    runtimes.push(runtime)
    expect(probeCalls).toBe(1)

    await runtime.fetch(new Request('http://127.0.0.1/v1/setup/database/retry', { method: 'POST' }))
    expect(probeCalls).toBe(2)

    // 紧接着立即再次调用，即使上一次探测耗时 80ms > 60ms，也仍应命中结束后的冷却期
    await runtime.fetch(new Request('http://127.0.0.1/v1/setup/database/retry', { method: 'POST' }))
    expect(probeCalls).toBe(2)
  })

  it('运行中遇到瞬时数据库断线返回 HTTP 503，上游 HTTP 网络错误与未知错误仍返回 500', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(
      isRuntimeDbTransientError(
        new DrizzleQueryError(
          'select 1',
          [],
          Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
        ),
      ),
    ).toBe(true)
    expect(
      isRuntimeDbTransientError(
        new TypeError('fetch failed', {
          cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
        }),
      ),
    ).toBe(false)

    const makeBrokenDb = (makeError: () => Error) => {
      const query = () => {
        const exec = () => Promise.reject(makeError())
        const chain: Record<string, unknown> = {
          where: () => chain,
          limit: () => exec(),
          then: (onFulfilled?: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
            exec().then(onFulfilled, onRejected),
        }
        return chain
      }
      return {
        select: () => ({
          from: () => query(),
        }),
      }
    }

    const appTransient = createApp({
      db: makeBrokenDb(
        () =>
          new DrizzleQueryError(
            'select count(*) from accounts',
            [],
            Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
          ),
      ) as unknown as Parameters<typeof createApp>[0]['db'],
      cookieSecure: false,
      masterKey: null,
      jobs: null,
    })
    const res503 = await appTransient.request('/v1/setup/status', {
      headers: { 'accept-language': 'zh-CN' },
    })
    expect(res503.status).toBe(503)
    const body503 = (await res503.json()) as { error: string; code?: string }
    expect(body503.error).toContain('数据库连接暂时中断')
    expect(body503.code).toBeUndefined()

    const appFetchError = createApp({
      db: makeBrokenDb(
        () =>
          new TypeError('fetch failed', {
            cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
          }),
      ) as unknown as Parameters<typeof createApp>[0]['db'],
      cookieSecure: false,
      masterKey: null,
      jobs: null,
    })
    const resFetch500 = await appFetchError.request('/v1/setup/status', {
      headers: { 'accept-language': 'zh-CN' },
    })
    expect(resFetch500.status).toBe(500)

    const app500 = createApp({
      db: makeBrokenDb(() => new Error('unexpected bug')) as unknown as Parameters<
        typeof createApp
      >[0]['db'],
      cookieSecure: false,
      masterKey: null,
      jobs: null,
    })
    const res500 = await app500.request('/v1/setup/status', {
      headers: { 'accept-language': 'zh-CN' },
    })
    expect(res500.status).toBe(500)
  })
})
