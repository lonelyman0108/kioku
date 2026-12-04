<script setup lang="ts">
import { useInfiniteQuery } from '@tanstack/vue-query'
import { computed, ref } from 'vue'

import { api } from '../api/endpoints'
import { auditCategoryParam, resolveAuditErrorQueries, type AuditCategoryFilter } from '../audit'
import { t } from '../i18n'
import { icons } from '../icons'
import { queryClient } from '../query'
import AuditEventList from './AuditEventList.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import SectionHeading from './ui/SectionHeading.vue'

const categoryFilter = ref<AuditCategoryFilter>('all')
const nonOkOnly = ref(false)

const categoryOptions = computed<readonly { value: AuditCategoryFilter; label: string }[]>(() => [
  { value: 'all', label: t('settings.audit.filterAll') },
  { value: 'credential', label: t('settings.audit.filterCredential') },
  { value: 'auth_key', label: t('settings.audit.filterAuthKey') },
  { value: 'data_config', label: t('settings.audit.filterDataConfig') },
])

const auditQuery = useInfiniteQuery(
  {
    queryKey: computed(
      () => ['audit-logs', 'global', categoryFilter.value, nonOkOnly.value] as const,
    ),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ queryKey: [, , filter, onlyNonOk], pageParam }) => {
      const category = auditCategoryParam(filter)
      return api.auditLogs({
        ...(category ? { category } : {}),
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
const isFiltered = computed(() => categoryFilter.value !== 'all' || nonOkOnly.value)
const emptyText = computed(() =>
  isFiltered.value ? t('settings.audit.emptyFilteredTitle') : t('settings.audit.emptyTitle'),
)
const errorQueries = computed(() => resolveAuditErrorQueries(auditQuery, items.value.length > 0))
</script>

<template>
  <section class="k-section">
    <SectionHeading :title="t('settings.audit.sectionTitle')" :icon="icons.shieldCheck" :level="2">
      <template #actions>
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
      </template>
    </SectionHeading>

    <div class="audit-filter-bar">
      <SegmentedChoice
        v-model="categoryFilter"
        :items="categoryOptions"
        :label="t('settings.audit.filterLabel')"
        compact
      />
      <button
        type="button"
        class="k-chip"
        :class="{ 'is-active': nonOkOnly }"
        :aria-pressed="nonOkOnly"
        @click="nonOkOnly = !nonOkOnly"
      >
        <UIcon :name="icons.shieldAlert" class="k-icon-12" aria-hidden="true" />
        <span>{{ t('settings.audit.nonOkOnly') }}</span>
      </button>
    </div>

    <AuditEventList
      :items="items"
      :loading="auditQuery.isPending.value"
      :loading-more="auditQuery.isFetchingNextPage.value"
      :has-more="Boolean(auditQuery.hasNextPage.value)"
      :error-query="errorQueries.errorQuery"
      :next-page-error-query="errorQueries.nextPageErrorQuery"
      :empty-text="emptyText"
      @load-more="!auditQuery.isFetching.value && auditQuery.fetchNextPage()"
    />

    <p class="audit-retention-note tabular-nums">
      {{ t('settings.audit.retentionHint', { days: retentionDays }) }}
    </p>
  </section>
</template>

<style scoped>
.audit-filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.audit-retention-note {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}
</style>
