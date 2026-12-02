<script setup lang="ts">
import { computed } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'

// 长说明收进这里：页面上只留一句话，原理、规则和例外点开才看
const props = defineProps<{ label?: string }>()
const resolvedLabel = computed(() => props.label ?? t('ui.hint.defaultLabel'))
</script>

<template>
  <UPopover :content="{ side: 'top', collisionPadding: 12 }">
    <button
      type="button"
      class="inline-flex size-4 cursor-pointer items-center justify-center align-[-0.15em] text-muted hover:text-default pointer-coarse:size-9 pointer-coarse:-mx-2 pointer-coarse:-my-1.5"
      :aria-label="resolvedLabel"
    >
      <UIcon :name="icons.info" class="inline-block size-3.5 shrink-0" aria-hidden="true" />
    </button>
    <template #content>
      <div class="max-w-[min(20rem,calc(100vw-1.5rem))] p-3 text-sm text-default"><slot /></div>
    </template>
  </UPopover>
</template>
