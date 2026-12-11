<script setup lang="ts">
import { useInfiniteQuery } from '@tanstack/vue-query'
import { computed } from 'vue'

import { api } from '../api/endpoints'
import { resolveAuditErrorQueries } from '../audit'
import { t } from '../i18n'
import { icons } from '../icons'
import { queryClient } from '../query'
import AuditEventList from './AuditEventList.vue'

const props = withDefaults(
  defineProps<{
    slug: string
    compact?: boolean
    limit?: number
  }>(),
  { compact: false, limit: 20 },
)

// 显式传入全局 queryClient，保证无 VueQueryPlugin 的 SSR 单测环境同样安全
const auditQuery = useInfiniteQuery(
  {
    queryKey: computed(() => ['audit-logs', 'credential', props.slug, props.limit] as const),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ queryKey: [, , slug, limit], pageParam }) =>
      api.auditLogs({
        targetType: 'credential',
        targetId: slug,
        limit,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: 0,
    refetchOnMount: 'always',
  },
  queryClient,
)

const items = computed(() => auditQuery.data.value?.pages.flatMap((page) => page.items) ?? [])
const errorQueries = computed(() => resolveAuditErrorQueries(auditQuery, items.value.length > 0))
</script>

<template>
  <div class="cred-audit-body">
    <div class="cred-audit-toolbar">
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

    <AuditEventList
      :items="items"
      :loading="auditQuery.isPending.value"
      :loading-more="auditQuery.isFetchingNextPage.value"
      :has-more="Boolean(auditQuery.hasNextPage.value)"
      :error-query="errorQueries.errorQuery"
      :next-page-error-query="errorQueries.nextPageErrorQuery"
      :empty-text="t('settings.audit.credentialEmpty')"
      :list-aria-label="t('settings.audit.credentialTitle')"
      :compact="compact"
      hide-target
      @load-more="!auditQuery.isFetching.value && auditQuery.fetchNextPage()"
    />
  </div>
</template>

<style scoped>
.cred-audit-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cred-audit-toolbar {
  display: flex;
  justify-content: flex-end;
}
</style>
