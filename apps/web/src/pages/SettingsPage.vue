<script setup lang="ts">
import {
  COMMIT_SHA,
  formatBuildInfoText,
  parseVersionDisplay,
  type ModelKind,
  type ModelRef,
  type ModelsSettingsResponse,
} from '@kioku/contracts'
import { useQuery } from '@tanstack/vue-query'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

import { api } from '../api/endpoints'
import AccountDataSettings from '../components/AccountDataSettings.vue'
import DataTransferPanel from '../components/DataTransferPanel.vue'
import KeysSettings from '../components/KeysSettings.vue'
import ModelSettings from '../components/ModelSettings.vue'
import ModelUsageSettings from '../components/ModelUsageSettings.vue'
import PropertyList, { type Property } from '../components/ui/PropertyList.vue'
import { useUnsavedChangesGuard } from '../composables/unsavedChanges'
import { useCopy } from '../composables/useCopy'
import { useSession } from '../composables/useSession'
import { activeLocale, t } from '../i18n'
import { icons } from '../icons'
import { resolveSettingsSection, settingsRoute, type SettingsSection } from '../routes'
import { formatTime } from '../time'

const route = useRoute()
const { me } = useSession()

const section = computed<SettingsSection>(() =>
  resolveSettingsSection(route.params.tab, route.params.sub, route.query.sub),
)

const isModelSection = (value: SettingsSection): value is 'models' | 'routing' | 'schedule' =>
  value === 'models' || value === 'routing' || value === 'schedule'

function isModelRefActive(
  data: ModelsSettingsResponse,
  ref: ModelRef | null,
  kind: ModelKind,
): boolean {
  if (!ref) return false
  const provider = data.providers.find((p) => p.id === ref.providerId)
  if (!provider || !provider.enabled) return false
  return provider.models.some((m) => m.id === ref.modelId && m.kind === kind)
}

// 与子视图共用查询缓存，用于左目录轨状态微标
const keysQuery = useQuery({
  queryKey: ['api-keys'] as const,
  queryFn: () => api.keys(),
  staleTime: 30_000,
})

const modelsQuery = useQuery({
  queryKey: ['models-settings'] as const,
  queryFn: () => api.modelsSettings(),
  staleTime: 30_000,
})

const sessionsQuery = useQuery({
  queryKey: ['auth-sessions'] as const,
  queryFn: () => api.sessions(),
  staleTime: 30_000,
})

const usage24hQuery = useQuery({
  queryKey: ['model-usage-overview', '24h', 'all'] as const,
  queryFn: () => api.modelUsageOverview({ range: '24h' }),
  staleTime: 30_000,
})

const activeKeyCount = computed(() => {
  const items = keysQuery.data.value?.items
  if (!items) return null
  return items.filter((k) => !k.revokedAt).length
})

const modelsLibraryMeta = computed<{ text: string; tone: 'ok' | 'warn' | 'muted' } | null>(() => {
  const data = modelsQuery.data.value
  if (!data) return null
  const totalModels = data.providers.reduce((sum, provider) => sum + provider.models.length, 0)
  if (totalModels <= 0) return { text: t('settings.page.unconfigured'), tone: 'warn' }
  return { text: String(totalModels), tone: 'muted' }
})

const routingMeta = computed<{ text: string; tone: 'ok' | 'warn' | 'muted' } | null>(() => {
  const data = modelsQuery.data.value
  if (!data) return null
  const embedReady = isModelRefActive(data, data.bindings.embedding.modelRef, 'embedding')
  const organizeReady = isModelRefActive(data, data.bindings.organize.modelRef, 'chat_llm')
  const fastReady =
    data.bindings.fast.mode === 'inherit'
      ? organizeReady
      : isModelRefActive(data, data.bindings.fast.modelRef, 'chat_llm')
  const readyCount = (embedReady ? 1 : 0) + (fastReady ? 1 : 0) + (organizeReady ? 1 : 0)
  if (readyCount === 0) return { text: t('settings.page.unconfigured'), tone: 'warn' }
  const { total, embedded } = data.embeddingCoverage
  if (embedReady && total > 0 && embedded < total) {
    const pct = Math.round((embedded / total) * 100)
    return { text: t('settings.page.indexProgress', { pct }), tone: 'warn' }
  }
  if (readyCount === 3) return { text: '3/3', tone: 'ok' }
  return { text: `${readyCount}/3`, tone: 'muted' }
})

