<script setup lang="ts">
import {
  localizeContractMessage,
  SetupRequest,
  type DatabaseCheck,
  type DatabaseSslMode,
  type SetupStatus,
} from '@kioku/contracts'
import type { FormError } from '@nuxt/ui'
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import Hint from '../components/Hint.vue'
import SegmentedChoice from '../components/SegmentedChoice.vue'
import EntryFrame from '../components/ui/EntryFrame.vue'
import NoteLine from '../components/ui/NoteLine.vue'
import PropertyList from '../components/ui/PropertyList.vue'
import SectionHeading from '../components/ui/SectionHeading.vue'
import { ME_KEY } from '../composables/useSession'
import { activeLocale, t } from '../i18n'
import { icons } from '../icons'
import { queryClient } from '../query'
import {
  checkRows,
  databaseSourceName,
  setupFailure,
  SSL_MODE_ITEMS,
  summaryFacts,
  VERDICT_NAMES,
  type CheckVerdict,
} from '../setup'

// 首次初始化：数据库尚未配置时先填写或代建连接，已就绪时直接创建唯一管理员账号
const router = useRouter()

const VERDICT_ICONS: Record<CheckVerdict, string> = {
  passed: icons.checkCircle,
  notice: icons.warning,
  blocked: icons.circleX,
}
const VERDICT_CLASSES: Record<CheckVerdict, string> = {
  passed: 'text-success',
  notice: 'text-warning',
  blocked: 'text-error',
}

const status = ref<SetupStatus | null>(null)
const loadError = ref<string | null>(null)
const step = ref<'database' | 'admin'>('database')
const admin = reactive({
  setupCode: '',
  username: '',
  displayName: '',
  password: '',
})

type Mode = 'fill' | 'provision'
const mode = ref<Mode>('fill')
const MODES = computed(() => [
  { value: 'fill' as const, label: t('auth.setup.modeFill'), icon: icons.database },
  { value: 'provision' as const, label: t('auth.setup.modeProvision'), icon: icons.sparkles },
])
const connection = reactive({
  host: '127.0.0.1',
  port: 5432,
  database: 'kioku',
  username: 'kioku',
  password: '',
  ssl: 'disable' as DatabaseSslMode,
})
const provision = reactive({
  host: '127.0.0.1',
  port: 5432,
  ssl: 'disable' as DatabaseSslMode,
  username: 'postgres',
  password: '',
  maintenance: 'postgres',
  role: 'kioku',
  database: 'kioku',
})

const check = ref<DatabaseCheck | null>(null)
const error = ref<string | null>(null)
const busy = ref<'check' | 'connect' | 'provision' | 'admin' | null>(null)
const connected = ref<string | null>(null)
const showConnectionPassword = ref(false)
const showProvisionPassword = ref(false)
const showAdminPassword = ref(false)

const editable = computed(() => status.value?.database.state === 'missing')
const rows = computed(() => (check.value ? checkRows(check.value) : []))
const readySummary = computed(() =>
  status.value?.database.summary ? summaryFacts(status.value.database.summary, null) : [],
)

watch(connection, () => {
  check.value = null
})

watch([mode, step], () => {
  showConnectionPassword.value = false
  showProvisionPassword.value = false
  showAdminPassword.value = false
})

async function loadStatus() {
  try {
    status.value = await api.setupStatus()
    loadError.value = null
  } catch (err) {
    loadError.value = err instanceof ApiError ? err.message : t('auth.setup.loadFailed')
    return
  }
  if (status.value.database.state === 'unavailable') {
    await router.replace({ name: 'database-unavailable' })
    return
  }
  if (!status.value.needsSetup) {
    await router.replace({ name: 'login' })
    return
  }
  if (status.value.database.state === 'ready') step.value = 'admin'
}

onMounted(loadStatus)

function codeMissing(): boolean {
  if (admin.setupCode.trim()) return false
  error.value = t('auth.setup.missingCode')
  return true
}

