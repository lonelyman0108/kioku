import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  earliestValidTo,
  estimateNextDreamRunAt,
  formatRelative,
  formatScheduledTime,
  formatScheduleInterval,
  formatShort,
  formatShortRange,
  fromLocalInput,
  isExpired,
  toLocalInput,
  validToTooSoon,
} from '../time'

describe('相对时间', () => {
  const now = new Date('2026-10-27T12:00:00')
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString()

  it('一周之内按分钟、小时、天说', () => {
    expect(formatRelative(ago(20_000), now)).toBe('刚刚')
    expect(formatRelative(ago(5 * 60_000), now)).toBe('5 分钟前')
    expect(formatRelative(ago(3 * 3_600_000), now)).toBe('3 小时前')
    expect(formatRelative(ago(2 * 86_400_000), now)).toBe('2 天前')
  })

  it('更早的给日期；时钟偏差导致的未来时间算刚刚', () => {
    expect(formatRelative(new Date('2026-10-01T08:00:00').toISOString(), now)).toBe('2026-10-01')
    expect(formatRelative(ago(-30_000), now)).toBe('刚刚')
  })
})

describe('有效到', () => {
  // 输入框里是本地时间：固定一个时区核对换算
  const zone = process.env.TZ
  beforeAll(() => {
    process.env.TZ = 'Asia/Shanghai'
  })
  afterAll(() => {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  })

  it('输入框的本地时间与带时区的 ISO 时间互换，精确到分钟', () => {
    expect(toLocalInput('2026-10-31T10:05:42.123Z')).toBe('2026-10-31T18:05')
    expect(fromLocalInput('2026-10-31T18:05')).toBe('2026-10-31T10:05:00.000Z')
    expect(fromLocalInput('2026-10-31T18:05:30')).toBe('2026-10-31T10:05:30.000Z')
    // 跨过本地的零点
    expect(toLocalInput('2026-12-31T16:30:00Z')).toBe('2027-01-01T00:30')
    expect(fromLocalInput(toLocalInput('2027-01-01T00:30:00.000Z'))).toBe(
      '2027-01-01T00:30:00.000Z',
    )
  })

  it('有效到最早能选的时间比现在晚至少一分钟（输入框截掉秒之后也是）', () => {
    const now = new Date('2026-10-31T10:05:59.900Z')
    const earliest = earliestValidTo(now)
    expect(earliest).toBe('2026-10-31T18:07')
    expect(new Date(fromLocalInput(earliest)!).getTime() - now.getTime()).toBeGreaterThanOrEqual(
      60_000,
    )
  })

  it('离现在不到一分钟的有效到算太近，服务端会拒绝；没填完整的不算', () => {
    const now = new Date('2026-10-31T10:05:30Z')
    // 当时选的最早时间：过了半分钟、一分钟之后再提交
    const earliest = earliestValidTo(now)
    expect(validToTooSoon(earliest, now)).toBe(false)
    expect(validToTooSoon(earliest, new Date(now.getTime() + 30_000))).toBe(false)
    expect(validToTooSoon(earliest, new Date(now.getTime() + 60_000))).toBe(true)
    expect(validToTooSoon('2026-10-31T18:06', now)).toBe(true)
    expect(validToTooSoon('', now)).toBe(false)
  })

  it('没填完整、不是日期时间的不换', () => {
    expect(fromLocalInput('')).toBeNull()
    expect(fromLocalInput('2026-10-31')).toBeNull()
    expect(fromLocalInput('2026-13-40T25:00')).toBeNull()
  })

  it('到了有效到的那一刻就算过期；列表里的短时间今年的不写年份', () => {
    const now = new Date('2026-10-31T10:00:00Z')
    expect(isExpired(null, now)).toBe(false)
    expect(isExpired('2026-10-31T10:00:00.001Z', now)).toBe(false)
    expect(isExpired('2026-10-31T10:00:00Z', now)).toBe(true)
    expect(formatShort('2026-11-02T01:00:00Z', now)).toBe('11-02 09:00')
    expect(formatShort('2027-01-02T01:00:00Z', now)).toBe('2027-01-02 09:00')

    // 跨年聚合时间范围按真实时间戳排序，去年在前今年在后绝不倒置
    const newYearNow = new Date('2027-01-05T10:00:00Z')
    expect(formatShortRange(['2027-01-02T01:00:00Z', '2026-12-28T01:00:00Z'], newYearNow)).toBe(
      '2026-12-28 09:00 – 01-02 09:00',
    )
    expect(formatShortRange(['2027-01-02T01:00:00Z', 'invalid'], newYearNow)).toBe('01-02 09:00')
    expect(formatShortRange(['invalid'], newYearNow)).toBeNull()
  })

  it('统一定时周期与计划时间格式化（消除每 1 天与每天分叉，按本地日历输出今日/明日/周几）', () => {
    expect(formatScheduleInterval(0)).toBe('')
    expect(formatScheduleInterval(6)).toBe('每 6 小时')
    expect(formatScheduleInterval(12)).toBe('每 12 小时')
    expect(formatScheduleInterval(24)).toBe('每 24 小时')
    expect(formatScheduleInterval(36)).toBe('每 36 小时')
    expect(formatScheduleInterval(48)).toBe('每 2 天')
    expect(formatScheduleInterval(72)).toBe('每 3 天')
    expect(formatScheduleInterval(168)).toBe('每 7 天')

    // 固定东八区：2026-11-30 为周一
    const now = new Date('2026-11-30T07:30:00.000Z') // 本地 2026-11-30 15:30（周一）
    expect(formatScheduledTime('2026-11-30T08:41:00.000Z', now)).toBe('今日 16:41')
    expect(formatScheduledTime('2026-12-01T01:41:00.000Z', now)).toBe('明日 09:41')
    expect(formatScheduledTime('2026-12-04T20:41:00.000Z', now)).toBe('周六 04:41')
    expect(formatScheduledTime('2026-12-07T00:41:00.000Z', now)).toBe('12-07 08:41')
    expect(formatScheduledTime('2026-11-30T07:00:00.000Z', now)).toBe('即将执行')
    expect(formatScheduledTime('invalid', now)).toBe('')

    // 草稿预估与服务端 :41 巡检节拍一致
    expect(estimateNextDreamRunAt(null, 24, now)).toBe('2026-11-30T07:41:00.000Z')
    expect(estimateNextDreamRunAt('2026-11-30T06:50:00.000Z', 24, now)).toBe(
      '2026-12-01T07:41:00.000Z',
    )
    expect(estimateNextDreamRunAt('2026-11-30T07:41:00.000Z', 1, now)).toBe(
      '2026-11-30T08:41:00.000Z',
    )
  })
})