const scheduleMeta = computed<{ text: string; tone: 'ok' | 'warn' | 'muted' } | null>(() => {
  const dream = modelsQuery.data.value?.dream
  if (!dream) return null
  const enabled =
    (dream.enabled ? 1 : 0) + (dream.crossMemory?.enabled ? 1 : 0) + (dream.tidy?.enabled ? 1 : 0)
  return { text: `${enabled}/3`, tone: 'muted' }
})

const usageMeta = computed<{ text: string; tone: 'ok' | 'warn' | 'error' | 'muted' } | null>(() => {
  const errCount = usage24hQuery.data.value?.summary.errorCalls ?? 0
  if (errCount <= 0) return null
  return { text: String(errCount), tone: 'error' }
})

const sessionCount = computed(() => sessionsQuery.data.value?.items.length ?? null)

interface SettingsNavItem {
  value: SettingsSection
  label: string
  icon: string
  meta?: { text: string; tone: 'ok' | 'warn' | 'error' | 'muted' } | null
}

interface SettingsNavGroup {
  id: string
  label: string
  items: SettingsNavItem[]
}

const navGroups = computed<SettingsNavGroup[]>(() => [
  {
    id: 'connect',
    label: t('settings.page.groupConnect'),
    items: [
      {
        value: 'keys',
        label: t('settings.page.navKeys'),
        icon: icons.terminal,
        meta:
          activeKeyCount.value !== null
            ? { text: String(activeKeyCount.value), tone: 'muted' }
            : null,
      },
    ],
  },
  {
    id: 'models',
    label: t('settings.page.groupModels'),
    items: [
      {
        value: 'models',
        label: t('settings.page.navModels'),
        icon: icons.models,
        meta: modelsLibraryMeta.value,
      },
      {
        value: 'routing',
        label: t('settings.page.navRouting'),
        icon: icons.sliders,
        meta: routingMeta.value,
      },
      {
        value: 'schedule',
        label: t('settings.page.navSchedule'),
        icon: icons.clock,
        meta: scheduleMeta.value,
      },
      {
        value: 'usage',
        label: t('settings.page.navUsage'),
        icon: icons.barChart,
        meta: usageMeta.value,
      },
    ],
  },
  {
    id: 'account',
    label: t('settings.page.groupAccount'),
    items: [
      {
        value: 'account',
        label: t('settings.page.navAccount'),
        icon: icons.account,
        meta:
          sessionCount.value !== null ? { text: String(sessionCount.value), tone: 'muted' } : null,
      },
      {
        value: 'transfer',
        label: t('settings.page.navTransfer'),
        icon: icons.archive,
        meta: null,
      },
    ],
  },
])

const flatNavItems = computed(() => navGroups.value.flatMap((group) => group.items))

const copy = useCopy()
const versionPopoverOpen = ref(false)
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
const buildInfoGroups = computed<Property[][]>(() => {
  const display = versionDisplay.value
  if (!display) return []
  return [
    [
      {
        key: 'version',
        label: t('settings.page.buildVersion'),
        value: display.fullVersion,
        mono: true,
      },
      {
        key: 'commit',
        label: t('settings.page.buildCommit'),
        mono: true,
      },
      {
        key: 'builtAt',
        label: t('settings.page.buildTime'),
      },
    ],
  ]
})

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
      activeLocale.value,
    ),
    { success: t('settings.page.buildInfoCopied') },
  )
}

const modelsDirty = ref(false)
const usageDirty = ref(false)
const accountDirty = ref(false)
const transferDirty = ref(false)
const hasDirtyForm = computed(
  () => modelsDirty.value || usageDirty.value || accountDirty.value || transferDirty.value,
)

useUnsavedChangesGuard(hasDirtyForm, {
  leavesOn: (to, from) =>
    to.name !== from.name ||
    resolveSettingsSection(to.params.tab, to.params.sub, to.query.sub) !==
      resolveSettingsSection(from.params.tab, from.params.sub, from.query.sub),
})

const mobileStripRef = ref<HTMLElement | null>(null)
const mobileNavCanScrollLeft = ref(false)
const mobileNavCanScrollRight = ref(false)
let mobileNavResizeObserver: ResizeObserver | null = null
const mobileNavMedia =
  typeof window !== 'undefined' ? window.matchMedia('(max-width: 1023.98px)') : null

