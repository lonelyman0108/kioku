import { describe, expect, it } from 'vitest'

import { isImeComposing, isTextInputTarget } from '../keyboard'

const fakeEl = (props: Record<string, unknown>) => props as unknown as EventTarget

describe('keyboard helpers', () => {
  it('detects IME composing via isComposing or keyCode 229', () => {
    expect(isImeComposing({ isComposing: true, keyCode: 13 } as KeyboardEvent)).toBe(true)
    expect(isImeComposing({ isComposing: false, keyCode: 229 } as KeyboardEvent)).toBe(true)
    expect(isImeComposing({ isComposing: false, keyCode: 27 } as KeyboardEvent)).toBe(false)
  })

  it('distinguishes text inputs from non-text controls', () => {
    expect(isTextInputTarget(null)).toBe(false)
    expect(isTextInputTarget(fakeEl({ tagName: 'INPUT', type: 'text' }))).toBe(true)
    expect(isTextInputTarget(fakeEl({ tagName: 'INPUT', type: 'search' }))).toBe(true)
    expect(isTextInputTarget(fakeEl({ tagName: 'TEXTAREA' }))).toBe(true)
    expect(isTextInputTarget(fakeEl({ tagName: 'SELECT' }))).toBe(true)
    expect(isTextInputTarget(fakeEl({ tagName: 'DIV', isContentEditable: true }))).toBe(true)
    expect(isTextInputTarget(fakeEl({ tagName: 'INPUT', type: 'checkbox' }))).toBe(false)
    expect(isTextInputTarget(fakeEl({ tagName: 'INPUT', type: 'radio' }))).toBe(false)
    expect(isTextInputTarget(fakeEl({ tagName: 'BUTTON' }))).toBe(false)
  })
})
