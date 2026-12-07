<script setup lang="ts">
import { parseEpisodeSignals, type EntryDetailResponse } from '@kioku/contracts'
import { computed, ref, useId, watch } from 'vue'

import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import { envDisplayName } from '../labels'
import { runtimeName } from '../runtimes'
import { formatRelative, formatShort, formatTime } from '../time'
import PropertyList, { type Property } from './ui/PropertyList.vue'
import TopicTagList from './ui/TopicTagList.vue'
import WikiText from './ui/WikiText.vue'

type EditorKey = {
  [K in WebMessageKey]: K extends `memories.editor.${infer S}` ? S : never
}[WebMessageKey]
const te = (k: EditorKey, p?: Record<string, string | number>) => t(`memories.editor.${k}`, p)

const props = withDefaults(
  defineProps<{
    entry: EntryDetailResponse['entry']
    isPhone?: boolean
    now?: Date
    expiredNow?: boolean
    latestChangeText?: string | null
    resolvedTitles?: ReadonlyMap<string, { title: string }>
  }>(),
  {
    isPhone: false,
    now: () => new Date(),
    expiredNow: false,
    latestChangeText: null,
    resolvedTitles: () => new Map(),
  },
)

const emit = defineEmits<{
  open: [shortId: string]
}>()

const isDeleted = computed(() => Boolean(props.entry.deletedAt))
const mobilePanelId = useId()
const hasTopics = computed(() => props.entry.topics.length > 0)
const hasScalars = computed(() => Boolean(props.entry.validTo || props.entry.verifiedAt))
const hasDisclosure = computed(() => Boolean(props.entry.disclosure?.trim()))
const hasDesktopMeta = computed(() => hasTopics.value || hasScalars.value || hasDisclosure.value)

const disclosureLabel = computed(() =>
  props.entry.kind === 'episode' ? te('fieldSignals') : te('fieldRecallCue'),
)

const signalGroups = computed(() => {
  if (props.entry.kind !== 'episode' || !hasDisclosure.value) return []
  const parsed = parseEpisodeSignals(props.entry.disclosure)
  const sep = te('semicolonSep')
  const groups: { key: 'directives' | 'facts'; label: string; text: string }[] = []
  if (parsed.directives.length) {
    groups.push({
      key: 'directives',
      label: te('signalPreferences'),
      text: parsed.directives.join(sep),
    })
  }
  if (parsed.facts.length) {
    groups.push({
      key: 'facts',
      label: te('signalFacts'),
      text: parsed.facts.join(sep),
    })
  }
  return groups
})

const scopeKvItems = computed(() => {
  const e = props.entry
  const sep = te('listSep')
  const raw = [
    {
      key: 'project',
      icon: icons.project,
      label: t('memories.scope.project'),
      value: e.projects.join(sep),
      mono: true,
    },
    {
      key: 'env',
      icon: icons.env,
      label: t('memories.scope.env'),
      value: e.envs.map(envDisplayName).join(sep),
      mono: true,
    },
    {
      key: 'realm',
      icon: icons.realm,
      label: t('memories.scope.realm'),
      value: e.realms.join(sep),
      mono: true,
    },
    {
      key: 'runtime',
      icon: icons.terminal,
      label: t('memories.scope.runtime'),
      value: e.runtimes.map(runtimeName).join(sep),
      mono: false,
    },
  ]
  return raw.filter((item) => item.value.length > 0)
})

const mobileMetaExpanded = ref(false)
watch(
  () => props.entry.shortId,
  () => {
    mobileMetaExpanded.value = false
  },
)

const showMobileScope = computed(() => isDeleted.value && scopeKvItems.value.length > 0)

const hasMobileFoldableMeta = computed(() =>
  Boolean(
    props.entry.topics.length > 3 ||
    hasDisclosure.value ||
    props.latestChangeText ||
    props.entry.validTo ||
    props.entry.verifiedAt ||
    showMobileScope.value,
  ),
)

const mobileMetaFoldHint = computed(() => {
  const parts: string[] = []
  if (props.entry.topics.length > 3) {
    parts.push(te('moreTopics', { count: props.entry.topics.length - 3 }))
  }
  if (hasDisclosure.value) parts.push(disclosureLabel.value)
  if (props.latestChangeText) parts.push(te('latestChange'))
  if (props.entry.validTo) parts.push(te('fieldValidTo'))
  if (props.entry.verifiedAt) parts.push(te('verified'))
  if (showMobileScope.value) {
    parts.push(t('memories.create.fieldScope'))
  }
  return parts.join(' · ')
})

