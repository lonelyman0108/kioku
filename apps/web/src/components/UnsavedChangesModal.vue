<script setup lang="ts">
// 全局未保存修改确认弹窗：由 unsavedChanges 单例驱动，不用 <form> 防止误回车放弃修改
import { nextTick, onBeforeUnmount, ref } from 'vue'

import {
  cancelUnsavedConfirm,
  resolveUnsavedConfirm,
  unsavedConfirmState,
} from '../composables/unsavedChanges'
import { icons } from '../icons'

const cancelBtnRef = ref<{ $el?: HTMLElement } | null>(null)

function onModalOpenAutoFocus(event: Event) {
  event.preventDefault()
  void nextTick(() => {
    const el = cancelBtnRef.value?.$el
    if (el instanceof HTMLElement) el.focus()
  })
}

onBeforeUnmount(() => {
  cancelUnsavedConfirm()
})
</script>

<template>
  <UModal
    :open="unsavedConfirmState.open"
    :title="unsavedConfirmState.title"
    dismissible
    :content="{ onOpenAutoFocus: onModalOpenAutoFocus }"
    @update:open="(v) => !v && resolveUnsavedConfirm(false)"
  >
    <template #title>
      <span class="k-modal-title">
        <UIcon :name="icons.warning" class="k-icon-16 text-error" aria-hidden="true" />
        <span>{{ unsavedConfirmState.title }}</span>
      </span>
    </template>
    <template #body>
      <p class="unsaved-detail">{{ unsavedConfirmState.detail }}</p>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton
          ref="cancelBtnRef"
          type="button"
          color="neutral"
          variant="ghost"
          @click="resolveUnsavedConfirm(false)"
        >
          {{ unsavedConfirmState.cancelLabel }}
        </UButton>
        <UButton
          type="button"
          color="error"
          :icon="icons.unsaved"
          @click="resolveUnsavedConfirm(true)"
        >
          {{ unsavedConfirmState.confirmLabel }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>

<style scoped>
.unsaved-detail {
  margin: 0;
  font-size: 14px;
  line-height: 1.6;
  color: var(--ui-text);
}
</style>
