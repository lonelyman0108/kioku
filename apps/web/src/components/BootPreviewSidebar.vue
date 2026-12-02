<script setup lang="ts">
import type { ApiKeyView, BootPreviewResponse } from '@kioku/contracts'
import { computed, ref, watch } from 'vue'

import { t } from '../i18n'
import { icons } from '../icons'
import { envDisplayName } from '../labels'
import { runtimeName } from '../runtimes'
import BootPreviewBudgetPanel from './BootPreviewBudgetPanel.vue'
import BootProjectCombobox from './BootProjectCombobox.vue'
import {
  buildKeyOptionDescription,
  buildKeyTraitItems,
  countActiveOverrides,
  CUSTOM_OVERRIDE,
  DEFAULT_OVERRIDE,
  isRealmBlockedByKey,
  NONE_KEY,
  sceneSlugError,
} from './bootPreviewModel'
import RuntimeIcon from './RuntimeIcon.vue'

interface KeySelectItem {
  value: string
  label: string
  description: string
  runtimeFamily: string | null
}

interface RuntimeSelectItem {
  value: string
  label: string
  runtimeFamily: string | null
}

const props = defineProps<{
  keys: readonly ApiKeyView[]
  selectedKey: ApiKeyView | null
  projectSuggestions: readonly string[]
  envSuggestions: readonly string[]
  realmSuggestions: readonly string[]
  runtimeSuggestions: readonly string[]
  preview: BootPreviewResponse | null
  loading: boolean
  resetSeq?: number
}>()

const emit = defineEmits<{ clearOverrides: [] }>()

const keyId = defineModel<string>('keyId', { required: true })
const project = defineModel<string>('project', { required: true })
const env = defineModel<string>('env', { required: true })
const realm = defineModel<string>('realm', { required: true })
const runtime = defineModel<string>('runtime', { required: true })
const advancedOpen = defineModel<boolean>('advancedOpen', { required: true })

const customEnvMode = ref(false)
const customRealmMode = ref(false)
const customRuntimeMode = ref(false)

watch(
  () => props.resetSeq,
  () => {
    customEnvMode.value = false
    customRealmMode.value = false
    customRuntimeMode.value = false
  },
)

watch(env, (val) => {
  if (val && !props.envSuggestions.includes(val)) customEnvMode.value = true
})
watch(realm, (val) => {
  if (val && !props.realmSuggestions.includes(val)) customRealmMode.value = true
})
watch(runtime, (val) => {
  if (val && !props.runtimeSuggestions.includes(val)) customRuntimeMode.value = true
})

const keyOptions = computed<KeySelectItem[]>(() => [
  {
    value: NONE_KEY,
    label: t('memories.boot.unlimitedKey'),
    description: t('memories.boot.unlimitedKeyDesc'),
    runtimeFamily: null,
  },
  ...props.keys.map((k) => ({
    value: k.id,
    label: k.name,
    description: buildKeyOptionDescription(k),
    runtimeFamily: k.runtimeFamily,
  })),
])

const keyTraits = computed(() => buildKeyTraitItems(props.selectedKey))

const envOptions = computed(() => [
  { value: DEFAULT_OVERRIDE, label: t('memories.boot.followDefault') },
  ...props.envSuggestions.map((slug) => ({
    value: slug,
    label: envDisplayName(slug) === slug ? slug : `${envDisplayName(slug)} · ${slug}`,
  })),
  { value: CUSTOM_OVERRIDE, label: t('memories.boot.customEnv') },
])

const realmOptions = computed(() => [
  { value: DEFAULT_OVERRIDE, label: t('memories.boot.followDefault') },
  ...props.realmSuggestions.map((slug) => ({ value: slug, label: slug })),
  { value: CUSTOM_OVERRIDE, label: t('memories.boot.customRealm') },
])

const runtimeOptions = computed<RuntimeSelectItem[]>(() => [
  { value: DEFAULT_OVERRIDE, label: t('memories.boot.followDefault'), runtimeFamily: null },
  ...props.runtimeSuggestions.map((slug) => ({
    value: slug,
    label: runtimeName(slug),
    runtimeFamily: slug,
  })),
  { value: CUSTOM_OVERRIDE, label: t('memories.boot.customRuntime'), runtimeFamily: null },
])

const envSelectValue = computed({
  get: () => (customEnvMode.value ? CUSTOM_OVERRIDE : env.value || DEFAULT_OVERRIDE),
  set: (val: string) => {
    if (val === DEFAULT_OVERRIDE) {
      customEnvMode.value = false
      env.value = ''
    } else if (val === CUSTOM_OVERRIDE) {
      customEnvMode.value = true
      if (props.envSuggestions.includes(env.value)) env.value = ''
    } else {
      customEnvMode.value = false
      env.value = val
    }
  },
})

