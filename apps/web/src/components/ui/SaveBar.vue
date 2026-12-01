<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { t } from '../../i18n'
import { icons } from '../../icons'

export interface SaveBarChange {
  label: string
  before: string
  after: string
}

// 整页或编辑器底部粘性保存条：放在表单内时 submitType='submit'，独立操作时可设为 'button' 并监听 save。
// 传入 changes 时可展开查看改动明细（改前 → 改后）；传入 #extra 可内嵌单行补充输入（例如变更说明）
const props = withDefaults(
  defineProps<{
    count: number
    saving?: boolean
    problem?: string | null
    changes?: readonly SaveBarChange[]
    alwaysShow?: boolean
    disableDiscardWhenIdle?: boolean
    submitType?: 'submit' | 'button'
    discardLabel?: string
    saveLabel?: string
    saveShortcut?: string | readonly string[] | null
  }>(),
  {
    saving: false,
    problem: null,
    changes: undefined,
    alwaysShow: false,
    disableDiscardWhenIdle: false,
    submitType: 'submit',
    discardLabel: undefined,
    saveLabel: undefined,
    saveShortcut: null,
  },
)
const emit = defineEmits<{ discard: []; save: [] }>()
const showDiff = ref(false)
const resolvedDiscardLabel = computed(() => props.discardLabel ?? t('ui.saveBar.discard'))
const resolvedSaveLabel = computed(() => props.saveLabel ?? t('common.save'))
const shortcutKeys = computed<readonly string[]>(() => {
  if (!props.saveShortcut) return []
  return Array.isArray(props.saveShortcut) ? props.saveShortcut : [props.saveShortcut]
})
watch(
  () => props.count,
  (count) => {
    if (count === 0) showDiff.value = false
  },
)
</script>

<template>
  <div v-if="props.alwaysShow || props.count > 0 || props.saving" class="save-bar">
    <div class="save-top" :class="{ 'has-extra': Boolean($slots.extra) }">
      <div v-if="$slots.extra" class="save-extra">
        <slot name="extra" />
      </div>
      <div class="save-main">
        <span class="save-status" role="status">
          <template v-if="props.count > 0">
            <UIcon :name="icons.unsaved" class="k-icon-16 save-icon" aria-hidden="true" />
            <span class="save-count tabular-nums">{{
              t('ui.saveBar.unsavedCount', { count: props.count })
            }}</span>
          </template>
          <span v-else class="save-idle">{{ t('ui.saveBar.idle') }}</span>
        </span>
        <UButton
          v-if="props.changes?.length"
          type="button"
          color="neutral"
          variant="outline"
          size="xs"
          :icon="showDiff ? icons.chevronUp : icons.chevronDown"
          :aria-expanded="showDiff"
          @click="showDiff = !showDiff"
          >{{ showDiff ? t('ui.saveBar.hideDiff') : t('ui.saveBar.showDiff') }}</UButton
        >
        <span v-if="props.problem" class="save-problem">{{ props.problem }}</span>
        <span class="save-gap" />
        <div class="save-actions">
          <UButton
            type="button"
            color="neutral"
            variant="ghost"
            :icon="icons.undelete"
            :disabled="props.saving || (props.disableDiscardWhenIdle && props.count === 0)"
            @click="emit('discard')"
            >{{ resolvedDiscardLabel }}</UButton
          >
          <UButton
            :type="props.submitType"
            color="primary"
            :icon="icons.save"
            :loading="props.saving"
            :disabled="props.saving || props.count === 0 || Boolean(props.problem)"
            @click="props.submitType === 'button' ? emit('save') : undefined"
          >
            {{ resolvedSaveLabel }}
            <span v-if="shortcutKeys.length" class="k-kbd-hint" aria-hidden="true">
              <UKbd v-for="key in shortcutKeys" :key="key" :value="key" variant="solid" />
            </span>
          </UButton>
        </div>
      </div>
    </div>
    <div
      v-if="showDiff && (props.changes?.length || $slots.diff)"
      class="save-diff-wrap"
      :class="{ 'has-diff-slot': Boolean($slots.diff) }"
    >
      <ul v-if="props.changes?.length" class="save-diff">
        <li v-for="c in props.changes" :key="c.label" class="diff-item">
          <span class="diff-label">{{ c.label }}</span>
          <span class="diff-values tabular-nums"
            ><span class="diff-before">{{ c.before }}</span>
            <UIcon :name="icons.inherits" class="k-icon-12 diff-arrow" aria-hidden="true" />
            <span class="diff-after">{{ c.after }}</span></span
          >
        </li>
      </ul>
      <div v-if="$slots.diff" class="save-diff-body">
        <slot name="diff" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.save-bar {
  position: sticky;
  bottom: 0;
  z-index: 2;
  margin-top: 24px;
  border: 1px solid var(--ui-rule);
  background: var(--ui-bg-muted);
  font-size: 13px;
}
.save-extra {
  padding: 8px 16px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
.save-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 10px 16px;
}
.save-status {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.save-count {
  font-weight: 500;
}
.save-idle {
  color: var(--ui-text-muted);
}
.save-icon {
  color: var(--ui-warning);
}
.save-problem {
  color: var(--ui-error);
}
.save-gap {
  flex: 1;
}
.save-actions {
  display: inline-flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 8px;
  flex: none;
  max-width: 100%;
}
@media (max-height: 760px) and (min-width: 768px) {
  .save-bar {
    margin-top: 10px;
  }
  .save-top.has-extra {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    padding: 6px 12px;
  }
  .save-top.has-extra .save-extra {
    flex: 1 1 14rem;
    min-width: 0;
    padding: 0;
    border-bottom: 0;
    background: transparent;
  }
  .save-top.has-extra .save-main {
    flex: 0 1 auto;
    gap: 8px;
    padding: 0;
  }
  .save-top.has-extra .save-gap {
    display: none;
  }
  :where(.save-top:not(.has-extra)) .save-main {
    gap: 8px;
    padding-block: 7px;
  }
}
@media (max-width: 767.98px) {
  .save-bar {
    margin-top: 16px;
  }
  .save-main {
    gap: 8px;
    padding: 8px 12px;
  }
  .save-gap {
    display: none;
  }
  .save-problem {
    order: 1;
    flex: 1 0 100%;
    font-size: 12px;
    line-height: 1.45;
  }
  .save-actions {
    order: 2;
    margin-left: auto;
  }
}
.save-diff-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: min(32dvh, 240px);
  overflow-y: auto;
  padding: 10px 16px;
  border-top: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
.save-diff-wrap.has-diff-slot {
  max-height: min(46dvh, 380px);
  overflow: hidden;
}
.save-diff {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}
.save-diff-wrap.has-diff-slot .save-diff {
  flex: none;
  max-height: 96px;
  overflow-y: auto;
}
.save-diff-body {
  min-width: 0;
  min-height: 0;
}
.save-diff-wrap.has-diff-slot .save-diff-body {
  flex: 1 1 auto;
  overflow-y: auto;
}
.diff-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.diff-label {
  color: var(--ui-text-muted);
}
.diff-values {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.diff-before {
  color: var(--ui-text-muted);
  text-decoration: line-through;
}
.diff-arrow {
  color: var(--ui-text-dimmed);
}
.diff-after {
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
</style>
