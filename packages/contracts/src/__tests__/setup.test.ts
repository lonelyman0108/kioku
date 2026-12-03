import { describe, expect, it } from 'vitest'

import {
  isValidPostgresUrl,
  parseDatabaseConnectionUrl,
  SetupStatusResponse,
  UnavailableHealthResponse,
} from '../index'

describe('数据库连接串解析与启动状态契约', () => {
  it('isValidPostgresUrl 识别合法与畸形 PostgreSQL 连接串', () => {
    expect(isValidPostgresUrl('postgres://kioku:secret@127.0.0.1:5432/kioku')).toBe(true)
    expect(isValidPostgresUrl('postgresql://kioku@db/kioku?sslmode=require')).toBe(true)
    expect(isValidPostgresUrl('postgres://kioku:pass@[::1]:5432/kioku')).toBe(true)

    expect(isValidPostgresUrl('')).toBe(false)
    expect(isValidPostgresUrl('not-a-url')).toBe(false)
    expect(isValidPostgresUrl('http://127.0.0.1:5432/kioku')).toBe(false)
    expect(isValidPostgresUrl('postgres://kioku:p@ss@127.0.0.1:5432/kioku')).toBe(false)
    expect(isValidPostgresUrl('postgres://kioku:1234#abc@127.0.0.1:5432/kioku')).toBe(false)
    expect(isValidPostgresUrl('postgres://kioku:1234?abc@127.0.0.1:5432/kioku')).toBe(false)
    expect(isValidPostgresUrl('postgres://kioku:secret@[not-an-ip]:5432/kioku')).toBe(false)
    expect(isValidPostgresUrl('postgres:///kioku')).toBe(false)
  })

  it('parseDatabaseConnectionUrl 解析完整连接串、IPv6、转义密码与 SSL 模式', () => {
    expect(
      parseDatabaseConnectionUrl(
        'postgres://kioku:p%40ss%3Aw0rd@db.example.com:5433/kioku_prod?sslmode=require',
      ),
    ).toEqual({
      host: 'db.example.com',
      port: 5433,
      database: 'kioku_prod',
      username: 'kioku',
      password: 'p@ss:w0rd',
      ssl: 'require',
    })

    expect(
      parseDatabaseConnectionUrl('postgresql://owner@[::1]/kioku?sslmode=verify-full'),
    ).toEqual({
      host: '::1',
      port: 5432,
      database: 'kioku',
      username: 'owner',
      password: '',
      ssl: 'verify-full',
    })

    expect(
      parseDatabaseConnectionUrl('postgres://kioku:secret@db/kioku?sslmode=prefer'),
    ).toMatchObject({ ssl: 'require', port: 5432 })

    expect(parseDatabaseConnectionUrl('postgres://kioku:secret@db/kioku?ssl=true')).toMatchObject({
      ssl: 'require',
    })
    expect(
      parseDatabaseConnectionUrl('postgres://kioku:secret@db/kioku?ssl=verify-full'),
    ).toMatchObject({ ssl: 'verify-full' })
    expect(
      parseDatabaseConnectionUrl('postgres://kioku:secret@db/kioku?ssl=true&sslmode=disable'),
    ).toMatchObject({ ssl: 'disable' })

    expect(parseDatabaseConnectionUrl('postgres://kioku:secret@db/kioku')).toMatchObject({
      ssl: 'disable',
    })

    expect(parseDatabaseConnectionUrl('postgres://db/kioku')).toBeNull()
    expect(parseDatabaseConnectionUrl('postgres://kioku@db/')).toBeNull()
    expect(parseDatabaseConnectionUrl('postgres://kioku:%ZZ@db/kioku')).toBeNull()
    expect(parseDatabaseConnectionUrl('mysql://kioku:secret@db/kioku')).toBeNull()
  })

  it('SetupStatusResponse 与 UnavailableHealthResponse 支持只读诊断态 failed', () => {
    const status = SetupStatusResponse.parse({
      needsSetup: false,
      database: {
        state: 'failed',
        source: 'env',
        failure: null,
        summary: {
          host: '127.0.0.1',
          port: 5432,
          database: 'kioku',
          username: 'kioku',
          passwordSet: true,
          ssl: 'disable',
        },
        check: {
          failure: null,
          role: { name: 'kioku', superuser: false },
          extensions: [
            { name: 'vector', state: 'installed' },
            { name: 'zhparser', state: 'installed' },
          ],
          existing: 'empty',
          accounts: null,
          unrelatedTables: 0,
          writable: false,
          problems: [{ code: 'insufficient_write_privilege' }],
          ready: false,
        },
        startupProblem: null,
      },
      masterKey: true,
    })
    expect(status.database.state).toBe('failed')
    expect(status.database.check?.writable).toBe(false)

    const health = UnavailableHealthResponse.parse({
      status: 'unavailable',
      version: '0.3.0',
      api: 3,
      database: 'failed',
    })
    expect(health.database).toBe('failed')
  })
})