function updateMobileNavFade() {
  const el = mobileStripRef.value
  if (!el) {
    mobileNavCanScrollLeft.value = false
    mobileNavCanScrollRight.value = false
    return
  }
  mobileNavCanScrollLeft.value = el.scrollLeft > 4
  mobileNavCanScrollRight.value = el.scrollWidth - el.clientWidth - el.scrollLeft > 4
}

function scrollActiveMobileNav() {
  void nextTick(() => {
    const activeLink = mobileStripRef.value?.querySelector<HTMLElement>('[aria-current="page"]')
    if (activeLink && typeof activeLink.scrollIntoView === 'function') {
      activeLink.scrollIntoView({ inline: 'center', block: 'nearest' })
    }
    updateMobileNavFade()
  })
}

function onMobileNavMediaChange(event: MediaQueryListEvent) {
  if (event.matches) scrollActiveMobileNav()
}

watch(section, () => {
  modelsDirty.value = false
  usageDirty.value = false
  accountDirty.value = false
  transferDirty.value = false
  scrollActiveMobileNav()
})

onMounted(() => {
  scrollActiveMobileNav()
  mobileNavMedia?.addEventListener('change', onMobileNavMediaChange)
  const el = mobileStripRef.value
  if (el && typeof ResizeObserver !== 'undefined') {
    mobileNavResizeObserver = new ResizeObserver(() => updateMobileNavFade())
    mobileNavResizeObserver.observe(el)
    if (el.firstElementChild) mobileNavResizeObserver.observe(el.firstElementChild)
  }
})

onBeforeUnmount(() => {
  mobileNavMedia?.removeEventListener('change', onMobileNavMediaChange)
  mobileNavResizeObserver?.disconnect()
  mobileNavResizeObserver = null
})
</script>

