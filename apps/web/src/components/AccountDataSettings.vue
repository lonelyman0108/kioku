<script setup lang="ts">
import {
  ChangePasswordRequest,
  COMMIT_SHA,
  DISPLAY_NAME_MAX,
  DisplayName,
  formatBuildInfoText,
  LOCALE_NATIVE_NAMES,
  localizeContractMessage,
  parseVersionDisplay,
  SUPPORTED_LOCALES,
  type InboxResponse,
  type Locale,
  type LocalePreference,
  type SessionItem,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { useCopy } from '../composables/useCopy'
import { useLogout } from '../composables/useLogout'
import { ME_KEY, useSession } from '../composables/useSession'
import { useI18n } from '../i18n'
import { icons } from '../icons'
import { formatRelative, formatShort, formatTime } from '../time'
import { parseUserAgent, type SessionDeviceKind } from '../userAgent'
import ConsequenceModal from './ConsequenceModal.vue'
import SegmentedChoice from './SegmentedChoice.vue'
import SettingsPaneShell from './SettingsPaneShell.vue'
import ReadFailureNote from './ui/ReadFailureNote.vue'
import SectionHeading from './ui/SectionHeading.vue'

const LOCALE_SETTINGS_KEY = ['locale-settings'] as const

const dirtyModel = defineModel<boolean>('dirty', { default: false })
const toast = useToast()
const queryClient = useQueryClient()
const { me } = useSession()
const logout = useLogout()
const copy = useCopy()
const { t, locale, preference: localePreference, setPreference } = useI18n()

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
      locale.value,
    ),
    { success: t('settings.account.buildInfoCopied') },
  )
}

// 语言与区域
const localeQuery = useQuery({
  queryKey: LOCALE_SETTINGS_KEY,
  queryFn: () => api.getLocaleSettings(),
  staleTime: 30_000,
})
const instanceLocale = computed<Locale>(
  () => localeQuery.data.value?.locale ?? me.data.value?.locale ?? 'en',
)
const instanceLocaleBusy = ref(false)

const displayLocaleOptions = computed(() => [
  { value: 'system' as const, label: t('locale.system') },
  ...SUPPORTED_LOCALES.map((code) => ({
    value: code as LocalePreference,
    label: LOCALE_NATIVE_NAMES[code],
  })),
])

const instanceLocaleOptions = computed(() =>
  SUPPORTED_LOCALES.map((code) => ({
    value: code,
    label: LOCALE_NATIVE_NAMES[code],
    disabled: instanceLocaleBusy.value || localeQuery.isPending.value,
  })),
)

function onDisplayLocaleChange(next: LocalePreference) {
  setPreference(next)
}

async function onInstanceLocaleChange(next: Locale) {
  if (instanceLocaleBusy.value || next === instanceLocale.value) return
  instanceLocaleBusy.value = true
  try {
    const saved = await api.updateLocaleSettings({ locale: next })
    queryClient.setQueryData(LOCALE_SETTINGS_KEY, saved)
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: LOCALE_SETTINGS_KEY }),
      queryClient.invalidateQueries({ queryKey: ME_KEY }),
    ])
    const pendingCount = queryClient.getQueryData<InboxResponse>(['inbox'])?.pendingCount ?? 0
    toast.add({
      title: t('settings.account.instanceLanguageSaved'),
      ...(pendingCount > 0
        ? {
            description: t('settings.account.instanceLanguagePendingHint', { count: pendingCount }),
          }
        : {}),
      color: 'success',
    })
  } catch (err) {
    toast.add({
      title: err instanceof ApiError ? err.message : t('settings.account.saveFailed'),
      color: 'error',
    })
  } finally {
    instanceLocaleBusy.value = false
  }
}

// 账号资料
const displayName = ref('')
const syncedDisplayName = ref<string | null>(null)
const profileBusy = ref(false)
const profileDirty = computed(
  () =>
    syncedDisplayName.value !== null &&
    me.data.value !== undefined &&
    me.data.value !== null &&
    displayName.value.trim() !== syncedDisplayName.value,
)
watch(
  () => me.data.value?.displayName,
  (val) => {
    if (val === undefined) return
    if (syncedDisplayName.value === null || !profileDirty.value) {
      displayName.value = val
      syncedDisplayName.value = val
    }
  },
  { immediate: true },
)
const profileValid = computed(() => DisplayName.safeParse(displayName.value).success)

