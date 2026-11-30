<script setup lang="ts">
import type { ApiKeyView, BootPreviewResponse } from '@kioku/contracts'
import { computed, ref, watch } from 'vue'

import { icons } from '../icons'
import { envDisplayName } from '../labels'
import { runtimeName } from '../runtimes'
import BootPreviewBudgetPanel from './BootPreviewBudgetPanel.vue'
import BootProjectCombobox from './BootProjectCombobox.vue'
import {
  buildKeyOptionDescription,
  buildKeyTraits,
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

const selectUi = {
  content: 'w-auto min-w-(--reka-select-trigger-width) max-w-[min(24rem,calc(100vw-1rem))]',
}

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
  if (!val) customEnvMode.value = false
  else if (!props.envSuggestions.includes(val)) customEnvMode.value = true
})
watch(realm, (val) => {
  if (!val) customRealmMode.value = false
  else if (!props.realmSuggestions.includes(val)) customRealmMode.value = true
})
watch(runtime, (val) => {
  if (!val) customRuntimeMode.value = false
  else if (!props.runtimeSuggestions.includes(val)) customRuntimeMode.value = true
})

const keyOptions = computed<KeySelectItem[]>(() => [
  {
    value: NONE_KEY,
    label: '不限访问密钥',
    description: '无场域与客户端上限限制',
    runtimeFamily: null,
  },
  ...props.keys.map((k) => ({
    value: k.id,
    label: k.name,
    description: buildKeyOptionDescription(k),
    runtimeFamily: k.runtimeFamily,
  })),
])

const keyTraits = computed(() => buildKeyTraits(props.selectedKey))

const envOptions = computed(() => [
  { value: DEFAULT_OVERRIDE, label: '沿用默认' },
  ...props.envSuggestions.map((slug) => ({
    value: slug,
    label: envDisplayName(slug) === slug ? slug : `${envDisplayName(slug)} · ${slug}`,
  })),
  { value: CUSTOM_OVERRIDE, label: '自定义环境' },
])

const realmOptions = computed(() => [
  { value: DEFAULT_OVERRIDE, label: '沿用默认' },
  ...props.realmSuggestions.map((slug) => ({ value: slug, label: slug })),
  { value: CUSTOM_OVERRIDE, label: '自定义场域' },
])

const runtimeOptions = computed<RuntimeSelectItem[]>(() => [
  { value: DEFAULT_OVERRIDE, label: '沿用默认', runtimeFamily: null },
  ...props.runtimeSuggestions.map((slug) => ({
    value: slug,
    label: runtimeName(slug),
    runtimeFamily: slug,
  })),
  { value: CUSTOM_OVERRIDE, label: '自定义客户端', runtimeFamily: null },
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
  <aside class="sidebar-stack" aria-label="模拟条件与预算仪表盘">
    <div class="controls-block">
      <UFormField label="访问密钥">
        <USelect
          v-model="keyId"
          :items="keyOptions"
          value-key="value"
          size="sm"
          class="w-full"
          :ui="selectUi"
        >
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
          <span v-for="trait in keyTraits" :key="trait" class="trait-pill">{{ trait }}</span>
        </div>
      </UFormField>

      <UFormField label="当前项目">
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
            <span>场景覆盖</span>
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
          <UFormField label="环境" :error="envError">
            <USelect
              v-model="envSelectValue"
              :items="envOptions"
              value-key="value"
              :icon="icons.env"
              size="xs"
              class="w-full"
              :ui="selectUi"
            />
            <UInput
              v-if="customEnvMode"
              v-model="env"
              size="xs"
              placeholder="例如 home-24"
              aria-label="自定义环境标识"
              class="mt-1.5 w-full"
            />
          </UFormField>

          <UFormField label="场域焦点" :error="realmError">
            <USelect
              v-model="realmSelectValue"
              :items="realmOptions"
              value-key="value"
              :icon="icons.realm"
              size="xs"
              class="w-full"
              :ui="selectUi"
            />
            <UInput
              v-if="customRealmMode"
              v-model="realm"
              size="xs"
              placeholder="例如 work / ops"
              aria-label="自定义场域标识"
              class="mt-1.5 w-full"
            />
          </UFormField>

          <UFormField label="客户端" :error="runtimeError">
            <USelect
              v-model="runtimeSelectValue"
              :items="runtimeOptions"
              value-key="value"
              size="xs"
              class="w-full"
              :ui="selectUi"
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
                <RuntimeIcon v-if="item.runtimeFamily" :family="item.runtimeFamily" :size="14" />
                <UIcon
                  v-else
                  :name="icons.terminal"
                  class="k-icon-14 k-icon-muted"
                  aria-hidden="true"
                />
              </template>
            </USelect>
            <UInput
              v-if="customRuntimeMode"
              v-model="runtime"
              size="xs"
              placeholder="输入自定义客户端标识"
              aria-label="自定义客户端标识"
              class="mt-1.5 w-full"
            />
          </UFormField>

          <span v-if="realmBlocked" class="k-tag is-err realm-warn">
            <UIcon :name="icons.warning" class="k-icon-12" aria-hidden="true" />
            <span>所选场域不在该密钥允许范围内，已自动回退</span>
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
              清除覆盖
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
  padding: 14px;
  border-bottom: 1px solid var(--ui-border-accented);
}
.key-traits {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 6px;
}
.trait-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
  font-size: 12px;
  line-height: 1.4;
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
