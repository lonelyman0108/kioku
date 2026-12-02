<script setup lang="ts">
// 无边框浅纸主题标签组，统一前缀与超长截断提示
withDefaults(
  defineProps<{
    topics: readonly string[]
    strikethrough?: boolean
  }>(),
  { strikethrough: false },
)
</script>

<template>
  <span class="topic-tag-list" :class="{ 'is-strikethrough': strikethrough }">
    <span v-for="topic in topics" :key="topic" class="k-tag-topic" :title="topic">
      <span class="k-tag-topic-hash" aria-hidden="true">#</span>
      <span class="k-tag-topic-text">{{ topic }}</span>
    </span>
  </span>
</template>

<style scoped>
.topic-tag-list {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}
.topic-tag-list.is-strikethrough {
  opacity: 0.72;
}
.topic-tag-list.is-strikethrough .k-tag-topic-text {
  text-decoration: line-through;
}
</style>