async function saveProfile() {
  if (profileBusy.value || !profileDirty.value || !profileValid.value) return
  profileBusy.value = true
  try {
    const updated = await api.updateProfile({ displayName: displayName.value.trim() })
    displayName.value = updated.displayName
    syncedDisplayName.value = updated.displayName
    queryClient.setQueryData(ME_KEY, updated)
    toast.add({ title: t('settings.account.displayNameUpdated'), color: 'success' })
  } catch (err) {
    toast.add({
      title: err instanceof ApiError ? err.message : t('settings.account.saveFailed'),
      color: 'error',
    })
  } finally {
    profileBusy.value = false
  }
}

// 修改密码
const passwordForm = reactive({
  currentPassword: '',
  newPassword: '',
  confirmPassword: '',
})
const showCurrentPassword = ref(false)
const showNewPassword = ref(false)
const showConfirmPassword = ref(false)
const passwordBusy = ref(false)
const passwordError = ref<string | null>(null)

function resetPasswordForm() {
  passwordForm.currentPassword = ''
  passwordForm.newPassword = ''
  passwordForm.confirmPassword = ''
  passwordError.value = null
  showCurrentPassword.value = false
  showNewPassword.value = false
  showConfirmPassword.value = false
}

const passwordMismatch = computed(
  () =>
    passwordForm.confirmPassword.length > 0 &&
    passwordForm.newPassword !== passwordForm.confirmPassword,
)

const passwordReady = computed(
  () =>
    passwordForm.currentPassword.length > 0 &&
    passwordForm.newPassword.length >= 10 &&
    passwordForm.newPassword === passwordForm.confirmPassword,
)

const passwordDirty = computed(
  () =>
    passwordForm.currentPassword.length > 0 ||
    passwordForm.newPassword.length > 0 ||
    passwordForm.confirmPassword.length > 0,
)

watch(
  () => profileDirty.value || passwordDirty.value,
  (changed) => {
    dirtyModel.value = changed
  },
  { immediate: true },
)

async function changePassword() {
  if (passwordBusy.value || !passwordReady.value) return
  const parsed = ChangePasswordRequest.safeParse({
    currentPassword: passwordForm.currentPassword,
    newPassword: passwordForm.newPassword,
  })
  if (!parsed.success) {
    const issueMsg = parsed.error.issues[0]?.message
    passwordError.value = issueMsg
      ? localizeContractMessage(issueMsg, locale.value)
      : t('settings.account.passwordCheckFormat')
    return
  }
  passwordBusy.value = true
  passwordError.value = null
  try {
    await api.changePassword(parsed.data)
    resetPasswordForm()
    toast.add({ title: t('settings.account.passwordUpdated'), color: 'success' })
    void queryClient.invalidateQueries({ queryKey: ['auth-sessions'] })
  } catch (err) {
    passwordError.value =
      err instanceof ApiError ? err.message : t('settings.account.passwordUpdateFailed')
  } finally {
    passwordBusy.value = false
  }
}

// 登录设备
const sessionsQuery = useQuery({
  queryKey: ['auth-sessions'] as const,
  queryFn: () => api.sessions(),
})
const sessions = computed(() => sessionsQuery.data.value?.items ?? [])
const otherSessions = computed(() => sessions.value.filter((s) => !s.current))

function deviceIconOf(current: boolean, kind: SessionDeviceKind): string {
  if (current) return icons.currentDevice
  if (kind === 'mobile') return icons.deviceMobile
  if (kind === 'tablet') return icons.deviceTablet
  return icons.deviceDesktop
}

const sessionRows = computed(() =>
  sessions.value.map((session) => {
    const ua = parseUserAgent(session.userAgent)
    return {
      session,
      uaLabel: ua.label,
      icon: deviceIconOf(session.current, ua.deviceKind),
    }
  }),
)

// 单台设备下线确认
const revokingSession = ref<{ session: SessionItem; uaLabel: string } | null>(null)
const revokeBusy = ref(false)
const revokeError = ref<string | null>(null)

function requestRevokeSession(session: SessionItem, uaLabel: string) {
  revokingSession.value = { session, uaLabel }
  revokeError.value = null
}

