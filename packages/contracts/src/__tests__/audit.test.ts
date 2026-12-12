import { describe, expect, it } from 'vitest'

import { AUDIT_ACTIONS, AuditLogQuery } from '../audit'

describe('AuditLogQuery 参数解析与格式校验', () => {
  it('支持逗号分隔的 category 与 action 列表并自动去重裁剪空白', () => {
    const parsed = AuditLogQuery.parse({
      category: ' auth , key , auth ',
      action: ' credential.resolve , credential.reveal , credential.resolve ',
      actorType: 'key',
      actorKeyPrefix: 'kk_abc',
      nonOkOnly: 'true',
    })
    expect(parsed.category).toEqual(['auth', 'key'])
    expect(parsed.action).toEqual(['credential.resolve', 'credential.reveal'])
    expect(parsed.actorType).toBe('key')
    expect(parsed.actorKeyPrefix).toBe('kk_abc')
    expect(parsed.nonOkOnly).toBe(true)
  })

  it('空字符串或纯逗号归一化为 undefined', () => {
    const parsed = AuditLogQuery.parse({
      category: ' , , ',
      action: ',,,',
      nonOkOnly: '',
    })
    expect(parsed.category).toBeUndefined()
    expect(parsed.action).toBeUndefined()
    expect(parsed.nonOkOnly).toBeUndefined()
  })

  it('拒绝非法 action 格式、非法 actorType、非法 category 以及超出上限的 action 数量', () => {
    expect(AuditLogQuery.safeParse({ action: 'invalid-without-dot' }).success).toBe(false)
    expect(AuditLogQuery.safeParse({ action: 'Credential.Resolve' }).success).toBe(false)
    expect(AuditLogQuery.safeParse({ actorType: 'robot' }).success).toBe(false)
    expect(AuditLogQuery.safeParse({ category: 'unknown' }).success).toBe(false)

    const tooManyActions = [...AUDIT_ACTIONS, 'extra.action_over_cap'].join(',')
    expect(AuditLogQuery.safeParse({ action: tooManyActions }).success).toBe(false)
  })
})