const realmSelectValue = computed({
  get: () => (customRealmMode.value ? CUSTOM_OVERRIDE : realm.value || DEFAULT_OVERRIDE),
  set: (val: string) => {
    if (val === DEFAULT_OVERRIDE) {
      customRealmMode.value = false
      realm.value = ''
    } else if (val === CUSTOM_OVERRIDE) {
      customRealmMode.value = true
      if (props.realmSuggestions.includes(realm.value)) realm.value = ''
    } else {
      customRealmMode.value = false
      realm.value = val
    }
  },
})

const runtimeSelectValue = computed({
  get: () => (customRuntimeMode.value ? CUSTOM_OVERRIDE : runtime.value || DEFAULT_OVERRIDE),
  set: (val: string) => {
    if (val === DEFAULT_OVERRIDE) {
      customRuntimeMode.value = false
      runtime.value = ''
    } else if (val === CUSTOM_OVERRIDE) {
      customRuntimeMode.value = true
      if (props.runtimeSuggestions.includes(runtime.value)) runtime.value = ''
    } else {
      customRuntimeMode.value = false
      runtime.value = val
    }
  },
})

const selectedRuntimeFamily = computed(() => {
  if (runtimeSelectValue.value === DEFAULT_OVERRIDE) return null
  if (runtimeSelectValue.value === CUSTOM_OVERRIDE) return runtime.value.trim() || null
  return runtimeSelectValue.value
})

const envError = computed(() => sceneSlugError(env.value))
const realmError = computed(() => sceneSlugError(realm.value))
const runtimeError = computed(() => sceneSlugError(runtime.value))
const overrideCount = computed(() =>
  countActiveOverrides({ env: env.value, realm: realm.value, runtime: runtime.value }),
)
const realmBlocked = computed(() => isRealmBlockedByKey(props.selectedKey, realm.value))

function onClearOverrides() {
  customEnvMode.value = false
  customRealmMode.value = false
  customRuntimeMode.value = false
  emit('clearOverrides')
}
</script>

