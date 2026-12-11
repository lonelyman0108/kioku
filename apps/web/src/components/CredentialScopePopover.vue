<script setup lang="ts">
import {
  ALLOWED_REALMS_MAX,
  normalizeSlugList,
  type ApiKeyView,
  type CredentialMeta,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { computed, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { canKeyAccessCredential, sameCredentialRealms } from '../credentials'
import { t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import CredentialSlugChips from './CredentialSlugChips.vue'

const props = defineProps<{
  credential: CredentialMeta
  knownRealms: readonly string[]
  apiKeys: readonly ApiKeyView[]
}>()

const emit = defineEmits<{ updated: [credential: CredentialMeta] }>()

type CredSubKey = {
  [K in WebMessageKey]: K extends `credentials.${infer R}` ? R : never
}[WebMessageKey]
const ct = (k: CredSubKey, p?: Record<string, string | number>) => t(`credentials.${k}`, p)

const toast = useToast()
const open = ref(false)
const saving = ref(false)
const draft = reactive({ scoped: false, allowedRealms: [] as string[] })
const realmChipsRef = ref<InstanceType<typeof CredentialSlugChips> | null>(null)

watch(
  () => props.credential.id,
  () => {
    open.value = false
  },
)
watch(open, (visible) => {
  if (!visible) return
  draft.scoped = props.credential.allowedRealms !== null
  draft.allowedRealms = [...(props.credential.allowedRealms ?? [])]
  realmChipsRef.value?.reset()
})
watch(
  () => draft.scoped,
  (scoped) => {
    if (!scoped) realmChipsRef.value?.reset()
  },
)

const inlineScope = computed(() => {
  const realms = props.credential.allowedRealms
  if (realms === null)
    return { label: ct('realm.unscoped'), extraCount: 0, title: ct('scope.adjustTitle') }
  if (!realms.length)
    return { label: ct('realm.empty'), extraCount: 0, title: ct('scope.adjustTitle') }
  const sep = ct('listSep')
  const full = ct('scope.inlineScoped', { realms: realms.join(sep) })
  if (realms.length <= 2) return { label: full, extraCount: 0, title: ct('scope.adjustTitle') }
  return {
    label: ct('scope.inlineScoped', { realms: realms.slice(0, 2).join(sep) }),
    extraCount: realms.length - 2,
    title: full,
  }
})
const previewRealms = computed(() => (draft.scoped ? normalizeSlugList(draft.allowedRealms) : null))
const dirty = computed(
  () => !sameCredentialRealms(previewRealms.value, props.credential.allowedRealms),
)
const invalid = computed(() => draft.scoped && draft.allowedRealms.length === 0)
const matchedKeyCount = computed(
  () =>
    props.apiKeys.filter((k) => canKeyAccessCredential(k, { allowedRealms: previewRealms.value }))
      .length,
)
const hint = computed(() => {
  if (invalid.value) return ct('scope.selectAtLeastOne')
  const count = matchedKeyCount.value
  return count === 1 ? ct('scope.matchedKeysOne') : ct('scope.matchedKeysMany', { count })
})

async function apply() {
  if (saving.value) return
  if (draft.scoped && realmChipsRef.value && !realmChipsRef.value.commitPending()) return
  if (!dirty.value || invalid.value) return
  saving.value = true
  try {
    const updated = await api.updateCredential(props.credential.id, {
      allowedRealms: previewRealms.value,
    })
    open.value = false
    toast.add({ title: ct('toast.realmsUpdated'), color: 'success' })
    emit('updated', updated)
  } catch (err) {
    toast.add({
      title: err instanceof ApiError ? err.message : ct('error.updateRealmsFailed'),
      color: 'error',
    })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UPopover v-model:open="open" :dismissible="!saving" :content="{ align: 'start', sideOffset: 6 }">
    <button
      type="button"
      class="k-inline-chip"
      :class="{ 'is-strong': credential.allowedRealms !== null }"
      :disabled="saving"
      :aria-expanded="open"
      :title="inlineScope.title"
    >
      <UIcon
        :name="credential.allowedRealms !== null ? icons.sliders : icons.globe"
        class="k-icon-12 k-icon-muted"
        aria-hidden="true"
      />
      <span class="k-truncate">{{ inlineScope.label }}</span>
      <span v-if="inlineScope.extraCount > 0" class="k-count">+{{ inlineScope.extraCount }}</span>
      <UIcon :name="icons.chevronDown" class="k-icon-12 k-inline-chip-caret" aria-hidden="true" />
    </button>
    <template #content>
      <div class="k-popover">
        <div class="k-popover-head">
          <span class="k-popover-title">
            <UIcon :name="icons.sliders" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span>{{ ct('scope.heading') }}</span>
          </span>
          <span class="text-xs text-muted">
            {{ draft.scoped ? ct('scope.statusScoped') : ct('realm.unscoped') }}
          </span>
        </div>

        <div class="k-popover-body">
          <div class="k-mode-list" role="radiogroup" :aria-label="ct('scope.policyLabel')">
            <button
              type="button"
              role="radio"
              class="k-mode-card"
              :class="{ 'is-active': draft.scoped }"
              :aria-checked="draft.scoped"
              :disabled="saving"
              @click="draft.scoped = true"
            >
              <span class="k-mode-card-head">
                <span class="k-mode-card-name">
                  <UIcon :name="icons.sliders" class="k-icon-14" aria-hidden="true" />
                  <span>{{ ct('scope.scoped') }}</span>
                </span>
                <UIcon
                  v-if="draft.scoped"
                  :name="icons.check"
                  class="k-icon-14"
                  aria-hidden="true"
                />
              </span>
              <span class="k-mode-card-desc">{{ ct('scope.scopedDesc') }}</span>
            </button>

            <button
              type="button"
              role="radio"
              class="k-mode-card"
              :class="{ 'is-active': !draft.scoped }"
              :aria-checked="!draft.scoped"
              :disabled="saving"
              @click="draft.scoped = false"
            >
              <span class="k-mode-card-head">
                <span class="k-mode-card-name">
                  <UIcon :name="icons.globe" class="k-icon-14" aria-hidden="true" />
                  <span>{{ ct('realm.unscoped') }}</span>
                </span>
                <UIcon
                  v-if="!draft.scoped"
                  :name="icons.check"
                  class="k-icon-14"
                  aria-hidden="true"
                />
              </span>
              <span class="k-mode-card-desc">{{ ct('scope.unscopedDesc') }}</span>
            </button>
          </div>

          <div v-if="draft.scoped" class="pin-scope-box">
            <span class="pin-scope-label">{{ ct('scope.selectRealmsLabel') }}</span>
            <CredentialSlugChips
              ref="realmChipsRef"
              v-model="draft.allowedRealms"
              :known-choices="knownRealms"
              :icon="icons.realm"
              :max="ALLOWED_REALMS_MAX"
              :disabled="saving"
              :placeholder="ct('scope.addRealmPlaceholder')"
              :input-aria-label="ct('scope.customRealmAria')"
              :add-label="ct('action.add')"
              :invalid-fallback="ct('validation.realmInvalid')"
              :max-error-message="ct('validation.realmsMax', { max: ALLOWED_REALMS_MAX })"
            />
          </div>

          <p class="text-xs tabular-nums" :class="invalid ? 'text-error' : 'text-muted'">
            {{ hint }}
          </p>
        </div>

        <div class="k-popover-foot">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            :disabled="saving"
            @click="open = false"
          >
            {{ t('common.cancel') }}
          </UButton>
          <UButton
            size="xs"
            :icon="icons.check"
            :loading="saving"
            :disabled="!dirty || invalid"
            @click="apply"
          >
            {{ ct('scope.saveRealms') }}
          </UButton>
        </div>
      </div>
    </template>
  </UPopover>
</template>

<style scoped>
.pin-scope-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
}
.pin-scope-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-muted);
}
</style>
