<script setup lang="ts">
import { computed } from 'vue'

import { useCopy } from '../../composables/useCopy'
import { t } from '../../i18n'
import { icons } from '../../icons'

// 详情底部的一行不可变短 ID，供逐字核对与一键复制
const props = defineProps<{ value: string; label?: string }>()
const resolvedLabel = computed(() => props.label ?? t('ui.shortId.defaultLabel'))
const copy = useCopy()
</script>

<template>
  <footer class="short-id-line">
    <div class="short-id-inner">
      <span class="short-id-label">{{ resolvedLabel }}</span>
      <code class="short-id-value">{{ value }}</code>
      <UButton
        :icon="icons.copy"
        size="xs"
        color="neutral"
        variant="ghost"
        :aria-label="t('ui.shortId.copyAria', { label: resolvedLabel })"
        @click="copy(value)"
        >{{ t('common.copy') }}</UButton
      >
    </div>
  </footer>
</template>

<style scoped>
.short-id-line {
  flex: none;
  padding: 10px 28px 12px;
  border-top: 1px solid var(--ui-border);
  font-size: 14px;
  line-height: 1.5;
}
.short-id-inner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 10px;
  width: 100%;
  max-width: var(--canvas-max, none);
  margin-inline: auto;
}
.short-id-label {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.short-id-value {
  min-width: 0;
  font-family: var(--font-mono);
  color: var(--ui-text-highlighted);
  word-break: break-all;
}
@media (max-width: 1023.98px) {
  .short-id-line {
    padding: 10px 16px 12px;
  }
}
</style>
