<script setup lang="ts">
import { t } from '../i18n'
import { icons } from '../icons'
import { VERDICT_NAMES, type CheckRow, type CheckVerdict } from '../setup'
import SectionHeading from './ui/SectionHeading.vue'

defineProps<{ rows: CheckRow[] }>()

const VERDICT_ICONS: Record<CheckVerdict, string> = {
  passed: icons.checkCircle,
  notice: icons.warning,
  blocked: icons.circleX,
}

const VERDICT_CLASSES: Record<CheckVerdict, string> = {
  passed: 'text-success',
  notice: 'text-warning',
  blocked: 'text-error',
}
</script>

<template>
  <section v-if="rows.length" :aria-label="t('auth.setup.checkResults')">
    <SectionHeading :title="t('auth.setup.checkResults')" :level="2" :icon="icons.listChecks" />
    <ul class="checks">
      <li v-for="row in rows" :key="row.key" :data-verdict="row.verdict">
        <span class="check-label">{{ row.label }}</span>
        <span class="check-value">{{ row.value }}</span>
        <span class="check-verdict" :class="VERDICT_CLASSES[row.verdict]">
          <UIcon :name="VERDICT_ICONS[row.verdict]" class="k-icon-14" aria-hidden="true" />
          <span>{{ VERDICT_NAMES[row.verdict] }}</span>
        </span>
        <p v-if="row.detail" class="check-detail">{{ row.detail }}</p>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.checks {
  display: grid;
  grid-template-columns: 7.5rem minmax(0, 1fr) max-content;
  column-gap: 12px;
  margin-top: 4px;
}
.checks li {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
  row-gap: 2px;
  align-items: center;
  padding: 6px 0;
  border-bottom: 1px solid var(--ui-border);
  font-size: 14px;
}
.check-label {
  color: var(--ui-text-muted);
  font-size: 13px;
}
.check-value {
  overflow-wrap: anywhere;
}
.check-verdict {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  font-size: 13px;
}
.check-detail {
  grid-column: 2 / -1;
  color: var(--ui-text-muted);
  font-size: 13px;
}
@media (max-width: 767.98px) {
  .checks {
    grid-template-columns: minmax(0, 1fr) max-content;
  }
  .check-label {
    grid-column: 1 / -1;
  }
  .check-detail {
    grid-column: 1 / -1;
  }
}
</style>
