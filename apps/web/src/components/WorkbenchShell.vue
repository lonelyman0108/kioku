<script setup lang="ts">
import { computed, useSlots, watch } from 'vue'

import { useViewport } from '../composables/useViewport'
import { t } from '../i18n'

const props = withDefaults(
  defineProps<{
    fullscreen?: boolean
    hideList?: boolean
    mobilePane?: 'list' | 'main'
    railTitle?: string
    listLabel?: string
    mainLabel?: string
    mainSurface?: 'default' | 'bright'
  }>(),
  {
    fullscreen: false,
    hideList: false,
    mobilePane: 'list',
    railTitle: undefined,
    listLabel: undefined,
    mainLabel: undefined,
    mainSurface: 'default',
  },
)

const resolvedRailTitle = computed(() => props.railTitle ?? t('ui.workbench.railTitle'))
const resolvedMainLabel = computed(() => props.mainLabel ?? t('ui.workbench.mainLabel'))

const railOpen = defineModel<boolean>('railOpen', { default: false })
const slots = useSlots()
const viewport = useViewport()
const isPhone = computed(() => viewport.value.width < 768)
const compactRail = computed(() => viewport.value.width < 1280)
const isFullscreen = computed(() => props.fullscreen && !isPhone.value)

function openRail() {
  railOpen.value = true
}

function closeRail() {
  railOpen.value = false
}

watch(compactRail, (compact) => {
  if (!compact) railOpen.value = false
})

defineExpose({ isPhone, compactRail })
</script>

<template>
  <div
    class="k-workbench-3col"
    :class="{
      'has-selection': mobilePane === 'main',
      'is-fullscreen': isFullscreen,
      'is-list-hidden': hideList && !isFullscreen,
    }"
  >
    <div class="wb-rail-col">
      <slot name="rail" :in-drawer="false" :close-rail="closeRail" />
    </div>

    <component
      :is="listLabel ? 'section' : 'div'"
      class="wb-list-col"
      :aria-label="listLabel || undefined"
    >
      <slot name="list" :open-rail="openRail" />
    </component>

    <section
      class="wb-main-col"
      :class="{ 'is-bright': mainSurface === 'bright' }"
      :aria-label="resolvedMainLabel"
    >
      <slot name="main" />
    </section>

    <USlideover
      v-model:open="railOpen"
      side="left"
      :title="resolvedRailTitle"
      :ui="{
        content: 'max-w-72 sm:max-w-72',
        body: 'p-0 sm:p-0 flex flex-col min-h-0 overflow-hidden',
      }"
    >
      <template #body>
        <slot v-if="slots['rail-drawer']" name="rail-drawer" :close-rail="closeRail" />
        <slot v-else name="rail" :in-drawer="true" :close-rail="closeRail" />
      </template>
    </USlideover>

    <slot />
  </div>
</template>

<style scoped>
.wb-rail-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border-right: 1px solid var(--ui-border-accented);
}
.wb-list-col {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border-right: 1px solid var(--ui-border-accented);
  background: var(--ui-bg);
}
.wb-main-col {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--ui-bg);
}
.wb-main-col.is-bright {
  background: var(--ui-bg-bright);
}
.k-workbench-3col.is-fullscreen .wb-rail-col,
.k-workbench-3col.is-fullscreen .wb-list-col,
.k-workbench-3col.is-list-hidden .wb-list-col {
  display: none;
}
@media (max-width: 1279.98px) {
  .wb-rail-col {
    display: none;
  }
}
@media (max-width: 767.98px) {
  .wb-list-col {
    border-right: 0;
  }
  .k-workbench-3col.has-selection .wb-list-col {
    display: none;
  }
  .k-workbench-3col:not(.has-selection) .wb-main-col {
    display: none;
  }
}
</style>