async function run(
  kind: NonNullable<typeof busy.value>,
  fn: () => Promise<void>,
  fallback: string,
) {
  if (busy.value || codeMissing()) return
  busy.value = kind
  error.value = null
  try {
    await fn()
  } catch (err) {
    const failure = setupFailure(err, fallback)
    error.value = failure.message
    if (failure.check) check.value = failure.check
  } finally {
    busy.value = null
  }
}

const runCheck = () =>
  run(
    'check',
    async () => {
      check.value = await api.checkDatabase({
        setupCode: admin.setupCode,
        connection: { ...connection },
      })
    },
    t('auth.setup.checkFailed'),
  )

async function afterConnected(database: string) {
  connected.value = database
  connection.password = ''
  provision.password = ''
  showConnectionPassword.value = false
  showProvisionPassword.value = false
  await loadStatus()
  if (status.value?.needsSetup) step.value = 'admin'
}

const connect = () =>
  run(
    'connect',
    async () => {
      const result = await api.connectDatabase({
        setupCode: admin.setupCode,
        connection: { ...connection },
      })
      await afterConnected(result.summary.database)
    },
    t('auth.setup.connectFailed'),
  )

const createAndConnect = () =>
  run(
    'provision',
    async () => {
      const { role, database, maintenance, ...superuser } = provision
      const result = await api.provisionDatabase({
        setupCode: admin.setupCode,
        superuser: { ...superuser, database: maintenance },
        role,
        database,
      })
      check.value = result.check
      await afterConnected(result.summary.database)
    },
    t('auth.setup.provisionFailed'),
  )

function validateAdmin(state: Partial<typeof admin>): FormError[] {
  const parsed = SetupRequest.safeParse(state)
  if (parsed.success) return []
  return parsed.error.issues.map((issue) => ({
    name: issue.path.map(String).join('.'),
    message: localizeContractMessage(issue.message, activeLocale.value),
  }))
}

