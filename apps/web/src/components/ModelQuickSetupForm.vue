<script setup lang="ts">
import { UPSTREAM_API_KEY_LABEL, type ModelsSettingsResponse } from '@kioku/contracts'
import { computed, onUnmounted, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { t } from '../i18n'
import { icons } from '../icons'
import {
  buildQuickSetupPayload,
  createEmptyQuickSetupDraft,
  validateQuickSetupDraft,
} from '../modelQuickSetup'
import { formatProbeMessage, useModelProbe } from './SettingsPaneShell.vue'
import NoteLine from './ui/NoteLine.vue'
import PasswordInput from './ui/PasswordInput.vue'

const BASE_URL_PLACEHOLDER = 'https://api.example.com/v1'
const API_KEY_PARAM = { apiKey: UPSTREAM_API_KEY_LABEL }

const props = withDefaults(
  defineProps<{
    hasMasterKey: boolean
    submitLabel: string
    submitIcon?: string
    disabled?: boolean
  }>(),
  {
    submitIcon: icons.check,
    disabled: false,
  },
)

const emit = defineEmits<{
  saved: [saved: ModelsSettingsResponse]
}>()

const dirtyModel = defineModel<boolean>('dirty', { default: false })
const draft = reactive(createEmptyQuickSetupDraft())
const showPrimaryKey = ref(false)
const showEmbeddingKey = ref(false)
const attemptedSubmit = ref(false)
const saving = ref(false)
const submitError = ref<string | null>(null)
const probe = useModelProbe()

watch(
  () => props.hasMasterKey,
  (ok) => {
    if (!ok) {
      draft.apiKey = ''
      draft.embeddingApiKey = ''
      showPrimaryKey.value = false
      showEmbeddingKey.value = false
    }
  },
  { immediate: true },
)

watch(
  draft,
  () => {
    submitError.value = null
    dirtyModel.value = Boolean(
      draft.baseUrl.trim() ||
      draft.apiKey.trim() ||
      draft.chatModel.trim() ||
      draft.embeddingModel.trim() ||
      draft.embeddingBaseUrl.trim() ||
      draft.embeddingApiKey.trim(),
    )
  },
  { deep: true, immediate: true },
)

onUnmounted(() => {
  dirtyModel.value = false
})

watch(
  () => [draft.baseUrl, draft.apiKey, draft.chatModel],
  () => {
    probe.clear('chat')
    if (!draft.separateEmbedding) probe.clear('embedding')
  },
)

watch(
  () => [
    draft.separateEmbedding,
    draft.embeddingBaseUrl,
    draft.embeddingApiKey,
    draft.embeddingModel,
  ],
  () => {
    probe.clear('embedding')
  },
)

const validation = computed(() =>
  validateQuickSetupDraft(draft, { hasMasterKey: props.hasMasterKey }),
)
const visibleErrors = computed(() => (attemptedSubmit.value ? validation.value.fieldErrors : {}))
const hasAnyModel = computed(() => validation.value.hasChat || validation.value.hasEmbedding)

const effectiveEmbeddingUrl = computed(() =>
  draft.separateEmbedding ? draft.embeddingBaseUrl : draft.baseUrl,
)
const effectiveEmbeddingKey = computed(() =>
  draft.separateEmbedding ? draft.embeddingApiKey : draft.apiKey,
)

const canTestChat = computed(
  () =>
    Boolean(draft.baseUrl.trim() && draft.chatModel.trim()) &&
    !probe.testingKey.value &&
    !saving.value &&
    !props.disabled,
)
const canTestEmbedding = computed(
  () =>
    Boolean(effectiveEmbeddingUrl.value.trim() && draft.embeddingModel.trim()) &&
    !probe.testingKey.value &&
    !saving.value &&
    !props.disabled,
)

const chatProbe = computed(() => probe.results.chat ?? null)
const embeddingProbe = computed(() => probe.results.embedding ?? null)

const primaryKeyPlaceholder = computed(() =>
  props.hasMasterKey
    ? 'sk-...'
    : t('settings.models.library.keyPlaceholderNoMaster', API_KEY_PARAM),
)
const primaryKeyHint = computed(() =>
  props.hasMasterKey
    ? t('settings.models.library.keyHintUnset')
    : t('settings.models.library.keyHintNoMaster'),
)

async function runTest(slot: 'chat' | 'embedding') {
  const isChat = slot === 'chat'
  const baseUrl = (isChat ? draft.baseUrl : effectiveEmbeddingUrl.value).trim()
  const model = (isChat ? draft.chatModel : draft.embeddingModel).trim()
  if (!baseUrl || !model) return
  const rawKey = props.hasMasterKey
    ? (isChat ? draft.apiKey : effectiveEmbeddingKey.value).trim()
    : ''
  await probe.run(slot, {
    kind: isChat ? 'chat_llm' : 'embedding',
    baseUrl,
    model,
    ...(rawKey ? { apiKey: rawKey } : {}),
    useSavedKey: false,
  })
}

async function submit() {
  if (saving.value || props.disabled || !hasAnyModel.value) return
  attemptedSubmit.value = true
  submitError.value = null
  if (!validation.value.canSubmit) return

  saving.value = true
  try {
    const payload = buildQuickSetupPayload(draft, { hasMasterKey: props.hasMasterKey })
    const saved = await api.saveModelsSettings(payload)
    dirtyModel.value = false
    emit('saved', saved)
  } catch (err) {
    submitError.value = err instanceof ApiError ? err.message : t('common.saveFailed')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="quick-form space-y-4" novalidate @submit.prevent="submit">
    <div class="k-card endpoint-card">
      <div v-if="draft.separateEmbedding" class="endpoint-head">
        <UIcon :name="icons.sparkles" class="k-icon-14 k-icon-muted" aria-hidden="true" />
        <span>{{ t('settings.models.quick.chatEndpointHeading') }}</span>
      </div>

      <div class="endpoint-body space-y-3.5">
        <div class="quick-grid">
          <UFormField
            :label="t('settings.models.library.fieldBaseUrl')"
            :error="visibleErrors.baseUrl"
          >
            <UInput
              v-model="draft.baseUrl"
              :placeholder="BASE_URL_PLACEHOLDER"
              class="w-full font-mono"
              autocomplete="off"
              spellcheck="false"
            />
          </UFormField>

          <UFormField :label="UPSTREAM_API_KEY_LABEL" :error="visibleErrors.apiKey">
            <template #hint>
              <span class="text-xs" :class="hasMasterKey ? 'text-muted' : 'text-warning'">
                {{ primaryKeyHint }}
              </span>
            </template>
            <PasswordInput
              v-model="draft.apiKey"
              v-model:visible="showPrimaryKey"
              :disabled="!hasMasterKey"
              :toggle-disabled="!hasMasterKey || !draft.apiKey"
              :placeholder="primaryKeyPlaceholder"
              :show-label="t('settings.models.library.showApiKeyAria', API_KEY_PARAM)"
              :hide-label="t('settings.models.library.hideApiKeyAria', API_KEY_PARAM)"
              autocomplete="off"
              mono
            />
          </UFormField>
        </div>

        <UFormField
          :label="t('settings.models.quick.chatModelLabel')"
          :help="t('settings.models.quick.chatModelHelp')"
          :error="visibleErrors.chatModel"
        >
          <div class="k-input-row">
            <UInput
              v-model="draft.chatModel"
              :placeholder="t('settings.models.library.chatModelIdPlaceholder')"
              class="min-w-0 flex-1 font-mono"
              autocomplete="off"
              spellcheck="false"
            />
            <UButton
              type="button"
              size="sm"
              color="neutral"
              variant="outline"
              :icon="icons.activity"
              :loading="probe.testingKey.value === 'chat'"
              :disabled="!canTestChat"
              :label="t('settings.models.library.testConnection')"
              class="shrink-0 whitespace-nowrap"
              @click="runTest('chat')"
            />
          </div>
          <p
            v-if="chatProbe"
            class="probe-line"
            :class="chatProbe.ok ? 'text-success' : 'text-error'"
            role="status"
          >
            <UIcon
              :name="chatProbe.ok ? icons.checkCircle : icons.error"
              class="k-icon-14 mt-0.5"
              aria-hidden="true"
            />
            <span class="tabular-nums">{{ formatProbeMessage(chatProbe) }}</span>
          </p>
        </UFormField>

        <div class="border-t border-default pt-3">
          <UCheckbox
            v-model="draft.separateEmbedding"
            :label="t('settings.models.quick.separateEmbedding')"
          />
        </div>

        <div v-if="draft.separateEmbedding" class="separate-box space-y-3">
          <div class="endpoint-subhead">
            <UIcon :name="icons.database" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span>{{ t('settings.models.quick.embeddingEndpointHeading') }}</span>
          </div>
          <div class="quick-grid">
            <UFormField
              :label="t('settings.models.library.fieldBaseUrl')"
              :error="visibleErrors.embeddingBaseUrl"
            >
              <UInput
                v-model="draft.embeddingBaseUrl"
                :placeholder="BASE_URL_PLACEHOLDER"
                class="w-full font-mono"
                autocomplete="off"
                spellcheck="false"
              />
            </UFormField>

            <UFormField :label="UPSTREAM_API_KEY_LABEL" :error="visibleErrors.embeddingApiKey">
              <template #hint>
                <span class="text-xs" :class="hasMasterKey ? 'text-muted' : 'text-warning'">
                  {{ primaryKeyHint }}
                </span>
              </template>
              <PasswordInput
                v-model="draft.embeddingApiKey"
                v-model:visible="showEmbeddingKey"
                :disabled="!hasMasterKey"
                :toggle-disabled="!hasMasterKey || !draft.embeddingApiKey"
                :placeholder="primaryKeyPlaceholder"
                :show-label="t('settings.models.library.showApiKeyAria', API_KEY_PARAM)"
                :hide-label="t('settings.models.library.hideApiKeyAria', API_KEY_PARAM)"
                autocomplete="off"
                mono
              />
            </UFormField>
          </div>
        </div>

        <UFormField
          :label="t('settings.models.quick.embeddingModelLabel')"
          :help="t('settings.models.quick.embeddingModelHelp')"
          :error="visibleErrors.embeddingModel"
        >
          <div class="k-input-row">
            <UInput
              v-model="draft.embeddingModel"
              :placeholder="t('settings.models.library.embeddingModelIdPlaceholder')"
              class="min-w-0 flex-1 font-mono"
              autocomplete="off"
              spellcheck="false"
            />
            <UButton
              type="button"
              size="sm"
              color="neutral"
              variant="outline"
              :icon="icons.activity"
              :loading="probe.testingKey.value === 'embedding'"
              :disabled="!canTestEmbedding"
              :label="t('settings.models.library.testConnection')"
              class="shrink-0 whitespace-nowrap"
              @click="runTest('embedding')"
            />
          </div>
          <p
            v-if="embeddingProbe"
            class="probe-line"
            :class="embeddingProbe.ok ? 'text-success' : 'text-error'"
            role="status"
          >
            <UIcon
              :name="embeddingProbe.ok ? icons.checkCircle : icons.error"
              class="k-icon-14 mt-0.5"
              aria-hidden="true"
            />
            <span class="tabular-nums">{{ formatProbeMessage(embeddingProbe) }}</span>
          </p>
        </UFormField>
      </div>
    </div>

    <NoteLine v-if="validation.hasChat && !validation.hasEmbedding" tone="neutral" flush>
      {{ t('settings.models.quick.onlyChatNotice') }}
    </NoteLine>
    <NoteLine v-else-if="!validation.hasChat && validation.hasEmbedding" tone="neutral" flush>
      {{ t('settings.models.quick.onlyEmbeddingNotice') }}
    </NoteLine>

    <p v-if="submitError" class="flex items-start gap-1.5 text-sm text-error" role="alert">
      <UIcon :name="icons.error" class="mt-[3px] inline-block size-4 shrink-0" aria-hidden="true" />
      <span>{{ submitError }}</span>
    </p>

    <div class="quick-actions">
      <UButton
        type="submit"
        size="md"
        color="primary"
        :icon="submitIcon"
        :loading="saving"
        :disabled="saving || disabled || !hasAnyModel"
        :label="submitLabel"
      />
      <slot name="secondary-actions" :saving="saving" />
    </div>
  </form>
</template>

<style scoped>
.endpoint-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
  font-size: 13px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.endpoint-body {
  padding: 14px;
}
.quick-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 14px;
}
.separate-box {
  padding: 12px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
}
.endpoint-subhead {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.probe-line {
  display: flex;
  min-width: 0;
  align-items: flex-start;
  gap: 5px;
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.quick-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
@media (max-width: 639.98px) {
  .quick-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
