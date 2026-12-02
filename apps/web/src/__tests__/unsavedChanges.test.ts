import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRenderer, h, ref } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'

import {
  cancelUnsavedConfirm,
  confirmDiscard,
  confirmDiscardDraft,
  DISCARD_EDIT,
  hasUnsavedChanges,
  isUnsavedConfirmOpen,
  registerUnsavedSource,
  resolveUnsavedConfirm,
  restoreUnsavedSources,
  snapshotUnsavedSources,
  unregisterUnsavedSource,
  unsavedConfirmState,
  useUnsavedChangesGuard,
  useUnsavedGuard,
} from '../composables/unsavedChanges'

function createHeadlessRenderer() {
  const noop = () => {}
  const makeNode = () => ({ getRootNode: () => ({}) })
  return createRenderer<{ getRootNode: () => object }, { getRootNode: () => object }>({
    patchProp: noop,
    insert: noop,
    remove: noop,
    createElement: makeNode,
    createText: makeNode,
    createComment: makeNode,
    setText: noop,
    setElementText: noop,
    parentNode: () => null,
    nextSibling: () => null,
  })
}

const flushRouter = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe('未保存修改页面内确认机制', () => {
  afterEach(() => {
    resolveUnsavedConfirm(false)
    hasUnsavedChanges.value = false
    vi.unstubAllGlobals()
  })

  it('无未保存修改时 confirmDiscard 直接放行且不打开弹窗', async () => {
    hasUnsavedChanges.value = false
    await expect(confirmDiscard()).resolves.toBe(true)
    expect(isUnsavedConfirmOpen.value).toBe(false)
    expect(unsavedConfirmState.open).toBe(false)
  })

  it('有未保存修改时唤起弹窗，点继续编辑保留脏态，点放弃修改清空脏态', async () => {
    hasUnsavedChanges.value = true

    const cancelPromise = confirmDiscard()
    expect(isUnsavedConfirmOpen.value).toBe(true)
    expect(unsavedConfirmState.title).toBe('放弃未保存的修改？')
    expect(unsavedConfirmState.cancelLabel).toBe('继续编辑')
    expect(unsavedConfirmState.confirmLabel).toBe('放弃并离开')

    resolveUnsavedConfirm(false)
    await expect(cancelPromise).resolves.toBe(false)
    expect(isUnsavedConfirmOpen.value).toBe(false)
    expect(hasUnsavedChanges.value).toBe(true)

    const discardPromise = confirmDiscard(DISCARD_EDIT)
    expect(isUnsavedConfirmOpen.value).toBe(true)
    expect(unsavedConfirmState.title).toBe('放弃未保存的编辑内容？')
    expect(unsavedConfirmState.confirmLabel).toBe('放弃修改')

    resolveUnsavedConfirm(true)
    await expect(discardPromise).resolves.toBe(true)
    expect(isUnsavedConfirmOpen.value).toBe(false)
    expect(hasUnsavedChanges.value).toBe(false)
  })

  it('confirmDiscardDraft 独立确认局部草稿，不误读或清空全局 hasUnsavedChanges', async () => {
    hasUnsavedChanges.value = false
    const p1 = confirmDiscardDraft({
      title: '放弃已修改的正文内容？',
      detail: '切换后当前对正文的修改将丢失。',
      confirmLabel: '放弃修改',
    })
    expect(isUnsavedConfirmOpen.value).toBe(true)
    expect(unsavedConfirmState.title).toBe('放弃已修改的正文内容？')
    resolveUnsavedConfirm(true)
    await expect(p1).resolves.toBe(true)

    // 底层页面已有未保存脏态时，局部弹窗确认不会误清全局脏态
    hasUnsavedChanges.value = true
    const p2 = confirmDiscardDraft()
    resolveUnsavedConfirm(true)
    await expect(p2).resolves.toBe(true)
    expect(hasUnsavedChanges.value).toBe(true)
  })

  it('弹窗已打开时拒绝重入，避免重叠弹出或覆盖当前弹窗文案', async () => {
    hasUnsavedChanges.value = true
    const first = confirmDiscard({
      title: '首次确认标题',
      detail: '首次确认详情',
      confirmLabel: '放弃并离开',
    })
    expect(isUnsavedConfirmOpen.value).toBe(true)

    const reentrantGlobal = confirmDiscard({ title: '不应覆盖的标题' })
    const reentrantDraft = confirmDiscardDraft({ title: '也不应覆盖' })
    await expect(reentrantGlobal).resolves.toBe(false)
    await expect(reentrantDraft).resolves.toBe(false)

    // 原弹窗保持打开且内容未被覆盖
    expect(isUnsavedConfirmOpen.value).toBe(true)
    expect(unsavedConfirmState.title).toBe('首次确认标题')

    resolveUnsavedConfirm(true)
    await expect(first).resolves.toBe(true)
    expect(isUnsavedConfirmOpen.value).toBe(false)
  })

  it('cancelUnsavedConfirm 按 scope 精准收口局部确认，无 scope 时收口任意挂起弹窗', async () => {
    const scopeA = Symbol('a')
    const scopeB = Symbol('b')

    const scoped = confirmDiscardDraft({ title: '随手记草稿', scope: scopeA })
    expect(isUnsavedConfirmOpen.value).toBe(true)

    cancelUnsavedConfirm(scopeB)
    expect(isUnsavedConfirmOpen.value).toBe(true)

    cancelUnsavedConfirm(scopeA)
    await expect(scoped).resolves.toBe(false)
    expect(isUnsavedConfirmOpen.value).toBe(false)

    hasUnsavedChanges.value = true
    const globalConfirm = confirmDiscard()
    expect(isUnsavedConfirmOpen.value).toBe(true)

    cancelUnsavedConfirm()
    await expect(globalConfirm).resolves.toBe(false)
    expect(isUnsavedConfirmOpen.value).toBe(false)
    expect(hasUnsavedChanges.value).toBe(true)
  })

  it('多源脏态互不覆盖，全部清空后才解除全局未保存状态与 beforeunload 监听', () => {
    const fakeWindow = new EventTarget()
    vi.stubGlobal('window', fakeWindow)
    const addSpy = vi.spyOn(fakeWindow, 'addEventListener')
    const removeSpy = vi.spyOn(fakeWindow, 'removeEventListener')
    const editorSource = Symbol('editor')
    const modalSource = Symbol('modal')

    registerUnsavedSource(editorSource, true)
    expect(hasUnsavedChanges.value).toBe(true)
    expect(addSpy).toHaveBeenCalledWith('beforeunload', expect.any(Function))

    registerUnsavedSource(modalSource, true)
    expect(hasUnsavedChanges.value).toBe(true)

    // 弹窗关闭清空自身脏态时，底层编辑器脏态仍被保留
    unregisterUnsavedSource(modalSource)
    expect(hasUnsavedChanges.value).toBe(true)
    expect(removeSpy).not.toHaveBeenCalledWith('beforeunload', expect.any(Function))

    const beforeUnloadEvent = new Event('beforeunload', { cancelable: true })
    fakeWindow.dispatchEvent(beforeUnloadEvent)
    expect(beforeUnloadEvent.defaultPrevented).toBe(true)

    unregisterUnsavedSource(editorSource)
    expect(hasUnsavedChanges.value).toBe(false)
    expect(removeSpy).toHaveBeenCalledWith('beforeunload', expect.any(Function))
  })

  it('snapshotUnsavedSources 与 restoreUnsavedSources 可在退出失败后恢复原脏态', async () => {
    hasUnsavedChanges.value = true
    const snap = snapshotUnsavedSources()
    const p = confirmDiscard()
    resolveUnsavedConfirm(true)
    await expect(p).resolves.toBe(true)
    expect(hasUnsavedChanges.value).toBe(false)

    restoreUnsavedSources(snap)
    expect(hasUnsavedChanges.value).toBe(true)
  })

  it('useUnsavedGuard 响应脏态拦截路由跳转，确认后回调 onConfirmedLeave 且卸载自动清理', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/memories', name: 'memories', component: { render: () => null } },
        { path: '/organize', name: 'organize', component: { render: () => null } },
      ],
    })
    await router.push('/memories')
    await router.isReady()

    const renderer = createHeadlessRenderer()

    const dirty = ref(false)
    const onConfirmedLeave = vi.fn()
    const Host = {
      setup() {
        useUnsavedGuard(dirty, {
          leavesOn: (to, from) => to.name !== from.name,
          onConfirmedLeave,
        })
        return () => h('div')
      },
    }
    const app = renderer.createApp(Host)
    app.use(router)
    app.mount({ getRootNode: () => ({}) })

    try {
      // 同路由 query 变更不触发拦截
      dirty.value = true
      expect(hasUnsavedChanges.value).toBe(true)
      await router.push({ name: 'memories', query: { id: 'm-123456' } })
      expect(isUnsavedConfirmOpen.value).toBe(false)

      // 跨路由跳转触发拦截：点取消留在原路由
      const navCancelled = router.push({ name: 'organize' })
      await flushRouter()
      expect(isUnsavedConfirmOpen.value).toBe(true)
      resolveUnsavedConfirm(false)
      await navCancelled
      expect(router.currentRoute.value.name).toBe('memories')
      expect(hasUnsavedChanges.value).toBe(true)
      expect(onConfirmedLeave).not.toHaveBeenCalled()

      // 点确认离开：完成跳转并触发 onConfirmedLeave
      const navConfirmed = router.push({ name: 'organize' })
      await flushRouter()
      expect(isUnsavedConfirmOpen.value).toBe(true)
      resolveUnsavedConfirm(true)
      await navConfirmed
      expect(router.currentRoute.value.name).toBe('organize')
      expect(onConfirmedLeave).toHaveBeenCalledTimes(1)

      // 重新置脏后卸载组件，自动清除登记并放行后续跳转
      dirty.value = false
      dirty.value = true
      expect(hasUnsavedChanges.value).toBe(true)
      app.unmount()
      expect(hasUnsavedChanges.value).toBe(false)
      await router.push({ name: 'memories' })
      expect(isUnsavedConfirmOpen.value).toBe(false)
    } finally {
      app.unmount()
    }
  })

  it('useUnsavedGuard 确认弹窗挂起期间组件卸载可精准取消并解除导航阻塞', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/memories', name: 'memories', component: { render: () => null } },
        { path: '/organize', name: 'organize', component: { render: () => null } },
      ],
    })
    await router.push('/memories')
    await router.isReady()

    const renderer = createHeadlessRenderer()
    const dirty = ref(true)
    const showGuard = ref(true)
    const GuardChild = {
      setup() {
        useUnsavedGuard(dirty, { leavesOn: (to, from) => to.name !== from.name })
        return () => h('div')
      },
    }
    const Host = {
      setup() {
        return () => (showGuard.value ? h(GuardChild) : null)
      },
    }
    const app = renderer.createApp(Host)
    app.use(router)
    app.mount({ getRootNode: () => ({}) })

    try {
      const pendingNav = router.push({ name: 'organize' })
      await flushRouter()
      expect(isUnsavedConfirmOpen.value).toBe(true)

      // 守卫所属子组件卸载后，其挂起的确认弹窗被按 scope 收口，路由 Promise 不会永久挂起
      showGuard.value = false
      await pendingNav
      expect(isUnsavedConfirmOpen.value).toBe(false)
      expect(hasUnsavedChanges.value).toBe(false)
      expect(router.currentRoute.value.name).toBe('memories')
    } finally {
      app.unmount()
    }
  })

  it('多源并存时同页确认离开不会误清未拦截源的脏态', async () => {
    const pageDirty = ref(true)
    const drawerDirty = ref(true)
    const modalDirty = ref(true)
    const onDrawerConfirmedLeave = vi.fn(() => {
      drawerDirty.value = false
    })

    const MemoriesPage = {
      setup() {
        useUnsavedChangesGuard(pageDirty, {
          leavesOn: (to, from) => to.query.id !== from.query.id || to.name !== from.name,
        })
        return () => h('div')
      },
    }
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/memories', name: 'memories', component: MemoriesPage },
        { path: '/organize', name: 'organize', component: { render: () => null } },
      ],
    })
    await router.push({ name: 'memories', query: { id: 'm-1', tab: 'all' } })
    await router.isReady()

    const renderer = createHeadlessRenderer()
    const Root = {
      setup() {
        // 仅在切换 tab 时拦截的抽屉守卫（不命中页面编辑器的 leavesOn）
        useUnsavedGuard(drawerDirty, {
          leavesOn: (to, from) => to.name !== from.name || to.query.tab !== from.query.tab,
          onConfirmedLeave: onDrawerConfirmedLeave,
        })
        // 仅在跨路由离开时拦截的弹窗守卫
        useUnsavedGuard(modalDirty, {
          leavesOn: (to, from) => to.name !== from.name,
        })
        return () => h(RouterView)
      },
    }
    const app = renderer.createApp(Root)
    app.use(router)
    app.mount({ getRootNode: () => ({}) })

    try {
      // 同页切 tab：仅抽屉守卫拦截；确认离开后抽屉关闭，而页面编辑器与跨路由弹窗的脏态仍保持激活
      const tabNav = router.push({ name: 'memories', query: { id: 'm-1', tab: 'pinned' } })
      await flushRouter()
      expect(isUnsavedConfirmOpen.value).toBe(true)
      resolveUnsavedConfirm(true)
      await tabNav
      expect(onDrawerConfirmedLeave).toHaveBeenCalledTimes(1)
      expect(hasUnsavedChanges.value).toBe(true)

      // 同页换 id：页面编辑器仍能拦截；确认后页面编辑器清空，但跨路由弹窗仍保留脏态
      const idNav = router.push({ name: 'memories', query: { id: 'm-2', tab: 'pinned' } })
      await flushRouter()
      expect(isUnsavedConfirmOpen.value).toBe(true)
      resolveUnsavedConfirm(true)
      await idNav
      expect(hasUnsavedChanges.value).toBe(true)

      // 跨路由跳转：跨路由弹窗仍可正常拦截
      pageDirty.value = false
      const leaveNav = router.push({ name: 'organize' })
      await flushRouter()
      expect(isUnsavedConfirmOpen.value).toBe(true)
      resolveUnsavedConfirm(false)
      await leaveNav
      expect(router.currentRoute.value.name).toBe('memories')
    } finally {
      app.unmount()
    }
  })
})
