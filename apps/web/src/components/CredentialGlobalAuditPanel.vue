<script setup lang="ts">
import type { ApiKeyView, CredentialMeta } from '@kioku/contracts'
import { useInfiniteQuery } from '@tanstack/vue-query'
import { computed, ref, watch } from 'vue'

import { api } from '../api/endpoints'
import {
  CREDENTIAL_ACTOR_ALL,
  CREDENTIAL_ACTOR_CONSOLE,
  CREDENTIAL_TARGET_ALL,
  credentialAuditActionParam,
  credentialLogActionMeta,
  encodeCredentialAuditKeyActor,
  resolveAuditErrorQueries,
  resolveCredentialAuditActorQuery,
  type CredentialAuditActionFilter,
} from '../audit'
import { t } from '../i18n'
import { icons } from '../icons'
import { queryClient } from '../query'
import AuditEventList from './AuditEventList.vue'
import CredentialLogFilterPopover from './CredentialLogFilterPopover.vue'

const props = withDefaults(
  defineProps<{
    credentials: readonly CredentialMeta[] | null
    apiKeys: readonly ApiKeyView[]
    showRailToggle?: boolean
    mobileFlow?: boolean
  }>(),
  { showRailToggle: false, mobileFlow: false },
)

const emit = defineEmits<{
  openRail: []
  selectCredential: [slug: string]
}>()

const actionFilter = defineModel<CredentialAuditActionFilter>('actionFilter', { default: 'all' })
const actorFilter = defineModel<string>('actorFilter', { default: CREDENTIAL_ACTOR_ALL })
const targetFilter = defineModel<string>('targetFilter', { default: CREDENTIAL_TARGET_ALL })
const nonOkOnly = defineModel<boolean>('nonOkOnly', { default: false })
const filterOpen = ref(false)

watch(
  () => props.showRailToggle,
  (show) => {
    if (!show) filterOpen.value = false
  },
)

const targetOptions = computed<{ value: string; label: string }[]>(() => {
  const sortedCreds = [...(props.credentials ?? [])].sort((a, b) => a.label.localeCompare(b.label))
  const opts: { value: string; label: string }[] = [
    { value: CREDENTIAL_TARGET_ALL, label: t('credentials.logs.targetAll') },
  ]
  const seen = new Set<string>([CREDENTIAL_TARGET_ALL])
  for (const cred of sortedCreds) {
    if (seen.has(cred.slug)) continue
    seen.add(cred.slug)
    opts.push({
      value: cred.slug,
      label: cred.label === cred.slug ? cred.slug : `${cred.label} · ${cred.slug}`,
    })
  }
  if (!seen.has(targetFilter.value)) {
    opts.push({ value: targetFilter.value, label: targetFilter.value })
  }
  return opts
})

// 凭据清单未就绪或请求失败（null）时返回 null，避免将现存凭据误标为已删除
const existingCredentialSlugs = computed(() =>
  props.credentials ? new Set(props.credentials.map((c) => c.slug)) : null,
)

interface ActiveRailPill {
  key: 'action' | 'actor'
  label: string
  icon: string
  clear: () => void
}

const activeRailPills = computed<ActiveRailPill[]>(() => {
  const pills: ActiveRailPill[] = []
  if (actionFilter.value !== 'all') {
    const meta = credentialLogActionMeta(actionFilter.value)
    pills.push({
      key: 'action',
      label: t('credentials.logs.pillAction', { action: meta.label }),
      icon: meta.icon,
      clear: () => {
        actionFilter.value = 'all'
      },
    })
  }
  if (actorFilter.value !== CREDENTIAL_ACTOR_ALL) {
    const source =
      actorFilter.value === CREDENTIAL_ACTOR_CONSOLE
        ? t('settings.audit.actorConsole')
        : (props.apiKeys.find((k) => encodeCredentialAuditKeyActor(k.prefix) === actorFilter.value)
            ?.name ?? actorFilter.value.replace(/^key:/, ''))
    pills.push({
      key: 'actor',
      label: t('credentials.logs.pillSource', { source }),
      icon: actorFilter.value === CREDENTIAL_ACTOR_CONSOLE ? icons.account : icons.keys,
      clear: () => {
        actorFilter.value = CREDENTIAL_ACTOR_ALL
      },
    })
  }
  return pills
})