async function submitAdmin() {
  if (busy.value) return
  busy.value = 'admin'
  error.value = null
  try {
    const me = await api.setup({ ...admin, locale: activeLocale.value })
    queryClient.clear()
    queryClient.setQueryData(ME_KEY, me)
    await router.replace({ name: 'memories' })
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : t('auth.setup.initFailed')
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <EntryFrame :wide="step === 'database'">
    <SectionHeading :title="t('auth.setup.title')" :level="1">
      <template #actions>
        <ol class="steps">
          <li :class="{ on: step === 'database', done: step === 'admin' }">
            <UIcon
              :name="step === 'admin' ? icons.checkCircle : icons.database"
              class="k-icon-14 step-icon"
              aria-hidden="true"
            />
            <span>{{ t('auth.setup.stepDatabase') }}</span>
          </li>
          <li :class="{ on: step === 'admin' }">
            <UIcon :name="icons.account" class="k-icon-14 step-icon" aria-hidden="true" />
            <span>{{ t('auth.setup.stepAdmin') }}</span>
          </li>
        </ol>
      </template>
    </SectionHeading>

    <p v-if="loadError" class="mt-4 flex items-start gap-1.5 text-error" role="alert">
      <UIcon :name="icons.error" class="mt-[3px] inline-block size-4 shrink-0" aria-hidden="true" />
      <span>{{ loadError }}</span>
    </p>

    <template v-else-if="status">
      <NoteLine v-if="!status.masterKey" class="mt-4" tone="warning">
        {{ t('auth.setup.masterKeyMissingTitle') }}
        <template #detail>
          {{ t('auth.setup.masterKeyMissingDetail') }}
        </template>
      </NoteLine>

      <!-- 第一步：数据库 -->
      <div v-if="step === 'database'" class="mt-4 space-y-4" data-state="database">
        <UFormField :label="t('auth.setup.setupCode')" :help="t('auth.setup.setupCodeHelp')">
          <UInput
            v-model="admin.setupCode"
            size="lg"
            class="w-full max-w-sm"
            :ui="{ base: 'font-mono uppercase tracking-widest' }"
            autocomplete="off"
            autocapitalize="characters"
            autocorrect="off"
            spellcheck="false"
            maxlength="256"
          />
        </UFormField>

        <template v-if="editable">
          <div>
            <SegmentedChoice v-model="mode" :items="MODES" :label="t('auth.setup.modeAria')" />
          </div>

          <form v-if="mode === 'fill'" class="space-y-4" @submit.prevent="runCheck">
            <div class="fields">
              <UFormField :label="t('setup.fact.host')" class="wide">
                <UInput v-model="connection.host" class="w-full" autocomplete="off" required />
              </UFormField>
              <UFormField :label="t('setup.fact.port')">
                <UInput v-model.number="connection.port" type="number" class="w-full" required />
              </UFormField>
              <UFormField :label="t('setup.fact.database')">
                <UInput v-model="connection.database" class="w-full" autocomplete="off" required />
              </UFormField>
              <UFormField :label="t('setup.fact.username')">
                <UInput v-model="connection.username" class="w-full" autocomplete="off" required />
              </UFormField>
              <UFormField :label="t('setup.fact.password')">
                <div class="k-input-row">
                  <UInput
                    v-model="connection.password"
                    :type="showConnectionPassword ? 'text' : 'password'"
                    class="min-w-0 flex-1"
                    autocomplete="new-password"
                  />
                  <UButton
                    type="button"
                    color="neutral"
                    variant="outline"
                    :icon="showConnectionPassword ? icons.hide : icons.reveal"
                    :aria-pressed="showConnectionPassword"
                    :aria-label="
                      showConnectionPassword
                        ? t('auth.setup.hideDbPasswordAria')
                        : t('auth.setup.showDbPasswordAria')
                    "
                    class="shrink-0 whitespace-nowrap"
                    @click="showConnectionPassword = !showConnectionPassword"
                  >
                    {{ showConnectionPassword ? t('common.hide') : t('common.show') }}
                  </UButton>
                </div>
              </UFormField>
              <UFormField :label="t('setup.fact.ssl')">
                <USelect v-model="connection.ssl" :items="SSL_MODE_ITEMS" class="w-full" />
              </UFormField>
            </div>
            <div class="actions">
              <UButton
                type="submit"
                color="neutral"
                variant="outline"
                :icon="icons.shieldCheck"
                :disabled="busy !== null && busy !== 'check'"
                :loading="busy === 'check'"
              >
                {{ t('auth.setup.check') }}
              </UButton>
              <UButton
                type="button"
                :icon="icons.plug"
                :disabled="!check?.ready || busy !== null"
                :loading="busy === 'connect'"
                @click="connect"
              >
                {{ t('auth.setup.connect') }}
              </UButton>
            </div>
          </form>

          <form v-else class="space-y-4" data-state="provision" @submit.prevent="createAndConnect">
            <p class="text-sm text-muted">
              {{ t('auth.setup.provisionIntro') }}
              <Hint :label="t('auth.setup.provisionRuleLabel')">
                {{ t('auth.setup.provisionRuleDetail') }}
              </Hint>
            </p>
            <div class="fields">
              <UFormField :label="t('setup.fact.host')" class="wide">
                <UInput v-model="provision.host" class="w-full" autocomplete="off" required />
              </UFormField>
              <UFormField :label="t('setup.fact.port')">
                <UInput v-model.number="provision.port" type="number" class="w-full" required />
              </UFormField>
              <UFormField :label="t('setup.fact.ssl')">
                <USelect v-model="provision.ssl" :items="SSL_MODE_ITEMS" class="w-full" />
              </UFormField>
              <UFormField :label="t('auth.setup.superuser')">
                <UInput v-model="provision.username" class="w-full" autocomplete="off" required />
              </UFormField>
              <UFormField :label="t('auth.setup.superuserPassword')">
                <div class="k-input-row">
                  <UInput
                    v-model="provision.password"
                    :type="showProvisionPassword ? 'text' : 'password'"
                    class="min-w-0 flex-1"
                    autocomplete="off"
                  />
                  <UButton
                    type="button"
                    color="neutral"
                    variant="outline"
                    :icon="showProvisionPassword ? icons.hide : icons.reveal"
                    :aria-pressed="showProvisionPassword"
                    :aria-label="
                      showProvisionPassword
                        ? t('auth.setup.hideSuperuserPasswordAria')
                        : t('auth.setup.showSuperuserPasswordAria')
                    "
                    class="shrink-0 whitespace-nowrap"
                    @click="showProvisionPassword = !showProvisionPassword"
                  >
                    {{ showProvisionPassword ? t('common.hide') : t('common.show') }}
                  </UButton>
                </div>
              </UFormField>
              <UFormField
                :label="t('auth.setup.maintenanceDb')"
                :help="t('auth.setup.maintenanceDbHelp')"
              >
                <UInput
                  v-model="provision.maintenance"
                  class="w-full font-mono"
                  autocomplete="off"
                  required
                />
              </UFormField>
              <UFormField :label="t('auth.setup.newRole')" :help="t('auth.setup.identifierHelp')">
                <UInput
                  v-model="provision.role"
                  class="w-full font-mono"
                  autocomplete="off"
                  required
                />
              </UFormField>
              <UFormField
                :label="t('auth.setup.newDatabase')"
                :help="t('auth.setup.identifierHelp')"
              >
                <UInput
                  v-model="provision.database"
                  class="w-full font-mono"
                  autocomplete="off"
                  required
                />
              </UFormField>
            </div>
            <div class="actions">
              <UButton
                type="submit"
                :icon="icons.plug"
                :disabled="busy !== null && busy !== 'provision'"
                :loading="busy === 'provision'"
              >
                {{ t('auth.setup.createAndConnect') }}
              </UButton>
            </div>
          </form>
        </template>

        <p v-if="error" class="flex items-start gap-1.5 text-error" role="alert">
          <UIcon
            :name="icons.error"
            class="mt-[3px] inline-block size-4 shrink-0"
            aria-hidden="true"
          />
          <span>{{ error }}</span>
        </p>

        <section v-if="rows.length" :aria-label="t('auth.setup.checkResults')">
          <SectionHeading
            :title="t('auth.setup.checkResults')"
            :level="2"
            :icon="icons.listChecks"
          />
          <ul class="checks">
            <li v-for="row in rows" :key="row.key" :data-verdict="row.verdict">
              <span class="check-label">{{ row.label }}</span>
              <span class="check-value">{{ row.value }}</span>
              <span class="check-verdict" :class="VERDICT_CLASSES[row.verdict]">
                <UIcon :name="VERDICT_ICONS[row.verdict]" class="k-icon-14" aria-hidden="true" />
                <span>{{ VERDICT_NAMES[row.verdict] }}</span>
              </span>
              <p v-if="row.detail" class="check-detail">{{ row.detail }}</p>
            </li>
          </ul>
        </section>
      </div>

      <!-- 第二步：创建管理员账号 -->
      <template v-else>
        <p class="mt-2 text-muted">{{ t('auth.setup.adminIntro') }}</p>
        <p v-if="connected" class="mt-1 flex items-center gap-1.5 text-sm text-muted">
          <UIcon
            :name="icons.checkCircle"
            class="inline-block size-4 shrink-0 text-success"
            aria-hidden="true"
          />
          <span>{{ t('auth.setup.connectedDb', { database: connected }) }}</span>
        </p>
        <div v-else-if="readySummary.length && status.database.summary" class="mt-2.5 space-y-1.5">
          <p v-if="status.database.source" class="text-xs text-muted">
            {{
              t('auth.setup.connectionFrom', {
                source: databaseSourceName(status.database.source),
              })
            }}
          </p>
          <details class="k-disclosure">
            <summary class="text-xs">
              <span class="flex min-w-0 items-center gap-1.5 text-highlighted">
                <UIcon
                  :name="icons.checkCircle"
                  class="inline-block size-3.5 shrink-0 text-success"
                  aria-hidden="true"
                />
                <span class="truncate">
                  {{
                    t('auth.setup.connectedOverview', {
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
              <PropertyList :groups="readySummary" density="compact" stack="never" />
            </div>
          </details>
        </div>

        <UForm
          :validate="validateAdmin"
          :state="admin"
          class="mt-3 space-y-3"
          data-state="admin"
          @submit="submitAdmin"
        >
          <UFormField
            :label="t('auth.setup.setupCode')"
            name="setupCode"
            :help="t('auth.setup.setupCodeHelp')"
          >
            <UInput
              v-model="admin.setupCode"
              size="lg"
              class="w-full"
              :ui="{ base: 'font-mono uppercase tracking-widest' }"
              autocomplete="off"
              autocapitalize="characters"
              autocorrect="off"
              spellcheck="false"
              maxlength="256"
            />
          </UFormField>
          <UFormField
            :label="t('auth.login.username')"
            name="username"
            :help="t('auth.setup.usernameHelp')"
          >
            <UInput v-model="admin.username" size="lg" autocomplete="username" class="w-full" />
          </UFormField>
          <UFormField :label="t('auth.setup.displayName')" name="displayName">
            <UInput v-model="admin.displayName" size="lg" class="w-full" />
          </UFormField>
          <UFormField
            :label="t('auth.login.password')"
            name="password"
            :help="t('auth.setup.passwordHelp')"
          >
            <div class="k-input-row">
              <UInput
                v-model="admin.password"
                size="lg"
                :type="showAdminPassword ? 'text' : 'password'"
                autocomplete="new-password"
                class="min-w-0 flex-1"
              />
              <UButton
                type="button"
                size="lg"
                color="neutral"
                variant="outline"
                :icon="showAdminPassword ? icons.hide : icons.reveal"
                :aria-pressed="showAdminPassword"
                :aria-label="
                  showAdminPassword
                    ? t('auth.setup.hideAdminPasswordAria')
                    : t('auth.setup.showAdminPasswordAria')
                "
                class="shrink-0 whitespace-nowrap"
                @click="showAdminPassword = !showAdminPassword"
              >
                {{ showAdminPassword ? t('common.hide') : t('common.show') }}
              </UButton>
            </div>
          </UFormField>
          <p v-if="error" class="flex items-start gap-1.5 text-error" role="alert">
            <UIcon
              :name="icons.error"
              class="mt-[3px] inline-block size-4 shrink-0"
              aria-hidden="true"
            />
            <span>{{ error }}</span>
          </p>
          <UButton type="submit" size="lg" block :icon="icons.userPlus" :loading="busy === 'admin'">
            {{ t('auth.setup.createAndLogin') }}
          </UButton>
        </UForm>
      </template>
    </template>
  </EntryFrame>
</template>

<style scoped>
.steps {
  display: flex;
  gap: 12px;
  font-size: 13px;
}
.steps li {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.steps .done .step-icon {
  color: var(--ui-success);
}
.steps .on {
  color: var(--ui-text-highlighted);
  font-weight: 600;
}
.fields {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px 16px;
}
.fields .wide {
  grid-column: span 2;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.checks {
  margin-top: 4px;
}
.checks li {
  display: grid;
  grid-template-columns: 7.5rem minmax(0, 1fr) auto;
  gap: 2px 12px;
  align-items: center;
  padding: 6px 0;
  border-bottom: 1px solid var(--ui-border);
  font-size: 14px;
}
.check-label {
  color: var(--ui-text-muted);
  font-size: 13px;
}
.check-value {
  overflow-wrap: anywhere;
}
.check-verdict {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 13px;
}
.check-detail {
  grid-column: 2 / -1;
  color: var(--ui-text-muted);
  font-size: 13px;
}
@media (max-width: 767.98px) {
  .fields {
    grid-template-columns: minmax(0, 1fr);
  }
  .fields .wide {
    grid-column: auto;
  }
  .checks li {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .check-label {
    grid-column: 1 / -1;
  }
  .check-detail {
    grid-column: 1 / -1;
  }
}
</style>