<template>
  <div class="settings-page">
    <div class="k-frame-1840 settings-shell">
      <div class="settings-workspace">
        <!-- 宽屏左侧 216px 目录轨 -->
        <aside class="k-index-rail settings-vnav" :aria-label="t('settings.page.navAria')">
          <div class="k-rail-scroll">
            <template v-for="(group, idx) in navGroups" :key="group.id">
              <div v-if="idx > 0" class="k-rail-divider" aria-hidden="true" />
              <div class="k-rail-section-title">{{ group.label }}</div>
              <nav class="tree-list" :aria-label="group.label">
                <RouterLink
                  v-for="item in group.items"
                  :key="item.value"
                  :to="settingsRoute(item.value)"
                  class="k-tree-item"
                  :class="{ 'is-active': section === item.value }"
                  :aria-current="section === item.value ? 'page' : undefined"
                >
                  <span class="tree-lead">
                    <UIcon :name="item.icon" class="k-icon-14 k-icon-muted" aria-hidden="true" />
                    <span class="k-truncate">{{ item.label }}</span>
                  </span>
                  <span
                    v-if="item.meta"
                    class="k-count tree-meta"
                    :class="{
                      'is-ok': item.meta.tone === 'ok',
                      'is-warn': item.meta.tone === 'warn',
                      'is-error': item.meta.tone === 'error',
                    }"
                  >
                    {{ item.meta.text }}
                  </span>
                </RouterLink>
              </nav>
            </template>
          </div>
          <footer v-if="versionDisplay" class="rail-foot-min">
            <UPopover
              v-model:open="versionPopoverOpen"
              :content="{ side: 'top', align: 'start', sideOffset: 6 }"
            >
              <button
                type="button"
                class="version-trigger"
                :title="versionDisplay.fullVersion"
                :aria-label="t('settings.page.versionAria')"
                :aria-expanded="versionPopoverOpen"
              >
                <span class="inline-flex min-w-0 items-center gap-1.5">
                  <span class="version-primary font-mono">{{ versionDisplay.primary }}</span>
                  <span
                    v-if="versionDisplay.badge"
                    class="k-tag version-badge font-mono"
                    :class="versionDisplay.badgeTone === 'warn' ? 'is-warn' : 'is-neutral'"
                  >
                    {{ versionDisplay.badge }}
                  </span>
                </span>
                <UIcon :name="icons.info" class="k-icon-13 version-info-icon" aria-hidden="true" />
              </button>

              <template #content>
                <div class="k-popover w-[min(21rem,calc(100vw-2rem))]">
                  <div class="k-popover-head">
                    <span
                      class="inline-flex min-w-0 items-center gap-1.5 text-[13px] font-semibold text-highlighted"
                    >
                      <UIcon :name="icons.info" class="k-icon-14 k-icon-muted" aria-hidden="true" />
                      <span>{{ t('settings.page.buildInfoTitle') }}</span>
                    </span>
                    <span
                      v-if="versionDisplay.badge"
                      class="k-tag font-mono"
                      :class="versionDisplay.badgeTone === 'warn' ? 'is-warn' : 'is-neutral'"
                      :title="versionDisplay.badge"
                    >
                      <span>{{ versionDisplay.badge }}</span>
                    </span>
                  </div>
                  <div class="k-popover-body">
                    <PropertyList
                      :groups="buildInfoGroups"
                      density="compact"
                      :divided="false"
                      stack="never"
                      label-width="minmax(4rem, max-content)"
                      class="build-info-props"
                    >
                      <template #version>
                        <span class="text-highlighted">{{ versionDisplay.fullVersion }}</span>
                      </template>
                      <template #commit>
                        <span
                          v-if="versionDisplay.shortCommit"
                          class="text-highlighted"
                          :title="fullCommit ?? versionDisplay.shortCommit"
                        >
                          {{ versionDisplay.shortCommit }}
                        </span>
                        <span v-else class="text-muted">—</span>
                      </template>
                      <template #builtAt>
                        <time
                          v-if="builtAtIso && builtAtText"
                          class="text-highlighted"
                          :datetime="builtAtIso"
                          :title="builtAtIso"
                        >
                          {{ builtAtText }}
                        </time>
                        <span v-else class="text-muted">—</span>
                      </template>
                    </PropertyList>
                  </div>
                  <div class="k-popover-foot">
                    <UButton
                      type="button"
                      size="xs"
                      color="neutral"
                      variant="outline"
                      :icon="icons.copy"
                      @click="copyBuildInfo"
                    >
                      {{ t('settings.page.copyBuildInfo') }}
                    </UButton>
                  </div>
                </div>
              </template>
            </UPopover>
          </footer>
        </aside>

        <!-- 窄屏顶部紧凑水平可滚切换条 -->
        <div
          class="settings-mobile-nav-wrap"
          :class="{
            'has-left-fade': mobileNavCanScrollLeft,
            'has-right-fade': mobileNavCanScrollRight,
          }"
        >
          <nav
            ref="mobileStripRef"
            class="settings-mobile-nav"
            :aria-label="t('settings.page.mobileNavAria')"
            @scroll="updateMobileNavFade"
          >
            <div class="mobile-nav-track">
              <RouterLink
                v-for="item in flatNavItems"
                :key="`m:${item.value}`"
                :to="settingsRoute(item.value)"
                class="mobile-nav-item"
                :class="{ 'is-active': section === item.value }"
                :aria-current="section === item.value ? 'page' : undefined"
              >
                <UIcon :name="item.icon" class="k-icon-14 mobile-nav-icon" aria-hidden="true" />
                <span>{{ item.label }}</span>
                <span
                  v-if="item.meta?.tone === 'error'"
                  class="mobile-nav-count tabular-nums"
                  :aria-label="t('settings.page.errorCallsAria', { count: item.meta.text })"
                >
                  {{ item.meta.text }}
                </span>
                <span
                  v-else-if="item.meta?.tone === 'warn'"
                  class="mobile-nav-dot is-warn"
                  aria-hidden="true"
                />
              </RouterLink>
            </div>
          </nav>
        </div>

        <!-- 右侧设置详情工作面 -->
        <div class="settings-content">
          <KeysSettings v-if="section === 'keys'" />
          <ModelSettings
            v-else-if="isModelSection(section)"
            v-model:dirty="modelsDirty"
            :section="section"
          />
          <ModelUsageSettings v-else-if="section === 'usage'" v-model:dirty="usageDirty" />
          <AccountDataSettings v-else-if="section === 'account'" v-model:dirty="accountDirty" />
          <DataTransferPanel v-else v-model:dirty="transferDirty" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-page {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  overflow: hidden;
  background: var(--ui-bg);
}
.settings-shell {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}
@media (min-width: 1841px) {
  .settings-page {
    background: var(--ui-bg-muted);
  }
}
.settings-workspace {
  display: grid;
  grid-template-columns: 216px minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  min-height: 0;
}
.settings-vnav {
  border-right: 1px solid var(--ui-border-accented);
}
.tree-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.tree-lead {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  overflow: hidden;
}
.tree-meta.is-ok {
  color: var(--ui-success);
}
.tree-meta.is-warn {
  color: var(--ui-warning);
}
.tree-meta.is-error {
  color: var(--ui-error);
  font-weight: 600;
}
.rail-foot-min {
  flex: none;
  border-top: 1px solid var(--ui-border);
}
.version-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  padding: 9px 12px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--ui-text-dimmed);
  text-align: left;
  cursor: pointer;
}
.version-trigger:hover,
.version-trigger[aria-expanded='true'] {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
}
.version-trigger:focus-visible {
  outline: 2px solid var(--ui-rule);
  outline-offset: -2px;
}
.version-primary {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.version-badge {
  flex: none;
  min-height: 18px;
  padding: 0 5px;
  line-height: 1.3;
}
.version-info-icon {
  color: var(--ui-text-dimmed);
}
.version-trigger:hover .version-info-icon,
.version-trigger[aria-expanded='true'] .version-info-icon {
  color: var(--ui-text-muted);
}
@media (pointer: coarse) {
  .version-trigger {
    min-height: 36px;
  }
}
.settings-mobile-nav-wrap {
  display: none;
  position: relative;
  flex: none;
  min-width: 0;
  border-bottom: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-muted);
}
.settings-mobile-nav-wrap::before,
.settings-mobile-nav-wrap::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  width: 28px;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.15s ease;
}
.settings-mobile-nav-wrap::before {
  left: 0;
  z-index: 1;
  background: linear-gradient(to right, var(--ui-bg-muted) 25%, transparent);
}
.settings-mobile-nav-wrap::after {
  right: 0;
  z-index: 1;
  background: linear-gradient(to left, var(--ui-bg-muted) 25%, transparent);
}
.settings-mobile-nav-wrap.has-left-fade::before,
.settings-mobile-nav-wrap.has-right-fade::after {
  opacity: 1;
}
.settings-mobile-nav {
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.settings-mobile-nav::-webkit-scrollbar {
  display: none;
}
.mobile-nav-track {
  display: flex;
  align-items: stretch;
  min-width: max-content;
  padding: 0 8px;
  gap: 2px;
}
.mobile-nav-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 40px;
  padding: 0 10px;
  border-bottom: 2px solid transparent;
  font-size: 13px;
  color: var(--ui-text-toned);
  white-space: nowrap;
  cursor: pointer;
}
.mobile-nav-item:hover {
  color: var(--ui-text-highlighted);
}
.mobile-nav-item.is-active {
  border-bottom-color: var(--ui-rule);
  color: var(--ui-text-highlighted);
  font-weight: 600;
}
.mobile-nav-icon {
  color: var(--ui-text-muted);
}
.mobile-nav-item.is-active .mobile-nav-icon {
  color: currentColor;
}
.mobile-nav-count {
  padding: 0 4px;
  border: 1px solid color-mix(in srgb, var(--ui-error) 40%, var(--ui-border));
  background: color-mix(in srgb, var(--ui-error) 10%, var(--ui-bg));
  font-size: 12px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--ui-error);
}
.mobile-nav-dot {
  display: inline-block;
  flex: none;
  width: 6px;
  height: 6px;
  background: var(--ui-warning);
}
.settings-content {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--ui-bg);
}
@media (max-width: 1023.98px) {
  .settings-workspace {
    display: flex;
    flex-direction: column;
  }
  .settings-vnav {
    display: none;
  }
  .settings-mobile-nav-wrap {
    display: block;
  }
}
@media (min-width: 768px) and (max-width: 1023.98px) {
  .mobile-nav-track {
    padding: 0 6px;
    gap: 0;
  }
  .mobile-nav-item {
    padding: 0 6px;
    gap: 4px;
    font-size: 12px;
  }
}
.build-info-props :deep(.prop-dd) {
  font-size: 13px;
  line-height: 1.5;
}
</style>
