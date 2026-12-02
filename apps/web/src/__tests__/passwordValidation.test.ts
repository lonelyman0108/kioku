import { describe, expect, it } from 'vitest'

import { remainingMinLength, shouldShowConfirmMismatch } from '../passwordValidation'

describe('passwordValidation', () => {
  describe('shouldShowConfirmMismatch', () => {
    it('stays silent when confirm is empty or matches primary', () => {
      expect(shouldShowConfirmMismatch('alpha-bravo', '', false)).toBe(false)
      expect(shouldShowConfirmMismatch('alpha-bravo', '', true)).toBe(false)
      expect(shouldShowConfirmMismatch('alpha-bravo', 'alpha-bravo', false)).toBe(false)
      expect(shouldShowConfirmMismatch('alpha-bravo', 'alpha-bravo', true)).toBe(false)
    })

    it('defers mismatch error while user is still typing a shorter prefix', () => {
      expect(shouldShowConfirmMismatch('alpha-bravo', 'alpha', false)).toBe(false)
      expect(shouldShowConfirmMismatch('alpha-bravo', 'wrong', false)).toBe(false)
    })

    it('reports mismatch once blurred or confirm reaches primary length', () => {
      expect(shouldShowConfirmMismatch('alpha-bravo', 'alpha', true)).toBe(true)
      expect(shouldShowConfirmMismatch('alpha-bravo', 'alpha-charl', false)).toBe(true)
      expect(shouldShowConfirmMismatch('alpha-bravo', 'alpha-bravo-x', false)).toBe(true)
    })
  })

  describe('remainingMinLength', () => {
    it('returns 0 for empty input or input meeting minimum length', () => {
      expect(remainingMinLength('', 12)).toBe(0)
      expect(remainingMinLength('abcdefghijkl', 12)).toBe(0)
      expect(remainingMinLength('abcdefghijklm', 12)).toBe(0)
    })

    it('returns remaining characters needed when non-empty and short', () => {
      expect(remainingMinLength('a', 12)).toBe(11)
      expect(remainingMinLength('abcdefghijk', 12)).toBe(1)
    })
  })
})
