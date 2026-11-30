import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import ListFilterBar from '../components/ui/ListFilterBar.vue'

async function renderBar(
  props: Record<string, unknown>,
  slots: Record<string, () => unknown> = {},
): Promise<string> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { render: () => null } }],
  })
  await router.push('/')
  await router.isReady()
  const app = createSSRApp({
    render: () => h(ListFilterBar, props as never, slots),
  })
  app.use(router)
  return renderToString(app)
}

describe('ListFilterBar 统一列表筛选栏渲染', () => {
  it('空搜索时不渲染清除搜索按钮，有搜索词时渲染统一清除按钮与右侧动作槽', async () => {
    const emptyHtml = await renderBar(
      {
        modelValue: '',
        placeholder: '筛选记忆…',
        inputAriaLabel: '筛选记忆',
      },
      {
        actions: () => h('button', { type: 'button' }, '新建'),
        meta: () => h('span', '全部 · 12 条'),
      },
    )
    expect(emptyHtml).toContain('placeholder="筛选记忆…"')
    expect(emptyHtml).toContain('全部 · 12 条')
    expect(emptyHtml).toContain('新建')
    expect(emptyHtml).not.toContain('aria-label="清除搜索"')
    expect(emptyHtml).not.toContain('lfb-pills-row')

    const filledHtml = await renderBar(
      {
        modelValue: 'kioku',
        showClear: true,
        railToggle: true,
        showPills: true,
      },
      {
        meta: () => h('span', '命中 2 条'),
        pills: () => h('span', { class: 'k-filter-pill' }, '项目：kioku'),
      },
    )
    expect(filledHtml).toContain('value="kioku"')
    expect(filledHtml).toContain('aria-label="清除搜索"')
    expect(filledHtml).toContain('清除筛选')
    expect(filledHtml).toContain('目录')
    expect(filledHtml).toContain('lfb-pills-row')
    expect(filledHtml).toContain('项目：kioku')
  })

  it('showPills 为 false 时即使传入 pills 插槽也不渲染空条件条', async () => {
    const html = await renderBar(
      {
        modelValue: '',
        showPills: false,
      },
      {
        meta: () => h('span', '全部 · 5 条'),
        pills: () => [],
      },
    )
    expect(html).not.toContain('lfb-pills-row')
  })
})
