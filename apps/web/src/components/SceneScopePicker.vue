<script setup lang="ts">
import {
  BUILTIN_ENVS,
  normalizeSlugList,
  RUNTIME_FAMILIES,
  SceneSlug,
  type EntryFacetsSummary,
} from '@kioku/contracts'
import { computed, reactive, ref, watch } from 'vue'

import { icons } from '../icons'
import { isImeComposing } from '../keyboard'
import { envDisplayName } from '../labels'
import { runtimeName } from '../runtimes'

export interface SceneScopeValue {
  envs: string[]
  realms: string[]
  projects: string[]
  runtimes: string[]
}

const props = withDefaults(
  defineProps<{
    modelValue: SceneScopeValue
    facets?: EntryFacetsSummary | null
    disabled?: boolean
  }>(),
  { facets: null, disabled: false },
)
const emit = defineEmits<{ 'update:modelValue': [value: SceneScopeValue] }>()

const hasAnyScope = computed(
  () =>
    props.modelValue.envs.length > 0 ||
    props.modelValue.realms.length > 0 ||
    props.modelValue.projects.length > 0 ||
    props.modelValue.runtimes.length > 0,
)
const expanded = ref(hasAnyScope.value)
watch(hasAnyScope, (any) => {
  if (any) expanded.value = true
})

const envChoices = computed(() =>
  normalizeSlugList([...BUILTIN_ENVS, ...(props.facets?.envs ?? []), ...props.modelValue.envs]),
)
const realmChoices = computed(() =>
  normalizeSlugList([
    'work',
    'personal',
    ...(props.facets?.realms ?? []),
    ...props.modelValue.realms,
  ]),
)
const projectChoices = computed(() =>
  normalizeSlugList([...(props.facets?.projects ?? []), ...props.modelValue.projects]),
)
const runtimeChoices = computed(() =>
  normalizeSlugList([
    ...RUNTIME_FAMILIES,
    ...(props.facets?.runtimes ?? []),
    ...props.modelValue.runtimes,
  ]),
)

const draft = reactive({ env: '', realm: '', project: '', runtime: '' })
const draftError = ref<string | null>(null)

watch(
  () => [draft.env, draft.realm, draft.project, draft.runtime],
  () => {
    draftError.value = null
  },
)

function patch(key: keyof SceneScopeValue, list: string[]) {
  emit('update:modelValue', {
    ...props.modelValue,
    [key]: normalizeSlugList(list),
  })
}

function toggle(key: keyof SceneScopeValue, slug: string) {
  if (props.disabled) return
  const current = props.modelValue[key]
  patch(key, current.includes(slug) ? current.filter((v) => v !== slug) : [...current, slug])
}

function addCustom(
  key: 'envs' | 'realms' | 'projects' | 'runtimes',
  inputKey: 'env' | 'realm' | 'project' | 'runtime',
) {
  if (props.disabled) return
  const raw = draft[inputKey].trim()
  if (!raw) return
  const parsed = SceneSlug.safeParse(raw)
  if (!parsed.success) {
    draftError.value = parsed.error.issues[0]?.message ?? '标签格式有误'
    return
  }
  draftError.value = null
  if (!props.modelValue[key].includes(parsed.data)) {
    patch(key, [...props.modelValue[key], parsed.data])
  }
  draft[inputKey] = ''
}

function onCustomEnter(
  event: KeyboardEvent,
  key: 'envs' | 'realms' | 'projects' | 'runtimes',
  inputKey: 'env' | 'realm' | 'project' | 'runtime',
) {
  if (isImeComposing(event)) return
  event.preventDefault()
  addCustom(key, inputKey)
}

function setUniversal() {
  if (props.disabled) return
  expanded.value = false
  draftError.value = null
  emit('update:modelValue', { envs: [], realms: [], projects: [], runtimes: [] })
}
</script>

