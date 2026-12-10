import { RUNTIME_FAMILIES } from '@kioku/contracts'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'

import RuntimeIcon from '../components/RuntimeIcon.vue'
import RuntimeLabel from '../components/RuntimeLabel.vue'
import { RUNTIME_OPTIONS, runtimeName } from '../runtimes'

describe('运行时选项与图标', () => {
  it('每个契约里的运行时都有展示名称与专属图标', async () => {
    expect(RUNTIME_OPTIONS.map((o) => o.value)).toEqual([...RUNTIME_FAMILIES])
    const defaultHtml = await renderToString(
      createSSRApp({ render: () => h(RuntimeIcon, { family: 'generic', size: 16 }) }),
    )
    expect(defaultHtml).toContain('<svg')
    for (const family of RUNTIME_FAMILIES) {
      expect(runtimeName(family).length).toBeGreaterThan(0)
      const html = await renderToString(
        createSSRApp({ render: () => h(RuntimeIcon, { family, size: 16 }) }),
      )
      expect(html).toContain('<svg')
      if (family !== 'generic') {
        expect(html, `${family} 应有专属图标而非兜底轮廓`).not.toBe(defaultHtml)
      }
    }
    expect(runtimeName('custom-cli')).toBe('custom-cli')
    expect(runtimeName('toString')).toBe('toString')
  })

  it('RuntimeIcon 与 RuntimeLabel 可渲染且未知运行时回退默认轮廓', async () => {
    const iconHtml = await renderToString(
      createSSRApp({ render: () => h(RuntimeIcon, { family: 'unknown', size: 20 }) }),
    )
    expect(iconHtml).toContain('width="20"')
    expect(iconHtml).toContain('height="20"')
    expect(iconHtml).toContain('<path')

    const labelHtml = await renderToString(
      createSSRApp({ render: () => h(RuntimeLabel, { family: 'agy', size: 16 }) }),
    )
    expect(labelHtml).toContain('Antigravity')
    expect(labelHtml).toContain('<svg')
    expect(labelHtml).toContain('M19.94 20.59')
    expect(labelHtml).not.toContain('M12 2.5L21 20.5')

    const zcodeHtml = await renderToString(
      createSSRApp({ render: () => h(RuntimeLabel, { family: 'zcode', size: 16 }) }),
    )
    expect(zcodeHtml).toContain('ZCode')
    expect(zcodeHtml).toContain('<svg')

    const hobHtml = await renderToString(
      createSSRApp({ render: () => h(RuntimeLabel, { family: 'hob', size: 16 }) }),
    )
    expect(hobHtml).toContain('Hob')
    expect(hobHtml).toContain('<svg')
    expect(hobHtml).toContain('M4 4H8V10H16V4H20V20H16V14H8V20H4V4Z')

    const ompHtml = await renderToString(
      createSSRApp({ render: () => h(RuntimeLabel, { family: 'omp', size: 16 }) }),
    )
    expect(ompHtml).toContain('Oh My Pi')
    expect(ompHtml).toContain('<svg')
    expect(ompHtml).toContain('M4 4H20V8H18V16H20V20H14V8H10V20H6V8H4V4Z')
  })
})
