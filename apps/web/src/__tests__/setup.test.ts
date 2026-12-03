import type { DatabaseCheck } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../api/client'
import { checkRows, databaseFailureHint, lockedHint, setupFailure, summaryFacts } from '../setup'

const ok: DatabaseCheck = {
  failure: null,
  role: { name: 'kioku', superuser: false },
  extensions: [
    { name: 'vector', state: 'installed' },
    { name: 'zhparser', state: 'installed' },
  ],
  existing: 'empty',
  accounts: null,
  unrelatedTables: 0,
  problems: [],
  ready: true,
}

describe('初始化的数据库检查', () => {
  it('连不上时只列连接一项，写类别与下一步', () => {
    expect(
      checkRows({
        ...ok,
        failure: 'auth_failed',
        role: null,
        extensions: [],
        problems: [{ code: 'connection' }],
        ready: false,
      }),
    ).toEqual([
      {
        key: 'connection',
        label: '连接',
        value: '认证失败',
        verdict: 'blocked',
        detail: '检查用户名与密码。',
      },
    ])
  })

  it('全部通过时逐项写通过', () => {
    const rows = checkRows(ok)
    expect(rows.map((r) => [r.label, r.value, r.verdict])).toEqual([
      ['连接', '成功', 'passed'],
      ['角色', 'kioku', 'passed'],
      ['扩展 vector', '已安装', 'passed'],
      ['扩展 zhparser', '已安装', 'passed'],
      ['已有数据', '空库', 'passed'],
    ])
  })

  it('缺扩展与旧架构结构拦住，已有账号与其他表提醒', () => {
    const rows = checkRows({
      ...ok,
      role: { name: 'postgres', superuser: true },
      extensions: [
        { name: 'vector', state: 'available' },
        { name: 'zhparser', state: 'missing' },
      ],
      existing: 'pre_baseline',
      unrelatedTables: 2,
      problems: [
        { code: 'extension_not_installed', extension: 'vector' },
        { code: 'extension_missing', extension: 'zhparser' },
        { code: 'pre_baseline' },
      ],
      ready: false,
    })
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]))
    expect(byKey.role).toMatchObject({ value: 'postgres', verdict: 'passed' })
    expect(byKey['extension-vector']!.detail).toContain('CREATE EXTENSION vector')
    expect(byKey['extension-zhparser']!.detail).toContain('pgvector 与 zhparser')
    expect(byKey.existing).toMatchObject({ verdict: 'blocked' })
    expect(byKey.unrelated).toMatchObject({ value: '2 张', verdict: 'notice' })

    const existing = checkRows({ ...ok, existing: 'kioku', accounts: 1 }).find(
      (r) => r.key === 'existing',
    )
    expect(existing).toMatchObject({ value: '已有 Kioku 的数据（1 个账号）', verdict: 'notice' })
    expect(existing!.detail).toContain('将接入已有实例')
  })

  it('连接信息只说密码填没填，来源写在最前', () => {
    const facts = summaryFacts(
      {
        host: 'db',
        port: 5432,
        database: 'kioku',
        username: 'kioku',
        passwordSet: true,
        ssl: 'disable',
      },
      'env',
    )[0]!
    expect(facts.map((f) => [f.label, f.value])).toEqual([
      ['来源', '环境变量 DATABASE_URL'],
      ['主机', 'db'],
      ['端口', 5432],
      ['库名', 'kioku'],
      ['用户名', 'kioku'],
      ['密码', '已填'],
      ['SSL', 'disable'],
    ])
    expect(lockedHint('env')).toContain('DATABASE_URL')
    expect(lockedHint('file')).toContain('kioku.json')
  })

  it('检查没过的报错带着检查结果与代建问题码', () => {
    const check = {
      ...ok,
      ready: false,
      failure: 'timeout' as const,
      problems: [{ code: 'connection' as const }],
    }
    expect(
      setupFailure(new ApiError(400, '无法连接数据库：连接超时', { error: 'x', check }), '失败'),
    ).toEqual({ message: '无法连接数据库：连接超时', check, problem: null })
    expect(
      setupFailure(
        new ApiError(422, '角色已存在', { error: '角色已存在', problem: 'role_exists' }),
        '失败',
      ),
    ).toEqual({ message: '角色已存在', check: null, problem: 'role_exists' })
    expect(setupFailure(new Error('x'), '失败')).toEqual({
      message: '失败',
      check: null,
      problem: null,
    })
  })

  it('支持写入权限预检、畸形连接串、只读诊断主密钥错误与环境变量缺库提示', () => {
    const noWrite = checkRows(
      {
        ...ok,
        writable: false,
        problems: [{ code: 'insufficient_write_privilege' }],
        ready: false,
      },
      { database: 'kioku_prod' },
    )
    const wpRow = noWrite.find((r) => r.key === 'write-privilege')
    expect(wpRow).toMatchObject({ verdict: 'blocked' })
    expect(wpRow!.detail).toContain('ALTER DATABASE kioku_prod OWNER TO kioku')

    const writableOk = checkRows({ ...ok, writable: true })
    expect(writableOk.find((r) => r.key === 'write-privilege')).toMatchObject({
      value: '可建表与建模式',
      verdict: 'passed',
    })

    const badUrl = checkRows({
      ...ok,
      role: null,
      extensions: [],
      existing: null,
      problems: [{ code: 'invalid_url' }],
      ready: false,
    })
    expect(badUrl.map((r) => [r.key, r.verdict])).toEqual([['url-format', 'blocked']])

    const mkMismatch = checkRows(
      { ...ok, existing: 'kioku', accounts: 1 },
      { locked: true, startupProblem: 'master_key_mismatch' },
    )
    expect(mkMismatch.find((r) => r.key === 'existing')).toMatchObject({ verdict: 'passed' })
    expect(mkMismatch.find((r) => r.key === 'startup')).toMatchObject({
      verdict: 'blocked',
    })

    expect(databaseFailureHint('database_missing', 'env')).toContain('DATABASE_URL')
    expect(databaseFailureHint('ssl_failed', 'env')).toContain('require')
  })

  it('权限不足单独一行，不说成连不上', () => {
    const rows = checkRows({
      ...ok,
      role: null,
      extensions: [],
      existing: null,
      problems: [{ code: 'insufficient_privilege' }],
      ready: false,
    })
    expect(rows.map((r) => [r.label, r.value, r.verdict])).toEqual([
      ['连接', '成功', 'passed'],
      ['读取库', '角色对库里已有的表没有权限', 'blocked'],
    ])
  })
})