// 显式传入全局 queryClient，保证无 VueQueryPlugin 的 SSR 单测环境同样安全
const auditQuery = useInfiniteQuery(
  {
    queryKey: computed(
      () =>
        [
          'audit-logs',
          'credential-global',
          actionFilter.value,
          actorFilter.value,
          targetFilter.value,
          nonOkOnly.value,
        ] as const,
    ),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ queryKey: [, , action, actor, target, onlyNonOk], pageParam }) => {
      const actionParam = credentialAuditActionParam(action)
      const actorQuery = resolveCredentialAuditActorQuery(actor)
      return api.auditLogs({
        category: 'credential',
        ...(actionParam ? { action: actionParam } : {}),
        ...actorQuery,
        ...(target !== CREDENTIAL_TARGET_ALL
          ? { targetType: 'credential' as const, targetId: target }
          : {}),
        ...(onlyNonOk ? { nonOkOnly: true } : {}),
        limit: 20,
        ...(pageParam ? { cursor: pageParam } : {}),
      })
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: 0,
    refetchOnMount: 'always',
  },
  queryClient,
)

const items = computed(() => auditQuery.data.value?.pages.flatMap((page) => page.items) ?? [])
const retentionDays = computed(() => auditQuery.data.value?.pages[0]?.retentionDays ?? 90)
const isFiltered = computed(
  () =>
    actionFilter.value !== 'all' ||
    actorFilter.value !== CREDENTIAL_ACTOR_ALL ||
    targetFilter.value !== CREDENTIAL_TARGET_ALL ||
    nonOkOnly.value,
)
const emptyText = computed(() =>
  isFiltered.value ? t('credentials.logs.emptyFilteredTitle') : t('credentials.logs.emptyTitle'),
)
const errorQueries = computed(() => resolveAuditErrorQueries(auditQuery, items.value.length > 0))

function clearPopoverFilters() {
  actionFilter.value = 'all'
  actorFilter.value = CREDENTIAL_ACTOR_ALL
}

function resetFilters() {
  clearPopoverFilters()
  targetFilter.value = CREDENTIAL_TARGET_ALL
  nonOkOnly.value = false
}
</script>

