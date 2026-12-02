<script setup lang="ts">
import type { BootMode } from '@kioku/contracts'
import { computed } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'
import { bootModeIcons, bootModeLabels, envDisplayName } from '../labels'
import { runtimeName } from '../runtimes'
import type { SceneScopeValue } from './SceneScopePicker.vue'
import TopicTagList from './ui/TopicTagList.vue'

export interface WidenedScopeFlags {
  projects: boolean
  envs: boolean
  runtimes: boolean
}

const props = withDefaults(
  defineProps<{
    scope: SceneScopeValue
    widened?: WidenedScopeFlags
    proposedBootMode?: BootMode | null
    topics?: readonly string[]
    disclosure?: string | null
    disclosureLabel?: string
    sourceDeviceKeys?: readonly string[]
    showSourceDevices?: boolean
    provenanceProjects?: readonly string[]
    highRisk?: boolean
  }>(),
  {
    widened: () => ({ projects: false, envs: false, runtimes: false }),
    proposedBootMode: null,
    topics: () => [],
    disclosure: null,
    disclosureLabel: undefined,
    sourceDeviceKeys: () => [],
    showSourceDevices: false,
    provenanceProjects: () => [],
    highRisk: false,
  },
)

interface ScopeDimensionRow {
  key: 'projects' | 'envs' | 'realms' | 'runtimes'
  icon: string
  label: string
  text: string
  mono: boolean
  widened: boolean
  widenedLabel: string
}

const sep = computed(() => t('organize.card.listSep'))

const visibleScopeRows = computed<ScopeDimensionRow[]>(() => {
  const s = props.scope
  const w = props.widened
  const rows: ScopeDimensionRow[] = [
    {
      key: 'projects',
      icon: icons.project,
      label: t('organize.card.scopeProject'),
      text: s.projects.join(sep.value),
      mono: true,
      widened: w.projects,
      widenedLabel: t('organize.card.widenedProjects'),
    },
    {
      key: 'envs',
      icon: icons.env,
      label: t('organize.card.scopeEnv'),
      text: s.envs.map(envDisplayName).join(sep.value),
      mono: true,
      widened: w.envs,
      widenedLabel: t('organize.card.widenedEnvs'),
    },
    {
      key: 'realms',
      icon: icons.realm,
      label: t('organize.card.scopeRealm'),
      text: s.realms.join(sep.value),
      mono: true,
      widened: false,
      widenedLabel: '',
    },
    {
      key: 'runtimes',
      icon: icons.terminal,
      label: t('organize.card.scopeRuntime'),
      text: s.runtimes.map(runtimeName).join(sep.value),
      mono: false,
      widened: w.runtimes,
      widenedLabel: t('organize.card.widenedRuntimes'),
    },
  ]
  return rows.filter((row) => row.text.length > 0 || row.widened)
})

const isGlobalScope = computed(() => visibleScopeRows.value.length === 0)

const activeBootMode = computed<BootMode | null>(() =>
  props.proposedBootMode && props.proposedBootMode !== 'none' ? props.proposedBootMode : null,
)

const bootModeBadgeText = computed(() =>
  activeBootMode.value
    ? `${t('organize.card.proposedBootMode')}${t('organize.card.colon')}${bootModeLabels[activeBootMode.value]}`
    : '',
)

const distinctProvenanceProjectsText = computed(() => {
  const unique = [...new Set(props.provenanceProjects.filter(Boolean))]
  if (!unique.length) return ''
  const written = new Set(props.scope.projects)
  const differs = unique.length !== written.size || unique.some((item) => !written.has(item))
  if (!differs) return ''
  return unique.join(sep.value)
})

const sourceDevicesText = computed(() =>
  props.showSourceDevices && props.sourceDeviceKeys.length
    ? props.sourceDeviceKeys.join(sep.value)
    : '',
)

const cleanDisclosure = computed(() => props.disclosure?.trim() || '')

const hasScopeDetailRows = computed(
  () =>
    !isGlobalScope.value ||
    Boolean(distinctProvenanceProjectsText.value) ||
    Boolean(sourceDevicesText.value),
)

const hasRightPane = computed(() => Boolean(cleanDisclosure.value || props.topics.length > 0))
</script>

