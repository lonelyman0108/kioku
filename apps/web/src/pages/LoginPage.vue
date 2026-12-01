<script setup lang="ts">
import { reactive, ref } from 'vue'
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
const error = ref<string | null>(null)
const submitting = ref(false)

async function submit() {
  submitting.value = true
  error.value = null
  try {
    const me = await api.login(state.username, state.password)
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
    <form class="mt-4 space-y-4" @submit.prevent="submit">
      <UFormField :label="t('auth.login.username')">
        <UInput
          v-model="state.username"
          size="lg"
          autocomplete="username"
          class="w-full"
          required
        />
      </UFormField>
      <UFormField :label="t('auth.login.password')">
        <UInput
          v-model="state.password"
          size="lg"
          type="password"
          autocomplete="current-password"
          class="w-full"
          required
        />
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