<template>
  <article class="k-pane cred-logs-pane" :class="{ 'is-mobile-flow': mobileFlow }">
    <div v-if="mobileFlow" class="k-mobile-back">
      <div class="logs-mobile-lead">
        <UButton
          v-if="showRailToggle"
          size="xs"
          color="neutral"
          variant="outline"
          :icon="icons.menu"
          class="shrink-0 whitespace-nowrap"
          @click="emit('openRail')"
        >
          {{ t('ui.filter.railToggle') }}
        </UButton>
        <span class="k-truncate k-mobile-back-title">{{ t('credentials.rail.logsView') }}</span>
      </div>
      <div class="k-mobile-back-actions">
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="icons.refresh"
          :loading="auditQuery.isFetching.value && !auditQuery.isFetchingNextPage.value"
          @click="auditQuery.refetch()"
        >
          {{ t('settings.audit.refresh') }}
        </UButton>
      </div>
    </div>

    <header class="k-pane-head">
      <div class="k-pane-head-main">
        <div class="k-pane-head-identity">
          <div class="logs-title-row">
            <UButton
              v-if="showRailToggle && !mobileFlow"
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.menu"
              class="shrink-0 whitespace-nowrap"
              @click="emit('openRail')"
            >
              {{ t('ui.filter.railToggle') }}
            </UButton>
            <h1 class="k-pane-title">{{ t('credentials.logs.title') }}</h1>
          </div>
          <p class="logs-subtitle">{{ t('credentials.logs.subtitle') }}</p>
        </div>

        <div class="k-pane-head-actions">
          <UButton
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.refresh"
            :loading="auditQuery.isFetching.value && !auditQuery.isFetchingNextPage.value"
            class="shrink-0 whitespace-nowrap"
            @click="auditQuery.refetch()"
          >
            {{ t('settings.audit.refresh') }}
          </UButton>
        </div>
      </div>
    </header>

    <div class="k-pane-scroll">
      <div class="logs-canvas">
        <div class="logs-filter-bar">
          <CredentialLogFilterPopover
            v-if="showRailToggle"
            v-model:open="filterOpen"
            v-model:action-filter="actionFilter"
            v-model:actor-filter="actorFilter"
            :api-keys="apiKeys"
            @clear="clearPopoverFilters"
          />
          <USelect
            v-model="targetFilter"
            :items="targetOptions"
            value-key="value"
            size="xs"
            :aria-label="t('credentials.logs.targetAria')"
            :ui="{
              base: 'h-[26px] py-0 text-xs/5 pointer-coarse:h-auto min-w-[8.5rem] max-w-[14rem] sm:max-w-[16rem]',
            }"
          />
          <button
            type="button"
            class="k-chip logs-filter-chip"
            :class="{ 'is-active': nonOkOnly }"
            :aria-pressed="nonOkOnly"
            @click="nonOkOnly = !nonOkOnly"
          >
            <UIcon :name="icons.shieldAlert" class="k-icon-12" aria-hidden="true" />
            <span>{{ t('settings.audit.nonOkOnly') }}</span>
          </button>
          <template v-if="showRailToggle && activeRailPills.length > 0">
            <span
              v-for="pill in activeRailPills"
              :key="pill.key"
              class="k-filter-pill logs-rail-pill"
              :title="pill.label"
            >
              <UIcon :name="pill.icon" class="k-icon-12 k-icon-muted" aria-hidden="true" />
              <span class="k-truncate">{{ pill.label }}</span>
              <button
                type="button"
                class="k-filter-pill-remove"
                :aria-label="t('credentials.logs.removePillAria', { label: pill.label })"
                :title="t('credentials.logs.removePillAria', { label: pill.label })"
                @click="pill.clear()"
              >
                <UIcon :name="icons.cancel" class="k-icon-12" aria-hidden="true" />
              </button>
            </span>
          </template>
          <UButton
            v-if="isFiltered"
            size="xs"
            color="neutral"
            variant="ghost"
            :icon="icons.filterX"
            class="logs-reset-btn shrink-0 whitespace-nowrap"
            @click="resetFilters"
          >
            {{ t('common.clearFilters') }}
          </UButton>
        </div>

        <AuditEventList
          :items="items"
          :loading="auditQuery.isPending.value"
          :loading-more="auditQuery.isFetchingNextPage.value"
          :has-more="Boolean(auditQuery.hasNextPage.value)"
          :error-query="errorQueries.errorQuery"
          :next-page-error-query="errorQueries.nextPageErrorQuery"
          :empty-text="emptyText"
          :list-aria-label="t('credentials.logs.title')"
          :existing-credential-slugs="existingCredentialSlugs"
          @load-more="!auditQuery.isFetching.value && auditQuery.fetchNextPage()"
          @select-credential="emit('selectCredential', $event)"
        />

        <p class="logs-retention-note tabular-nums">
          {{ t('credentials.logs.retentionHint', { days: retentionDays }) }}
        </p>
      </div>
    </div>
  </article>
</template>

<style scoped>
.cred-logs-pane {
  --canvas-max: 960px;
}

.logs-mobile-lead {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 0;
}

.logs-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  min-width: 0;
}

.logs-subtitle {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}

.logs-canvas {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
  max-width: var(--canvas-max);
  margin-inline: auto;
  min-width: 0;
}

.logs-filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.logs-filter-chip {
  height: 26px;
  padding: 0 8px;
}

.logs-rail-pill {
  height: 26px;
}

.logs-reset-btn {
  height: 26px;
}

.logs-retention-note {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}

@media (pointer: coarse) {
  .logs-filter-chip,
  .logs-reset-btn {
    height: auto;
    min-height: 36px;
    padding: 6px 10px;
  }

  .logs-rail-pill {
    height: auto;
  }
}
</style>