const mobileMetaProperties = computed<Property[]>(() => {
  const e = props.entry
  const list: Property[] = []
  if (showMobileScope.value) {
    list.push({ key: 'scope', label: te('metaScope'), icon: icons.sliders })
  }
  if (hasTopics.value) {
    list.push({ key: 'topics', label: t('memories.create.fieldTopics'), icon: icons.topic })
  }
  if (hasDisclosure.value) {
    list.push({ key: 'disclosure', label: disclosureLabel.value, icon: icons.trigger })
  }
  if (props.latestChangeText) {
    list.push({ key: 'latestChange', label: te('latestChange'), icon: icons.history })
  }
  if (e.validTo) list.push({ key: 'validTo', label: te('fieldValidTo'), icon: icons.clock })
  if (e.verifiedAt) {
    list.push({ key: 'verifiedAt', label: te('verified'), icon: icons.shieldCheck })
  }
  return list
})
</script>

<template>
  <template v-if="isPhone">
    <div v-if="hasTopics && !mobileMetaExpanded" class="mobile-topics-inline">
      <UIcon :name="icons.topic" class="k-icon-12 k-icon-muted" aria-hidden="true" />
      <TopicTagList :topics="entry.topics.slice(0, 3)" />
    </div>

    <div v-if="hasMobileFoldableMeta" class="k-disclosure mobile-meta-fold">
      <button
        type="button"
        class="mobile-meta-toggle"
        :aria-expanded="mobileMetaExpanded"
        :aria-controls="mobilePanelId"
        @click="mobileMetaExpanded = !mobileMetaExpanded"
      >
        <span class="mobile-meta-lead">
          <UIcon
            :name="mobileMetaExpanded ? icons.chevronDown : icons.chevronRight"
            class="k-icon-14 k-icon-muted"
            aria-hidden="true"
          />
          <span>{{ te('metaDetails') }}</span>
        </span>
        <span class="k-truncate mobile-meta-hint">{{ mobileMetaFoldHint }}</span>
      </button>
      <PropertyList
        v-if="mobileMetaExpanded && mobileMetaProperties.length"
        :id="mobilePanelId"
        :groups="[mobileMetaProperties]"
        density="compact"
        :divided="false"
        class="mobile-meta-panel"
      >
        <template #scope>
          <span class="meta-kv-row">
            <span class="meta-kv-track">
              <span
                v-for="(item, idx) in scopeKvItems"
                :key="item.key"
                class="k-meta-kv meta-kv-item"
                :title="`${item.label} ${item.value}`"
              >
                <span v-if="idx > 0" class="k-meta-sep meta-kv-sep" aria-hidden="true" />
                <span class="k-meta-kv-key">
                  <UIcon :name="item.icon" class="k-icon-12" aria-hidden="true" />
                  <span>{{ item.label }}</span>
                </span>
                <span class="k-meta-kv-val" :class="{ 'font-mono': item.mono }">{{
                  item.value
                }}</span>
              </span>
            </span>
          </span>
        </template>
        <template #topics>
          <TopicTagList :topics="entry.topics" />
        </template>
        <template #disclosure>
          <div v-if="signalGroups.length" class="signal-groups">
            <div v-for="group in signalGroups" :key="group.key" class="signal-group">
              <span class="signal-kind">{{ group.label }}</span>
              <span class="signal-text">{{ group.text }}</span>
            </div>
          </div>
          <template v-else>{{ entry.disclosure }}</template>
        </template>
        <template #latestChange>
          <WikiText
            v-if="latestChangeText"
            :text="latestChangeText"
            :titles="resolvedTitles"
            compact
            @open="emit('open', $event)"
          />
        </template>
        <template #validTo>
          <span
            class="tabular-nums"
            :class="{ 'text-warning': expiredNow }"
            :title="entry.validTo ? formatTime(entry.validTo) : undefined"
            >{{ entry.validTo ? formatShort(entry.validTo, now) : '' }}</span
          >
        </template>
        <template #verifiedAt>
          <span
            class="tabular-nums"
            :title="entry.verifiedAt ? formatTime(entry.verifiedAt) : undefined"
            >{{ entry.verifiedAt ? formatRelative(entry.verifiedAt, now) : '' }}</span
          >
        </template>
      </PropertyList>
    </div>
  </template>

  <section v-else-if="hasDesktopMeta" class="read-meta-bar" :aria-label="te('metaDetails')">
    <div v-if="hasTopics || hasScalars" class="meta-top-row">
      <div class="meta-top-track">
        <div v-if="hasTopics" class="meta-topics meta-top-item">
          <span class="meta-label">
            <UIcon :name="icons.topic" class="k-icon-12 k-icon-muted" aria-hidden="true" />
            <span>{{ t('memories.create.fieldTopics') }}</span>
          </span>
          <TopicTagList :topics="entry.topics" />
        </div>

        <div v-if="hasScalars" class="meta-top-item meta-top-slot">
          <span v-if="hasTopics" class="k-meta-sep meta-lead-sep" aria-hidden="true" />
          <div class="meta-scalars">
            <div class="meta-scalars-track">
              <span v-if="entry.validTo" class="k-meta-kv meta-top-item">
                <span class="k-meta-kv-key">
                  <UIcon :name="icons.clock" class="k-icon-12" aria-hidden="true" />
                  <span>{{ te('fieldValidTo') }}</span>
                </span>
                <span
                  class="k-meta-kv-val tabular-nums"
                  :class="{ 'text-warning': expiredNow }"
                  :title="formatTime(entry.validTo)"
                >
                  {{ formatShort(entry.validTo, now) }}
                </span>
              </span>
              <span v-if="entry.verifiedAt" class="k-meta-kv meta-top-item">
                <span v-if="entry.validTo" class="k-meta-sep meta-lead-sep" aria-hidden="true" />
                <span class="k-meta-kv-key">
                  <UIcon :name="icons.shieldCheck" class="k-icon-12" aria-hidden="true" />
                  <span>{{ te('verified') }}</span>
                </span>
                <span class="k-meta-kv-val tabular-nums" :title="formatTime(entry.verifiedAt)">
                  {{ formatRelative(entry.verifiedAt, now) }}
                </span>
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div v-if="hasDisclosure" class="meta-row meta-disclosure-row">
      <span class="meta-label">
        <UIcon :name="icons.trigger" class="k-icon-12 k-icon-muted" aria-hidden="true" />
        <span>{{ disclosureLabel }}</span>
      </span>
      <div v-if="signalGroups.length" class="signal-groups">
        <div v-for="group in signalGroups" :key="group.key" class="signal-group">
          <span class="signal-kind">{{ group.label }}</span>
          <span class="signal-text">{{ group.text }}</span>
        </div>
      </div>
      <p v-else class="meta-disclosure-text">{{ entry.disclosure }}</p>
    </div>
  </section>
