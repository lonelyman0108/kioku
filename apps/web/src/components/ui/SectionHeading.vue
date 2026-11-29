<script setup lang="ts">
// 区块标题：名词短语加一条墨线。标题旁的提示放 hint，右边的操作放 actions
withDefaults(
  defineProps<{ title?: string; level?: 1 | 2 | 3 | 4; icon?: string; compact?: boolean }>(),
  {
    title: undefined,
    level: 2,
    icon: undefined,
    compact: false,
  },
)
</script>

<template>
  <div
    class="flex flex-wrap items-center justify-between gap-y-2 border-b border-rule"
    :class="compact ? 'gap-x-2 pb-1' : 'gap-x-3 pb-1.5'"
  >
    <component
      :is="`h${level}`"
      class="flex min-w-0 items-center gap-1.5 font-semibold"
      :class="compact ? 'text-xs/5 text-highlighted' : 'text-sm/6'"
    >
      <UIcon
        v-if="icon"
        :name="icon"
        class="inline-block shrink-0 text-muted"
        :class="compact ? 'size-3.5' : 'size-4'"
        aria-hidden="true"
      />
      <slot>{{ title }}</slot>
      <slot name="hint" />
    </component>
    <div
      v-if="$slots.actions"
      class="flex max-w-full flex-wrap items-center gap-1.5 text-[13px] text-muted"
    >
      <slot name="actions" />
    </div>
  </div>
</template>