async function confirmRevokeSession() {
  const target = revokingSession.value
  if (!target || revokeBusy.value) return
  revokeBusy.value = true
  revokeError.value = null
  try {
    await api.revokeSession(target.session.id)
    revokingSession.value = null
    toast.add({
      title: t('settings.account.revokedDeviceToast', { device: target.uaLabel }),
      color: 'success',
    })
    void queryClient.invalidateQueries({ queryKey: ['auth-sessions'] })
  } catch (err) {
    revokeError.value = err instanceof ApiError ? err.message : t('settings.account.actionFailed')
  } finally {
    revokeBusy.value = false
  }
}

// 一键下线其他设备
const kickOthersOpen = ref(false)
const kickOthersBusy = ref(false)
const kickOthersError = ref<string | null>(null)

async function confirmKickOthers() {
  const targets = otherSessions.value
  if (!targets.length || kickOthersBusy.value) return
  kickOthersBusy.value = true
  kickOthersError.value = null
  try {
    const results = await Promise.allSettled(targets.map((s) => api.revokeSession(s.id)))
    const failed = results.filter(
      (r) => r.status === 'rejected' && !(r.reason instanceof ApiError && r.reason.status === 404),
    ).length
    const succeeded = results.length - failed
    await queryClient.invalidateQueries({ queryKey: ['auth-sessions'] })
    if (failed === 0) {
      kickOthersOpen.value = false
      toast.add({
        title: t('settings.account.kickedOthersToast', { count: succeeded }),
        color: 'success',
      })
    } else {
      kickOthersError.value = t('settings.account.kickedOthersPartialError', {
        succeeded,
        failed,
      })
    }
  } finally {
    kickOthersBusy.value = false
  }
}

defineExpose({ onInstanceLocaleChange })
</script>

