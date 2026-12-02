import { getCurrentScope, onScopeDispose, type Ref } from 'vue'

export interface SiblingPopoverTarget {
  open: Ref<boolean>
  getTriggerEl: () => HTMLElement | null
}

interface OutsideEventLike {
  preventDefault(): void
  detail?: { originalEvent?: { target?: EventTarget | null } }
}

// 协调同组相邻 Popover：点击另一触发器时跳过前一个弹层的 dismiss 与焦点回跳，避免单次点击被吞掉
export function useSiblingPopovers<K extends string>(entries: Record<K, SiblingPopoverTarget>) {
  let pendingKey: K | null = null
  let cleanupTimer: ReturnType<typeof setTimeout> | null = null
  let listeningPointerEnd = false

  function clearPendingTimer() {
    if (cleanupTimer !== null) {
      clearTimeout(cleanupTimer)
      cleanupTimer = null
    }
  }

  function onPointerEnd() {
    removePointerEndListeners()
    clearPendingTimer()
    cleanupTimer = setTimeout(() => {
      cleanupTimer = null
      const pending = pendingKey
      if (!pending) return
      pendingKey = null
      // 若抬手后未触发 click（如按住后拖出），关闭仍打开的旧弹层
      if (!entries[pending].open.value) {
        for (const key of Object.keys(entries) as K[]) {
          if (key !== pending && entries[key].open.value) {
            entries[key].open.value = false
          }
        }
      }
    }, 0)
  }

  function addPointerEndListeners() {
    if (listeningPointerEnd || typeof window === 'undefined') return
    listeningPointerEnd = true
    window.addEventListener('pointerup', onPointerEnd, true)
    window.addEventListener('pointercancel', onPointerEnd, true)
  }

  function removePointerEndListeners() {
    if (!listeningPointerEnd || typeof window === 'undefined') return
    listeningPointerEnd = false
    window.removeEventListener('pointerup', onPointerEnd, true)
    window.removeEventListener('pointercancel', onPointerEnd, true)
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      pendingKey = null
      clearPendingTimer()
      removePointerEndListeners()
    })
  }

  function findSiblingHit(selfKey: K, target: EventTarget | null | undefined): K | null {
    if (!(target instanceof Node)) return null
    for (const key of Object.keys(entries) as K[]) {
      if (key === selfKey) continue
      const trigger = entries[key].getTriggerEl()
      if (trigger?.contains(target)) return key
    }
    return null
  }

  function onOpened(key: K) {
    if (pendingKey === key) {
      pendingKey = null
      clearPendingTimer()
      removePointerEndListeners()
    }
    for (const other of Object.keys(entries) as K[]) {
      if (other !== key && entries[other].open.value) {
        entries[other].open.value = false
      }
    }
  }

  function contentHandlers(key: K) {
    return {
      onPointerDownOutside(event: OutsideEventLike) {
        const hit = findSiblingHit(key, event.detail?.originalEvent?.target)
        if (!hit) return
        pendingKey = hit
        event.preventDefault()
        addPointerEndListeners()
      },
      onFocusOutside(event: OutsideEventLike) {
        if (pendingKey !== null && pendingKey !== key) {
          event.preventDefault()
        }
      },
      onCloseAutoFocus(event: Event) {
        const siblingActive = (Object.keys(entries) as K[]).some(
          (other) => other !== key && (entries[other].open.value || pendingKey === other),
        )
        if (siblingActive) {
          event.preventDefault()
        }
      },
    }
  }

  return { onOpened, contentHandlers }
}
