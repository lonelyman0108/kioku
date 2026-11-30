import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { renderToString } from 'vue/server-renderer'

import ListFilterBar, {
  resolveFilterEscapeAction,
  shouldCaptureSlashShortcut,
  type SlashShortcutDocument,
} from '../components/ui/ListFilterBar.vue'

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

describe('ListFilterBar 快捷键与叠层弹层守卫', () => {
  const visibleRoot = { offsetParent: {} as Element }
  const hiddenRoot = { offsetParent: null }

  function makeEvent(
    overrides: Partial<Parameters<typeof shouldCaptureSlashShortcut>[0]> = {},
  ): Parameters<typeof shouldCaptureSlashShortcut>[0] {
    return {
      defaultPrevented: false,
      key: '/',
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      isComposing: false,
      keyCode: 191,
      target: { tagName: 'BODY' } as unknown as EventTarget,
      ...overrides,
    }
  }

  function makeDoc(opts: {
    dialogs?: Array<{ contains: (node: unknown) => boolean }>
    hasPopper?: boolean
  }): SlashShortcutDocument {
    return {
      querySelectorAll: (selector) => (selector.includes('dialog') ? (opts.dialogs ?? []) : []),
      querySelector: (selector) =>
        selector.includes('data-reka-popper-content-wrapper') && opts.hasPopper ? {} : null,
    }
  }

  it('/ 快捷键在可见非输入态触发，遇到输入框、IME、修饰键、隐藏元素或打开的 Popover 时拦截', () => {
    const cleanDoc = makeDoc({})
    expect(shouldCaptureSlashShortcut(makeEvent(), visibleRoot, true, cleanDoc)).toBe(true)
    expect(shouldCaptureSlashShortcut(makeEvent(), visibleRoot, false, cleanDoc)).toBe(false)
    expect(shouldCaptureSlashShortcut(makeEvent(), hiddenRoot, true, cleanDoc)).toBe(false)
    expect(
      shouldCaptureSlashShortcut(
        makeEvent({ target: { tagName: 'INPUT', type: 'text' } as unknown as EventTarget }),
        visibleRoot,
        true,
        cleanDoc,
      ),
    ).toBe(false)
    expect(
      shouldCaptureSlashShortcut(
        makeEvent({ target: { tagName: 'TEXTAREA' } as unknown as EventTarget }),
        visibleRoot,
        true,
        cleanDoc,
      ),
    ).toBe(false)
    expect(
      shouldCaptureSlashShortcut(makeEvent({ isComposing: true }), visibleRoot, true, cleanDoc),
    ).toBe(false)
    expect(
      shouldCaptureSlashShortcut(makeEvent({ ctrlKey: true }), visibleRoot, true, cleanDoc),
    ).toBe(false)
    expect(
      shouldCaptureSlashShortcut(makeEvent({ metaKey: true }), visibleRoot, true, cleanDoc),
    ).toBe(false)
    expect(
      shouldCaptureSlashShortcut(makeEvent(), visibleRoot, true, makeDoc({ hasPopper: true })),
    ).toBe(false)
  })

  it('/ 快捷键仅对最顶层 dialog/alertdialog 放行，叠层弹窗打开时不穿透抢焦', () => {
    const drawerContainingBar = { contains: (node: unknown) => node === visibleRoot }
    const stackedConfirmModal = { contains: () => false }

    // 抽屉是唯一顶层弹层时，抽屉内的筛选栏允许响应 /
    expect(
      shouldCaptureSlashShortcut(
        makeEvent(),
        visibleRoot,
        true,
        makeDoc({ dialogs: [drawerContainingBar] }),
      ),
    ).toBe(true)

    // 抽屉上方再叠加确认弹窗或命令面板时，底层抽屉内的筛选栏必须被拦截
    expect(
      shouldCaptureSlashShortcut(
        makeEvent(),
        visibleRoot,
        true,
        makeDoc({ dialogs: [drawerContainingBar, stackedConfirmModal] }),
      ),
    ).toBe(false)

    // 页面主区的筛选栏在任意弹窗打开时均被拦截
    expect(
      shouldCaptureSlashShortcut(
        makeEvent(),
        visibleRoot,
        true,
        makeDoc({ dialogs: [stackedConfirmModal] }),
      ),
    ).toBe(false)
  })

  it('Esc 在非空时优先清空搜索词，为空时失焦，IME 组词期间忽略', () => {
    const esc = { key: 'Escape', isComposing: false, keyCode: 27 }
    expect(resolveFilterEscapeAction(esc, 'kioku')).toBe('clear')
    expect(resolveFilterEscapeAction(esc, '')).toBe('blur')
    expect(
      resolveFilterEscapeAction({ key: 'Escape', isComposing: true, keyCode: 229 }, 'kioku'),
    ).toBe('ignore')
    expect(
      resolveFilterEscapeAction({ key: 'Enter', isComposing: false, keyCode: 13 }, 'kioku'),
    ).toBe('ignore')
  })
})
