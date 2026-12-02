import { DeviceUserCode, formatDeviceUserCode } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import EntryFrame from '../components/ui/EntryFrame.vue'

async function renderFrame(wide: boolean): Promise<string> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/authorize', name: 'authorize', component: { render: () => null } }],
  })
  await router.push('/authorize')
  await router.isReady()
  const app = createSSRApp({
    render: () => h(EntryFrame, { wide }, { default: () => h('p', wide ? 'wide' : 'narrow') }),
  })
  app.use(router)
  return renderToString(app)
}

describe('浏览器授权确认码解析与入口页框', () => {
  it('确认码忽略连字符与空白并统一转大写', () => {
    const parsed = DeviceUserCode.parse(' bcdf-ghjk ')
    expect(parsed).toBe('BCDFGHJK')
    expect(formatDeviceUserCode(parsed)).toBe('BCDF-GHJK')
  })

  it('EntryFrame 宽屏审校态启用紧凑页眉与较小品牌标记', async () => {
    const narrowHtml = await renderFrame(false)
    expect(narrowHtml).toContain('height="84"')
    expect(narrowHtml).not.toContain('is-wide')

    const wideHtml = await renderFrame(true)
    expect(wideHtml).toContain('height="44"')
    expect(wideHtml).toContain('is-wide')
  })
})
