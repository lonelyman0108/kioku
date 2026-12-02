import {
  computed,
  getCurrentInstance,
  onBeforeUnmount,
  reactive,
  readonly,
  ref,
  watch,
  type Ref,
} from 'vue'
import {
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
  useRouter,
  type RouteLocationNormalized,
} from 'vue-router'

import { t } from '../i18n'

export interface UnsavedConfirmOptions {
  title?: string
  detail?: string
  confirmLabel?: string
  cancelLabel?: string
  scope?: symbol
}

export interface UnsavedConfirmDialogState {
  open: boolean
  title: string
  detail: string
  confirmLabel: string
  cancelLabel: string
}

export const DISCARD_EDIT: UnsavedConfirmOptions = {
  get title() {
    return t('unsaved.edit.title')
  },
  get detail() {
    return t('unsaved.edit.detail')
  },
  get confirmLabel() {
    return t('unsaved.edit.confirm')
  },
}

export const DISCARD_DRAFT_OPTIONS: UnsavedConfirmOptions = {
  get title() {
    return t('unsaved.draft.title')
  },
  get detail() {
    return t('unsaved.draft.detail')
  },
  get confirmLabel() {
    return t('unsaved.edit.confirm')
  },
}

export const DISCARD_CAPTURE_DRAFT_OPTIONS: UnsavedConfirmOptions = {
  get title() {
    return t('unsaved.capture.title')
  },
  get detail() {
    return t('unsaved.capture.detail')
  },
  get confirmLabel() {
    return t('unsaved.edit.confirm')
  },
}

export const DISCARD_LOGOUT_OPTIONS: UnsavedConfirmOptions = {
  get title() {
    return t('unsaved.logout.title')
  },
  get detail() {
    return t('unsaved.logout.detail')
  },
  get confirmLabel() {
    return t('unsaved.logout.confirm')
  },
}

// 多源未保存修改注册表：页面编辑器与弹窗草稿各自持独立 symbol，互不覆盖彼此脏态；
// 任意源为脏时自动挂载单个全局 beforeunload 守卫，所有源清空后自动卸载
const LEGACY_SOURCE = Symbol('legacy-unsaved')
const dirtySources = reactive(new Set<symbol>())
const sourceGetters = new Map<symbol, () => boolean>()

let unloadListenerBound = false

function onBeforeUnload(event: BeforeUnloadEvent) {
  if (dirtySources.size > 0) event.preventDefault()
}

function syncBeforeUnload() {
  if (typeof window === 'undefined') return
  const shouldBind = dirtySources.size > 0
  if (shouldBind && !unloadListenerBound) {
    window.addEventListener('beforeunload', onBeforeUnload)
    unloadListenerBound = true
  } else if (!shouldBind && unloadListenerBound) {
    window.removeEventListener('beforeunload', onBeforeUnload)
    unloadListenerBound = false
  }
}

export function registerUnsavedSource(source: symbol, dirty: boolean): void {
  if (dirty) dirtySources.add(source)
  else dirtySources.delete(source)
  syncBeforeUnload()
}

export function unregisterUnsavedSource(source: symbol): void {
  dirtySources.delete(source)
  sourceGetters.delete(source)
  syncBeforeUnload()
}

export function snapshotUnsavedSources(): Set<symbol> {
  return new Set(dirtySources)
}

export function restoreUnsavedSources(snapshot: ReadonlySet<symbol>): void {
  for (const source of snapshot) {
    const getter = sourceGetters.get(source)
    if (getter ? getter() : source === LEGACY_SOURCE) {
      dirtySources.add(source)
    }
  }
  syncBeforeUnload()
}

// 兼容既有读写接口：读取汇总全部活跃脏源，设为 false 清空全部脏源（用于确认离开或会话失效）
export const hasUnsavedChanges = computed({
  get: () => dirtySources.size > 0,
  set: (value: boolean) => {
    if (value) dirtySources.add(LEGACY_SOURCE)
    else dirtySources.clear()
    syncBeforeUnload()
  },
})

const dialogState = reactive<UnsavedConfirmDialogState>({
  open: false,
  title: '',
  detail: '',
  confirmLabel: '',
  cancelLabel: '',
})

export const unsavedConfirmState = readonly(dialogState)
export const isUnsavedConfirmOpen = computed(() => dialogState.open)

let pendingResolve: ((confirmed: boolean) => void) | null = null
let pendingScope: symbol | undefined

export function resolveUnsavedConfirm(confirmed: boolean) {
  const finish = pendingResolve
  pendingResolve = null
  pendingScope = undefined
  dialogState.open = false
  finish?.(confirmed)
}

// 供外层弹窗关闭、守卫卸载或会话失效时收口挂起中的确认弹窗，避免悬空或阻塞 401 跳登录
export function cancelUnsavedConfirm(scope?: symbol) {
  if (!pendingResolve && !dialogState.open) return
  if (scope !== undefined && pendingScope !== scope) return
  resolveUnsavedConfirm(false)
}

