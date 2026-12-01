<script setup lang="ts">
// 无边框浅纸主题标签组，统一前缀与超长截断提示
defineProps<{ topics: readonly string[] }>()
</script>

<template>
  <span class="topic-tag-list">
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
</style>
