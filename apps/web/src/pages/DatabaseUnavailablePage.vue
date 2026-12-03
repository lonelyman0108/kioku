<script setup lang="ts">
import type { SetupStatus } from '@kioku/contracts'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import DatabaseCheckList from '../components/DatabaseCheckList.vue'
import EntryFrame from '../components/ui/EntryFrame.vue'
import PropertyList from '../components/ui/PropertyList.vue'
import SectionHeading from '../components/ui/SectionHeading.vue'
import { t } from '../i18n'
import { icons } from '../icons'
import { setupLost } from '../routes'
import {
  checkRows,
  databaseFailureHint,
  databaseFailureName,
  databaseSourceName,
  lockedHint,
  summaryFacts,
} from '../setup'
import { formatTime } from '../time'
import { retryTarget } from '../unavailable'

// 承接两类已配置数据库的启动阻塞：瞬时连不上（自动退避重试 + 定时轮询）与检查未通过（只读诊断 + 手动重新检查）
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

const isFailed = computed(() => status.value?.database.state === 'failed')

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

const failureHint = computed(() => {
  const db = status.value?.database
  return db?.failure ? databaseFailureHint(db.failure, db.source) : null
})

const targetSummary = computed(() =>
  status.value?.database.summary ? summaryFacts(status.value.database.summary, null) : [],
)

const diagnosticRows = computed(() => {
  const db = status.value?.database
  if (!db || db.state !== 'failed') return []
  return checkRows(db.check ?? null, {
    locked: true,
    database: db.summary?.database,
    startupProblem: db.startupProblem ?? null,
  })
})

async function poll(manual: boolean) {
  if (checking.value) return
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  checking.value = true
  let networkFailed = false
  try {
    status.value = manual ? await api.retryDatabase() : await api.setupStatus()
    checkError.value = null
    checkedAt.value = new Date().toISOString()
    const nextState = status.value.database.state
    if (nextState !== 'unavailable' && nextState !== 'failed') {
      setupLost()
      await router.replace(target.value)
      return
    }
  } catch (err) {
    if (err instanceof ApiError) {
      checkError.value = err.message
    } else {
      checkError.value = t('auth.dbUnavailable.checkFailed')
      networkFailed = true
    }
  } finally {
    checking.value = false
  }
  if (!unmounted && (status.value?.database.state !== 'failed' || networkFailed)) {
    timer = setTimeout(() => void poll(false), POLL_MS)
  }
}

onMounted(() => void poll(false))
onBeforeUnmount(() => {
  unmounted = true
  if (timer) clearTimeout(timer)
})
</script>