<template>
  <aside class="sidebar-stack" :aria-label="t('memories.boot.sidebarAria')">
    <div class="controls-block">
      <UFormField :label="t('memories.boot.fieldKey')">
        <USelect v-model="keyId" :items="keyOptions" value-key="value" size="sm" class="w-full">
          <template #leading>
            <RuntimeIcon
              v-if="selectedKey?.runtimeFamily"
              :family="selectedKey.runtimeFamily"
              :size="15"
            />
            <UIcon v-else :name="icons.globe" class="k-icon-15 k-icon-muted" aria-hidden="true" />
          </template>
          <template #item-leading="{ item }">
            <RuntimeIcon v-if="item.runtimeFamily" :family="item.runtimeFamily" :size="15" />
            <UIcon v-else :name="icons.globe" class="k-icon-15 k-icon-muted" aria-hidden="true" />
          </template>
        </USelect>
        <div class="key-traits">
          <template v-for="trait in keyTraits" :key="trait.key">
            <span v-if="trait.kind === 'meta'" class="k-meta-kv text-muted" :title="trait.text">
              {{ trait.text }}
            </span>
            <span
              v-else
              class="trait-pill"
              :class="{ 'is-warn': trait.kind === 'warn', 'is-focus': trait.kind === 'focus' }"
              :title="trait.text"
            >
              {{ trait.text }}
            </span>
          </template>
        </div>
      </UFormField>

      <UFormField :label="t('memories.boot.fieldProject')">
        <BootProjectCombobox v-model="project" :projects="projectSuggestions" />
      </UFormField>

      <div>
        <button
          type="button"
          class="override-toggle"
          :aria-expanded="advancedOpen"
          @click="advancedOpen = !advancedOpen"
        >
          <span class="override-toggle-main">
            <UIcon :name="icons.sliders" class="k-icon-14 k-icon-muted" aria-hidden="true" />
            <span>{{ t('memories.boot.overridesToggle') }}</span>
            <span v-if="overrideCount > 0" class="override-count tabular-nums">
              {{ overrideCount }}
            </span>
          </span>
          <UIcon
            :name="advancedOpen ? icons.chevronDown : icons.chevronRight"
            class="k-icon-13 k-icon-muted"
            aria-hidden="true"
          />
        </button>

        <div v-if="advancedOpen" class="override-body">
          <UFormField :label="t('memories.boot.fieldEnv')" :error="envError">
            <USelect
              v-model="envSelectValue"
              :items="envOptions"
              value-key="value"
              :icon="icons.env"
              size="xs"
              class="w-full"
            />
            <UInput
              v-if="customEnvMode"
              v-model="env"
              size="xs"
              :placeholder="t('memories.boot.customEnvPlaceholder')"
              :aria-label="t('memories.boot.customEnvAria')"
              class="mt-1.5 w-full"
            />
          </UFormField>

          <UFormField :label="t('memories.boot.fieldRealmFocus')" :error="realmError">
            <USelect
              v-model="realmSelectValue"
              :items="realmOptions"
              value-key="value"
              :icon="icons.realm"
              size="xs"
              class="w-full"
            />
            <UInput
              v-if="customRealmMode"
              v-model="realm"
              size="xs"
              :placeholder="t('memories.boot.customRealmPlaceholder')"
              :aria-label="t('memories.boot.customRealmAria')"
              class="mt-1.5 w-full"
            />
          </UFormField>

          <UFormField :label="t('memories.boot.fieldRuntime')" :error="runtimeError">
            <USelect
              v-model="runtimeSelectValue"
              :items="runtimeOptions"
              value-key="value"
              size="xs"
              class="w-full"
            >
              <template #leading>
                <RuntimeIcon
                  v-if="selectedRuntimeFamily"
                  :family="selectedRuntimeFamily"
                  :size="14"
                />
                <UIcon
                  v-else
                  :name="icons.terminal"
                  class="k-icon-14 k-icon-muted"
                  aria-hidden="true"
                />
              </template>
              <template #item-leading="{ item }">
                <RuntimeIcon
                  v-if="item.runtimeFamily"
                  :family="item.runtimeFamily"
                  :size="14"
                  class="self-center"
                />
                <UIcon
                  v-else
                  :name="icons.terminal"
                  class="k-icon-14 k-icon-muted self-center"
                  aria-hidden="true"
                />
              </template>
            </USelect>
            <UInput
              v-if="customRuntimeMode"
              v-model="runtime"
              size="xs"
              :placeholder="t('memories.boot.customRuntimePlaceholder')"
              :aria-label="t('memories.boot.customRuntimeAria')"
              class="mt-1.5 w-full"
            />
          </UFormField>

          <span
            v-if="realmBlocked"
            class="k-tag is-err realm-warn"
            :title="t('memories.boot.realmBlockedWarn')"
          >
            <UIcon :name="icons.warning" class="k-icon-12" aria-hidden="true" />
            <span>{{ t('memories.boot.realmBlockedWarn') }}</span>
          </span>

          <div class="override-foot">
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              :icon="icons.restore"
              :disabled="
                overrideCount === 0 && !customEnvMode && !customRealmMode && !customRuntimeMode
              "
              @click="onClearOverrides"
            >
              {{ t('memories.boot.clearOverrides') }}
            </UButton>
          </div>
        </div>
      </div>
    </div>

    <BootPreviewBudgetPanel :preview="preview" :loading="loading" />
  </aside>
</template>

<style scoped>
.sidebar-stack {
  display: flex;
  flex-direction: column;
}
.controls-block {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding: 14px;
  border-bottom: 1px solid var(--ui-border-accented);
}
.key-traits {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  min-width: 0;
  margin-top: 6px;
}
.trait-pill {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  min-width: 0;
  padding: 1px 6px;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg);
  font-size: 12px;
  line-height: 1.45;
  color: var(--ui-text-toned);
  white-space: normal;
  overflow-wrap: anywhere;
}
.trait-pill.is-warn {
  border-color: color-mix(in srgb, var(--ui-warning) 45%, var(--ui-border));
  background: color-mix(in srgb, var(--ui-warning) 8%, var(--ui-bg));
  color: var(--ui-warning);
}
.trait-pill.is-focus {
  border-style: dashed;
  border-color: var(--ui-border);
  background: transparent;
  color: var(--ui-text-muted);
}
.override-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 7px 9px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-text-toned);
  cursor: pointer;
}
.override-toggle:hover {
  border-color: var(--ui-rule);
}
.override-toggle-main {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.override-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  background: var(--ui-error);
  color: var(--ui-bg-bright);
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
}
.override-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px;
  border: 1px solid var(--ui-border);
  border-top: 0;
  background: var(--ui-bg);
}
.realm-warn {
  white-space: normal;
  overflow-wrap: anywhere;
  padding-block: 3px;
}
.override-foot {
  display: flex;
  justify-content: flex-end;
}
@media (pointer: coarse) {
  .override-toggle {
    min-height: 36px;
  }
}
</style>
