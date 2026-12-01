import { DeviceUserCode, formatDeviceUserCode } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'

import issueKeyModalRaw from '../components/IssueKeyModal.vue?raw'
import keysSettings from '../components/KeysSettings.vue?raw'
import authorizePageRaw from '../pages/AuthorizePage.vue?raw'
import { resolveRawI18n } from './i18nTestUtils'

const issueKeyModal = resolveRawI18n(issueKeyModalRaw)
const authorizePage = resolveRawI18n(authorizePageRaw)

describe('浏览器授权与一次性访问密钥弹窗约束', () => {
  it('确认码忽略连字符与空白并统一转大写', () => {
    const parsed = DeviceUserCode.parse(' bcdf-ghjk ')
    expect(parsed).toBe('BCDFGHJK')
    expect(formatDeviceUserCode(parsed)).toBe('BCDF-GHJK')
  })

  it('浏览器授权确认页不再包含记忆圈与权限矩阵，批准按钮不在表单内防止误回车', () => {
    expect(authorizePage).not.toContain('linkedCircles')
    expect(authorizePage).not.toContain('KeyScopeEditor')
    const reviewStart = authorizePage.indexOf("<template v-else-if=\"step === 'review'")
    const approvedStart = authorizePage.indexOf("<template v-else-if=\"step === 'approved'")
    expect(reviewStart).toBeGreaterThan(0)
    expect(approvedStart).toBeGreaterThan(reviewStart)
    const reviewSection = authorizePage.slice(reviewStart, approvedStart)
    expect(reviewSection).not.toContain('<form')
    expect(reviewSection).toContain('@click="approve"')
    expect(reviewSection).toContain('@click="deny"')
  })

  it('签发与轮换访问密钥的一次性明文弹窗禁止误关', () => {
    expect(issueKeyModal).toContain(':dismissible="false"')
    expect(issueKeyModal).toContain(':close="false"')
    expect(keysSettings).toContain(':dismissible="false"')
    expect(keysSettings).toContain(':close="false"')
  })

  it('签发弹窗与浏览器授权页清楚说明自定义主机标识与单机隔离口径', () => {
    expect(issueKeyModal).toContain('自定义主机标识')
    expect(issueKeyModal).toContain('仅标主机标识')
    expect(authorizePage).toContain('自定义主机标识')
    expect(authorizePage).toContain('仅标主机标识')
  })

  it('浏览器授权确认码页提供返回控制台入口，审批页三态场域与文案对齐签发抽屉', () => {
    const codeStart = authorizePage.indexOf('<template v-if="step === \'code\'">')
    const reviewStart = authorizePage.indexOf("<template v-else-if=\"step === 'review'")
    expect(codeStart).toBeGreaterThan(0)
    expect(reviewStart).toBeGreaterThan(codeStart)
    const codeSection = authorizePage.slice(codeStart, reviewStart)
    expect(codeSection).toContain("settingsRoute('keys')")
    expect(codeSection).toContain("{ name: 'memories' }")

    expect(authorizePage).toContain('<SegmentedChoice')
    expect(authorizePage).toContain('不限场域')
    expect(authorizePage).toContain('限定场域')
    expect(authorizePage).toContain('仅通用记忆')
    expect(authorizePage).toContain('knownRealms')
    expect(authorizePage).toContain('允许解析托管凭据')
    expect(authorizePage).not.toContain('允许解析凭据值')
    expect(authorizePage).toContain('isImeComposing')
    expect(authorizePage).toContain('customEnvError')
    expect(authorizePage).toContain('customRealmError')
    expect(authorizePage).toContain('customFocusRealmError')
  })
})
