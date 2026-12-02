export function shouldShowConfirmMismatch(
  primary: string,
  confirm: string,
  confirmBlurred: boolean,
): boolean {
  if (!confirm.length || confirm === primary) return false
  return confirmBlurred || confirm.length >= primary.length
}

export function remainingMinLength(value: string, minLength: number): number {
  if (!value.length || value.length >= minLength) return 0
  return minLength - value.length
}
