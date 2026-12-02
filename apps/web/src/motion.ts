export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

export function scrollIntoViewRespectingMotion(
  el: Element | null | undefined,
  options?: Omit<ScrollIntoViewOptions, 'behavior'>,
): void {
  if (!el || typeof el.scrollIntoView !== 'function') return
  el.scrollIntoView({
    ...options,
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  })
}

export function scrollToRespectingMotion(
  el: HTMLElement | null | undefined,
  top: number,
  left?: number,
): void {
  if (!el) return
  if (typeof el.scrollTo === 'function') {
    el.scrollTo({
      top,
      ...(left !== undefined ? { left } : {}),
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    })
    return
  }
  el.scrollTop = top
  if (left !== undefined) el.scrollLeft = left
}