// 直接唤起全局未保存确认弹窗（不读写 hasUnsavedChanges，供弹窗内草稿等局部场景使用）；
// 已有确认弹窗打开时拒绝重入，避免重叠弹窗或排队误触发
export function confirmDiscardDraft(options: UnsavedConfirmOptions = {}): Promise<boolean> {
  if (pendingResolve || dialogState.open) return Promise.resolve(false)
  dialogState.title = options.title ?? t('unsaved.default.title')
  dialogState.detail = options.detail ?? t('unsaved.default.detail')
  dialogState.confirmLabel = options.confirmLabel ?? t('unsaved.default.confirm')
  dialogState.cancelLabel = options.cancelLabel ?? t('unsaved.default.cancel')
  pendingScope = options.scope
  dialogState.open = true
  return new Promise<boolean>((resolve) => {
    pendingResolve = resolve
  })
}

export async function confirmDiscard(options: UnsavedConfirmOptions = {}): Promise<boolean> {
  if (!hasUnsavedChanges.value) return true
  const confirmed = await confirmDiscardDraft(options)
  if (!confirmed) return false
  hasUnsavedChanges.value = false
  return true
}

export interface UnsavedGuardOptions {
  leavesOn?: (to: RouteLocationNormalized, from: RouteLocationNormalized) => boolean
  confirmOptions?: UnsavedConfirmOptions
  onConfirmedLeave?: () => void
}

// 弹窗或抽屉草稿接入全局多源脏态守卫：与底层页面编辑器互不覆盖，自动拦截 beforeunload 与路由切换，
// 弹窗关闭或组件卸载时自动清理登记
export function useUnsavedGuard(dirty: Ref<boolean>, options: UnsavedGuardOptions = {}) {
  const source = Symbol('unsaved-guard')
  sourceGetters.set(source, () => dirty.value)
  watch(dirty, (d) => registerUnsavedSource(source, d), { immediate: true, flush: 'sync' })

  const router = getCurrentInstance() ? useRouter() : undefined
  const shouldIntercept = (to: RouteLocationNormalized, from: RouteLocationNormalized) =>
    to.fullPath !== from.fullPath && (!options.leavesOn || options.leavesOn(to, from))

  const stopBeforeEach = router?.beforeEach((to, from) => {
    if (!dirty.value || !dirtySources.has(source) || !shouldIntercept(to, from)) return true
    return confirmDiscard({ ...options.confirmOptions, scope: source })
  })
  const stopAfterEach = router?.afterEach((to, from, failure) => {
    if (failure || !shouldIntercept(to, from)) {
      if (dirty.value) registerUnsavedSource(source, true)
      return
    }
    if (dirty.value && !dirtySources.has(source)) {
      options.onConfirmedLeave?.()
    }
  })
  const stopOnError = router?.onError(() => {
    if (dirty.value) registerUnsavedSource(source, true)
  })

  onBeforeUnmount(() => {
    stopBeforeEach?.()
    stopAfterEach?.()
    stopOnError?.()
    unregisterUnsavedSource(source)
    cancelUnsavedConfirm(source)
  })

  return { source }
}

// 页面或编辑器有未保存的修改时：切到别的路由（包括同一页面换参数，例如换记忆、换空间）、退出登录、
// 关掉标签页之前先确认。要在路由渲染的组件的 setup 里调用。
// 返回的 leaving 设为 true 表示这次离开是有意的（例如刚删除），不再询问。
// leavesOn：同一页面换参数时，只有它返回 true 才算离开，例如记忆页换视图或筛选条件不影响正在编辑的那一条
export function useUnsavedChangesGuard(
  dirty: Ref<boolean>,
  options: {
    leavesOn?: (to: RouteLocationNormalized, from: RouteLocationNormalized) => boolean
  } = {},
) {
  const source = Symbol('unsaved-page')
  const leaving = ref(false)
  const isSourceDirty = () => dirty.value && !leaving.value
  sourceGetters.set(source, isSourceDirty)
  watch([dirty, leaving], () => registerUnsavedSource(source, isSourceDirty()), {
    immediate: true,
    flush: 'sync',
  })

  let skippedUpdate = false
  const confirmLeave = () =>
    leaving.value || !dirtySources.has(source) ? true : confirmDiscard({ scope: source })
  onBeforeRouteUpdate((to, from) => {
    if (options.leavesOn && !options.leavesOn(to, from)) {
      skippedUpdate = true
      return true
    }
    skippedUpdate = false
    return confirmLeave()
  })
  onBeforeRouteLeave(() => {
    skippedUpdate = false
    return confirmLeave()
  })
  // 确认过离开、导航却没有完成：修改还在，重新登记，下次离开还要确认。
  // 被中止或取消的导航走 afterEach；页面文件加载不到（例如升级之后）这类报错走 onError
  const router = useRouter()
  const rearm = () => {
    if (isSourceDirty()) registerUnsavedSource(source, true)
  }
  const stopAfterEach = router.afterEach((_to, _from, failure) => {
    const shouldRearm = Boolean(failure) || skippedUpdate
    skippedUpdate = false
    if (shouldRearm) rearm()
  })
  // 注册了 onError 之后 vue-router 不再自己打印错误，这里照样打出来，升级后页面加载失败还能查
  const stopOnError = router.onError((err) => {
    skippedUpdate = false
    rearm()
    console.error(err)
  })
  onBeforeUnmount(() => {
    stopAfterEach()
    stopOnError()
    unregisterUnsavedSource(source)
    cancelUnsavedConfirm(source)
  })
  return { leaving }
}
