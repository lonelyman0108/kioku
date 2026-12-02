<script setup lang="ts">
import type { SetupStatus } from '@kioku/contracts'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { api } from '../api/endpoints'
import EntryFrame from '../components/ui/EntryFrame.vue'
import PropertyList from '../components/ui/PropertyList.vue'
import SectionHeading from '../components/ui/SectionHeading.vue'
import { t } from '../i18n'
import { icons } from '../icons'
import { setupLost } from '../routes'
import { databaseFailureName, databaseSourceName, lockedHint } from '../setup'
import { formatTime } from '../time'
import { retryTarget } from '../unavailable'

// 配了的数据库暂时连不上：服务按退避自动重试，这一页隔一会儿问一次状态，接上了回到之前的页面。
// 不是初始化：已经初始化过的实例在这里等，不给初始化码
const POLL_MS = 10_000

const route = useRoute()
const router = useRouter()
const target = computed(() => retryTarget(route.query.next))

const status = ref<SetupStatus | null>(null)
const checkedAt = ref<string | null>(null)
const checking = ref(false)
let timer: ReturnType<typeof setTimeout> | null = null

const facts = computed(() => {
  const db = status.value?.database
  if (!db) return []
  return [
    [
      ...(db.source
        ? [{ key: 'source', label: t('setup.fact.source'), value: databaseSourceName(db.source) }]
        : []),
      {
        key: 'failure',
        label: t('auth.dbUnavailable.reasonLabel'),
        value: db.failure ? databaseFailureName(db.failure) : t('common.unknown'),
      },
    ],
  ]
})

async function check() {
  if (timer) clearTimeout(timer)
  checking.value = true
  try {
    status.value = await api.setupStatus()
    checkedAt.value = new Date().toISOString()
    if (status.value.database.state !== 'unavailable') {
      // 接上了（或者变成了要初始化）：让守卫重新判断
      setupLost()
      await router.replace(target.value)
      return
    }
  } catch {
    // 服务本身也连不上：下一轮再问，守卫会带到连接失败页
  } finally {
    checking.value = false
  }
  timer = setTimeout(() => void check(), POLL_MS)
}

onMounted(check)
onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
})
</script>

<template>
  <EntryFrame>
    <SectionHeading :title="t('auth.dbUnavailable.title')" :level="1" :icon="icons.databaseZap" />
    <div class="mt-3 space-y-3">
      <p>{{ t('auth.dbUnavailable.description') }}</p>
      <PropertyList v-if="facts.length" :groups="facts" density="compact" stack="never" />
      <p v-if="status?.database.source" class="text-muted">
        {{ t('auth.dbUnavailable.troubleshoot', { hint: lockedHint(status.database.source) }) }}
      </p>
    </div>
    <UButton class="mt-5" size="lg" block :icon="icons.refresh" :loading="checking" @click="check">
      {{ t('auth.dbUnavailable.recheck') }}
    </UButton>
    <p v-if="checkedAt" class="mt-2 flex items-center gap-1.5 text-muted" role="status">
      <UIcon :name="icons.clock" class="inline-block size-3.5 shrink-0" aria-hidden="true" />
      <span>{{ t('auth.dbUnavailable.lastChecked', { time: formatTime(checkedAt) }) }}</span>
    </p>
  </EntryFrame>
</template>
