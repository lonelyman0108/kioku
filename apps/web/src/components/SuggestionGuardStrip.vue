<script setup lang="ts">
import type { CaptureIntegrity } from '@kioku/contracts'

import { icons } from '../icons'

withDefaults(
  defineProps<{
    integrity: CaptureIntegrity | null
    hasLostRefs: boolean
    isTidy: boolean
    hasSecretWarning?: boolean
    integrityMessage: string
    showLinksMetric: boolean
    showCredsMetric: boolean
    linksText: string
    credsText: string
    lengthText: string
    nonContentImpactNote?: string | null
    isMarkStale?: boolean
  }>(),
  {
    hasSecretWarning: false,
    nonContentImpactNote: null,
    isMarkStale: false,
  },
)
</script>

<template>
  <div
    v-if="integrity"
    class="k-guard guard-strip tabular-nums"
    :class="
      hasLostRefs || (!isTidy && integrity.severeShrink)
        ? 'is-err'
        : !hasLostRefs && isTidy && integrity.severeShrink
          ? 'is-warn'
          : hasSecretWarning
            ? ''
            : 'is-ok'
    "
  >
    <span class="guard-status">
      <UIcon
        :name="
          hasLostRefs ? icons.shieldAlert : integrity.severeShrink ? icons.warning : icons.check
        "
        class="k-icon-14 guard-icon"
        aria-hidden="true"
      />
      <span>{{ integrityMessage }}</span>
    </span>
    <span v-if="showLinksMetric" class="guard-meta">{{ linksText }}</span>
    <span v-if="showCredsMetric" class="guard-meta">{{ credsText }}</span>
    <span v-if="lengthText" class="guard-meta">{{ lengthText }}</span>
  </div>
  <div
    v-else-if="nonContentImpactNote"
    class="k-guard impact-bar"
    :class="isMarkStale ? 'is-err' : hasSecretWarning ? '' : 'is-ok'"
  >
    <UIcon
      :name="isMarkStale ? icons.warning : icons.shieldCheck"
      class="k-icon-14 impact-icon"
      aria-hidden="true"
    />
    <span>{{ nonContentImpactNote }}</span>
  </div>
</template>

<style scoped>
.guard-status {
  display: inline-flex;
  align-items: flex-start;
  gap: 5px;
  font-weight: 500;
}
.guard-strip.is-ok .guard-status {
  color: var(--ui-success);
}
.guard-meta {
  color: var(--ui-text-muted);
}
.guard-strip.is-err .guard-meta {
  color: inherit;
}
.guard-icon {
  margin-top: 2px;
}
.impact-bar {
  align-items: flex-start;
  flex-wrap: nowrap;
  gap: 7px;
  font-size: 13px;
  line-height: 1.55;
}
.impact-icon {
  margin-top: 3px;
}
.impact-bar.is-ok .impact-icon {
  color: var(--ui-success);
}
@media (max-height: 760px), (max-width: 767.98px) {
  .guard-strip,
  .impact-bar {
    padding: 5px 10px;
    gap: 4px 10px;
  }
}
</style>
