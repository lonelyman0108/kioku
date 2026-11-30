import { computed, onBeforeUnmount, onMounted, reactive, readonly, ref, watch, type Ref } from 'vue'
import {
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
  useRouter,
  type RouteLocationNormalized,
} from 'vue-router'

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

const DEFAULT_CONFIRM_OPTIONS: Required<Omit<UnsavedConfirmOptions, 'scope'>> = {
  title: '放弃未保存的修改？',
  detail: '当前页面有未保存的改动，离开后将丢失。',
  confirmLabel: '放弃并离开',
  cancelLabel: '继续编辑',
}

export const DISCARD_EDIT: UnsavedConfirmOptions = {
  title: '放弃未保存的编辑内容？',
  detail: '退出编辑后当前未保存的改动将丢失。',
  confirmLabel: '放弃修改',
}

export const DISCARD_DRAFT_OPTIONS: UnsavedConfirmOptions = {
  title: '放弃未保存的草稿改动？',
  detail: '退出编辑后当前草稿改动将丢失。',
  confirmLabel: '放弃修改',
}

export const DISCARD_CAPTURE_DRAFT_OPTIONS: UnsavedConfirmOptions = {
  title: '放弃已修改的正文内容？',
  detail: '切换后当前对正文的修改将丢失。',
  confirmLabel: '放弃修改',
}

export const DISCARD_LOGOUT_OPTIONS: UnsavedConfirmOptions = {
  title: '放弃未保存修改并退出登录？',
  detail: '当前页面有未保存的改动，退出登录后这些改动将丢失。',
  confirmLabel: '放弃并退出',
}

// 管理界面里有没有没保存的修改。编辑器登记自己的状态，离开（切记忆、切页面、退出登录）前统一确认一次；
// 确认过就清掉，同一次离开不会被不同的地方重复询问
export const hasUnsavedChanges = ref(false)

const dialogState = reactive<UnsavedConfirmDialogState>({
  open: false,
  ...DEFAULT_CONFIRM_OPTIONS,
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
  dialogState.title = options.title ?? DEFAULT_CONFIRM_OPTIONS.title
  dialogState.detail = options.detail ?? DEFAULT_CONFIRM_OPTIONS.detail
  dialogState.confirmLabel = options.confirmLabel ?? DEFAULT_CONFIRM_OPTIONS.confirmLabel
  dialogState.cancelLabel = options.cancelLabel ?? DEFAULT_CONFIRM_OPTIONS.cancelLabel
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
  const leaving = ref(false)
  watch(dirty, (d) => (hasUnsavedChanges.value = d && !leaving.value), { immediate: true })
  const confirmLeave = () => (leaving.value || !hasUnsavedChanges.value ? true : confirmDiscard())
  onBeforeRouteUpdate((to, from) =>
    !options.leavesOn || options.leavesOn(to, from) ? confirmLeave() : true,
  )
  onBeforeRouteLeave(confirmLeave)
  // 确认过离开、导航却没有完成：修改还在，重新登记，下次离开还要确认。
  // 被中止或取消的导航走 afterEach；页面文件加载不到（例如升级之后）这类报错走 onError
  const router = useRouter()
  const rearm = () => {
    if (dirty.value && !leaving.value) hasUnsavedChanges.value = true
  }
  const stopAfterEach = router.afterEach((_to, _from, failure) => {
    if (failure) rearm()
  })
  // 注册了 onError 之后 vue-router 不再自己打印错误，这里照样打出来，升级后页面加载失败还能查
  const stopOnError = router.onError((err) => {
    rearm()
    console.error(err)
  })
  function onBeforeUnload(event: BeforeUnloadEvent) {
    if (hasUnsavedChanges.value) event.preventDefault()
  }
  onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
  onBeforeUnmount(() => {
    stopAfterEach()
    stopOnError()
    window.removeEventListener('beforeunload', onBeforeUnload)
    cancelUnsavedConfirm()
    hasUnsavedChanges.value = false
  })
  return { leaving }
}
