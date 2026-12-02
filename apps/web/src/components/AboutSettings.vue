<script setup lang="ts">
import { COMMIT_SHA, formatBuildInfoText, parseVersionDisplay } from '@kioku/contracts'
import { computed } from 'vue'

import { useCopy } from '../composables/useCopy'
import { useSession } from '../composables/useSession'
import { useI18n } from '../i18n'
import { icons } from '../icons'
import { formatTime } from '../time'
import SettingsPaneShell from './SettingsPaneShell.vue'
import PropertyList, { type Property } from './ui/PropertyList.vue'
import SectionHeading from './ui/SectionHeading.vue'

const { me } = useSession()
const copy = useCopy()
const { t, locale } = useI18n()

const versionDisplay = computed(() => {
  const raw = me.data.value?.version?.trim()
  return raw ? parseVersionDisplay(raw, me.data.value?.commit) : null
})
const fullCommit = computed(() => {
  const raw = me.data.value?.commit?.trim()
  return raw && COMMIT_SHA.test(raw) ? raw.toLowerCase() : null
})
const builtAtIso = computed(() => me.data.value?.builtAt?.trim() || null)
const builtAtText = computed(() => {
  const iso = builtAtIso.value
  if (!iso) return null
  return Number.isNaN(Date.parse(iso)) ? iso : formatTime(iso)
})

const buildProperties = computed<Property[][]>(() => [
  [{ key: 'currentVersion', label: t('settings.about.currentVersion') }],
  [{ key: 'commit', label: t('settings.about.commit') }],
  [{ key: 'builtAt', label: t('settings.about.builtAt') }],
])

function copyBuildInfo() {
  const raw = me.data.value?.version?.trim()
  if (!raw) return
  void copy(
    formatBuildInfoText(
      {
        version: raw,
        commit: me.data.value?.commit,
        builtAt: me.data.value?.builtAt,
      },
      locale.value,
    ),
    { success: t('settings.about.buildInfoCopied') },
  )
}
</script>

<template>
  <SettingsPaneShell
    :title="t('settings.about.title')"
    :subtitle="t('settings.about.subtitle')"
    width="compact"
  >
    <template v-if="versionDisplay" #actions>
      <UButton
        type="button"
        size="sm"
        color="neutral"
        variant="outline"
        :icon="icons.copy"
        class="shrink-0 whitespace-nowrap"
        @click="copyBuildInfo"
      >
        {{ t('settings.about.copyBuildInfo') }}
      </UButton>
    </template>

    <section class="k-section">
      <SectionHeading :title="t('settings.about.buildSection')" :icon="icons.info" :level="2" />
      <PropertyList
        :groups="buildProperties"
        density="compact"
        label-width="minmax(7.5rem, max-content)"
      >
        <template #currentVersion>
          <div v-if="versionDisplay" class="version-value-row">
            <code class="version-full font-mono">{{ versionDisplay.fullVersion }}</code>
            <span
              v-if="versionDisplay.badge && versionDisplay.badge !== versionDisplay.shortCommit"
              class="k-tag font-mono"
              :class="versionDisplay.badgeTone === 'warn' ? 'is-warn' : 'is-neutral'"
            >
              <span>{{ versionDisplay.badge }}</span>
            </span>
          </div>
          <span v-else class="text-muted">—</span>
        </template>
        <template #commit>
          <code
            v-if="versionDisplay?.shortCommit"
            class="version-full font-mono"
            :title="fullCommit ?? versionDisplay.shortCommit"
          >
            {{ versionDisplay.shortCommit }}
          </code>
          <span v-else class="text-muted">—</span>
        </template>
        <template #builtAt>
          <time v-if="builtAtIso && builtAtText" :datetime="builtAtIso" :title="builtAtIso">
            {{ builtAtText }}
          </time>
          <span v-else class="text-muted">—</span>
        </template>
      </PropertyList>
    </section>
  </SettingsPaneShell>
</template>

<style scoped>
.version-value-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.version-full {
  font-size: 13px;
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
</style>