<template>
  <div class="scope-matrix-wrap">
    <div class="scope-matrix" :class="{ 'is-single': !hasRightPane, 'is-high-risk': highRisk }">
      <div class="matrix-pane">
        <div class="matrix-pane-head">
          <span class="matrix-pane-title">
            <UIcon :name="icons.sliders" class="k-icon-12" aria-hidden="true" />
            <span>{{ t('organize.card.scopeToWrite') }}</span>
          </span>
          <span v-if="activeBootMode" class="k-tag is-ok" :title="bootModeBadgeText">
            <UIcon :name="bootModeIcons[activeBootMode]" class="k-icon-12" aria-hidden="true" />
            <span>{{ bootModeBadgeText }}</span>
          </span>
        </div>

        <div
          v-if="isGlobalScope"
          class="matrix-global-line"
          :class="{ 'has-following': hasScopeDetailRows }"
        >
          <UIcon :name="icons.globe" class="k-icon-13 k-icon-muted" aria-hidden="true" />
          <span>{{ t('organize.card.scopeGlobal') }}</span>
        </div>

        <dl v-if="hasScopeDetailRows" class="matrix-scope-dl">
          <div v-for="row in visibleScopeRows" :key="row.key" class="matrix-scope-row">
            <dt class="matrix-scope-dt">
              <UIcon :name="row.icon" class="k-icon-12" aria-hidden="true" />
              <span>{{ row.label }}</span>
            </dt>
            <dd class="matrix-scope-dd">
              <span v-if="row.widened" class="k-tag is-warn" :title="row.widenedLabel">
                <UIcon :name="icons.globe" class="k-icon-12" aria-hidden="true" />
                <span>{{ row.widenedLabel }}</span>
              </span>
              <span v-else class="scope-val" :class="{ 'font-mono': row.mono }" :title="row.text">{{
                row.text
              }}</span>
            </dd>
          </div>

          <div v-if="distinctProvenanceProjectsText" class="matrix-scope-row">
            <dt class="matrix-scope-dt">
              <UIcon :name="icons.history" class="k-icon-12" aria-hidden="true" />
              <span>{{ t('organize.card.provenanceLabel') }}</span>
            </dt>
            <dd class="matrix-scope-dd">
              <span class="scope-val" :title="distinctProvenanceProjectsText">
                {{
                  t('organize.card.provenanceProjects', {
                    projects: distinctProvenanceProjectsText,
                  })
                }}
              </span>
            </dd>
          </div>

          <div v-if="sourceDevicesText" class="matrix-scope-row">
            <dt class="matrix-scope-dt">
              <UIcon :name="icons.deviceDesktop" class="k-icon-12" aria-hidden="true" />
              <span>{{ t('organize.card.sourceDevice') }}</span>
            </dt>
            <dd class="matrix-scope-dd">
              <span class="scope-val font-mono" :title="sourceDevicesText">
                {{ sourceDevicesText }}
              </span>
            </dd>
          </div>
        </dl>
      </div>

      <div v-if="hasRightPane" class="matrix-pane">
        <div class="matrix-pane-head">
          <span class="matrix-pane-title">
            <UIcon :name="icons.trigger" class="k-icon-12" aria-hidden="true" />
            <span>{{ t('organize.card.retrievalAndTopics') }}</span>
          </span>
        </div>

        <div v-if="cleanDisclosure" class="matrix-right-block">
          <span class="matrix-sub-kicker">
            <UIcon :name="icons.trigger" class="k-icon-12" aria-hidden="true" />
            <span>{{ disclosureLabel || t('organize.card.disclosure') }}</span>
          </span>
          <p class="matrix-disclosure-body">{{ cleanDisclosure }}</p>
        </div>

        <div v-if="topics.length" class="matrix-right-block">
          <span class="matrix-sub-kicker">
            <UIcon :name="icons.topic" class="k-icon-12" aria-hidden="true" />
            <span>{{ t('organize.card.fieldTopics') }}</span>
          </span>
          <TopicTagList :topics="topics" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.scope-matrix-wrap {
  container-type: inline-size;
  min-width: 0;
}
.scope-matrix {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
  gap: 1px;
  background: var(--ui-border);
  border: 1px solid var(--ui-border);
  border-top: 1px solid var(--ui-rule);
  min-width: 0;
}
.scope-matrix.is-single {
  grid-template-columns: minmax(0, 1fr);
}
.scope-matrix.is-high-risk {
  border-top: 2px solid var(--ui-warning);
  border-left: 3px solid var(--ui-warning);
}
.matrix-pane {
  display: flex;
  flex-direction: column;
  background: var(--ui-bg);
  min-width: 0;
}
.matrix-pane-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-muted);
  min-width: 0;
}
.matrix-pane-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--ui-text-highlighted);
}
.matrix-scope-dl {
  display: grid;
  grid-template-columns: minmax(4.5rem, max-content) minmax(0, 1fr);
  column-gap: 12px;
  margin: 0;
  padding: 4px 12px;
  min-width: 0;
}
.matrix-scope-row {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: subgrid;
  column-gap: 12px;
  row-gap: 2px;
  align-items: baseline;
  padding: 5px 0;
  border-bottom: 1px solid var(--ui-border-muted);
  min-width: 0;
}
.matrix-scope-row:last-child {
  border-bottom: 0;
}
.matrix-scope-dt {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.matrix-scope-dt :deep([class*='k-icon']) {
  align-self: center;
}
.matrix-scope-dd {
  margin: 0;
  min-width: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
.scope-val {
  display: block;
  min-width: 0;
  max-width: 100%;
  font-weight: 500;
  overflow-wrap: anywhere;
}
.matrix-global-line {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 9px 12px;
  font-size: 13px;
  color: var(--ui-text-toned);
}
.matrix-global-line.has-following {
  padding-bottom: 7px;
  border-bottom: 1px solid var(--ui-border-muted);
}
.matrix-right-block {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--ui-border-muted);
  min-width: 0;
}
.matrix-right-block:last-child {
  border-bottom: 0;
}
.matrix-sub-kicker {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-muted);
}
.matrix-disclosure-body {
  margin: 0;
  font-size: 14px;
  line-height: 1.6;
  color: var(--ui-text);
  overflow-wrap: anywhere;
}

@container (max-width: 679.98px) {
  .scope-matrix {
    grid-template-columns: minmax(0, 1fr);
  }
}

@container (max-width: 360px) {
  .matrix-scope-dl {
    grid-template-columns: minmax(0, 1fr);
  }
  .matrix-scope-dt {
    white-space: normal;
  }
}
</style>
