import { afterEach, describe, expect, it } from 'vitest'

import {
  cancelUnsavedConfirm,
  confirmDiscard,
  confirmDiscardDraft,
  DISCARD_EDIT,
  hasUnsavedChanges,
  isUnsavedConfirmOpen,
  resolveUnsavedConfirm,
  unsavedConfirmState,
} from '../composables/unsavedChanges'

describe('未保存修改页面内确认机制', () => {
  afterEach(() => {
    resolveUnsavedConfirm(false)
    hasUnsavedChanges.value = false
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
})
