<script setup lang="ts">
import { intlLocale, t } from '../i18n'
import { icons } from '../icons'

export interface MemoryOutlineSection {
  heading: string
  displayHeading: string
  preview?: string
  charCount: number
}

withDefaults(
  defineProps<{
    sections: readonly MemoryOutlineSection[]
    variant?: 'compact' | 'rail'
  }>(),
  { variant: 'compact' },
)

const emit = defineEmits<{
  jump: [heading: string, index: number]
}>()

const formatSectionChars = (count: number) =>
  t('memories.editor.charCount', { count: count.toLocaleString(intlLocale.value) })
</script>

<template>
  <section v-if="variant === 'rail'" class="rail-section">
    <h2 class="k-rail-heading">
      <UIcon :name="icons.bookOpen" class="k-icon-13 k-icon-muted" aria-hidden="true" />
      <span>{{ t('memories.editor.outlineHeading') }}</span>
      <span class="k-count">{{ sections.length }}</span>
    </h2>
    <ol class="outline-list">
      <li v-for="(sec, idx) in sections" :key="`${idx}-${sec.heading}`">
        <button
          type="button"
          class="outline-btn"
          :title="sec.preview || sec.heading"
          @click="emit('jump', sec.heading, idx)"
        >
          <span class="k-truncate">{{ sec.displayHeading }}</span>
          <span class="k-count shrink-0 tabular-nums">{{ formatSectionChars(sec.charCount) }}</span>
        </button>
      </li>
    </ol>
  </section>

  <details v-else class="k-disclosure compact-toc">
    <summary class="compact-toc-summary">
      <span class="compact-toc-lead">
        <UIcon
          :name="icons.chevronRight"
          class="k-icon-13 k-icon-muted compact-toc-chevron"
          aria-hidden="true"
        />
        <UIcon :name="icons.bookOpen" class="k-icon-13 k-icon-muted" aria-hidden="true" />
        <span>{{ t('memories.editor.outlineHeading') }}</span>
        <span class="k-count">{{ sections.length }}</span>
      </span>
    </summary>
    <ol class="k-disclosure-body compact-toc-list">
      <li v-for="(sec, idx) in sections" :key="`${idx}-${sec.heading}`">
        <button
          type="button"
          class="outline-btn"
          :title="sec.preview || sec.heading"
          @click="emit('jump', sec.heading, idx)"
        >
          <span class="k-truncate">{{ sec.displayHeading }}</span>
          <span class="k-count shrink-0 tabular-nums">{{ formatSectionChars(sec.charCount) }}</span>
        </button>
      </li>
    </ol>
  </details>
</template>

<style scoped>
.rail-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.outline-list {
  display: flex;
  flex-direction: column;
}
.outline-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 4px 2px;
  border-bottom: 1px solid var(--ui-border-muted);
  text-align: left;
  font-size: 13px;
  line-height: 1.45;
  color: var(--ui-text-toned);
  cursor: pointer;
}
.outline-btn:hover {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
}
.outline-btn:hover .k-count {
  color: var(--ui-text-muted);
}
.compact-toc {
  margin-bottom: 16px;
}
.compact-toc-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
  cursor: pointer;
  list-style: none;
}
.compact-toc-summary::-webkit-details-marker {
  display: none;
}
.compact-toc-lead {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.compact-toc-chevron {
  transition: transform 0.12s ease;
}
.compact-toc[open] .compact-toc-chevron {
  transform: rotate(90deg);
}
.compact-toc-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
  gap: 0 18px;
  padding: 4px 10px 8px;
  background: var(--ui-bg);
}
@media (pointer: coarse) {
  .outline-btn,
  .compact-toc-summary {
    min-height: 36px;
  }
}
</style>
