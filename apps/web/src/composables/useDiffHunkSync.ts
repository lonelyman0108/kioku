import {
  getCurrentScope,
  nextTick,
  onScopeDispose,
  ref,
  watch,
  type Ref,
  type WatchSource,
} from 'vue'

import {
  formatHunkJumpAnnouncement,
  resolveActiveHunkFromGeometry,
  type DiffHunkRect,
} from '../diff'

const DEFAULT_LOCK_TIMEOUT_MS = 600
const DEFAULT_PULSE_DURATION_MS = 680
const USER_INTENT_EVENTS = ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const

export type DiffScrollTargetCalculator = (params: {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  rowTop: number
  rowHeight: number
  containerTop: number
}) => number

export interface UseDiffHunkSyncOptions {
  enabled: Ref<boolean>
  isHeightClamped: Ref<boolean>
  focusedHunk: Ref<number>
  getRootEl: () => HTMLElement | null
  getScrollEl: () => HTMLElement | null
  getTableEl?: () => HTMLElement | null
  rebindSources?: readonly WatchSource<unknown>[]
  lockTimeoutMs?: number
  pulseDurationMs?: number
}

export interface UseDiffHunkSyncReturn {
  pulsingHunk: Ref<number | null>
  pulseSeq: Ref<number>
  liveAnnouncement: Ref<string>
  rebind: () => HTMLElement | null
  unbind: () => void
  syncNow: () => void
  lockProgrammaticScroll: (targetHunk: number) => void
  unlockProgrammaticScroll: () => void
  clearFeedback: () => void
  triggerPulse: (hunkIndex: number) => Promise<void>
  selectHunkOnClick: (hunkIndex: number) => void
  jumpToHunk: (
    delta: number,
    totalHunks: number,
    computeScrollTop: DiffScrollTargetCalculator,
  ) => void
  isLocked: () => boolean
  getBoundHost: () => HTMLElement | null
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function isScrollableOverflowY(el: HTMLElement): boolean {
  if (typeof getComputedStyle !== 'function') return false
  const overflowY = getComputedStyle(el).overflowY
  return overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay'
}

// 自适应解析实际滚动容器：限高且内部溢出时优先绑定 .diff-scroll，否则向上匹配最近的可滚动祖先容器
export function resolveDiffScrollHost(
  scrollEl: HTMLElement | null,
  isHeightClamped: boolean,
): HTMLElement | null {
  if (!scrollEl) return null
  if (isHeightClamped && scrollEl.scrollHeight > scrollEl.clientHeight + 1) {
    return scrollEl
  }
  let fallback: HTMLElement | null = null
  let cur = scrollEl.parentElement
  while (cur) {
    if (
      typeof document !== 'undefined' &&
      (cur === document.body || cur === document.documentElement)
    ) {
      break
    }
    if (isScrollableOverflowY(cur)) {
      if (cur.scrollHeight > cur.clientHeight + 1) return cur
      if (!fallback) fallback = cur
    }
    cur = cur.parentElement
  }
  if (scrollEl.scrollHeight > scrollEl.clientHeight + 1) return scrollEl
  return fallback
}

// 聚合每个变更块内全部行的垂直边界，供视口几何判定使用
export function measureHunkRects(rootEl: HTMLElement): DiffHunkRect[] {
  const rows = rootEl.querySelectorAll<HTMLElement>('tr[data-hunk-idx]')
  if (!rows.length) return []
  const byIndex = new Map<number, DiffHunkRect>()
  for (const row of rows) {
    const raw = row.getAttribute?.('data-hunk-idx') ?? row.dataset?.hunkIdx ?? ''
    const idx = Number.parseInt(raw, 10)
    if (!Number.isFinite(idx) || idx < 0) continue
    const rect = row.getBoundingClientRect()
    const existing = byIndex.get(idx)
    if (!existing) {
      byIndex.set(idx, { index: idx, top: rect.top, bottom: rect.bottom })
    } else {
      if (rect.top < existing.top) existing.top = rect.top
      if (rect.bottom > existing.bottom) existing.bottom = rect.bottom
    }
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index)
}

export function useDiffHunkSync(options: UseDiffHunkSyncOptions): UseDiffHunkSyncReturn {
  const lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS
  const pulseDurationMs = options.pulseDurationMs ?? DEFAULT_PULSE_DURATION_MS

  const pulsingHunk = ref<number | null>(null)
  const pulseSeq = ref(0)
  const liveAnnouncement = ref('')

  let disposed = false
  let boundHost: HTMLElement | null = null
  let resizeObserver: ResizeObserver | null = null
  const observedEls = new Set<HTMLElement>()
  let rafId: number | null = null
  let lockedHunk: number | null = null
  let lockTimer: ReturnType<typeof setTimeout> | null = null
  let pulseTimer: ReturnType<typeof setTimeout> | null = null

  function cancelPendingFrame() {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId)
    }
    rafId = null
  }

  function clearPulseTimer() {
    if (pulseTimer !== null) {
      clearTimeout(pulseTimer)
      pulseTimer = null
    }
  }

  function unlockProgrammaticScroll() {
    if (lockTimer !== null) {
      clearTimeout(lockTimer)
      lockTimer = null
    }
    lockedHunk = null
  }

  function lockProgrammaticScroll(targetHunk: number) {
    if (disposed) return
    cancelPendingFrame()
    if (lockTimer !== null) {
      clearTimeout(lockTimer)
      lockTimer = null
    }
    lockedHunk = targetHunk
    lockTimer = setTimeout(() => {
      unlockProgrammaticScroll()
    }, lockTimeoutMs)
  }

  function clearFeedback() {
    pulseSeq.value++
    clearPulseTimer()
    pulsingHunk.value = null
    liveAnnouncement.value = ''
    unlockProgrammaticScroll()
  }

  async function triggerPulse(hunkIndex: number) {
    if (disposed) return
    clearPulseTimer()
    pulseSeq.value++
    const seq = pulseSeq.value
    if (pulsingHunk.value === hunkIndex) {
      pulsingHunk.value = null
      await nextTick()
      if (disposed || pulseSeq.value !== seq) return
      void options.getRootEl()?.offsetWidth
    }
    if (disposed || pulseSeq.value !== seq) return
    pulsingHunk.value = hunkIndex
    pulseTimer = setTimeout(() => {
      if (!disposed && pulseSeq.value === seq) {
        pulsingHunk.value = null
      }
      pulseTimer = null
    }, pulseDurationMs)
  }

  function selectHunkOnClick(hunkIndex: number) {
    if (disposed || hunkIndex < 0) return
    if (typeof window !== 'undefined' && typeof window.getSelection === 'function') {
      const sel = window.getSelection()
      if (sel && !sel.isCollapsed && sel.toString().length > 0) return
    }
    unlockProgrammaticScroll()
    options.focusedHunk.value = hunkIndex
  }

  function syncNow() {
    if (disposed || !options.enabled.value) return
    if (lockedHunk !== null) return
    const host = boundHost
    const root = options.getRootEl()
    if (!host || !root) return
    const rects = measureHunkRects(root)
    if (!rects.length) return
    const hostRect = host.getBoundingClientRect()
    const viewportTop = hostRect.top + (host.clientTop || 0)
    const viewportHeight = host.clientHeight || hostRect.height
    const maxScroll = Math.max(0, host.scrollHeight - host.clientHeight)
    const next = resolveActiveHunkFromGeometry(
      rects,
      viewportTop,
      viewportHeight,
      host.scrollTop,
      maxScroll,
    )
    if (next >= 0 && next !== options.focusedHunk.value) {
      options.focusedHunk.value = next
    }
  }

  function onScroll() {
    if (disposed || !options.enabled.value) return
    if (lockedHunk !== null) return
    if (rafId !== null) return
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        rafId = null
        syncNow()
      })
    } else {
      syncNow()
    }
  }

  function onScrollEnd() {
    if (lockedHunk !== null) {
      unlockProgrammaticScroll()
    }
  }

  function onUserIntent() {
    if (lockedHunk !== null) {
      unlockProgrammaticScroll()
    }
  }

  function detachHost() {
    cancelPendingFrame()
    unlockProgrammaticScroll()
    if (!boundHost) return
    boundHost.removeEventListener('scroll', onScroll)
    boundHost.removeEventListener('scrollend', onScrollEnd)
    for (const evt of USER_INTENT_EVENTS) {
      boundHost.removeEventListener(evt, onUserIntent)
    }
    boundHost = null
  }

  function attachHost(host: HTMLElement) {
    boundHost = host
    host.addEventListener('scroll', onScroll, { passive: true })
    host.addEventListener('scrollend', onScrollEnd, { passive: true })
    for (const evt of USER_INTENT_EVENTS) {
      host.addEventListener(evt, onUserIntent, { passive: true })
    }
  }

  function syncResizeTargets(targets: readonly (HTMLElement | null | undefined)[]) {
    if (typeof ResizeObserver === 'undefined') return
    const desired = new Set<HTMLElement>()
    for (const el of targets) {
      if (el) desired.add(el)
    }
    if (!desired.size) {
      resizeObserver?.disconnect()
      resizeObserver = null
      observedEls.clear()
      return
    }
    if (!resizeObserver) {
      resizeObserver = new ResizeObserver(() => {
        if (disposed || !options.enabled.value) return
        const nextHost = resolveDiffScrollHost(options.getScrollEl(), options.isHeightClamped.value)
        if (nextHost !== boundHost) {
          rebind()
        }
      })
    }
    for (const el of observedEls) {
      if (!desired.has(el)) {
        resizeObserver.unobserve(el)
        observedEls.delete(el)
      }
    }
    for (const el of desired) {
      if (!observedEls.has(el)) {
        resizeObserver.observe(el)
        observedEls.add(el)
      }
    }
  }

  function unbind() {
    pulseSeq.value++
    detachHost()
    clearPulseTimer()
    pulsingHunk.value = null
    resizeObserver?.disconnect()
    resizeObserver = null
    observedEls.clear()
  }

  function rebind(): HTMLElement | null {
    if (disposed || !options.enabled.value) {
      unbind()
      return null
    }
    const scrollEl = options.getScrollEl()
    const nextHost = resolveDiffScrollHost(scrollEl, options.isHeightClamped.value)
    if (nextHost !== boundHost) {
      detachHost()
      if (nextHost) {
        attachHost(nextHost)
      }
    }
    syncResizeTargets([scrollEl, options.getTableEl?.(), boundHost])
    return boundHost
  }

  function jumpToHunk(
    delta: number,
    totalHunks: number,
    computeScrollTop: DiffScrollTargetCalculator,
  ) {
    if (disposed || totalHunks <= 0) return
    const prev = options.focusedHunk.value
    const next = (((prev + delta) % totalHunks) + totalHunks) % totalHunks
    options.focusedHunk.value = next
    liveAnnouncement.value = formatHunkJumpAnnouncement(prev, next, totalHunks, delta)
    void triggerPulse(next)

    const root = options.getRootEl()
    const rows = root?.querySelectorAll<HTMLElement>(`tr[data-hunk-idx="${next}"]`)
    const firstRow = rows?.[0]
    if (!firstRow) return
    const lastRow = rows[rows.length - 1] ?? firstRow

    const scroller = resolveDiffScrollHost(options.getScrollEl(), options.isHeightClamped.value)
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 1) return

    const scrollerRect = scroller.getBoundingClientRect()
    const firstRect = firstRow.getBoundingClientRect()
    const lastRect = lastRow.getBoundingClientRect()
    const hunkHeight = Math.max(firstRect.height, lastRect.bottom - firstRect.top)
    const targetTop = computeScrollTop({
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      rowTop: firstRect.top,
      rowHeight: hunkHeight,
      containerTop: scrollerRect.top,
    })

    if (Math.abs(targetTop - scroller.scrollTop) <= 1) return
    if (options.enabled.value) {
      rebind()
      lockProgrammaticScroll(next)
    }
    const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth'
    if (typeof scroller.scrollTo === 'function') {
      scroller.scrollTo({ top: targetTop, behavior })
    } else {
      scroller.scrollTop = targetTop
    }
  }

  watch(
    () => options.enabled.value,
    async (isEnabled) => {
      if (disposed || !isEnabled) {
        unbind()
        return
      }
      await nextTick()
      if (disposed || !options.enabled.value) return
      rebind()
    },
    { immediate: true },
  )

  watch([() => options.isHeightClamped.value, ...(options.rebindSources ?? [])], async () => {
    if (disposed || !options.enabled.value) return
    await nextTick()
    if (disposed || !options.enabled.value) return
    rebind()
  })

  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true
      unbind()
    })
  }

  return {
    pulsingHunk,
    pulseSeq,
    liveAnnouncement,
    rebind,
    unbind,
    syncNow,
    lockProgrammaticScroll,
    unlockProgrammaticScroll,
    clearFeedback,
    triggerPulse,
    selectHunkOnClick,
    jumpToHunk,
    isLocked: () => lockedHunk !== null,
    getBoundHost: () => boundHost,
  }
}
