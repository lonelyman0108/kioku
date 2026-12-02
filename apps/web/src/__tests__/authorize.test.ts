import { DeviceUserCode, formatDeviceUserCode } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

describe('浏览器授权确认码解析', () => {
  it('确认码忽略连字符与空白并统一转大写', () => {
    const parsed = DeviceUserCode.parse(' bcdf-ghjk ')
    expect(parsed).toBe('BCDFGHJK')
    expect(formatDeviceUserCode(parsed)).toBe('BCDF-GHJK')
  })
})