<template>
  <EntryFrame :wide="isFailed">
    <p v-if="!status && !checkError" class="flex items-center gap-2 py-2 text-muted" role="status">
      <UIcon :name="icons.refresh" class="inline-block size-4 shrink-0" aria-hidden="true" />
      <span>{{ t('common.loading') }}</span>
    </p>

    <template v-else-if="isFailed">
      <SectionHeading
        :title="t('auth.dbUnavailable.failedTitle')"
        :level="1"
        :icon="icons.shieldAlert"
      >
        <template v-if="status?.database.source" #actions>
          <span>{{
            t('auth.setup.connectionFrom', { source: databaseSourceName(status.database.source) })
          }}</span>
        </template>
      </SectionHeading>

      <div class="mt-3 space-y-4">
        <p>{{ t('auth.dbUnavailable.failedDescription') }}</p>

        <details v-if="targetSummary.length && status?.database.summary" class="k-disclosure">
          <summary class="text-xs">
            <span class="flex min-w-0 items-center gap-1.5 text-highlighted">
              <UIcon
                :name="icons.database"
                class="inline-block size-3.5 shrink-0 text-muted"
                aria-hidden="true"
              />
              <span class="truncate">
                {{
                  t('auth.setup.targetOverview', {
                    database: status.database.summary.database,
                    host: status.database.summary.host,
                    port: status.database.summary.port,
                  })
                }}
              </span>
            </span>
            <span class="inline-flex shrink-0 items-center gap-1 text-muted">
              <span>{{ t('auth.setup.connectionDetails') }}</span>
              <UIcon :name="icons.chevronDown" class="k-icon-13" aria-hidden="true" />
            </span>
          </summary>
          <div class="k-disclosure-body px-3 py-2">
            <PropertyList :groups="targetSummary" density="compact" stack="never" />
          </div>
        </details>

        <DatabaseCheckList :rows="diagnosticRows" />

        <p v-if="status?.database.source" class="text-muted">
          {{
            t('auth.dbUnavailable.failedTroubleshoot', {
              hint: lockedHint(status.database.source),
            })
          }}
        </p>

        <p v-if="checkError" class="flex items-start gap-1.5 text-error" role="alert">
          <UIcon
            :name="icons.error"
            class="mt-[3px] inline-block size-4 shrink-0"
            aria-hidden="true"
          />
          <span>{{ checkError }}</span>
        </p>

        <div class="flex flex-wrap items-center gap-3">
          <UButton
            size="lg"
            :icon="icons.refresh"
            :loading="checking"
            :disabled="checking"
            @click="poll(true)"
          >
            {{ t('auth.dbUnavailable.recheck') }}
          </UButton>
          <p v-if="checkedAt" class="flex items-center gap-1.5 text-muted" role="status">
            <UIcon :name="icons.clock" class="inline-block size-3.5 shrink-0" aria-hidden="true" />
            <span>{{ t('auth.dbUnavailable.lastChecked', { time: formatTime(checkedAt) }) }}</span>
          </p>
        </div>
      </div>
    </template>

    <template v-else>
      <SectionHeading :title="t('auth.dbUnavailable.title')" :level="1" :icon="icons.databaseZap" />
      <div class="mt-3 space-y-3">
        <p>{{ t('auth.dbUnavailable.description') }}</p>
        <PropertyList v-if="facts.length" :groups="facts" density="compact" stack="never" />
        <p v-if="failureHint" class="text-sm text-muted">{{ failureHint }}</p>
        <details v-if="targetSummary.length && status?.database.summary" class="k-disclosure">
          <summary class="text-xs">
            <span class="flex min-w-0 items-center gap-1.5 text-highlighted">
              <UIcon
                :name="icons.database"
                class="inline-block size-3.5 shrink-0 text-muted"
                aria-hidden="true"
              />
              <span class="truncate">
                {{
                  t('auth.setup.targetOverview', {
                    database: status.database.summary.database,
                    host: status.database.summary.host,
                    port: status.database.summary.port,
                  })
                }}
              </span>
            </span>
            <span class="inline-flex shrink-0 items-center gap-1 text-muted">
              <span>{{ t('auth.setup.connectionDetails') }}</span>
              <UIcon :name="icons.chevronDown" class="k-icon-13" aria-hidden="true" />
            </span>
          </summary>
          <div class="k-disclosure-body px-3 py-2">
            <PropertyList :groups="targetSummary" density="compact" stack="never" />
          </div>
        </details>
        <p v-if="status?.database.source" class="text-muted">
          {{ t('auth.dbUnavailable.troubleshoot', { hint: lockedHint(status.database.source) }) }}
        </p>
      </div>
      <p v-if="checkError" class="mt-3 flex items-start gap-1.5 text-error" role="alert">
        <UIcon
          :name="icons.error"
          class="mt-[3px] inline-block size-4 shrink-0"
          aria-hidden="true"
        />
        <span>{{ checkError }}</span>
      </p>
      <UButton
        class="mt-5"
        size="lg"
        block
        :icon="icons.refresh"
        :loading="checking"
        :disabled="checking"
        @click="poll(true)"
      >
        {{ t('auth.dbUnavailable.recheck') }}
      </UButton>
      <p v-if="checkedAt" class="mt-2 flex items-center gap-1.5 text-muted" role="status">
        <UIcon :name="icons.clock" class="inline-block size-3.5 shrink-0" aria-hidden="true" />
        <span>{{ t('auth.dbUnavailable.lastChecked', { time: formatTime(checkedAt) }) }}</span>
      </p>
    </template>
  </EntryFrame>
</template>