</template>

<style scoped>
.read-meta-bar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 10px;
  margin-bottom: 14px;
  border-bottom: 1px solid var(--ui-border);
}
/* 折行时用负左外边距配合 overflow-x: clip 裁掉落在行首的前导竖线，避免出现孤立分隔符 */
.meta-top-row {
  overflow-x: clip;
  min-width: 0;
}
.meta-top-track {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-start;
  row-gap: 6px;
  margin-left: -21px;
  min-width: 0;
}
.meta-top-item {
  position: relative;
  padding-left: 21px;
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
}
.meta-lead-sep {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
}
.meta-topics {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.meta-topics > .meta-label {
  padding-block: 1px;
}
.meta-top-slot {
  display: inline-flex;
  align-items: center;
}
.meta-scalars {
  overflow-x: clip;
  min-width: 0;
  max-width: 100%;
}
.meta-scalars-track {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  row-gap: 4px;
  margin-left: -21px;
  min-width: 0;
}
.meta-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.meta-label {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  flex: none;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.meta-label :deep([class*='k-icon']) {
  align-self: center;
}
.meta-kv-row {
  display: block;
  overflow-x: clip;
  min-width: 0;
  max-width: 100%;
}
.meta-kv-track {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  row-gap: 4px;
  margin-left: -17px;
  min-width: 0;
}
.meta-kv-item {
  position: relative;
  padding-left: 17px;
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
}
.meta-kv-sep {
  position: absolute;
  left: 8px;
  top: 50%;
  transform: translateY(-50%);
}
.signal-groups {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.signal-group {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}
.signal-kind {
  flex: none;
  padding: 1px 7px;
  border: 0;
  background: var(--ui-bg-elevated);
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-toned);
  white-space: nowrap;
}
.signal-text {
  flex: 1 1 0;
  min-width: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--ui-text);
  overflow-wrap: anywhere;
}
.meta-disclosure-text {
  flex: 1 1 0;
  min-width: 0;
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--ui-text);
  overflow-wrap: anywhere;
}
.mobile-topics-inline {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
  margin-bottom: 8px;
}
.mobile-topics-inline > :deep([class*='k-icon']) {
  margin-top: 4px;
}
.mobile-meta-fold {
  margin-bottom: 10px;
}
.mobile-meta-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  font-size: 12px;
  color: var(--ui-text-highlighted);
  text-align: left;
  cursor: pointer;
}
.mobile-meta-toggle:hover {
  background: var(--ui-bg-elevated);
}
.mobile-meta-lead {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  font-weight: 500;
  white-space: nowrap;
}
.mobile-meta-hint {
  color: var(--ui-text-muted);
}
.mobile-meta-panel {
  padding: 8px 10px;
  border-top: 1px solid var(--ui-border);
  background: var(--ui-bg);
}
</style>