<template>
  <SettingsPaneShell :title="t('settings.account.title')" stack-class="gap-7">
    <template #status>
      <span v-if="me.data.value">
        {{ t('settings.account.usernameStatus')
        }}<code class="font-mono">{{ me.data.value.username }}</code>
      </span>
      <span v-if="me.data.value" class="status-sep" aria-hidden="true">·</span>
      <span class="tabular-nums">{{
        t('settings.account.sessionCount', { count: sessions.length })
      }}</span>
    </template>

    <template v-if="otherSessions.length > 0" #actions>
      <UButton
        size="sm"
        color="error"
        variant="outline"
        :icon="icons.logout"
        class="shrink-0 whitespace-nowrap"
        @click="((kickOthersOpen = true), (kickOthersError = null))"
      >
        {{ t('settings.account.kickOthers') }}
      </UButton>
    </template>

    <!-- 账号资料 -->
    <section class="k-section">
      <SectionHeading
        :title="t('settings.account.profileSection')"
        :icon="icons.account"
        :level="2"
      />
      <dl class="prop-list">
        <div class="prop-row">
          <dt class="prop-dt">{{ t('settings.account.username') }}</dt>
          <dd class="prop-dd">
            <span class="username-static font-mono">{{ me.data.value?.username ?? '—' }}</span>
          </dd>
        </div>
        <div class="prop-row">
          <dt class="prop-dt">
            <label for="account-display-name">{{ t('settings.account.displayName') }}</label>
          </dt>
          <dd class="prop-dd">
            <form class="profile-inline-form" @submit.prevent="saveProfile">
              <UInput
                id="account-display-name"
                v-model="displayName"
                :maxlength="DISPLAY_NAME_MAX"
                class="min-w-0 flex-1"
              />
              <UButton
                type="submit"
                :icon="icons.check"
                :loading="profileBusy"
                :disabled="!profileDirty || !profileValid"
                class="shrink-0 whitespace-nowrap"
              >
                {{ t('common.save') }}
              </UButton>
            </form>
          </dd>
        </div>
      </dl>
    </section>

    <!-- 语言与区域 -->
    <section class="k-section">
      <SectionHeading
        :title="t('settings.account.languageSection')"
        :icon="icons.globe"
        :level="2"
      />
      <ReadFailureNote v-if="localeQuery.isError.value" :query="localeQuery" />
      <dl class="prop-list">
        <div class="prop-row prop-row-top">
          <dt class="prop-dt prop-dt-top">{{ t('settings.account.displayLanguage') }}</dt>
          <dd class="prop-dd space-y-1.5">
            <SegmentedChoice
              :model-value="localePreference"
              :items="displayLocaleOptions"
              :label="t('settings.account.displayLanguage')"
              compact
              @update:model-value="onDisplayLocaleChange"
            />
            <p class="prop-note">{{ t('settings.account.displayLanguageHint') }}</p>
          </dd>
        </div>
        <div class="prop-row prop-row-top">
          <dt class="prop-dt prop-dt-top">{{ t('settings.account.instanceLanguage') }}</dt>
          <dd class="prop-dd space-y-1.5">
            <div class="locale-control-row">
              <USkeleton v-if="localeQuery.isPending.value" class="h-7 w-52" />
              <SegmentedChoice
                v-else
                :model-value="instanceLocale"
                :items="instanceLocaleOptions"
                :label="t('settings.account.instanceLanguage')"
                compact
                @update:model-value="onInstanceLocaleChange"
              />
              <span v-if="instanceLocaleBusy" class="locale-saving">
                <UIcon :name="icons.loader" class="k-icon-12 animate-spin" aria-hidden="true" />
                <span>{{ t('common.saving') }}</span>
              </span>
            </div>
            <p class="prop-note">{{ t('settings.account.instanceLanguageHint') }}</p>
          </dd>
        </div>
      </dl>
    </section>

    <!-- 修改密码 -->
    <section class="k-section">
      <SectionHeading
        :title="t('settings.account.passwordSection')"
        :icon="icons.lock"
        :level="2"
      />
      <form class="space-y-4" @submit.prevent="changePassword">
        <div class="grid gap-4 sm:grid-cols-2">
          <UFormField :label="t('settings.account.currentPassword')">
            <div class="k-input-row">
              <UInput
                v-model="passwordForm.currentPassword"
                :type="showCurrentPassword ? 'text' : 'password'"
                :placeholder="t('settings.account.currentPasswordPlaceholder')"
                autocomplete="current-password"
                class="min-w-0 flex-1"
              />
              <UButton
                type="button"
                color="neutral"
                variant="outline"
                :icon="showCurrentPassword ? icons.hide : icons.reveal"
                :aria-pressed="showCurrentPassword"
                :aria-label="
                  showCurrentPassword
                    ? t('settings.account.hideCurrentPassword')
                    : t('settings.account.showCurrentPassword')
                "
                class="shrink-0 whitespace-nowrap"
                @click="showCurrentPassword = !showCurrentPassword"
              >
                {{ showCurrentPassword ? t('settings.account.hide') : t('settings.account.show') }}
              </UButton>
            </div>
          </UFormField>
          <div class="hidden sm:block" aria-hidden="true" />
          <UFormField
            :label="t('settings.account.newPassword')"
            :help="t('settings.account.newPasswordHelp')"
          >
            <div class="k-input-row">
              <UInput
                v-model="passwordForm.newPassword"
                :type="showNewPassword ? 'text' : 'password'"
                :placeholder="t('settings.account.newPasswordPlaceholder')"
                autocomplete="new-password"
                class="min-w-0 flex-1"
              />
              <UButton
                type="button"
                color="neutral"
                variant="outline"
                :icon="showNewPassword ? icons.hide : icons.reveal"
                :aria-pressed="showNewPassword"
                :aria-label="
                  showNewPassword
                    ? t('settings.account.hideNewPassword')
                    : t('settings.account.showNewPassword')
                "
                class="shrink-0 whitespace-nowrap"
                @click="showNewPassword = !showNewPassword"
              >
                {{ showNewPassword ? t('settings.account.hide') : t('settings.account.show') }}
              </UButton>
            </div>
          </UFormField>
          <UFormField
            :label="t('settings.account.confirmPassword')"
            :error="passwordMismatch ? t('settings.account.passwordMismatch') : undefined"
          >
            <div class="k-input-row">
              <UInput
                v-model="passwordForm.confirmPassword"
                :type="showConfirmPassword ? 'text' : 'password'"
                :placeholder="t('settings.account.confirmPasswordPlaceholder')"
                autocomplete="new-password"
                class="min-w-0 flex-1"
              />
              <UButton
                type="button"
                color="neutral"
                variant="outline"
                :icon="showConfirmPassword ? icons.hide : icons.reveal"
                :aria-pressed="showConfirmPassword"
                :aria-label="
                  showConfirmPassword
                    ? t('settings.account.hideConfirmPassword')
                    : t('settings.account.showConfirmPassword')
                "
                class="shrink-0 whitespace-nowrap"
                @click="showConfirmPassword = !showConfirmPassword"
              >
                {{ showConfirmPassword ? t('settings.account.hide') : t('settings.account.show') }}
              </UButton>
            </div>
          </UFormField>
        </div>
        <p v-if="passwordError" class="text-sm text-error" role="alert">{{ passwordError }}</p>
        <div class="flex flex-wrap items-center gap-2">
          <UButton
            type="submit"
            size="sm"
            :icon="icons.check"
            :loading="passwordBusy"
            :disabled="!passwordReady"
          >
            {{ t('settings.account.updatePassword') }}
          </UButton>
          <UButton
            v-if="passwordDirty"
            type="button"
            size="sm"
            color="neutral"
            variant="outline"
            :icon="icons.restore"
            :disabled="passwordBusy"
            @click="resetPasswordForm"
          >
            {{ t('settings.account.reset') }}
          </UButton>
        </div>
      </form>
    </section>

    <!-- 登录设备 -->
    <section class="k-section">
      <SectionHeading
        :title="t('settings.account.devicesSection')"
        :icon="icons.currentDevice"
        :level="2"
      >
        <template #hint>
          <span class="k-count">{{ sessions.length }}</span>
        </template>
      </SectionHeading>

      <ReadFailureNote v-if="sessionsQuery.isError.value" :query="sessionsQuery" />
      <div v-if="sessionsQuery.isPending.value" class="space-y-2">
        <USkeleton v-for="n in 2" :key="n" class="h-12 w-full" />
      </div>
      <ul v-else class="device-list">
        <li v-for="{ session, uaLabel, icon } in sessionRows" :key="session.id" class="device-row">
          <div class="device-lead">
            <UIcon
              :name="icon"
              class="k-icon-16 session-icon"
              :class="session.current ? 'is-current' : 'is-other'"
              aria-hidden="true"
            />
            <div class="min-w-0 space-y-0.5">
              <p class="device-title">
                <span :title="session.userAgent ?? undefined">{{ uaLabel }}</span>
                <span v-if="session.current" class="k-tag is-ok">{{
                  t('settings.account.currentDevice')
                }}</span>
              </p>
              <p class="device-meta">
                <code class="font-mono">{{
                  session.clientAddress ?? t('settings.account.unknownAddress')
                }}</code>
                <span class="meta-sep" aria-hidden="true">·</span>
                <span>
                  {{ t('settings.account.signedInAt') }}
                  <time :datetime="session.createdAt" :title="formatTime(session.createdAt)">
                    {{ formatShort(session.createdAt) }}
                  </time>
                </span>
                <span class="meta-sep" aria-hidden="true">·</span>
                <span>
                  {{ t('settings.account.lastActive') }}
                  <time :datetime="session.lastActiveAt" :title="formatTime(session.lastActiveAt)">
                    {{ formatRelative(session.lastActiveAt) }}
                  </time>
                </span>
              </p>
            </div>
          </div>

          <UButton
            v-if="session.current"
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.logout"
            class="device-action shrink-0 whitespace-nowrap"
            @click="logout"
          >
            {{ t('settings.account.logoutCurrent') }}
          </UButton>
          <UButton
            v-else
            size="xs"
            color="error"
            variant="outline"
            :icon="icons.logout"
            class="device-action shrink-0 whitespace-nowrap"
            @click="requestRevokeSession(session, uaLabel)"
          >
            {{ t('settings.account.revokeDevice') }}
          </UButton>
        </li>
      </ul>
    </section>

    <!-- 服务版本 -->
    <section v-if="versionDisplay" class="k-section">
      <SectionHeading :title="t('settings.account.versionSection')" :icon="icons.info" :level="2">
        <template #actions>
          <UButton
            type="button"
            size="xs"
            color="neutral"
            variant="outline"
            :icon="icons.copy"
            class="shrink-0 whitespace-nowrap"
            @click="copyBuildInfo"
          >
            {{ t('settings.account.copyBuildInfo') }}
          </UButton>
        </template>
      </SectionHeading>
      <dl class="prop-list">
        <div class="prop-row">
          <dt class="prop-dt">{{ t('settings.account.currentVersion') }}</dt>
          <dd class="prop-dd version-value-row">
            <code class="version-full font-mono">{{ versionDisplay.fullVersion }}</code>
            <span
              v-if="versionDisplay.badge && versionDisplay.badge !== versionDisplay.shortCommit"
              class="k-tag font-mono"
              :class="versionDisplay.badgeTone === 'warn' ? 'is-warn' : 'is-neutral'"
            >
              {{ versionDisplay.badge }}
            </span>
          </dd>
        </div>
        <div class="prop-row">
          <dt class="prop-dt">{{ t('settings.account.commit') }}</dt>
          <dd class="prop-dd">
            <code
              v-if="versionDisplay.shortCommit"
              class="version-full font-mono"
              :title="fullCommit ?? versionDisplay.shortCommit"
            >
              {{ versionDisplay.shortCommit }}
            </code>
            <span v-else class="text-muted">—</span>
          </dd>
        </div>
        <div class="prop-row">
          <dt class="prop-dt">{{ t('settings.account.builtAt') }}</dt>
          <dd class="prop-dd tabular-nums">
            <time v-if="builtAtIso && builtAtText" :datetime="builtAtIso" :title="builtAtIso">
              {{ builtAtText }}
            </time>
            <span v-else class="text-muted">—</span>
          </dd>
        </div>
      </dl>
    </section>

    <ConsequenceModal
      :open="revokingSession !== null"
      :title="t('settings.account.revokeOneTitle', { device: revokingSession?.uaLabel ?? '' })"
      :consequences="[
        t('settings.account.revokeOneConsequence1', {
          address: revokingSession?.session.clientAddress ?? t('settings.account.unknownAddress'),
        }),
        t('settings.account.revokeConsequenceKeysSafe'),
      ]"
      :action="t('settings.account.revokeOneAction')"
      :action-icon="icons.logout"
      :busy="revokeBusy"
      :error="revokeError"
      @confirm="confirmRevokeSession"
      @close="revokingSession = null"
    />

    <ConsequenceModal
      :open="kickOthersOpen"
      :title="t('settings.account.kickOthersTitle', { count: otherSessions.length })"
      :consequences="[
        t('settings.account.kickOthersConsequence1', { count: otherSessions.length }),
        t('settings.account.revokeConsequenceKeysSafe'),
      ]"
      :action="t('settings.account.kickOthersAction')"
      :action-icon="icons.logout"
      :busy="kickOthersBusy"
      :error="kickOthersError"
      @confirm="confirmKickOthers"
      @close="kickOthersOpen = false"
    />
  </SettingsPaneShell>
