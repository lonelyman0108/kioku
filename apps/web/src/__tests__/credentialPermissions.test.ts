import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vitest'

import CredentialPermissionSwitches from '../components/CredentialPermissionSwitches.vue'
import { setLocalePreference } from '../i18n'

function renderSwitches(props: {
  realmMode: 'all' | 'scoped' | 'generic'
  canResolve: boolean
  canReveal: boolean
  matchingCount: number | null
}) {
  return renderToString(
    createSSRApp({
      render: () =>
        h(CredentialPermissionSwitches, {
          realmMode: props.realmMode,
          matchingCount: props.matchingCount,
          canResolve: props.canResolve,
          'onUpdate:canResolve': () => {},
          canReveal: props.canReveal,
          'onUpdate:canReveal': () => {},
        }),
    }),
  )
}

describe('CredentialPermissionSwitches 凭据双开关状态与联锁文案', () => {
  it('仅通用记忆模式下置灰两项凭据开关并提示原因', async () => {
    setLocalePreference('zh-CN')
    const html = await renderSwitches({
      realmMode: 'generic',
      canResolve: true,
      canReveal: true,
      matchingCount: 3,
    })
    expect(html).toContain('凭据解析与明文直读已自动关闭')
    expect(html).not.toContain('按当前场域边界，匹配')
  })

  it('关闭解析开关时提示直读明文需先开启解析', async () => {
    setLocalePreference('zh-CN')
    const html = await renderSwitches({
      realmMode: 'all',
      canResolve: false,
      canReveal: false,
      matchingCount: 3,
    })
    expect(html).toContain('需先开启「允许解析托管凭据」后方可启用')
  })

  it('开启解析且关闭直读时展示匹配条数与主力终端提醒', async () => {
    setLocalePreference('zh-CN')
    const html = await renderSwitches({
      realmMode: 'all',
      canResolve: true,
      canReveal: false,
      matchingCount: 5,
    })
    expect(html).toContain('按当前场域边界，匹配')
    expect(html).toContain('5')
    expect(html).toContain('允许助手直读凭据明文')
    expect(html).toContain('仅推荐授予个人主力终端')
  })
})
