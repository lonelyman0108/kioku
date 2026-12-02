<script setup lang="ts">
import {
  localizeContractMessage,
  normalizeSlugList,
  SceneSlug,
  type ApiKeyView,
  type CredentialMeta,
} from '@kioku/contracts'
import { useToast } from '@nuxt/ui/composables'
import { computed, reactive, ref, watch } from 'vue'

import { ApiError } from '../api/client'
import { api } from '../api/endpoints'
import { canKeyAccessCredential, sameCredentialRealms } from '../credentials'
import { activeLocale, t, type WebMessageKey } from '../i18n'
import { icons } from '../icons'
import { isImeComposing } from '../keyboard'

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
const slugBtnUi = { label: 'truncate' }
const open = ref(false)
const saving = ref(false)
const draft = reactive({ scoped: false, allowedRealms: [] as string[] })
const customRealm = ref('')
const customRealmError = ref<string | null>(null)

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
  customRealm.value = ''
  customRealmError.value = null
})
watch(customRealm, () => {
  customRealmError.value = null
})
watch(
  () => draft.scoped,
  (scoped) => {
    if (!scoped) customRealmError.value = null
  },
)

const inlineScopeLabel = computed(() => {
  const realms = props.credential.allowedRealms
  if (realms === null) return ct('realm.unscoped')
  if (!realms.length) return ct('realm.empty')
  return ct('scope.inlineScoped', { realms: realms.join(ct('listSep')) })
})
const realmChoices = computed(() =>
  normalizeSlugList([...props.knownRealms, ...draft.allowedRealms]),
)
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

function toggleRealm(realm: string) {
  draft.allowedRealms = draft.allowedRealms.includes(realm)
    ? draft.allowedRealms.filter((r) => r !== realm)
    : normalizeSlugList([...draft.allowedRealms, realm])
}

function addCustomRealm(): boolean {
  const raw = customRealm.value.trim()
  if (!raw) {
    customRealmError.value = null
    return true
  }
  const parsed = SceneSlug.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]?.message
    customRealmError.value = issue
      ? localizeContractMessage(issue, activeLocale.value)
      : ct('validation.realmInvalid')
    return false
  }
  if (!draft.allowedRealms.includes(parsed.data)) {
    draft.allowedRealms = normalizeSlugList([...draft.allowedRealms, parsed.data])
  }
  customRealm.value = ''
  customRealmError.value = null
  return true
}

function onCustomEnter(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  event.preventDefault()
  addCustomRealm()
}

async function apply() {
  if (saving.value) return
  if (draft.scoped && customRealm.value.trim() && !addCustomRealm()) return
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
      class="inline-chip"
      :class="{ 'is-scoped': credential.allowedRealms !== null }"
      :disabled="saving"
      :aria-expanded="open"
      :title="ct('scope.adjustTitle')"
    >
      <UIcon
        :name="credential.allowedRealms !== null ? icons.sliders : icons.globe"
        class="k-icon-12 k-icon-muted"
        aria-hidden="true"
      />
      <span class="k-truncate">{{ inlineScopeLabel }}</span>
      <UIcon :name="icons.chevronDown" class="k-icon-12 inline-chip-caret" aria-hidden="true" />
    </button>
    <template #content>
      <div class="k-popover">
        <div class="k-popover-head">
          <span class="pin-popover-title">
            <UIcon :name="icons.sliders" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span>{{ ct('scope.heading') }}</span>
          </span>
          <span class="text-xs text-muted">
            {{ draft.scoped ? ct('scope.statusScoped') : ct('realm.unscoped') }}
          </span>
        </div>

        <div class="k-popover-body">
          <div class="pin-mode-list" role="radiogroup" :aria-label="ct('scope.policyLabel')">
            <button
              type="button"
              role="radio"
              class="k-mode-card"
              :class="{ 'is-active': draft.scoped }"
              :aria-checked="draft.scoped"
              :disabled="saving"
              @click="draft.scoped = true"
            >
              <span class="pin-mode-head">
                <span class="pin-mode-name">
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
              <span class="pin-mode-desc">{{ ct('scope.scopedDesc') }}</span>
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
              <span class="pin-mode-head">
                <span class="pin-mode-name">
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
              <span class="pin-mode-desc">{{ ct('scope.unscopedDesc') }}</span>
            </button>
          </div>

          <div v-if="draft.scoped" class="pin-scope-box">
            <span class="pin-scope-label">{{ ct('scope.selectRealmsLabel') }}</span>
            <div class="realm-chip-row">
              <UButton
                v-for="r in realmChoices"
                :key="r"
                type="button"
                size="xs"
                :color="draft.allowedRealms.includes(r) ? 'primary' : 'neutral'"
                :variant="draft.allowedRealms.includes(r) ? 'solid' : 'outline'"
                :icon="draft.allowedRealms.includes(r) ? icons.check : icons.realm"
                :aria-pressed="draft.allowedRealms.includes(r)"
                :disabled="saving"
                :label="r"
                :title="r"
                :ui="slugBtnUi"
                class="max-w-full font-mono"
                @click="toggleRealm(r)"
              />
              <div class="k-slug-add">
                <UInput
                  v-model="customRealm"
                  size="xs"
                  :placeholder="ct('scope.addRealmPlaceholder')"
                  :aria-label="ct('scope.customRealmAria')"
                  :color="customRealmError ? 'error' : undefined"
                  class="custom-realm-input"
                  :disabled="saving"
                  @keydown.enter="onCustomEnter"
                  @blur="customRealm.trim() && addCustomRealm()"
                />
                <UButton
                  type="button"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :icon="icons.add"
                  :disabled="saving || !customRealm.trim()"
                  class="shrink-0 whitespace-nowrap"
                  @click="addCustomRealm"
                >
                  {{ ct('action.add') }}
                </UButton>
              </div>
            </div>
            <p v-if="customRealmError" class="text-xs text-error" role="alert">
              {{ customRealmError }}
            </p>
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
.inline-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  max-width: min(16rem, 100%);
  min-width: 0;
  padding: 0 7px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg-bright);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  color: var(--ui-text-toned);
  cursor: pointer;
}
.inline-chip:hover:not(:disabled) {
  border-color: var(--ui-rule);
  background: var(--ui-bg-muted);
  color: var(--ui-text-highlighted);
}
.inline-chip.is-scoped {
  border-color: var(--ui-rule);
  color: var(--ui-text-highlighted);
}
.inline-chip-caret {
  color: var(--ui-text-dimmed);
}
.pin-popover-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.pin-mode-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.pin-mode-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.pin-mode-name {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
}
.pin-mode-desc {
  font-size: 12px;
  color: var(--ui-text-muted);
}
.k-mode-card.is-active .pin-mode-desc {
  color: var(--ui-on-selected-muted);
}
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
.realm-chip-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.custom-realm-input {
  width: 9rem;
  max-width: 100%;
}
@media (pointer: coarse) {
  .inline-chip {
    height: auto;
    min-height: 36px;
    padding: 4px 9px;
  }
}
</style>