</template>

<style scoped>
.prop-list {
  margin: 0;
  display: flex;
  flex-direction: column;
}
.prop-row {
  display: grid;
  grid-template-columns: 128px minmax(0, 1fr);
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--ui-border);
  font-size: 14px;
}
.prop-row-top {
  align-items: start;
}
.prop-row:last-child {
  border-bottom: 0;
}
.prop-dt {
  font-size: 13px;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.prop-dt-top {
  padding-top: 4px;
}
.prop-dd {
  margin: 0;
  min-width: 0;
}
.prop-note {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}
.locale-control-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
}
.locale-saving {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.username-static {
  font-size: 14px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.version-value-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.version-full {
  font-size: 13px;
  color: var(--ui-text-highlighted);
  overflow-wrap: anywhere;
}
.profile-inline-form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  max-width: 24rem;
}
.device-list {
  display: flex;
  flex-direction: column;
}
.device-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  padding: 12px 2px;
  border-bottom: 1px solid var(--ui-border);
}
.device-lead {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
  flex: 1 1 16rem;
}
.session-icon {
  margin-top: 3px;
}
.session-icon.is-current {
  color: var(--ui-text-highlighted);
}
.session-icon.is-other {
  color: var(--ui-text-muted);
}
.device-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 500;
  color: var(--ui-text-highlighted);
}
.device-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  font-size: 12px;
  color: var(--ui-text-muted);
}
.device-meta code {
  overflow-wrap: anywhere;
  word-break: break-all;
}

@media (max-width: 767.98px) {
  .prop-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }
  .device-row {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }
  .device-lead {
    flex: none;
    width: 100%;
  }
  .device-meta {
    column-gap: 10px;
  }
  .meta-sep {
    display: none;
  }
  .device-action {
    align-self: flex-start;
    margin-left: 26px;
  }
}
</style>
