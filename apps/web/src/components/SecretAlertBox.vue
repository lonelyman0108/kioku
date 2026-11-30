<script setup lang="ts">
import { computed } from 'vue'

import { maskSecretSnippet } from '../credentials'
import { icons } from '../icons'
import type { SecretMatch } from '../secretHint'

const props = withDefaults(
  defineProps<{
    matches: readonly SecretMatch[]
    tone?: 'warning' | 'danger'
    title?: string
    actionLabel?: string
    disabled?: boolean
  }>(),
  {
    tone: 'warning',
    title: undefined,
    actionLabel: '转存为凭据并替换',
    disabled: false,
  },
)

const emit = defineEmits<{
  capture: [match: SecretMatch]
}>()

const headingText = computed(() => {
  if (props.title) return props.title
  if (props.tone === 'danger') {
    return `检测到 ${props.matches.length} 处疑似明文凭据，建议先转存为托管凭据并用占位符替换`
  }
  return `正文疑似包含 ${props.matches.length} 处明文凭据，建议改存托管凭据并用占位符替换`
})
</script>

<template>
  <div
    v-if="matches.length"
    class="secret-alert-box"
    :class="{ 'is-danger': tone === 'danger' }"
    role="status"
  >
    <p class="secret-alert-head">
      <UIcon :name="icons.shieldAlert" class="k-icon-15 secret-alert-icon" aria-hidden="true" />
      <slot name="title">
        <span>{{ headingText }}</span>
      </slot>
    </p>
    <ul class="secret-match-list">
      <li v-for="(m, idx) in matches" :key="`${m.start}-${idx}`" class="secret-match-row">
        <span class="secret-match-info">
          <span class="secret-match-label">{{ m.label }}</span>
          <code class="secret-match-snippet font-mono">{{ maskSecretSnippet(m.match) }}</code>
        </span>
        <slot name="action" :match="m" :index="idx">
          <UButton
            type="button"
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.credentials"
            :disabled="disabled"
            @click="emit('capture', m)"
          >
            {{ actionLabel }}
          </UButton>
        </slot>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.secret-alert-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--ui-warning);
  border-left-width: 3px;
  background: var(--ui-bg-muted);
}
.secret-alert-box.is-danger {
  border-color: var(--ui-error);
  background: color-mix(in srgb, var(--ui-error) 6%, var(--ui-bg));
}
.secret-alert-head {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
  color: var(--ui-warning);
}
.secret-alert-box.is-danger .secret-alert-head {
  color: var(--ui-error);
}
.secret-alert-icon {
  margin-top: 2px;
}
.secret-match-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.secret-match-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--ui-border);
}
.secret-match-info {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.secret-match-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.secret-match-snippet {
  padding: 0 6px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-bright);
  font-size: 12px;
  color: var(--ui-text-toned);
  overflow-wrap: anywhere;
}
</style>
