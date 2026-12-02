<script setup lang="ts">
import type { SetupStatus } from '@kioku/contracts'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { ApiError } from '../api/client'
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
const checkError = ref<string | null>(null)
let timer: ReturnType<typeof setTimeout> | null = null
let unmounted = false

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
  if (checking.value) return
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  checking.value = true
  try {
    status.value = await api.setupStatus()
    checkError.value = null
    checkedAt.value = new Date().toISOString()
    if (status.value.database.state !== 'unavailable') {
      // 接上了（或者变成了要初始化）：让守卫重新判断
      setupLost()
      await router.replace(target.value)
      return
    }
  } catch (err) {
    checkError.value = err instanceof ApiError ? err.message : t('auth.dbUnavailable.checkFailed')
  } finally {
    checking.value = false
  }
  if (!unmounted) timer = setTimeout(() => void check(), POLL_MS)
}

onMounted(check)
onBeforeUnmount(() => {
  unmounted = true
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
    <p v-if="checkError" class="mt-3 flex items-start gap-1.5 text-error" role="alert">
      <UIcon :name="icons.error" class="mt-[3px] inline-block size-4 shrink-0" aria-hidden="true" />
      <span>{{ checkError }}</span>
    </p>
    <UButton
      class="mt-5"
      size="lg"
      block
      :icon="icons.refresh"
      :loading="checking"
      :disabled="checking"
      @click="check"
    >
      {{ t('auth.dbUnavailable.recheck') }}
    </UButton>
    <p v-if="checkedAt" class="mt-2 flex items-center gap-1.5 text-muted" role="status">
      <UIcon :name="icons.clock" class="inline-block size-3.5 shrink-0" aria-hidden="true" />
      <span>{{ t('auth.dbUnavailable.lastChecked', { time: formatTime(checkedAt) }) }}</span>
    </p>
  </EntryFrame>
</template>
