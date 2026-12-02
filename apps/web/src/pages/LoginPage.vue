<script setup lang="ts">
import { onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import EntryFrame from '../components/ui/EntryFrame.vue'
import SectionHeading from '../components/ui/SectionHeading.vue'
import { ME_KEY } from '../composables/useSession'
import { t } from '../i18n'
import { icons } from '../icons'
import { queryClient } from '../query'

const router = useRouter()
const route = useRoute()
const state = reactive({ username: '', password: '' })
const fieldErrors = reactive<{ username: string | null; password: string | null }>({
  username: null,
  password: null,
})
const showPassword = ref(false)
const error = ref<string | null>(null)
const submitting = ref(false)
const usernameInputRef = ref<{ inputRef?: HTMLInputElement | null } | null>(null)
const passwordInputRef = ref<{ inputRef?: HTMLInputElement | null } | null>(null)

onMounted(() => {
  usernameInputRef.value?.inputRef?.focus()
})

watch(
  () => state.username,
  () => {
    fieldErrors.username = null
    error.value = null
  },
)

watch(
  () => state.password,
  () => {
    fieldErrors.password = null
    error.value = null
  },
)

async function submit() {
  if (submitting.value) return
  const username = state.username.trim()
  fieldErrors.username = username ? null : t('auth.login.usernameRequired')
  fieldErrors.password = state.password ? null : t('auth.login.passwordRequired')
  if (fieldErrors.username) {
    usernameInputRef.value?.inputRef?.focus()
    return
  }
  if (fieldErrors.password) {
    passwordInputRef.value?.inputRef?.focus()
    return
  }
  submitting.value = true
  error.value = null
  try {
    const me = await api.login(username, state.password)
    showPassword.value = false
    // 换了账号：之前缓存的记忆、应用等都不能再用
    queryClient.clear()
    queryClient.setQueryData(ME_KEY, me)
    // 只接受站内路径，避免登录后被带到别的站点
    const next =
      typeof route.query.next === 'string' &&
      route.query.next.startsWith('/') &&
      !route.query.next.startsWith('//')
        ? route.query.next
        : '/'
    await router.replace(next)
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : t('auth.login.failed')
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <EntryFrame>
    <SectionHeading :title="t('auth.login.title')" :level="1" :icon="icons.lock" />
    <form class="mt-4 space-y-4" novalidate @submit.prevent="submit">
      <UFormField :label="t('auth.login.username')" :error="fieldErrors.username ?? undefined">
        <UInput
          ref="usernameInputRef"
          v-model="state.username"
          size="lg"
          autocomplete="username"
          autofocus
          class="w-full"
          required
        />
      </UFormField>
      <UFormField :label="t('auth.login.password')" :error="fieldErrors.password ?? undefined">
        <div class="k-input-row">
          <UInput
            ref="passwordInputRef"
            v-model="state.password"
            size="lg"
            :type="showPassword ? 'text' : 'password'"
            autocomplete="current-password"
            class="min-w-0 flex-1"
            required
          />
          <UButton
            type="button"
            size="lg"
            color="neutral"
            variant="outline"
            :icon="showPassword ? icons.hide : icons.reveal"
            :aria-pressed="showPassword"
            :aria-label="
              showPassword ? t('auth.login.hidePasswordAria') : t('auth.login.showPasswordAria')
            "
            class="shrink-0 whitespace-nowrap"
            @click="showPassword = !showPassword"
          >
            {{ showPassword ? t('common.hide') : t('common.show') }}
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
      <UButton type="submit" size="lg" block :icon="icons.logIn" :loading="submitting">{{
        t('auth.login.submit')
      }}</UButton>
    </form>
  </EntryFrame>
</template>