<template>
  <div class="scope-picker">
    <div class="scope-head">
      <div class="scope-mode">
        <UButton
          type="button"
          size="xs"
          :color="!expanded ? 'primary' : 'neutral'"
          :variant="!expanded ? 'solid' : 'outline'"
          :icon="icons.globe"
          :disabled="disabled"
          @click="setUniversal"
        >
          全局通用
        </UButton>
        <UButton
          type="button"
          size="xs"
          :color="expanded ? 'primary' : 'neutral'"
          :variant="expanded ? 'solid' : 'outline'"
          :icon="icons.sliders"
          :disabled="disabled"
          @click="expanded = true"
        >
          限定场景
        </UButton>
      </div>
      <span v-if="!expanded" class="text-xs text-muted">不限场景</span>
    </div>

    <div v-if="expanded" class="scope-grid">
      <div class="scope-row">
        <span class="scope-label">
          <UIcon :name="icons.env" class="scope-label-icon" aria-hidden="true" />
          <span>环境</span>
        </span>
        <div class="scope-field">
          <div class="scope-chips">
            <UButton
              v-for="slug in envChoices"
              :key="slug"
              type="button"
              size="xs"
              :color="modelValue.envs.includes(slug) ? 'primary' : 'neutral'"
              :variant="modelValue.envs.includes(slug) ? 'solid' : 'outline'"
              :disabled="disabled"
              @click="toggle('envs', slug)"
            >
              {{ envDisplayName(slug) }}
            </UButton>
            <span class="scope-custom-add">
              <UInput
                v-model="draft.env"
                size="xs"
                placeholder="如 home-24"
                class="w-28"
                :disabled="disabled"
                @keydown.enter="onCustomEnter($event, 'envs', 'env')"
                @blur="addCustom('envs', 'env')"
              />
              <UButton
                type="button"
                size="xs"
                color="neutral"
                variant="outline"
                :icon="icons.add"
                :disabled="disabled || !draft.env.trim()"
                @mousedown.prevent
                @click="addCustom('envs', 'env')"
              >
                添加
              </UButton>
            </span>
          </div>
          <p class="scope-hint">
            可填系统名（mac、linux、win）或自定义主机标识（如
            home-24）。多标签按任一命中；单机专用记忆若需隔离，仅标主机标识。
          </p>
        </div>
      </div>

      <div class="scope-row">
        <span class="scope-label">
          <UIcon :name="icons.realm" class="scope-label-icon" aria-hidden="true" />
          <span>场域</span>
        </span>
        <div class="scope-chips">
          <UButton
            v-for="slug in realmChoices"
            :key="slug"
            type="button"
            size="xs"
            :color="modelValue.realms.includes(slug) ? 'primary' : 'neutral'"
            :variant="modelValue.realms.includes(slug) ? 'solid' : 'outline'"
            :disabled="disabled"
            @click="toggle('realms', slug)"
          >
            {{ slug }}
          </UButton>
          <span class="scope-custom-add">
            <UInput
              v-model="draft.realm"
              size="xs"
              placeholder="新增场域"
              class="w-24"
              :disabled="disabled"
              @keydown.enter="onCustomEnter($event, 'realms', 'realm')"
              @blur="addCustom('realms', 'realm')"
            />
            <UButton
              type="button"
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.add"
              :disabled="disabled || !draft.realm.trim()"
              @mousedown.prevent
              @click="addCustom('realms', 'realm')"
            >
              添加
            </UButton>
          </span>
        </div>
      </div>

      <div class="scope-row">
        <span class="scope-label">
          <UIcon :name="icons.project" class="scope-label-icon" aria-hidden="true" />
          <span>项目</span>
        </span>
        <div class="scope-chips">
          <UButton
            v-for="slug in projectChoices"
            :key="slug"
            type="button"
            size="xs"
            :color="modelValue.projects.includes(slug) ? 'primary' : 'neutral'"
            :variant="modelValue.projects.includes(slug) ? 'solid' : 'outline'"
            :disabled="disabled"
            @click="toggle('projects', slug)"
          >
            {{ slug }}
          </UButton>
          <span class="scope-custom-add">
            <UInput
              v-model="draft.project"
              size="xs"
              placeholder="项目名"
              class="w-28"
              :disabled="disabled"
              @keydown.enter="onCustomEnter($event, 'projects', 'project')"
              @blur="addCustom('projects', 'project')"
            />
            <UButton
              type="button"
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.add"
              :disabled="disabled || !draft.project.trim()"
              @mousedown.prevent
              @click="addCustom('projects', 'project')"
            >
              添加
            </UButton>
          </span>
        </div>
      </div>

      <div class="scope-row">
        <span class="scope-label">
          <UIcon :name="icons.terminal" class="scope-label-icon" aria-hidden="true" />
          <span>客户端</span>
        </span>
        <div class="scope-chips">
          <UButton
            v-for="rt in runtimeChoices"
            :key="rt"
            type="button"
            size="xs"
            :color="modelValue.runtimes.includes(rt) ? 'primary' : 'neutral'"
            :variant="modelValue.runtimes.includes(rt) ? 'solid' : 'outline'"
            :disabled="disabled"
            @click="toggle('runtimes', rt)"
          >
            {{ runtimeName(rt) }}
          </UButton>
          <span class="scope-custom-add">
            <UInput
              v-model="draft.runtime"
              size="xs"
              placeholder="自定义客户端"
              class="w-28"
              :disabled="disabled"
              @keydown.enter="onCustomEnter($event, 'runtimes', 'runtime')"
              @blur="addCustom('runtimes', 'runtime')"
            />
            <UButton
              type="button"
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.add"
              :disabled="disabled || !draft.runtime.trim()"
              @mousedown.prevent
              @click="addCustom('runtimes', 'runtime')"
            >
              添加
            </UButton>
          </span>
        </div>
      </div>

      <p v-if="draftError" class="text-xs text-error" role="alert">{{ draftError }}</p>
    </div>
  </div>
</template>

<style scoped>
.scope-picker {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.scope-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.scope-mode {
  display: inline-flex;
  gap: 4px;
}
.scope-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-muted);
}
.scope-row {
  display: grid;
  grid-template-columns: 4.75rem minmax(0, 1fr);
  align-items: start;
  gap: 8px;
}
.scope-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding-top: 3px;
  font-size: 12px;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
.scope-label-icon {
  display: inline-block;
  flex: none;
  width: 13px;
  height: 13px;
}
.scope-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.scope-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.scope-custom-add {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
}
.scope-hint {
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-text-muted);
}
</style>
