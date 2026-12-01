<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import EntryFrame from '../components/ui/EntryFrame.vue'
import SectionHeading from '../components/ui/SectionHeading.vue'
import { t } from '../i18n'
import { icons } from '../icons'
import { formatTime } from '../time'
import { retryNavigation, retryTarget } from '../unavailable'

const route = useRoute()
const router = useRouter()
const target = computed(() => retryTarget(route.query.next))

const retrying = ref(false)
// 上一次重试还是连不上的时间：守卫转回这一页时地址不变，不说一声看起来像没反应
const failedAt = ref<string | null>(null)
// 接口通了、页面文件加载不到（多半是刚升级，这个页面记着的文件名已经不在了）：再重试也一样，要整页刷新
const assetsFailed = ref(false)

async function retry() {
  retrying.value = true
  const result = await retryNavigation(router, target.value)
  retrying.value = false
  if (result === 'assets') assetsFailed.value = true
  if (result === 'unreachable') failedAt.value = new Date().toISOString()
}
const reload = () => window.location.assign(target.value)
</script>

<template>
  <EntryFrame>
    <template v-if="assetsFailed">
      <SectionHeading
        :title="t('auth.unavailable.assetsTitle')"
        :level="1"
        :icon="icons.fileWarning"
      />
      <div class="mt-3 space-y-2">
        <p>{{ t('auth.unavailable.assetsDesc') }}</p>
        <p class="text-muted">{{ t('auth.unavailable.assetsHint') }}</p>
      </div>
      <UButton class="mt-5" size="lg" block :icon="icons.refresh" @click="reload">{{
        t('auth.unavailable.reloadPage')
      }}</UButton>
    </template>
    <template v-else>
      <SectionHeading :title="t('auth.unavailable.title')" :level="1" :icon="icons.serverOff" />
      <div class="mt-3 space-y-2">
        <p>{{ t('auth.unavailable.desc') }}</p>
        <p class="text-muted">{{ t('auth.unavailable.hint') }}</p>
      </div>
      <UButton
        class="mt-5"
        size="lg"
        block
        :icon="icons.refresh"
        :loading="retrying"
        @click="retry"
      >
        {{ t('common.retry') }}
      </UButton>
      <p v-if="failedAt" class="mt-2 flex items-center gap-1.5 text-muted" role="status">
        <UIcon :name="icons.clock" class="inline-block size-3.5 shrink-0" aria-hidden="true" />
        <span>{{ t('auth.unavailable.stillUnreachable', { time: formatTime(failedAt) }) }}</span>
      </p>
    </template>
  </EntryFrame>
</template>
